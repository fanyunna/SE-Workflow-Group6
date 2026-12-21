"""节点契约与验收证据：验证体系与 Router 的共同语言。

为什么要单独一层：
  现有 WF MVP 的产出是「代码/文档/计划」，判断"这一步算不算做完"散落在
  product_checks、delivery_workflow、metrics 各处，Router 无从据此路由。
  这一层把每个节点的声明（输入、输出、验收证据、权限、可回滚性、类型）
  和它的验收证据收成一份可判定的契约，作为：
    - 验证体系：定义每个节点要交什么证据、验证强度多大；
    - 架构演进：Router 依据同一份声明决定路由、并行、审批与重试。

三条纪律（对应 DS 方案里最容易失守的地方）：
  1. 没有证据的节点视为未完成，而不是"看起来做完了"；
  2. 验证标准单一来源——证据必须绑定契约条款与契约版本，
     禁止 Worker 自己定义"算对"，契约变更必须走变更单；
  3. 分级验证，不一刀切：确定型强门禁、探索型轻量验收、
     高风险人工 Gate + 双人复核 + 回滚预案。

纯函数、零依赖、不碰现有流水线状态；默认关闭时行为与旧版完全一致。
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field, replace
from typing import Any, Dict, Iterable, List, Optional, Sequence

# 节点类型决定验证强度，而不是决定"要不要验证"。
DETERMINISTIC = "deterministic"
EXPLORATORY = "exploratory"
HIGH_RISK = "high_risk"
NODE_KINDS = (DETERMINISTIC, EXPLORATORY, HIGH_RISK)

# 对齐 DS 列的六类证据：测试结果、契约检查、Diff 摘要、对账结果、截图/录屏、回滚预案。
EVIDENCE_KINDS = (
    "test_result",
    "contract_check",
    "diff_summary",
    "reconciliation",
    "demo",
    "rollback_plan",
)

APPROVALS = ("none", "on_change", "promotion", "two_person", "always")
NODE_ID_RE = re.compile(r"^[a-zA-Z0-9_.-]{1,64}$")


@dataclass(frozen=True)
class ValidationPolicy:
    """某一类节点的验证强度。required 是硬要求，缺一条就不算完成。"""

    required: tuple[str, ...]
    approval: str
    regression: bool = False
    rollback_required: bool = False
    canary: bool = False
    promotion: bool = False


POLICIES: Dict[str, ValidationPolicy] = {
    # 确定性节点：契约测试 + 回归 + 审批（审批只在契约变更时触发）。
    DETERMINISTIC: ValidationPolicy(
        required=("contract_check", "test_result"), approval="on_change", regression=True
    ),
    # 探索节点：轻量验收 + Demo/录屏 + 转正规格化；可以在沙盒自由，转正必须补证据。
    EXPLORATORY: ValidationPolicy(
        required=("demo",), approval="promotion", promotion=True
    ),
    # 高风险操作：人工 Gate + 双人复核 + 灰度/回滚。
    HIGH_RISK: ValidationPolicy(
        required=("test_result", "diff_summary", "rollback_plan"),
        approval="two_person", regression=True, rollback_required=True, canary=True
    ),
}


@dataclass(frozen=True)
class NodeContract:
    """节点契约：Router 唯一读取的声明，也是验证体系唯一写入的口径。

    contract_refs/checks 是"验收标准单一来源"：证据必须引用这里的条款，
    并带上与 contract_version 一致的版本号，否则视为无依据或过期。
    """

    node_id: str
    kind: str
    inputs: tuple[str, ...] = ()
    outputs: tuple[str, ...] = ()
    required_evidence: tuple[str, ...] = ()
    contract_refs: tuple[str, ...] = ()
    checks: tuple[str, ...] = ()
    permissions: tuple[str, ...] = ()
    reversible: bool = True
    approval: str = "none"
    contract_version: int = 1
    stage: str = ""
    description: str = ""

    @property
    def policy(self) -> ValidationPolicy:
        return POLICIES[self.kind]

    def to_dict(self) -> Dict[str, Any]:
        return {
            "node_id": self.node_id,
            "kind": self.kind,
            "inputs": list(self.inputs),
            "outputs": list(self.outputs),
            "required_evidence": list(self.required_evidence or self.policy.required),
            "contract_refs": list(self.contract_refs),
            "checks": list(self.checks),
            "permissions": list(self.permissions),
            "reversible": self.reversible,
            "approval": self.approval,
            "contract_version": self.contract_version,
            "stage": self.stage,
            "description": self.description,
            "policy": {
                "required": list(self.policy.required),
                "approval": self.policy.approval,
                "regression": self.policy.regression,
                "rollback_required": self.policy.rollback_required,
                "canary": self.policy.canary,
                "promotion": self.policy.promotion,
            },
        }


@dataclass(frozen=True)
class Evidence:
    """一条验收证据。source 只允许 contract（契约侧）产物。"""

    kind: str
    ok: bool
    detail: str = ""
    contract_ref: str = ""
    version: int = 1
    source: str = "contract"
    ref: str = ""

    def to_dict(self) -> Dict[str, Any]:
        return {
            "kind": self.kind, "ok": self.ok, "detail": self.detail,
            "contract_ref": self.contract_ref, "version": self.version,
            "source": self.source, "ref": self.ref,
        }


def _tuples(value: Optional[Iterable[str]]) -> tuple[str, ...]:
    if value is None:
        return ()
    if isinstance(value, str):
        return (value,)
    return tuple(str(v) for v in value)


def make_contract(
    node_id: str,
    kind: str,
    *,
    inputs: Sequence[str] = (),
    outputs: Sequence[str] = (),
    contract_refs: Sequence[str] = (),
    checks: Sequence[str] = (),
    permissions: Sequence[str] = (),
    reversible: bool = True,
    approval: str = "",
    contract_version: int = 1,
    stage: str = "",
    description: str = "",
    required_evidence: Sequence[str] = (),
) -> NodeContract:
    """构造节点契约；未指定的强度项从 POLICIES 取默认值，避免各节点自己拍脑袋。"""
    policy = POLICIES.get(kind)
    if policy is None:
        raise ValueError("未知节点类型：" + str(kind))
    return NodeContract(
        node_id=node_id,
        kind=kind,
        inputs=_tuples(inputs),
        outputs=_tuples(outputs),
        required_evidence=_tuples(required_evidence) or policy.required,
        contract_refs=_tuples(contract_refs),
        checks=_tuples(checks),
        permissions=_tuples(permissions),
        reversible=reversible,
        approval=approval or policy.approval,
        contract_version=int(contract_version),
        stage=stage,
        description=description,
    )


def validate_contract(contract: NodeContract) -> List[str]:
    """校验节点契约本身。返回错误列表而不是抛异常，便于一次报全。"""
    errors: List[str] = []
    if not NODE_ID_RE.fullmatch(contract.node_id or ""):
        errors.append("节点 ID 须为 1–64 位字母、数字、下划线、点或短横线")
    if contract.kind not in NODE_KINDS:
        errors.append("节点类型须为 deterministic / exploratory / high_risk")
        return errors
    if not contract.inputs:
        errors.append("节点须声明输入")
    if not contract.outputs:
        errors.append("节点须声明输出")
    unknown = [e for e in contract.required_evidence if e not in EVIDENCE_KINDS]
    if unknown:
        errors.append("未知证据类型：" + "、".join(unknown))
    # 分级验证的硬要求不能被节点自己削弱：策略要求的证据一律补齐。
    missing_policy = [e for e in contract.policy.required if e not in contract.required_evidence]
    if missing_policy:
        errors.append("验证强度不得低于节点类型要求，缺：" + "、".join(missing_policy))
    if contract.approval not in APPROVALS:
        errors.append("审批口径非法：" + str(contract.approval))
    if not contract.permissions:
        errors.append("节点须声明权限边界")
    if contract.contract_version < 1:
        errors.append("契约版本须 >= 1")
    # 确定型与高风险节点必须有可核对的验收标准来源，否则 Worker 只能自己定义"算对"。
    if contract.kind in (DETERMINISTIC, HIGH_RISK):
        if not contract.contract_refs:
            errors.append("须绑定契约条款，避免 Worker 自己定义验收口径")
        if not contract.checks:
            errors.append("须绑定测试，测试与契约同版本更新")
    if contract.kind == HIGH_RISK:
        if contract.approval not in ("two_person", "always"):
            errors.append("高风险节点须双人复核或始终人工审批")
        if contract.policy.rollback_required and "rollback_plan" not in contract.required_evidence:
            errors.append("高风险节点须有回滚预案证据")
    if contract.kind == EXPLORATORY and contract.approval not in ("promotion", "always"):
        errors.append("探索节点转正须人工审批")
    return errors


def change_contract(
    contract: NodeContract, *, reason: str, checks: Sequence[str] = (), additions: Sequence[str] = ()
) -> tuple[NodeContract, Dict[str, Any]]:
    """契约变更单：显式列出原因与同版本更新的测试，禁止静默改口径。

    返回 (新契约, 变更单)。新版本把证据版本门槛一起抬高，旧证据自然判为过期，
    这正是"契约变更走变更单、测试与契约同版本更新"的落地方式。
    """
    if not (reason or "").strip():
        raise ValueError("契约变更须填写原因")
    new_version = contract.contract_version + 1
    new_checks = tuple(dict.fromkeys((*contract.checks, *[str(c) for c in checks])))
    new_refs = tuple(dict.fromkeys((*contract.contract_refs, *[str(a) for a in additions])))
    updated = replace(contract, contract_version=new_version, checks=new_checks, contract_refs=new_refs)
    errors = validate_contract(updated)
    if errors:
        raise ValueError("变更后的契约不合法：" + "；".join(errors))
    order = {
        "from_version": contract.contract_version,
        "to_version": new_version,
        "node_id": contract.node_id,
        "reason": reason.strip(),
        "checks": list(new_checks),
        "contract_refs": list(new_refs),
        "requires_revalidation": True,
    }
    return updated, order


def check_evidence(
    contract: NodeContract,
    evidences: Sequence[Evidence],
    approvals: Optional[Sequence[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """判定节点是否可视为完成——验证体系的核心门禁，也是 Router 的输入。

    ok=False 的四种原因分开报，便于"人只看例外"：
      缺证据(missing)、证据失败(failed)、未绑定契约(unbound)、证据过期(stale)、
      以及人工 Gate 未通过(gate)。
    """
    contract_errors = validate_contract(contract)
    required = tuple(contract.required_evidence or contract.policy.required)
    by_kind: Dict[str, List[Evidence]] = {}
    for ev in evidences:
        by_kind.setdefault(ev.kind, []).append(ev)

    missing = [k for k in required if not any(e.ok for e in by_kind.get(k, ()))]
    failed = sorted({e.kind for e in evidences if not e.ok and e.kind in required})
    unbound = [
        e.kind for e in evidences
        if e.kind in required and (e.source != "contract" or e.contract_ref not in contract.contract_refs)
    ]
    stale = [e.kind for e in evidences if e.kind in required and e.version != contract.contract_version]

    reasons: List[str] = []
    if missing:
        reasons.append("缺验收证据：" + "、".join(missing))
    if failed:
        reasons.append("验收证据失败：" + "、".join(failed))
    if unbound:
        reasons.append("证据未绑定契约条款或来自 Worker 自述：" + "、".join(sorted(set(unbound))))
    if stale:
        reasons.append("证据版本落后于契约，须重新验收：" + "、".join(sorted(set(stale))))
    if contract_errors:
        reasons.append("节点契约不合法：" + "；".join(contract_errors))

    gate = _gate_state(contract, approvals or ())
    if gate["required"] and not gate["passed"]:
        reasons.append("人工 Gate 未通过：" + gate["reason"])

    ok = not (missing or failed or unbound or stale or contract_errors) and (not gate["required"] or gate["passed"])
    return {
        "ok": ok,
        "node_id": contract.node_id,
        "kind": contract.kind,
        "complete": not missing,
        "missing": missing,
        "failed": failed,
        "unbound": sorted(set(unbound)),
        "stale": sorted(set(stale)),
        "contract_errors": contract_errors,
        "gate": gate["kind"],
        "gate_passed": gate["passed"],
        "required": list(required),
        "evidence_count": len(evidences),
        "reasons": reasons,
    }


def _gate_state(contract: NodeContract, approvals: Sequence[Dict[str, Any]]) -> Dict[str, Any]:
    """人类 Gate 保留在关键位置：Router 可以自动路由，不能自动承担风险。"""
    kind = contract.approval
    if kind in ("none", "on_change"):
        return {"required": False, "passed": True, "kind": kind, "reason": ""}
    actors = {
        str(a.get("actor") or "") for a in approvals
        if isinstance(a, dict) and a.get("decision") == "approve" and str(a.get("actor") or "")
    }
    if kind == "two_person":
        passed = len(actors) >= 2
        return {"required": True, "passed": passed, "kind": kind,
                "reason": "" if passed else "须两名不同审批人复核"}
    passed = len(actors) >= 1
    return {"required": True, "passed": passed, "kind": kind,
            "reason": "" if passed or kind != "promotion" else "探索节点转正须人工审批"}


def from_product_checks(results: Sequence[Dict[str, Any]], *, contract_version: int = 1) -> List[Evidence]:
    """复用已有的 product_checks 五类检查，不另起一套证据体系。

    setup/build/unit/smoke/browser 都是"跑出来的测试结果"；configuration 失败
    属于清单本身不合法，归到契约检查。每条都标注来源与版本，避免旧证据混进新契约。
    """
    out: List[Evidence] = []
    for item in results or ():
        if not isinstance(item, dict):
            continue
        command_kind = str(item.get("command_kind") or "")
        kind = "contract_check" if command_kind == "configuration" else "test_result"
        out.append(Evidence(
            kind=kind,
            ok=bool(item.get("ok")),
            detail=str(item.get("detail") or "")[:500],
            contract_ref=str(item.get("command_id") or "workflow-checks"),
            version=contract_version,
            source="contract",
            ref=str(item.get("command_kind") or ""),
        ))
    return out


def from_dict(data: Dict[str, Any]) -> NodeContract:
    """从 JSON 构造契约；非法输入交给 validate_contract 汇总，不在解析处抛。"""
    if not isinstance(data, dict):
        raise ValueError("节点契约须为对象")
    return make_contract(
        str(data.get("node_id") or ""),
        str(data.get("kind") or ""),
        inputs=data.get("inputs") or (),
        outputs=data.get("outputs") or (),
        contract_refs=data.get("contract_refs") or (),
        checks=data.get("checks") or (),
        permissions=data.get("permissions") or (),
        reversible=bool(data.get("reversible", True)),
        approval=str(data.get("approval") or ""),
        contract_version=int(data.get("contract_version") or 1),
        stage=str(data.get("stage") or ""),
        description=str(data.get("description") or ""),
        required_evidence=data.get("required_evidence") or (),
    )
