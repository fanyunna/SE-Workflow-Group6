"""Router 壳：让固化的 WF 成为"默认策略"，而不是被推翻的对象。

阶段口径（DS 方案里的"静态路由 → 条件路由 → 有限动态编排"）：
  static      —— 只做静态路由和 Gate，输出顺序与现有 WF 完全一致，保留可比较基线；
  conditional —— 按节点类型与失败证据做条件分支、重试、有限并行与重排；
  dynamic     —— 明确拒绝。探索节点沙盒与 Worker 递归编排属于阶段 4，
                 在验证体系没打底前放开，协调成本和漂移会失控。

Router 不执行节点、不改 Pipeline 状态：它只依据 node_contract 的节点契约
产出 RouteDecision。人类 Gate 保留在契约变更、核心写操作、灰度扩大、
回滚决策、探索转正这五处；Router 可以自动路由，不能自动承担风险。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence

import node_contract as nc

STATIC = "static"
CONDITIONAL = "conditional"
DYNAMIC = "dynamic"
ROUTER_MODES = (STATIC, CONDITIONAL, DYNAMIC)

# 人类 Gate 的保留位置：这些动作不允许 Router 自动放行。
GATE_ACTIONS = (
    "contract.change",      # 契约变更
    "core.write",           # 核心写操作
    "canary.expand",        # 灰度扩大
    "rollback.decide",      # 回滚决策
    "exploration.promote",  # 探索转正
)

# 契约条款 ID：证据必须引用其中之一，否则 check_evidence 判为 unbound。
REFS = {
    "parse": "NC-PARSE-01",
    "decompose": "NC-DECOMPOSE-01",
    "coverage": "NC-COVERAGE-01",
    "orchestrate": "NC-ORCHESTRATE-01",
    "execute": "NC-EXECUTE-01",
    "review": "NC-REVIEW-01",
    "writeback": "NC-WRITEBACK-01",
    "explore": "NC-EXPLORE-01",
}


def _wf_contracts() -> List[nc.NodeContract]:
    """现有 WF 主链路的节点契约。顺序即现有流水线顺序，static 模式照抄。"""
    return [
        nc.make_contract(
            "parse", nc.DETERMINISTIC, stage="parse",
            inputs=("spec_text",), outputs=("spec", "questions"),
            contract_refs=(REFS["parse"],), checks=("test_spec_parser",),
            permissions=("read:spec_text",), description="规格解析与需求编号/出处",
        ),
        nc.make_contract(
            "decompose", nc.DETERMINISTIC, stage="decompose",
            inputs=("spec", "design"), outputs=("tasks", "quality_report"),
            contract_refs=(REFS["decompose"],), checks=("test_pm_agent",),
            permissions=("read:spec", "read:design"), description="PM Agent 任务分解",
        ),
        nc.make_contract(
            "coverage", nc.DETERMINISTIC, stage="coverage",
            inputs=("spec", "tasks"), outputs=("coverage", "traceability"),
            contract_refs=(REFS["coverage"],), checks=("test_traceability", "test_pipeline"),
            permissions=("read:spec", "read:tasks"), description="覆盖分级与追溯门禁",
        ),
        nc.make_contract(
            "orchestrate", nc.DETERMINISTIC, stage="orchestrate",
            inputs=("tasks",), outputs=("plan", "batches"),
            contract_refs=(REFS["orchestrate"],), checks=("test_dynamic_flow",),
            permissions=("read:tasks",), description="依赖分析、批次与计划版本",
        ),
        nc.make_contract(
            "execute", nc.DETERMINISTIC, stage="execute",
            inputs=("plan", "tasks"), outputs=("build_files", "events"),
            contract_refs=(REFS["execute"],), checks=("test_executor",),
            permissions=("write:projects/*/build",), description="按批次逐任务生成代码",
        ),
        nc.make_contract(
            "review", nc.DETERMINISTIC, stage="review",
            inputs=("build_files",), outputs=("issues", "defect_ledger"),
            contract_refs=(REFS["review"],), checks=("test_defect_ledger", "test_flow2_evidence_contract"),
            permissions=("read:build_files",), description="交付审查与缺陷台账",
        ),
        nc.make_contract(
            "deliver.writeback", nc.HIGH_RISK, stage="deliver",
            inputs=("signed_state",), outputs=("user_workspace",),
            contract_refs=(REFS["writeback"],), checks=("test_local_workspace", "test_local_product_flow"),
            permissions=("write:bound_workspace",), reversible=False,
            description="签收后写回用户绑定目录（不可逆）",
        ),
    ]


DEFAULT_WF_CONTRACTS = _wf_contracts()

# 阶段 4 才开放的探索节点：默认不进 WF 序列，转正必须补契约、回归与验收证据。
EXPLORATION_CONTRACT = nc.make_contract(
    "sandbox.explore", nc.EXPLORATORY, stage="sandbox",
    inputs=("ticket", "parent_contract"), outputs=("demo", "residual_risks"),
    contract_refs=(REFS["explore"],), checks=("test_router",),
    permissions=("write:sandbox/*",), description="探索节点沙盒（阶段 4 预留）",
)


@dataclass(frozen=True)
class RouteDecision:
    node_id: str
    action: str                 # run / skip / retry / approve / sandbox
    reason: str
    gate: str = "none"
    parallel_group: int = 0     # 0 = 串行
    retry_of: str = ""
    evidence_ok: Optional[bool] = None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "node_id": self.node_id, "action": self.action, "reason": self.reason,
            "gate": self.gate, "parallel_group": self.parallel_group,
            "retry_of": self.retry_of, "evidence_ok": self.evidence_ok,
        }


@dataclass
class WorkerBudget:
    """Worker 隔离 + 递归边界：继承上层契约、有深度/预算上限。"""

    max_depth: int = 2
    max_nodes: int = 24
    max_retries: int = 2
    depth: int = 0
    used_nodes: int = 0

    def spawn(self, contract: nc.NodeContract, parent: nc.NodeContract) -> Dict[str, Any]:
        """允许复杂 Ticket 内部再编排，但必须继承上层契约并向上汇报证据与残余风险。"""
        if self.depth + 1 > self.max_depth:
            return {"ok": False, "reason": "超过递归深度上限"}
        if self.used_nodes + 1 > self.max_nodes:
            return {"ok": False, "reason": "超过节点预算上限"}
        inherited = set(parent.contract_refs) & set(contract.contract_refs)
        if not inherited:
            return {"ok": False, "reason": "子 Worker 未继承上层契约条款"}
        self.used_nodes += 1
        return {
            "ok": True,
            "depth": self.depth + 1,
            "inherited_refs": sorted(inherited),
            "report_required": ("evidence", "residual_risks"),
            "max_retries": self.max_retries,
        }


class Router:
    """一层壳：默认按现有 WF 路由，验证体系的结果作为输入而不是附加测试。"""

    def __init__(
        self,
        contracts: Optional[Sequence[nc.NodeContract]] = None,
        mode: str = STATIC,
        *,
        max_parallel: int = 1,
        retry_budget: int = 2,
        budget: Optional[WorkerBudget] = None,
    ) -> None:
        if mode not in ROUTER_MODES:
            raise ValueError("Router 模式须为 static / conditional / dynamic")
        self.contracts = list(contracts if contracts is not None else DEFAULT_WF_CONTRACTS)
        self.mode = mode
        self.max_parallel = max(1, int(max_parallel))
        self.retry_budget = max(0, int(retry_budget))
        self.budget = budget or WorkerBudget()

    def contracts_report(self) -> Dict[str, Any]:
        items = []
        for c in [*self.contracts, EXPLORATION_CONTRACT]:
            errors = nc.validate_contract(c)
            items.append({**c.to_dict(), "errors": errors, "valid": not errors})
        return {
            "mode": self.mode,
            "wf_baseline": [c.node_id for c in self.contracts],
            "gate_actions": list(GATE_ACTIONS),
            "contracts": items,
        }

    def plan(
        self,
        evidence_by_node: Optional[Dict[str, Sequence[nc.Evidence]]] = None,
        approvals: Optional[Dict[str, Sequence[Dict[str, Any]]]] = None,
    ) -> List[RouteDecision]:
        """产出路由决策。static 下顺序与 WF 一致，是判断架构演进是否提升质量的基线。"""
        if self.mode == DYNAMIC:
            raise NotImplementedError(
                "动态编排属于阶段 4：先跑通证据链与 Gate，再放开探索并行；"
                "在验证体系打底前启用会让质量问题放大得更快"
            )
        evidence_by_node = evidence_by_node or {}
        approvals = approvals or {}
        decisions: List[RouteDecision] = []
        retries_left = self.retry_budget
        group = 0

        for contract in self.contracts:
            report = nc.check_evidence(
                contract, evidence_by_node.get(contract.node_id, ()),
                approvals.get(contract.node_id, ()),
            )
            gate = report["gate"] if report["gate"] != "none" else "none"
            reason = "按现有 WF 顺序静态路由"

            if self.mode == CONDITIONAL:
                decision, retries_left, group = self._conditional(
                    contract, report, retries_left, group
                )
                decisions.append(decision)
                continue

            # static：只做静态路由和 Gate，不重排、不重试、不并行。
            action = "approve" if (gate not in ("none", "on_change") and not report["gate_passed"]) else "run"
            if action == "approve":
                reason = "命中人类 Gate，等待审批；路由本身不自动放行"
            decisions.append(RouteDecision(
                node_id=contract.node_id, action=action, reason=reason,
                gate=gate, evidence_ok=report["ok"] if evidence_by_node.get(contract.node_id) else None,
            ))
        return decisions

    def _conditional(
        self, contract: nc.NodeContract, report: Dict[str, Any], retries_left: int, group: int
    ) -> tuple[RouteDecision, int, int]:
        """条件路由：按节点类型和失败证据做分支、重试、有限并行与重排。"""
        evidence_present = report["evidence_count"] > 0
        failed = bool(report["failed"] or report["missing"] or report["unbound"] or report["stale"])

        if contract.kind == nc.HIGH_RISK:
            return RouteDecision(
                contract.node_id,
                "approve" if not report["gate_passed"] else "run",
                "高风险节点：人工 Gate + 双人复核 + 回滚预案，Router 不自动承担风险",
                gate=report["gate"], evidence_ok=report["ok"] if evidence_present else None,
            ), retries_left, group

        if failed and evidence_present and retries_left > 0:
            retries_left -= 1
            return RouteDecision(
                contract.node_id, "retry",
                "失败证据触发重试（" + "；".join(report["reasons"]) + "）",
                gate=report["gate"], retry_of=contract.node_id,
                evidence_ok=False,
            ), retries_left, group

        # 有限并行：只有确定型、可回滚、无待审 Gate 的节点才允许同组。
        parallel = 0
        if (contract.kind == nc.DETERMINISTIC and contract.reversible
                and report["gate"] in ("none", "on_change")
                and self.max_parallel > 1):
            group += 1
            parallel = (group - 1) // self.max_parallel + 1

        reason = "条件路由：节点契约允许有限并行" if parallel else "条件路由：证据链完整，按契约顺序推进"
        if failed and not evidence_present:
            reason = "条件路由：尚无证据，先产出证据再由门禁判定"
        return RouteDecision(
            contract.node_id, "run", reason,
            gate=report["gate"], parallel_group=parallel,
            evidence_ok=report["ok"] if evidence_present else None,
        ), retries_left, group

    def verify(self, evidence_by_node: Dict[str, Sequence[nc.Evidence]],
               approvals: Optional[Dict[str, Sequence[Dict[str, Any]]]] = None) -> Dict[str, Any]:
        """验证门禁汇总：能下沉的尽量下沉，人只看例外。"""
        approvals = approvals or {}
        reports = {
            c.node_id: nc.check_evidence(c, evidence_by_node.get(c.node_id, ()), approvals.get(c.node_id, ()))
            for c in self.contracts
        }
        exceptions = [r for r in reports.values() if not r["ok"]]
        return {
            "ok": not exceptions,
            "mode": self.mode,
            "total": len(reports),
            "passed": len(reports) - len(exceptions),
            "exceptions": [{"node_id": r["node_id"], "reasons": r["reasons"]} for r in exceptions],
            "reports": reports,
            "human_only": [r["node_id"] for r in reports.values() if r["gate"] not in ("none", "on_change")],
        }


def requires_human_gate(action: str) -> bool:
    """Router 可以自动路由，但五类风险动作必须人工裁决。"""
    return action in GATE_ACTIONS


def evidence_from_run(result: Dict[str, Any]) -> Dict[str, List[nc.Evidence]]:
    """把现有 pipeline.run 结果映射成节点证据，作为 Router 的输入。

    这是"验证体系不是附加测试，而是 Router 编排输入"的接法：
    不重新跑一遍检查，只把已有结论规范化成绑定契约条款与版本的证据。
    """
    out: Dict[str, List[nc.Evidence]] = {}
    if not isinstance(result, dict):
        return out
    ok = bool(result.get("ok"))
    spec = result.get("spec") or {}
    tasks = result.get("tasks") or []
    plan = result.get("plan") or {}
    coverage = result.get("coverage") or {}

    def add(node: str, kind: str, good: bool, detail: str, ref: str = "") -> None:
        out.setdefault(node, []).append(nc.Evidence(
            kind=kind, ok=good, detail=detail[:500], contract_ref=REFS.get(node, ""),
            version=1, source="contract", ref=ref,
        ))

    if spec:
        add("parse", "contract_check", ok, f"解析出 {len(spec.get('requirements') or [])} 条需求")
        add("parse", "test_result", ok, "spec_parser / validate_spec 结论")
    if tasks:
        add("decompose", "contract_check", ok, f"分解出 {len(tasks)} 条任务")
        add("decompose", "test_result", ok, "PM Agent 字段与引用校验")
    if coverage or tasks:
        errors = coverage.get("errors") or []
        add("coverage", "contract_check", not errors, f"覆盖缺口 {len(errors)} 条")
        gate = result.get("traceability_gate") or {}
        add("coverage", "test_result", bool(gate.get("ok", True)), "追溯门禁结论")
    if plan:
        add("orchestrate", "contract_check", ok, f"计划 v{plan.get('version', 1)}")
        add("orchestrate", "test_result", ok, "环检测 / 批次 / 关键路径")
        add("orchestrate", "diff_summary", True, f"批次 {len(plan.get('batches') or [])} 个")
    return out
