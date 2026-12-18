"""只读检查，审批、导出和编辑器共用同一套规则。"""
import hashlib
import re

import doc_templates as templates
from spec_parser import parse_spec


def inspect_spec(text, require_template=True):
    if not isinstance(text, str) or len(text) > 100_000:
        raise ValueError("请输入不超过 100000 字的规格正文")
    spec = parse_spec(text)
    issues = []
    chapters = [{"name": name, "line": 0, "status": "ok"} for name in templates.REQ_CHAPTERS]
    locations = {c["name"]: c for c in chapters}
    positions = {}
    subs = {}
    current = ""

    def issue(reason, advice, chapter="", line=0, rid="", level="error"):
        c = locations.get(chapter)
        if c and (level == "error" or c["status"] == "ok"):
            c["status"] = level
        issues.append(dict(reason=reason, advice=advice, chapter=chapter,
                           line=line or (c or {}).get("line", 0), req_id=rid, level=level))

    for n, raw in enumerate(text.splitlines(), 1):
        if raw.startswith("## "):
            current = templates.strip_numbering(raw[3:])
            if current in locations:
                locations[current]["line"] = n
        elif raw.startswith("### "):
            subs[current + " · " + templates.strip_numbering(raw[4:])] = n
        positions[n] = current
        if require_template and templates.is_placeholder(raw):
            issue("无效占位语", "补充正文，或说明本期不涉及的理由", current, n)
        if current in ("验收标准", "验收条件") and re.search(r"正常运行|正常使用|符合预期|运行良好|满足需求", raw):
            issue("验收标准不明确", "写明操作、输入和可观察的预期结果", current, n, level="warning")

    structure = templates.requirements_structure(text)
    if require_template:
        # 整章只有占位符时保留准确的行号，避免同一处同时报空章和占位。
        placeholder_chapters = {i["chapter"] for i in issues if i["reason"] == "无效占位语"}
    else:
        placeholder_chapters = set()
    for name in structure["missing"] + structure["empty"]:
        missing = name in structure["missing"]
        if require_template:
            if not missing and name in placeholder_chapters:
                continue
            issue(("缺少章节：" if missing else "以下章节还是空的：") + name, "补齐该章正文", name)
        else:
            locations[name]["status"] = "legacy"
    if require_template:
        for sub in structure["empty_subs"]:
            issue("以下小节还是空的：" + sub, "补齐小节内容", sub.split(" · ")[0], subs.get(sub))
    seen, bodies = set(), {}
    for r in spec.requirements:
        loc = (positions.get(r.line, ""), r.line, r.req_id)
        if r.req_id in seen:
            issue("重复需求编号 " + r.req_id, "为此条分配唯一编号", *loc)
        seen.add(r.req_id)
        if r.text in bodies:
            issue("需求内容与 " + bodies[r.text] + " 重复", "核对是否可合并", *loc, level="warning")
        bodies[r.text] = r.req_id
        if re.search(r"速度要?快|尽快|友好|易用|高效|流畅|足够快|响应迅速", r.text) and not re.search(r"\d", r.text):
            issue("需求描述模糊", "补充适用条件和可测量指标", *loc, level="warning")
    for q in spec.questions:
        if q.severity == "blocking":
            issue(q.question, "补充必要信息", "总体描述" if q.target == "任务目标" else "功能需求")
    if not spec.acceptance:
        issue("规格须有明确的验收条件", "填写可验证的验收标准", "验收标准")
    errors = sum(i["level"] == "error" for i in issues)
    incomplete = set(structure["missing"] + structure["empty"])
    incomplete.update(s.split(" · ")[0] for s in structure["empty_subs"])
    # 已有编号保持原样，旧文档中的单行列表按解析结果补上编号，正文其余部分原样导出。
    lines = text.split("\n")
    for r in spec.requirements:
        if r.line and r.line <= len(lines):
            raw = lines[r.line-1]
            match = re.match(r"^(\s*[-*+]\s+(?:\[P[012]\]\s+)?)(.*)$", raw)
            if match and not re.match(r"R-\d{3,}\s+", match[2]):
                lines[r.line-1] = f"{match[1]}{r.req_id} {match[2]}"
    return dict(export_text="\n".join(lines), version=hashlib.sha256(text.encode("utf8")).hexdigest()[:12], chapters=chapters, complete=len(chapters)-len(incomplete), total=len(spec.requirements),
                errors=errors, warnings=len(issues)-errors, issues=issues, legacy=not require_template)
