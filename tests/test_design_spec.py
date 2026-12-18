"""设计规格（施工图）测试。

价值在「这张图能不能拿去施工」这件事必须有判据，而不是靠模型说「我已经设计好了」。
所以每条用例都构造一种真实会出事的施工图：漏模块、多模块、没接口、没验收映射。
断言的是判据本身，不是文档写得好不好看。
"""
from __future__ import annotations

import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

import design_spec  # noqa: E402
from config import DecomposeConfig  # noqa: E402
from pm_agent import PMAgent  # noqa: E402
from spec_parser import parse_spec  # noqa: E402

REQUIREMENTS = """# 需求规格 · 校园二手教材

## 产品
校园二手教材交换平台

## 功能模块

### 教材发布
- 支持扫码录入书号，自动带出书名与版次
- 支持上传实拍图，至少一张

### 交换撮合
- 同校范围优先展示，跨校需双方确认
- 面交地点由卖方指定

### 信用约束
- 成交后双方互评，低分账号限制发布

## 验收条件
- 扫码能带出书名，无法识别时给出明确提示
- 撮合结果按同校优先排序
"""


def _design(modules=None, acceptance=None, models=None, runtime=None, nfr=None):
    return {
        "product": "校园二手教材",
        "runtime": runtime if runtime is not None else {"form": "单体 Web 服务", "stack": "Python + SQLite", "deploy": "本地"},
        "modules": modules if modules is not None else [
            {"id": "M1", "name": "教材发布", "serves": ["教材发布"], "duty": "录入与展示",
             "deps": [], "interfaces": ["`POST /api/books` 入参：书号、图片 出参：书号信息"], "data": ["教材"]},
            {"id": "M2", "name": "交换撮合", "serves": ["交换撮合"], "duty": "同校优先排序",
             "deps": ["M1"], "interfaces": ["`GET /api/matches` 入参：书号 出参：候选列表"], "data": ["撮合记录"]},
            {"id": "M3", "name": "信用约束", "serves": ["信用约束"], "duty": "互评与限制",
             "deps": [], "interfaces": ["`POST /api/ratings` 入参：订单、评分 出参：信用分"], "data": ["评价"]},
        ],
        "models": models if models is not None else [{"name": "教材", "fields": ["id", "isbn", "title"]}],
        "acceptance_map": acceptance if acceptance is not None else [
            {"requirement": "教材发布", "criteria": "扫码带出书名", "deliverable": "发布页"},
            {"requirement": "交换撮合", "criteria": "同校优先排序", "deliverable": "撮合接口"},
            {"requirement": "信用约束", "criteria": "低分限制发布", "deliverable": "信用规则"},
        ],
        "nfr": nfr if nfr is not None else ["首屏 2 秒内出结果"],
    }


def _markdown(**kwargs) -> str:
    return design_spec.render(_design(**kwargs), product="校园二手教材")


class ParseTest(unittest.TestCase):
    def test_roundtrip_keeps_modules_and_interfaces(self):
        parsed = design_spec.parse(_markdown())
        self.assertEqual([m["name"] for m in parsed["modules"]], ["教材发布", "交换撮合", "信用约束"])
        self.assertEqual(parsed["modules"][0]["id"], "M1")
        self.assertTrue(parsed["modules"][0]["interfaces"])
        self.assertEqual(parsed["modules"][1]["deps"], ["M1"])
        self.assertEqual(len(parsed["acceptance_map"]), 3)

    def test_parses_runtime_and_models(self):
        parsed = design_spec.parse(_markdown())
        self.assertEqual(parsed["runtime"]["stack"], "Python + SQLite")
        self.assertEqual(parsed["models"][0]["name"], "教材")
        self.assertIn("isbn", parsed["models"][0]["fields"])

    def test_empty_document_parses_to_empty_not_crash(self):
        parsed = design_spec.parse("")
        self.assertEqual(parsed["modules"], [])
        self.assertEqual(parsed["acceptance_map"], [])

    def test_acceptance_table_header_variants(self):
        markdown = """## 任务级验收映射

| 模块 | 怎么验 | 交付物 |
| --- | --- | --- |
| 教材发布 | 扫码出书名 | 发布页 |
"""
        rows = design_spec.parse(markdown)["acceptance_map"]
        self.assertEqual(rows[0]["requirement"], "教材发布")
        self.assertEqual(rows[0]["criteria"], "扫码出书名")


class TemplateTest(unittest.TestCase):
    def test_template_covers_every_requirement_module(self):
        markdown = design_spec.template(REQUIREMENTS, product="校园二手教材")
        parsed = design_spec.parse(markdown)
        names = [module.name for module in parse_spec(REQUIREMENTS).modules]
        served = [item for module in parsed["modules"] for item in module["serves"]]
        for name in names:
            self.assertTrue(any(name in item or item in name for item in served), name)

    def test_template_marks_interfaces_as_draft(self):
        """骨架故意留白：接口写草案、技术栈写待定，逼人补，而不是替人编。"""
        markdown = design_spec.template(REQUIREMENTS)
        self.assertIn("草案", markdown)
        self.assertIn("待定", markdown)
        report = design_spec.review(REQUIREMENTS, markdown)
        self.assertTrue(report["ok"], "骨架在结构上应可施工，只有待补项警告")
        codes = [item["code"] for item in report["warnings"]]
        self.assertIn("stack_undecided", codes)
        self.assertIn("interface_draft", codes)


class AuditTest(unittest.TestCase):
    def test_clean_design_passes(self):
        report = design_spec.review(REQUIREMENTS, _markdown())
        self.assertTrue(report["ok"], report["blocking"])
        self.assertEqual(report["coverage"]["ratio"], 1.0)

    def test_missing_module_blocks(self):
        """漏一个模块 = 漏做一整个功能，必须阻断。"""
        modules = _design()["modules"][:2]
        report = design_spec.review(REQUIREMENTS, _markdown(modules=modules))
        self.assertFalse(report["ok"])
        self.assertIn("req_no_module", [item["code"] for item in report["blocking"]])
        self.assertIn("信用约束", report["blocking"][0]["detail"])

    def test_extra_module_blocks(self):
        """多一个模块 = 做了需求评审没批过的东西，同样阻断。"""
        modules = _design()["modules"] + [{
            "id": "M9", "name": "推荐引擎", "serves": [], "duty": "猜你喜欢",
            "deps": [], "interfaces": ["`GET /api/rec` 入参：用户 出参：书目"], "data": []}]
        report = design_spec.review(REQUIREMENTS, _markdown(modules=modules))
        self.assertFalse(report["ok"])
        self.assertIn("scope_creep", [item["code"] for item in report["blocking"]])

    def test_support_module_declaring_real_requirements_is_not_creep(self):
        """支撑模块（登录/短信/通知）名字对不上任何需求模块，但「承接需求」指向真实模块。

        真实案例：点餐程序施工图写了「顾客登录与短信通知（支撑能力）」，承担需求 3.3 的
        登录与短信条目，模块名却必然不等于需求模块名。旧判定拿模块名去比需求模块名，
        把这种写实的支撑模块一律判成范围膨胀，施工图越完整越通不过。
        """
        modules = _design()["modules"] + [{
            "id": "M9", "name": "顾客登录与短信通知（支撑能力）",
            "serves": ["教材发布", "交换撮合"], "duty": "验证码登录与短信下发",
            "deps": [], "interfaces": ["`POST /api/auth/sms` 入参：手机号 出参：{sent}"], "data": ["用户"]}]
        report = design_spec.review(REQUIREMENTS, _markdown(modules=modules))
        self.assertNotIn("scope_creep", [item["code"] for item in report["blocking"]], report["blocking"])
        self.assertTrue(report["ok"], report["blocking"])

    def test_support_module_serving_unknown_requirement_still_blocks(self):
        """自称支撑模块、承接的却是需求规格里没有的东西——仍然是范围膨胀，不能被豁免。"""
        modules = _design()["modules"] + [{
            "id": "M9", "name": "会员积分体系", "serves": ["会员体系"],
            "duty": "积分兑换", "deps": [],
            "interfaces": ["`GET /api/points` 入参：用户 出参：积分"], "data": ["积分"]}]
        report = design_spec.review(REQUIREMENTS, _markdown(modules=modules))
        self.assertIn("scope_creep", [item["code"] for item in report["blocking"]])

    def test_module_without_interface_blocks(self):
        modules = _design()["modules"]
        modules[0] = {**modules[0], "interfaces": []}
        report = design_spec.review(REQUIREMENTS, _markdown(modules=modules))
        self.assertFalse(report["ok"])
        self.assertIn("module_no_interface", [item["code"] for item in report["blocking"]])

    def test_missing_acceptance_row_blocks(self):
        report = design_spec.review(REQUIREMENTS, _markdown(acceptance=_design()["acceptance_map"][:2]))
        self.assertFalse(report["ok"])
        self.assertIn("acceptance_missing", [item["code"] for item in report["blocking"]])

    def test_undecided_stack_is_warning_not_block(self):
        """技术栈本来由编排/执行阶段收敛，做成阻断就是假门禁。"""
        report = design_spec.review(
            REQUIREMENTS, _markdown(runtime={"form": "待定", "stack": "待定", "deploy": "待定"}))
        self.assertTrue(report["ok"])
        self.assertIn("stack_undecided", [item["code"] for item in report["warnings"]])

    def test_empty_design_blocks(self):
        report = design_spec.review(REQUIREMENTS, "# 设计规格\n\n## 模块划分\n")
        self.assertFalse(report["ok"])

    def test_report_carries_code_meaning(self):
        """只报「不可施工」没法照着改，判据编号要带解释。"""
        report = design_spec.review(REQUIREMENTS, _markdown(modules=_design()["modules"][:1]))
        self.assertIn("req_no_module", report["codes"])
        self.assertTrue(report["codes"]["req_no_module"])


REQUIREMENTS_DUNHAO = """# 需求规格 · 点餐

## 功能模块

### 下单、支付与退款
- 下单、支付、退款全流程闭环

### 菜单浏览
- 分类与关键字搜索

## 验收条件
- 能下单并完成退款
"""


class ServesSplitTest(unittest.TestCase):
    """「承接需求」里的顿号不能当分隔符切。

    顿号在这里是双重身份：既分隔多个需求，也可能就长在需求名里
    （「下单、支付与退款」是一个模块，不是两个）。原先解析阶段按 `[、,，;；/]` 切，
    这个名字会被切成「下单」「支付与退款」两段，评审再拿碎片去比需求模块名——
    能不能过全看子串匹配碰巧对不对，属于"这次侥幸、下次就阻断"的隐患。
    """

    def _modules(self, serves):
        return [
            {"id": "M1", "name": "下单、支付与退款", "serves": serves, "duty": "闭环",
             "deps": [], "interfaces": ["`POST /api/orders` 入参：订单 出参：订单号"], "data": ["订单"]},
            {"id": "M2", "name": "菜单浏览", "serves": ["菜单浏览"], "duty": "分类与搜索",
             "deps": [], "interfaces": ["`GET /api/menu` 入参：分类 出参：菜品"], "data": ["菜品"]},
        ]

    def test_module_name_with_dunhao_round_trips_whole(self):
        """带顿号的需求名解析回来必须是一条，不能被切成两段。"""
        markdown = _markdown(modules=self._modules(["下单、支付与退款"]))
        parsed = design_spec.parse(markdown)
        serves = parsed["modules"][0]["serves"]
        self.assertEqual(["下单、支付与退款"], serves)

    def test_design_serving_dunhao_requirement_passes(self):
        markdown = _markdown(modules=self._modules(["下单、支付与退款"]),
                             acceptance=[{"requirement": "下单、支付与退款", "criteria": "能下单并退款",
                                          "deliverable": "订单接口"},
                                         {"requirement": "菜单浏览", "criteria": "分类与搜索",
                                          "deliverable": "菜单接口"}])
        report = design_spec.review(REQUIREMENTS_DUNHAO, markdown)
        self.assertTrue(report["ok"], report["blocking"])

    def test_one_line_serving_two_modules_is_recognised(self):
        """「教材发布、交换撮合」是两段，要认领成两个真实模块，而不是一个怪名字。"""
        hits = design_spec._serves_hits("教材发布、交换撮合", ["教材发布", "交换撮合", "信用约束"])
        self.assertEqual(["教材发布", "交换撮合"], hits)

    def test_unknown_serve_still_blocks_scope_creep(self):
        """承接了需求规格里没有的东西，还是一律阻断。"""
        modules = self._modules(["下单、支付与退款"])
        modules.append({"id": "M3", "name": "会员积分体系", "serves": ["会员体系"], "duty": "积分",
                        "deps": [], "interfaces": ["`GET /api/points` 入参：用户 出参：积分"],
                        "data": ["积分"]})
        markdown = _markdown(modules=modules,
                             acceptance=[{"requirement": "下单、支付与退款", "criteria": "能下单并退款",
                                          "deliverable": "订单接口"},
                                         {"requirement": "菜单浏览", "criteria": "分类与搜索",
                                          "deliverable": "菜单接口"}])
        report = design_spec.review(REQUIREMENTS_DUNHAO, markdown)
        self.assertIn("scope_creep", [item["code"] for item in report["blocking"]])


class GenerateTest(unittest.TestCase):
    class _Client:
        def __init__(self, payload):
            self.payload = payload

        def chat_json(self, system, user):
            if isinstance(self.payload, Exception):
                raise self.payload
            return self.payload

    def test_model_output_is_normalized_and_rendered(self):
        payload = {
            "runtime": {"form": "单体 Web 服务", "stack": "Python", "deploy": "本地"},
            "modules": [
                {"id": "M1", "name": "教材发布", "serves": ["教材发布"], "duty": "录入",
                 "interfaces": ["`POST /api/books` 入参：书号 出参：信息"], "data": ["教材"]},
                {"id": "M2", "name": "交换撮合", "serves": ["交换撮合"], "duty": "排序",
                 "interfaces": ["`GET /api/matches` 入参：书号 出参：列表"], "data": []},
                {"id": "M3", "name": "信用约束", "serves": ["信用约束"], "duty": "互评",
                 "interfaces": ["`POST /api/ratings` 入参：评分 出参：信用分"], "data": []},
            ],
            "models": [{"name": "教材", "fields": ["id", "isbn"]}],
            "acceptance_map": [
                {"requirement": "教材发布", "criteria": "扫码出书名", "deliverable": "发布页"},
                {"requirement": "交换撮合", "criteria": "同校优先", "deliverable": "撮合接口"},
                {"requirement": "信用约束", "criteria": "低分限制", "deliverable": "信用规则"},
            ],
            "nfr": ["首屏 2 秒"],
        }
        result = design_spec.generate(self._Client(payload), REQUIREMENTS)
        self.assertTrue(result["ok"], result["error"])
        report = design_spec.review(REQUIREMENTS, result["markdown"])
        self.assertTrue(report["ok"], report["blocking"])

    def test_model_failure_returns_error_not_exception(self):
        """生成失败由调用方降级成骨架，不能把异常甩给主流程。"""
        result = design_spec.generate(self._Client(RuntimeError("超时")), REQUIREMENTS)
        self.assertFalse(result["ok"])
        self.assertIn("超时", result["error"])

    def test_model_without_modules_is_rejected(self):
        result = design_spec.generate(self._Client({"modules": []}), REQUIREMENTS)
        self.assertFalse(result["ok"])
        self.assertIn("模块", result["error"])

    def test_no_client_reports_clearly(self):
        result = design_spec.generate(None, REQUIREMENTS)
        self.assertFalse(result["ok"])
        self.assertIn("未配置模型", result["error"])

    def test_junk_fields_are_dropped_not_invented(self):
        payload = {"modules": [{"name": "教材发布", "interfaces": "不是数组"}, "字符串模块"], "models": "x"}
        result = design_spec.generate(self._Client(payload), REQUIREMENTS)
        self.assertTrue(result["ok"])
        parsed = design_spec.parse(result["markdown"])
        self.assertEqual([m["name"] for m in parsed["modules"]], ["教材发布"])
        self.assertEqual(parsed["modules"][0]["interfaces"], ["待补"], "接口丢了就该留空待补，不能编一个")


class DecomposeUsesDesignTest(unittest.TestCase):
    def test_design_reaches_pm_agent(self):
        """施工图必须真的被任务分解读到，否则这道门只是装饰。"""
        spec = parse_spec(REQUIREMENTS)
        agent = PMAgent(None, DecomposeConfig())
        tasks, meta = agent.decompose(spec, design=design_spec.parse(_markdown()))
        self.assertTrue(meta["design_spec"])
        self.assertTrue(tasks)

    def test_without_design_meta_says_so(self):
        spec = parse_spec(REQUIREMENTS)
        agent = PMAgent(None, DecomposeConfig())
        _, meta = agent.decompose(spec)
        self.assertFalse(meta["design_spec"])


class DigestTest(unittest.TestCase):
    def test_digest_changes_with_content(self):
        base = design_spec.digest(REQUIREMENTS)
        self.assertEqual(base, design_spec.digest(REQUIREMENTS))
        self.assertNotEqual(base, design_spec.digest(REQUIREMENTS + "\n- 新增一条\n"))


class GateTest(unittest.TestCase):
    """第二道门：没过评审、或需求改过，都不许进编排。"""

    def setUp(self):
        import tempfile
        from unittest.mock import patch

        import app as app_module

        self.app = app_module
        self._tmp = tempfile.TemporaryDirectory()
        self._patch = patch.object(app_module, "PROJECTS", self._tmp.name)
        self._patch.start()
        self.sid = "b" * 32
        session_dir = app_module._session_path(self.sid)
        session_dir.mkdir(parents=True, exist_ok=True)
        app_module._write_json(str(session_dir / "state.json"), {
            "id": self.sid, "kind": "requirements", "project_id": "c" * 32,
            "revision": 3, "state": {"phase": "approved", "draft": REQUIREMENTS},
        })

    def tearDown(self):
        self._patch.stop()
        self._tmp.cleanup()

    def test_missing_design_blocks(self):
        with self.assertRaises(ValueError) as ctx:
            self.app._approved_design(self.sid, REQUIREMENTS)
        self.assertIn("还没有设计规格", str(ctx.exception))

    def test_generate_requires_approved_requirements(self):
        session_dir = self.app._session_path(self.sid)
        self.app._write_json(str(session_dir / "state.json"), {
            "id": self.sid, "kind": "requirements", "project_id": "c" * 32,
            "revision": 1, "state": {"phase": "discussion", "draft": REQUIREMENTS},
        })
        with self.assertRaises(ValueError) as ctx:
            self.app._design_generate({"requirements_id": self.sid, "mode": "template"})
        self.assertIn("第一道门", str(ctx.exception))

    def test_draft_phase_blocks(self):
        self.app._design_generate({"requirements_id": self.sid, "mode": "template"})
        record = self.app._read_design(self.sid)
        record["phase"] = "draft"
        self.app._save_design(self.sid, record)
        with self.assertRaises(ValueError) as ctx:
            self.app._approved_design(self.sid, REQUIREMENTS)
        self.assertIn("尚未评审通过", str(ctx.exception))

    def test_approved_design_unlocks(self):
        generated = self.app._design_generate({"requirements_id": self.sid, "mode": "template"})
        self.assertTrue(generated["audit"]["ok"])
        self.app._design_approve({"requirements_id": self.sid, "note": "骨架可施工"})
        gate = self.app._approved_design(self.sid, REQUIREMENTS)
        self.assertTrue(gate["markdown"].strip())
        self.assertTrue(gate["design"]["modules"])

    def test_changed_requirements_invalidate_design(self):
        """需求规格改一个字，旧施工图就是另一栋楼——必须作废重评。"""
        self.app._design_generate({"requirements_id": self.sid, "mode": "template"})
        self.app._design_approve({"requirements_id": self.sid, "note": ""})
        with self.assertRaises(ValueError) as ctx:
            self.app._approved_design(self.sid, REQUIREMENTS + "\n- 新增一条需求\n")
        self.assertIn("修改过", str(ctx.exception))

    def test_approve_rejects_blocking_design(self):
        self.app._design_generate({"requirements_id": self.sid, "mode": "template"})
        record = self.app._read_design(self.sid)
        record["audit"] = {**record["audit"], "ok": False,
                           "blocking": [{"code": "req_no_module", "detail": "信用约束 没人承接"}]}
        self.app._save_design(self.sid, record)
        with self.assertRaises(ValueError) as ctx:
            self.app._design_approve({"requirements_id": self.sid, "note": "想蒙混过关"})
        self.assertIn("可施工性评审未通过", str(ctx.exception))
        self.assertEqual(self.app._read_design(self.sid)["phase"], "review")


if __name__ == "__main__":
    unittest.main()
