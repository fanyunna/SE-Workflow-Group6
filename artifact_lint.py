"""制品一致性 lint：纯代码就能判的文档/文件矛盾，不占用模型的判断预算。

检查四类：
  1. 需求编号空洞（R-011 直接跳 R-014）；
  2. 重复/孤儿文件（menu_schema.py 与 001_menu_schema.py）；
  3. README 与 workflow-checks.json / workflow-release.json 对齐；
  4. 前端请求的 API 前缀与后端声明的路由不一致（启发式，先报警告）。
"""
from __future__ import annotations

import json
import posixpath
import re
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional
from urllib.parse import urlsplit

REQ_RE = re.compile(r"\bR-(\d{1,4})\b")
API_RE = re.compile(r"""["'`](/api/[a-zA-Z0-9_./{}${}:-]+)["'`]""")
ROUTE_RE = re.compile(r"""["'`](/?api/[a-zA-Z0-9_./{}${}:-]+)["'`]""")
DOC_SUFFIXES = {".py", ".js", ".ts", ".jsx", ".tsx", ".json", ".md", ".html", ".sql"}
STYLE_SUFFIXES = (".css", ".wxss")
STYLE_INPUT_SUFFIXES = (*STYLE_SUFFIXES, ".html", ".htm", ".wxml")
CLASS_NAME = re.compile(r"[-_a-zA-Z][-_a-zA-Z0-9]*\Z")
CSS_CLASS = re.compile(r"(?<!\\)\.([-_a-zA-Z][-_a-zA-Z0-9]*)")
CSS_BLOCK = re.compile(r"(?:^|(?<=[{};]))\s*([^{};]+)\{")
CSS_IMPORT = re.compile(r"""@import\s+(?:url\(\s*)?["']?([^\s"');]+)""", re.I)


def _issue(level: str, code: str, detail: str) -> Dict[str, str]:
    return {"level": level, "code": code, "detail": detail}


def requirement_gaps(markdown: str) -> List[Dict[str, str]]:
    text = str(markdown or "")
    all_ids = {int(match.group(1)) for match in REQ_RE.finditer(text)}
    # 显式登记「不涉及/合并/取消」的编号是有意取舍：不算定义，也不算漏定义。
    declared_ids = {int(match.group(1)) for match in re.finditer(
        r"R-(\d{1,4})[^\nR]{0,60}(?:不涉及|不适用|合并|删除|取消)", text)}
    numbers = sorted(all_ids - declared_ids)
    if not numbers:
        return []
    gaps = []
    for missing in range(numbers[0], numbers[-1] + 1):
        if missing in numbers:
            continue
        req_id = f"R-{missing:03d}"
        declared = missing in declared_ids
        gaps.append(_issue("warning" if declared else "blocking", "requirement_id_gap",
                           f"需求编号 {req_id} 未定义" + ("（已登记原因）" if declared else "")))
    return gaps


def duplicate_files(relative_paths: Iterable[str]) -> List[Dict[str, str]]:
    groups: Dict[str, List[str]] = {}
    for raw in relative_paths:
        name = Path(str(raw).replace("\\", "/")).name
        stem = re.sub(r"^\d+[-_]?", "", Path(name).stem)
        if Path(name).suffix not in DOC_SUFFIXES or len(stem) < 4:
            continue
        groups.setdefault(stem.lower(), []).append(str(raw))
    out = []
    for stem, paths in sorted(groups.items()):
        unique = sorted(set(paths))
        if len(unique) > 1:
            out.append(_issue("blocking", "duplicate_artifact",
                              f"同名产物可能重复：{stem} → " + "、".join(unique[:5])))
    return out


def readme_alignment(readme: str, checks: Dict[str, Any], release: Dict[str, Any]) -> List[Dict[str, str]]:
    text = str(readme or "")
    out: List[Dict[str, str]] = []
    if checks and "workflow-checks.json" not in text:
        out.append(_issue("warning", "readme_checks_missing", "README 未说明 workflow-checks.json 的检查命令"))
    if release and "workflow-release.json" not in text:
        out.append(_issue("warning", "readme_release_missing", "README 未说明 workflow-release.json 的启动入口"))
    argv = release.get("argv") if isinstance(release, dict) else None
    if isinstance(argv, list) and len(argv) >= 2 and " ".join(str(item) for item in argv) not in text:
        out.append(_issue("warning", "readme_launch_mismatch", "README 的启动命令与 workflow-release.json 不一致"))
    return out


def api_prefix_mismatch(relative_paths: Iterable[str], reader) -> List[Dict[str, str]]:
    """reader(rel) -> 文件文本；只报明显的不一致，避免启发式误伤。"""
    requested, served = set(), set()
    for raw in relative_paths:
        rel = str(raw).replace("\\", "/")
        if not rel.endswith((".py", ".js", ".ts", ".jsx", ".tsx")):
            continue
        try:
            text = str(reader(rel) or "")
        except OSError:
            continue
        is_backend = rel.startswith(("backend/", "server/", "api/")) or rel.endswith(".py")
        if not is_backend:
            for match in API_RE.finditer(text):
                requested.add(match.group(1).split("{")[0].rstrip("/"))
        else:
            for match in ROUTE_RE.finditer(text):
                served.add(match.group(1).split("{")[0].rstrip("/"))
    if not requested or not served:
        return []
    missing = sorted(path for path in requested - served
                     if path not in served and not any(path.startswith(item + "/") for item in served))
    if not missing:
        return []
    return [_issue("warning", "api_prefix_mismatch",
                   "前端请求的接口路径未在后端路由中找到：" + "、".join(missing[:6]))]


class _StyleMarkup(HTMLParser):
    def __init__(self):
        super().__init__()
        self.classes = set()
        self.links = []
        self.inline = []
        self.in_style = False
        self.has_base = False

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        value = attrs.get("class") or ""
        if not any(marker in value for marker in ("{{", "{%", "${")):
            self.classes.update(token for token in value.split() if CLASS_NAME.fullmatch(token))
        if tag == "style":
            self.in_style = True
        if tag == "base":
            self.has_base = True
        if tag == "link" and "stylesheet" in (attrs.get("rel") or "").lower().split():
            self.links.append(attrs.get("href") or "")

    def handle_endtag(self, tag):
        if tag == "style":
            self.in_style = False

    def handle_data(self, data):
        if self.in_style:
            self.inline.append(data)


def _style_path(owner, reference):
    if any(marker in reference for marker in ("{", "}", "<", ">")):
        return ""
    try:
        url = urlsplit(reference)
    except ValueError:
        return ""
    if url.scheme or url.netloc or not url.path.lower().endswith(STYLE_SUFFIXES):
        return ""
    return posixpath.normpath(url.path.lstrip("/") if url.path.startswith("/") else
                              posixpath.join(posixpath.dirname(owner), url.path))


def _style_selectors(css):
    css = re.sub(r"/\*.*?\*/", "", css, flags=re.S)
    imports = CSS_IMPORT.findall(css)
    selectors = re.sub(r"""(["'])(?:\\.|(?!\1)[^\\])*\1""", "", css)
    return {name for match in CSS_BLOCK.finditer(selectors)
            if not match.group(1).lstrip().startswith("@")
            for name in CSS_CLASS.findall(match.group(1))}, imports


def style_contracts(relative_paths, reader):
    """Static classes and the selectors available from a page's local stylesheets."""
    paths = {str(raw).replace("\\", "/") for raw in relative_paths}
    sheets = {}
    reports = {}
    for page in sorted(paths):
        if not page.lower().endswith((".html", ".htm", ".wxml")):
            continue
        markup = _StyleMarkup()
        try:
            markup.feed(reader(page))
        except (OSError, ValueError):
            continue
        if markup.has_base:
            continue
        links = [(page, href) for href in markup.links]
        if page.lower().endswith(".wxml"):
            parents = Path(page).parents
            candidates = [posixpath.splitext(page)[0] + ".wxss",
                          *(parent.joinpath("app.wxss").as_posix() for parent in parents)]
            links.extend(("", path) for path in candidates if path in paths)
        defined, imports = _style_selectors("\n".join(markup.inline))
        links.extend((page, ref) for ref in imports)
        visited = set()
        while links:
            owner, ref = links.pop()
            path = _style_path(owner, ref)
            if path in visited:
                continue
            if path not in paths:
                break  # External, dynamic, or not built yet. Can't conclude a class is missing.
            visited.add(path)
            if path not in sheets:
                try:
                    sheets[path] = _style_selectors(reader(path))
                except OSError:
                    break
            found, imports = sheets[path]
            defined.update(found)
            links.extend((path, ref) for ref in imports)
        else:
            reports[page] = {"used": markup.classes, "defined": defined,
                             "stylesheets": visited, "has_css": bool(visited or markup.inline)}
    return reports


def style_regressions(before, after):
    """Only block a regression when a previously styled class is still in use."""
    for page, current in after.items():
        previous = before.get(page)
        if previous:
            lost = current["used"] & previous["defined"] - current["defined"]
            if lost:
                yield page, sorted(lost), current["stylesheets"] | previous["stylesheets"]


def lint(root: Path, requirements_markdown: str, *, relative_paths: Optional[Iterable[str]] = None) -> Dict[str, Any]:
    root = Path(root)
    paths = list(relative_paths or [str(path.relative_to(root)).replace("\\", "/")
                                   for path in root.rglob("*") if path.is_file()])
    findings: List[Dict[str, str]] = []
    findings.extend(requirement_gaps(requirements_markdown))
    findings.extend(duplicate_files(paths))
    checks = release = {}
    checks_path, release_path = root / "workflow-checks.json", root / "workflow-release.json"
    try:
        checks = json.loads(checks_path.read_text(encoding="utf-8")) if checks_path.is_file() else {}
    except (OSError, json.JSONDecodeError):
        pass
    try:
        release = json.loads(release_path.read_text(encoding="utf-8")) if release_path.is_file() else {}
    except (OSError, json.JSONDecodeError):
        pass
    readme = ""
    try:
        readme = (root / "README.md").read_text(encoding="utf-8")
    except OSError:
        pass
    findings.extend(readme_alignment(readme, checks, release))
    def read(rel):
        return (root / rel).read_text(encoding="utf-8", errors="replace")

    findings.extend(api_prefix_mismatch(paths, read))
    for page, contract in style_contracts(paths, read).items():
        missing = sorted(contract["used"] - contract["defined"])
        if missing and contract["has_css"]:
            findings.append(_issue("warning", "unmatched_style_class",
                                   f"{page} 的静态类未找到本地样式选择器："
                                   + "、".join("." + name for name in missing[:8])))
    blocking = [item for item in findings if item["level"] == "blocking"]
    warnings = [item for item in findings if item["level"] != "blocking"]
    return {"ok": not blocking, "blocking": blocking, "warnings": warnings, "findings": findings}
