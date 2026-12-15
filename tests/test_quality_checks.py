import os
import unittest
from unittest.mock import patch
from pathlib import Path
from tempfile import TemporaryDirectory

from config import LLMConfig
from executor import execute
from workflow_benchmark import evaluate
from quality_checks import browser_checks


class QualityChecksTest(unittest.TestCase):
    @unittest.skipUnless(os.getenv("WF_BROWSER_TEST") == "1", "需要 Playwright 和 Edge")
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
