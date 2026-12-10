"""单条主流程：想法 → 澄清 → 讨论/方案/评价 → 选方案 → 需求规格。

这一组盯的是「两条入口合成一条」之后的阶段契约，不是模型质量：
1. 信息够了就进 proposals，不再开逐议题表决；
2. 辩论产物挂上会话后停在 proposal_pick，不会自己往下走；
3. 空答复必须被拒——空白点一下就把方案定了，是最贵的一种默认值；
4. 选了不存在的方案要报错，而不是悄悄退回第一个；
5. 缺验收条件的规格过不了，退回补充后重新跑辩论。
"""
from __future__ import annotations

import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

os.environ["SE_WORKFLOW_OFFLINE"] = "1"

import requirements_workflow as workflow  # noqa: E402

IDEA = "我想做一个食堂点餐小程序"


GOOD_SPEC = """# 产品：食堂点餐小程序

## 任务目标
给食堂顾客用，减少排队

## 功能模块

### 点餐
- R1 浏览菜单和菜品
- R2 加入购物车并提交订单

## 验收条件
- 能下单并拿到取餐号
"""


def debate(proposals=("方案 A", "方案 B"), draft=None):
    draft = GOOD_SPEC if draft is None else draft
    return {
        "proposals": [{"name": name, "goal": name + " 的目标", "capabilities": ["下单"]} for name in proposals],
        "evaluations": [{"role": "商业分析", "proposal": proposals[0], "verdict": "支持", "comment": "先验证"}],
        "discussion": [{"role": "产品分析", "content": "先说主流程"}],
        "draft_markdown": draft,
    }


def ready_state(idea=IDEA):
    """把澄清答完，停在 proposals。"""
    state = workflow.start(idea, 2, proposals=True)
    workflow.advance(state)
    while state["phase"] == "clarification":
        workflow.advance(state, None, "验收：能下单并拿到取餐号")
        workflow.advance(state)
    return state


class SingleFlowTest(unittest.TestCase):
    def test_ready_idea_goes_to_proposals_not_ledger(self):
        state = ready_state()
        self.assertEqual(state["phase"], "proposals")
        self.assertEqual(state["ledger"], [], "单流程不该再开逐议题表决")

    def test_attach_debate_waits_for_pick(self):
        state = ready_state()
        workflow.attach_debate(state, debate())
        self.assertEqual(state["phase"], "proposal_pick")
        self.assertEqual(len(state["debate"]["proposals"]), 2)
        self.assertTrue(state["debate"]["evaluations"])

    def test_empty_answer_is_rejected(self):
        state = ready_state()
        workflow.attach_debate(state, debate())
        with self.assertRaises(ValueError):
            workflow.advance(state, None, "   ")
        self.assertEqual(state["phase"], "proposal_pick", "拒了之后还得停在原地")

    def test_unknown_proposal_is_rejected(self):
        state = ready_state()
        workflow.attach_debate(state, debate())
        with self.assertRaises(ValueError):
            workflow.advance(state, None, "方案 Z")
        self.assertEqual(state["phase"], "proposal_pick")

    def test_pick_finishes_spec(self):
        state = ready_state()
        workflow.attach_debate(state, debate())
        workflow.advance(state, None, "方案 B")
        self.assertEqual(state["phase"], "approved")
        self.assertEqual(state["selected_proposal"], "方案 B")
        self.assertEqual(len(state["spec_version"]), 64)

    def test_missing_acceptance_sends_back(self):
        # 用户没答验收（答复里没有「验收：」前缀），草稿也没有验收章节：
        # 这种规格不能过，得退回补充。
        state = workflow.start("我想做一个点餐小程序", 2, proposals=True)
        workflow.advance(state)
        self.assertEqual(state["phase"], "clarification")
        workflow.advance(state, None, "先按最简单的做")
        workflow.advance(state)
        self.assertEqual(state["phase"], "proposals")
        workflow.attach_debate(state, debate(draft="# 产品：点餐\n\n## 任务目标\n排队太久\n"))
        workflow.advance(state, None, "方案 A")
        self.assertEqual(state["phase"], "intake")
        self.assertTrue(any("验收" in item for item in state["feedback"]))

    def test_acceptance_from_idea_lands_in_spec(self):
        # 离线模板只抄用户原话，不会自己写验收章节；用户答过的那句必须搬进去，
        # 否则审查会拿同一件事再问一遍。
        state = ready_state("我想做一个点餐小程序\n验收：能下单并拿到取餐号")
        workflow.attach_debate(state, debate(draft="# 产品：点餐\n\n## 任务目标\n排队太久\n"))
        self.assertIn("能下单并拿到取餐号", state["draft"])


if __name__ == "__main__":
    unittest.main()
