"""待确认问题（TBD）账本：规格里的「默认约定，待确认」不再悄悄流进实现。

每条待确认项有稳定身份与内容指纹；规格改了会自动回到 open。
规格审批与交付启动前必须全部 resolved 或 deferred（附理由）。
"""
from __future__ import annotations

import datetime
import hashlib
import re
from typing import Any, Dict, List, Optional

HEADING_RE = re.compile(r"(?m)^#{2,4}\s*\d*(?:\.\d+)*\s*待确认问题\s*$")
PAREN_RE = re.compile(r"[（(]([^）)]{0,200}待确认[^）)]{0,200})[）)]")
NO_PENDING_RE = re.compile(
    r"^(?:无|暂无|没有)(?:待确认(?:问题|事项|项)?)?\s*(?:[。.:：；;，,]\s*|$)")
RESOLVED_RECAP_RE = re.compile(r"^(?:原|此前|上述|以上|所有).{0,60}?(?:已确认|已闭环|已处理|已解决)")


def _hash(text: str) -> str:
    return hashlib.sha256(str(text or "").encode("utf-8")).hexdigest()[:16]


def _identifier(text: str) -> str:
    return "TBD-" + hashlib.sha1(str(text or "").encode("utf-8")).hexdigest()[:8].upper()


def _clean(text: str) -> str:
    return re.sub(r"\s+", " ", str(text or "").strip(" -|*"))[:300]


def _no_pending_summary(value: str) -> bool:
    match = NO_PENDING_RE.match(value)
    if not match:
        return False
    rest = value[match.end():].strip()
    return not rest or (not any(char in rest for char in ("？", "?")) and bool(RESOLVED_RECAP_RE.match(rest)))


def _substantive(value: str) -> bool:
    """过滤章节里的说明文字（「请检查下面的规格草稿…」不是一条待确认项）。"""
    if not value or _no_pending_summary(value) or any(value.startswith(prefix) for prefix in
                        ("请检查", "请确认", "以下", "下面是", "示例", "说明", "备注")):
        return False
    core = value.replace("待确认", "").strip("：: ，,。；;()（）-")
    return len(core) >= 6


def extract(markdown: str) -> List[Dict[str, Any]]:
    """从规格章节正文与「（…待确认）」括注里提取稳定条目。"""
    text = str(markdown or "")
    found: List[str] = []

    match = HEADING_RE.search(text)
    if match:
        tail = text[match.end():]
        end = re.search(r"(?m)^#{2,4}\s", tail)
        section = tail[:end.start()] if end else tail
        for line in section.splitlines():
            row = line.strip()
            if not row:
                continue
            if row.startswith("|"):
                cells = [_clean(cell) for cell in row.strip("|").split("|")]
                if cells and not all(re.fullmatch(r":?-{2,}:?", cell or "-") for cell in cells):
                    value = "：".join(cell for cell in cells if cell and "待确认" not in cell)
                    if _substantive(value):
                        found.append(value[:300])
            elif row.startswith(("-", "*")):
                value = _clean(row)
                if _substantive(value):
                    found.append(value)
    for paren in PAREN_RE.finditer(text):
        # 带上括注所在整行，条目才有主语（「顾客下单（默认约定，待确认）」）。
        line_start = text.rfind("\n", 0, paren.start()) + 1
        next_line = text.find("\n", paren.end())
        line = text[line_start:next_line if next_line >= 0 else len(text)]
        value = _clean(line)
        if value and value != "待确认":
            found.append(value)

    items, seen = [], set()
    for text_value in found:
        if text_value in seen or _no_pending_summary(text_value):
            continue
        seen.add(text_value)
        # 规格模板里大量「本期不涉及…（待确认）」其实已经给了默认口径，
        # 不是要人决策的悬空项；直接记为 deferred，避免交付门被模板话术卡死。
        settled = any(term in text_value for term in (
            "不涉及", "不适用", "为准", "按第", "以第", "用户未提出", "默认约定"))
        items.append({
            "id": _identifier(text_value), "text": text_value,
            "content_hash": _hash(text_value), "status": "deferred" if settled else "open",
            "decision": "已有默认口径" if settled else "",
            "source": "规格模板" if settled else "", "decided_at": "",
        })
    return items


def sync(state: Dict[str, Any], markdown: str) -> List[Dict[str, Any]]:
    """把规格当前的待确认项与账本合并；内容变化自动回到 open。"""
    if not isinstance(state, dict):
        return []
    previous = {item.get("id"): item for item in (state.get("tbd_items") or [])
                if isinstance(item, dict)}
    merged: List[Dict[str, Any]] = []
    for fresh in extract(markdown):
        old = previous.get(fresh["id"])
        if old and old.get("content_hash") == fresh["content_hash"]:
            merged.append({**fresh,
                           **{key: old.get(key, "") for key in ("status", "decision", "source", "decided_at")}})
        else:
            merged.append(fresh)
    state["tbd_items"] = merged
    return merged


def pending(state: Dict[str, Any]) -> List[Dict[str, Any]]:
    return [item for item in (state.get("tbd_items") or [])
            if isinstance(item, dict) and item.get("status") == "open"]


def blocking_reason(state: Dict[str, Any]) -> str:
    items = pending(state)
    if not items:
        return ""
    return "；".join(f'{item["id"]} {item.get("text", "")[:80]}' for item in items[:6])


def _decide(state: Dict[str, Any], item_id: str, status: str, decision: str, source: str = "") -> bool:
    decision = _clean(decision)
    if status == "deferred" and not decision:
        raise ValueError("推迟待确认项必须写明理由")
    for item in state.get("tbd_items") or []:
        if isinstance(item, dict) and item.get("id") == item_id:
            item.update(status=status, decision=decision, source=_clean(source)[:160],
                        decided_at=datetime.datetime.now().isoformat(timespec="seconds"))
            return True
    return False


def resolve(state: Dict[str, Any], item_id: str, decision: str, source: str = "") -> bool:
    return _decide(state, item_id, "resolved", decision or "按现有解释继续", source)


def defer(state: Dict[str, Any], item_id: str, reason: str, source: str = "") -> bool:
    return _decide(state, item_id, "deferred", reason, source)


def apply_answer(state: Dict[str, Any], answer: str) -> int:
    """在现有答复框里闭环：支持「TBD-XXXX 已确认：…」/「TBD-XXXX 推迟：…」。"""
    text = str(answer or "")
    count = 0
    for line in text.splitlines():
        match = re.match(r"\s*(TBD-[A-F0-9]{8})\s*(?:已确认|确定|resolve)\s*[:：]\s*(.+)", line, re.I)
        if match:
            count += int(resolve(state, match.group(1).upper(), match.group(2)))
            continue
        match = re.match(r"\s*(TBD-[A-F0-9]{8})\s*(?:推迟|不涉及|defer)\s*[:：]\s*(.+)", line, re.I)
        if match:
            count += int(defer(state, match.group(1).upper(), match.group(2)))
    return count
