"""制品一致性 lint：编号空洞、重复文件、README 对齐、API 前缀。"""
import tempfile
import unittest
from pathlib import Path

import artifact_lint


class ArtifactLintTest(unittest.TestCase):
    def test_requirement_gap(self):
        findings = artifact_lint.requirement_gaps("R-011 定义，R-014 定义")
        self.assertEqual(len(findings), 2)
        self.assertTrue(all(item["code"] == "requirement_id_gap" for item in findings))
        softened = artifact_lint.requirement_gaps("R-011 定义，R-013 不涉及，R-014 定义")
        self.assertTrue(any(item["level"] == "warning" for item in softened))

    def test_duplicate_files(self):
        findings = artifact_lint.duplicate_files(
            ["migrations/menu_schema.py", "migrations/001_menu_schema.py", "backend/app.py"])
        self.assertEqual(len(findings), 1)
        self.assertEqual(findings[0]["code"], "duplicate_artifact")

    def test_readme_alignment(self):
        findings = artifact_lint.readme_alignment(
            "启动说明", {"commands": []}, {"argv": ["python", "server.py"]})
        codes = {item["code"] for item in findings}
        self.assertIn("readme_checks_missing", codes)
        self.assertIn("readme_launch_mismatch", codes)

    def test_api_prefix_mismatch(self):
        files = {"web/app.js": "fetch('/api/orders')", "backend/api.py": "@route('/api/menu')"}
        findings = artifact_lint.api_prefix_mismatch(files.keys(), lambda rel: files[rel])
        self.assertEqual(findings[0]["code"], "api_prefix_mismatch")

    def test_lint_on_empty_workspace(self):
        with tempfile.TemporaryDirectory() as tmp:
            report = artifact_lint.lint(Path(tmp), "R-001 一条需求")
            self.assertTrue(report["ok"])

    def test_class_rename_requires_the_linked_page_to_follow(self):
        files = {
            "web/index.html": '<link rel="stylesheet" href="css/menu.css"><div class="menu-card"></div>',
            "web/css/menu.css": '@import "nested.css";',
            "web/css/nested.css": "@media (width > 0px) { .menu-card { color: green } }",
            "other.css": ".menu-card { color: blue }",
        }
        before = artifact_lint.style_contracts(files, files.__getitem__)
        files["web/css/nested.css"] = ".dish-card { color: green }"
        after = artifact_lint.style_contracts(files, files.__getitem__)
        self.assertEqual(list(artifact_lint.style_regressions(before, after)), [
            ("web/index.html", ["menu-card"], {"web/css/menu.css", "web/css/nested.css"}),
        ])
        files["web/index.html"] = files["web/index.html"].replace("menu-card", "dish-card")
        self.assertFalse(list(artifact_lint.style_regressions(
            before, artifact_lint.style_contracts(files, files.__getitem__))))

    def test_wxml_uses_page_and_app_styles_and_skips_dynamic_class_values(self):
        files = {
            "mini/pages/menu.wxml": '<view class="card"><text class="{{status}}">菜品</text></view>',
            "mini/pages/menu.wxss": ".active { color: green }",
            "mini/app.wxss": ".card { padding: 16px }",
        }
        contract = artifact_lint.style_contracts(files, files.__getitem__)["mini/pages/menu.wxml"]
        self.assertEqual(contract["used"], {"card"})
        self.assertEqual(contract["defined"], {"active", "card"})


if __name__ == "__main__":
    unittest.main()
