# 节点契约与 Router 壳：验证体系打底，架构演进放大

> 本轮改动对应「现有 WF MVP 上加强验证体系」与「固化 WF 往 Super Agent 多层架构演进」两条线。
> 结论先行：**不要把它们当成并行两条线齐头并进**。验证体系是动态编排的基础；
> 没有验证体系，Router 越动态，质量问题放大得越快。
> 节点契约是两条线的共同语言。

## 1. 为什么是"节点契约"

现有 WF MVP 的产出是代码/文档/计划，判断"这一步算不算做完"散落在 `product_checks.py`、
`delivery_workflow.py`、`metrics.py` 各处。Router 若直接做动态编排，没有统一输入可依据：
它既不知道某个节点该交什么证据，也不知道哪些节点能并行、哪些必须等人。

因此：

- **验证体系**：定义每个节点的验收证据与验证强度；
- **架构演进**：Router 依据同一份声明决定路由、并行、审批与重试；
- **经验下沉**：新经验变成节点契约里的检查项、测试、Policy、Worker preset。

这样验证体系不是"附加测试"，而是 Router 编排的输入；架构演进不是"换框架"，而是把验证体系
变成可路由、可门禁的工程能力。

## 2. 节点契约声明（`node_contract.py`）

| 字段 | 含义 |
|---|---|
| `node_id` / `kind` | 节点标识与类型：确定型 / 探索型 / 高风险 |
| `inputs` / `outputs` | 输入、输出 |
| `required_evidence` | 验收证据（不得弱于该类型的策略要求） |
| `contract_refs` / `checks` | 绑定的契约条款与测试，验收标准单一来源 |
| `permissions` | 权限边界 |
| `reversible` | 可回滚性 |
| `approval` | 人工 Gate 口径 |
| `contract_version` | 契约版本，证据与测试同版本更新 |

### 六类证据与分级验证强度

证据类型：`test_result`（测试结果）、`contract_check`（契约检查）、`diff_summary`（Diff 摘要）、
`reconciliation`（对账结果）、`demo`（截图/录屏）、`rollback_plan`（回滚预案）。

| 节点类型 | 硬要求 | 审批 | 其他 |
|---|---|---|---|
| 确定型 `deterministic` | 契约检查 + 测试结果 | 契约变更时审批 | 回归 |
| 探索型 `exploratory` | Demo/录屏 | 转正审批 | 转正规格化 |
| 高风险 `high_risk` | 测试结果 + Diff 摘要 + 回滚预案 | 双人复核 | 回归 + 灰度 |

**不能一刀切，也不能让探索节点无证据进主干**：探索可以在沙盒自由，转正必须补契约、回归与验收证据。

### 证据门禁

`check_evidence(contract, evidences, approvals)` 把失败原因分开报，便于"人只看例外"：
`missing`（缺证据）、`failed`（证据失败）、`unbound`（未绑定契约条款或来自 Worker 自述）、
`stale`（证据版本落后于契约）、`gate`（人工 Gate 未通过）、`contract_errors`。

三条硬纪律：

1. 没有证据的节点视为未完成，而不是"看起来做完了"；
2. 证据必须绑定 `contract_refs` 中的条款且 `source="contract"`——**禁止 Worker 自己定义"算对"**；
3. 证据版本必须等于 `contract_version`。`change_contract()` 变更时版本 +1，旧证据自动判为过期，
   这就是"契约变更走变更单、测试与契约同版本更新"的落地方式。

`from_product_checks()` 把已有的五类产品检查（`setup/build/unit/smoke/browser`）映射成证据，
**复用而不再造一套**。使用适配器时把检查 ID 列进该节点的 `contract_refs`。

## 3. Router 壳（`router.py`）

`DEFAULT_WF_CONTRACTS` 是现有主链路的七份节点契约，顺序即现有流水线顺序：
`parse → decompose → coverage → orchestrate → execute → review → deliver.writeback`。
其中写回用户绑定目录不可逆，标为高风险 + 双人复核；`sandbox.explore` 是探索节点，
**默认不进 WF 序列**，属阶段 4 预留。

| 模式 | 行为 |
|---|---|
| `static`（默认） | 只做静态路由和 Gate，输出顺序与现有 WF 完全一致，保留可比较基线；不重试、不并行 |
| `conditional` | 按节点类型与失败证据做条件分支、重试、有限并行与重排；高风险节点仍走人工 Gate |
| `dynamic` | 显式 `NotImplementedError`，指向阶段 4 |

`Router` **不执行节点、不改 Pipeline 状态**，只产出 `RouteDecision`。
`WorkerBudget.spawn()` 强制子 Worker 继承上层契约条款、受深度/预算上限约束，
并向上汇报 `evidence` 与 `residual_risks`。

`GATE_ACTIONS` 固定五处人类裁决：契约变更、核心写操作、灰度扩大、回滚决策、探索转正。
`requires_human_gate()` 让 Router 可以自动路由、但不能自动承担风险——
**不要让人只做最终确认**，否则动态化会变成橡皮图章。

## 4. 接口与开关（最小侵入）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/node-contracts` | 契约注册表、验证强度、Gate 动作清单、契约校验结果 |
| GET | `/api/router/plan?mode=static\|conditional` | 路由决策；`dynamic` 返回 400 |
| POST | `/api/router/verify` | `{evidence: {节点ID: [...]}, approvals: {...}}` → 门禁汇总与例外清单 |

`evidence_from_run(result)` 把现有 `pipeline.run()` 的返回规范化成绑定契约条款的证据，
可作为 `/api/run` 结果的路由器输入，不重新跑一遍检查。

**`SE_WORKFLOW_ROUTER_SHELL=1`** 时 `/api/run` 才额外附一份 `node_contract` 证据报告；
不设置时响应与旧版逐字一致。这是判断架构演进是否真的提升质量的可比较基线。

## 5. 测试与门禁

- `run_tests.py` 新增「节点契约层」：`test_node_contract`(32) + `test_router`(30)，共 62 条；
- `.github/workflows/tests.yml` 增加 `Validation gate` 步骤，契约层不绿不继续放开动态编排；
- `tests/__init__.py` 把 tests 声明为常规包，避免环境里同名 `site-packages/tests` 遮蔽项目测试目录
  （否则分层入口与 CI 的 `discover` 都导不到模块，测试红在环境差异而不是代码上）；
- 本机 Python 3.14 下 `py -3 -X utf8 run_tests.py` **794 条全绿**；CI 门禁步骤尚未实跑。

## 6. 阶段路线（与 DS 建议一致）

| 阶段 | 内容 | 本轮状态 |
|---|---|---|
| 1 | 现有 WF + 每节点最小验收证据 + 节点分级 | **已做**（`node_contract.py`、契约注册表、62 条回归、全量 794 绿） |
| 2 | Router 壳 + 节点契约 + 静态路由和 Gate | **已做**（`router.py`、三个接口、默认不改变现有行为） |
| 3 | 条件路由、失败重排、有限并行 | 骨架已在 `conditional` 模式，尚未接入真实执行链 |
| 4 | 探索节点沙盒、Worker 递归编排、验证下沉为门禁、经验沉淀 | 显式拒绝，仅预留契约与边界 |

## 7. 已知边界（别当成已完成）

- Router 目前是**只读决策层**，不接管 `Pipeline` 或 `delivery_workflow` 的执行；`conditional` 的重试
  与并行组是决策输出，还没有驱动真实 Worker。
- `evidence_from_run()` 映射的是已有结论，不是新跑的检查；要让"每节点最小验收证据"成为强制门禁，
  下一步应把它接进 `Pipeline.run()` 的返回口径，并对缺证据节点给 fail-closed 降级。
- 探索节点没有真实沙盒实现，`WorkerBudget` 只校验边界，不创建隔离分支/工作区。
- 验证下沉目前只到"CI 门禁步骤 + 例外清单"；对账差异告警、灰度条件检查仍未接。
- 本机 794 条全绿不等于 CI 全绿；GitHub Actions 上尚未实跑本轮门禁步骤。
