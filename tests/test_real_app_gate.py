"""真实运行默认化：档位选择、真实应用启动任务、持久化判定。"""
import unittest

import delivery_workflow
import local_product.profiles as profiles
import product_checks


class RealAppGateTest(unittest.TestCase):
    def test_real_app_profile_is_registered(self):
        profile = profiles.get_profile(profiles.REAL_APP)
        self.assertIsNotNone(profile)
        self.assertNotIn("支付", " ".join(profile["blocked_features"].get("external_services", [])))
        self.assertIn("browser", profile["required_checks"])

    def test_real_app_keywords_force_profile(self):
        key, reason = profiles.choose_release_profile("做微信小程序点餐，支持在线支付", "prototype")
        self.assertEqual(key, profiles.REAL_APP)
        self.assertIn("真实前后端", reason)

    def test_local_web_kept_when_no_conflict(self):
        key, _ = profiles.choose_release_profile("做一个本地计数器", "local-web")
        self.assertEqual(key, profiles.LOCAL_WEB)

    def test_prototype_without_signals(self):
        key, _ = profiles.choose_release_profile("做一个本地计数器", "prototype")
        self.assertEqual(key, profiles.DEFAULT_PROFILE)

    def test_persistence_keywords(self):
        self.assertTrue(product_checks.requires_persistence("订单数据保存 180 天"))
        self.assertFalse(product_checks.requires_persistence("显示一个计数器"))

    def test_add_product_verification_defaults_to_real_app(self):
        result = {
            "spec": {"requirements": [{"req_id": "R-001", "text": "能下单", "section": "", "line": 1}]},
            "tasks": [{"task_id": "T-01", "title": "下单", "depends_on": [],
                       "acceptance_criteria": ["能下单"]}],
        }

        class Pipeline:
            def reorchestrate(self, data, cfg):
                tasks = data["tasks"]
                return {"ok": True, "tasks": tasks, "plan": {"batches": [{"task_ids": [tasks[0]["task_id"]]}]}}

        planned = delivery_workflow.add_product_verification(result, Pipeline(), {}, True)
        self.assertTrue(planned["ok"])
        self.assertTrue(planned.get("product_startup_id"))
        self.assertIn("workflow-release.json", planned["tasks"][0]["deliverable"])


if __name__ == "__main__":
    unittest.main()
