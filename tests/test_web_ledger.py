"""前端缺陷台账的静态契约。"""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HTML = (ROOT / "web" / "index.html").read_text(encoding="utf-8")
LEDGER = HTML.split("function defectLedgerMarkup(ledger)", 1)[-1].split("function approvedRulesMarkup", 1)[0]


class LedgerMarkupContractTest(unittest.TestCase):
    def test_helper_exists(self):
        self.assertIn("function defectLedgerMarkup(ledger)", HTML)

    def test_called_with_ledger_from_session_state(self):
        # 必须是 `s.defect_ledger`：台账在 state 里，不在 session 顶层。
        self.assertIn("defectLedgerMarkup(s.defect_ledger)", HTML)

    def test_rendered_inside_delivery_card(self):
        # 台账应该在交付卡片的当前问题列表之前。
        at = HTML.index("defectLedgerMarkup(s.defect_ledger)")
        issues = HTML.index("(s.issues.length ? '<ul>'", at - 4000)
        self.assertLess(at, issues)

    def test_empty_ledger_renders_nothing(self):
        # 老会话可以没有台账。
        self.assertRegex(HTML, r"if \(!items\.length\) return \"\";")

    def test_weak_closure_is_named_not_hidden(self):
        self.assertIn("已关闭 · 未验证", LEDGER)
        self.assertIn("unverified_closed", LEDGER)
        self.assertIn("结案依据", LEDGER)

    def test_churn_gets_its_own_hint(self):
        self.assertIn("同文件缺陷更替", LEDGER)

    def test_styles_present(self):
        for cls in (".dl-card", ".dl-list", ".dl-sev.bad", ".dl-weak", ".dl-note"):
            self.assertIn(cls, HTML, cls)

    def test_ledger_has_collapsed_summary_and_expandable_entries(self):
        self.assertIn('return \'<details class="dl-card">\'', LEDGER)
        self.assertIn("汇总历轮审查发现的问题", LEDGER)
        self.assertIn('class="dl-item"><details><summary>', LEDGER)
        self.assertIn("首次第 ", LEDGER)
        self.assertIn("关闭于第 ", LEDGER)
        self.assertNotIn("<table", LEDGER)


if __name__ == "__main__":
    unittest.main()
