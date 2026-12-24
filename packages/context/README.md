---
title: "context · 上下文与压缩"
kind: package-reference
status: decided
summary: "buildContext 装配固定决策、公开发言、定向收件和当前角色可见历史。compact 生成压缩检查点。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# context · 上下文与压缩

buildContext 装配固定决策、公开发言、定向收件和当前角色可见历史。compact 生成压缩检查点。

## 实现位置与公开出口

- 实现：`packages/context/src/estimate.ts`（`estimateTokens`/`estimateMessagesTokens`）、`budget.ts`（`computeBudget`）、`trim.ts`（`trimLongToolOutputs`）、`compaction.ts`（`planCompaction`/`buildSummaryRequestMessages`/`splitConversationUnits`）、`prompts.ts`（`SUMMARY_SYSTEM_PROMPT`/`SUMMARY_TOOLS`/`CHECKPOINT_HEADER`/`buildContextMessages`）。
- 公开出口：`@se-workflow/context`；设计中的 `buildContext`/`compact` 对应 `buildContextMessages`、`planCompaction`、`buildSummaryRequestMessages`、`trimLongToolOutputs` 与 `computeBudget` 的组合，由 `apps/server/src/runtime.ts` 的 `compactSession` 接线。
- 依赖：仅 `@se-workflow/contracts` 与纯计算；无文件/网络/时钟/随机数。
- 调用方：`apps/server/src/runtime.ts`（上下文装配与压缩）。

## 依赖与可见范围

读取会话和预算端口，默认阈值 0.80，近期保留目标 0.16。模型检查点与用户历史分开。实现中阈值与保留比例来自设置 `context.triggerRatio`/`context.retainRatio`；`computeBudget` 返回 `{fits,B,triggerAt,retainTokens}`，`B<=0` 时 `fits:false` 不抛错（非法输入抛 `RangeError`）。

## 失败与限制

预算不足先裁剪再摘要，失败沿用原检查点。禁止删除用户决定和拆开工具调用对。`B ≤ 0` 时 `fits:false`；运行时（`apps/server/src/runtime.ts`）据此不发送模型请求，以 `MODEL_OVERFLOW` 暂停并提示调整模型/窗口或按章节拆分，调整后恢复（见 `tests/integration/runtime-guards.spec.ts`）。实现细节：`trimLongToolOutputs` 只裁 `role='tool'` 且保留头尾与说明；`planCompaction` 不把 assistant+tool 拆开，超阈值但无可摘要区间时返回 `needed:false, overTrigger:true, reason:'nothing_to_summarize'`（避免死循环）；`buildSummaryRequestMessages` 只产出 `system+user` 两条纯文本、不含 `private` 推理与工具调用；检查点摘要为 `system` 消息，关键裁决由 server 作为 `injections` 每轮追加在摘要与历史之后，不被摘要替代。

## 测试入口

- `packages/context/tests/context.spec.ts`（估算、预算公式与边界、裁剪、压缩单元/前缀/保留后缀、无工具摘要请求、上下文装配顺序与注入保留）。
- 运行：`./node_modules/.bin/vitest run packages/context`；验收映射：A18、A27。

## 验证

A18、A27。压缩后核对原始公开发言和历史版本仍能访问。

[能力包索引](../README.md) · [相关规范](../../docs/subsystems/runtime.md) · [验收矩阵](../../docs/development/acceptance.md)
