---
title: "llm · 模型适配"
kind: package-reference
status: decided
summary: "按运行冻结的路由把 Chat Completions 和 Responses 归一成正文增量、工具参数、用量及结束事件。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# llm · 模型适配

按运行冻结的路由把 Chat Completions 和 Responses 归一成正文增量、工具参数、用量及结束事件。

## 实现位置与公开出口

- 实现：`packages/llm/src/chat.ts`（`ChatCompletionsAdapter`/`buildChatRequestBody`/`toChatMessage`）、`responses.ts`（`ResponsesAdapter`/`buildResponsesRequestBody`/`toResponsesInput`）、`factory.ts`（`createLlmAdapter` 按 `route.protocol` 选型）、`transport.ts`（`openWire`）、`sse.ts`（`parseSseStream`/`parseSseText`）、`errors.ts`（`mapHttpError`/`classifyProviderError`/`redactSecret`/`redactSecrets` 等）、`credentials.ts`、`url.ts`、`value.ts`。
- 公开出口：`@se-workflow/llm`（`src/index.ts`）；`stream(request, signal?)` 返回 `AsyncGenerator<ModelStreamEvent>`，不抛未捕获异常（缺密钥/超时/网络/HTTP/解析错误均归一为 `error` 事件）。
- 依赖：`@se-workflow/contracts` 与 Web 标准（`fetch`/`TextDecoder`/`AbortSignal`）；`fetch` 可注入，默认 `globalThis.fetch`。
- 调用方：`apps/server/src/runtime.ts` 按缓存的 `createLlmAdapter` 构造适配器；`packages/test-support` 复用脱敏规则；`packages/core` 通过 `LlmAdapter` 端口消费流事件（不直接导入本包）。

## 依赖与可见范围

输入来自 context，凭据按供应商引用取用，私有回传字段只供本会话。实现中请求体由 `ModelRequest` 承载（server/context 组装），不依赖具体供应商；`reasoning.delta` 独立交给 core，不进正文与公开事件。凭据仅解析 `env:VAR`（`resolveCredential`），`route.apiKey` 优先。

## 失败与限制

截断或未闭合调用不下发。鉴权失败提示设置，不能自动切换供应商。实现映射：429→`MODEL_RATE_LIMITED`（可重试）、401/403/402→`MODEL_AUTH`、上下文溢出/413→`MODEL_OVERFLOW`、5xx/408/409/425/网络→`MODEL_UNAVAILABLE`、其他 4xx/非法工具参数或未闭合调用→`MODEL_INVALID_RESPONSE`、断流→`MODEL_STREAM_INCOMPLETE`、超时→可重试 `MODEL_UNAVAILABLE`、调用方中止→`CANCELLED`；错误消息脱敏并限长 500。不支持 Responses 推理 output item 回传与多模态 content parts；未使用真实供应商密钥发过计费请求。

## 测试入口

- `packages/llm/tests/chat.spec.ts`（正文/推理/用量、工具参数组装、异常与不完整调用、HTTP/网络错误脱敏、凭据/超时/中止、非流式回退）。
- `packages/llm/tests/responses.spec.ts`（完整 SSE 生命周期、交错工具调用、两轮恢复、incomplete/failed、非流式回退、请求映射纯函数）。
- `packages/llm/tests/sse.spec.ts`（SSE 解析、跨分片 UTF-8、错误分类与脱敏纯函数）。
- 联合回放：`packages/core/tests/integration-adapters.spec.ts`；运行 `./node_modules/.bin/vitest run packages/llm packages/core`；验收映射：A17、A21。

## 验证

A17。用两组录制的脱敏流对照相同的工具调用和正文。

[能力包索引](../README.md) · [相关规范](../../docs/reference/providers.md) · [验收矩阵](../../docs/development/acceptance.md)
