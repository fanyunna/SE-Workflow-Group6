"""真实执行引擎回归测试：
1. 形态检测：小程序/python/默认 web；
2. 离线模板模式：全任务完成、文件落盘、index.html/main.py 组装、manifest 写入；
3. 重试逻辑：假 LLM 第一次失败重试后成功；连续失败标记 fail 并把下游置 block；
4. 路径安全：模型返回 ../ 越界路径被拒，不写出构建目录；
5. 续跑：done_ids 命中的任务跳过不重复生成；
6. 演练语义对齐：事件流包含 start/done/fail/block。
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from executor import (
    EXEC_SYSTEM,
    detect_project_kind,
    execute,
    plan_task_file,
    _safe_relpath,
    _task_prompt,
)
from llm import LLMError


def _task(tid, title="任务", kind="frontend", deps=None, role="frontend"):
    return {
        "task_id": tid,
        "title": title,
        "description": f"{title}的描述",
        "kind": kind,
        "suggested_role": role,
        "deliverable": f"{title}交付物",
        "acceptance_criteria": ["验收点1", "验收点2"],
        "depends_on": deps or [],
    }


PLAN2 = {
    "batches": [
        {"batch_index": 1, "task_ids": ["T1"]},
        {"batch_index": 2, "task_ids": ["T2"]},
    ]
}


class FakeClient:
    """可编程假 LLM：fail_times 次抛错，之后返回合法 JSON。"""

    def __init__(self, fail_times=0, bad_path=False):
        self.fail_times = fail_times
        self.bad_path = bad_path
        self.calls = 0

    def chat_json(self, system, user):
        self.calls += 1
        if self.calls <= self.fail_times:
            raise LLMError("模拟网络失败")
        rel = "../../evil.js" if self.bad_path else "sections/01-x.html"
        return {"files": [{"path": rel, "content": "<section>ok</section>"}]}


class TestKindDetection(unittest.TestCase):
    def test_miniprogram(self):
        self.assertEqual(detect_project_kind("# 点餐小程序 微信下单"), "miniprogram")

    def test_python(self):
        self.assertEqual(detect_project_kind("# 数据分析脚本 用 python 爬虫"), "python")

    def test_default_web(self):
        self.assertEqual(detect_project_kind("# 在线社区平台 页面 前端"), "web")
        self.assertEqual(detect_project_kind(""), "web")


class TestSafeRelpath(unittest.TestCase):
    def test_reject_traversal(self):
        self.assertIsNone(_safe_relpath("../../evil.js"))
        self.assertIsNone(_safe_relpath("a/../../b.js"))

    def test_reject_absolute(self):
        self.assertIsNone(_safe_relpath("C:/windows/system32/x.js"))
        self.assertIsNone(_safe_relpath("/etc/passwd"))

    def test_accept_normal(self):
        self.assertEqual(_safe_relpath("sections/01-首页.html"), "sections/01-首页.html")

    def test_accept_deep_frontend_path(self):
        # 前端工程常见 5–7 层目录，不能因深度上限被误判为“无效的工作区路径”
        path = "frontend/src/pages/Upload/UploadPage.tsx"
        self.assertEqual(_safe_relpath(path), path)
        self.assertEqual(_safe_relpath("frontend/src/api/upload.ts"), "frontend/src/api/upload.ts")
        self.assertEqual(_safe_relpath("frontend/src/app/@types/[id]/page.tsx"),
                         "frontend/src/app/@types/[id]/page.tsx")


class TestPlanTaskFile(unittest.TestCase):
    def test_web_kinds(self):
        self.assertTrue(plan_task_file(_task("T1", kind="frontend"), 1, "web").startswith("sections/"))
        self.assertTrue(plan_task_file(_task("T2", kind="backend", role="backend"), 2, "web").startswith("scripts/"))
        self.assertTrue(plan_task_file(_task("T3", kind="test"), 3, "web").startswith("tests/"))

    def test_python_kind(self):
        self.assertTrue(plan_task_file(_task("T1", kind="backend"), 1, "python").startswith("src/"))
        self.assertTrue(plan_task_file(_task("T2", kind="test"), 2, "python").startswith("tests/test_"))

    def test_deliverable_takes_priority(self):
        # 交付物是任务契约的一部分：执行端必须按它落盘，不能另拼一个路径。
        task = _task("T1", kind="backend", role="backend")
        task["deliverable"] = "app/api/auth.py"
        self.assertEqual(plan_task_file(task, 3, "python"), "app/api/auth.py")

    def test_unusable_deliverable_falls_back(self):
        # 目录、通配、形态不符都不算可落盘的交付物，回退到任务专属路径。
        task = _task("T1", kind="backend", role="backend")
        for bad in ("app/", "app/*.py", "app/api/auth.md", "app/api"):
            task["deliverable"] = bad
            self.assertTrue(plan_task_file(task, 3, "python").startswith("src/"), bad)

    def test_deliverable_with_description_is_salvaged(self):
        # 模型常把交付物写成「路径：说明」或「a、b」，要取第一段路径而不是整段。
        task = _task("T1", kind="frontend", role="frontend")
        task["deliverable"] = "js/storage.js：loadTodos()/saveTodos() 实现"
        self.assertEqual(plan_task_file(task, 2, "web"), "js/storage.js")
        task["deliverable"] = "index.html、css/style.css"
        self.assertEqual(plan_task_file(task, 5, "web"), "index.html")
        task["deliverable"] = "docs/todo-data-contract.md：字段定义、键名、序列化格式"
        self.assertEqual(plan_task_file(task, 1, "web"), "docs/todo-data-contract.md")


class _ScopeClient:
    """固定返回主文件 + 一个额外文件，用于验证写入范围是否真的拦在落盘前。"""

    def __init__(self, extra: str):
        self.extra = extra

    def chat_json(self, system, user):
        return {"files": [
            {"path": "app/api/auth.py", "content": "def login():\n    return True\n"},
            {"path": self.extra, "content": "x = 1\n"},
        ]}

    def chat(self, messages):
        return "def login():\n    return True\n"


class TestExecuteScope(unittest.TestCase):
    """编排 -> 执行：交付物路径与 files_allowed/files_forbidden 必须被执行端消费。"""

    def _run(self, extra, allowed, forbidden=None, parallel=1):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        out = os.path.join(tmp.name, "build")
        task = {
            "task_id": "T-01", "title": "登录接口", "description": "", "kind": "backend",
            "suggested_role": "backend", "deliverable": "app/api/auth.py",
            "acceptance_criteria": ["可登录"], "depends_on": [],
            "files_allowed": allowed, "files_forbidden": forbidden or [],
        }
        plan = {"batches": [{"batch_index": 1, "parallel_limit": parallel, "task_ids": ["T-01"]}]}
        res = execute([task], plan, "# 演示\npython 脚本", out, client=_ScopeClient(extra), verify=False)
        return res, out

    def test_deliverable_path_is_used_and_scope_enforced(self):
        res, out = self._run("app/api/other.py", ["app/api/auth.py"])
        self.assertIn("app/api/auth.py", res["files"])
        self.assertFalse(os.path.isfile(os.path.join(out, "app/api/other.py")))
        self.assertEqual(res["task_results"][0]["status"], "done")
        self.assertTrue(res["task_results"][0]["rejected_files"])

    def test_forbidden_path_rejected_even_if_allowed(self):
        res, out = self._run("app/api/legacy.py", ["app/**"], forbidden=["app/api/legacy.py"])
        self.assertFalse(os.path.isfile(os.path.join(out, "app/api/legacy.py")))
        self.assertIn("app/api/auth.py", res["files"])

    def test_serial_execution_is_labeled_with_declared_parallelism(self):
        res, _ = self._run("app/api/other.py", ["app/api/auth.py"], parallel=3)
        self.assertEqual(res["execution_mode"], "serial")
        self.assertEqual(res["declared_parallel"], 3)
        self.assertTrue(any("并行度 3" in e["message"] for e in res["events"]))


class TestExecuteOffline(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.out = os.path.join(self.tmp.name, "build")
        self.tasks = [
            _task("T1", "首页模块", kind="frontend"),
            _task("T2", "数据服务", kind="backend", deps=["T1"], role="backend"),
        ]
        self.res = execute(self.tasks, PLAN2, "# 在线社区平台\n页面与数据", self.out, client=None)

    def tearDown(self):
        self.tmp.cleanup()

    def test_all_done(self):
        self.assertTrue(self.res["ok"])
        self.assertEqual(self.res["failed_task_ids"], [])
        self.assertEqual(self.res["mode"], "offline-template")

    def test_files_written(self):
        for rel in self.res["files"]:
            self.assertTrue(os.path.isfile(os.path.join(self.out, *rel.split("/"))), rel)

    def test_index_assembled(self):
        self.assertIn("index.html", self.res["files"])
        html = open(os.path.join(self.out, "index.html"), encoding="utf-8").read()
        self.assertIn("<h2>首页模块</h2>", html)
        self.assertNotIn("data-src=", html)

    def test_case_a_has_interactive_preview_without_frontend_artifacts(self):
        with tempfile.TemporaryDirectory() as out:
            execute([], {}, "# 产品：轻社区 App（案例A）", out)
            with open(os.path.join(out, "index.html"), encoding="utf-8") as entry:
                html = entry.read()
            self.assertIn('id="post"', html)
            self.assertIn('id="review"', html)
            self.assertNotIn("data-src=", html)

    def test_manifest(self):
        m = json.load(open(os.path.join(self.out, "manifest.json"), encoding="utf-8"))
        self.assertEqual(m["kind"], "web")
        self.assertEqual(len(m["task_results"]), 2)

    def test_events_semantics(self):
        types = [e["event_type"] for e in self.res["events"]]
        self.assertIn("start", types)
        self.assertIn("done", types)
        self.assertNotIn("fail", types)
        self.assertNotIn("block", types)


class TestExecutePythonKind(unittest.TestCase):
    def test_main_assembled(self):
        with tempfile.TemporaryDirectory() as tmp:
            tasks = [_task("T1", "清洗模块", kind="backend", role="backend")]
            plan = {"batches": [{"batch_index": 1, "task_ids": ["T1"]}]}
            res = execute(tasks, plan, "# 数据分析脚本 python", tmp, client=None)
            self.assertIn("main.py", res["files"])
            main = open(os.path.join(tmp, "main.py"), encoding="utf-8").read()
            self.assertIn("importlib", main)
            self.assertIn("src.01-", main)


class TestExecuteReworkFeedback(unittest.TestCase):
    """上一轮验证失败的证据要注入写码 prompt，支持'测试失败→定向返工'。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.out = os.path.join(self.tmp.name, "build")
        self.task = _task("T1", "首页模块", kind="frontend")
        self.plan = {"batches": [{"batch_index": 1, "task_ids": ["T1"]}]}

    def tearDown(self):
        self.tmp.cleanup()

    def test_feedback_injected_into_prompt_and_recorded(self):
        class RecordingClient(FakeClient):
            def __init__(self):
                super().__init__()
                self.prompts = []

            def chat_json(self, system, user):
                self.prompts.append(user)
                return super().chat_json(system, user)

        client = RecordingClient()
        feedback = [{"name": "14_2 BasicStyling", "detail": "判定失败：无样式"}]
        res = execute([self.task], self.plan, "# 社区平台", self.out,
                      client=client, feedback=feedback)
        self.assertTrue(res["ok"])
        self.assertTrue(any("返工要求" in p and "BasicStyling" in p for p in client.prompts))
        self.assertEqual(res["rework_feedback"], feedback)
        m = json.load(open(os.path.join(self.out, "manifest.json"), encoding="utf-8"))
        self.assertEqual(m["rework_feedback"], feedback)

    def test_no_feedback_keeps_backward_compat(self):
        res = execute([self.task], self.plan, "# 社区平台", self.out, client=FakeClient())
        self.assertTrue(res["ok"])
        self.assertIsNone(res.get("rework_feedback"))

    def test_check_summary_exposes_failing_checks_without_changing_ok(self):
        res = execute([self.task], self.plan, "# 社区平台", self.out, client=FakeClient())
        self.assertTrue(res["ok"])
        summary = res["check_summary"]
        self.assertIn("业务验收", summary["failed"])
        self.assertIn("应用启动", summary["unverified"])
        self.assertNotIn("业务验收", summary["passed"])
        m = json.load(open(os.path.join(self.out, "manifest.json"), encoding="utf-8"))
        self.assertEqual(m["check_summary"], summary)


class TestExecuteRetryAndFailure(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.out = os.path.join(self.tmp.name, "build")
        self.tasks = [
            _task("T1", "首页模块", kind="frontend"),
            _task("T2", "依赖模块", kind="frontend", deps=["T1"]),
        ]

    def tearDown(self):
        self.tmp.cleanup()

    def test_retry_then_success(self):
        client = FakeClient(fail_times=1)
        res = execute(self.tasks, PLAN2, "# 社区平台", self.out, client=client)
        self.assertTrue(res["ok"])
        self.assertEqual(res["retried_task_ids"], ["T1"])
        self.assertIn("info", [e["event_type"] for e in res["events"]])
        self.assertEqual(client.calls, 3)  # T1 两次 + T2 一次

    def test_incomplete_json_retries_as_a_single_raw_file(self):
        from llm import IncompleteModelOutput

        class IncompleteJsonClient(FakeClient):
            def chat_json(self, system, user):
                raise IncompleteModelOutput("Unterminated string")

            def chat(self, messages):
                return "<section>已恢复生成</section>"

        res = execute(self.tasks, PLAN2, "# 社区平台", self.out, client=IncompleteJsonClient())
        self.assertTrue(res["ok"])
        self.assertEqual(res["retried_task_ids"], ["T1", "T2"])
        with open(os.path.join(self.out, "index.html"), encoding="utf-8") as entry:
            self.assertIn("<section>已恢复生成</section>", entry.read())

    def test_fail_blocks_downstream(self):
        client = FakeClient(fail_times=99)
        res = execute(self.tasks, PLAN2, "# 社区平台", self.out, client=client)
        self.assertFalse(res["ok"])
        self.assertEqual(res["failed_task_ids"], ["T1"])
        by_id = {r["task_id"]: r for r in res["task_results"]}
        self.assertEqual(by_id["T2"]["status"], "blocked")
        types = [e["event_type"] for e in res["events"]]
        self.assertIn("fail", types)
        self.assertIn("block", types)

    def test_bad_llm_path_rejected(self):
        # 模型给越界路径：文件全部无效 → 视为失败并重试 → 第二次给合法路径 → 成功
        client = FakeClient()
        calls = {"n": 0}

        def chat(system, user):
            calls["n"] += 1
            if calls["n"] % 2 == 1:
                return {"files": [{"path": "../evil.js", "content": "x"}]}
            return {"files": [{"path": "sections/01-ok.html", "content": "<section>ok</section>"}]}

        client.chat_json = chat
        res = execute(self.tasks[:1], {"batches": [{"batch_index": 1, "task_ids": ["T1"]}]}, "# 社区平台", self.out, client=client)
        self.assertTrue(res["ok"])
        self.assertEqual(res["retried_task_ids"], ["T1"])
        self.assertFalse(os.path.isfile(os.path.join(self.out, "evil.js")))
        self.assertTrue(os.path.isfile(os.path.join(self.out, "sections", "01-ok.html")))

    def test_done_ids_skip(self):
        res = execute(self.tasks, PLAN2, "# 社区平台", self.out, client=None, done_ids=["T1"])
        by_id = {r["task_id"]: r for r in res["task_results"]}
        self.assertTrue(by_id["T1"].get("skipped"))
        self.assertEqual(by_id["T2"]["status"], "done")
        skipped_evts = [e for e in res["events"] if "续跑" in e["message"]]
        self.assertEqual(len(skipped_evts), 1)

    def test_max_tasks_defers_rest(self):
        res = execute(self.tasks, PLAN2, "# 社区平台", self.out, client=None, max_tasks=1)
        by_id = {r["task_id"]: r for r in res["task_results"]}
        self.assertEqual(by_id["T1"]["status"], "done")
        self.assertEqual(by_id["T2"]["status"], "deferred")
        self.assertEqual(res["deferred_task_ids"], ["T2"])
        self.assertEqual(res["failed_task_ids"], [])   # 延后不算失败
        self.assertTrue(res["ok"])


class TestJsonSalvage(unittest.TestCase):
    """模型回包 JSON 坏掉时的处理：先本地修（零 token），修不好才定向重发。"""

    def test_repairs_truncated_object_without_extra_call(self):
        from llm import _repair_truncated
        obj = _repair_truncated('{"action": "write", "path": "a.py", "content": "pri')
        self.assertIsInstance(obj, dict)
        self.assertEqual(obj.get("action"), "write")

    def test_repairs_trailing_comma(self):
        from llm import _repair_truncated
        obj = _repair_truncated('{"action": "read", "path": "a.py",')
        self.assertEqual(obj.get("path"), "a.py")

    def test_missing_comma_is_patched_without_losing_fields(self):
        """少个逗号时必须补逗号，不能靠"删掉后面的内容"蒙过去（那样动作会少 path）。"""
        from llm import _repair_truncated
        good = '{"action": "write", "path": "money.py", "content": "%s"}' % ("x" * 380)
        cut = good.index(', "content"')
        broken = good[:cut] + good[cut + 1:]
        fixed = _repair_truncated(broken)
        self.assertIsInstance(fixed, dict)
        self.assertEqual(fixed.get("path"), "money.py")
        self.assertEqual(len(fixed.get("content", "")), 380)

    def test_hopeless_input_is_not_patched_into_half_an_action(self):
        """修不好就明说修不好：不许产出"看着能解析、其实少了字段"的半截动作。"""
        from llm import _NO_REPAIR, _repair_truncated
        self.assertIs(_repair_truncated('{"action": "write", "path": '), _NO_REPAIR)

    def test_repairs_when_tail_is_garbage(self):
        from llm import _repair_truncated
        obj = _repair_truncated('{"action": "list"} 以上是本次操作说明')
        self.assertEqual(obj.get("action"), "list")

    def test_unrepairable_returns_sentinel(self):
        from llm import _NO_REPAIR, _repair_truncated
        self.assertIs(_repair_truncated("这段完全没有 JSON"), _NO_REPAIR)

    def test_second_turn_only_excerpts_error_area(self):
        """重发时回贴的原文必须是片段，不是整段（避免无意义烧 token）。"""
        from llm import _error_excerpt
        text = "x" * 5000 + '{"a": 1,}'
        excerpt = _error_excerpt(text, "JSON 解析失败：Expecting ',' delimiter: line 1 column 5003 (char 5002)")
        self.assertLess(len(excerpt), 400)
        self.assertIn("第 5003 字符附近", excerpt)


class TestStyleContractAndRepair(unittest.TestCase):
    def test_prompt_carries_existing_style_contract(self):
        self.assertIn("每个 CSS class", EXEC_SYSTEM)
        prompt = _task_prompt(
            "# 规格", _task("T1", "首页模块"), "sections/01-x.html", "web",
            ["sections/00-base.html"], style_classes=["card", "hero"],
        )
        self.assertIn("【已有样式契约", prompt)
        self.assertIn(".hero", prompt)
        self.assertIn("必须在当前文件 <style>", prompt)

    def test_prompt_does_not_silently_truncate_spec(self):
        """长规格完整进 prompt，并逐条列出需求清单，不再只取前 4000 字。"""
        tail = "尾巴上的关键需求标记 NEVER_TRUNCATE_THIS_REQUIREMENT"
        spec = "# 社区平台\n\n## 功能模块\n\n### 尾模块\n\n- R-001 " + ("说明" * 2500) + "\n- R-002 " + tail
        prompt = _task_prompt(spec, _task("T1", "首页模块"), "index.html", "web", [])
        self.assertIn(tail, prompt)
        self.assertIn("【需求清单", prompt)
        self.assertIn("R-002", prompt)

    def test_style_gap_triggers_repair_and_recheck(self):
        class StyleClient(FakeClient):
            def __init__(self):
                super().__init__()
                self.prompts = []

            def chat_json(self, system, user):
                self.prompts.append(user)
                if len(self.prompts) == 1:
                    return {"files": [{"path": "sections/01-x.html",
                                       "content": '<section class="ghost">x</section>'}]}
                return {"files": [{"path": "sections/99-style-contract.html",
                                   "content": "<section><style>.ghost{color:red}</style></section>"}]}

        client = StyleClient()
        with tempfile.TemporaryDirectory() as out:
            res = execute([_task("T1", "首页模块")],
                          {"batches": [{"batch_index": 1, "task_ids": ["T1"]}]},
                          "# 社区平台", out, client=client)
            self.assertTrue(res["ok"])
            self.assertEqual(res["style_gaps"], [])
            self.assertTrue(res["style_repaired"])
            self.assertEqual(len(client.prompts), 2)
            self.assertIn("未定义 class", client.prompts[1])
            html = open(os.path.join(out, "index.html"), encoding="utf-8").read()
            self.assertIn(".ghost{color:red}", html)
            check = next(c for c in res["checks"] if c["name"] == "样式类一致性")
            self.assertTrue(check["ok"])

    def test_unrepaired_style_gap_is_not_ok(self):
        class AlwaysMissing(FakeClient):
            def chat_json(self, system, user):
                return {"files": [{"path": "sections/01-x.html",
                                   "content": '<section class="ghost">x</section>'}]}

        with tempfile.TemporaryDirectory() as out:
            res = execute([_task("T1", "首页模块")],
                          {"batches": [{"batch_index": 1, "task_ids": ["T1"]}]},
                          "# 社区平台", out, client=AlwaysMissing())
            self.assertFalse(res["ok"])
            self.assertEqual(res["style_gaps"], ["ghost"])
            check = next(c for c in res["checks"] if c["name"] == "样式类一致性")
            self.assertIs(check["ok"], False)
            self.assertIn(".ghost", check["detail"])


class PlanInputGuardTest(unittest.TestCase):
    """执行入口的两道核对：输入自洽 + 计划来源可信。"""

    @staticmethod
    def _t(tid, status="ready", deps=None):
        return {"task_id": tid, "title": tid, "role": "backend",
                "deliverable": f"src/{tid}.py", "module": "后端",
                "depends_on": deps or [], "status": status}

    def test_consistent_plan_passes(self):
        import app
        tasks = [self._t("T-01"), self._t("T-02", deps=["T-01"]),
                 self._t("T-03"), self._t("T-04", status="done")]
        plan = {"batches": [{"batch_index": 1, "task_ids": ["T-01"]},
                            {"batch_index": 2, "task_ids": ["T-02"]}],
                "blocked": [{"task_id": "T-03", "reason": "待确认"}]}
        self.assertEqual(app._plan_input_errors(tasks, plan), [])

    def test_unknown_and_duplicate_task_ids_are_rejected(self):
        import app
        tasks = [self._t("T-01"), self._t("T-01")]
        plan = {"batches": [{"batch_index": 1, "task_ids": ["T-01", "T-99"]}]}
        errors = "；".join(app._plan_input_errors(tasks, plan))
        self.assertIn("重复", errors)
        self.assertIn("不存在", errors)

    def test_task_dropped_from_plan_is_rejected(self):
        import app
        tasks = [self._t("T-01"), self._t("T-02")]
        plan = {"batches": [{"batch_index": 1, "task_ids": ["T-01"]}]}
        errors = "；".join(app._plan_input_errors(tasks, plan))
        self.assertIn("T-02", errors)

    def test_signature_ignores_order_and_runtime_fields(self):
        import app
        first = [self._t("T-01"), self._t("T-02", deps=["T-01"])]
        second = [dict(self._t("T-02", deps=["T-01"]), status="done", error="x"),
                  self._t("T-01")]
        self.assertEqual(app._task_signature(first), app._task_signature(second))
        changed = [self._t("T-01"), dict(self._t("T-02"), deliverable="app/x.py")]
        self.assertNotEqual(app._task_signature(first), app._task_signature(changed))

    def test_provenance_matches_recorded_run(self):
        import app
        from observability import RunRecorder
        with tempfile.TemporaryDirectory() as root:
            with patch.object(app, "ROOT", root):
                tasks = [self._t("T-01"), self._t("T-02")]
                rec = RunRecorder.start(root, template="run", config={}, label="probe")
                rec.save_artifact("tasks.json", tasks)
                rec.save_artifact("plan_v1.json", {"batches": []})
                rec.finish(status="ok")
                self.assertEqual(app._plan_provenance(rec.run_id, tasks)[0], "verified")
                other = [self._t("T-01"), dict(self._t("T-02"), deliverable="app/x.py")]
                self.assertEqual(app._plan_provenance(rec.run_id, other)[0], "mismatch")

    def test_provenance_degrades_without_run(self):
        import app
        self.assertEqual(app._plan_provenance("", [self._t("T-01")])[0], "no_run")
        from observability import RunRecorder
        with tempfile.TemporaryDirectory() as root:
            with patch.object(app, "ROOT", root):
                rec = RunRecorder.start(root, template="run", config={}, label="probe")
                rec.finish(status="ok")
                self.assertEqual(app._plan_provenance(rec.run_id, [self._t("T-01")])[0], "no_record")


if __name__ == "__main__":
    unittest.main()
