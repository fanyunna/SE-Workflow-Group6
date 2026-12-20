"""平台侧真实集成检查：不读项目自报的测试脚本，只对真实进程发请求。

两类证据：
  * http_endpoint —— 对真实入口发请求，断言状态码与响应内容；
  * persistence   —— 写入 → 停止进程并重启 → 再读，断言数据跨进程存活。

声明写在 workflow-release.json 的 integration 段。项目自带的 loopback 测试装置
即使跑通，也不能生成这里的证据。
"""
from __future__ import annotations

import json
import re
import urllib.error
import urllib.request
from typing import Any, Callable, Dict, List, Optional

PATH_RE = re.compile(r"^/[a-zA-Z0-9_./-]*$")
METHODS = ("GET", "POST", "PUT", "PATCH", "DELETE")
DEFAULT_TIMEOUT = 8


class IntegrationError(ValueError):
    """清单声明不合法，属于配置问题而不是业务代码问题。"""


def _path(value: Any, label: str) -> str:
    path = value if isinstance(value, str) else ""
    if not path or not PATH_RE.fullmatch(path) or ".." in path.split("/"):
        raise IntegrationError(f"{label} 的 path 必须是应用内的真实路径，例如 /api/menu")
    return path


def _probe(value: Any, label: str) -> Dict[str, Any]:
    if not isinstance(value, dict):
        raise IntegrationError(f"{label} 须为对象")
    method = str(value.get("method") or "GET").upper()
    if method not in METHODS:
        raise IntegrationError(f"{label} 的 method 须为 " + "/".join(METHODS))
    status = value.get("status", 200)
    if type(status) is not int or not 100 <= status < 600:
        raise IntegrationError(f"{label} 的 status 须为三位整数状态码")
    contains = value.get("contains")
    if contains is not None and (not isinstance(contains, str) or not contains or len(contains) > 400):
        raise IntegrationError(f"{label} 的 contains 须为非空字符串")
    return {"method": method, "path": _path(value.get("path"), label),
            "status": status, "contains": contains}


def validate_integration(raw: Any, requires_persistence: bool = False) -> Dict[str, Any]:
    """校验并规范化 integration 段；缺持久化声明时直接报错。"""
    if raw is None:
        raw = {}
    if not isinstance(raw, dict):
        raise IntegrationError("workflow-release.json 的 integration 须为对象")
    endpoints = raw.get("http_endpoint") or []
    if not isinstance(endpoints, list) or len(endpoints) > 20:
        raise IntegrationError("integration.http_endpoint 须为不超过 20 项的请求数组")
    normalized = [_probe(item, f"http_endpoint[{i}]") for i, item in enumerate(endpoints)]
    persistence = raw.get("persistence")
    if persistence is not None:
        if not isinstance(persistence, dict):
            raise IntegrationError("integration.persistence 须为对象")
        write = persistence.get("write")
        if not isinstance(write, dict) or not isinstance(write.get("body"), (dict, list)):
            raise IntegrationError("integration.persistence.write 须含 method、path 与 JSON body")
        read = persistence.get("read")
        if not isinstance(read, dict):
            raise IntegrationError("integration.persistence.read 须为对象")
        normalized_persistence = {
            "write": {**_probe(write, "persistence.write"), "body": write["body"]},
            "read": _probe(read, "persistence.read"),
        }
    elif requires_persistence:
        raise IntegrationError("规格要求保存/持久化，workflow-release.json 必须声明 integration.persistence")
    else:
        normalized_persistence = None
    return {"http_endpoint": normalized, "persistence": normalized_persistence}


def request(base_url: str, probe: Dict[str, Any], body: Any = None,
            timeout: int = DEFAULT_TIMEOUT) -> Dict[str, Any]:
    """发真实 HTTP 请求，返回状态码与响应文本（HTTP 错误也算响应，不算崩溃）。"""
    url = base_url.rstrip("/") + probe["path"]
    data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
    headers = {"Content-Type": "application/json; charset=utf-8"} if data else {}
    req = urllib.request.Request(url, data=data, headers=headers, method=probe["method"])
    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            status, text = response.status, response.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        status, text = exc.code, exc.read().decode("utf-8", errors="replace")
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        return {"ok": False, "status": 0, "text": "", "detail": f"请求 {url} 失败：{exc}"}
    return {"ok": True, "status": status, "text": text, "detail": ""}


def check_probe(base_url: str, probe: Dict[str, Any], body: Any = None,
                timeout: int = DEFAULT_TIMEOUT) -> Dict[str, Any]:
    response = request(base_url, probe, body=body, timeout=timeout)
    if not response["ok"]:
        return {"ok": False, "detail": response["detail"]}
    label = f'{probe["method"]} {probe["path"]}'
    if response["status"] != probe["status"]:
        return {"ok": False, "detail": f"{label} 期望 {probe['status']}，实际 {response['status']}"}
    if probe["contains"] is not None and probe["contains"] not in response["text"]:
        return {"ok": False, "detail": f"{label} 的响应没有包含 {probe['contains']!r}"}
    return {"ok": True, "detail": f"{label} → {response['status']}"}


def run(base_url: str, integration: Dict[str, Any], *, restart: Optional[Callable[[], str]] = None,
        timeout: int = DEFAULT_TIMEOUT) -> List[Dict[str, Any]]:
    """执行全部平台探针。重启回调必须真的停掉旧进程并启动新进程。"""
    results: List[Dict[str, Any]] = []
    for index, probe in enumerate(integration.get("http_endpoint") or []):
        verdict = check_probe(base_url, probe, timeout=timeout)
        results.append({"kind": "http_endpoint", "name": f"http_endpoint[{index}]", **verdict})
    persistence = integration.get("persistence")
    if persistence:
        written = check_probe(base_url, persistence["write"], body=persistence["write"]["body"], timeout=timeout)
        if not written["ok"]:
            results.append({"kind": "persistence", "name": "persistence.write", **written})
        elif restart is None:
            results.append({"kind": "persistence", "name": "persistence.restart", "ok": False,
                            "detail": "平台没有可用的重启探针，无法证明数据跨进程存活"})
        else:
            try:
                restarted_url = restart()
            except Exception as exc:  # noqa: BLE001 - 重启失败就是持久化证据失败
                results.append({"kind": "persistence", "name": "persistence.restart", "ok": False,
                                "detail": f"重启真实应用失败：{exc}"})
            else:
                read = check_probe(restarted_url, persistence["read"], timeout=timeout)
                results.append({"kind": "persistence", "name": "persistence.read", "ok": read["ok"],
                                "detail": written["detail"] + "；重启后 " + read["detail"]})
    return results
