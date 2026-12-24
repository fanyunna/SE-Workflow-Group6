/**
 * @se-workflow/llm 公开出口。
 *
 * 职责：把统一模型请求（contracts 的 ModelRequest）按协议发送到供应商，并把响应归一为
 * ModelStreamEvent 流。协议差异（Chat Completions / Responses、DeepSeek 思考参数、工具调用
 * 拼接、reasoning_content 回传、usage 形状、错误映射）全部隔离在本包内。
 *
 * 设计约束：
 * - 只依赖 @se-workflow/contracts 与 Web 标准（fetch / TextDecoder / AbortSignal）；
 * - fetch 可注入，默认 globalThis.fetch；测试不访问外网；
 * - apiKey 绝不写入日志、事件或错误消息；错误文本统一脱敏与限长；
 * - 不设置 JSON 正文模式（response_format 等），正文就是文本；
 * - reasoning 只以 reasoning.delta 交给 core 收集，不进入公开事件。
 */
export {
  ChatCompletionsAdapter,
  buildChatRequestBody,
  toChatMessage,
  normalizeChatUsage,
  type ChatAdapterOptions,
  type ChatAssistantMessage,
  type ChatMessage,
  type ChatRequestBody,
  type ChatSystemMessage,
  type ChatToolCallPayload,
  type ChatToolMessage,
  type ChatToolPayload,
  type ChatUserMessage,
} from './chat.js'
export {
  ResponsesAdapter,
  buildResponsesRequestBody,
  toResponsesInput,
  normalizeResponsesUsage,
  type ResponsesAdapterOptions,
  type ResponsesFunctionCallItem,
  type ResponsesFunctionCallOutputItem,
  type ResponsesInputItem,
  type ResponsesInputMessage,
  type ResponsesRequestBody,
  type ResponsesToolPayload,
} from './responses.js'
export { createLlmAdapter } from './factory.js'
export {
  defaultFetch,
  openWire,
  type AdapterOptions,
  type FetchLike,
  type WireItem,
  type WireOptions,
} from './transport.js'
export {
  LLM_ERROR_CODES,
  classifyProviderError,
  clipMessage,
  describeUnknownError,
  errorEvent,
  extractProviderError,
  isOverflowMessage,
  mapHttpError,
  redactSecret,
  redactSecrets,
  type LlmErrorCode,
  type LlmErrorInfo,
  type ProviderErrorHints,
} from './errors.js'
export { resolveCredential, resolveRouteApiKey } from './credentials.js'
export { joinRouteUrl, validateRouteUrl } from './url.js'
export { parseSseStream, parseSseText, type SseEvent } from './sse.js'
export {
  asArray,
  asNumber,
  asRecord,
  asString,
  fallbackCallId,
  readPrivateReasoning,
} from './value.js'
