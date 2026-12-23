import os
import unittest
from unittest.mock import patch
from pathlib import Path
from tempfile import TemporaryDirectory
import shutil

from config import LLMConfig
from executor import execute
from workflow_benchmark import evaluate
from quality_checks import browser_checks, report, style_class_gaps


class QualityChecksTest(unittest.TestCase):
    def test_browser_check_reports_unverified_without_node(self):
        if shutil.which("node"):
            self.skipTest("本机有 Node.js，改由真实浏览器用例覆盖")
        results = browser_checks("<h1>x</h1>")
        self.assertEqual(len(results), 1)
        self.assertIsNone(results[0]["ok"], "检查器不可用必须是未验证，不能假装通过或失败")
        self.assertIn("浏览器环境", results[0]["name"])

    @unittest.skipUnless(shutil.which("node") and os.getenv("WF_BROWSER_TEST") == "1",
                         "需要 Node.js、Playwright 和 Edge")
    def test_browser_detects_broken_delete(self):
        html = """<h1>Tasks</h1><input id=item><button id=save>Save</button><div id=records></div>
        <script>
        function render() {
          records.textContent = localStorage.getItem('value') || '';
          if (records.textContent) {
            const button = document.createElement('button');
            button.dataset.delete = '1';
            button.textContent = 'Delete';
            button.onclick = () => { localStorage.clear(); render(); };
            records.append(button);
          }
        }
        save.onclick = () => {
          if (item.value.trim()) { localStorage.setItem('value', item.value); render(); }
        };
        render();
        </script>"""
        for page in [html, html.replace("localStorage.clear()", "void 0")]:
            results = browser_checks(page, "Sample 123", "Tasks")
            self.assertEqual([c["ok"] for c in results], [True] * 4 + [page == html], results)

    def test_business_acceptance_without_evidence_is_incomplete(self):
        with TemporaryDirectory() as root:
            result = execute([], {}, "# 规格", root, client=None)
            item = next(c for c in result["checks"] if c["name"] == "业务验收")
            self.assertIs(item["ok"], False)
            self.assertIn("未绑定", item["detail"])

    def test_business_acceptance_uses_bound_evidence(self):
        with TemporaryDirectory() as root:
            passing = report([], {}, [], root, "web", "# 规格",
                             evidence=[{"name": "unit", "ok": True, "detail": "3 passed"}])
            item = next(c for c in passing if c["name"] == "业务验收")
            self.assertIs(item["ok"], True)
            self.assertIn("unit", item["detail"])

            failing = report([], {}, [], root, "web", "# 规格",
                             evidence=[{"name": "unit", "ok": True},
                                       {"name": "browser", "ok": False}])
            item = next(c for c in failing if c["name"] == "业务验收")
            self.assertIs(item["ok"], False)
            self.assertIn("browser", item["detail"])

    def test_execute_passes_evidence_to_report(self):
        with TemporaryDirectory() as root:
            result = execute([], {}, "# 规格", root, client=None,
                             evidence=[{"name": "smoke", "ok": True}])
            item = next(c for c in result["checks"] if c["name"] == "业务验收")
            self.assertIs(item["ok"], True)

    def test_syntax_failure_feedback_and_retest(self):
        class Generator:
            def __init__(self):
                self.prompts = []

            def chat_json(self, system, user):
                self.prompts.append(user)
                source = "def broken(" if len(self.prompts) == 1 else "def fixed(): return 1"
                return {"files": [{"path": "src/model.py", "content": source}]}

        generator = Generator()
        with TemporaryDirectory() as root:
            result = execute([dict(task_id="T1", title="model", acceptance_criteria=["valid"])],
                             {"batches": [dict(batch_index=1, task_ids=["T1"])]},
                             "# Python CLI", root, client=generator)
            self.assertIn("语法检查失败", generator.prompts[1])
            self.assertEqual(result["retried_task_ids"], ["T1"])
            self.assertIn("fixed", Path(root, "src/model.py").read_text())
            self.assertTrue(any(c["name"] == "T1 语法" and c["ok"] for c in result["checks"]))

    @patch("workflow_benchmark.generate", return_value="<html></html>")
    @patch("workflow_benchmark.browser_checks")
    def test_failed_business_check_only_repairs_group_c(self, checks, generate):
        checks.side_effect = [[dict(name="删除", ok=False)], [dict(name="删除", ok=True)]]
        result = evaluate("救助上报", "C", LLMConfig(api_key="fake"))
        self.assertEqual(len(result["rounds"]), 2)
        self.assertIn("删除", generate.call_args.args[2])
        checks.side_effect = [[dict(name="删除", ok=False)]]
        self.assertEqual(len(evaluate("救助上报", "B", LLMConfig(api_key="fake"))["rounds"]), 1)

    def test_style_class_gaps_scans_html_and_js(self):
        with TemporaryDirectory() as root:
            (Path(root) / "sections").mkdir()
            (Path(root) / "scripts").mkdir()
            (Path(root) / "sections" / "01-page.html").write_text(
                '<style>.defined{color:red}.combo .part{color:blue}.detail-notice{}</style>'
                '<section class="defined"><div class="missing"></div></section>',
                encoding="utf-8",
            )
            (Path(root) / "scripts" / "01.js").write_text(
                'html += \'<button class="js-missing">x</button>\';\n'
                "el.className = 'other-missing';\n"
                "el.className = 'detail-notice is-' + kind;\n"
                "el.classList.add('listed-missing');\n",
                encoding="utf-8",
            )
            self.assertEqual(
                style_class_gaps(root),
                ["js-missing", "listed-missing", "missing", "other-missing"],
            )
            (Path(root) / "sections" / "02-style.html").write_text(
                "<style>.missing{}.js-missing{}.listed-missing{}.other-missing{}</style>",
                encoding="utf-8",
            )
            self.assertEqual(style_class_gaps(root), [])

    def test_report_records_style_class_consistency(self):
        with TemporaryDirectory() as root:
            (Path(root) / "sections").mkdir()
            (Path(root) / "sections" / "01-page.html").write_text(
                '<section class="ghost">x</section>', encoding="utf-8"
            )
            item = next(c for c in report([], {}, [], root, "web", "# 规格")
                        if c["name"] == "样式类一致性")
            self.assertIs(item["ok"], False)
            self.assertIn(".ghost", item["detail"])
            (Path(root) / "sections" / "02-style.html").write_text(
                "<style>.ghost{color:red}</style>", encoding="utf-8"
            )
            item = next(c for c in report([], {}, [], root, "web", "# 规格")
                        if c["name"] == "样式类一致性")
            self.assertIs(item["ok"], True)

    def test_gate_pending_block_is_not_dependency_error(self):
        tasks = [{"task_id": "T1", "acceptance_criteria": ["ok"]},
                 {"task_id": "T2", "acceptance_criteria": ["ok"], "depends_on": []}]
        plan = {"batches": [{"batch_index": 1, "task_ids": ["T1"]}],
                "blocked": [{"task_id": "T2", "reason": "待确认：无规格出处（未引用任何需求编号）"}]}
        with TemporaryDirectory() as root:
            checks = report(tasks, plan, [], root, "web", "# 规格")
            dep = next(c for c in checks if c["name"] == "依赖顺序")
            self.assertIs(dep["ok"], True)
            self.assertNotIn("T2", dep["detail"])
            blocked = next(c for c in checks if c["name"] == "阻塞任务")
            self.assertIsNone(blocked["ok"])
            self.assertIn("无规格出处", blocked["detail"])

    def test_real_dependency_block_still_fails(self):
        tasks = [{"task_id": "T1", "acceptance_criteria": ["ok"]},
                 {"task_id": "T2", "acceptance_criteria": ["ok"], "depends_on": ["NOPE"]}]
        plan = {"batches": [{"batch_index": 1, "task_ids": ["T1"]}],
                "blocked": [{"task_id": "T2", "reason": "依赖了不存在的任务：NOPE"}]}
        with TemporaryDirectory() as root:
            dep = next(c for c in report(tasks, plan, [], root, "web", "# 规格")
                       if c["name"] == "依赖顺序")
            self.assertIs(dep["ok"], False)
            self.assertIn("T2", dep["detail"])

    def test_requirement_fulfillment_is_hint_level(self):
        """需求落实是提示级：列出未被任务承接的需求，但不直接判整包失败。"""
        spec = "# 账目工具\n\n## 功能模块\n\n### 账目\n\n- R-001 保存账目到 JSON 文件\n- R-002 支持按月份汇总\n"
        tasks = [{"task_id": "T1", "acceptance_criteria": ["ok"],
                  "source_refs": [{"req_id": "R-001"}]}]
        with TemporaryDirectory() as root:
            item = next(c for c in report(tasks, {}, [], root, "web", spec)
                        if c["name"] == "需求落实")
            self.assertIsNone(item["ok"])
            self.assertIn("R-002", item["detail"])
            self.assertNotIn("R-001", item["detail"])
