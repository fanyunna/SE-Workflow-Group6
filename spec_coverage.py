"""原始需求追溯。读取、匹配和复核不产生写入。"""
from collections import Counter, defaultdict
from datetime import datetime
from hashlib import sha256
import re

from spec_parser import parse_spec
from spec_risk import inventory

ACTIONS = ("人工关联", "待补充", "本期不涉及", "无需关联")
PENDING = ("待确认", "待补充", "待复核", "关联失效")
TITLE = re.compile(r"^(?:#{1,6}\s*|[一二三四五六七八九十百\d]+[、.．]\s*)?"
                   r"[^，。；：:！？\n]{0,18}(?:功能|需求|说明|背景|简介|约束|管理端|学生端|管理员端)[:：]?$")
ACTION = re.compile(r"支持|可以|需要|应当|必须|允许|禁止|不得|最多|至少|自动|提供|能够|不超过|限制|要求|实现")


def digest(text):
    return sha256(text.encode("utf-8")).hexdigest()


def normalize(text):
    return re.sub(r"\s+", " ", text).strip(" 。；")


def sources(words, scope):
    result = {}
    for word in words:
        if not isinstance(word, str):
            continue
        for part in re.split(r"[\n。；;]+", word):
            part = re.sub(r"^\s*(?:[-*+]|\d+[.)、])\s+", "", part).strip()
            if not part or part.strip("！!。 ") in {"谢谢", "好的", "继续", "谢谢你"}:
                continue
            intro = re.match(r"^(?:本项目|该系统|本系统|我想开发|项目背景|主要面向)", part)
            parts = re.split(r"[，,](?=(?:系统|管理员|学生|用户)?(?:支持|需要|应当|必须|可以|允许|提供|能够))",
                             part, maxsplit=1) if intro else [part]
            for raw in parts:
                key = normalize(raw)
                if not key:
                    continue
                tag = ""
                if not ACTION.search(raw):
                    if TITLE.fullmatch(raw):
                        tag = "分类标题"
                    elif intro and raw == parts[0] and re.fullmatch(
                            r"(?:(?:本项目|本系统|该系统)?主要面向[^，,]{1,40}|我想开发一[个套款][^，,]{1,40}系统)", raw):
                        tag = "项目背景"
                result.setdefault(digest(scope + "\n" + key), (raw, tag))
    return result


def targets(spec, items):
    counts = Counter(r.req_id for r in spec.requirements)
    return {item["id"]: dict(id=item["id"], text=r.text, quote=r.quote, module=r.module,
                             line=r.line, fingerprint=digest(normalize(r.text)))
            for r, item in zip(spec.requirements, items) if item["id"] and counts[item["id"]] == 1}


def auto_links(options):
    links = defaultdict(set)
    for rid, item in options.items():
        for s in (item["quote"], item["text"]):
            if s:
                links[normalize(s)].add(rid)
    return links


def _fragments(text):
    tokens = re.findall(r"[\u4e00-\u9fff]+|[a-z0-9]+", text.lower())
    return {t[i:i+2] for t in tokens for i in range(len(t)-1)} - {"支持", "可以", "进行", "系统", "用户", "能够"}


def _constraints(text):
    numbers = set(re.findall(r"\d+(?:\.\d+)?(?:分钟|小时|秒|天|次|个|人|%|月|年)?", re.sub(r"\s+", "", text)))
    roles = set(re.findall("管理员|学生|教师|访客|顾客|店员|老师", text))
    limits = set(re.findall("禁止|不得|不能|不允许|至少|最多|仅限|不超过|不低于", text))
    return numbers, roles, limits


def _conflicts(source, text):
    """原话虽一致，但两侧明确给出的数值或角色不同，不能直接视为覆盖。"""
    left, right = _constraints(source), _constraints(text)
    return any(a and b and a != b for a, b in zip(left, right))


def _shared_terms(source, fragments):
    """合并相邻二元片段，避免把“备注少辣”展示成三个重叠的词。"""
    terms = []
    start = None
    source = source.lower()
    for i in range(len(source)):
        if source[i:i+2] in fragments:
            if start is None:
                start = i
        elif start is not None:
            terms.append(source[start:i+1])
            start = None
    return "、".join(dict.fromkeys(terms[:5]))


def suggestions(coverage, sid):
    row = next((r for r in coverage["rows"] if r["source_id"] == sid), None)
    if not row:
        return []
    source = row["source"]
    terms = _fragments(source)
    constraints = _constraints(source)
    candidates = []
    for target in coverage["targets"]:
        text = target["text"]
        fragments = _fragments(text + " " + target["quote"])
        common = terms & fragments
        exact = normalize(source) in (normalize(target["quote"]), normalize(text))
        if not common and not exact:
            continue
        module = bool(terms & _fragments(target["module"]))
        score = 2 * len(common) / max(1, len(terms) + len(fragments)) + int(exact) + .1 * module
        if score < .12:
            continue
        reason = "原话或正文相同" if exact else "共同片段 " + _shared_terms(source, common)
        if module:
            reason += "，所属模块相关"
        differences = [label for label, a, b in zip(("数值或时间", "角色权限", "限制条件"),
                                                    constraints, _constraints(text)) if a != b]
        warning = "请核对" + "、".join(differences) + "差异" if differences else ""
        candidates.append((score, dict(id=target["id"], reason=reason, warning=warning)))
    return [hint for _, hint in sorted(candidates, key=lambda entry: -entry[0])[:3]]


def build(spec, items, words, *, scope="", records=None, previous=None):
    options = targets(spec, items)
    auto = auto_links(options)
    rows = []
    entries = sources(words, scope)
    old = {}
    if entries and previous:
        prior = parse_spec(previous)
        old = targets(prior, inventory(previous, prior))
    prior_links = auto_links(old)
    for sid, (source, tag) in entries.items():
        record = (records or {}).get(sid) or {}
        key = normalize(source)
        action = record.get("status")
        ids = sorted(auto.get(key, set()) | prior_links.get(key, set()))
        if action:
            ids = record["requirement_ids"]
        elif tag:
            ids = []
        status = action or ("无需关联" if tag else "自动关联" if ids else "待确认")
        missing = [rid for rid in ids if rid not in options]
        hashes = record.get("content_hashes", {})
        changed = []
        for rid in ids:
            if rid not in options:
                continue
            prior_hash = hashes.get(rid) if action else old.get(rid, {}).get("fingerprint")
            if ((prior_hash and prior_hash != options[rid]["fingerprint"])
                    or (not action and _conflicts(source, options[rid]["text"]))):
                changed.append(rid)
        if missing:
            status = "关联失效"
        elif changed:
            status = "待复核"
        prior_text = record.get("originals", {}) if action else {
            rid: old[rid]["text"] for rid in ids if rid in old}
        rows.append(dict(source_id=sid, source=source, status=status, ids=ids, missing=missing,
                         changed=changed, originals=prior_text, manual=bool(action),
                         reason=record.get("reason", tag), confirmed_at=record.get("confirmed_at", ""),
                         pending=status in PENDING))
    counts = Counter(row["status"] for row in rows)
    total = len(rows) - counts["无需关联"] - counts["本期不涉及"]
    linked = counts["自动关联"] + counts["人工关联"]
    return dict(rows=rows, counts=dict(counts), available=bool(rows), total=total,
                pending=total-linked, linked=linked, targets=list(options.values()),
                progress=round(100 * linked / total, 1) if total else None)


def validate_store(store):
    if (not isinstance(store, dict) or not isinstance(store.get("records", {}), dict)
            or type(store.get("revision", 0)) is not int):
        raise ValueError("关联记录无效")
    for r in store.get("records", {}).values():
        if (not isinstance(r, dict) or r.get("status") not in ACTIONS
                or not isinstance(r.get("requirement_ids"), list)
                or not all(isinstance(i, str) for i in r["requirement_ids"])
                or not all(isinstance(r.get(field), dict) and all(isinstance(v, str) for v in r[field].values())
                           for field in ("originals", "content_hashes"))
                or not all(isinstance(r.get(field), str) for field in ("reason", "confirmed_at"))):
            raise ValueError("关联记录格式错误，请检查存档")


def update(store, coverage, body, version, reset=False):
    if body.get("spec_version") != version or body.get("revision") != store.get("revision", 0):
        raise ValueError("正文或关联记录已更新，请重新检测后再核对")
    row = next((r for r in coverage["rows"] if r["source_id"] == body.get("source_id")), None)
    if not row:
        raise ValueError("原始需求已变化，请重新检测")
    sid = row["source_id"]
    records = dict(store.get("records", {}))
    revision = store.get("revision", 0) + 1
    if reset:
        records.pop(sid, None)
    else:
        action, ids, reason = body.get("status"), body.get("requirement_ids", []), body.get("reason", "")
        if action not in ACTIONS or not isinstance(reason, str) or len(reason) > 1000:
            raise ValueError("请选择处理方式，说明最多 1000 字")
        if action == "本期不涉及" and not reason.strip():
            raise ValueError("请填写本期不涉及的原因")
        options = {item["id"]: item for item in coverage["targets"]}
        if not isinstance(ids, list) or any(not isinstance(i, str) or i not in options for i in ids):
            raise ValueError("需求编号缺失或重复，请重新选择")
        ids = list(dict.fromkeys(ids)) if action == "人工关联" else []
        if action == "人工关联" and not ids:
            raise ValueError("请至少选择一条有效需求")
        records[sid] = dict(source_id=sid, source_text=row["source"], status=action,
                            requirement_ids=ids, reason=reason.strip(), revision=revision,
                            confirmed_at=datetime.now().astimezone().isoformat(timespec="seconds"),
                            spec_version=version, content_hashes={i: options[i]["fingerprint"] for i in ids},
                            originals={i: options[i]["text"] for i in ids})
    return dict(records=records, revision=revision)
