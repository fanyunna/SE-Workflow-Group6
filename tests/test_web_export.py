"""需求文档 / 设计文档 / 追溯矩阵导出的静态契约。

前端没有组件测试框架，这里只钉住"入口、落盘方式、内容口径"这几件事：
- 需求规格：按钮在规格面板里，导出 Markdown 走 buildSpecMarkdown，不能把 HTML 转义带进 md；
- 设计规格：施工图块上有导出按钮，下载的是服务端那份 markdown 原文；
- 追溯矩阵：导出菜单里挂上 /api/export 已经算好的 traceability_md。
"""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HTML = (ROOT / "web" / "index.html").read_text(encoding="utf-8")


def _between(start: str, end: str) -> str:
    a = HTML.index(start)
    b = HTML.index(end, a)
    return HTML[a:b]


class SpecExportContractTest(unittest.TestCase):
    def test_button_in_spec_panel(self):
        self.assertIn('id="exportSpecBtn"', HTML)
        # 按钮在规格面板渲染出的 HTML 里，和 gateBanner 同一个模板。
        body = _between('$("#specBody").innerHTML = `', '<div class="card">')
        self.assertIn("exportSpecBtn", body)
        self.assertIn("导出需求规格", body)

    def test_button_wired_to_export_spec(self):
        self.assertIn('querySelector("#exportSpecBtn")', HTML)
        self.assertRegex(HTML, r"exSpecBtn\.onclick = exportSpec;")

    def test_builder_has_all_sections(self):
        fn = _between("function buildSpecMarkdown", "function exportSpec")
        for heading in ("# 需求规格说明书 ·", "## 1 引言", "### 1.1 目的", "## 2 总体描述",
                        "## 3 功能需求", "4 非功能需求", "5 接口需求", "6 数据需求",
                        "## 7 其他需求", "## 8 验收标准", "## 9 附录",
                        "### 9.1 待确认问题", "### 9.2 需求来源与原话", "### 9.3 原始输入全文"):
            self.assertIn(heading, fn, heading)

    def test_source_labels_match_ui_wording(self):
        fn = _between("function buildSpecMarkdown", "function exportSpec")
        for label in ("你的原话", "出自文档", "已批准规格", "引文不实"):
            self.assertIn(label, fn, label)

    def test_markdown_not_html_escaped(self):
        # 需求正文里的 `&` `<` `|` 要原样进 md；esc() 会把它们变成 HTML 实体。
        fn = _between("function buildSpecMarkdown", "function exportSpec")
        self.assertNotIn("esc(", fn.replace("mdSafeName", ""))

    def test_pipe_is_escaped_in_table_cells(self):
        fn = _between("function mdCell", "// 需求规格导出")
        self.assertIn("\\\\|", fn)

    def test_export_spec_downloads_markdown_with_product_name(self):
        fn = _between("function exportSpec", "function exportDesign")
        self.assertIn("downloadTextFile(name, md)", fn)
        self.assertIn("需求规格说明书_", fn)
        self.assertIn(".md", fn)

    def test_export_skips_when_no_spec(self):
        fn = _between("function exportSpec", "function exportDesign")
        self.assertIn("if (!state.spec)", fn)
        self.assertIn("还没有需求规格可导出", fn)

    def test_template_download_entries_share_backend(self):
        fn = _between("function exportDesign", "/* 计划导出")
        self.assertIn("/api/doc-template", fn)
        self.assertIn("downloadDocTemplate", fn)
        self.assertIn('id="specTemplateBtn"', HTML)
        self.assertIn("downloadDocTemplate(\"requirements\")", HTML)
        self.assertIn("data-design-template", HTML)
        self.assertIn("data-design-template", _between("function designMarkup", "async function generateDesign"))


class DesignExportContractTest(unittest.TestCase):
    def test_export_button_rendered_for_every_phase(self):
        fn = _between("function designMarkup", "async function generateDesign")
        self.assertIn("data-design-export", fn)
        self.assertIn("导出施工图（Markdown）", fn)

    def test_export_button_handled_with_session_id(self):
        self.assertRegex(HTML, r'closest\("\[data-design-export\]"\)\) \{ exportDesign\(session\.id\); return; \}')

    def test_export_design_downloads_stored_markdown(self):
        fn = _between("function exportDesign", "/* 计划导出")
        self.assertIn("designStates[sid]", fn)
        self.assertIn("design.markdown", fn)
        self.assertIn("产品设计规格书.md", fn)

    def test_export_design_guards_empty_markdown(self):
        fn = _between("function exportDesign", "/* 计划导出")
        self.assertIn("还没有施工图可导出", fn)


class TraceExportContractTest(unittest.TestCase):
    def test_menu_has_traceability_button(self):
        self.assertIn('id="exportTraceBtn"', HTML)
        menu = _between('<details class="menu" id="exportMenu">', "</details>")
        self.assertIn("追溯矩阵", menu)

    def test_trace_button_calls_export_plan_trace(self):
        self.assertRegex(HTML, r'exTrace\.onclick = \(\) => \{ exportPlan\("trace"\); closeExportMenu\(\); \};')

    def test_export_plan_maps_trace_to_backend_field(self):
        fn = _between("/* 计划导出", "function dynStripHtml")
        self.assertIn("traceability_md", fn)
        self.assertIn('trace: {', fn)
        self.assertIn("traceability.md", fn)

    def test_shared_download_helper_used(self):
        fn = _between("function downloadTextFile", "function mdSafeName")
        self.assertIn("new Blob", fn)
        self.assertIn("URL.createObjectURL", fn)
        self.assertIn("a.click()", fn)


if __name__ == "__main__":
    unittest.main()
