"""Router 壳：静态基线、条件路由、Gate 与 Worker 边界的回归。

不调模型、不起服务：只跑纯函数与决策生成。
"""
import unittest

import node_contract as nc
import router


def full(node_id, version=None):
    c = next(x for x in router.DEFAULT_WF_CONTRACTS if x.node_id == node_id)
    version = c.contract_version if version is None else version
    return [nc.Evidence(kind=k, ok=True, contract_ref=c.contract_refs[0], version=version)
            for k in c.required_evidence]


def all_evidence():
    return {c.node_id: full(c.node_id) for c in router.DEFAULT_WF_CONTRACTS}


def all_approvals():
    return {"deliver.writeback": [{"actor": "alice", "decision": "approve"},
                                  {"actor": "bob", "decision": "approve"}]}


class StaticBaselineTest(unittest.TestCase):
    """阶段 1-2：Router 先按现有 WF 路由，保留可比较基线。"""

    def test_default_mode_is_static(self):
        self.assertEqual(router.Router().mode, router.STATIC)

    def test_order_matches_wf(self):
        r = router.Router()
        self.assertEqual([d.node_id for d in r.plan()], [c.node_id for c in router.DEFAULT_WF_CONTRACTS])
        self.assertEqual(r.contracts_report()["wf_baseline"], [c.node_id for c in router.DEFAULT_WF_CONTRACTS])

    def test_static_never_retries_or_parallels(self):
        decisions = router.Router().plan()
        self.assertTrue(all(d.action in ("run", "approve") for d in decisions))
        self.assertTrue(all(d.parallel_group == 0 and d.retry_of == "" for d in decisions))

    def test_high_risk_writeback_waits_for_gate(self):
        d = [x for x in router.Router().plan() if x.node_id == "deliver.writeback"][0]
        self.assertEqual(d.action, "approve")
        self.assertEqual(d.gate, "two_person")
        self.assertIn("Gate", d.reason)

    def test_all_default_contracts_valid(self):
        self.assertTrue(all(c["valid"] for c in router.Router().contracts_report()["contracts"]))

    def test_custom_contracts_are_accepted(self):
        c = nc.make_contract("custom.a", nc.DETERMINISTIC, inputs=("x",), outputs=("y",),
                             contract_refs=("NC-X",), checks=("test_x",), permissions=("read:x",))
        self.assertEqual([d.node_id for d in router.Router(contracts=[c]).plan()], ["custom.a"])


class ConditionalTest(unittest.TestCase):
    """阶段 3：条件路由、失败重排、有限并行；高风险仍走人工 Gate。"""

    def test_failed_evidence_triggers_retry(self):
        ev = all_evidence()
        ev["parse"] = [nc.Evidence(kind="test_result", ok=False,
                                   contract_ref=router.REFS["parse"], version=1)]
        decisions = router.Router(mode=router.CONDITIONAL).plan(ev)
        self.assertEqual(decisions[0].action, "retry")
        self.assertEqual(decisions[0].retry_of, "parse")
        self.assertFalse(decisions[0].evidence_ok)

    def test_retry_budget_is_bounded(self):
        ev = all_evidence()
        for node in ("parse", "decompose", "coverage"):
            ev[node] = [nc.Evidence(kind="test_result", ok=False,
                                    contract_ref=router.REFS[node], version=1)]
        decisions = router.Router(mode=router.CONDITIONAL, retry_budget=1).plan(ev)
        self.assertEqual(sum(d.action == "retry" for d in decisions), 1)

    def test_high_risk_is_never_auto_retried(self):
        ev = all_evidence()
        ev["deliver.writeback"] = [nc.Evidence(kind="test_result", ok=False,
                                               contract_ref=router.REFS["writeback"], version=1)]
        d = [x for x in router.Router(mode=router.CONDITIONAL).plan(ev)
             if x.node_id == "deliver.writeback"][0]
        self.assertEqual(d.action, "approve")

    def test_limited_parallel_only_for_safe_deterministic(self):
        decisions = router.Router(mode=router.CONDITIONAL, max_parallel=2).plan(all_evidence(), all_approvals())
        groups = [d.parallel_group for d in decisions if d.parallel_group]
        self.assertTrue(groups)
        self.assertLessEqual(max(groups), 3)
        writeback = [d for d in decisions if d.node_id == "deliver.writeback"][0]
        self.assertEqual(writeback.parallel_group, 0)

    def test_no_parallel_in_static_even_with_budget(self):
        decisions = router.Router(mode=router.STATIC, max_parallel=4).plan(all_evidence())
        self.assertTrue(all(d.parallel_group == 0 for d in decisions))

    def test_evidence_free_run_asks_for_evidence_first(self):
        decisions = router.Router(mode=router.CONDITIONAL).plan()
        self.assertIn("尚无证据", decisions[0].reason)
        self.assertIsNone(decisions[0].evidence_ok)


class DynamicModeTest(unittest.TestCase):
    """阶段 4 才开放；过早多 Agent 自由探索会让漂移失控。"""

    def test_dynamic_is_explicitly_refused(self):
        with self.assertRaises(NotImplementedError) as ctx:
            router.Router(mode=router.DYNAMIC).plan()
        self.assertIn("阶段 4", str(ctx.exception))

    def test_unknown_mode_rejected(self):
        with self.assertRaises(ValueError):
            router.Router(mode="free_for_all")

    def test_exploration_node_not_in_wf_baseline(self):
        report = router.Router().contracts_report()
        self.assertNotIn("sandbox.explore", report["wf_baseline"])
        self.assertIn("sandbox.explore", [c["node_id"] for c in report["contracts"]])


class VerifyTest(unittest.TestCase):
    """验证下沉为门禁：人只看例外。"""

    def test_empty_evidence_is_all_exceptions(self):
        v = router.Router().verify({})
        self.assertFalse(v["ok"])
        self.assertEqual(v["passed"], 0)
        self.assertEqual(len(v["exceptions"]), v["total"])

    def test_complete_evidence_and_approvals_pass(self):
        v = router.Router().verify(all_evidence(), all_approvals())
        self.assertTrue(v["ok"], v["exceptions"])
        self.assertEqual(v["passed"], v["total"])

    def test_missing_approval_is_an_exception(self):
        v = router.Router().verify(all_evidence())
        self.assertFalse(v["ok"])
        self.assertEqual([e["node_id"] for e in v["exceptions"]], ["deliver.writeback"])

    def test_human_only_lists_gated_nodes(self):
        self.assertEqual(router.Router().verify(all_evidence())["human_only"], ["deliver.writeback"])

    def test_exceptions_carry_reasons(self):
        v = router.Router().verify({})
        self.assertTrue(all(e["reasons"] for e in v["exceptions"]))


class WorkerBudgetTest(unittest.TestCase):
    """Worker 独立沙盒 + 继承上层契约 + 深度/预算上限。"""

    def setUp(self):
        self.parent = router.DEFAULT_WF_CONTRACTS[0]
        self.child = nc.make_contract(
            "sandbox.child", nc.EXPLORATORY, inputs=("ticket",), outputs=("demo",),
            contract_refs=(router.REFS["parse"],), checks=("test_child",),
            permissions=("write:sandbox/*",),
        )

    def test_spawn_inherits_contract_and_requires_report(self):
        r = router.WorkerBudget().spawn(self.child, self.parent)
        self.assertTrue(r["ok"])
        self.assertIn(router.REFS["parse"], r["inherited_refs"])
        self.assertIn("residual_risks", r["report_required"])

    def test_uninherited_contract_refused(self):
        alien = nc.make_contract("sandbox.alien", nc.EXPLORATORY, inputs=("t",), outputs=("d",),
                                 contract_refs=("NC-OTHER",), checks=("t",), permissions=("w",))
        self.assertFalse(router.WorkerBudget().spawn(alien, self.parent)["ok"])

    def test_depth_cap(self):
        self.assertFalse(router.WorkerBudget(max_depth=1, depth=1).spawn(self.child, self.parent)["ok"])

    def test_node_budget_cap(self):
        b = router.WorkerBudget(max_nodes=2)
        b.used_nodes = 2
        self.assertFalse(b.spawn(self.child, self.parent)["ok"])


class GateActionsTest(unittest.TestCase):
    """Router 可以自动路由，但不能自动承担风险。"""

    def test_five_risk_actions_need_human(self):
        for action in router.GATE_ACTIONS:
            self.assertTrue(router.requires_human_gate(action), action)

    def test_ordinary_routing_needs_no_human(self):
        self.assertFalse(router.requires_human_gate("node.run"))
        self.assertFalse(router.requires_human_gate("route.static"))


class EvidenceFromRunTest(unittest.TestCase):
    """现有 pipeline 结果转成 Router 输入，验证体系不是附加测试。"""

    def test_maps_spec_tasks_plan(self):
        ev = router.evidence_from_run({
            "ok": True,
            "spec": {"requirements": [{"id": "R1"}]},
            "tasks": [{"id": "T1"}],
            "plan": {"version": 1, "batches": [{"index": 1}]},
            "coverage": {"errors": []},
        })
        self.assertIn("parse", ev)
        self.assertIn("decompose", ev)
        self.assertIn("orchestrate", ev)
        self.assertTrue(all(e.contract_ref for e in ev["parse"]))

    def test_coverage_gate_failure_is_evidence(self):
        ev = router.evidence_from_run({"ok": True, "spec": {}, "tasks": [{"id": "T1"}],
                                      "coverage": {"errors": ["漏做"]},
                                      "traceability_gate": {"ok": False}})
        self.assertTrue(any(not e.ok for e in ev["coverage"]))

    def test_empty_and_bad_input_are_safe(self):
        self.assertEqual(router.evidence_from_run({}), {})
        self.assertEqual(router.evidence_from_run(None), {})

    def test_evidence_can_feed_verify(self):
        ev = router.evidence_from_run({"ok": True, "spec": {"requirements": [{"id": "R1"}]},
                                      "tasks": [{"id": "T1"}], "plan": {"version": 1}})
        v = router.Router().verify(ev)
        self.assertIn("orchestrate", v["reports"])
        self.assertFalse(v["reports"]["parse"]["missing"])


if __name__ == "__main__":
    unittest.main()
