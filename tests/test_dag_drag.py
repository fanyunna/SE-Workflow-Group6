"""拖拽语义层测试：既要证明语义正确，也要证明前端 JS 与 Python 不漂移。"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import dag_drag as dd

ROOT = Path(__file__).resolve().parent.parent
HTML = ROOT / "web" / "index.html"


def tasks():
    return [
        {"task_id": "A", "depends_on": [], "title": "需求解析"},
        {"task_id": "B", "depends_on": ["A"], "title": "设计"},
        {"task_id": "C", "depends_on": ["B"], "title": "实现"},
        {"task_id": "D", "depends_on": [], "title": "独立任务"},
    ]


class DragSemanticsTest(unittest.TestCase):
    def test_add_creates_dependency_and_marks_human(self):
        r = dd.apply_drag(tasks(), "C", "D")
        self.assertTrue(r["ok"])
        self.assertEqual(r["reason"], "added")
        self.assertEqual(r["after"], ["B", "D"])
        c = next(t for t in r["tasks"] if t["task_id"] == "C")
        self.assertEqual(c["depends_on"], ["B", "D"])
        self.assertEqual(c["origin"], "human")

    def test_duplicate_is_idempotent(self):
        r = dd.apply_drag(tasks(), "B", "A")
        self.assertTrue(r["ok"])
        self.assertFalse(r["changed"])
        self.assertEqual(r["reason"], "duplicate")
        self.assertIsNone(r["tasks"])

    def test_remove_edge(self):
        r = dd.apply_drag(tasks(), "C", "B", mode="remove")
        self.assertTrue(r["ok"])
        self.assertEqual(r["reason"], "removed")
        self.assertEqual(r["after"], [])
        self.assertTrue(dd.apply_drag(tasks(), "C", "A", mode="remove")["reason"] == "no_dep")

    def test_clear_to_blank(self):
        r = dd.apply_drag(tasks(), "C", None, mode="clear")
        self.assertTrue(r["ok"])
        self.assertEqual(r["reason"], "cleared")
        self.assertEqual(r["after"], [])
        self.assertTrue(dd.apply_drag(tasks(), "A", None, mode="clear")["reason"] == "no_dep")

    def test_self_dependency_rejected(self):
        r = dd.apply_drag(tasks(), "A", "A")
        self.assertFalse(r["ok"])
        self.assertEqual(r["reason"], "self")
        self.assertIsNone(r["tasks"])

    def test_direct_cycle_rejected_with_path(self):
        r = dd.apply_drag(tasks(), "A", "B")
        self.assertFalse(r["ok"])
        self.assertEqual(r["reason"], "cycle")
        self.assertEqual(r["cycle"], ["A", "B", "A"])
        self.assertIn("A → B → A", r["message"])

    def test_transitive_cycle_rejected(self):
        r = dd.apply_drag(tasks(), "A", "C")
        self.assertFalse(r["ok"])
        self.assertEqual(r["cycle"], ["A", "C", "B", "A"])

    def test_unknown_and_missing_target_rejected(self):
        self.assertEqual(dd.apply_drag(tasks(), "X", "A")["reason"], "unknown_task")
        self.assertEqual(dd.apply_drag(tasks(), "A", "X")["reason"], "unknown_task")
        self.assertEqual(dd.apply_drag(tasks(), "A", None)["reason"], "missing_target")
        self.assertEqual(dd.apply_drag(tasks(), "A", "B", mode="fly")["reason"], "invalid_mode")

    def test_input_never_mutated(self):
        original = tasks()
        before = json.dumps(original, ensure_ascii=False)
        for src, tgt, mode in [("C", "D", "add"), ("C", "B", "remove"), ("C", None, "clear")]:
            dd.apply_drag(original, src, tgt, mode=mode)
        self.assertEqual(json.dumps(original, ensure_ascii=False), before)

    def test_snapshot_is_deep_and_detachable(self):
        snap = dd.snapshot(tasks())
        snap[1]["depends_on"].append("D")
        self.assertEqual(tasks()[1]["depends_on"], ["A"])

    def test_result_is_json_serializable(self):
        for r in (dd.apply_drag(tasks(), "C", "D"), dd.apply_drag(tasks(), "A", "B")):
            json.dumps(r, ensure_ascii=False)

    def test_path_helper(self):
        self.assertEqual(dd.find_dependency_path(tasks(), "C", "A"), ["C", "B", "A"])
        self.assertIsNone(dd.find_dependency_path(tasks(), "A", "C"))


class FrontendAlignmentTest(unittest.TestCase):
    """前端 dragGate 与 Python apply_drag 用同一批向量对账，防双实现漂移。"""

    @classmethod
    def setUpClass(cls):
        cls.node = shutil.which("node")
        cls.html = HTML.read_text(encoding="utf-8")

    def _vectors(self):
        return [
            {"tasks": tasks(), "source": "C", "target": "D", "mode": "add"},
            {"tasks": tasks(), "source": "B", "target": "A", "mode": "add"},
            {"tasks": tasks(), "source": "A", "target": "B", "mode": "add"},
            {"tasks": tasks(), "source": "A", "target": "C", "mode": "add"},
            {"tasks": tasks(), "source": "A", "target": "A", "mode": "add"},
            {"tasks": tasks(), "source": "C", "target": "B", "mode": "remove"},
            {"tasks": tasks(), "source": "C", "target": None, "mode": "clear"},
            {"tasks": tasks(), "source": "X", "target": "A", "mode": "add"},
        ]

    def test_same_vectors_same_result(self):
        if not self.node:
            self.skipTest("本机无 node，跳过前后端语义对账（CI 另有 Python 语义门禁）")
        begin = "/* DAG_DRAG_SEMANTICS_BEGIN */"
        end = "/* DAG_DRAG_SEMANTICS_END */"
        self.assertIn(begin, self.html)
        self.assertIn(end, self.html)
        sem = self.html.split(begin, 1)[1].split(end, 1)[0]
        vectors = self._vectors()
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            (d / "semantics.cjs").write_text(sem + "\nmodule.exports = { dragGate };\n", encoding="utf-8")
            (d / "vectors.json").write_text(json.dumps(vectors, ensure_ascii=False), encoding="utf-8")
            (d / "run.cjs").write_text(
                "const v=require('./vectors.json');const {dragGate}=require('./semantics.cjs');"
                "console.log(JSON.stringify(v.map(x=>dragGate(x.tasks,x.source,x.target,x.mode))));",
                encoding="utf-8")
            out = subprocess.run([self.node, "run.cjs"], cwd=tmp, capture_output=True,
                                 text=True, encoding="utf-8", timeout=30)
            self.assertEqual(out.returncode, 0, out.stderr)
            js_results = json.loads(out.stdout)
        py_results = [dd.apply_drag(v["tasks"], v["source"], v["target"], mode=v["mode"])
                      for v in vectors]
        keys = ("ok", "changed", "reason", "before", "after", "cycle")
        for i, (js, py) in enumerate(zip(js_results, py_results)):
            for k in keys:
                self.assertEqual(js[k], py[k], f"向量 {i} 字段 {k} 前后端不一致")


if __name__ == "__main__":
    unittest.main()
