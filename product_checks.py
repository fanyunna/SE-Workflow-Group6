"""Execute user-authorized project commands in a disposable copy."""
from __future__ import annotations

import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
from pathlib import Path

from local_workspace import file_path, tracked_files
from config import PROJECT_COMMAND_TIMEOUT, WORKER_COMMAND_TIMEOUT, KILL_WAIT_TIMEOUT

MANIFEST = "workflow-checks.json"
PROJECT_CHECK_TIMEOUT = PROJECT_COMMAND_TIMEOUT
KINDS = {"setup", "build", "unit", "smoke", "browser"}
EXECUTABLES = {"node", "npm", "pnpm", "yarn", "uv", "pytest", "go", "cargo", "dotnet", "java", "mvn", "gradle"}
PROJECT_PYTHON = "project_python"
MAX_COMMAND_TIMEOUT = 1200
DEPENDENCY_INSTALL_TIMEOUT = 600
MAX_STAGE_FILE_BYTES = 32 * 1024 * 1024        # 单文件拷进暂存副本的上限
MAX_STAGE_TOTAL_BYTES = 256 * 1024 * 1024      # 整份暂存副本的上限
# 模块名与 pip 包名不一致的常见映射（ModuleNotFoundError 报的是 import 名）。
MODULE_PACKAGES = {
    "yaml": "pyyaml", "PIL": "pillow", "cv2": "opencv-python", "sklearn": "scikit-learn",
    "bs4": "beautifulsoup4", "dateutil": "python-dateutil", "dotenv": "python-dotenv",
    "jwt": "pyjwt", "OpenSSL": "pyopenssl", "pkg_resources": "setuptools",
}
# 工作流自身依赖的运行时（browser 检查这一档用到），缺了可以自动补装。
WORKFLOW_RUNTIME_MODULES = {"playwright"}
_MISSING_MODULE_RE = re.compile(r"No module named ['\"]([A-Za-z_][A-Za-z0-9_]*)(?:\.[A-Za-z0-9_]+)*['\"]")
_MISSING_BROWSER_RE = re.compile(
    r"Executable doesn't exist|playwright install|Please run the following command to download new browsers",
    re.I)
_MISSING_TOOL_RE = re.compile(r"不是内部或外部命令|is not recognized as an internal or external command|command not found", re.I)
_MISSING_NODE_MODULE_RE = re.compile(r"Cannot find module ['\"]([^'\"]+)['\"]")

# 规格里出现这些词就要求持久化证据：只写内存、重启即丢的实现不能算交付。
PERSISTENCE_TERMS = ("保存", "持久化", "重启", "数据库", "落库", "存储", "留存", "180天", "180 天")


def requires_persistence(spec_text: str) -> bool:
    """确定性判断：规格是否要求数据跨进程存活。"""
    text = str(spec_text or "")
    return any(term in text for term in PERSISTENCE_TERMS)


def available_executables():
    return ["python", PROJECT_PYTHON, *(name for name in sorted(EXECUTABLES) if shutil.which(name))]


def evidence(name, kind, ok, detail):
    return {"kind": "project_command", "command_kind": kind, "command_id": name, "ok": ok, "detail": detail}


def _project_python(root):
    root = Path(root).resolve()
    venv = root / ".venv"
    if venv.is_symlink() or getattr(venv, "is_junction", lambda: False)():
        raise ValueError("项目虚拟环境不能是链接")
    candidate = venv / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    if candidate.is_symlink() or getattr(candidate, "is_junction", lambda: False)():
        raise ValueError("项目 Python 不能是链接")
    if not candidate.is_file():
        raise ValueError("项目虚拟环境不存在，请先运行 setup")
    return [str(candidate.resolve())]


def _argv(command, root=None):
    if not isinstance(command, list) or not 1 <= len(command) <= 30 or any(
        not isinstance(arg, str) or not arg or len(arg) > 500 or re.search(r'[&|<>^%!\r\n\x00"]', arg)
        for arg in command
    ):
        raise ValueError("项目命令须提供参数数组，不接受 Shell 表达式")
    executable, *args = command
    if executable == PROJECT_PYTHON:
        if root is None:
            return [PROJECT_PYTHON, *args]
        return [*_project_python(root), *args]
    if executable in {"python", "python3"}:
        # 不能带 -E/-s：
        #   -E 会忽略下面 command_environment 设的 PYTHONPATH（项目根），
        #      于是 `python scripts/smoke.py` 这类从子目录启动的检查脚本 import 不到项目根下的包；
        #   -s 会屏蔽用户级 site-packages（Windows 非管理员 pip 默认装到用户目录），
        #      本机已经装好的 playwright 等依赖会凭空“找不到”。
        # 隔离由 command_environment 的白名单环境保证，不依赖外部 PYTHON* 变量。
        return [sys.executable, *args]
    if executable not in EXECUTABLES:
        raise ValueError("不支持的项目命令：" + executable)
    resolved = shutil.which(executable)
    if not resolved:
        raise ValueError("本机缺少运行工具：" + executable)
    return [str(Path(resolved).resolve()), *args]


def command_environment(temp_dir, root=None):
    environment = {key: os.environ[key] for key in (
        "PATH", "SystemRoot", "WINDIR", "PATHEXT", "USERPROFILE", "HOME",
        "APPDATA", "LOCALAPPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)",
        "PLAYWRIGHT_BROWSERS_PATH", "WORKFLOW_BROWSER_CHANNEL"
    ) if key in os.environ}
    temp_path = str(temp_dir.resolve())
    environment.update(PYTHONIOENCODING="utf-8", CI="true", TEMP=temp_path, TMP=temp_path, TMPDIR=temp_path)
    if root is not None:
        # 把项目根放进 PYTHONPATH：检查命令无论从哪个子目录启动脚本都能 import 项目自己的包，
        # 与单元测试运行器里 sys.path.insert(0, cwd) 的口径一致。
        environment["PYTHONPATH"] = str(Path(root).resolve())
    return environment


def _module_in_project(root, top):
    """项目里是否存在同名模块/包（含任意业务目录下的同名 .py）。"""
    base = Path(root)
    if (base / f"{top}.py").is_file() or (base / top).is_dir():
        return True
    skip = {".git", ".venv", "venv", "node_modules", "__pycache__"}
    for parent, dirs, files in os.walk(base):
        dirs[:] = [d for d in dirs if d not in skip]
        if f"{top}.py" in files or top in dirs:
            return True
    return False


def _declared_python_dependency(root, module):
    candidates = {module.lower(), str(MODULE_PACKAGES.get(module, module)).lower()}
    for pattern in ("requirements*.txt", "pyproject.toml", "setup.cfg", "Pipfile"):
        for path in Path(root).glob(pattern):
            try:
                text = path.read_text(encoding="utf-8", errors="replace").lower()
            except OSError:
                continue
            normalized = re.sub(r"[-_.]+", "-", text)
            for name in candidates:
                token = re.sub(r"[-_.]+", "-", name)
                if re.search(rf"(?<![a-z0-9-]){re.escape(token)}(?![a-z0-9-])", normalized):
                    return True
    return False


def _declared_node_dependency(root, module):
    path = Path(root) / "package.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    declared = set()
    for key in ("dependencies", "devDependencies", "optionalDependencies", "peerDependencies"):
        section = data.get(key) if isinstance(data, dict) else None
        if isinstance(section, dict):
            declared.update(section)
    return module in declared


def diagnose_environment(detail, root=None):
    """识别“机器环境缺依赖/缺工具”类失败；不是代码缺陷。

    只有能确认是环境侧的问题才返回诊断（否则仍按代码问题返工）：
    - playwright 等已知运行时模块，或项目依赖清单里已声明但本机没装的 Python 包；
    - 浏览器内核没下载；
    - package.json 已声明的 Node 依赖找不到；
    - 命令行工具本身不在 PATH。
    """
    text = str(detail or "")
    if match := _MISSING_MODULE_RE.search(text):
        top = match.group(1)
        if root is not None and _module_in_project(root, top):
            # 项目里有同名模块却 import 不到：通常是导入路径/目录结构写错，属于代码问题。
            return None
        declared = root is not None and _declared_python_dependency(root, top)
        if top in WORKFLOW_RUNTIME_MODULES or declared:
            package = MODULE_PACKAGES.get(top, top)
            return {"kind": "missing_python_module", "module": top, "package": package,
                    "hint": f"{Path(sys.executable).name} -m pip install {package}"}
        return None
    if _MISSING_BROWSER_RE.search(text):
        return {"kind": "missing_browser",
                "hint": f"{Path(sys.executable).name} -m playwright install chromium"}
    if match := _MISSING_NODE_MODULE_RE.search(text):
        name = match.group(1)
        if not name.startswith((".", "/", "\\")) and not re.match(r"^[A-Za-z]:", name) \
                and root is not None and _declared_node_dependency(root, name):
            return {"kind": "missing_node_module", "module": name, "hint": "npm install"}
        return None
    if _MISSING_TOOL_RE.search(text):
        return {"kind": "missing_tool", "hint": "安装对应命令行工具并加入 PATH"}
    return None


def environment_summary(diagnosis):
    kind = (diagnosis or {}).get("kind")
    if kind == "missing_python_module":
        return f"缺少 Python 依赖 {diagnosis.get('module')}（安装：{diagnosis.get('hint')}）"
    if kind == "missing_browser":
        return f"浏览器内核未安装（安装：{diagnosis.get('hint')}）"
    if kind == "missing_node_module":
        return f"缺少 Node 依赖 {diagnosis.get('module')}（安装：{diagnosis.get('hint')}）"
    return f"缺少运行工具（{diagnosis.get('hint') if diagnosis else ''}）"


def _auto_install(diagnosis, root):
    """环境缺依赖时自动补装一次；离线/不可自动修复的场景返回 (False, 原因)。"""
    if os.environ.get("SE_WORKFLOW_OFFLINE") == "1" or os.environ.get("WORKFLOW_NO_AUTO_INSTALL") == "1":
        return False, "离线模式跳过自动安装"
    kind = (diagnosis or {}).get("kind")
    commands = []
    if kind == "missing_browser":
        commands = [[sys.executable, "-m", "playwright", "install", "chromium"]]
    elif kind == "missing_python_module":
        module = diagnosis.get("module")
        if module in WORKFLOW_RUNTIME_MODULES or _declared_python_dependency(root, module):
            package = diagnosis.get("package") or module
            commands = [[sys.executable, "-m", "pip", "install", "--disable-pip-version-check", package]]
        else:
            return False, "未在项目依赖清单中声明，跳过自动安装"
    else:
        return False, "该依赖需要手动安装"
    for argv in commands:
        try:
            with tempfile.TemporaryDirectory() as temp_dir:
                proc = subprocess.run(argv, cwd=str(root), capture_output=True, timeout=DEPENDENCY_INSTALL_TIMEOUT,
                                      env=command_environment(Path(temp_dir), root))
        except (OSError, subprocess.TimeoutExpired) as exc:
            return False, f"自动安装异常：{exc}"
        if proc.returncode != 0:
            tail = (proc.stdout + proc.stderr).decode("utf-8", "replace")[-400:]
            return False, "自动安装失败：" + tail
    return True, "已自动安装"


def _execute(root, command, timeout=PROJECT_CHECK_TIMEOUT):
    args = _argv(command, root=root)
    options = ({"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == "nt"
               else {"start_new_session": True})
    with tempfile.TemporaryDirectory(dir=root.parent) as temp_dir, tempfile.TemporaryFile(dir=temp_dir) as output:
        with subprocess.Popen(args, cwd=root, env=command_environment(Path(temp_dir), root), stdin=subprocess.DEVNULL,
                              stdout=output, stderr=subprocess.STDOUT, **options) as proc:
            try:
                proc.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                if os.name == "nt":
                    killer = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32" / "taskkill.exe"
                    try:
                        subprocess.run([str(killer), "/PID", str(proc.pid), "/T", "/F"],
                                       timeout=KILL_WAIT_TIMEOUT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                    except (OSError, subprocess.TimeoutExpired):
                        proc.kill()
                else:
                    os.killpg(proc.pid, signal.SIGKILL)
                proc.wait()
                return False, f"命令运行超过 {timeout} 秒"
            size = output.seek(0, os.SEEK_END)
            output.seek(max(size - 5000, 0))
            detail = output.read().decode("utf-8", errors="replace").strip()
            return proc.returncode == 0, detail or f"退出码 {proc.returncode}"


def _copy(root, destination):
    """把工作区文件拷进暂存副本。

    带大小上限：单文件或总量超限就抛 ValueError（由调用方转成一条可读的失败原因），
    不硬拷——之前直接用 shutil.copyfile 撞上超大文件会 MemoryError，把整个流程打断。
    """
    total = 0
    for name, source in tracked_files(root):
        try:
            size = source.stat().st_size
        except OSError as exc:
            raise ValueError(f"无法读取待拷贝文件 {name}：{exc}") from exc
        if size > MAX_STAGE_FILE_BYTES:
            raise ValueError(
                "文件过大，无法安全拷进命令暂存副本：%s（%.1f MB > 单文件上限 %.0f MB）"
                % (name, size / 1048576, MAX_STAGE_FILE_BYTES / 1048576)
            )
        total += size
        if total > MAX_STAGE_TOTAL_BYTES:
            raise ValueError(
                "工作区总量过大，停止拷贝：累计已超过 %.0f MB（上限）"
                % (MAX_STAGE_TOTAL_BYTES / 1048576)
            )
        target = file_path(destination, name)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)


def run_worker_command(root, changes, command):
    try:
        with tempfile.TemporaryDirectory() as scratch:
            stage = Path(scratch)
            _copy(root, stage)
            for name, content in changes.items():
                path = file_path(stage, name)
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(content, encoding="utf-8", newline="")
            ok, detail = _execute(stage, command, timeout=WORKER_COMMAND_TIMEOUT)
        return {"ok": ok, "detail": detail}
    except MemoryError:
        # 兜底：即使上面的上限没能拦住，也不要让 MemoryError 穿到编排层变成 crash。
        return {"ok": False, "detail": "内存不足：拷贝或执行工作区副本时耗尽内存，已中止本次命令"}
    except (ValueError, OSError) as exc:
        return {"ok": False, "detail": str(exc)}


def validate_manifest(data, web_product, required_kinds=None):
    """Validate a workflow-checks manifest object and return its commands."""
    commands = data.get("commands") if isinstance(data, dict) else None
    if not isinstance(commands, list) or not 1 <= len(commands) <= 12:
        raise ValueError("workflow-checks.json 应包含 1–12 个 commands")
    names, kinds = set(), set()
    for entry in commands:
        if not isinstance(entry, dict):
            raise ValueError("检查项须为对象")
        name, kind = entry.get("id"), entry.get("kind")
        if not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,40}", name) or name in names:
            raise ValueError("检查 ID 须唯一，使用字母、数字、下划线或短横线")
        if not isinstance(kind, str) or kind not in KINDS:
            raise ValueError("检查类型须为 setup、build、unit、smoke 或 browser")
        _argv(entry.get("argv"))
        if "timeout" in entry:
            if type(entry["timeout"]) is not int or not 1 <= entry["timeout"] <= MAX_COMMAND_TIMEOUT:
                raise ValueError("检查 timeout 须为 1–%d 的整数秒" % MAX_COMMAND_TIMEOUT)
        names.add(name)
        kinds.add(kind)
    required = set(required_kinds or ({"unit", "smoke"} | ({"browser"} if web_product else set())))
    if web_product:
        required.add("browser")
    if required - kinds:
        raise ValueError("缺少产品检查：" + "、".join(sorted(required - kinds)))
    return commands


def _manifest(root, web_product, required_kinds=None):
    data = json.loads((root / MANIFEST).read_text(encoding="utf-8"))
    return validate_manifest(data, web_product, required_kinds=required_kinds)


def _browser_executed(detail):
    # Recognize runner summaries. Browser commands can also be standalone scripts.
    skipped = re.search(r"(?m)^OK \([^\r\n]*\bskipped=[1-9]\d*\b[^\r\n]*\)\s*$", detail)
    no_unittest = re.search(r"(?m)^Ran 0 tests? in ", detail)
    pytest_summary = re.search(r"(?m)^\s*=*\s*(?:\d+ \w+(?:, )?)+ in \d[^\r\n]*$", detail)
    if skipped or no_unittest:
        return False
    if pytest_summary:
        summary = pytest_summary.group()
        return not re.search(r"\b[1-9]\d* skipped\b", summary) and bool(re.search(r"\b[1-9]\d* passed\b", summary))
    return True


def run(root, web_product, required_kinds=None):
    try:
        commands = _manifest(root, web_product, required_kinds=required_kinds)
        with tempfile.TemporaryDirectory() as scratch:
            stage = Path(scratch)
            _copy(root, stage)
            results = []
            for entry in commands:
                name, kind = entry["id"], entry["kind"]
                if any(not r["ok"] and r["command_kind"] in {"setup", "build"} for r in results):
                    results.append(evidence(name, kind, False, "前置准备或构建失败"))
                    continue
                ok, detail = _execute(stage, entry["argv"], timeout=entry.get("timeout", PROJECT_CHECK_TIMEOUT))
                # 环境缺依赖（本机没装 playwright / 浏览器内核 / 已声明的包）不是代码缺陷：
                # 先尝试补装一次并复跑；仍不行就在证据上带上 environment 诊断，
                # 由审查层转成“环境依赖”而不是让返工模型去改 workflow-checks.json 把检查关掉。
                environment = None
                tried = set()
                for _ in range(3):
                    if ok:
                        break
                    diagnosed = diagnose_environment(detail, stage)
                    # 每轮重判：装完依赖后若变成普通代码错误，不能继续挂着“环境问题”标签。
                    environment = diagnosed
                    if not diagnosed:
                        break
                    key = (diagnosed.get("kind"), diagnosed.get("module") or diagnosed.get("hint"))
                    if key in tried:
                        detail = detail.rstrip() + f"\n[环境依赖] {environment_summary(diagnosed)}"
                        break
                    tried.add(key)
                    installed, install_note = _auto_install(diagnosed, stage)
                    if not installed:
                        detail = detail.rstrip() + f"\n[环境依赖] {environment_summary(diagnosed)}；自动安装未完成：{install_note}"
                        break
                    ok, detail = _execute(stage, entry["argv"], timeout=entry.get("timeout", PROJECT_CHECK_TIMEOUT))
                    if not ok:
                        detail = f"[已自动安装依赖并重试]\n{detail}"
                if ok and kind == "browser" and not _browser_executed(detail):
                    ok, detail = False, "浏览器验收未完整执行。请检查浏览器及测试依赖。\n" + detail
                record = evidence(name, kind, ok, detail)
                if not ok and environment:
                    record["environment"] = environment
                results.append(record)
            return results
    except (ValueError, OSError) as exc:
        return [evidence(MANIFEST, "configuration", False, str(exc))]
