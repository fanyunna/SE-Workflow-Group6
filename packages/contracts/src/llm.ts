import type { AgentRole, Phase } from './domain/status.js'

/** 统一模型请求与流事件；协议差异只存在于 llm 适配器内。 */

export type ModelProtocol = 'chat_completions' | 'responses'

export interface ModelRoute {
  providerId: string
  modelId: string
  protocol: ModelProtocol
  baseUrl: string
  credentialRef?: string
  /** 服务端已解析的密钥，只透传给适配器，不进入日志、事件或浏览器。 */
  apiKey?: string
  thinking?: boolean
  effort?: 'low' | 'medium' | 'high' | 'max'
  timeoutSec?: number
}

export interface ModelToolCall {
  callId: string
  name: string
  arguments: string
}

export interface ModelMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  toolCalls?: ModelToolCall[]
  toolCallId?: string
  name?: string
  isError?: boolean
  /**
   * 协议私有回传字段（如 DeepSeek 的 reasoning_content）。只在同一会话、同一适配器内回传，
   * 不进入公开事件、共享群聊或通用日志。
   */
  private?: Record<string, unknown>
}

export interface ToolDef {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface ModelRequestMeta {
  runId: string
  agentId: string
  sessionId: string
  role: AgentRole
  phase: Phase
  nodeId?: string
  attemptId?: string
  requestId: string
}

export interface ModelRequest {
  meta: ModelRequestMeta
  route: ModelRoute
  messages: ModelMessage[]
  tools: ToolDef[]
  maxOutputTokens?: number
  stream: boolean
}

export interface ModelUsage {
  inputTokens: number
  outputTokens: number
  cachedTokens?: number | null
}

export type ModelFinishReason = 'stop' | 'tool_calls' | 'length' | 'content_filter' | 'error'

export type ModelStreamEvent =
  | { type: 'text.delta'; text: string }
  | { type: 'reasoning.delta'; text: string }
  | { type: 'tool_call.start'; index: number; callId: string; name: string }
  | { type: 'tool_call.delta'; index: number; callId?: string; argumentsDelta: string }
  | { type: 'tool_call.done'; index: number; callId: string; name: string; arguments: string }
  | { type: 'usage'; usage: ModelUsage }
  | { type: 'done'; finishReason: ModelFinishReason; responseId?: string }
  | {
      type: 'error'
      error: {
        code: string
        message: string
        retryable: boolean
        status?: number
      }
    }

export interface LlmAdapter {
  readonly protocol?: string
  stream(request: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelStreamEvent>
}

export type CredentialResolver = (ref: string) => Promise<string | undefined> | string | undefined

export interface ProviderConfig {
  providerId: string
  name: string
  baseUrl: string
  protocol: ModelProtocol
  credentialRef: string
  timeoutSec?: number
  enabled?: boolean
}

export interface ModelConfig {
  modelId: string
  providerId: string
  window: number
  maxOutput: number
  thinking: boolean
  effort: 'low' | 'medium' | 'high' | 'max'
  tools: boolean
  images: boolean
  cacheUsage: boolean
}
