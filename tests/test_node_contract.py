"""节点契约与验收证据：验证体系打底阶段的回归。

不调模型、不起服务、不写文件，只跑纯函数。
"""
import unittest

import node_contract as nc


def contract(kind=nc.DETERMINISTIC, **kw):
    base = dict(
        node_id="node.a", kind=kind,
        inputs=("in",), outputs=("out",),
        contract_refs=("NC-A-01",), checks=("test_a",),
        permissions=("read:in",),
    )
    base.update(kw)
    return nc.make_contract(**base)


def full(contract, version=None):
    version = contract.contract_version if version is None else version
    ref = contract.contract_refs[0]
    return [nc.Evidence(kind=k, ok=True, contract_ref=ref, version=version)
            for k in contract.required_evidence]


class PolicyTest(unittest.TestCase):
    """分级验证：不一刀切，但也不能让探索节点无证据进主干。"""

    def test_deterministic_requires_contract_and_test(self):
        p = nc.POLICIES[nc.DETERMINISTIC]
        self.assertIn("contract_check", p.required)
        self.assertIn("test_result", p.required)
        self.assertTrue(p.regression)

    def test_exploratory_is_light_but_promotion_gated(self):
        p = nc.POLICIES[nc.EXPLORATORY]
        self.assertEqual(p.required, ("demo",))
        self.assertTrue(p.promotion)
        self.assertEqual(p.approval, "promotion")

    def test_high_risk_requires_rollback_and_two_person(self):
        p = nc.POLICIES[nc.HIGH_RISK]
        self.assertIn("rollback_plan", p.required)
        self.assertTrue(p.rollback_required)
        self.assertTrue(p.canary)
        self.assertEqual(p.approval, "two_person")

    def test_unknown_kind_rejected(self):
        with self.assertRaises(ValueError):
            contract(kind="free_style")


class ContractValidationTest(unittest.TestCase):

    def test_valid_contract(self):
        self.assertEqual(nc.validate_contract(contract()), [])

    def test_missing_inputs_or_outputs(self):
        errors = nc.validate_contract(contract(inputs=()))
        self.assertTrue(any("输入" in e for e in errors))
        self.assertTrue(any("输出" in e for e in nc.validate_contract(contract(outputs=()))))

    def test_unknown_evidence_kind(self):
        errors = nc.validate_contract(contract(required_evidence=("vibes",)))
        self.assertTrue(any("未知证据类型" in e for e in errors))

    def test_policy_requirement_cannot_be_weakened(self):
        errors = nc.validate_contract(contract(required_evidence=("diff_summary",)))
        self.assertTrue(any("验证强度不得低于" in e for e in errors))

    def test_deterministic_must_bind_contract_and_checks(self):
        errors = nc.validate_contract(contract(contract_refs=(), checks=()))
        self.assertTrue(any("契约条款" in e for e in errors))
        self.assertTrue(any("须绑定测试" in e for e in errors))

    def test_high_risk_approval_cannot_be_downgraded(self):
        errors = nc.validate_contract(contract(kind=nc.HIGH_RISK, approval="on_change"))
        self.assertTrue(any("双人复核" in e for e in errors))

    def test_exploratory_must_keep_promotion_gate(self):
        errors = nc.validate_contract(contract(kind=nc.EXPLORATORY, approval="none"))
        self.assertTrue(any("转正" in e for e in errors))

    def test_bad_approval_and_version(self):
        self.assertTrue(any("审批口径非法" in e for e in nc.validate_contract(contract(approval="maybe"))))
        self.assertTrue(any("契约版本" in e for e in nc.validate_contract(contract(contract_version=0))))

    def test_permissions_required(self):
        self.assertTrue(any("权限边界" in e for e in nc.validate_contract(contract(permissions=()))))

    def test_to_dict_carries_policy(self):
        d = contract().to_dict()
        self.assertEqual(d["kind"], nc.DETERMINISTIC)
        self.assertIn("policy", d)
        self.assertEqual(d["policy"]["approval"], "on_change")


class EvidenceGateTest(unittest.TestCase):
    """核心纪律：没有证据的节点视为未完成。"""

    def setUp(self):
        self.c = contract()

    def test_no_evidence_is_incomplete(self):
        r = nc.check_evidence(self.c, [])
        self.assertFalse(r["ok"])
        self.assertFalse(r["complete"])
        self.assertEqual(r["missing"], ["contract_check", "test_result"])

    def test_bound_versioned_evidence_passes(self):
        r = nc.check_evidence(self.c, full(self.c))
        self.assertTrue(r["ok"], r["reasons"])
        self.assertEqual(r["evidence_count"], 2)

    def test_failed_evidence_blocks(self):
        ev = full(self.c)
        ev[1] = nc.Evidence(kind="test_result", ok=False, contract_ref="NC-A-01", version=1)
        r = nc.check_evidence(self.c, ev)
        self.assertFalse(r["ok"])
        self.assertIn("test_result", r["failed"])

    def test_worker_self_report_is_unbound(self):
        ev = full(self.c)
        ev[0] = nc.Evidence(kind="contract_check", ok=True, contract_ref="worker-made-up", version=1)
        r = nc.check_evidence(self.c, ev)
        self.assertFalse(r["ok"])
        self.assertIn("contract_check", r["unbound"])

    def test_source_worker_is_rejected(self):
        ev = full(self.c)
        ev[0] = nc.Evidence(kind="contract_check", ok=True, contract_ref="NC-A-01", version=1,
                            source="worker")
        self.assertFalse(nc.check_evidence(self.c, ev)["ok"])

    def test_stale_version_is_rejected(self):
        r = nc.check_evidence(self.c, full(self.c, version=99))
        self.assertFalse(r["ok"])
        self.assertEqual(r["stale"], ["contract_check", "test_result"])

    def test_reasons_are_actionable(self):
        r = nc.check_evidence(self.c, [])
        self.assertTrue(any("缺验收证据" in s for s in r["reasons"]))


class ChangeOrderTest(unittest.TestCase):
    """契约变更走变更单，测试与契约同版本更新。"""

    def test_change_requires_reason(self):
        with self.assertRaises(ValueError):
            nc.change_contract(contract(), reason="")

    def test_change_bumps_version_and_tests(self):
        c, order = nc.change_contract(contract(), reason="新增验收条款", checks=("test_new",))
        self.assertEqual(c.contract_version, 2)
        self.assertEqual(order["from_version"], 1)
        self.assertEqual(order["to_version"], 2)
        self.assertIn("test_new", c.checks)
        self.assertTrue(order["requires_revalidation"])

    def test_old_evidence_becomes_stale_after_change(self):
        c, _ = nc.change_contract(contract(), reason="口径调整", checks=("test_new",))
        r = nc.check_evidence(c, full(contract()))
        self.assertFalse(r["ok"])
        self.assertTrue(r["stale"])

    def test_illegal_change_rejected(self):
        from dataclasses import replace
        broken = replace(contract(), node_id="")
        with self.assertRaises(ValueError):
            nc.change_contract(broken, reason="修个 ID", checks=())


class GateTest(unittest.TestCase):
    """人类 Gate 保留在关键位置，Router 不能自动承担风险。"""

    def test_on_change_does_not_block_every_node(self):
        r = nc.check_evidence(contract(), full(contract()))
        self.assertTrue(r["ok"])
        self.assertFalse(r["gate"] == "two_person")

    def test_two_person_needs_two_distinct_actors(self):
        c = contract(kind=nc.HIGH_RISK)
        one = [{"actor": "alice", "decision": "approve"}]
        r1 = nc.check_evidence(c, full(c), one)
        self.assertFalse(r1["ok"])
        self.assertTrue(any("两名" in s for s in r1["reasons"]))
        two = one + [{"actor": "bob", "decision": "approve"}]
        self.assertTrue(nc.check_evidence(c, full(c), two)["ok"])

    def test_same_actor_twice_is_not_two_people(self):
        c = contract(kind=nc.HIGH_RISK)
        dup = [{"actor": "alice", "decision": "approve"}] * 2
        self.assertFalse(nc.check_evidence(c, full(c), dup)["ok"])

    def test_non_approve_decision_does_not_count(self):
        c = contract(kind=nc.EXPLORATORY)
        r = nc.check_evidence(c, full(c), [{"actor": "alice", "decision": "comment"}])
        self.assertFalse(r["ok"])
        self.assertTrue(any("Gate" in s for s in r["reasons"]))


class AdapterTest(unittest.TestCase):
    """复用 product_checks 的五类检查，不另起一套证据体系。"""

    def test_five_kinds_map_to_test_result(self):
        raw = [{"kind": "project_command", "command_kind": k, "command_id": f"chk-{k}",
                "ok": True, "detail": "done"} for k in ("setup", "build", "unit", "smoke", "browser")]
        ev = nc.from_product_checks(raw, contract_version=3)
        self.assertEqual(len(ev), 5)
        self.assertTrue(all(e.kind == "test_result" for e in ev))
        self.assertTrue(all(e.version == 3 and e.source == "contract" for e in ev))

    def test_configuration_maps_to_contract_check(self):
        ev = nc.from_product_checks([{"command_kind": "configuration", "command_id": "workflow-checks.json",
                                      "ok": False, "detail": "清单非法"}])
        self.assertEqual(ev[0].kind, "contract_check")
        self.assertFalse(ev[0].ok)

    def test_adapter_output_feeds_gate(self):
        c = contract(contract_refs=("chk-unit", "chk-contract"))
        raw = [{"command_kind": "unit", "command_id": "chk-unit", "ok": True, "detail": "OK"},
               {"command_kind": "configuration", "command_id": "chk-contract", "ok": True, "detail": "OK"}]
        r = nc.check_evidence(c, nc.from_product_checks(raw))
        self.assertTrue(r["ok"], r["reasons"])


if __name__ == "__main__":
    unittest.main()
