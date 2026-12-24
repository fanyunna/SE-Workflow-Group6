import type {
  AgentRole,
  LlmAdapter,
  ModelMessage,
  ModelRequest,
  ModelRequestMeta,
  ModelStreamEvent,
  ModelUsage,
  Phase,
  ToolDef,
} from '@se-workflow/contracts'

/**
 * 确定性的模型适配器替身，供单元/集成/恢复测试回放脚本。
 *
 * 匹配规则：
 * - 按 steps 数组顺序取「第一条未耗尽且 when 满足」的 step；
 * - when.role / agentId / phase 来自 request.meta；index 为第几次请求（从 0 开始，含失败尝试）；
 *   includes 先看最后一条 user/system 消息，再看全部消息文本（含工具调用名/参数/工具结果）；
 *   lastToolName 看末尾消息：必须是 role='tool'，取其 name（缺省时回查前一条 assistant 的对应调用）；
 * - times 默认 1：正常响应的可服务次数；耗尽后跳过该 step；
 * - fail：先按顺序消耗失败脚本（每个 fail 的 times 默认 1，**不计入正常响应次数**），
 *   先发 afterText 文本（text.delta）再发 error 事件；失败脚本耗尽后才开始消耗正常响应。
 *   因此 `{fail: {code:'MODEL_RATE_LIMITED', retryable:true, times:2}, response:{text:'成功'}}`
 *   表示前两次请求失败、第三次成功。
 * - 无匹配 step：有 fallback 则用 fallback（可给 FakeResponse 或 FakeStep，无限复用）；
 *   否则产出 error 事件 {code:'FAKE_SCRIPT_EXHAUSTED', retryable:false}，message 含 role/phase/最近消息摘要。
 * - 正常响应：text 按字符串或数组分块 yield text.delta；reasoning（可选扩展）按块 yield reasoning.delta；
 *   toolCalls 依次 yield tool_call.start / 拆两段的 tool_call.delta / tool_call.done；
 *   最后在提供了 usage 时 yield usage，再 yield done。
 * - signal 中止：直接 return（不 yield 事件）；core 以 signal.aborted 判定 cancelled。
 */

export interface FakeWhen {
  role?: AgentRole | AgentRole[]
  agentId?: string | string[]
  phase?: Phase | Phase[]
  includes?: string
  lastToolName?: string
  /** 第几次请求（从 0 开始；重试与失败尝试都算一次请求）。 */
  index?: number
}

export interface FakeFailure {
  /** 先发出的正文片段（text.delta），随后发 error 事件。 */
  afterText?: string
  /** 错误码；缺省 'MODEL_UNAVAILABLE'。 */
  code?: string
  /** 错误消息；缺省 `模拟模型失败：<code>`。 */
  message?: string
  /** 是否可重试；缺省按 code 推断（UNAVAILABLE/RATE_LIMITED/STREAM_INCOMPLETE/TRUNCATED 为 true）。 */
  retryable?: boolean
  /** 错误状态码；缺省按 code 推断（429/401/400/503）。 */
  status?: number
  /** 该失败条目可重复次数；缺省 1。 */
  times?: number
}

export interface FakeToolCallSpec {
  name: string
  /** 对象会 JSON.stringify；字符串原样使用；空串归一为 '{}'。 */
  arguments: Record<string, unknown> | string
  /** 缺省生成 `call_<请求序号>_<调用序号>`。 */
  id?: string
}

export interface FakeUsageSpec {
  inputTokens?: number
  outputTokens?: number
  cachedTokens?: number | null
}

export interface FakeResponse {
  /** 字符串 → 单个 text.delta；数组 → 逐个 text.delta（模拟分块）。 */
  text?: string | string[]
  /** 可选扩展（不属于 lead 原始类型）：推理增量，仅用于验证 core 不把推理放入公开事件。 */
  reasoning?: string | string[]
  toolCalls?: FakeToolCallSpec[]
  /** 未提供则不发 usage 事件（用于测试“无用量”场景）。 */
  usage?: FakeUsageSpec
  /** 缺省：有 toolCalls 时为 tool_calls，否则 stop。length/content_filter 时不发工具调用。 */
  finishReason?: 'stop' | 'tool_calls' | 'length' | 'content_filter'
}

export interface FakeStep {
  id?: string
  when?: FakeWhen
  /** 正常响应次数；默认 1；耗尽后跳过该 step。fail 的消耗不计入此计数。 */
  times?: number
  /** 正常响应；只提供 fail 时可省略（此时该 step 仅服务 fail.times 次）。 */
  response?: FakeResponse
  fail?: FakeFailure | FakeFailure[]
}

export type FakeFallback = FakeResponse | FakeStep

export interface FakeLlmAdapterOptions {
  steps: FakeStep[]
  /** 脚本无匹配时的兜底响应；缺省产出 FAKE_SCRIPT_EXHAUSTED 错误。 */
  fallback?: FakeFallback
}

/** 每次模型请求的记录（供断言 meta、消息数、最后一条内容等）。 */
export interface FakeRequestRecord {
  /** 第几次请求（从 0 开始）。 */
  index: number
  requestId: string
  meta: ModelRequestMeta
  /** 本次请求的完整消息快照（浅拷贝消息与 toolCalls，防止后续修改影响断言）。 */
  messages: ModelMessage[]
  messageCount: number
  /** 最后一条消息的正文；无消息时为空串。 */
  lastContent: string
  lastMessage: ModelMessage | null
  /** 最后一条 user 消息的正文；没有时为空串。 */
  lastUserContent: string
  /** 末尾 tool 消息的 name（缺失时回查 assistant 调用）；没有末尾 tool 消息时为 undefined。 */
  lastToolName: string | undefined
  toolNames: string[]
  tools: ToolDef[]
  stream: boolean
  maxOutputTokens: number | undefined
  matchedStepId: string | undefined
  matchedStepIndex: number | undefined
}

const DEFAULT_RETRYABLE_CODES = new Set([
  'MODEL_UNAVAILABLE',
  'MODEL_RATE_LIMITED',
  'MODEL_STREAM_INCOMPLETE',
  'MODEL_TRUNCATED',
  'MODEL_TIMEOUT',
])

const DEFAULT_STATUS_BY_CODE: Record<string, number> = {
  MODEL_RATE_LIMITED: 429,
  MODEL_AUTH: 401,
  MODEL_OVERFLOW: 400,
  MODEL_UNAVAILABLE: 503,
}

function cloneMessage(message: ModelMessage): ModelMessage {
  return {
    ...message,
    ...(message.toolCalls !== undefined ? { toolCalls: message.toolCalls.map((call) => ({ ...call })) } : {}),
    ...(message.private !== undefined ? { private: { ...message.private } } : {}),
  }
}

function messageMatchText(message: ModelMessage): string {
  const parts: string[] = [message.content ?? '']
  if (message.name !== undefined) parts.push(message.name)
  if (message.toolCallId !== undefined) parts.push(message.toolCallId)
  for (const call of message.toolCalls ?? []) parts.push(call.name, call.callId, call.arguments)
  return parts.join('\n')
}

function matchesOneOrMany<T>(expected: T | T[], actual: T): boolean {
  return Array.isArray(expected) ? expected.includes(actual) : expected === actual
}

function requestIncludes(request: ModelRequest, needle: string): boolean {
  // 先看最后一条 user/system 消息（包含本轮注入）
  for (let index = request.messages.length - 1; index >= 0; index -= 1) {
    const message = request.messages[index]
    if (message.role === 'user' || message.role === 'system') {
      if (messageMatchText(message).includes(needle)) return true
      break
    }
  }
  // 再看全部消息文本（含工具调用名/参数、工具结果）
  return request.messages.some((message) => messageMatchText(message).includes(needle))
}

/** 末尾 tool 消息的 name；缺失时回查前一条 assistant 中对应 callId 的调用名。 */
export function trailingToolName(messages: readonly ModelMessage[]): string | undefined {
  const last = messages[messages.length - 1]
  if (last === undefined || last.role !== 'tool') return undefined
  if (last.name !== undefined && last.name !== '') return last.name
  for (let index = messages.length - 2; index >= 0; index -= 1) {
    const message = messages[index]
    if (message.role === 'tool') continue
    if (message.role === 'assistant') {
      const call = (message.toolCalls ?? []).find((item) => item.callId === last.toolCallId)
      return call?.name
    }
    break
  }
  return undefined
}

function matchesWhen(when: FakeWhen | undefined, request: ModelRequest, requestIndex: number): boolean {
  if (when === undefined) return true
  const meta = request.meta
  if (when.role !== undefined && !matchesOneOrMany(when.role, meta.role)) return false
  if (when.agentId !== undefined && !matchesOneOrMany(when.agentId, meta.agentId)) return false
  if (when.phase !== undefined && !matchesOneOrMany(when.phase, meta.phase)) return false
  if (when.index !== undefined && when.index !== requestIndex) return false
  if (when.includes !== undefined && !requestIncludes(request, when.includes)) return false
  if (when.lastToolName !== undefined && trailingToolName(request.messages) !== when.lastToolName) return false
  return true
}

function toFailures(fail: FakeFailure | FakeFailure[] | undefined): FakeFailure[] {
  if (fail === undefined) return []
  return Array.isArray(fail) ? fail : [fail]
}

function normalizeFallback(fallback: FakeFallback | undefined): FakeStep | undefined {
  if (fallback === undefined) return undefined
  const record = fallback as unknown as Record<string, unknown>
  if ('response' in record || 'fail' in record || 'when' in record || 'times' in record || 'id' in record) {
    return fallback as FakeStep
  }
  return { response: fallback as FakeResponse }
}

function toTextChunks(text: string | string[] | undefined): string[] {
  if (text === undefined) return []
  if (typeof text === 'string') return text.length === 0 ? [] : [text]
  return text.filter((chunk) => chunk.length > 0)
}

function defaultStatusFor(code: string): number | undefined {
  return DEFAULT_STATUS_BY_CODE[code]
}

function describeRequest(request: ModelRequest): string {
  const meta = request.meta
  const last = request.messages[request.messages.length - 1]
  const lastText = last !== undefined ? `${last.role}「${(last.content ?? '').replace(/\s+/g, ' ').slice(0, 120)}」` : '（无消息）'
  const toolNames = (request.tools ?? []).map((tool) => tool.name).join(',')
  return (
    `role=${meta.role} phase=${meta.phase} agentId=${meta.agentId} sessionId=${meta.sessionId} ` +
    `requestId=${meta.requestId} 消息数=${request.messages.length} 最后消息=${lastText}` +
    (toolNames !== '' ? ` 工具=[${toolNames}]` : '')
  )
}

function buildRecord(
  index: number,
  request: ModelRequest,
  matched: { step: FakeStep; stepIndex: number } | undefined,
): FakeRequestRecord {
  const messages = request.messages.map(cloneMessage)
  const lastMessage = messages.length > 0 ? messages[messages.length - 1] : null
  let lastUserContent = ''
  for (let cursor = messages.length - 1; cursor >= 0; cursor -= 1) {
    if (messages[cursor].role === 'user') {
      lastUserContent = messages[cursor].content
      break
    }
  }
  return {
    index,
    requestId: request.meta.requestId,
    meta: { ...request.meta },
    messages,
    messageCount: messages.length,
    lastContent: lastMessage?.content ?? '',
    lastMessage,
    lastUserContent,
    lastToolName: trailingToolName(messages),
    toolNames: (request.tools ?? []).map((tool) => tool.name),
    tools: [...(request.tools ?? [])],
    stream: request.stream,
    maxOutputTokens: request.maxOutputTokens,
    matchedStepId: matched?.step.id,
    matchedStepIndex: matched?.stepIndex,
  }
}

export class FakeLlmAdapter implements LlmAdapter {
  readonly protocol = 'fake'
  /** 按请求顺序记录（含失败/耗尽/兜底的请求），供断言。reset() 会清空。 */
  readonly requests: FakeRequestRecord[] = []

  private readonly steps: FakeStep[]
  private readonly fallback: FakeStep | undefined
  /** 每个 step 剩余的正常响应次数。 */
  private normalRemaining: number[] = []
  /** 每个 step 每个 fail 条目的剩余次数。 */
  private failRemaining: number[][] = []
  private requestCounter = 0

  constructor(options: FakeLlmAdapterOptions) {
    this.steps = options.steps
    this.fallback = normalizeFallback(options.fallback)
    this.reset()
  }

  /** 清空请求记录并重置所有 step 的消耗计数（回到脚本初始状态）。 */
  reset(): void {
    this.requests.length = 0
    this.requestCounter = 0
    this.normalRemaining = this.steps.map((step) => (step.response === undefined ? 0 : Math.max(0, Math.floor(step.times ?? 1))))
    this.failRemaining = this.steps.map((step) => toFailures(step.fail).map((failure) => Math.max(0, Math.floor(failure.times ?? 1))))
  }

  /** 返回当前各 step 是否已耗尽（便于测试排查脚本）。 */
  snapshotRemaining(): Array<{ index: number; id: string | undefined; normal: number; fail: number[] }> {
    return this.steps.map((step, index) => ({
      index,
      id: step.id,
      normal: this.normalRemaining[index] ?? 0,
      fail: [...(this.failRemaining[index] ?? [])],
    }))
  }

  private pickStep(request: ModelRequest, requestIndex: number): { step: FakeStep; stepIndex: number } | undefined {
    for (let index = 0; index < this.steps.length; index += 1) {
      const normal = this.normalRemaining[index] ?? 0
      const fails = this.failRemaining[index] ?? []
      const failTotal = fails.reduce((sum, count) => sum + count, 0)
      if (normal + failTotal <= 0) continue
      if (!matchesWhen(this.steps[index].when, request, requestIndex)) continue
      return { step: this.steps[index], stepIndex: index }
    }
    return undefined
  }

  async *stream(request: ModelRequest, signal?: AbortSignal): AsyncGenerator<ModelStreamEvent> {
    if (signal?.aborted) return
    const index = this.requestCounter
    this.requestCounter += 1
    const matched = this.pickStep(request, index)
    this.requests.push(buildRecord(index, request, matched))

    if (matched === undefined) {
      if (this.fallback !== undefined) {
        if (this.fallback.response !== undefined) {
          yield* this.emitResponse(this.fallback.response, index, signal)
          return
        }
        const failures = toFailures(this.fallback.fail)
        if (failures.length > 0) {
          yield* this.emitFailure(failures[0], signal)
          return
        }
        yield* this.emitResponse({}, index, signal)
        return
      }
      yield {
        type: 'error',
        error: {
          code: 'FAKE_SCRIPT_EXHAUSTED',
          message: `FakeLlmAdapter 脚本已耗尽：没有未耗尽且 when 匹配的 step。${describeRequest(request)}`,
          retryable: false,
        },
      }
      return
    }

    const failures = toFailures(matched.step.fail)
    const failCounters = this.failRemaining[matched.stepIndex] ?? []
    const failIndex = failCounters.findIndex((count) => count > 0)
    if (failIndex >= 0) {
      failCounters[failIndex] -= 1
      this.failRemaining[matched.stepIndex] = failCounters
      yield* this.emitFailure(failures[failIndex], signal)
      return
    }

    this.normalRemaining[matched.stepIndex] = Math.max(0, (this.normalRemaining[matched.stepIndex] ?? 0) - 1)
    yield* this.emitResponse(matched.step.response ?? {}, index, signal)
  }

  private async *emitFailure(failure: FakeFailure, signal?: AbortSignal): AsyncGenerator<ModelStreamEvent> {
    if (signal?.aborted) return
    if (typeof failure.afterText === 'string' && failure.afterText.length > 0) {
      yield { type: 'text.delta', text: failure.afterText }
      if (signal?.aborted) return
    }
    const code = failure.code ?? 'MODEL_UNAVAILABLE'
    const retryable = failure.retryable ?? DEFAULT_RETRYABLE_CODES.has(code)
    const status = failure.status ?? defaultStatusFor(code)
    yield {
      type: 'error',
      error: {
        code,
        message: failure.message ?? `模拟模型失败：${code}`,
        retryable,
        ...(status !== undefined ? { status } : {}),
      },
    }
  }

  private async *emitResponse(
    response: FakeResponse,
    requestIndex: number,
    signal?: AbortSignal,
  ): AsyncGenerator<ModelStreamEvent> {
    const toolSpecs = response.toolCalls ?? []
    const finishReason = response.finishReason ?? (toolSpecs.length > 0 ? 'tool_calls' : 'stop')
    const terminalWithoutTools = finishReason === 'length' || finishReason === 'content_filter'

    for (const chunk of toTextChunks(response.text)) {
      if (signal?.aborted) return
      yield { type: 'text.delta', text: chunk }
    }
    for (const chunk of toTextChunks(response.reasoning)) {
      if (signal?.aborted) return
      yield { type: 'reasoning.delta', text: chunk }
    }

    // 截断/内容过滤时工具调用不完整，不发出 start/done（core 不执行）
    if (!terminalWithoutTools) {
      for (let callIndex = 0; callIndex < toolSpecs.length; callIndex += 1) {
        const spec = toolSpecs[callIndex]
        const callId = spec.id ?? `call_${requestIndex}_${callIndex}`
        const rawArguments = typeof spec.arguments === 'string' ? spec.arguments : JSON.stringify(spec.arguments ?? {})
        const argsText = rawArguments.trim() === '' ? '{}' : rawArguments
        if (signal?.aborted) return
        yield { type: 'tool_call.start', index: callIndex, callId, name: spec.name }
        // 参数拆两段（长度 ≥ 2 时）模拟流式分片；core 按 done 的完整参数为准
        const middle = Math.ceil(argsText.length / 2)
        const pieces = argsText.length >= 2 ? [argsText.slice(0, middle), argsText.slice(middle)] : [argsText]
        for (const piece of pieces) {
          if (signal?.aborted) return
          if (piece === '') continue
          yield { type: 'tool_call.delta', index: callIndex, callId, argumentsDelta: piece }
        }
        if (signal?.aborted) return
        yield { type: 'tool_call.done', index: callIndex, callId, name: spec.name, arguments: argsText }
      }
    }

    if (response.usage !== undefined) {
      if (signal?.aborted) return
      const usage: ModelUsage = {
        inputTokens: response.usage.inputTokens ?? 0,
        outputTokens: response.usage.outputTokens ?? 0,
        ...(response.usage.cachedTokens !== undefined ? { cachedTokens: response.usage.cachedTokens } : {}),
      }
      yield { type: 'usage', usage }
    }
    if (signal?.aborted) return
    yield { type: 'done', finishReason }
  }
}

export interface FakeProvider {
  adapter: FakeLlmAdapter
  steps: FakeStep[]
  /** 与 adapter.requests 同一个数组引用。 */
  requests: FakeRequestRecord[]
  reset(): void
}

/** 便捷构造：返回 { adapter, steps, requests, reset }。 */
export function createFakeProvider(steps: FakeStep[], fallback?: FakeFallback): FakeProvider {
  const adapter = new FakeLlmAdapter({ steps, ...(fallback !== undefined ? { fallback } : {}) })
  return {
    adapter,
    steps,
    requests: adapter.requests,
    reset: () => adapter.reset(),
  }
}
