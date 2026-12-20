"""设计审查门：实体归属、路由 handler、状态机、持久化边界。"""
import unittest

import design_spec

REQUIREMENTS = "# 需求规格\n\n## 3. 功能模块\n\n### 3.1 下单\n\n- 顾客下单\n"


def design_markdown(models, modules, appendix=""):
    design = {"product": "点餐", "overview": "点餐", "background": "测试",
              "runtime": {"form": "前后端分离", "stack": "Python", "deploy": "本机", "arch": "分层"},
              "modules": modules, "nfr": ["性能"], "ui": "页面",
              "models": models, "acceptance_map": [{"requirement": "下单", "criteria": "能下单", "deliverable": "代码"}],
              "appendix": appendix}
    return design_spec.render(design)


class DesignAuditArchTest(unittest.TestCase):
    def test_parse_owner_storage_routes_and_state_machine(self):
        markdown = design_markdown(
            [{"name": "订单", "fields": ["id"], "owner": "订单服务", "storage": "SQLite"}],
            [{"name": "下单", "serves": ["下单"], "duty": "处理下单", "interfaces": ["POST /api/orders"],
              "routes": ["/api/orders → handler: order_api"]}],
            "### 订单状态机\n- 状态：制作中、可取\n- 流转：制作中 → 可取（触发：出餐服务）")
        design = design_spec.parse(markdown)
        self.assertEqual(design["models"][0]["owner"], "订单服务")
        self.assertEqual(design["models"][0]["storage"], "SQLite")
        self.assertIn("handler", design["modules"][0]["routes"][0])
        self.assertEqual(design["state_machines"][0]["transitions"][0]["trigger_module"], "出餐服务")

    def test_multi_owner_is_blocking(self):
        markdown = design_markdown(
            [{"name": "订单服务", "fields": ["id"], "owner": "订单服务", "storage": "内存"},
             {"name": "订单状态服务", "fields": ["id"], "owner": "出餐服务", "storage": "SQLite"}],
            [{"name": "下单", "serves": ["下单"], "duty": "处理下单", "interfaces": ["POST /api/orders"],
              "routes": ["/api/orders → handler: order_api"]}])
        report = design_spec.review(REQUIREMENTS, markdown)
        self.assertIn("entity_multi_owner", {item["code"] for item in report["blocking"]})

    def test_route_without_handler_is_blocking(self):
        markdown = design_markdown(
            [{"name": "订单", "fields": ["id"], "owner": "订单服务", "storage": "SQLite"}],
            [{"name": "下单", "serves": ["下单"], "duty": "处理下单", "interfaces": ["POST /api/orders"],
              "routes": ["/api/orders"]}])
        report = design_spec.review(REQUIREMENTS, markdown)
        self.assertIn("route_no_handler", {item["code"] for item in report["blocking"]})

    def test_multi_trigger_is_blocking(self):
        markdown = design_markdown(
            [{"name": "订单", "fields": ["id"], "owner": "订单服务", "storage": "SQLite"}],
            [{"name": "下单", "serves": ["下单"], "duty": "处理下单", "interfaces": ["POST /api/orders"],
              "routes": ["/api/orders → handler: order_api"]}],
            "### 订单状态机\n- 流转：制作中 → 可取（触发：出餐服务）\n- 流转：制作中 → 可取（触发：顾客服务）")
        report = design_spec.review(REQUIREMENTS, markdown)
        self.assertIn("state_machine_multi_trigger", {item["code"] for item in report["blocking"]})

    def test_real_app_requires_storage_declaration(self):
        markdown = design_markdown(
            [{"name": "订单", "fields": ["id"]}],
            [{"name": "下单", "serves": ["下单"], "duty": "处理下单", "interfaces": ["POST /api/orders"],
              "routes": ["/api/orders → handler: order_api"]}])
        report = design_spec.review(REQUIREMENTS, markdown, profile={"key": "real-app"})
        self.assertIn("persistence_undecided", {item["code"] for item in report["blocking"]})


if __name__ == "__main__":
    unittest.main()
