"""需求追溯矩阵测试。

`traceability.build` 的价值全在"能不能真的抓出断链"，所以每条用例都构造一种
真实出现过的断法（需求没人接、任务没验收、验收没人认领、证据对不上），
断言的是判据本身，而不是统计数字好不好看。
"""
from __future__ import annotations

import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

import traceability  # noqa: E402


def _spec(requirements, acceptance=None):
    return {
        "spec_id": "spec-1",
        "product": "校园二手教材流转",
        "requirements": requirements,
        "acceptance": acceptance or [],
    }


def _req(rid, text, module="教材发布", priority="P0"):
    return {"req_id": rid, "text": text, "module": module, "priority": priority}


def _task(tid, refs, criteria=None, status="ready", title="教材发布接口"):
    return {
        "task_id": tid,
        "title": title,
        "status": status,
        "source_refs": [{"req_id": r} for r in refs],
        "acceptance_criteria": criteria if criteria is not None else ["接口返回 200 且字段齐全"],
    }


class TraceabilityBuildTest(unittest.TestCase):
    def test_full_chain_passes(self):
        report = traceability.build(
            _spec([_req("R1", "卖家可上传教材封面")]),
            [_task("T-01", ["R1"])],
        )
        self.assertTrue(report["ok"])
        self.assertEqual(report["error_count"], 0)
        self.assertEqual(report["rows"][0]["status"], "covered")
        self.assertEqual(report["stats"]["coverage_ratio"], 1.0)
        self.assertEqual(report["stats"]["criteria_ratio"], 1.0)

    def test_requirement_without_task_is_error(self):
        report = traceability.build(
            _spec([_req("R1", "卖家可上传教材封面"), _req("R2", "买家可按校区筛选")]),
            [_task("T-01", ["R1"])],
        )
        self.assertFalse(report["ok"])
        codes = [i["code"] for i in report["issues"]]
        self.assertIn("trace.uncovered", codes)
        uncovered = next(r for r in report["rows"] if r["req_id"] == "R2")
        self.assertEqual(uncovered["status"], "uncovered")
        self.assertEqual(report["stats"]["coverage_ratio"], 0.5)

    def test_task_without_criteria_is_error(self):
        report = traceability.build(
            _spec([_req("R1", "卖家可上传教材封面")]),
            [_task("T-01", ["R1"], criteria=[])],
        )
        self.assertFalse(report["ok"])
        self.assertEqual(report["rows"][0]["status"], "no_criteria")
        self.assertIn("trace.no_criteria", [i["code"] for i in report["issues"]])

    def test_pending_only_is_warning_not_blocker(self):
        report = traceability.build(
            _spec([_req("R1", "卖家可上传教材封面")]),
            [_task("T-01", ["R1"], status="pending")],
        )
        self.assertTrue(report["ok"])
        self.assertEqual(report["rows"][0]["status"], "pending_only")
        self.assertEqual(report["warning_count"], 1)

    def test_orphan_reference_is_error(self):
        report = traceability.build(
            _spec([_req("R1", "卖家可上传教材封面")]),
            [_task("T-01", ["R9"])],
        )
        self.assertFalse(report["ok"])
        codes = [i["code"] for i in report["issues"]]
        self.assertIn("trace.orphan_ref", codes)
        self.assertIn("trace.uncovered", codes)

    def test_delivery_criteria_and_evidence(self):
        spec = _spec([_req("R1", "卖家可上传教材封面")])
        tasks = [_task("T-01", ["R1"], criteria=["接口返回 200"])]
        criteria = [{"id": "T-01-AC1", "task_id": "T-01", "text": "接口返回 200", "origin": "plan"}]
        evidence = [{"criterion": "T-01-AC1", "ok": True, "kind": "unit_tests"}]
        report = traceability.build(spec, tasks, criteria=criteria, evidence=evidence)
        self.assertEqual(report["stats"]["with_evidence"], 1)
        self.assertEqual(report["stats"]["evidence_ratio"], 1.0)
        self.assertNotIn("trace.no_evidence", [i["code"] for i in report["issues"]])

    def test_failed_evidence_is_warning(self):
        spec = _spec([_req("R1", "卖家可上传教材封面")])
        tasks = [_task("T-01", ["R1"], criteria=["接口返回 200"])]
        criteria = [{"id": "T-01-AC1", "task_id": "T-01", "text": "接口返回 200", "origin": "plan"}]
        evidence = [{"criterion": "T-01-AC1", "ok": False, "kind": "unit_tests"}]
        report = traceability.build(spec, tasks, criteria=criteria, evidence=evidence)
        self.assertTrue(report["ok"])
        self.assertIn("trace.no_evidence", [i["code"] for i in report["issues"]])
        self.assertEqual(report["stats"]["with_evidence"], 0)

    def test_spec_acceptance_claimed_back_to_requirements(self):
        spec = _spec(
            [_req("R1", "卖家可上传教材封面")],
            acceptance=["卖家上传教材封面后，买家可见该教材"],
        )
        report = traceability.build(spec, [_task("T-01", ["R1"], title="教材封面上传", criteria=["封面可见"])])
        row = report["acceptance"][0]
        self.assertEqual(row["status"], "claimed")
        self.assertIn("T-01", row["claimed_by"])
        self.assertEqual(row["req_ids"], ["R1"])

    def test_spec_acceptance_unclaimed_is_warning(self):
        spec = _spec(
            [_req("R1", "卖家可上传教材封面")],
            acceptance=["系统在断网时仍可离线浏览历史订单"],
        )
        report = traceability.build(spec, [_task("T-01", ["R1"], title="教材封面上传", criteria=["封面可见"])])
        self.assertEqual(report["acceptance"][0]["status"], "unclaimed")
        self.assertIn("trace.acceptance_unclaimed", [i["code"] for i in report["issues"]])

    def test_empty_spec_does_not_crash(self):
        report = traceability.build({}, [])
        self.assertTrue(report["ok"])
        self.assertEqual(report["stats"]["requirements"], 0)
        self.assertEqual(report["stats"]["coverage_ratio"], 0.0)


class TraceabilityMarkdownTest(unittest.TestCase):
    def test_markdown_contains_matrix_and_gaps(self):
        spec = _spec([_req("R1", "卖家可上传教材封面"), _req("R2", "买家可按校区筛选")])
        tasks = [_task("T-01", ["R1"])]
        report = traceability.build(spec, tasks)
        md = traceability.render_markdown(report, "校园二手教材流转")
        self.assertIn("# 需求追溯矩阵 · 校园二手教材流转", md)
        self.assertIn("| 需求 | 摘要 | 支撑任务 | 验收条件 | 已通过证据 | 状态 |", md)
        self.assertIn("R2", md)
        self.assertIn("未覆盖", md)
        self.assertIn("`trace.uncovered`", md)

    def test_markdown_without_gaps(self):
        spec = _spec([_req("R1", "卖家可上传教材封面")])
        report = traceability.build(spec, [_task("T-01", ["R1"])])
        md = traceability.render_markdown(report)
        self.assertIn("无缺口", md)
        self.assertNotIn("**[阻断]**", md)


class TraceabilityGateTest(unittest.TestCase):
    """门禁口径：只拦「证明这份计划是错的」两类，其余留提醒。

    判据分级的理由写在 traceability 模块头：把「还没验完」也做成阻断，
    等于用假门禁挡住正常流程；反过来全都只报不拦，报告再显眼也拦不住漏做。
    """

    def test_uncovered_requirement_blocks(self):
        report = traceability.build(
            _spec([_req("R1", "卖家可上传教材封面"), _req("R2", "买家可按校区筛选")]),
            [_task("T-01", ["R1"])],
        )
        gate = traceability.gate(report)
        self.assertTrue(gate["blocked"])
        self.assertIn("trace.uncovered", gate["codes"])
        self.assertEqual(len(gate["reasons"]), 1)
        self.assertIn("R2", gate["reasons"][0]["message"])

    def test_orphan_reference_blocks(self):
        report = traceability.build(
            _spec([_req("R1", "卖家可上传教材封面")]),
            [_task("T-01", ["R1"]), _task("T-02", ["R9"], title="凭空冒出的任务")],
        )
        gate = traceability.gate(report)
        self.assertTrue(gate["blocked"])
        self.assertIn("trace.orphan_ref", gate["codes"])

    def test_missing_criteria_only_advises(self):
        """任务缺验收标准先被降级为待确认、不进计划，所以不该拦整个流程。

        同一件事 `validate_coverage_gate` 给的是警告，这里升级成阻断，
        同一种缺陷两个严重级别、严的那个还负责拦流程，最难解释。
        """
        report = traceability.build(
            _spec([_req("R1", "卖家可上传教材封面")]),
            [_task("T-01", ["R1"], criteria=[])],
        )
        self.assertFalse(report["ok"], "报告本身仍应标出断链")
        gate = traceability.gate(report)
        self.assertFalse(gate["blocked"])
        self.assertIn("trace.no_criteria", [item["code"] for item in gate["advisory"]])

    def test_acceptance_warnings_do_not_block(self):
        report = traceability.build(
            _spec([_req("R1", "卖家可上传教材封面")], acceptance=["上传后 3 秒内出现封面预览"]),
            [_task("T-01", ["R1"])],
        )
        gate = traceability.gate(report)
        self.assertFalse(gate["blocked"])
        self.assertGreaterEqual(gate["advisory_count"], 1)

    def test_clean_chain_passes(self):
        report = traceability.build(
            _spec([_req("R1", "卖家可上传教材封面")]),
            [_task("T-01", ["R1"])],
        )
        gate = traceability.gate(report)
        self.assertFalse(gate["blocked"])
        self.assertEqual(gate["reasons"], [])


if __name__ == "__main__":
    unittest.main()
