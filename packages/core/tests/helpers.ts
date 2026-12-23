import type {
  LlmAdapter,
  ModelMessage,
  ModelRequest,
  ModelRequestMeta,
  ModelRoute,
  ModelStreamEvent,
  ModelUsage,
  ToolDef,
  ToolResult,
} from '@se-workflow/contracts'
import {
  runAgentTurn,
  type AgentTurnHooks,
  type AgentTurnInput,
  type AgentTurnResult,
  type ExistingToolResult,
  type ToolOutcome,
} from '@se-workflow/core'
import { FakeLlmAdapter, type FakeStep } from '@se-workflow/test-support'

export const TEST_ROUTE: ModelRoute = {
  providerId: 'deepseek',
  modelId: 'deepseek-flash',
  protocol: 'chat_completions',
  baseUrl: 'http://127.0.0.1:1',
  apiKey: 'sk-test-core-0123456789',
  thinking: true,
  effort: 'high',
}

export const TEST_META: ModelRequestMeta = {
  runId: 'run-1',
  agentId: 'agent-1',
  sessionId: 'session-1',
  role: 'host',
  phase: 'clarify',
  requestId: 'placeholder',
}

export const READ_TOOL: ToolDef = {
  name: 'read',
  description: '读取工作区文件',
  parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
}

export const DEFAULT_MESSAGES: ModelMessage[] = [
  { role: 'system', content: '你是主持人' },
  { role: 'user', content: '做个预约系统' },
]

export interface EmittedEvent {
  kind: string
  payload: Record<string, unknown>
}

export interface SavedAssistant {
  messageId: string
  content: string
  complete: boolean
  toolCalls: Array<{ callId: string; name: string; arguments: string }>
  private?: Record<string, unknown>
  errorCode?: string
}

export interface SavedToolResult {
  callId: string
  name: string
  content: string
  isError: boolean
  toolCallId?: string
}

export interface HarnessOptions {
  steps?: FakeStep[]
  llm?: LlmAdapter
  messages?: ModelMessage[]
  tools?: ToolDef[]
  maxSteps?: number
  maxRetries?: number
  retryDelayMs?: number
  /** 自定义 sleep 行为；harness 会先记录 ms 再调用它（缺省立即返回，不真实等待）。 */
  sleep?: (ms: number) => Promise<void> | void
  signal?: AbortSignal
  maxOutputTokens?: number
  executor?: (call: { callId: string; name: string; arguments: string }) => Promise<ToolOutcome>
  findExisting?: (
    callId: string,
  ) => ExistingToolResult | ToolResult | undefined | Promise<ExistingToolResult | ToolResult | undefined>
  hooksOverrides?: Partial<AgentTurnHooks>
  /** 在默认 emit 记录之后调用（可用于在收到某类事件时中止 signal 等）。 */
  onEmit?: (event: EmittedEvent) => void | Promise<void>
  route?: Partial<ModelRoute>
  meta?: Partial<ModelRequestMeta>
}

export interface Harness {
  adapter: FakeLlmAdapter | undefined
  llm: LlmAdapter
  emitted: EmittedEvent[]
  assistantMessages: SavedAssistant[]
  toolResults: SavedToolResult[]
  usages: Array<{ usage: ModelUsage; requestId: string }>
  sleepCalls: number[]
  executed: Array<{ callId: string; name: string; arguments: string }>
  findExistingCalls: string[]
  input: AgentTurnInput
  run(): Promise<AgentTurnResult>
}

export function makeHarness(options: HarnessOptions = {}): Harness {
  const emitted: EmittedEvent[] = []
  const assistantMessages: SavedAssistant[] = []
  const toolResults: SavedToolResult[] = []
  const usages: Array<{ usage: ModelUsage; requestId: string }> = []
  const sleepCalls: number[] = []
  const executed: Array<{ callId: string; name: string; arguments: string }> = []
  const findExistingCalls: string[] = []

  const adapter = options.llm === undefined ? new FakeLlmAdapter({ steps: options.steps ?? [] }) : undefined
  const llm: LlmAdapter = options.llm ?? (adapter as FakeLlmAdapter)

  let messageCounter = 0
  const hooks: AgentTurnHooks = {
    nextMessageId: () => {
      messageCounter += 1
      return `msg-${messageCounter}`
    },
    saveAssistantMessage: async (msg) => {
      assistantMessages.push({
        messageId: msg.messageId,
        content: msg.content,
        complete: msg.complete,
        toolCalls: msg.toolCalls.map((call) => ({ ...call })),
        ...(msg.private !== undefined ? { private: { ...msg.private } } : {}),
        ...(msg.errorCode !== undefined ? { errorCode: msg.errorCode } : {}),
      })
    },
    saveToolResult: async (msg) => {
      toolResults.push({ ...msg })
    },
    recordUsage: async (usage, requestId) => {
      usages.push({ usage: { ...usage }, requestId })
    },
    emit: async (event) => {
      const record = { kind: event.kind, payload: { ...event.payload } }
      emitted.push(record)
      if (options.onEmit !== undefined) await options.onEmit(record)
    },
    ...(options.findExisting !== undefined
      ? {
          findExistingToolResult: async (callId: string) => {
            findExistingCalls.push(callId)
            return await options.findExisting?.(callId)
          },
        }
      : {}),
    ...options.hooksOverrides,
  }

  const executorImpl =
    options.executor ?? (async () => ({ status: 'result' as const, result: { ok: true, summary: '完成' } as ToolResult }))
  const toolExecutor = async (call: { callId: string; name: string; arguments: string }): Promise<ToolOutcome> => {
    executed.push({ ...call })
    return await executorImpl(call)
  }

  const sleep = async (ms: number): Promise<void> => {
    sleepCalls.push(ms)
    if (options.sleep !== undefined) await options.sleep(ms)
  }

  const input: AgentTurnInput = {
    meta: { ...TEST_META, ...options.meta },
    route: { ...TEST_ROUTE, ...options.route },
    llm,
    tools: options.tools ?? [READ_TOOL],
    messages: options.messages ?? DEFAULT_MESSAGES,
    toolExecutor,
    hooks,
    ...(options.maxSteps !== undefined ? { maxSteps: options.maxSteps } : {}),
    ...(options.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
    ...(options.retryDelayMs !== undefined ? { retryDelayMs: options.retryDelayMs } : {}),
    sleep,
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
    ...(options.maxOutputTokens !== undefined ? { maxOutputTokens: options.maxOutputTokens } : {}),
  }

  return {
    adapter,
    llm,
    emitted,
    assistantMessages,
    toolResults,
    usages,
    sleepCalls,
    executed,
    findExistingCalls,
    input,
    run: () => runAgentTurn(input),
  }
}

export function eventsOfKind(emitted: EmittedEvent[], kind: string): Array<Record<string, unknown>> {
  return emitted.filter((event) => event.kind === kind).map((event) => event.payload)
}

export function messageDeltas(harness: Harness, messageId?: string): Array<Record<string, unknown>> {
  return eventsOfKind(harness.emitted, 'message.delta').filter(
    (payload) => messageId === undefined || payload.messageId === messageId,
  )
}

export function textOfDeltas(harness: Harness, messageId?: string): string {
  return messageDeltas(harness, messageId)
    .map((payload) => String(payload.delta ?? ''))
    .join('')
}

/** 由脚本函数构造测试专用适配器（可精确控制流事件、缺 done、空 callId、重复 callId 等边界）。 */
export function createScriptedAdapter(
  handler: (request: ModelRequest, index: number) => ModelStreamEvent[] | AsyncIterable<ModelStreamEvent>,
): LlmAdapter & { requests: ModelRequest[] } {
  const requests: ModelRequest[] = []
  return {
    protocol: 'scripted',
    requests,
    async *stream(request, signal) {
      const index = requests.length
      requests.push(request)
      if (signal?.aborted) return
      for await (const event of handler(request, index) as AsyncIterable<ModelStreamEvent>) {
        if (signal?.aborted) return
        yield event
      }
    },
  }
}

/** 构造带未完成工具调用的 assistant 消息（恢复场景）。 */
export function assistantWithCalls(
  calls: Array<{ callId: string; name: string; arguments: string }>,
  content = '',
): ModelMessage {
  return { role: 'assistant', content, toolCalls: calls.map((call) => ({ ...call })) }
}

export function toolResultMessage(
  toolCallId: string,
  content: string,
  name = 'read',
  isError = false,
): ModelMessage {
  return { role: 'tool', content, toolCallId, name, isError }
}
