import json
import tempfile
import unittest
from io import BytesIO
from pathlib import Path
from unittest.mock import patch
from xml.etree import ElementTree
from zipfile import ZipFile

import app
from spec_document import word_document
import spec_edit

from tests.test_doc_templates import REQ_TEMPLATE
from spec_quality import inspect_spec
from spec_parser import parse_spec
from requirements_workflow import apply_spec_edit


class SpecQualityTest(unittest.TestCase):
    def test_counter_survives_reload(self):
        result = spec_edit.apply_edits(parse_spec(REQ_TEMPLATE).to_dict(), {"removed": ["R-007"]}, [])
        reloaded = parse_spec(result["spec_text"]).to_dict()
        added = spec_edit.apply_edits(reloaded, {"requirements": [{"text": "新增"}]}, [])
        self.assertEqual(added["changes"]["added"], ["R-008"])
        self.assertIn("R-006", added["spec_text"])

    def test_markdown_counter(self):
        old = REQ_TEMPLATE.replace("- [P2] R-007 支持导出月度对账单", "本期不涉及：暂不开发")
        saved = spec_edit.number_draft(REQ_TEMPLATE, old)
        self.assertEqual(parse_spec(saved).req_high_water, 7)
        new = spec_edit.number_draft(saved, saved.replace("## 4", "- [P2] 增加退款功能\n## 4"))
        self.assertIn("R-008 增加退款功能", new)
        self.assertEqual(parse_spec(new).section_notes["other"], "本期不涉及：暂不开发")

    def test_word(self):
        text = REQ_TEMPLATE.replace("对接微信支付统一下单接口", "接口 A&B <特殊字符>")
        with ZipFile(BytesIO(word_document(text, "草稿 V1"))) as archive:
            for name in archive.namelist():
                ElementTree.fromstring(archive.read(name))
            doc = ElementTree.fromstring(archive.read("word/document.xml"))
            self.assertIn("接口 A&B <特殊字符>", "".join(doc.itertext()))
            self.assertIn("草稿 V1", "".join(doc.itertext()))
            self.assertEqual(len(doc.findall(".//{*}hyperlink")), 9)
            self.assertIn(b"PAGE", archive.read("word/footer1.xml"))

    def test_restore(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(app, "PROJECTS", tmp):
            sid = "a" * 32
            path = Path(tmp) / "_workflow" / sid / "state.json"
            state = dict(draft=REQ_TEMPLATE, phase="approved", template_required=True)
            session = dict(id=sid, kind="requirements", state=state, revision=0,
                           project_id="", run_id="", workspace_path="")
            app._write_json(str(path), session)
            new = REQ_TEMPLATE.replace("微信支付", "扫码支付")
            edit = dict(id=sid, revision=0, action="edit-spec", draft=new)
            result = app._workflow_session(edit)
            self.assertNotIn("spec_versions", result)
            self.assertEqual(result["edit"]["changes"]["changed"], ["R-003", "R-005"])
            self.assertTrue(app._workflow_session(edit)["stale"])
            restore = dict(id=sid, revision=1, action="restore-spec", index=0)
            restored = app._workflow_session(restore)
            self.assertEqual(restored["state"]["draft"], REQ_TEMPLATE.strip())
            saved = json.loads(path.read_text(encoding="utf8"))
            self.assertEqual(len(saved["spec_versions"]), 3)
            saved["spec_versions"][1]["text"] = new.replace("## 5 接口需求", "")
            app._write_json(str(path), saved)
            with self.assertRaises(ValueError):
                app._workflow_session(dict(restore, index=1, revision=2))
            self.assertEqual(json.loads(path.read_text(encoding="utf8"))["revision"], 2)

    def test_export_numbering_and_scope(self):
        md = REQ_TEMPLATE.replace("R-001 ", "").replace(
            "- [P1] R-005 对接微信支付统一下单接口", "本期不涉及：离线运行")
        report = inspect_spec(md)
        self.assertIn("[P0] R-001 用户可浏览", report["export_text"])
        self.assertIn("本期不涉及：离线运行", report["export_text"])
        self.assertEqual(report["errors"], 0)

    def test_complete(self):
        report = inspect_spec(REQ_TEMPLATE)
        self.assertEqual((report["complete"], report["errors"], report["total"]), (9, 0, 7))

    def test_placeholders(self):
        for value in ("待补充。", "TBD", "TODO", "（待填写）", "暂未填写功能需求"):
            text = REQ_TEMPLATE.replace("对接微信支付统一下单接口", value)
            self.assertEqual(len(parse_spec(text).requirements), 6)
            self.assertEqual(inspect_spec(text)["complete"], 8)
            with self.assertRaises(ValueError):
                apply_spec_edit(dict(phase="approved", template_required=True), text)

    def test_mix(self):
        text = REQ_TEMPLATE.replace("R-005", "R-004").replace("## 6", "TODO\n## 6")
        report = inspect_spec(text)
        self.assertTrue(any(i["reason"].startswith("重复需求编号") for i in report["issues"]))
        self.assertTrue(any(i["reason"] == "无效占位语" for i in report["issues"]))

    def test_advice(self):
        text = REQ_TEMPLATE.replace("下单后 5 分钟内出餐", "系统能够正常运行").replace(
            "高峰时段下单响应小于 2 秒", "系统响应速度要快").replace("对接微信支付统一下单接口", "系统响应速度要快")
        report = inspect_spec(text)
        self.assertEqual((report["warnings"], report["errors"]), (4, 0))
        self.assertTrue(all(i["line"] for i in report["issues"]))
