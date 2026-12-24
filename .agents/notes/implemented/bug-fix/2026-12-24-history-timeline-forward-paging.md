# Agent Note: 历史时间线以目标序号锚定并支持向前分页

Status: implemented

## Problem

历史详情默认打开“最新视图”时，时间线首批只从 `seq=1` 向后取 50 条；当目标事件在 `#176` 时，首批窗口根本不含目标，页面提示“未定位到当前事件”，前后步进也被禁用。窗口 ≤1050 时时间线列表又被筛选头部挤压到几十像素，几乎不可见。另有两个读模型噪声：逐块 `message.delta` 与零值 `usage.updated` 默认进入时间线导致刷屏；筛选条件下仍用“最新窗口”会从中间开始检索，出现“有事件却显示空态”的假空态。

## Decision

- 时间线接口新增可选 `beforeSeq`：返回 `afterSeq < seq < beforeSeq` 且 `seq <= throughSeq` 的**最近** `limit` 条（按 `seq` 升序），响应新增可选 `hasMoreBefore`、`nextBeforeSeq`；`beforeSeq` 模式下 `hasMore` 恒为 `false`；`beforeSeq` 须为正整数，非法返回 422 `INVALID_OPTION`（`details.historyCode=AT_SEQ_OUT_OF_RANGE`）；可与 `afterSeq` 同时作为上下界，大于 `throughSeq` 时按上界截断。契约在 [api.ts](../../../../packages/contracts/src/domain/api.ts) 与 [views.ts](../../../../packages/contracts/src/domain/views.ts)，读取实现在 [reader.ts](../../../../packages/history/src/reader.ts)。
- 默认排除逐块流式增量 `message.delta` 与零值用量 `usage.updated`（显式按 `kind` 查询仍可读；按事件族筛选也不带出这些噪声）；事件流本身仍完整保存，快照、SSE 与回放状态不变。
- 前端首批以目标序号（`atSeq`，缺省为最新 `asOfSeq`）为锚点回看 40 个序号（`afterSeq = max(0, 目标序号 - 40)`，最多 50 条），保证目标事件落在首批内并高亮、滚入可视区；通过“加载更早事件”按 `nextBeforeSeq` 向前逐页取（每页 50 条）；存在筛选条件时改为从最早事件开始向后检索，不再向前分页。实现见 [TimelinePanel.tsx](../../../../apps/web/src/features/history/TimelinePanel.tsx) 与 [historyQuery.ts](../../../../apps/web/src/features/history/historyQuery.ts)。
- 布局：≤1270 时时间线上置并保证列表最小可浏览高度，宽屏下调整三栏比例；≤760 时在时间线与画布/详情间切换，点事件或深链自动切详情。
- 审批投影在重复 `approval.requested` 时只覆盖视图、不重复登记顺序，避免快照/待办计数出现重复 `approvalId`（见 [project.ts](../../../../packages/history/src/project.ts) 与[审批恢复与凭据视图修复](2026-12-24-approval-recovery-and-credential-view.md)）。

## Alternatives considered

- **把首批 `limit` 调大或一次加载全部事件** — 改动最小、无需扩展接口；但长运行的事件量会放大首批载荷与渲染，且“最新视图”仍可能因筛选或窗口漂移找不到目标。选择目标锚定 + 向前分页。
- **用偏移量（offset）分页** — 前端计算简单；但事件流只追加、序号是稳定游标，偏移量在长运行与筛选下需要服务端扫描后再切片，且无法表达“窗口尾部”语义。沿用序号边界，新增 `beforeSeq` 与 `nextBeforeSeq`。
- **接口仍返回全部事件，由前端隐藏流式增量** — 兼容性最好；但会把大量流式增量与零值用量传给前端，浪费带宽与渲染，且“默认列表”与“显式按 kind 查询”的语义无法在服务端统一。选择服务端默认过滤、显式 kind 仍可读。
- **从检查点折叠事件流** — 能进一步降低长历史读取成本；但当前回放仍从事件流重放，检查点只用于定位/诊断，实现折叠会扩大本次改动范围。保留为原验收页缺口与后续独立决定（验收页随后续文档精简移除，见[文档精简为当前设计文档](../simplification/2026-12-24-slim-docs-to-current-design.md)）。

## Consequences

- **收益**：默认最新视图与深链 `atSeq` 始终能定位目标事件，长历史可按需向前加载；筛选不再出现假空态；时间线默认不再被流式增量刷屏；接口变更仅为追加可选查询参数与响应字段，旧客户端兼容。
- **代价**：时间线查询与前端状态多了一个方向的分页语义（`afterSeq` 向后、`beforeSeq` 向前，`beforeSeq` 模式 `hasMore=false`），需要在 API 文档、测试与后续维护中保持一致；默认排除 `message.delta` 意味着原始增量需显式查询或看事件流；向前加载不是预取，默认不把更早事件塞进首屏。
- **边界与缺口**：没有按运行导出事件的接口；检查点折叠未实现；筛选模式从最早事件开始检索，若极早事件很多仍可能多次加载；历史只读语义与脱敏边界未改变（待批原文只在当次审批接口出现）。

## Verification

- `packages/history/tests/history.spec.ts`：覆盖 `beforeSeq` 向前分页、`hasMoreBefore`/`nextBeforeSeq`、非法 `beforeSeq`、默认过滤与显式 `kind`、筛选不误报空态、重复审批投影去重。
- `tests/integration/history.spec.ts` 与 `tests/e2e/browser/history.spec.ts`：覆盖跨重启只读、41 条记录分页、`atSeq` 步进/刷新保持、加载更早事件、390 窄屏自动切详情与只读无动作。
- `pnpm run test`（全量 Vitest）、`pnpm run test:browser` 通过；文档同步到 [本机 API 与 SSE 事件目录](../../../../docs/reference/api.md) 与 [运行历史与只读回放](../../../../docs/subsystems/history.md)；原用户历史页与验收页随后续文档精简移除（见[文档精简为当前设计文档](../simplification/2026-12-24-slim-docs-to-current-design.md)）。
