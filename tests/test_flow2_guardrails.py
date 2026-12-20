"""流程二防幻觉护栏（ADR-007 Round 1, T1–T5）。

覆盖四类新增约束，全部不调模型：
- 规格冻结：发起交付后规格被改必须拒绝推进（T3）
- 任务契约：files_allowed / files_forbidden 的 glob 判定与越界拒绝（T2）
- 产出预算：单任务文件数与累计行数上限（T4）
- 测试不可变：tests/ 基线冻结，只允许新增（T1）
- 审查结构化：无复现依据的意见不进返工（T5）
"""
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import config
import delivery_workflow as dw
import metrics
import pm_agent
import product_checks
from contracts import Task, augment_task_scope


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


class SpecFreezeTest(unittest.TestCase):
    """T3：规格一经发起交付即冻结，半路改靶子直接拒绝。"""

    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.state = dw.start("# 规格原文", minimal_result())
        self.state["status"] = "delivered"

    def test_untouched_spec_advances(self):
        self.assertIsNone(dw.advance(self.state, self.root, None, None))

    def test_modified_spec_is_rejected(self):
        self.state["spec_text"] = "# 规格原文（被改过）"
        with self.assertRaises(ValueError) as ctx:
            dw.advance(self.state, self.root, None, None)
        self.assertIn("规格", str(ctx.exception))

    def test_frozen_check_is_noop_without_recorded_version(self):
        # 现在有两种记录形式（裸哈希 / 冻结清单），"没有记录"要把两者都清掉才算
        self.state["spec_version"] = ""
        self.state.pop("spec_freeze", None)
        self.state["spec_text"] = "随便改"
        self.assertIsNone(dw.assert_spec_frozen(self.state))


class TaskScopeTest(unittest.TestCase):
    """T2：写入范围按 glob 判定，forbidden 优先，未声明不强制。"""

    def test_allowed_glob_admits_matching_path(self):
        self.assertTrue(dw._in_scope("ledger/storage.py", ["ledger/*.py"], []))

    def test_path_outside_allowed_is_rejected(self):
        self.assertFalse(dw._in_scope("docs/readme.md", ["ledger/*.py"], []))

    def test_forbidden_wins_over_allowed(self):
        self.assertFalse(dw._in_scope("tests/test_a.py", ["*", "tests/*"], ["tests/*"]))

    def test_empty_allowed_means_unconstrained(self):
        self.assertTrue(dw._in_scope("anything.py", [], []))

    def test_task_scope_reads_contract_fields(self):
        task = {"files_allowed": [" a.py ", ""], "files_forbidden": ["b.py"]}
        self.assertEqual(dw._task_scope(task), (["a.py"], ["b.py"]))
        self.assertEqual(dw._task_scope({}), ([], []))


class ScopeContractConsistencyTest(unittest.TestCase):
    """任务的交付物/验收点名的文件必须在允许写入范围内。"""

    def test_deliverable_and_acceptance_paths_are_added(self):
        task = Task(
            task_id="T1", title="补测试", files_allowed=["app/categories.py"],
            deliverable="tests/test_categories.py 与 scripts/smoke.py 的验证脚本",
            acceptance_criteria=["tests/test_categories.py 使用临时 SQLite 库"],
        )
        augment_task_scope(task)
        self.assertIn("tests/test_categories.py", task.files_allowed)
        self.assertIn("scripts/smoke.py", task.files_allowed)
        self.assertIn("app/categories.py", task.files_allowed)

    def test_dict_task_is_supported_and_forbidden_paths_still_win(self):
        task = {
            "deliverable": "app/models.py 和 migrations/versions/0001_initial.py",
            "acceptance_criteria": [],
            "files_allowed": ["app/categories.py"],
            "files_forbidden": ["migrations/**"],
        }
        augment_task_scope(task)
        self.assertIn("app/models.py", task["files_allowed"])
        self.assertNotIn("migrations/versions/0001_initial.py", task["files_allowed"])

    def test_empty_allowed_means_unconstrained_and_is_not_narrowed(self):
        task = Task(task_id="T1", title="测试", deliverable="tests/test_a.py", files_allowed=[])
        augment_task_scope(task)
        self.assertEqual(task.files_allowed, [])

    def test_delivery_start_repairs_an_existing_narrow_contract(self):
        result = minimal_result()
        result["tasks"][0].update({
            "files_allowed": ["app/categories.py"],
            "deliverable": "tests/test_categories.py 与 migrations/versions/0001_initial.py",
        })
        state = dw.start("# 规格原文", result)
        allowed = state["tasks"][0]["files_allowed"]
        self.assertIn("tests/test_categories.py", allowed)
        self.assertIn("migrations/versions/0001_initial.py", allowed)


class StaticEvidenceRegistrationTest(unittest.TestCase):
    """静态检查在登记时就要判断文件里是否真有对应内容。"""

    def setUp(self):
        self.state = dw.start("# 规格原文", minimal_result())
        self.task = self.state["tasks"][0]

    def test_class_attribute_symbol_is_valid(self):
        source = "class Expense:\n    amount_cents: int\n"
        action = {
            "id": "T1-AC1", "path": "app/models.py",
            "check": "python_symbol", "expected": "Expense.amount_cents",
        }
        checks = dw._worker_checks(
            self.state, self.task, Path("."), [action], {"app/models.py": source},
        )
        self.assertEqual(checks[0]["expected"], "Expense.amount_cents")

    def test_missing_symbol_and_missing_contains_are_rejected_at_registration(self):
        for check, expected in (("python_symbol", "Expense.missing"), ("contains", "127.0.0.1")):
            action = {
                "id": "T1-AC1", "path": "app/config.py",
                "check": check, "expected": expected,
            }
            with self.subTest(check=check), self.assertRaises(dw.InvalidAcceptanceCheck):
                dw._worker_checks(
                    self.state, self.task, Path("."), [action],
                    {"app/config.py": "class Expense:\n    amount_cents: int\n"},
                )

    def test_unsupported_manifest_kind_is_rejected(self):
        data = {"commands": [
            {"id": "acceptance", "kind": "acceptance", "argv": ["python", "-c", "print(1)"]},
        ]}
        with self.assertRaisesRegex(ValueError, "检查类型须为"):
            product_checks.validate_manifest(data, True, required_kinds={"unit", "smoke", "browser"})


class WorkerDraftCriterionTest(unittest.TestCase):
    """worker 自己刚新增的验收条件，后续轮次必须能继续引用。"""

    def test_a_worker_can_reference_a_criterion_it_registered_earlier(self):
        state = dw.start("# 规格原文", minimal_result())
        task = state["tasks"][0]
        seen = []

        class Client:
            def chat_json(self, system, context):
                context = json.loads(context)
                step = context["actions_used"]
                if step == 0:
                    return {"action": "write", "path": "app/probe.py", "content": "a = 1\nb = 2\n"}
                if step == 1:
                    return {"action": "criteria", "checks": [{
                        "path": "app/probe.py", "check": "contains", "expected": "a = 1",
                        "text": "新增探针条件",
                    }]}
                if step == 2:
                    seen.extend(item for item in context["registered_criteria"]
                                if item.startswith("T1-EXEC-"))
                    return {"action": "criteria", "checks": [{
                        "id": seen[0], "path": "app/probe.py", "check": "contains", "expected": "b = 2",
                    }]}
                if step == 3:
                    return {"action": "finish"}
                self.fail("unexpected worker step")

        _, checks, _ = dw._run_worker(state, task, Path("."), Client(), 1, [], {}, [], 8)
        self.assertTrue(seen)
        self.assertEqual(
            sorted(check["expected"] for check in checks if check["criterion"]["id"] == seen[0]),
            ["a = 1", "b = 2"],
        )


class LocalProductEvidenceRuleTest(unittest.TestCase):
    """本地成品用 pytest，行为证据必须走项目命令，不能冒充 unittest 用例。"""

    def setUp(self):
        self.state = dw.start(
            "# 规格原文", minimal_result(), require_product_checks=True,
            release_profile={"key": "local-web"},
        )
        self.task = self.state["tasks"][0]

    def _prompt(self, state, task):
        captured = []
        stop = RuntimeError("capture prompt")

        def capture(client, title, prompt, context):
            captured.append(prompt)
            raise stop

        with mock.patch.object(dw, "_ask_with_timeout_retry", side_effect=capture):
            with self.assertRaises(RuntimeError):
                dw._run_worker(state, task, Path("."), object(), 1, [], {}, [], 8)
        self.assertTrue(captured)
        return captured[0]

    def test_local_worker_prompt_uses_project_command_not_unit_test(self):
        prompt = self._prompt(self.state, self.task)
        self.assertIn("本地成品", prompt)
        self.assertIn("pytest", prompt)
        self.assertIn("project_command", prompt)
        self.assertNotIn("行为测试用 unit_test", prompt)

    def test_implementation_task_without_test_scope_is_told_not_to_write_tests(self):
        result = minimal_result()
        result["tasks"][0].update({
            "kind": "backend", "files_allowed": ["app/expenses.py"],
            "deliverable": "app/expenses.py 中的支出记录逻辑",
        })
        state = dw.start(
            "# 规格原文", result, require_product_checks=True,
            release_profile={"key": "local-web"},
        )
        prompt = self._prompt(state, state["tasks"][0])
        self.assertIn("测试文件由测试任务负责", prompt)
        self.assertIn("不要新建或修改", prompt)

    def test_task_whose_contract_allows_tests_is_not_told_to_avoid_them(self):
        result = minimal_result()
        result["tasks"][0].update({
            "kind": "backend", "files_allowed": ["tests/test_categories.py"],
            "deliverable": "tests/test_categories.py 测试文件",
        })
        state = dw.start(
            "# 规格原文", result, require_product_checks=True,
            release_profile={"key": "local-web"},
        )
        prompt = self._prompt(state, state["tasks"][0])
        self.assertNotIn("测试文件由测试任务负责", prompt)

    def test_pytest_id_rejection_points_to_project_command(self):
        action = {
            "id": "T1-AC1", "path": "tests/test_x.py",
            "check": "unit_test", "expected": "test_x",
        }
        with self.assertRaises(dw.InvalidAcceptanceCheck) as caught:
            dw._worker_checks(self.state, self.task, Path("."), [action])
        message = str(caught.exception)
        self.assertIn("完整 unittest ID", message)
        self.assertIn("project_command", message)
        self.assertIn("pytest", message)

    def test_final_acceptance_is_told_to_stop_rereading_the_whole_project(self):
        self.state["product_verification_id"] = self.task["task_id"]
        prompt = self._prompt(self.state, self.task)
        self.assertIn("不要重新读取整个项目", prompt)
        self.assertIn("workflow-checks.json", prompt)
        self.assertIn("不要反复 read_many", prompt)


class WriteBudgetTest(unittest.TestCase):
    """T4：单任务产出有上限，超限的写入被拒绝。"""

    def test_new_file_over_file_limit_is_rejected(self):
        files = {f"f{i}.py": "x = 1\n" for i in range(dw.MAX_TASK_FILES)}
        self.assertIn("文件", dw._write_budget_error(files, "new.py", "x = 1\n"))

    def test_rewriting_existing_file_stays_within_limit(self):
        files = {f"f{i}.py": "x = 1\n" for i in range(dw.MAX_TASK_FILES)}
        self.assertEqual(dw._write_budget_error(files, "f0.py", "y = 2\n"), "")

    def test_line_limit_is_enforced(self):
        content = "x = 1\n" * (dw.MAX_TASK_LOC + 1)
        self.assertIn("行", dw._write_budget_error({}, "big.py", content))

    def test_small_write_passes(self):
        self.assertEqual(dw._write_budget_error({}, "a.py", "x = 1\n"), "")


class TestsBaselineTest(unittest.TestCase):
    """T1：tests/ 首次审查即冻结，之后只允许新增文件。"""

    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        (self.root / "tests").mkdir()
        (self.root / "tests" / "test_a.py").write_text("def test_a():\n    pass\n", encoding="utf-8")
        self.state = dw.start("# 规格", minimal_result())
        self.state["files"] = {"tests/test_a.py": ["T1"]}

    def test_first_call_freezes_without_flagging(self):
        baseline, tampered = dw._tests_baseline(self.state, self.root)
        self.assertEqual(list(baseline), ["tests/test_a.py"])
        self.assertEqual(tampered, [])
        self.assertIn("tests_baseline", self.state)

    def test_modified_test_is_detected(self):
        dw._tests_baseline(self.state, self.root)
        (self.root / "tests" / "test_a.py").write_text("def test_a():\n    assert False\n", encoding="utf-8")
        _, tampered = dw._tests_baseline(self.state, self.root)
        self.assertEqual(tampered, ["tests/test_a.py"])

    def test_new_test_file_is_allowed(self):
        dw._tests_baseline(self.state, self.root)
        (self.root / "tests" / "test_b.py").write_text("def test_b():\n    pass\n", encoding="utf-8")
        self.state["files"]["tests/test_b.py"] = ["T1"]
        _, tampered = dw._tests_baseline(self.state, self.root)
        self.assertEqual(tampered, [])

    def test_deleted_test_is_detected(self):
        dw._tests_baseline(self.state, self.root)
        self.state["files"].pop("tests/test_a.py")
        _, tampered = dw._tests_baseline(self.state, self.root)
        self.assertEqual(tampered, ["tests/test_a.py"])


class ReviewFindingTest(unittest.TestCase):
    """T5：审查意见必须有复现依据，否则丢弃并留痕。"""

    def test_string_finding_without_repro_is_dropped(self):
        admitted, dropped = dw._admissible_findings(["建议补充注释"], "a.py")
        self.assertEqual(admitted, [])
        self.assertEqual(dropped, ["建议补充注释"])

    def test_structured_finding_with_repro_is_admitted(self):
        finding = {"message": "金额被截断", "path": "a.py", "line": 12, "repro": "python -m unittest tests.test_a"}
        admitted, dropped = dw._admissible_findings([finding], "")
        self.assertEqual(dropped, [])
        self.assertEqual(admitted[0][1:], ("a.py", 12, "python -m unittest tests.test_a"))

    def test_structured_finding_without_repro_is_dropped(self):
        admitted, dropped = dw._admissible_findings([{"message": "结构不佳"}], "a.py")
        self.assertEqual(admitted, [])
        self.assertEqual(dropped, ["结构不佳"])

    def test_finding_inherits_default_path_and_line(self):
        message, path, line, repro = dw._review_finding({"message": "x", "line": "7"}, "b.py")
        self.assertEqual((message, path, line), ("x", "b.py", 7))
        self.assertEqual(repro, "")


class ReviewModelConfigTest(unittest.TestCase):
    """T5：审查角色可用独立模型（异构），未配置时退回规划模型。"""

    def _root(self, lines):
        root = Path(tempfile.mkdtemp())
        (root / ".env").write_text("\n".join(lines) + "\n", encoding="utf-8")
        return str(root)

    def _loaded(self, root):
        blank = {key: "" for key in ("DEEPSEEK_API_KEY", "DEEPSEEK_MODEL",
                                     "DEEPSEEK_PLAN_MODEL", "DEEPSEEK_REVIEW_MODEL")}
        with mock.patch.dict(os.environ, blank):
            return config.load_review_llm_config(root)

    def test_review_model_overrides_plan_model(self):
        root = self._root(["DEEPSEEK_API_KEY=k", "DEEPSEEK_MODEL=m-main",
                           "DEEPSEEK_PLAN_MODEL=m-plan", "DEEPSEEK_REVIEW_MODEL=qwen3-coder-flash"])
        cfg = self._loaded(root)
        self.assertEqual(cfg.model, "qwen3-coder-flash")
        self.assertEqual(cfg.api_key, "k")

    def test_missing_review_model_falls_back_to_plan(self):
        root = self._root(["DEEPSEEK_API_KEY=k", "DEEPSEEK_MODEL=m-main", "DEEPSEEK_PLAN_MODEL=m-plan"])
        self.assertEqual(self._loaded(root).model, "m-plan")


class ContractFieldTest(unittest.TestCase):
    """T2：契约字段在数据层与提示词层都带上。"""

    def test_task_to_dict_carries_scope(self):
        task = Task(task_id="T1", title="t", files_allowed=["a.py"], files_forbidden=["b.py"])
        payload = task.to_dict()
        self.assertEqual(payload["files_allowed"], ["a.py"])
        self.assertEqual(payload["files_forbidden"], ["b.py"])

    def test_pm_prompt_requires_scope(self):
        self.assertIn("files_allowed", pm_agent.SYSTEM_PROMPT)


class ReviewScopeGrantTest(unittest.TestCase):
    """审查意见要求的新文件超出任务契约时，返工自动并入写入范围（F-1 自愈）。

    这是"任务要求新增 tests/test_x.py 但 files allowed 仅限 backend/order/**"
    导致返工撞上限转人工的回归：根因是审查能提新文件要求，修复编排却不能扩契约。
    """

    def _task(self, **overrides):
        task = {
            "task_id": "T1", "title": "修复下单状态", "files_allowed": ["backend/order/**"],
            "files_forbidden": [], "acceptance_criteria": [], "deliverable": "backend/order/service.py",
        }
        task.update(overrides)
        return task

    def test_review_named_file_is_granted_to_its_task(self):
        state = {"issues": [dw._issue(
            "请新增 tests/test_order_status_no_merchant_id.py 覆盖无商户号分支",
            ["T1"], path="backend/order/service.py")]}
        tasks = {"T1": self._task()}
        grants = dw._grant_review_file_paths(state, tasks, {"T1"}, {"T1"}, None)
        self.assertEqual(grants["T1"], ["tests/test_order_status_no_merchant_id.py"])
        self.assertIn("tests/test_order_status_no_merchant_id.py", tasks["T1"]["files_allowed"])

    def test_external_suite_path_is_never_granted(self):
        state = {"external_suite": "grader/tests",
                 "issues": [dw._issue("请修改 grader/tests/case1.py 的断言", ["T1"], path="grader/tests/case1.py")]}
        tasks = {"T1": self._task()}
        dw._grant_review_file_paths(state, tasks, {"T1"}, {"T1"}, None)
        self.assertNotIn("grader/tests/case1.py", tasks["T1"]["files_allowed"])

    def test_forbidden_path_still_wins(self):
        state = {"issues": [dw._issue("补 tests/test_a.py", ["T1"], path="tests/test_a.py")]}
        tasks = {"T1": self._task(files_forbidden=["tests/**"])}
        dw._grant_review_file_paths(state, tasks, {"T1"}, {"T1"}, None)
        self.assertNotIn("tests/test_a.py", tasks["T1"]["files_allowed"])

    def test_unrelated_task_is_not_granted(self):
        state = {"issues": [dw._issue("补 tests/test_a.py", ["T2"], path="tests/test_a.py")]}
        tasks = {"T1": self._task(), "T2": self._task(task_id="T2")}
        dw._grant_review_file_paths(state, tasks, {"T1"}, {"T1"}, None)
        self.assertNotIn("tests/test_a.py", tasks["T1"]["files_allowed"])

    def test_already_allowed_path_is_not_duplicated(self):
        state = {"issues": [dw._issue("改 backend/order/service.py 并用 tests/test_a.py 验证",
                                      ["T1"], path="tests/test_a.py")]}
        tasks = {"T1": self._task()}
        dw._grant_review_file_paths(state, tasks, {"T1"}, {"T1"}, None)
        self.assertEqual(tasks["T1"]["files_allowed"].count("tests/test_a.py"), 1)

    def test_unconstrained_task_is_not_narrowed(self):
        # files_allowed 为空表示不约束；补一条反而会把任务限制成单文件，误伤其它合法写入。
        state = {"issues": [dw._issue("补 tests/test_a.py", ["T1"], path="tests/test_a.py")]}
        tasks = {"T1": self._task(files_allowed=[])}
        dw._grant_review_file_paths(state, tasks, {"T1"}, {"T1"}, None)
        self.assertEqual(tasks["T1"]["files_allowed"], [])


class RepairFilesAllowedUpdateTest(unittest.TestCase):
    """修复编排 updates 支持显式 files_allowed，且守外部卷子与 forbidden 护栏。"""

    def _ctx(self):
        state = {"external_suite": "", "issues": []}
        tasks = {"T1": {"task_id": "T1", "files_allowed": ["backend/order/**"],
                        "files_forbidden": [], "depends_on": [], "source_refs": [],
                        "description": "", "acceptance_criteria": [], "deliverable": "backend/order/service.py"}}
        requirements = {}
        return state, tasks, requirements

    def _apply(self, state, tasks, requirements, update):
        # 借用真实 _apply_repair 的 updates 分支：用最小 result 走完整流程会触发 replan，
        # 这里通过 patch pipeline 让它保留 tasks，从而只验证 updates 的字段处理。
        result = {"task_ids": ["T1"], "updates": [update], "splits": []}

        class FakePipeline:
            def reorchestrate(self, payload, cfg):
                return {"ok": True, "plan": {"blocked": []}, "tasks": payload["tasks"]}

            def dynamic_replan(self, payload, cfg, recorder=None):
                return {"ok": True, "plan": {"blocked": []}, "tasks": payload["tasks"]}

        fake_state = {**state, "tasks": list(tasks.values()), "spec": {"requirements": []},
                      "criteria": [], "plan": {}, "cycle": 1, "done": [], "status": "repair",
                      "history": [], "plan_history": [], "impact_scope": []}
        dw._apply_repair(fake_state, FakePipeline(), None, None, result, {"T1"},
                         set(), False)
        return fake_state

    def test_explicit_files_allowed_is_merged(self):
        state, tasks, requirements = self._ctx()
        fake_state = self._apply(state, tasks, requirements,
                                 {"task_id": "T1", "files_allowed": ["tests/test_a.py"]})
        self.assertIn("tests/test_a.py", fake_state["tasks"][0]["files_allowed"])

    def test_explicit_files_allowed_rejects_external_suite(self):
        state, tasks, requirements = self._ctx()
        state["external_suite"] = "grader/tests"
        fake_state = self._apply(state, tasks, requirements,
                                 {"task_id": "T1", "files_allowed": ["grader/tests/case1.py"]})
        self.assertNotIn("grader/tests/case1.py", fake_state["tasks"][0]["files_allowed"])

    def test_invalid_files_allowed_is_rejected(self):
        state, tasks, requirements = self._ctx()
        with self.assertRaises(ValueError):
            self._apply(state, tasks, requirements,
                        {"task_id": "T1", "files_allowed": "tests/test_a.py"})


class TestsBaselineRestoreTest(unittest.TestCase):
    """测试基线快照自愈：模型误改/误删测试时自动恢复，不再永久卡在 test_tampered。"""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name) / "workspace"
        (self.root / "tests").mkdir(parents=True)
        (self.root / "tests" / "test_a.py").write_text(
            "def test_a():\n    pass\n", encoding="utf-8")
        self.state = dw.start("# 规格原文", minimal_result())
        self.state["files"] = {"tests/test_a.py": ["T1"]}

    def tearDown(self):
        self._tmp.cleanup()

    def test_modified_test_is_auto_restored_from_snapshot(self):
        original = (self.root / "tests" / "test_a.py").read_text(encoding="utf-8")
        dw._tests_baseline(self.state, self.root)
        (self.root / "tests" / "test_a.py").write_text("def test_a():\n    assert False\n", encoding="utf-8")
        baseline, tampered = dw._tests_baseline(self.state, self.root)
        self.assertEqual(tampered, ["tests/test_a.py"])
        self.assertEqual((self.root / "tests" / "test_a.py").read_text(encoding="utf-8"), original)
        self.assertEqual(dw._tests_unresolved(self.root, baseline, tampered), [])
        _, again = dw._tests_baseline(self.state, self.root)
        self.assertEqual(again, [])

    def test_deleted_test_is_auto_restored_with_ownership(self):
        dw._tests_baseline(self.state, self.root)
        (self.root / "tests" / "test_a.py").unlink()
        self.state["files"].pop("tests/test_a.py")
        _, tampered = dw._tests_baseline(self.state, self.root)
        self.assertEqual(tampered, ["tests/test_a.py"])
        self.assertTrue((self.root / "tests" / "test_a.py").is_file())
        self.assertIn("tests/test_a.py", self.state["files"])

    def test_review_uses_restored_test_instead_of_blocking_tamper(self):
        dw._tests_baseline(self.state, self.root)
        (self.root / "tests" / "test_a.py").write_text("def test_a():\n    assert False\n", encoding="utf-8")
        issues, _ = dw._local_review(self.state, self.root)
        reasons = {issue.get("reason") for issue in issues}
        self.assertNotIn("test_tampered", reasons)
        self.assertIn("tests_restored", reasons)
        restored = next(issue for issue in issues if issue.get("reason") == "tests_restored")
        self.assertEqual(metrics.issue_severity(restored), "warning")


class ChecksManifestBaselineTest(unittest.TestCase):
    """验收清单冻结：不允许通过删检查项/降级检查把失败“关掉”。"""

    BASE = [
        {"id": "setup", "kind": "setup", "argv": ["python", "-c", "print(1)"]},
        {"id": "unit", "kind": "unit", "argv": ["python", "-c", "print(2)"]},
        {"id": "smoke", "kind": "smoke", "argv": ["python", "-c", "print(3)"]},
    ]

    def _write(self, root, commands):
        (root / "workflow-checks.json").write_text(
            json.dumps({"commands": commands}, ensure_ascii=False), encoding="utf-8")

    def test_manifest_is_frozen_on_first_valid_check(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "workspace"
            root.mkdir()
            self._write(root, self.BASE)
            commands, info = dw._checks_baseline(root, web_product=False)
            self.assertIsNone(info)
            self.assertEqual([c["id"] for c in commands], ["setup", "unit", "smoke"])

    def test_removed_baseline_command_is_auto_restored(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "workspace"
            root.mkdir()
            self._write(root, self.BASE)
            dw._checks_baseline(root, web_product=False)
            self._write(root, self.BASE[1:])
            commands, info = dw._checks_baseline(root, web_product=False)
            self.assertTrue(info and info["restored"])
            self.assertEqual([c["id"] for c in commands], ["setup", "unit", "smoke"])
            self.assertEqual(json.loads((root / "workflow-checks.json").read_text(encoding="utf-8"))["commands"],
                             self.BASE)

    def test_write_guard_rejects_dropping_baseline_command(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "workspace"
            root.mkdir()
            self._write(root, self.BASE)
            dw._checks_baseline(root, web_product=False)
            state = {"web_product": False, "required_check_kinds": None}
            problem = dw._checks_write_problem(
                root, json.dumps({"commands": self.BASE[1:]}), state)
            self.assertIn("setup", problem)
            allowed = self.BASE + [{"id": "extra", "kind": "unit", "argv": ["python", "-c", "print(4)"]}]
            self.assertEqual(dw._checks_write_problem(root, json.dumps({"commands": allowed}), state), "")


class ProjectCommandEnvironmentTest(unittest.TestCase):
    """项目命令的 Python 运行环境：能 import 项目根包、能识别环境缺依赖。"""

    def test_script_in_subdir_can_import_project_root_module(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "greet.py").write_text("def hello():\n    return 'hi'\n", encoding="utf-8")
            (root / "scripts").mkdir()
            (root / "scripts" / "check.py").write_text(
                "import greet\nassert greet.hello() == 'hi'\nprint('OK')\n", encoding="utf-8")
            manifest = {"commands": [
                {"id": "unit", "kind": "unit", "argv": ["python", "scripts/check.py"]},
                {"id": "smoke", "kind": "smoke", "argv": ["python", "scripts/check.py"]},
            ]}
            (root / product_checks.MANIFEST).write_text(json.dumps(manifest), encoding="utf-8")
            evidence = product_checks.run(root, web_product=False)
            self.assertEqual([(item["command_id"], item["ok"]) for item in evidence],
                             [("unit", True), ("smoke", True)], evidence)

    def test_missing_declared_dependency_is_marked_environment_not_code(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "requirements.txt").write_text("definitely-missing-pkg-xyz==1.0\n", encoding="utf-8")
            manifest = {"commands": [
                {"id": "unit", "kind": "unit",
                 "argv": ["python", "-c", "import definitely_missing_pkg_xyz"]},
                {"id": "smoke", "kind": "smoke", "argv": ["python", "-c", "print('ok')"]},
            ]}
            (root / product_checks.MANIFEST).write_text(json.dumps(manifest), encoding="utf-8")
            with mock.patch.object(product_checks, "_auto_install", return_value=(False, "离线")):
                evidence = product_checks.run(root, web_product=False)
            self.assertFalse(evidence[0]["ok"])
            self.assertEqual(evidence[0]["environment"]["kind"], "missing_python_module")
            self.assertEqual(evidence[0]["environment"]["module"], "definitely_missing_pkg_xyz")

    def test_diagnosis_ignores_local_project_module(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "backend").mkdir()
            self.assertIsNone(product_checks.diagnose_environment(
                "ModuleNotFoundError: No module named 'backend'", root))
            self.assertIsNone(product_checks.diagnose_environment(
                "ModuleNotFoundError: No module named 'requests'", root))

    def test_diagnosis_detects_playwright_and_browser(self):
        with tempfile.TemporaryDirectory() as tmp:
            diag = product_checks.diagnose_environment(
                "ModuleNotFoundError: No module named 'playwright'", Path(tmp))
            self.assertEqual(diag["kind"], "missing_python_module")
            self.assertEqual(diag["module"], "playwright")
        browser = product_checks.diagnose_environment(
            "Executable doesn't exist at C:/.../chromium; run playwright install chromium", None)
        self.assertEqual(browser["kind"], "missing_browser")

    def test_environment_issue_goes_waiting_instead_of_repair(self):
        state = dw.start("# 规格原文", minimal_result())
        issue = {**dw._issue("运行环境缺少依赖", ["T1"]), "reason": "environment_dependency"}
        dw._failed(state, [issue])
        self.assertEqual(state["status"], "waiting")
        self.assertTrue(state.get("waiting_for_environment"))
        self.assertEqual(metrics.issue_severity(issue), "blocking")

    def test_review_retry_reason_detects_environment_failure(self):
        state = dw.start("# 规格原文", minimal_result())
        state.update(status="waiting", allow_tests=True, cycle=1)
        state["history"].append({"cycle": 1, "issues": [], "evidence": [{
            "kind": "project_command", "command_kind": "browser", "ok": False,
            "environment": {"kind": "missing_browser"}}]})
        self.assertEqual(dw.review_retry_reason(state), "运行环境缺少依赖")


if __name__ == "__main__":
    unittest.main()
