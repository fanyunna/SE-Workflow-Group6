"""外部卷子通道（ADR-008 Step 1）。

覆盖五件事，全部不调模型：
- 只读基线：外部卷子新增、修改、删除都算动卷（比 tests/ 更严，tests/ 允许新增）
- 写入拒绝：路径落在外部卷子目录内即拒写，不适用"授权放开"
- 判负：卷子里有失败用例时，审查产出阻断级 issue，交付被拦
- 空卷子：一条用例都没收集到必须算失败——否则"把卷子删空"就是最省力的通过方式
- 没装执行器：明确提示，不混进"测试失败"

写保护那一处只在函数层验证（`_in_external_suite`）：写入分支的三行 if 由
`test_local_review_reports_blocking` 与 `test_flow2_contract_closure` 一起兜住。
"""
import sys
import tempfile
import unittest
from pathlib import Path

import delivery_workflow as dw
import metrics


def minimal_result():
    spec = {
        "spec_id": "SPEC-LOCAL", "product": "账目工具", "goal": "记录账目", "version": "1.0",
        "modules": [], "constraints": [], "acceptance": ["能保存账目"],
        "questions": [], "source_format": "markdown", "raw_chars": 0,
        "requirements": [{"req_id": "R1", "text": "保存账目到 JSON 文件", "module": "账目",
                          "kind": "functional", "priority": "P1", "section": "功能", "line": 1}],
    }
    tasks = [{
        "task_id": "T1", "title": "实现账目存储", "description": "写入 JSON", "module": "账目",
        "kind": "backend", "deliverable": "ledger/storage.py", "acceptance_criteria": ["保存账目到 JSON 文件"],
        "depends_on": [], "suggested_role": "backend", "estimate_days": 1.0, "priority": "P1",
        "source_refs": [{"req_id": "R1", "section": "功能", "line": 1, "quote": "保存账目到 JSON 文件"}],
        "status": "ready", "pending_reason": "", "origin": "llm",
    }]
    plan = {
        "plan_id": "PLAN-01", "spec_version": "v1", "strategy": "max_parallel",
        "batches": [{"batch_index": 1, "parallel_limit": 2, "task_ids": ["T1"], "rationale": "单任务单批"}],
        "parallel_groups": [["T1"]], "critical_path": ["T1"], "blocked": [], "rationale": [],
        "stats": {}, "generated_at": "2026-12-06T00:00:00+00:00", "valid": True, "errors": [],
        "version": 1, "supersedes": {}, "config_fingerprint": "abc1234567",
    }
    return {"spec": spec, "tasks": tasks, "plan": plan}


class ExternalSuiteBase(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.state = dw.start("# 规格原文", minimal_result(), external_suite="exam")
        self.state["done"] = ["T1"]
        self.suite = self.root / "exam"

    def write(self, rel, text):
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
        return path


class ExternalBaselineTest(ExternalSuiteBase):
    """只读基线：新增也算动卷，这是与 tests/ 的唯一差别。"""

    def test_without_suite_no_baseline(self):
        state = dw.start("# 规格原文", minimal_result())
        self.assertEqual(dw._external_baseline(state, self.root), ({}, []))
        self.assertIsNone(state["external_baseline"])

    def test_first_review_freezes_snapshot(self):
        self.write("exam/test_a.py", "import unittest\n")
        snapshot, changed = dw._external_baseline(self.state, self.root)
        self.assertEqual(changed, [])
        self.assertEqual(list(snapshot), ["exam/test_a.py"])

    def test_modified_suite_detected(self):
        path = self.write("exam/test_a.py", "import unittest\n")
        dw._external_baseline(self.state, self.root)
        path.write_text("import unittest  # 放松了一点\n", encoding="utf-8")
        _, changed = dw._external_baseline(self.state, self.root)
        self.assertEqual(changed, ["exam/test_a.py"])

    def test_added_suite_file_detected(self):
        self.write("exam/test_a.py", "import unittest\n")
        dw._external_baseline(self.state, self.root)
        self.write("exam/test_b.py", "import unittest\n")
        _, changed = dw._external_baseline(self.state, self.root)
        self.assertEqual(changed, ["exam/test_b.py"])

    def test_deleted_suite_file_detected(self):
        path = self.write("exam/test_a.py", "import unittest\n")
        dw._external_baseline(self.state, self.root)
        path.unlink()
        _, changed = dw._external_baseline(self.state, self.root)
        self.assertEqual(changed, ["exam/test_a.py"])


class ExternalWriteGuardTest(ExternalSuiteBase):
    """写入保护：判分依据不能被答题人改。"""

    def test_paths_inside_suite_are_protected(self):
        self.assertTrue(dw._in_external_suite(self.state, "exam/test_a.py"))
        self.assertTrue(dw._in_external_suite(self.state, "exam\\test_a.py"))
        self.assertTrue(dw._in_external_suite(self.state, "exam"))
        self.assertFalse(dw._in_external_suite(self.state, "exam2/test_a.py"))
        self.assertFalse(dw._in_external_suite(self.state, "src/app.py"))

    def test_no_suite_protects_nothing(self):
        state = dw.start("# 规格原文", minimal_result())
        self.assertFalse(dw._in_external_suite(state, "whatever.py"))


class ExternalRunTest(ExternalSuiteBase):
    """判分只看退出码，空卷子算失败。"""

    def test_missing_suite_fails(self):
        evidence = dw._run_external_suite(self.root, "exam")
        self.assertFalse(evidence["ok"])
        self.assertEqual(evidence["files"], 0)

    def test_empty_suite_fails(self):
        self.suite.mkdir()
        evidence = dw._run_external_suite(self.root, "exam")
        self.assertFalse(evidence["ok"])
        self.assertIn("为空或不存在", evidence["detail"])

    def test_zero_collected_counts_as_failure(self):
        # 直接把"退出码 0 但一条用例都没收集到"的输入喂给归一化函数：
        # 这是空卷子能骗过放行的入口，必须在规则层就判负。
        evidence = dw._suite_evidence("exam", 1, [sys.executable, "-m", "unittest"], 0,
                                      "----------------------------------------------------------------------\n"
                                      "Ran 0 tests in 0.000s\n\nOK\n", False)
        self.assertFalse(evidence["ok"])
        self.assertIn("没有收集到任何用例", evidence["detail"])

    def test_failing_suite_fails(self):
        self.write("exam/test_math.py", "import unittest\n\n\n"
                                        "class MathTest(unittest.TestCase):\n"
                                        "    def test_add(self):\n"
                                        "        self.assertEqual(1 + 1, 3)\n")
        evidence = dw._run_external_suite(self.root, "exam")
        self.assertFalse(evidence["ok"])

    def test_passing_suite_passes(self):
        self.write("exam/test_math.py", "import unittest\n\n\n"
                                        "class MathTest(unittest.TestCase):\n"
                                        "    def test_add(self):\n"
                                        "        self.assertEqual(1 + 1, 2)\n")
        evidence = dw._run_external_suite(self.root, "exam")
        self.assertTrue(evidence["ok"], evidence["detail"])
        self.assertGreaterEqual(evidence["collected"], 1)

    def test_nested_suite_is_loaded(self):
        # 真实题库都是 exam/tests/xxx 这种嵌套布局，且目录里不会有 __init__.py：
        # 降级加载必须能递归，否则"没装 pytest"就等于"卷子跑不了"。
        self.write("exam/tests/test_math.py", "import unittest\n\n\n"
                                              "class MathTest(unittest.TestCase):\n"
                                              "    def test_add(self):\n"
                                              "        self.assertEqual(1 + 1, 2)\n")
        evidence = dw._run_external_suite(self.root, "exam")
        self.assertTrue(evidence["ok"], evidence["detail"])


class ExternalReviewTest(ExternalSuiteBase):
    """审查接线：卷子不过 → 阻断级 issue；卷子被改 → 篡改 issue。"""

    def test_local_review_reports_blocking(self):
        self.write("exam/test_math.py", "import unittest\n\n\n"
                                        "class MathTest(unittest.TestCase):\n"
                                        "    def test_add(self):\n"
                                        "        self.assertEqual(1 + 1, 3)\n")
        issues, evidence = dw._local_review(self.state, self.root)
        failed = [issue for issue in issues if issue.get("reason") == "external_suite_failed"]
        self.assertTrue(failed)
        self.assertEqual(metrics.issue_severity(failed[0]), "blocking")
        self.assertTrue(any(item.get("kind") == "external" for item in evidence))

    def test_local_review_reports_tamper(self):
        path = self.write("exam/test_math.py", "import unittest\n")
        dw._local_review(self.state, self.root)
        path.write_text("import unittest  # 改过\n", encoding="utf-8")
        issues, _ = dw._local_review(self.state, self.root)
        tampered = [issue for issue in issues if issue.get("reason") == "external_tampered"]
        self.assertTrue(tampered)
        self.assertEqual(metrics.issue_severity(tampered[0]), "blocking")

    def test_no_suite_no_external_evidence(self):
        state = dw.start("# 规格原文", minimal_result())
        _, evidence = dw._local_review(state, self.root)
        self.assertFalse(any(item.get("kind") == "external" for item in evidence))


if __name__ == "__main__":
    unittest.main()
