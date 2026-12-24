import { effectiveEffort, isDeepSeek } from '@se-workflow/contracts'
import type {
  LlmAdapter,
  ModelFinishReason,
  ModelMessage,
  ModelRequest,
  ModelStreamEvent,
  ModelUsage,
  ToolDef,
} from '@se-workflow/contracts'
import { resolveRouteApiKey } from './credentials.js'
import { LLM_ERROR_CODES, classifyProviderError, errorEvent } from './errors.js'
import { defaultFetch, openWire, type AdapterOptions, type FetchLike } from './transport.js'
import { joinRouteUrl, validateRouteUrl } from './url.js'
import { asArray, asNumber, asRecord, asString, fallbackCallId, readPrivateReasoning } from './value.js'

/**
 * Chat Completions 适配器（DeepSeek / OpenAI 兼容）。
 *
 * 协议映射（docs/reference/providers.md「双协议映射」）：
 * - 上下文：messages 与 system 消息（system 保留在 messages 中）；
 * - 思考参数：route.thinking=true 时发送 `thinking: {type:'enabled'}` 与 `reasoning_effort`；
 * - 工具定义：`tools[].function.{name,description,parameters}`；
 * - 正文增量：`choices[].delta.content`；推理增量：`choices[].delta.reasoning_content`；
 * - 调用拼接：按 choice、index、id 累积 `choices[].delta.tool_calls[].function.arguments`；
 * - 工具回传：`role:'tool'` + `tool_call_id`；DeepSeek 带工具时回传历史 assistant 的
 *   `private.reasoningContent` 为 `reasoning_content`；
 * - 结束：解析 finish_reason、usage 与 `[DONE]`。
 *
 * 适配器只产出归一化流事件；正文不包 JSON、不拼包装，reasoning.delta 只给 core 收集，
 * 不进入任何公开事件。密钥绝不进入日志、错误消息或事件。
 */


// ── 请求体类型 ────────────────────────────────────────────────────────────────

export interface ChatToolCallPayload {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export interface ChatSystemMessage {
  role: 'system'
  content: string
}

export interface ChatUserMessage {
  role: 'user'
  content: string
}

export interface ChatAssistantMessage {
  role: 'assistant'
  content: string
  tool_calls?: ChatToolCallPayload[]
  /** DeepSeek 思考模式：历史 assistant 的推理内容原样回传（仅随保留的调用组）。 */
  reasoning_content?: string
}

export interface ChatToolMessage {
  role: 'tool'
  content: string
  tool_call_id: string
}

export type ChatMessage = ChatSystemMessage | ChatUserMessage | ChatAssistantMessage | ChatToolMessage

export interface ChatToolPayload {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

export interface ChatRequestBody {
  model: string
  messages: ChatMessage[]
  stream: boolean
  stream_options?: { include_usage: true }
  tools?: ChatToolPayload[]
  max_tokens?: number
  thinking?: { type: 'enabled' | 'disabled' }
  reasoning_effort?: 'low' | 'medium' | 'high' | 'max'
}

/** 把统一的 ModelMessage 映射成 Chat Completions 消息（不修改入参）。 */
export function toChatMessage(message: ModelMessage, includeReasoning = Boolean(message.toolCalls?.length)): ChatMessage {
  switch (message.role) {
    case 'system':
      return { role: 'system', content: message.content }
    case 'user':
      return { role: 'user', content: message.content }
    case 'assistant': {
      const out: ChatAssistantMessage = { role: 'assistant', content: message.content ?? '' }
      const calls = message.toolCalls ?? []
      if (calls.length > 0) {
        out.tool_calls = calls.map((call) => ({
          id: call.callId,
          type: 'function' as const,
          function: { name: call.name, arguments: call.arguments },
        }))
      }
      if (includeReasoning) {
        const reasoning = readPrivateReasoning(message.private)
        if (reasoning !== undefined) out.reasoning_content = reasoning
      }
      return out
    }
    case 'tool':
      return {
        role: 'tool',
        content: message.content,
        tool_call_id: message.toolCallId ?? '',
      }
  }
}

/** 构造 Chat Completions 请求体（导出供单测与审计；不包含鉴权头）。 */
export function buildChatRequestBody(request: ModelRequest): ChatRequestBody {
  const route = request.route
  const stream = request.stream !== false
  const deepSeek = isDeepSeek(route)
  const body: ChatRequestBody = {
    model: route.modelId,
    messages: request.messages.map(message =>
      toChatMessage(message, deepSeek ? request.tools.length > 0 : undefined),
    ),
    stream,
  }
  if (stream) body.stream_options = { include_usage: true }
  if (request.tools.length > 0) body.tools = request.tools.map(toChatTool)
  if (request.maxOutputTokens !== undefined) body.max_tokens = request.maxOutputTokens
  if (route.thinking === true) {
    body.thinking = { type: 'enabled' }
    body.reasoning_effort = effectiveEffort(route, route.effort)
  } else if (deepSeek && route.thinking === false) {
    body.thinking = { type: 'disabled' }
  }
  return body
}

function toChatTool(tool: ToolDef): ChatToolPayload {
  return {
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }
}

// ── 响应解析状态 ──────────────────────────────────────────────────────────────

interface ToolAccumulator {
  index: number
  callId: string
  name: string
  arguments: string
  started: boolean
  /** 在 name 到达前先到的参数片段，start 发出后按序补发。 */
  pendingArgs: string[]
}

interface ChatState {
  responseId?: string
  finishReason?: ModelFinishReason
  rawFinishReason?: string
  usage?: ModelUsage
  toolCalls: Map<number, ToolAccumulator>
  toolCallsById: Map<string, ToolAccumulator>
  /** 选中消费的 choice 下标；默认 0，兼容极少数从其他下标返回的服务。 */
  choiceIndex?: number
  /** 已收到 finish_reason：后续重复结束事件只处理一次。 */
  finished: boolean
}

function createChatState(): ChatState {
  return {
    responseId: undefined,
    finishReason: undefined,
    rawFinishReason: undefined,
    usage: undefined,
    toolCalls: new Map(),
    toolCallsById: new Map(),
    choiceIndex: undefined,
    finished: false,
  }
}

function getOrCreateAccumulator(state: ChatState, index: number, id: string | undefined): ToolAccumulator {
  let acc = state.toolCalls.get(index)
  if (!acc) {
    if (id !== undefined && id !== '') acc = state.toolCallsById.get(id)
    if (!acc) {
      acc = { index, callId: id ?? '', name: '', arguments: '', started: false, pendingArgs: [] }
      state.toolCalls.set(index, acc)
    }
  }
  if (id !== undefined && id !== '') {
    if (acc.callId === '') acc.callId = id
    state.toolCallsById.set(id, acc)
  }
  return acc
}

/** 当 name 已知时发出 tool_call.start 并补发此前缓存的参数片段；返回需要 yield 的事件。 */
function startAccumulatorIfReady(state: ChatState, acc: ToolAccumulator): ModelStreamEvent[] {
  if (acc.started || acc.name === '') return []
  const out: ModelStreamEvent[] = []
  acc.started = true
  if (acc.callId === '') acc.callId = fallbackCallId(acc.index)
  out.push({ type: 'tool_call.start', index: acc.index, callId: acc.callId, name: acc.name })
  for (const pending of acc.pendingArgs) {
    out.push({ type: 'tool_call.delta', index: acc.index, callId: acc.callId, argumentsDelta: pending })
  }
  acc.pendingArgs = []
  return out
}

function mapChatFinishReason(raw: string): ModelFinishReason {
  switch (raw) {
    case 'stop':
      return 'stop'
    case 'tool_calls':
    case 'function_call':
      return 'tool_calls'
    case 'length':
    case 'max_tokens':
      return 'length'
    case 'content_filter':
      return 'content_filter'
    default:
      return 'error'
  }
}

/** 归一化 Chat 用量：DeepSeek 用 prompt_cache_hit_tokens，OpenAI 用 prompt_tokens_details.cached_tokens。 */
export function normalizeChatUsage(rawUsage: unknown): ModelUsage | undefined {
  if (rawUsage === null || rawUsage === undefined) return undefined
  const usage = asRecord(rawUsage)
  if (!usage) return undefined
  const inputTokens = asNumber(usage.prompt_tokens) ?? asNumber(usage.input_tokens) ?? 0
  const outputTokens = asNumber(usage.completion_tokens) ?? asNumber(usage.output_tokens) ?? 0
  let cachedTokens: number | undefined
  const details = asRecord(usage.prompt_tokens_details)
  if (details && typeof details.cached_tokens === 'number' && Number.isFinite(details.cached_tokens)) {
    cachedTokens = details.cached_tokens
  } else if (typeof usage.prompt_cache_hit_tokens === 'number' && Number.isFinite(usage.prompt_cache_hit_tokens)) {
    cachedTokens = usage.prompt_cache_hit_tokens
  } else if (typeof usage.cached_tokens === 'number' && Number.isFinite(usage.cached_tokens)) {
    cachedTokens = usage.cached_tokens
  }
  return {
    inputTokens,
    outputTokens,
    ...(cachedTokens !== undefined ? { cachedTokens } : {}),
  }
}

/** 处理一个 SSE chunk，返回应发出的事件（文本/推理/工具片段）。 */
function applyChatChunk(state: ChatState, payload: unknown): ModelStreamEvent[] {
  const out: ModelStreamEvent[] = []
  const chunk = asRecord(payload)
  if (!chunk) return out
  const id = asString(chunk.id)
  if (id && state.responseId === undefined) state.responseId = id
  const usage = normalizeChatUsage(chunk.usage)
  if (usage) state.usage = usage

  const choices = asArray(chunk.choices)
  if (!choices || choices.length === 0) return out
  if (state.finished) return out // 重复结束事件：只处理一次

  for (const rawChoice of choices) {
    const choice = asRecord(rawChoice)
    if (!choice) continue
    const choiceIndex = asNumber(choice.index) ?? 0
    if (state.choiceIndex === undefined) state.choiceIndex = choiceIndex
    if (choiceIndex !== state.choiceIndex) continue

    const delta = asRecord(choice.delta)
    if (delta) {
      if (typeof delta.content === 'string' && delta.content.length > 0) {
        out.push({ type: 'text.delta', text: delta.content })
      }
      const reasoning =
        typeof delta.reasoning_content === 'string'
          ? delta.reasoning_content
          : typeof delta.reasoning === 'string'
            ? delta.reasoning
            : undefined
      if (reasoning !== undefined && reasoning.length > 0) {
        out.push({ type: 'reasoning.delta', text: reasoning })
      }
      const toolDeltas = asArray(delta.tool_calls)
      if (toolDeltas) {
        toolDeltas.forEach((rawToolCall, position) => {
          const toolCall = asRecord(rawToolCall)
          if (!toolCall) return
          const index = asNumber(toolCall.index) ?? position
          const callId = asString(toolCall.id)
          const fn = asRecord(toolCall.function)
          const name = fn ? asString(fn.name) : undefined
          const argsDelta = fn ? asString(fn.arguments) : undefined
          const acc = getOrCreateAccumulator(state, index, callId)
          if (name !== undefined && name !== '' && acc.name === '') acc.name = name
          out.push(...startAccumulatorIfReady(state, acc))
          if (argsDelta !== undefined && argsDelta.length > 0) {
            acc.arguments += argsDelta
            if (acc.started) {
              out.push({ type: 'tool_call.delta', index: acc.index, callId: acc.callId, argumentsDelta: argsDelta })
            } else {
              acc.pendingArgs.push(argsDelta)
            }
          }
        })
      }
    }

    const rawFinish = asString(choice.finish_reason)
    if (rawFinish !== undefined && rawFinish !== '' && !state.finished) {
      state.rawFinishReason = rawFinish
      state.finishReason = mapChatFinishReason(rawFinish)
      state.finished = true
    }
  }
  return out
}

/** 结束原因与校验都通过后，输出工具 done、usage 与 done。 */
function finalizeChat(state: ChatState): ModelStreamEvent[] {
  const out: ModelStreamEvent[] = []
  if (state.finishReason === undefined) {
    // 缺失结束原因（连接断开、未收到 finish_reason 或 [DONE] 后仍无结束原因）：按可重试的断流处理
    out.push(
      errorEvent({
        code: LLM_ERROR_CODES.STREAM_INCOMPLETE,
        message: '模型流提前结束：缺少结束原因（finish_reason）',
        retryable: true,
      }),
    )
    return out
  }

  if (state.finishReason === 'length' || state.finishReason === 'content_filter' || state.finishReason === 'error') {
    // 截断/过滤/错误结束：不补 tool_call.done，避免把未闭合调用当完整调用执行
    if (state.usage) out.push({ type: 'usage', usage: state.usage })
    out.push({
      type: 'done',
      finishReason: state.finishReason,
      ...(state.responseId !== undefined ? { responseId: state.responseId } : {}),
    })
    return out
  }

  const accumulators = [...state.toolCalls.values()].sort((a, b) => a.index - b.index)
  const closed: Array<{ index: number; callId: string; name: string; arguments: string }> = []
  for (const acc of accumulators) {
    const name = acc.name.trim()
    if (name === '') {
      out.push(
        errorEvent({
          code: LLM_ERROR_CODES.INVALID_RESPONSE,
          message: `工具调用缺少名称（index=${acc.index}），未输出完整调用`,
          retryable: false,
        }),
      )
      return out
    }
    const callId = acc.callId !== '' ? acc.callId : fallbackCallId(acc.index)
    const rawArgs = acc.arguments
    const args = rawArgs.trim() === '' ? '{}' : rawArgs
    try {
      JSON.parse(args)
    } catch {
      out.push(
        errorEvent({
          code: LLM_ERROR_CODES.INVALID_RESPONSE,
          message: `工具调用参数不是合法 JSON（name=${name}，index=${acc.index}），未输出完整调用`,
          retryable: false,
        }),
      )
      return out
    }
    closed.push({ index: acc.index, callId, name, arguments: args })
  }

  if (state.finishReason === 'tool_calls' && closed.length === 0) {
    out.push(
      errorEvent({
        code: LLM_ERROR_CODES.INVALID_RESPONSE,
        message: '模型以 tool_calls 结束，但没有收到任何完整工具调用',
        retryable: false,
      }),
    )
    return out
  }

  for (const call of closed) {
    out.push({ type: 'tool_call.done', index: call.index, callId: call.callId, name: call.name, arguments: call.arguments })
  }
  if (state.usage) out.push({ type: 'usage', usage: state.usage })
  out.push({
    type: 'done',
    finishReason: closed.length > 0 ? 'tool_calls' : 'stop',
    ...(state.responseId !== undefined ? { responseId: state.responseId } : {}),
  })
  return out
}

/** 非流式 JSON 响应（或流式请求被服务端忽略 stream 时）的映射。 */
function handleChatJson(raw: unknown, state: ChatState, apiKey: string): ModelStreamEvent[] {
  const body = asRecord(raw)
  if (!body) {
    return [errorEvent({ code: LLM_ERROR_CODES.INVALID_RESPONSE, message: '模型响应不是 JSON 对象', retryable: false })]
  }
  if (body.error !== undefined && body.error !== null) {
    return [errorEvent(classifyProviderError(body, { fallbackMessage: '模型返回错误', apiKey }))]
  }
  if (state.responseId === undefined) {
    const id = asString(body.id)
    if (id) state.responseId = id
  }
  const usage = normalizeChatUsage(body.usage)
  if (usage) state.usage = usage

  const choices = asArray(body.choices)
  const choice = choices ? asRecord(choices[0]) : undefined
  if (!choice) {
    return [errorEvent({ code: LLM_ERROR_CODES.INVALID_RESPONSE, message: '模型响应缺少 choices', retryable: false })]
  }
  const message = asRecord(choice.message)
  if (!message) {
    return [errorEvent({ code: LLM_ERROR_CODES.INVALID_RESPONSE, message: '模型响应缺少 message', retryable: false })]
  }

  const out: ModelStreamEvent[] = []
  if (typeof message.content === 'string' && message.content.length > 0) {
    out.push({ type: 'text.delta', text: message.content })
  }
  const reasoning =
    typeof message.reasoning_content === 'string'
      ? message.reasoning_content
      : typeof message.reasoning === 'string'
        ? message.reasoning
        : undefined
  if (reasoning !== undefined && reasoning.length > 0) out.push({ type: 'reasoning.delta', text: reasoning })

  const rawCalls = asArray(message.tool_calls)
  if (rawCalls) {
    rawCalls.forEach((rawCall, position) => {
      const toolCall = asRecord(rawCall)
      if (!toolCall) return
      const fn = asRecord(toolCall.function)
      const name = fn ? asString(fn.name) : undefined
      const args = fn ? asString(fn.arguments) : undefined
      const callId = asString(toolCall.id) ?? fallbackCallId(position)
      const acc = getOrCreateAccumulator(state, position, callId)
      acc.callId = callId
      if (name !== undefined && name !== '' && acc.name === '') acc.name = name
      out.push(...startAccumulatorIfReady(state, acc))
      if (args !== undefined && args.length > 0) {
        acc.arguments += args
        if (acc.started) {
          out.push({ type: 'tool_call.delta', index: acc.index, callId: acc.callId, argumentsDelta: args })
        } else {
          acc.pendingArgs.push(args)
        }
      }
    })
  }

  const rawFinish = asString(choice.finish_reason)
  // 非流式 JSON 是完整响应：缺 finish_reason 时按 stop 容忍（与 SSE 的“缺结束原因=断流”区分）
  state.rawFinishReason = rawFinish
  state.finishReason = rawFinish !== undefined && rawFinish !== '' ? mapChatFinishReason(rawFinish) : 'stop'
  state.finished = true
  out.push(...finalizeChat(state))
  return out
}

// ── 适配器 ────────────────────────────────────────────────────────────────────

/** Chat 适配器构造选项（fetch 可注入、默认超时可按实例覆盖）。 */
export type ChatAdapterOptions = AdapterOptions

export class ChatCompletionsAdapter implements LlmAdapter {
  readonly protocol = 'chat_completions'
  private readonly fetchImpl: FetchLike
  private readonly timeoutSec: number | undefined

  constructor(options: AdapterOptions = {}) {
    this.fetchImpl = options.fetch ?? defaultFetch
    this.timeoutSec = options.timeoutSec
  }

  async *stream(request: ModelRequest, signal?: AbortSignal): AsyncGenerator<ModelStreamEvent> {
    if (signal?.aborted) {
      yield errorEvent({ code: LLM_ERROR_CODES.CANCELLED, message: '模型请求已取消', retryable: false })
      return
    }
    const route = request.route
    const apiKey = resolveRouteApiKey(route)
    if (apiKey === undefined) {
      yield errorEvent({
        code: LLM_ERROR_CODES.AUTH,
        message: '未配置模型凭据：请设置供应商凭据或对应的环境变量',
        retryable: false,
        status: 401,
      })
      return
    }

    let url: string
    try {
      url = joinRouteUrl(route.baseUrl, 'chat_completions')
    } catch (error) {
      yield errorEvent({
        code: LLM_ERROR_CODES.UNAVAILABLE,
        message: `模型路由无效：${error instanceof Error ? error.message : String(error)}`,
        retryable: false,
      })
      return
    }
    const urlProblem = validateRouteUrl(url)
    if (urlProblem !== undefined) {
      yield errorEvent({
        code: LLM_ERROR_CODES.UNAVAILABLE,
        message: `模型路由 baseUrl 无效（${urlProblem}），请检查供应商配置`,
        retryable: false,
      })
      return
    }

    const body = buildChatRequestBody(request)
    const state = createChatState()
    const timeoutSec = route.timeoutSec ?? this.timeoutSec

    for await (const item of openWire({ url, body, apiKey, signal, timeoutSec, fetchImpl: this.fetchImpl })) {
      if (item.type === 'failure') {
        yield errorEvent(item.error)
        return
      }
      if (item.type === 'json') {
        for (const event of handleChatJson(item.value, state, apiKey)) yield event
        return
      }
      const { event } = item
      if (event.data === '[DONE]') break // 结束标记；最终以 finish_reason 为准

      let payload: unknown
      try {
        payload = JSON.parse(event.data) as unknown
      } catch {
        yield errorEvent({
          code: LLM_ERROR_CODES.INVALID_RESPONSE,
          message: '模型 SSE 数据不是合法 JSON',
          retryable: false,
        })
        return
      }
      if (event.event === 'error') {
        // 部分兼容服务用 SSE event: error 承载错误，data 里只有 {code,message}
        yield errorEvent(classifyProviderError(payload, { fallbackMessage: '模型流返回错误', apiKey }))
        return
      }
      const record = asRecord(payload)
      if (record && record.error !== undefined && record.error !== null) {
        // 部分兼容服务在 200 的流内返回 {error:{...}}
        yield errorEvent(
          classifyProviderError(
            { error: record.error, message: record.message, code: record.code, type: record.type },
            { fallbackMessage: '模型流返回错误', apiKey },
          ),
        )
        return
      }
      for (const out of applyChatChunk(state, payload)) yield out
    }

    for (const out of finalizeChat(state)) yield out
  }
}
