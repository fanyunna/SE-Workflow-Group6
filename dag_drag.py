"""DAG 拖拽语义层：把「拖动卡片」翻译成编排器认得的依赖变更。

为什么单独成文件（对应第六组「可视化」分块的边界）：
  - `renderDag()` 里的 x/y 是渲染时按依赖层级现算的派生量，`contracts.Task` 和
    `orchestrator` 根本没有"坐标"字段。只改坐标不改名依赖，重排后节点必然弹回原位。
  - 拖动的真实语义只有两种：拖到某节点上 = 「本任务要等它」（新增依赖），
    拖到空白 = 「本任务不再等任何任务」（清空依赖）。两者都落在 `depends_on` 上。
  - 拖拽事件绑定属于交互联调区、视觉反馈属于展示渲染区、`graph.py` 又是组长独占。
    把最易错的语义（成环、幂等、自依赖）抽到这里做成纯函数，谁都不用改别人的文件。

本模块不依赖任何第三方库，也不读写磁盘：输入 JSON 风格的任务字典列表，输出新列表。
前端 `dragGate()` 与本模块输出结构对齐，测试用同一批向量对账，防止两份实现漂移。

语义约定：
  - `A.depends_on` 含 B 表示「A 要等 B」，即边 B → A（与 DAG 里的箭头方向一致）。
  - 把 A 拖到 B 上：A.depends_on += B（B → A）。
  - 若 B（传递）依赖 A，再加这条边就成环，必须拒绝并给出环路供界面提示。
"""
from __future__ import annotations

from typing import Any, Dict, List, Optional, Sequence

TaskLike = Dict[str, Any]
MODES = ("add", "remove", "clear")


def _index(tasks: Sequence[TaskLike]) -> Dict[str, TaskLike]:
    return {t["task_id"]: t for t in tasks
            if isinstance(t, dict) and isinstance(t.get("task_id"), str)}


def _deps(task: TaskLike) -> List[str]:
    raw = task.get("depends_on") or []
    if isinstance(raw, str):
        raw = [raw]
    return [d for d in raw if isinstance(d, str)]


def find_dependency_path(tasks: Sequence[TaskLike], start: str, goal: str) -> Optional[List[str]]:
    """沿 depends_on 找 start ⇒ goal 的一条最短路径（含首尾）；找不到返回 None。"""
    if start not in _index(tasks) or goal not in _index(tasks):
        return None
    by_id = _index(tasks)
    queue: List[List[str]] = [[start]]
    seen = {start}
    while queue:
        path = queue.pop(0)
        node = path[-1]
        if node == goal:
            return path
        for dep in _deps(by_id.get(node, {})):
            if dep not in by_id:
                continue
            if dep == goal:
                return path + [dep]
            if dep not in seen:
                seen.add(dep)
                queue.append(path + [dep])
    return None


def _result(ok: bool, reason: str, message: str, *, source: str,
            target: Optional[str], before: Sequence[str], after: Sequence[str],
            cycle: Optional[List[str]] = None, changed: Optional[bool] = None,
            tasks: Optional[List[TaskLike]] = None) -> Dict[str, Any]:
    return {
        "ok": ok,
        "changed": (before != after) if changed is None else changed,
        "reason": reason,
        "source": source,
        "target": target,
        "before": list(before),
        "after": list(after),
        "cycle": cycle or [],
        "message": message,
        # 只有成功变更时才给新任务列表；失败时前端必须保留原状态。
        "tasks": tasks,
    }


def _copy_tasks(tasks: Sequence[TaskLike], source: str, deps: Sequence[str]) -> List[TaskLike]:
    """浅拷贝整组任务，只替换 source 的依赖表——不动调用方传入的对象。"""
    out: List[TaskLike] = []
    for t in tasks:
        clone = dict(t)
        if clone.get("task_id") == source:
            clone["depends_on"] = list(deps)
            clone["origin"] = "human"  # 人工拖拽与 editTask 的口径一致
        out.append(clone)
    return out


def apply_drag(tasks: Sequence[TaskLike], source: str, target: Optional[str] = None,
               *, mode: str = "add") -> Dict[str, Any]:
    """执行一次拖拽语义变更，返回结果字典。不修改输入的 tasks。

    Args:
        tasks: JSON 风格任务列表（含 task_id / depends_on）。
        source: 被拖动的任务 id。
        target: 落点任务 id；mode="clear" 时可省略。
        mode: add（拖到节点上）/ remove（从某节点拖走该依赖）/ clear（拖到空白）。
    """
    if mode not in MODES:
        return _result(False, "invalid_mode", f"未知拖拽模式：{mode}",
                       source=source, target=target, before=[], after=[])
    by_id = _index(tasks)
    if source not in by_id:
        return _result(False, "unknown_task", f"找不到被拖动的任务：{source}",
                       source=source, target=target, before=[], after=[])
    before = _deps(by_id[source])
    if mode != "clear":
        if not target:
            return _result(False, "missing_target", "拖拽落点为空，无法建立或删除依赖",
                           source=source, target=target, before=before, after=before)
        if target not in by_id:
            return _result(False, "unknown_task", f"找不到落点任务：{target}",
                           source=source, target=target, before=before, after=before)
        if source == target:
            return _result(False, "self", "任务不能依赖自己",
                           source=source, target=target, before=before, after=before)

    if mode == "add":
        if target in before:
            return _result(True, "duplicate", f"{source} 已经依赖 {target}，无需重复拖动",
                           source=source, target=target, before=before, after=before)
        # A 要等 B；若 B 已经（传递）等 A，这条边会闭成环。
        path = find_dependency_path(tasks, target, source)
        if path:
            cycle = [source] + path
            return _result(False, "cycle", "会形成循环依赖：" + " → ".join(cycle),
                           source=source, target=target, before=before, after=before,
                           cycle=cycle)
        after = before + [target]
        message = f"已建立依赖 {target} → {source}，可重排"
    elif mode == "remove":
        if target not in before:
            return _result(True, "no_dep", f"{source} 并不依赖 {target}",
                           source=source, target=target, before=before, after=before)
        after = [d for d in before if d != target]
        message = f"已删除依赖 {target} → {source}，可重排"
    else:  # clear
        if not before:
            return _result(True, "no_dep", f"{source} 没有依赖可清空",
                           source=source, target=None, before=before, after=before)
        after = []
        message = f"已清空 {source} 的依赖，它将成为起点任务，可重排"

    return _result(True,
                   "added" if mode == "add" else "removed" if mode == "remove" else "cleared",
                   message, source=source, target=target, before=before, after=after,
                   tasks=_copy_tasks(tasks, source, after))


def snapshot(tasks: Sequence[TaskLike]) -> List[TaskLike]:
    """给「一次拖动 = 一次可撤销操作」用的深拷贝快照。"""
    return [dict(t, depends_on=list(_deps(t))) for t in tasks]
