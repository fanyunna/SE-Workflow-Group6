---
title: "core · Agent 循环"
kind: package-reference
status: decided
summary: "createSession 初始化身份快照，runTurn 接收有序消息并生成文本和工具请求，cancel 阻止新步骤。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# core · Agent 循环

createSession 初始化身份快照，runTurn 接收有序消息并生成文本和工具请求，cancel 阻止新步骤。

## 实现位置与公开出口

- 实现：`packages/core/src/run.ts`（回合循环）、`types.ts`（`AgentTurnInput`/`AgentTurnResult`/`AgentTurnHooks`/`ToolOutcome`）、`preview.ts`（脱敏与限长预览）、`index.ts`（公开出口）。
- 公开出口：`@se-workflow/core`；主要导出 `runAgentTurn`、`CORE_TURN_DEFAULTS`（`maxSteps:16`、`maxRetries:2`、`retryDelayMs:200`）、`CORE_ERROR_CODES`、预览辅助 `clipPreview`/`redactSensitiveText`/`sanitizePreview`/`redactArguments`/`makeArgumentsPreview`。
- 设计契约映射：设计中的 `createSession`/`runTurn`/`cancel` 由 `runAgentTurn` 加 `AgentTurnHooks` 实现——会话与身份由 server 持久化并注入 `messages`/`hooks`，取消通过 `AbortSignal` 传入；`hooks` 负责保存消息/结果、记用量与发 `message.delta`/`tool.requested`/`tool.finished`。
- 调用方：`apps/server/src/runtime.ts`（`runAgentTurnFor`）、`packages/llm` 只在 `createLlmAdapter` 注入的适配器层被调用（core 不直接导入 llm/context）。

## 依赖与可见范围

依赖注入模型、工具、上下文、时钟及会话端口。每个 Agent 有独立的调用计数。实测依赖仅为 `@se-workflow/contracts`；不访问文件、数据库、网络或时钟（`sleep` 可注入）。

## 失败与限制

流式中断保留部分文字而不推进发言游标，调用已执行时从持久化结果恢复。实现细节：失败/截断/取消保存 `complete:false` 的 assistant 消息且不进入后续上下文；`pending` 结束回合（`waiting`）并把同消息后续调用记为 `SKIPPED_PENDING`；`terminate` 保存结果后 `completed`；连续 3 次相同调用返回 `TOOL_STALLED` 工具错误、第 4 次 `failed`；`maxSteps` 按实际 `llm.stream` 调用次数计（重试占步）；适配器错误重试默认 2 次、退避 `retryDelayMs * 2^attempt`，`MODEL_AUTH`/`MODEL_OVERFLOW`/`MODEL_INVALID_RESPONSE`/`MODEL_CONTENT_FILTER`/`CANCELLED` 不重试；`hooks` 抛错返回 `INTERNAL` 不重试。工具按顺序执行（不并行）。

## 测试入口

- `packages/core/tests/run-agent-turn.spec.ts`（正文流、工具调用、terminate/pending、恢复与 `findExistingToolResult` 复用、重复调用保护、`maxSteps`、取消、callId 生成）。
- `packages/core/tests/run-agent-turn-errors.spec.ts`（断流/429/截断/内容过滤/未闭合调用、重试耗尽、hooks 与执行器异常）。
- `packages/core/tests/integration-adapters.spec.ts`（真实 `ChatCompletionsAdapter`/`ResponsesAdapter` + core 本地 SSE 联合回放）。
- 运行：`./node_modules/.bin/vitest run packages/core`；验收映射：A05、A14、A16、A17、A18、A20。

## 验证

A05、A17。重放中途断流的工具组，校验没有重复调用。

[能力包索引](../README.md) · [相关规范](../../docs/subsystems/runtime.md) · [验收矩阵](../../docs/development/acceptance.md)
