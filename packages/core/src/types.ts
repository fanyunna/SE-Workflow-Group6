import type {
  LlmAdapter,
  ModelMessage,
  ModelRequestMeta,
  ModelRoute,
  ModelToolCall,
  ModelUsage,
  ToolDef,
  ToolResult,
} from '@se-workflow/contracts'

/**
 * core 回合接口（与 .agent/PLAN.md「core 回合接口」一致，另按 lead 约定追加了两个可选扩展）：
 * - `AgentTurnHooks.findExistingToolResult?`：恢复时查询已有工具结果（纯复用，不执行/不保存/不发事件）；
 * - `AgentTurnInput.maxOutputTokens?`：透传给 ModelRequest.maxOutputTokens。
 *
 * 所有类型仅依赖 @se-workflow/contracts；core 不依赖 llm/context/test-support。
 */

/** 工具执行器返回的结果或挂起信号。 */
export type ToolOutcome =
  | { status: 'result'; result: ToolResult; terminate?: boolean }
  | { status: 'pending'; reason: 'approval' | 'interaction' }

/**
 * 已持久化的工具结果（server 的 tool_calls 表已有结果时由 findExistingToolResult 返回）。
 * 命中后 core 只把 content 作为 tool 消息加入本地上下文：不调 toolExecutor、不 saveToolResult、不发事件。
 */
export interface ExistingToolResult {
  /** 与 saveToolResult 的 content 对应，原样作为 tool 消息正文。 */
  content: string
  isError: boolean
  errorCode?: string
  errorMessage?: string
  resultPreview?: string
}

export interface AgentTurnHooks {
  /** 生成一个稳定唯一 id；core 用它作为每次模型请求的 requestId 与对应 assistant 消息的 messageId。 */
  nextMessageId(): string
  /**
   * 保存 assistant 消息。
   * - 正常完成：complete:true，toolCalls 为完整调用集合；
   * - 流失败/截断/内容过滤/中止：complete:false，content 为已收到的 partial（可能为空串），errorCode 说明原因；
   * - private 仅在收到 reasoning 时携带 { reasoningContent }，不进入任何公开事件。
   */
  saveAssistantMessage(msg: {
    messageId: string
    content: string
    complete: boolean
    toolCalls: ModelToolCall[]
    private?: Record<string, unknown>
    errorCode?: string
  }): Promise<void>
  /** 保存一条工具结果（tool 消息内容与 isError）；pending 的当前调用不保存，由 server 在用户处理后补写。 */
  saveToolResult(msg: {
    callId: string
    name: string
    content: string
    isError: boolean
    toolCallId?: string
  }): Promise<void>
  /** 记录一次模型请求的用量；供应商未提供时 core 记 {inputTokens:0, outputTokens:0, cachedTokens:null}。 */
  recordUsage(usage: ModelUsage, requestId: string): Promise<void>
  /** 只发 message.delta / tool.requested / tool.finished 三类公开事件；throws 视为 INTERNAL 失败。 */
  emit(event: { kind: string; payload: Record<string, unknown> }): Promise<void>
  /**
   * 可选：恢复时查询某个未完成调用是否已有持久化结果（tool_calls 表）。
   * 返回 ExistingToolResult 或 contracts 的 ToolResult 均可；命中即纯复用（见 ExistingToolResult 说明）。
   */
  findExistingToolResult?(
    callId: string,
  ):
    | ExistingToolResult
    | ToolResult
    | undefined
    | Promise<ExistingToolResult | ToolResult | undefined>
}

export interface AgentTurnInput {
  meta: ModelRequestMeta
  route: ModelRoute
  llm: LlmAdapter
  tools: ToolDef[]
  /**
   * 服务端装配的完整上下文：system + 摘要 + 历史 + 本轮注入。
   * 可能以带未完成工具调用的 assistant 消息结尾（恢复场景）。
   */
  messages: ModelMessage[]
  /** 由 server 负责 arguments 的 JSON 解析与 Schema 校验；core 原样传字符串。 */
  toolExecutor: (call: { callId: string; name: string; arguments: string }) => Promise<ToolOutcome>
  hooks: AgentTurnHooks
  /** 最大模型请求次数（含重试，每次 llm.stream 调用算一步）；默认 16。恢复执行工具不计步。 */
  maxSteps?: number
  /** retryable 错误的 Extra 重试次数；默认 2（共 1+2 次尝试）。 */
  maxRetries?: number
  /** 退避基数（毫秒）；第 n 次重试前等待 retryDelayMs * 2^n；默认 200。 */
  retryDelayMs?: number
  /** 可注入的 sleep（测试用于 0 延迟并记录退避）；默认 setTimeout。 */
  sleep?: (ms: number) => Promise<void>
  signal?: AbortSignal
  /** 可选：透传给 ModelRequest.maxOutputTokens。 */
  maxOutputTokens?: number
}

export interface AgentTurnResult {
  status: 'completed' | 'waiting' | 'failed' | 'cancelled'
  /** completed 且由 terminate 工具结束时为 'tool_terminate'；waiting 时为 'approval' | 'interaction'；失败时为可读原因。 */
  reason?: string
  errorCode?: string
  /** completed 时的最终正文（最后一个成功 assistant 消息的 content）；其他状态通常为空。 */
  finalText?: string
  /** 实际发起的模型请求次数（重试也计入；恢复执行工具不计）。 */
  steps: number
}
