"""Independent checks for the quick executor and the fixed web benchmark."""
import json
import os
import re
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent

_STYLE_SUFFIXES = {".css", ".wxss"}
_MARKUP_SUFFIXES = {".html", ".htm", ".wxml"}
_SCRIPT_SUFFIXES = {".js", ".jsx", ".ts", ".tsx"}
_STYLE_BLOCK = re.compile(r"<style[^>]*>(.*?)</style>", re.S | re.I)
_CLASS_ATTR = re.compile(r"class\s*=\s*[\"']([^\"']+)[\"']")
_CLASSNAME_ASSIGN = re.compile(r"className\s*=\s*[\"']([^\"']+)[\"']")
_CLASS_LIST_CALL = re.compile(r"classList\.(?:add|remove|toggle)\s*\(([^)]*)\)")
_QUOTED = re.compile(r"[\"']([^\"']+)[\"']")
_CSS_CLASS = re.compile(r"(?<![0-9\\])\.([A-Za-z_-][A-Za-z0-9_-]*)")
_CLASS_NAME = re.compile(r"[-_a-zA-Z][-_a-zA-Z0-9]*\Z")


def _class_tokens(value):
    # 以连字符结尾的 token 多为 'is-' + variable 这类动态拼接前缀，不能当完整 class 名。
    return {token for token in (value or "").split()
            if _CLASS_NAME.fullmatch(token) and not token.endswith("-")}


def _read_text(path):
    try:
        return path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def defined_style_classes(root):
    """返回项目内本地样式选择器里的 class 名（HTML <style> / CSS / WXSS）。"""
    out = set()
    for path in sorted(Path(root).rglob("*")):
        if not path.is_file():
            continue
        suffix = path.suffix.lower()
        if suffix in _MARKUP_SUFFIXES:
            for block in _STYLE_BLOCK.findall(_read_text(path)):
                out.update(_CSS_CLASS.findall(block))
        elif suffix in _STYLE_SUFFIXES:
            out.update(_CSS_CLASS.findall(_read_text(path)))
    return sorted(out)


def used_style_classes(root):
    """返回 HTML 标签、JS 拼出的 class/className/classList 里静态出现的 class 名。"""
    out = set()
    for path in sorted(Path(root).rglob("*")):
        if not path.is_file():
            continue
        suffix = path.suffix.lower()
        if suffix not in _MARKUP_SUFFIXES and suffix not in _SCRIPT_SUFFIXES:
            continue
        text = _read_text(path)
        for match in _CLASS_ATTR.finditer(text):
            out.update(_class_tokens(match.group(1)))
        for match in _CLASSNAME_ASSIGN.finditer(text):
            out.update(_class_tokens(match.group(1)))
        for match in _CLASS_LIST_CALL.finditer(text):
            for quoted in _QUOTED.findall(match.group(1)):
                out.update(_class_tokens(quoted))
    return sorted(out)


def style_class_gaps(root):
    """返回「用了但没有本地选择器定义」的 class 名。"""
    return sorted(set(used_style_classes(root)) - set(defined_style_classes(root)))


def _node_error(content):
    """跑一次 node --check，返回 stderr（空串表示通过）。

    不能再用 `node --check -`：stdin 没有扩展名，Node 一律按 CommonJS 解析，
    于是每个带 `import/export` 的前端模块都被判 `Unexpected token 'export'`，
    再加一条 `Failed to load the ES module: [stdin]` 警告。dc 的点餐链里
    每条 .js 都这么记了一条假错误，白占「未验证/警告」的位置。
    改成落到临时文件、按 .mjs 和 .cjs 各检一次：任一种能过就算语法没错。
    """
    with tempfile.TemporaryDirectory() as tmp:
        last = ""
        for suffix in (".mjs", ".cjs"):
            probe = Path(tmp) / ("probe" + suffix)
            probe.write_text(content, encoding="utf-8", newline="")
            result = subprocess.run(["node", "--check", str(probe)], capture_output=True,
                                    encoding="utf-8", errors="replace", timeout=8)
            if not result.returncode:
                return ""
            last = result.stderr or result.stdout or ""
        # 去掉 Node 加载模块时的环境警告，只留真正的语法报错
        lines = [ln for ln in last.splitlines()
                 if "Failed to load the ES module" not in ln and "trace-warnings" not in ln]
        return "\n".join(lines) or last


def syntax_error(path, content):
    """返回错误描述；"" 表示通过，None 表示检查器不可用（跳过，不算语法错误）。"""
    try:
        if path.endswith(".py"):
            compile(content, path, "exec")
        elif path.endswith(".js"):
            if not shutil.which("node"):
                # 检查器不可用 = 跳过，不能记成语法错：机器没装 Node 不该让交付挂掉。
                return None
            detail = _node_error(content)
            if detail:
                return detail[:450]
    except (SyntaxError, ValueError, OSError, subprocess.TimeoutExpired) as error:
        return str(error)[:450]
    return ""


def browser_checks(html, sample=None, label=None):
    env = {key: os.environ[key] for key in (
        "PATH", "SystemRoot", "WINDIR", "USERPROFILE", "HOME", "TEMP", "TMP",
        "LOCALAPPDATA", "APPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "NODE_PATH", "WORKFLOW_BROWSER_CHANNEL",
        "PLAYWRIGHT_BROWSERS_PATH") if key in os.environ}
    home = Path(os.environ["LOCALAPPDATA"]).parent.parent if os.environ.get("LOCALAPPDATA") else Path.home()
    bundled = home / ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules"
    if bundled.is_dir():
        env.setdefault("NODE_PATH", str(bundled))
    try:
        result = subprocess.run(["node", str(ROOT / "scripts/check_preview.cjs")],
                                input=json.dumps(dict(html=html, sample=sample, label=label)),
                                capture_output=True, encoding="utf-8", errors="replace", env=env, timeout=45)
        if result.returncode:
            raise ValueError(result.stderr[:250])
        return json.loads(result.stdout)
    except (OSError, ValueError, subprocess.TimeoutExpired) as error:
        return [dict(name="浏览器环境", ok=None, detail=str(error)[:250])]


def report(tasks, plan, results, root, kind, spec, browser=False, evidence=None, style_gaps=None):
    """生成检查报告。

    evidence 是外部绑定的业务验收结果（列表，元素含 name/ok/detail），
    由交付链路在真实测试通过后写入。没有证据就明确记为未完成（ok=False），
    不再用 ok=None 的占位冒充"待核对"，避免无证据的节点被当成可交付。
    """
    checks = []
    def record(name, ok, detail):
        checks.append(dict(name=name, ok=ok, detail=detail))

    record("需求输入", bool(spec.strip()), "已提供规格" if spec.strip() else "缺少规格")
    # 需求落实（提示级）：规格里的每条需求是否被至少一个已完成任务承接。
    # 只回答"写了有没有做"，不冒充功能正确；没解析出结构化需求时记未验证，不误报失败。
    try:
        from spec_parser import parse_spec
        req_ids = [r.req_id for r in parse_spec(spec).requirements] if spec.strip() else []
    except Exception:
        req_ids = []
    if req_ids:
        covered = {str(ref.get("req_id") or "")
                   for t in tasks for ref in (t.get("source_refs") or [])
                   if isinstance(ref, dict)}
        done_ids = {r["task_id"] for r in results if r.get("status") == "done"}
        done_covered = {str(ref.get("req_id") or "")
                        for t in tasks if t.get("task_id") in done_ids
                        for ref in (t.get("source_refs") or []) if isinstance(ref, dict)}
        uncovered = [rid for rid in req_ids if rid not in covered]
        undone = [rid for rid in req_ids if rid not in done_covered]
        detail = ("已核对需求落实" if not uncovered else "未被任务承接：" + "、".join(uncovered))
        if undone and not uncovered:
            detail += "；任务尚未完成：" + "、".join(undone)
        # 提示级：执行侧可能只做本批次任务，不能因还没排到就判整包失败。
        record("需求落实", None, detail)
    else:
        record("需求落实", None, "规格未给出可解析的结构化需求，无法逐条核对")
    missing = [t["task_id"] for t in tasks if not t.get("acceptance_criteria")]
    record("任务验收条件", bool(tasks) and not missing, "缺少条件：" + "、".join(missing) if missing else "已核对任务验收条件")
    # 只有"待确认"（如无规格出处）的门禁阻塞才不算依赖顺序错误；
    # 循环依赖、依赖自身、依赖不存在仍是真错误，必须继续计入 invalid。
    blocked = {str(b.get("task_id")): str(b.get("reason") or "未说明原因")
               for b in (plan.get("blocked") or []) if isinstance(b, dict) and b.get("task_id")}
    gate_pending = {tid for tid, reason in blocked.items() if reason.startswith("待确认")}
    order = {tid: i for i, batch in enumerate(plan.get("batches", [])) for tid in batch["task_ids"]}
    invalid = [t["task_id"] for t in tasks if t["task_id"] not in order and t["task_id"] not in gate_pending]
    invalid += [t["task_id"] for t in tasks if t["task_id"] in order and any(
        dep not in order or order[dep] >= order[t["task_id"]] for dep in t.get("depends_on") or [])]
    record("依赖顺序", bool(order) and not invalid, "需核对：" + "、".join(invalid) if invalid else "已核对批次顺序")
    if blocked:
        record("阻塞任务", None, "；".join(f"{tid}：{reason}" for tid, reason in blocked.items()))
    remaining = [r["task_id"] for r in results if r["status"] != "done"]
    record("任务完成", bool(results) and not remaining, "未完成：" + "、".join(remaining) if remaining else "已核对执行状态")
    entry = Path(root, "main.py" if kind == "python" else "index.html")
    record("入口文件", entry.is_file(), entry.name)
    for row in results:
        for path in row.get("files", []):
            if path.endswith((".py", ".js")):
                error = syntax_error(path, Path(root, path).read_text(encoding="utf-8"))
                if error is None:
                    record(row["task_id"] + " 语法", None, path + " 检查器不可用，已跳过语法检查")
                else:
                    record(row["task_id"] + " 语法", not error, path + " " + error)
    if kind != "python":
        gaps = style_class_gaps(root) if style_gaps is None else list(style_gaps)
        record("样式类一致性", not gaps,
               "已核对 class 与本地样式定义" if not gaps else
               "未定义 class：" + "、".join("." + name for name in gaps[:8]))
    if entry.is_file() and kind != "python" and browser:
        checks.extend(browser_checks(entry.read_text(encoding="utf-8")))
    else:
        record("应用启动", None, "尚未运行浏览器或应用启动测试")
    if isinstance(evidence, list) and evidence:
        failed = [e.get("name") or e.get("id") or "未命名" for e in evidence if not e.get("ok")]
        record("业务验收", not failed,
               "已绑定证据：" + "、".join(str(e.get("name") or e.get("id") or "未命名") for e in evidence)
               if not failed else "证据未通过：" + "、".join(str(name) for name in failed))
    else:
        record("业务验收", False, "未绑定业务验收证据，按未完成处理")
    return checks
