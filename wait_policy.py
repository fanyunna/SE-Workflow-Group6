"""等待态策略：等待原因分类、人类可答性判据、计划签名与默认值。

设计动机（2026-12-20）：用户看到的"请补充返工范围 / 补充 T-03 的依赖"其实是
系统内部规划失败，不是产品问题。把它伪装成"需要你回答"占用人的决策通道，
既答不上来，又掩盖了真正该自愈的 bug。本模块把"能不能、该不该问人"变成
可测试的纯函数，供 delivery_workflow 与 requirements_workflow 共用。

口径：
- permission / environment / product_ambiguity 是真正需要人的三类，原样交互；
- plan_bug / model_stuck 是内部故障，先自愈，自愈失败才升级，且升级文案必须
  改写成产品语言，不带原技术文本；
- 每个等待指引都带 default_action，"我不知道"也永远向前推进。
"""
from __future__ import annotations

import hashlib
import json
import re
from enum import Enum


class WaitKind(str, Enum):
    """等待原因。str 枚举保证直接 JSON 序列化后前端拿到的是字符串。"""

    PERMISSION = "permission"              # 授权：跑测试 / 放行写入 / 模型账户
    ENVIRONMENT = "environment"            # 环境：缺依赖 / 缺浏览器 / 外部工具
    PRODUCT_AMBIGUITY = "product_ambiguity"  # 产品歧义：规格没说清，回需求台账
    PLAN_BUG = "plan_bug"                  # 规划故障：任务依赖/范围/编排出错
    MODEL_STUCK = "model_stuck"            # 模型卡住：截断/超时/反复同一策略


# 五个计划动作：id 稳定，前端按 id 提交，后端按 id 派发。
PLAN_ACTIONS = (
    {"id": "split_task", "label": "拆小任务",
     "effect": "把出问题的任务拆成可独立执行的步骤，再继续",
     "description": "对审查指出的问题任务做确定性拆分，每步单独执行。",
     "default": False},
    {"id": "narrow_scope", "label": "按证据放开写入范围",
     "effect": "按审查证据放开任务需要写的文件，并把本轮边界记入契约",
     "description": "不改验收要求，只把审查点名的新文件并入任务可写范围。",
     "default": False},
    {"id": "human_confirm", "label": "验收改为人工确认",
     "effect": "仅把提示级问题改成人工确认，阻断级问题不受影响",
     "description": "对能人工核对的验收条件留痕为人工确认，不降低阻断标准。",
     "default": False},
    {"id": "defer_feature", "label": "推迟这个功能",
     "effect": "把对应需求/任务标为推迟，从本轮阻断集合移除并记录决策",
     "description": "本期先交付其余功能，推迟项写进决策台账，不静默丢弃。",
     "default": False},
    {"id": "replan_remaining", "label": "就地重规划剩余任务",
     "effect": "重新编排还没完成的任务，取代「调整规格后重新执行」",
     "description": "规格不动，只重排剩余任务的依赖与批次。",
     "default": False},
)
PLAN_ACTION_IDS = tuple(item["id"] for item in PLAN_ACTIONS)

# 默认出口文案：不带任何"写下修复方向"的暗示。
DEFAULT_ACTION_LABEL = "我不知道，按默认处理"

# 技术文本判据。命中任一条即判定"人不该看到、也答不上来"。
_FILE_PATH_RE = re.compile(r"[\w./\\-]+\.(?:py|js|ts|tsx|jsx|json|md|txt|html|css|yml|yaml|sql|java|go|rs)\b", re.I)
_FUNC_DEF_RE = re.compile(r"\b(?:def|class)\s+[A-Za-z_]\w*", re.I)
_FUNC_CALL_RE = re.compile(r"\b[A-Za-z_]\w*\s*\(")
_TEST_NAME_RE = re.compile(r"\btest_[A-Za-z0-9_]+\b", re.I)
_TASK_ID_RE = re.compile(r"\b[TRE]-\d+\b", re.I)
_HTTP_RE = re.compile(r"\bHTTP\s*[-:]?\s*[1-5]\d{2}\b", re.I)
_TECHNICAL_WORDS = ("契约", "验收参数", "返工范围")


def technical_hits(text):
    """返回命中的技术文本特征列表（供测试与升级文案解释用）。"""
    value = str(text or "")
    hits = []
    if _FILE_PATH_RE.search(value):
        hits.append("文件路径")
    if _FUNC_DEF_RE.search(value) or _FUNC_CALL_RE.search(value):
        hits.append("函数名")
    if _TEST_NAME_RE.search(value):
        hits.append("测试名")
    if _TASK_ID_RE.search(value):
        hits.append("任务号")
    if _HTTP_RE.search(value):
        hits.append("HTTP 状态码")
    for word in _TECHNICAL_WORDS:
        if word in value:
            hits.append(word)
    return hits


def is_technical(text):
    return bool(technical_hits(text))


def human_answerable(question, issues=None, kind=None):
    """该等待态是否该渲染给人回答。

    permission / environment / product_ambiguity 是 genuine human-in-the-loop；
    plan_bug / model_stuck 即使文案看起来"温和"，也属内部故障，直接转自愈。
    其余情况按文本判据：出现路径/函数/测试/任务号/状态码/契约词就不该问人。
    """
    try:
        kind = WaitKind(kind) if kind else None
    except ValueError:
        kind = None
    if kind in (WaitKind.PERMISSION, WaitKind.ENVIRONMENT, WaitKind.PRODUCT_AMBIGUITY):
        return True
    if kind in (WaitKind.PLAN_BUG, WaitKind.MODEL_STUCK):
        return False
    parts = [str(question or "")]
    for issue in issues or []:
        if isinstance(issue, dict):
            parts.append(str(issue.get("message") or ""))
            parts.append(str(issue.get("detail") or ""))
        else:
            parts.append(str(issue))
    return not is_technical(" ".join(parts))


def product_language(question, issues=None, kind=None):
    """把内部故障文案改写成产品语言。升级给人时只显示这个版本。

    去掉技术原文，按 kind 给一句产品能懂的话 + 当前受影响的功能。绝不保留
    "请补充返工范围/依赖/测试名"这类人答不上来的句子。
    """
    try:
        kind = WaitKind(kind) if kind else None
    except ValueError:
        kind = None
    if kind == WaitKind.MODEL_STUCK:
        lead = "自动处理暂时中断，已保存进度。"
    elif kind == WaitKind.PLAN_BUG:
        lead = "系统自动排程遇到故障，进度已保存。"
    else:
        lead = "需要处理一个问题，进度已保存。"
    tasks = []
    for issue in issues or []:
        if not isinstance(issue, dict):
            continue
        for tid in issue.get("task_ids") or []:
            if tid and tid not in tasks:
                tasks.append(str(tid))
    if tasks:
        return lead + "受影响的功能：" + "、".join(tasks[:5]) + "。可以直接选择下面的处理方式。"
    return lead + "可以直接选择下面的处理方式，不需要填写技术细节。"


def plan_signature(state):
    """计划指纹：任务 ID、依赖、验收条件、写入范围、验收方式、推迟集合。

    计划动作前后签名完全一致 = 计划没真变，不允许重跑同一个 worker。
    """
    tasks = []
    for task in sorted(state.get("tasks") or [], key=lambda t: str(t.get("task_id") or "")):
        tasks.append({
            "id": str(task.get("task_id") or ""),
            "depends": sorted(str(d) for d in task.get("depends_on") or []),
            "acceptance": sorted(str(c) for c in task.get("acceptance_criteria") or []),
            "scope": sorted(str(p) for p in task.get("files_allowed") or []),
            "status": str(task.get("status") or ""),
        })
    criteria = []
    for criterion in sorted(state.get("criteria") or [], key=lambda c: str(c.get("id") or "")):
        criteria.append({
            "id": str(criterion.get("id") or ""),
            "text": str(criterion.get("text") or ""),
            "method": str(criterion.get("method") or ""),
            "task": str(criterion.get("task_id") or ""),
        })
    plan = state.get("plan") or {}
    blocked = sorted(str(b.get("task_id") or "") for b in plan.get("blocked") or []
                     if isinstance(b, dict))
    batches = [[str(t) for t in batch.get("task_ids") or []]
               for batch in plan.get("batches") or [] if isinstance(batch, dict)]
    contract_grants = state.get("contract_grants") or {}
    payload = {
        "tasks": tasks, "criteria": criteria,
        "plan": {"blocked": blocked, "batches": batches},
        "deferred": sorted(str(d) for d in state.get("deferred_features") or []),
        # 本轮写入边界也是计划的一部分：审查点名的文件即使已被通配符覆盖，
        # 一旦写进 contract_grants 也算"计划真变了"，不能算空转重跑。
        "contract_grants": {
            str(tid): sorted(str(p) for p in (paths or []))
            for tid, paths in contract_grants.items()
        },
    }
    return hashlib.sha256(
        json.dumps(payload, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()[:16]


def default_action_for(state, kind=None):
    """非技术默认出口，永远向前，绝不等于"写下修复方向"。"""
    try:
        kind = WaitKind(kind) if kind else None
    except ValueError:
        kind = None
    issues = state.get("issues") or []
    has_blocking = any(isinstance(i, dict) and i.get("severity") == "blocking"
                       for i in issues)
    if kind == WaitKind.PRODUCT_AMBIGUITY:
        return {"id": "defer_feature", "action": "assume_current",
                "label": DEFAULT_ACTION_LABEL,
                "detail": "按现有解释继续，并把这次假设记入决策台账。"}
    if kind in (WaitKind.PERMISSION, WaitKind.ENVIRONMENT):
        return {"id": "retry", "action": "retry",
                "label": DEFAULT_ACTION_LABEL,
                "detail": "稍后重试当前阶段，进度不会丢。"}
    if state.get("product_startup_id") or state.get("can_deliver_with_issues") is False:
        return None
    if has_blocking:
        return {"id": "defer_feature", "action": "defer",
                "label": DEFAULT_ACTION_LABEL,
                "detail": "推迟对应的功能，先交付其余部分，并记录这次决策。"}
    return {"id": "deliver_with_issues", "action": "deliver_with_issues",
            "label": DEFAULT_ACTION_LABEL,
            "detail": "按已知提示级问题交付，问题逐条留痕。"}
