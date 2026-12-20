"""可视化结构守卫：把 index.html 的交付物变成可静态断言的契约。

为什么需要它（对应第六组分工表「可视化」一行的难点）：
  - 单文件两人共管：展示渲染与交互绑定两套函数在同一文件，改动容易互相覆盖；
  - 浏览器实测难自动化：真正的 Playwright 检查要装浏览器、起进程，CI 里不稳定。

所以这里不启动浏览器，只读 index.html 文本，检查五类交付物的关键锚点是否还在、
函数定义是否重复、DOM id 是否冲突、tab 与 pane 是否一一对应。它是「结构门禁」，
不替代浏览器检查（scripts/check_preview.cjs 负责交互行为），两者互补。

单一来源：CONTRACT 既是文档（人看交付物清单）也是门禁（机器跑断言），
避免「文档说有三屏，代码里其实删了一个」这种漂移。
"""

from __future__ import annotations

import re
from collections import Counter
from pathlib import Path
from typing import Any, Dict, Iterable, List, Sequence

ROOT = Path(__file__).resolve().parent
DEFAULT_HTML = ROOT / "web" / "index.html"

# 四类交付物 + 三屏的锚点。每一项都是「删了就会让交付物不完整」的东西。
# ids: 必须存在且唯一的 DOM id；functions: 必须存在且只定义一次的函数；
# classes: CSS 选择器片段（至少出现一次）；markers: 任意文本标记。
CONTRACT: Dict[str, Dict[str, Sequence[str]]] = {
    "三屏展示": {
        "ids": ["pane-spec", "pane-tasks", "pane-plan", "pane-quality", "pane-runs",
                "attentionPanel", "dagBox"],
        "functions": ["renderSpec", "renderTasks", "renderPlan", "renderDag", "switchTab"],
        "classes": [".tabs", ".panes", ".pane"],
        "markers": ['data-pane="spec"', 'data-pane="tasks"', 'data-pane="plan"'],
    },
    "DAG/泳道": {
        "ids": ["dagBox", "segDir", "segView", "heatLegendBox"],
        "functions": ["renderDag", "renderDagGrouped", "showTaskDetail", "renderPlanDiff"],
        "classes": ["svg.dag", ".dagwrap", ".dag-foot"],
        "markers": ["viewBox", "crit-flow", "crit-node"],
    },
    "台账表": {
        "ids": [],
        "functions": ["defectLedgerMarkup"],
        "classes": [".dl-t", ".dl-m"],
        "markers": ["缺陷台账", "ledger"],
    },
    "等你处理卡片": {
        "ids": ["attentionPanel", "nAttention"],
        "functions": ["loadAttention", "focusAttentionItem"],
        "classes": [".attention-card", ".attention-item"],
        "markers": ["/api/attention", "等你处理"],
    },
    # 拖拽重排：拖动只改 depends_on，不改坐标。语义函数与撤销入口缺一不可。
    "拖拽重排": {
        "ids": ["dagUndoDrag", "dagDragHint"],
        "functions": ["dragGate", "dragPath", "bindDagDrag", "undoLastDrag"],
        "classes": [".drag-ghost", ".node.drag-target", ".drag-hint"],
        "markers": ["DAG_DRAG_SEMANTICS_BEGIN", "dragGate(state.tasks", "rePlan()"],
    },
    # 移动位置：纯视图布局覆盖，与依赖重排互斥。删掉模式开关/重置入口/位置纯函数都得红灯。
    "移动布局": {
        "ids": ["segDragMode", "dagResetLayout"],
        "functions": ["applyDagPosition", "moveDagPosition", "bindDagDrag"],
        "classes": ["svg.dag.move-mode", ".drag-src", ".dag-foot"],
        "markers": ["DAG_LAYOUT_SEMANTICS_BEGIN", "state.dagPositions", "移动位置＝只改本屏布局"],
    },
}

# 已知合法的重复 id：这些出现在模板字符串里，同一时刻只渲染一个按钮。
# 新增例外必须写进这里并注明原因，否则守卫会拦下来。
ALLOWED_DUPLICATE_IDS: Dict[str, str] = {
    "${t.task_id}": "任务行模板占位符，逐任务渲染时各自唯一",
    "${esc(p.id)}": "项目列表模板占位符，逐项目渲染时各自唯一",
}

# 曾经这里给 rosterPick 开过例外（两个分支各渲染一个按钮）。后来把它改成
# data-roster-pick 属性选择器，重复 id 消失，例外也就删了——守卫不该为坏习惯让步。
ALLOWED_DUPLICATE_PREFIXES: Dict[str, str] = {}


def _html_text(html: str) -> str:
    """只看标签外的JS/HTML文本，忽略注释里的同名标记造成的误判。"""
    return re.sub(r"<!--.*?-->", " ", html, flags=re.S)


def check(html: str, *, allowed_duplicate_ids: Iterable[str] | None = None,
          allowed_prefixes: Iterable[str] | None = None) -> Dict[str, Any]:
    """对 index.html 文本做静态结构检查，返回结构化报告（不抛异常）。"""
    text = _html_text(html)
    extra_ids = set(allowed_duplicate_ids or ())
    extra_prefixes = set(allowed_prefixes or ())
    findings: List[Dict[str, str]] = []

    def add(kind: str, scope: str, detail: str) -> None:
        findings.append({"kind": kind, "scope": scope, "detail": detail})

    # 1) 交付物锚点：缺失即视为该交付物不完整。
    for name, rules in CONTRACT.items():
        for dom_id in rules["ids"]:
            if not re.search(r'id\s*=\s*["\']' + re.escape(dom_id) + r'["\']', text):
                add("missing_id", name, dom_id)
        for func in rules["functions"]:
            if not re.search(r"\bfunction\s+" + re.escape(func) + r"\s*\(", text):
                add("missing_function", name, func)
        for cls in rules["classes"]:
            needle = cls[1:] if cls.startswith(".") else cls
            if needle not in text:
                add("missing_class", name, cls)
        for marker in rules["markers"]:
            if marker not in text:
                add("missing_marker", name, marker)

    # 2) 重复函数定义：两人共管最常见的事故——后定义的覆盖前面的。
    funcs = re.findall(r"\bfunction\s+([A-Za-z_]\w*)\s*\(", text)
    for name, count in Counter(funcs).items():
        if count > 1:
            add("duplicate_function", "单文件共管", f"{name} 定义 {count} 次")

    # 3) 重复 DOM id：排除模板占位符与显式声明的分支按钮。
    ids = re.findall(r'\bid\s*=\s*["\']([^"\']+)["\']', text)
    allowed = set(ALLOWED_DUPLICATE_IDS) | extra_ids
    allowed_pfx = set(ALLOWED_DUPLICATE_PREFIXES) | extra_prefixes
    for name, count in Counter(ids).items():
        if count <= 1 or name in allowed or name in allowed_pfx:
            continue
        add("duplicate_id", "DOM", f"{name} 出现 {count} 次")

    # 4) tab 与 pane 必须一一对应，否则三屏切换会指向不存在的容器。
    tabs = set(re.findall(r'data-pane\s*=\s*["\']([^"\']+)["\']', text))
    panes = set(re.findall(r'id\s*=\s*["\']pane-([^"\']+)["\']', text))
    for name in sorted(tabs - panes):
        add("dangling_tab", "三屏展示", f"tab={name} 没有 pane-{name}")
    for name in sorted(panes - tabs):
        add("orphan_pane", "三屏展示", f"pane-{name} 没有对应 tab")

    blockers = [f for f in findings if f["kind"] in
                ("missing_id", "missing_function", "duplicate_function", "duplicate_id",
                 "dangling_tab", "orphan_pane")]
    return {
        "ok": not blockers,
        "contract_items": list(CONTRACT),
        "function_count": len(funcs),
        "dom_id_count": len(ids),
        "tab_count": len(tabs),
        "findings": findings,
        "blockers": blockers,
        "warnings": [f for f in findings if f not in blockers],
    }


def check_file(path: Path | str | None = None) -> Dict[str, Any]:
    target = Path(path) if path else DEFAULT_HTML
    text = target.read_text(encoding="utf-8")
    report = check(text)
    report["source"] = str(target)
    return report


def format_report(report: Dict[str, Any]) -> str:
    lines = [f"可视化结构守卫：{report.get('source', 'index.html 文本')}"]
    lines.append(f"  契约项 {len(report['contract_items'])} 类 ｜ 函数 {report['function_count']} ｜ "
                 f"DOM id {report['dom_id_count']} ｜ tab {report['tab_count']}")
    if not report["findings"]:
        lines.append("  ✓ 全部锚点存在，无重复定义，tab/pane 一一对应")
    for f in report["findings"]:
        lines.append(f"  ✗ [{f['kind']}] {f['scope']}：{f['detail']}")
    lines.append("结果：" + ("通过" if report["ok"] else "未通过"))
    return "\n".join(lines)


if __name__ == "__main__":
    import sys
    rep = check_file(sys.argv[1] if len(sys.argv) > 1 else None)
    print(format_report(rep))
    raise SystemExit(0 if rep["ok"] else 1)
