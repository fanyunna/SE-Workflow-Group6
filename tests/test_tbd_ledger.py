"""TBD 账本：稳定身份、闭环状态、规格改动回到 open、非技术默认出口。"""
import unittest

import tbd_ledger

SPEC = """# 需求规格

## 3. 功能需求

- 顾客下单（待确认）
- 支付超时关闭（待确认）

### 9.1 待确认问题

- 是否支持退款：待确认
- 请检查下面的规格草稿，确认功能范围符合你的想法。
"""


class TbdLedgerTest(unittest.TestCase):
    def test_extract_skips_instructions(self):
        items = tbd_ledger.extract(SPEC)
        texts = [item["text"] for item in items]
        self.assertTrue(any("顾客下单" in text for text in texts))
        self.assertFalse(any("请检查" in text for text in texts))
        self.assertEqual(len({item["id"] for item in items}), len(items))

    def test_sync_resolve_and_hash_change(self):
        state = {}
        items = tbd_ledger.sync(state, SPEC)
        self.assertTrue(items)
        self.assertEqual(len(tbd_ledger.pending(state)), len(items))
        item_id = items[0]["id"]
        self.assertTrue(tbd_ledger.resolve(state, item_id, "支持退款", source="用户答复"))
        self.assertEqual(len(tbd_ledger.pending(state)), len(items) - 1)
        tbd_ledger.sync(state, SPEC)
        self.assertEqual(len(tbd_ledger.pending(state)), len(items) - 1)
        changed = SPEC.replace("支持退款", "不支持退款")
        tbd_ledger.sync(state, changed)
        self.assertEqual(len(tbd_ledger.pending(state)), len(items))

    def test_completed_section_does_not_open_a_new_item(self):
        state = {"tbd_items": [{"id": "TBD-3E218773", "status": "open"}]}
        draft = (
            "## 9. 待确认问题\n\n"
            "- 无。原两项待确认问题已确认：本机需已有 Python 3.10，不需要 Node.js；本期不提供清空按钮。\n"
        )
        self.assertEqual(tbd_ledger.sync(state, draft), [])
        self.assertEqual(tbd_ledger.blocking_reason(state), "")
        self.assertEqual(len(tbd_ledger.extract(
            "## 待确认问题\n- 无法联网时，是否仍须支持离线保存？\n")), 1)

    def test_defer_requires_reason(self):
        state = {}
        items = tbd_ledger.sync(state, SPEC)
        with self.assertRaises(ValueError):
            tbd_ledger.defer(state, items[0]["id"], "")
        self.assertTrue(tbd_ledger.defer(state, items[0]["id"], "本期不涉及"))

    def test_non_technical_default_closes_all(self):
        state = {}
        items = tbd_ledger.sync(state, SPEC)
        self.assertEqual(tbd_ledger.apply_answer(state, "我不知道"), 0)
        for item in items:
            tbd_ledger.defer(state, item["id"], "按现有解释继续", source="默认答复")
        self.assertEqual(tbd_ledger.blocking_reason(state), "")

    def test_answer_format_closes_one(self):
        state = {}
        items = tbd_ledger.sync(state, SPEC)
        item_id = items[0]["id"]
        count = tbd_ledger.apply_answer(state, f"{item_id} 已确认：按微信支付")
        self.assertEqual(count, 1)
        self.assertEqual(state["tbd_items"][0]["decision"], "按微信支付")


if __name__ == "__main__":
    unittest.main()
