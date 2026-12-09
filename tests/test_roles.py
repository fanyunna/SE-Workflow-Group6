"""参会角色：目录、归一、默认口径，以及「角色真的进了讨论」这件事本身。

这一层最容易出的错不是算错，而是**接错**：界面上选了 6 个人，后端仍然按 4 个
默认角色开会——数据全绿，只有讨论记录里少了两个人。所以断言分两类：
一类验归一（key/中文名/乱序/未知项），一类验角色是否真的流进了讨论产物。
"""

import unittest

import app
import idea_to_spec
import roles


class CatalogTest(unittest.TestCase):
    def test_keys_and_names_are_unique(self):
        keys = [r["key"] for r in roles.ROLE_CATALOG]
        names = [r["name"] for r in roles.ROLE_CATALOG]
        self.assertEqual(len(keys), len(set(keys)))
        self.assertEqual(len(names), len(set(names)))
        for entry in roles.ROLE_CATALOG:
            self.assertTrue(entry["stance"].strip(), entry["key"])
            self.assertTrue(entry["desc"].strip(), entry["key"])

    def test_every_default_key_exists(self):
        for key in roles.DEFAULT_ROLE_KEYS:
            self.assertIn(key, {r["key"] for r in roles.ROLE_CATALOG})

    def test_defaults_keep_the_coursework_four(self):
        """默认口径不许变：作业一写的是四个固定角色，老存档全按这份名单解读。"""
        self.assertEqual(roles.resolve(None), list(idea_to_spec.DISCUSSION_ROLES))
        self.assertEqual(roles.resolve(None), ["商业分析", "用户体验", "技术挑刺", "架构与方案"])

    def test_catalog_payload_hides_prompts(self):
        for item in roles.catalog():
            self.assertNotIn("stance", item)
            self.assertIn("default", item)


class NormalizeTest(unittest.TestCase):
    def test_accepts_keys_and_chinese_names(self):
        self.assertEqual(roles.normalize(["biz", "测试工程师"]), ["biz", "qa"])

    def test_dedupes_and_orders_by_catalog(self):
        # 顺序按目录排，不按输入排：同一份数据两次渲染，区块顺序不该变
        self.assertEqual(roles.normalize(["qa", "analyst", "qa"]), ["analyst", "qa"])

    def test_unknown_entries_are_dropped(self):
        self.assertEqual(roles.normalize(["analyst", "不存在", "", None]), ["analyst"])

    def test_is_known_accepts_both_forms(self):
        self.assertTrue(roles.is_known("analyst"))
        self.assertTrue(roles.is_known("需求分析师"))
        self.assertFalse(roles.is_known("产品经理"))


class ResolveTest(unittest.TestCase):
    def test_empty_falls_back_to_defaults(self):
        self.assertEqual(roles.resolve([]), roles.resolve(None))

    def test_custom_roles_resolve_to_names_in_catalog_order(self):
        self.assertEqual(roles.resolve(["qa", "analyst"]), ["需求分析师", "测试工程师"])

    def test_caps_at_max_and_says_what_was_dropped(self):
        picked = ["analyst", "ux", "biz", "critic", "arch", "qa", "sec"]
        self.assertEqual(len(roles.resolve(picked)), roles.MAX_ROLES)
        warning = roles.clamp_warning(picked)
        self.assertIn("安全与合规", warning)
        self.assertEqual(roles.clamp_warning(picked[: roles.MAX_ROLES]), "")


class TemplateFollowsRolesTest(unittest.TestCase):
    """离线模板也必须按项目角色开会，否则选了新角色的项目一离线就是空会场。"""

    def test_custom_roles_produce_their_own_blocks(self):
        draft = idea_to_spec.discussion_template("我想做一个点餐小程序，扫码点餐、在线支付",
                                                roles=["analyst", "qa"])
        self.assertEqual([d["role"] for d in draft["discussion"]], ["需求分析师", "测试工程师"])
        for block in draft["discussion"]:
            self.assertTrue(block["points"], block["role"])
            for point in block["points"]:
                self.assertTrue(point["basis"], "每条观点都要写明依据")

    def test_voters_and_evaluations_follow_the_same_roster(self):
        draft = idea_to_spec.discussion_template("我想做一个点餐小程序", roles=["analyst", "qa"])
        roster = ["需求分析师", "测试工程师"]
        self.assertEqual(draft["decision_points"]["voters"], roster)
        self.assertEqual([ev["role"] for ev in draft["evaluations"]], roster)
        self.assertEqual({c["role"] for c in draft["critiques"]}, set(roster))

    def test_mixed_roster_keeps_builtin_blocks(self):
        draft = idea_to_spec.discussion_template("我想做一个点餐小程序", roles=["biz", "qa"])
        self.assertEqual([d["role"] for d in draft["discussion"]], ["商业分析", "测试工程师"])
        # 商业分析走的是原模板内容（提到原文），测试工程师走的是目录兜底
        self.assertIn("想法面向", draft["discussion"][0]["points"][0]["content"])

    def test_never_all_support(self):
        """全票支持等于没有讨论：收敛环节会输出「一致认为」，属于假共识。"""
        draft = idea_to_spec.discussion_template("我想做一个点餐小程序", roles=["analyst", "qa"])
        verdicts = {ev["verdict"] for ev in draft["evaluations"]}
        self.assertIn("质疑", verdicts)

    def test_default_roster_is_unchanged(self):
        draft = idea_to_spec.discussion_template("我想做一个点餐小程序")
        self.assertEqual([d["role"] for d in draft["discussion"]], list(idea_to_spec.DISCUSSION_ROLES))


class ProjectRolesTest(unittest.TestCase):
    """三种存档状态必须区分：老存档 / 新建未选 / 已选。"""

    def test_missing_field_means_legacy_defaults(self):
        names, unset = app._project_roles({"entry": {"idea_text": "做个小程序"}})
        self.assertEqual(names, roles.resolve(None))
        self.assertFalse(unset)

    def test_empty_list_means_not_chosen(self):
        names, unset = app._project_roles({"entry": {"roles": []}})
        self.assertEqual(names, [])
        self.assertTrue(unset)

    def test_no_entry_at_all_is_legacy(self):
        names, unset = app._project_roles({})
        self.assertEqual(names, roles.resolve(None))
        self.assertFalse(unset)

    def test_selected_keys_resolve_to_names(self):
        names, unset = app._project_roles({"entry": {"roles": ["qa", "analyst"]}})
        self.assertEqual(names, ["需求分析师", "测试工程师"])
        self.assertFalse(unset)


if __name__ == "__main__":
    unittest.main()
