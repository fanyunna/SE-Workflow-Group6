---
title: "history · 运行历史"
kind: package-reference
status: decided
summary: "listRuns 按工作区与时间分页，readAt 在目标序号构建只读视图，timeline 返回有序事件。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# history · 运行历史

listRuns 按工作区与时间分页，readAt 在目标序号构建只读视图，timeline 返回有序事件。

## 实现位置与公开出口

- 实现：`packages/history/src/project.ts`（`projectRun` 纯投影、`summarizeEvent`、`ProjectedRun`）、`reader.ts`（`HistoryReader`：列表筛选/分页游标、时间线、节点详情、产物版本、变更集、完整性缺口；`HistoryError`/`HistoryErrorCode`）、`index.ts`。
- 公开出口：`@se-workflow/history`（`src/index.ts` 重导出 project/reader）。
- 依赖：仅 `@se-workflow/contracts`（`HistorySource` 只读端口由调用方注入）；`scripts/check-boundaries.ts` 禁止导入 tools/team/core/llm/workspace 的写/执行实现，防止历史读取触发执行。
- 调用方：`apps/server/src/history-source.ts`（实现只读 `HistorySource` 端口，只读 store 查询/对象读取）、`app.ts`（装配 `HistoryReader`）、`routes.ts`（历史 API）。`apps/web/src/features/history/` 只消费历史 HTTP 接口。
- 设计契约映射：`listRuns`/`readAt`/`timeline` 对应 `HistoryReader.listRuns`/`getRunSnapshot`（按 `atSeq` 投影）/`listTimeline` 等只读方法，具体方法名以 `reader.ts` 导出为准。

## 依赖与可见范围

只持有只读数据库和对象读取端口。回放依赖不可变版本与事件流（轻量 `history_checkpoints` 仅作定位/诊断，未用于折叠）；不装配工具注册表、文件写入、凭据或调度器。实现中 `projectRun(events, ctx)` 不读当前目录、不触发模型/工具/审批/写文件；不完整事件流停在最后可信位置并返回缺口范围；产物正文按版本引用读取，不读取目标项目当前磁盘文件。

## 失败与限制

找不到原目录仍能回看。事件断档返回可定位的缺失范围，不能使用后续版本代替。实现细节：历史列表按 `startedAt` 倒序、游标分页，筛选支持工作区/标题/状态/日期；时间线按 `seq` 分页并可按节点/Agent/事件族过滤，摘要已脱敏；`atSeq` 超出/越界按 API 契约返回 422/404，缺失对象报缺口而非伪造内容；`node` 详情支持 `messageLimit`（最近 N 条公开消息）；事件 `schema` 高于当前支持版本或出现未知事件族时停止在最后可信位置，返回 `integrity=partial` 与 `missingRanges`（不猜测未来字段，T02 兼容夹具）；历史回放不产生任何 outbox/命令/工具调用（`tests/integration/history.spec.ts` A28 断言回放前后计数不变）。公开过程摘要（非发言者的 `analysis` 正文）随公开消息进入详情/时间线；协议私有 reasoning 与 private preview 不进入历史投影；审批/命令历史使用脱敏版本（待批原文只在当次审批 API）。阶段切换与每 N 条事件写入 `history_checkpoints` 仅作轻量定位/诊断，当前回放仍从事件流重放，未实现从检查点折叠；不提供按运行导出事件的接口。本包无独立持久化，全部数据来自注入的只读端口。

## 测试入口

- `packages/history/tests/history.spec.ts`（纯投影与版本边界、A27 v1/v2 回放、产物按版本读取、缺号停在最后可信位置、时间线/节点详情/列表查询、A26 筛选与游标分页、**T02 兼容夹具**：事件 schema 高于当前支持版本/未知事件族→停止在最后可信位置并报缺口）。
- 运行：`./node_modules/.bin/vitest run packages/history`；集成场景：`tests/integration/history.spec.ts`（A25～A29）。
- 验收映射：A07、A23、A25～A28、T02。

## 验证

A25～A29。回放旧运行前后对比 outbox 和工具执行计数，应完全相同。

[能力包索引](../README.md) · [相关规范](../../docs/subsystems/history.md) · [验收矩阵](../../docs/development/acceptance.md)
