"""等待态决策：分类、人类可答性、五类路由、五种计划动作、默认出口。

覆盖 2026-12-20 改造的三批：
1. 拦截判据（路径/函数名/测试名/T-号/HTTP 状态码/契约词）+ 五类 kind 路由；
2. 五种计划动作确实改计划签名，无变化时自动降级；
3. 默认动作永远向前，permission/environment 交互不受影响。
全部离线、不调模型。
"""
import copy
import unittest

import delivery_workflow as dw
import wait_policy as wp
from wait_policy import WaitKind


def minimal_result():
    spec = {
        "spec_id": "SPEC-LOCAL", "product": "记账工具", "goal": "记录账目", "version": "1.0",
        "modules": [], "constraints": [], "acceptance": ["能保存账目"],
        "questions": [], "source_format": "markdown", "raw_chars": 0,
        "requirements": [
            {"req_id": "R1", "text": "保存账目到 JSON 文件", "module": "账目",
             "kind": "functional", "priority": "P1", "section": "功能", "line": 1}],
    }
    tasks = [{
        "task_id": "T1", "title": "实现账目存储", "description": "写入 JSON", "module": "账目",
        "kind": "backend", "deliverable": "ledger/storage.py", "acceptance_criteria": ["保存账目到 JSON 文件"],
        "depends_on": [], "suggested_role": "backend", "estimate_days": 1.0, "priority": "P1",
        "source_refs": [{"req_id": "R1", "section": "功能", "line": 1, "quote": "保存账目到 JSON 文件"}],
        "status": "ready", "pending_reason": "", "origin": "llm",
        "files_allowed": ["ledger/*.py"], "files_forbidden": [],
    }]
    plan = {
        "plan_id": "PLAN-01", "spec_version": "v1", "strategy": "max_parallel",
        "batches": [{"batch_index": 1, "parallel_limit": 2, "task_ids": ["T1"], "rationale": "单任务单批"}],
        "parallel_groups": [["T1"]], "critical_path": ["T1"], "blocked": [], "rationale": [],
        "stats": {}, "generated_at": "2026-12-06T00:00:00+00:00", "valid": True, "errors": [],
        "version": 1, "supersedes": {}, "config_fingerprint": "abc1234567",
    }
    return {"spec": spec, "tasks": tasks, "plan": plan}


def make_state():
    state = dw.start("# 规格原文", minimal_result(), allow_tests=True)
    state["status"] = "waiting"
    return state


class HumanAnswerableTest(unittest.TestCase):
    """拦截判据：技术口吻的问题不该渲染给人。"""

    def test_file_path_is_not_answerable(self):
        self.assertFalse(wp.human_answerable("请补 tests/test_order.py 的验证"))
        self.assertIn("文件路径", wp.technical_hits("请补 tests/test_order.py 的验证"))

    def test_function_name_is_not_answerable(self):
        self.assertFalse(wp.human_answerable("请实现 def calculate_total() 的逻辑"))
        self.assertIn("函数名", wp.technical_hits("请实现 calculate_total() 的逻辑"))

    def test_test_name_is_not_answerable(self):
        self.assertFalse(wp.human_answerable("补一条 test_refund_amount 用例"))
        self.assertIn("测试名", wp.technical_hits("补一条 test_refund_amount 用例"))

    def test_task_number_is_not_answerable(self):
        self.assertFalse(wp.human_answerable("请补充 T-03 的验收条件"))
        self.assertIn("任务号", wp.technical_hits("请补充 T-03 的验收条件"))

    def test_http_status_is_not_answerable(self):
        self.assertFalse(wp.human_answerable("接口返回 HTTP 402，请处理"))
        self.assertIn("HTTP 状态码", wp.technical_hits("接口返回 HTTP 402，请处理"))

    def test_contract_words_are_not_answerable(self):
        for word in ("契约", "验收参数", "返工范围"):
            with self.subTest(word=word):
                self.assertFalse(wp.human_answerable(f"请补充{word}"))
                self.assertIn(word, wp.technical_hits(f"请补充{word}"))

    def test_plain_product_question_is_answerable(self):
        self.assertTrue(wp.human_answerable("这个页面要不要支持退款？"))

    def test_plan_bug_and_model_stuck_always_intercepted(self):
        self.assertFalse(wp.human_answerable("选择一个处理方式", kind=WaitKind.PLAN_BUG.value))
        self.assertFalse(wp.human_answerable("选择一个处理方式", kind=WaitKind.MODEL_STUCK.value))


class WaitKindRoutingTest(unittest.TestCase):
    """五类 kind 的路由：permission/environment/product_ambiguity 留给人，另两类自愈。"""

    def test_mark_waiting_records_kind_and_answerability(self):
        state = make_state()
        dw.mark_waiting(state, WaitKind.PERMISSION, "请授权运行测试")
        self.assertEqual(state["status"], "waiting")
        self.assertEqual(state["wait_kind"], "permission")
        self.assertTrue(state["wait_human_answerable"])

    def test_mark_waiting_plan_bug_is_not_answerable(self):
        state = make_state()
        dw.mark_waiting(state, WaitKind.PLAN_BUG, "请补充 T-03 的依赖")
        self.assertFalse(state["wait_human_answerable"])
        self.assertEqual(state["wait_raw_question"], "请补充 T-03 的依赖")

    def test_permission_and_environment_are_left_to_human(self):
        for kind in (WaitKind.PERMISSION, WaitKind.ENVIRONMENT, WaitKind.PRODUCT_AMBIGUITY):
            with self.subTest(kind=kind):
                state = make_state()
                dw.mark_waiting(state, kind, "需要处理一个问题")
                routed = dw.route_wait(state)
                self.assertFalse(routed["routed"])
                self.assertEqual(state["status"], "waiting")

    def test_plan_bug_self_heals_without_human(self):
        state = make_state()
        state["issues"] = [dw._issue("审查不通过", ["T1"])]
        dw.mark_waiting(state, WaitKind.PLAN_BUG, "请补充返工范围")
        routed = dw.route_wait(state)
        self.assertTrue(routed["routed"])
        self.assertNotEqual(state["status"], "waiting")
        self.assertFalse(routed["escalated"])

    def test_model_stuck_self_heals_without_human(self):
        state = make_state()
        state["issues"] = [dw._issue("反复同一处错误", ["T1"])]
        dw.mark_waiting(state, WaitKind.MODEL_STUCK, "请换一种实现")
        routed = dw.route_wait(state)
        self.assertTrue(routed["routed"])
        self.assertNotEqual(state["status"], "waiting")

    def test_escalation_rewrites_technical_text_to_product_language(self):
        state = make_state()
        state["issues"] = [dw._issue("审查不通过", ["T1"])]
        dw.mark_waiting(state, WaitKind.PLAN_BUG, "请补充 T-03 的 tests/x.py 验收参数")
        # 第一次自愈，第二次升级
        dw.route_wait(state)
        state["status"] = "waiting"
        routed = dw.route_wait(state)
        self.assertTrue(routed["escalated"])
        self.assertNotIn("T-03", state["question"])
        self.assertNotIn("tests/x.py", state["question"])
        self.assertNotIn("验收参数", state["question"])
        self.assertIn("受影响的功能", state["question"])

    def test_answer_skips_internal_recovery(self):
        state = make_state()
        dw.mark_waiting(state, WaitKind.PLAN_BUG, "请补充返工范围")
        routed = dw.route_wait(state, answer="按现有解释继续")
        self.assertFalse(routed["routed"])
        self.assertEqual(state["status"], "waiting")


class PlanSignatureTest(unittest.TestCase):
    """plan_signature 覆盖任务 ID、依赖、验收条件、范围。"""

    def test_signature_stable_for_same_plan(self):
        state = make_state()
        self.assertEqual(wp.plan_signature(state), wp.plan_signature(copy.deepcopy(state)))

    def test_signature_changes_when_dependency_changes(self):
        state = make_state()
        before = wp.plan_signature(state)
        state["tasks"][0]["depends_on"] = ["T0"]
        self.assertNotEqual(before, wp.plan_signature(state))

    def test_signature_changes_when_acceptance_changes(self):
        state = make_state()
        before = wp.plan_signature(state)
        state["tasks"][0]["acceptance_criteria"].append("新增验收条件")
        self.assertNotEqual(before, wp.plan_signature(state))

    def test_signature_changes_when_scope_changes(self):
        state = make_state()
        before = wp.plan_signature(state)
        state["tasks"][0]["files_allowed"].append("ledger/new.py")
        self.assertNotEqual(before, wp.plan_signature(state))

    def test_signature_changes_when_criterion_method_changes(self):
        state = make_state()
        before = wp.plan_signature(state)
        state["criteria"][0]["method"] = dw.HUMAN_CHECK_METHOD
        self.assertNotEqual(before, wp.plan_signature(state))


class PlanActionTest(unittest.TestCase):
    """五种计划动作都真正改计划；无变化时自动降级。"""

    def setUp(self):
        self.state = make_state()

    def _issue(self, tasks=None, reason=""):
        return {**dw._issue("审查指出的问题", tasks or ["T1"]), "reason": reason}

    def test_split_task_changes_signature(self):
        self.state["issues"] = [self._issue()]
        before = wp.plan_signature(self.state)
        result = dw._apply_plan_action(self.state, "split_task")
        self.assertTrue(result["changed"])
        self.assertNotEqual(before, wp.plan_signature(self.state))
        self.assertGreater(len(self.state["tasks"]), 1)

    def test_narrow_scope_changes_signature(self):
        self.state["issues"] = [{**self._issue(), "path": "ledger/audit.py"}]
        before = wp.plan_signature(self.state)
        result = dw._apply_plan_action(self.state, "narrow_scope")
        self.assertTrue(result["changed"])
        self.assertNotEqual(before, wp.plan_signature(self.state))
        self.assertIn("ledger/audit.py", self.state["contract_grants"]["T1"])

    def test_human_confirm_changes_signature_for_soft_issue(self):
        self.state["issues"] = [self._issue(reason="review_opinion")]
        before = wp.plan_signature(self.state)
        result = dw._apply_plan_action(self.state, "human_confirm")
        self.assertTrue(result["changed"])
        self.assertNotEqual(before, wp.plan_signature(self.state))
        self.assertEqual(self.state["criteria"][0]["method"], dw.HUMAN_CHECK_METHOD)

    def test_human_confirm_rejects_blocking_issue(self):
        self.state["issues"] = [{**self._issue(), "severity": "blocking"}]
        result = dw._apply_plan_action(self.state, "human_confirm")
        self.assertFalse(result["changed"])
        self.assertIn("阻断", result["note"])

    def test_defer_feature_changes_signature(self):
        self.state["issues"] = [self._issue()]
        before = wp.plan_signature(self.state)
        result = dw._apply_plan_action(self.state, "defer_feature")
        self.assertTrue(result["changed"])
        self.assertNotEqual(before, wp.plan_signature(self.state))
        self.assertIn("T1", self.state["deferred_features"])
        self.assertEqual(self.state["issues"], [])

    def test_replan_remaining_changes_signature(self):
        self.state["plan"]["blocked"] = [{"task_id": "T1", "reason": "缺少依赖"}]
        before = wp.plan_signature(self.state)
        result = dw._apply_plan_action(self.state, "replan_remaining")
        self.assertTrue(result["changed"])
        self.assertNotEqual(before, wp.plan_signature(self.state))
        self.assertEqual(self.state["plan"]["blocked"], [])

    def test_no_change_auto_downgrades(self):
        # 没有任何问题，所有动作都不会改计划，必须自动降级并记 no_change。
        self.state["issues"] = []
        result = dw._apply_plan_action(self.state, "split_task")
        self.assertFalse(result["changed"])
        self.assertIn("downgraded", result)
        self.assertEqual(result["downgraded"], "defer_feature")
        self.assertEqual(self.state["plan_decisions"], [])

    def test_valid_action_consumes_one_budget(self):
        self.state["issues"] = [self._issue()]
        dw._apply_plan_action(self.state, "defer_feature")
        self.assertEqual(len(self.state["plan_decisions"]), 1)
        self.assertEqual(dw.plan_budget_used(self.state), 1)

    def test_plan_action_id_goes_through_advance(self):
        self.state["issues"] = [self._issue()]
        result = dw.advance(self.state, __import__("pathlib").Path("."), None, None,
                            plan_action_id="defer_feature")
        self.assertEqual(result["plan_action"], "defer_feature")
        self.assertIn("T1", self.state["deferred_features"])
        self.assertEqual(len(self.state["plan_decisions"]), 1)

    def test_unknown_plan_action_is_rejected(self):
        with self.assertRaises(ValueError):
            dw.advance(self.state, __import__("pathlib").Path("."), None, None,
                       plan_action_id="not_a_real_action")


class DefaultExitTest(unittest.TestCase):
    """默认出口：永远向前，绝不等于"写下修复方向"。"""

    def test_soft_default_delivers_with_issues(self):
        state = make_state()
        action = wp.default_action_for(state, WaitKind.PLAN_BUG.value)
        self.assertEqual(action["id"], "deliver_with_issues")
        state["product_startup_id"] = "T-START"
        self.assertIsNone(wp.default_action_for(state, WaitKind.PLAN_BUG.value))
        self.assertEqual(action["label"], wp.DEFAULT_ACTION_LABEL)
        self.assertNotIn("修复方向", action["detail"])

    def test_blocking_default_defers(self):
        state = make_state()
        state["issues"] = [{**dw._issue("阻断问题", ["T1"]), "severity": "blocking"}]
        action = wp.default_action_for(state, WaitKind.PLAN_BUG.value)
        self.assertEqual(action["id"], "defer_feature")

    def test_product_ambiguity_default_records_assumption(self):
        state = make_state()
        action = wp.default_action_for(state, WaitKind.PRODUCT_AMBIGUITY.value)
        self.assertEqual(action["action"], "assume_current")
        self.assertIn("假设", action["detail"])
        self.assertNotIn("修复方向", action["detail"])

    def test_guidance_always_carries_kind_actions_and_default(self):
        state = make_state()
        dw.mark_waiting(state, WaitKind.PLAN_BUG, "请补充返工范围")
        guide = dw.waiting_guidance(state)
        self.assertEqual(guide["kind"], "plan_bug")
        self.assertGreaterEqual(len(guide["actions"]), 5)
        self.assertIn("default_action", guide)
        self.assertEqual(guide["default_action"]["label"], wp.DEFAULT_ACTION_LABEL)

    def test_permission_guidance_unchanged(self):
        state = make_state()
        state.update(question=dw.PAYMENT_QUESTION, payment_retry_stage="execute", can_retry_payment=True)
        guide = dw.waiting_guidance(state)
        self.assertIn("模型账户", guide["title"])
        self.assertIn("重试当前阶段", guide["needs"])
        self.assertEqual(guide["kind"], "permission")


class ProductAmbiguityTest(unittest.TestCase):
    """产品歧义回需求台账 + 跨会话关联字段。"""

    def test_product_decision_point_has_link_fields(self):
        state = make_state()
        state["linked_requirements_id"] = "REQ-1"
        state["linked_decision_id"] = "D-9"
        decision = dw._product_decision(state, "这个页面要不要支持退款？", [])
        self.assertEqual(decision["linked_requirements_id"], "REQ-1")
        self.assertEqual(decision["linked_decision_id"], "D-9")
        self.assertEqual(decision["spec_version"], state["spec_version"])
        self.assertGreaterEqual(len(decision["options"]), 2)

    def test_requirements_workflow_product_decision_and_freeze(self):
        import requirements_workflow as rw
        spec = "# 规格\n\n## 功能\n\n1. 记账\n"
        decision = rw.product_decision_point(
            "要不要支持退款？", options=["支持", "不支持"],
            requirements_id="REQ-1", decision_id="D-9", spec_version="old-hash")
        self.assertEqual(decision["linked_requirements_id"], "REQ-1")
        self.assertEqual(decision["point"]["options"], ["支持", "不支持"])
        state = {"draft": spec, "spec_version": "old-hash", "product_decisions": []}
        result = rw.resolve_product_decision(state, decision, "支持")
        self.assertTrue(result["ok"])
        self.assertNotEqual(result["spec_version"], "old-hash")
        self.assertIn("支持", state["draft"])
        self.assertEqual(state["product_decisions"][0]["decision_id"], "D-9")


if __name__ == "__main__":
    unittest.main()
