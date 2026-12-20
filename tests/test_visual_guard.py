"""可视化结构守卫测试：真实页面 + 变异样本。

变异样本是重点：只有证明守卫能抓到「删掉 DAG / 重复定义函数 / tab 指向不存在 pane」，
这份门禁才有意义，否则只是对当前文件的一次拍照。
"""

import re
import unittest

import visual_guard as vg

HTML = vg.DEFAULT_HTML.read_text(encoding="utf-8")


class ContractTest(unittest.TestCase):
    def test_real_page_passes(self):
        rep = vg.check(HTML)
        self.assertTrue(rep["ok"], rep["findings"])
        self.assertEqual(len(rep["contract_items"]), 6)
        self.assertEqual(len(rep["findings"]), 0)

    def test_real_page_has_all_five_deliverables(self):
        rep = vg.check(HTML)
        self.assertEqual(set(rep["contract_items"]),
                         {"三屏展示", "DAG/泳道", "台账表", "等你处理卡片", "拖拽重排", "移动布局"})

    def test_no_duplicate_functions_in_real_page(self):
        rep = vg.check(HTML)
        dups = [f for f in rep["findings"] if f["kind"] == "duplicate_function"]
        self.assertEqual(dups, [])

    def test_check_file_reports_source(self):
        rep = vg.check_file()
        self.assertTrue(rep["source"].endswith("index.html"))
        self.assertTrue(rep["ok"])

    def test_format_report_contains_result(self):
        text = vg.format_report(vg.check(HTML))
        self.assertIn("结果：通过", text)
        self.assertIn("契约项 6 类", text)


class PaletteTest(unittest.TestCase):
    """任务类别必须彩色且互不相同：防止改回全灰后图例/节点/泳道又没法区分。"""

    @staticmethod
    def _palette():
        block = re.search(r"const KIND_COLOR = \{(.*?)\};", HTML, re.S).group(1)
        return dict(re.findall(r'(\w+)\s*:\s*"(#[0-9a-fA-F]{6})"', block))

    @staticmethod
    def _rgb(value):
        return tuple(int(value[i:i + 2], 16) for i in (1, 3, 5))

    def test_all_seven_kinds_have_colors(self):
        colors = self._palette()
        self.assertEqual(set(colors), {"contract", "backend", "frontend", "data",
                                       "test", "ops", "doc"})

    def test_no_color_is_gray(self):
        # 灰阶的 RGB 三通道几乎相等；曾用全灰配色，图例和节点完全无法区分。
        for kind, value in self._palette().items():
            channels = self._rgb(value)
            self.assertGreater(max(channels) - min(channels), 40,
                               f"{kind}={value} 看起来仍是灰阶")

    def test_colors_are_distinct(self):
        colors = self._palette()
        self.assertEqual(len(set(colors.values())), len(colors))
        # 色相足够分散：任意两种颜色的通道差异不能太小（小图例块也要能分辨）。
        for a, va in colors.items():
            for b, vb in colors.items():
                if a >= b:
                    continue
                distance = sum(abs(x - y) for x, y in zip(self._rgb(va), self._rgb(vb)))
                self.assertGreater(distance, 80, f"{a}={va} 与 {b}={vb} 太接近")


class MutationTest(unittest.TestCase):
    """故意把页面改坏，守卫必须拦下来。"""

    def test_missing_dag_box(self):
        broken = HTML.replace('id="dagBox"', 'id="dagBoxRemoved"')
        rep = vg.check(broken)
        self.assertFalse(rep["ok"])
        kinds = [f["kind"] for f in rep["findings"]]
        self.assertIn("missing_id", kinds)

    def test_missing_attention_functions(self):
        broken = HTML.replace("function loadAttention()", "function loadAttentionGone()")
        rep = vg.check(broken)
        self.assertFalse(rep["ok"])
        self.assertTrue(any(f["detail"] == "loadAttention" for f in rep["findings"]))

    def test_duplicate_render_function(self):
        broken = HTML + "\nfunction renderDag() { /* 覆盖前一个定义 */ }\n"
        rep = vg.check(broken)
        self.assertFalse(rep["ok"])
        self.assertTrue(any(f["kind"] == "duplicate_function" and "renderDag" in f["detail"]
                            for f in rep["findings"]))

    def test_duplicate_dom_id(self):
        broken = HTML.replace('id="attentionPanel"', 'id="attentionPanel" id="attentionPanel"')
        rep = vg.check(broken)
        self.assertFalse(rep["ok"])
        self.assertTrue(any(f["kind"] == "duplicate_id" and "attentionPanel" in f["detail"]
                            for f in rep["findings"]))

    def test_dangling_tab(self):
        broken = HTML.replace('data-pane="quality"', 'data-pane="qualityMissing"', 1)
        rep = vg.check(broken)
        self.assertFalse(rep["ok"])
        self.assertTrue(any(f["kind"] == "dangling_tab" and "qualityMissing" in f["detail"]
                            for f in rep["findings"]))

    def test_missing_ledger_marker_is_warning(self):
        # 台账的文案标记漂移只警告：别把改名这种文案调整卡成 CI 红灯。
        broken = HTML.replace("缺陷台账", "缺陷总表")
        rep = vg.check(broken)
        self.assertTrue(rep["ok"])
        self.assertTrue(any(f["kind"] == "missing_marker" and f["scope"] == "台账表"
                            for f in rep["findings"]))

    def test_missing_marker_is_warning_not_blocker(self):
        # 文本标记漂移只警告不阻断：它可能是文案调整，不该把 CI 卡死。
        broken = HTML.replace("等你处理", "待你处理")
        rep = vg.check(broken)
        marker_warnings = [f for f in rep["warnings"] if f["kind"] == "missing_marker"]
        self.assertTrue(marker_warnings)
        self.assertTrue(rep["ok"])

    def test_missing_drag_gate_is_blocked(self):
        # 拖拽语义被覆盖/改名，必须红灯：否则交互会绕过成环门禁直接改依赖。
        broken = HTML.replace("function dragGate(tasks, source, target, mode)",
                              "function dragGateGone(tasks, source, target, mode)")
        rep = vg.check(broken)
        self.assertFalse(rep["ok"])
        self.assertTrue(any(f["kind"] == "missing_function" and f["detail"] == "dragGate"
                            for f in rep["findings"]))

    def test_missing_drag_undo_button_is_blocked(self):
        broken = HTML.replace('id="dagUndoDrag"', 'id="dagUndoDragGone"')
        rep = vg.check(broken)
        self.assertFalse(rep["ok"])
        self.assertTrue(any(f["kind"] == "missing_id" and f["detail"] == "dagUndoDrag"
                            for f in rep["findings"]))

    def test_missing_move_mode_switch_is_blocked(self):
        broken = HTML.replace('id="segDragMode"', 'id="segDragModeGone"')
        rep = vg.check(broken)
        self.assertFalse(rep["ok"])
        self.assertTrue(any(f["kind"] == "missing_id" and f["detail"] == "segDragMode"
                            for f in rep["findings"]))

    def test_missing_reset_layout_button_is_blocked(self):
        broken = HTML.replace('id="dagResetLayout"', 'id="dagResetLayoutGone"')
        rep = vg.check(broken)
        self.assertFalse(rep["ok"])
        self.assertTrue(any(f["kind"] == "missing_id" and f["detail"] == "dagResetLayout"
                            for f in rep["findings"]))

    def test_missing_position_helper_is_blocked(self):
        broken = HTML.replace("function applyDagPosition(pos, overrides)",
                              "function applyDagPositionGone(pos, overrides)")
        rep = vg.check(broken)
        self.assertFalse(rep["ok"])
        self.assertTrue(any(f["kind"] == "missing_function" and f["detail"] == "applyDagPosition"
                            for f in rep["findings"]))

    def test_allowed_duplicate_ids_not_reported(self):
        custom = '<div id="x"></div><div id="x"></div><div id="y"></div><div id="y"></div>'
        rep = vg.check(custom, allowed_duplicate_ids=["y"])
        self.assertFalse(rep["ok"])
        self.assertTrue(any(f["kind"] == "duplicate_id" and "x" in f["detail"]
                            for f in rep["findings"]))
        self.assertFalse(any(f["kind"] == "duplicate_id" and "y" in f["detail"]
                             for f in rep["findings"]))

    def test_template_placeholders_not_reported(self):
        # 真实页面里出现的 ${...} 占位符是模板，不该被当成冲突。
        rep = vg.check(HTML)
        self.assertFalse(any("${" in f["detail"] for f in rep["findings"]))


if __name__ == "__main__":
    unittest.main()
