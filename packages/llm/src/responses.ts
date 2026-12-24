import { effectiveEffort, isDeepSeek } from '@se-workflow/contracts'
import type {
  LlmAdapter,
  ModelFinishReason,
  ModelMessage,
  ModelRequest,
  ModelStreamEvent,
  ModelUsage,
} from '@se-workflow/contracts'
import { resolveRouteApiKey } from './credentials.js'
import { LLM_ERROR_CODES, classifyProviderError, errorEvent } from './errors.js'
import type { SseEvent } from './sse.js'
import { defaultFetch, openWire, type AdapterOptions, type FetchLike } from './transport.js'
import { joinRouteUrl, validateRouteUrl } from './url.js'
import { asArray, asNumber, asRecord, asString, fallbackCallId } from './value.js'

/**
 * OpenAI Responses 协议适配器（DeepSeek Responses 兼容）。
 *
 * 协议映射（docs/reference/providers.md「双协议映射」）：
 * - 上下文：`instructions` + `input` 项。本地从 ModelMessage[] 重建 input，绝不依赖
 *   `previous_response_id` 或 `conversation`；system 消息合并进 instructions；
 * - 思考参数：route.thinking=true 时发送 `reasoning: {effort}`；
 * - 工具定义：`tools[]` 直接含 `type:'function'`、`name`、`description`、`parameters`；
 * - 正文增量：`response.output_text.delta`；
 * - 调用拼接：按 `output_index` / `item_id` 累积 `response.function_call_arguments.delta`，
 *   从 `response.output_item.added|done` 保存 `call_id`，最终发出 tool_call.done；
 * - 工具回传：`{type:'function_call_output', call_id, output}`，call_id 与 assistant 的
 *   function_call 项一一对应、顺序保持；
 * - 结束：`response.completed`（读取 response.usage 与 output 兜底）、`response.incomplete`、
 *   `response.failed`、`error` 事件。
 *
 * 与 Chat 一样：只产出归一化事件；reasoning.delta 只给 core；密钥不进入任何输出。
 */


// ── 请求体类型 ────────────────────────────────────────────────────────────────

export interface ResponsesInputMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface ResponsesFunctionCallItem {
  type: 'function_call'
  call_id: string
  name: string
  arguments: string
}

export interface ResponsesFunctionCallOutputItem {
  type: 'function_call_output'
  call_id: string
  output: string
}

export type ResponsesInputItem = ResponsesInputMessage | ResponsesFunctionCallItem | ResponsesFunctionCallOutputItem

export interface ResponsesToolPayload {
  type: 'function'
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface ResponsesRequestBody {
  model: string
  instructions?: string
  input: ResponsesInputItem[]
  tools?: ResponsesToolPayload[]
  reasoning?: { effort: 'none' | 'low' | 'medium' | 'high' | 'max' }
  max_output_tokens?: number
  stream: boolean
}

/** 把统一 ModelMessage[] 重建为 Responses 的 instructions + input 项（保持消息顺序与 call_id 配对）。 */
export function toResponsesInput(messages: ModelMessage[]): { instructions?: string; input: ResponsesInputItem[] } {
  const systemParts: string[] = []
  const input: ResponsesInputItem[] = []
  for (const message of messages) {
    switch (message.role) {
      case 'system':
        if (message.content.length > 0) systemParts.push(message.content)
        break
      case 'user':
        input.push({ role: 'user', content: message.content })
        break
      case 'assistant': {
        if (message.content.length > 0) input.push({ role: 'assistant', content: message.content })
        for (const call of message.toolCalls ?? []) {
          input.push({ type: 'function_call', call_id: call.callId, name: call.name, arguments: call.arguments })
        }
        break
      }
      case 'tool':
        input.push({ type: 'function_call_output', call_id: message.toolCallId ?? '', output: message.content })
        break
    }
  }
  return {
    ...(systemParts.length > 0 ? { instructions: systemParts.join('\n\n') } : {}),
    input,
  }
}

/** 构造 Responses 请求体（导出供单测与审计；不包含鉴权头，不携带 previous_response_id）。 */
export function buildResponsesRequestBody(request: ModelRequest): ResponsesRequestBody {
  const route = request.route
  const { instructions, input } = toResponsesInput(request.messages)
  const body: ResponsesRequestBody = {
    model: route.modelId,
    ...(instructions !== undefined ? { instructions } : {}),
    input,
    stream: request.stream !== false,
  }
  if (request.tools.length > 0) {
    body.tools = request.tools.map((tool) => ({
      type: 'function',
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }))
  }
  if (request.maxOutputTokens !== undefined) body.max_output_tokens = request.maxOutputTokens
  if (route.thinking === true) body.reasoning = { effort: effectiveEffort(route, route.effort) }
  else if (isDeepSeek(route) && route.thinking === false) body.reasoning = { effort: 'none' }
  return body
}

// ── 响应解析状态 ──────────────────────────────────────────────────────────────

interface ResponsesToolAcc {
  outputIndex: number
  itemId?: string
  callId: string
  name: string
  arguments: string
  started: boolean
  deltaEmitted: boolean
  pendingArgs: string[]
  doneEmitted: boolean
}

interface ResponsesState {
  responseId?: string
  usage?: ModelUsage
  textEmitted: boolean
  reasoningEmitted: boolean
  sawFunctionCall: boolean
  toolCalls: Map<number, ResponsesToolAcc>
  toolsByItemId: Map<string, ResponsesToolAcc>
  invalidTool?: string
}

function createResponsesState(): ResponsesState {
  return {
    responseId: undefined,
    usage: undefined,
    textEmitted: false,
    reasoningEmitted: false,
    sawFunctionCall: false,
    toolCalls: new Map(),
    toolsByItemId: new Map(),
    invalidTool: undefined,
  }
}

function findResponsesAcc(
  state: ResponsesState,
  outputIndex: number | undefined,
  itemId: string | undefined,
): ResponsesToolAcc | undefined {
  if (itemId !== undefined && itemId !== '') {
    const byItem = state.toolsByItemId.get(itemId)
    if (byItem) return byItem
  }
  if (outputIndex !== undefined) return state.toolCalls.get(outputIndex)
  return undefined
}

function nextOutputIndex(state: ResponsesState): number {
  let max = -1
  for (const index of state.toolCalls.keys()) if (index > max) max = index
  return max + 1
}

function ensureResponsesAcc(
  state: ResponsesState,
  outputIndex: number,
  itemId: string | undefined,
  callId: string | undefined,
  name: string | undefined,
): ResponsesToolAcc {
  let acc = findResponsesAcc(state, outputIndex, itemId)
  if (!acc) {
    acc = {
      outputIndex,
      itemId,
      callId: '',
      name: '',
      arguments: '',
      started: false,
      deltaEmitted: false,
      pendingArgs: [],
      doneEmitted: false,
    }
    state.toolCalls.set(outputIndex, acc)
  }
  if (itemId !== undefined && itemId !== '') {
    acc.itemId = itemId
    state.toolsByItemId.set(itemId, acc)
  }
  if (callId !== undefined && callId !== '') acc.callId = callId
  if (name !== undefined && name !== '' && acc.name === '') acc.name = name
  return acc
}

function applyItemMeta(
  state: ResponsesState,
  acc: ResponsesToolAcc,
  item: Record<string, unknown>,
  includeArguments: boolean,
): void {
  const itemId = asString(item.id)
  if (itemId !== undefined && itemId !== '') {
    acc.itemId = itemId
    state.toolsByItemId.set(itemId, acc)
  }
  const callId = asString(item.call_id)
  if (callId !== undefined && callId !== '') acc.callId = callId
  const name = asString(item.name)
  if (name !== undefined && name !== '' && acc.name === '') acc.name = name
  if (includeArguments) {
    const args = asString(item.arguments)
    if (args !== undefined && args.length > 0) acc.arguments = args
  }
}

/** name 已知后发出 tool_call.start，并把此前缓存的参数片段补发为 delta。 */
function startResponsesAcc(state: ResponsesState, acc: ResponsesToolAcc): ModelStreamEvent[] {
  if (acc.started || acc.name === '') return []
  const out: ModelStreamEvent[] = []
  acc.started = true
  if (acc.callId === '') acc.callId = acc.itemId ?? fallbackCallId(acc.outputIndex)
  out.push({ type: 'tool_call.start', index: acc.outputIndex, callId: acc.callId, name: acc.name })
  for (const pending of acc.pendingArgs) {
    out.push({ type: 'tool_call.delta', index: acc.outputIndex, callId: acc.callId, argumentsDelta: pending })
    acc.deltaEmitted = true
  }
  acc.pendingArgs = []
  return out
}

function appendResponsesArgs(state: ResponsesState, acc: ResponsesToolAcc, delta: string): ModelStreamEvent[] {
  if (delta.length === 0) return []
  acc.arguments += delta
  const out = startResponsesAcc(state, acc)
  if (acc.started) {
    out.push({ type: 'tool_call.delta', index: acc.outputIndex, callId: acc.callId, argumentsDelta: delta })
    acc.deltaEmitted = true
  } else {
    acc.pendingArgs.push(delta)
  }
  return out
}

/**
 * 校验并发出某个工具调用的 tool_call.done。
 * 缺 name 或参数不是合法 JSON 时不发 done，记录 invalidTool 让整个响应按错误结束。
 */
function tryEmitResponsesToolDone(state: ResponsesState, acc: ResponsesToolAcc): ModelStreamEvent[] {
  if (acc.doneEmitted) return []
  const out = startResponsesAcc(state, acc)
  const name = acc.name.trim()
  const callId = acc.callId !== '' ? acc.callId : (acc.itemId ?? fallbackCallId(acc.outputIndex))
  if (name === '') {
    state.invalidTool = `工具调用缺少名称（output_index=${acc.outputIndex}），未输出完整调用`
    return out
  }
  const rawArgs = acc.arguments
  const args = rawArgs.trim() === '' ? '{}' : rawArgs
  try {
    JSON.parse(args)
  } catch {
    state.invalidTool = `工具调用参数不是合法 JSON（name=${name}，output_index=${acc.outputIndex}），未输出完整调用`
    return out
  }
  // 仅从 output_item.done / completed.output 拿到完整参数、从未有 delta 时，补一段 delta 保持事件形状一致
  if (!acc.deltaEmitted && acc.arguments.length > 0) {
    out.push({ type: 'tool_call.delta', index: acc.outputIndex, callId, argumentsDelta: acc.arguments })
    acc.deltaEmitted = true
  }
  acc.doneEmitted = true
  out.push({ type: 'tool_call.done', index: acc.outputIndex, callId, name, arguments: args })
  return out
}

function extractOutputText(item: Record<string, unknown>): string {
  const content = asArray(item.content)
  if (!content) return ''
  const parts: string[] = []
  for (const rawPart of content) {
    const part = asRecord(rawPart)
    if (!part) continue
    const type = asString(part.type)
    const text = asString(part.text)
    if (text !== undefined && text !== '' && (type === 'output_text' || type === 'text' || type === 'input_text')) {
      parts.push(text)
    }
  }
  return parts.join('')
}

function extractReasoningText(item: Record<string, unknown>): string {
  const parts: string[] = []
  for (const key of ['summary', 'content'] as const) {
    const list = asArray(item[key])
    if (!list) continue
    for (const rawPart of list) {
      const part = asRecord(rawPart)
      if (!part) continue
      const text = asString(part.text)
      if (text !== undefined && text !== '') parts.push(text)
    }
  }
  return parts.join('\n')
}

/** 归一化 Responses 用量：input_tokens / output_tokens / input_tokens_details.cached_tokens。 */
export function normalizeResponsesUsage(rawUsage: unknown): ModelUsage | undefined {
  if (rawUsage === null || rawUsage === undefined) return undefined
  const usage = asRecord(rawUsage)
  if (!usage) return undefined
  const inputTokens = asNumber(usage.input_tokens) ?? asNumber(usage.prompt_tokens) ?? 0
  const outputTokens = asNumber(usage.output_tokens) ?? asNumber(usage.completion_tokens) ?? 0
  let cachedTokens: number | undefined
  const details = asRecord(usage.input_tokens_details) ?? asRecord(usage.prompt_tokens_details)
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

/** 处理终态事件（completed / incomplete）：补发 output 中的正文、未闭合工具调用、usage 与 done。 */
function finishResponses(
  state: ResponsesState,
  response: Record<string, unknown> | undefined,
  kind: 'completed' | 'incomplete',
  fallbackEvent?: Record<string, unknown>,
): ModelStreamEvent[] {
  const out: ModelStreamEvent[] = []
  const responseId = (response ? asString(response.id) : undefined) ?? state.responseId
  if (responseId !== undefined) state.responseId = responseId
  const usage = normalizeResponsesUsage(response?.usage)
  if (usage) state.usage = usage
  const output = response ? asArray(response.output) : undefined

  if (kind === 'completed') {
    // 1) 以 response.output 的顺序兜底处理：非流式/仅末帧返回完整 output 的服务也能拿到正文与调用
    if (output) {
      output.forEach((rawItem, index) => {
        const item = asRecord(rawItem)
        if (!item) return
        const type = asString(item.type)
        if (type === 'function_call') {
          state.sawFunctionCall = true
          const itemId = asString(item.id)
          const acc = ensureResponsesAcc(state, index, itemId, asString(item.call_id), asString(item.name))
          applyItemMeta(state, acc, item, true)
          out.push(...startResponsesAcc(state, acc))
          out.push(...tryEmitResponsesToolDone(state, acc))
        } else if (type === 'message') {
          if (!state.textEmitted) {
            const text = extractOutputText(item)
            if (text.length > 0) {
              state.textEmitted = true
              out.push({ type: 'text.delta', text })
            }
          }
        } else if (type === 'reasoning') {
          if (!state.reasoningEmitted) {
            const text = extractReasoningText(item)
            if (text.length > 0) {
              state.reasoningEmitted = true
              out.push({ type: 'reasoning.delta', text })
            }
          }
        }
      })
    }
    // 2) 流中出现过但既没有 output_item.done 也没有出现在 output 里的调用：按已累积参数兜底收口
    const accumulators = [...state.toolCalls.values()].sort((a, b) => a.outputIndex - b.outputIndex)
    for (const acc of accumulators) {
      if (acc.doneEmitted) continue
      out.push(...startResponsesAcc(state, acc))
      out.push(...tryEmitResponsesToolDone(state, acc))
    }
    if (state.invalidTool !== undefined) {
      // 非法调用不输出 done，错误结束；已发出的正文/其它 done 保留（core 以 error 为准，不执行工具）
      out.push(errorEvent({ code: LLM_ERROR_CODES.INVALID_RESPONSE, message: state.invalidTool, retryable: false }))
      return out
    }
    if (state.usage) out.push({ type: 'usage', usage: state.usage })
    out.push({
      type: 'done',
      finishReason: state.sawFunctionCall ? 'tool_calls' : 'stop',
      ...(state.responseId !== undefined ? { responseId: state.responseId } : {}),
    })
    return out
  }

  // ── incomplete：保留已生成正文，不补任何未完成工具调用的 done ──
  if (output) {
    output.forEach((rawItem) => {
      const item = asRecord(rawItem)
      if (!item) return
      const type = asString(item.type)
      if (type === 'message' && !state.textEmitted) {
        const text = extractOutputText(item)
        if (text.length > 0) {
          state.textEmitted = true
          out.push({ type: 'text.delta', text })
        }
      } else if (type === 'reasoning' && !state.reasoningEmitted) {
        const text = extractReasoningText(item)
        if (text.length > 0) {
          state.reasoningEmitted = true
          out.push({ type: 'reasoning.delta', text })
        }
      }
    })
  }
  const details = response ? asRecord(response.incomplete_details) : undefined
  const fallbackDetails = fallbackEvent ? asRecord(fallbackEvent.incomplete_details) : undefined
  const reason = asString(details?.reason) ?? asString(fallbackDetails?.reason) ?? asString(fallbackEvent?.reason)
  const finishReason: ModelFinishReason = reason === 'content_filter' ? 'content_filter' : 'length'
  if (state.usage) out.push({ type: 'usage', usage: state.usage })
  out.push({
    type: 'done',
    finishReason,
    ...(state.responseId !== undefined ? { responseId: state.responseId } : {}),
  })
  return out
}

/** 非流式 JSON 响应（或流式请求被服务端忽略 stream 时）的映射。 */
function handleResponsesJson(raw: unknown, state: ResponsesState, apiKey: string): ModelStreamEvent[] {
  const response = asRecord(raw)
  if (!response) {
    return [errorEvent({ code: LLM_ERROR_CODES.INVALID_RESPONSE, message: '模型响应不是 JSON 对象', retryable: false })]
  }
  const status = asString(response.status)
  if (response.error !== undefined && response.error !== null) {
    return [
      errorEvent(
        classifyProviderError(
          { error: response.error, message: response.message, code: response.code },
          { fallbackMessage: '模型响应失败', apiKey },
        ),
      ),
    ]
  }
  if (status === 'failed') {
    return [
      errorEvent(
        classifyProviderError(
          { error: response.error, message: response.message, code: response.code },
          { fallbackMessage: '模型响应失败', apiKey },
        ),
      ),
    ]
  }
  if (status === 'incomplete' || (response.incomplete_details !== undefined && response.incomplete_details !== null)) {
    return finishResponses(state, response, 'incomplete')
  }
  if (status === undefined || status === 'completed' || status === 'succeeded') {
    return finishResponses(state, response, 'completed')
  }
  return [
    errorEvent({
      code: LLM_ERROR_CODES.INVALID_RESPONSE,
      message: `模型响应状态异常：${status}`,
      retryable: false,
    }),
  ]
}

/** 处理单条 Responses SSE 事件；`stop=true` 表示已到终态或错误，调用方应停止读取。 */
function handleResponsesEvent(
  state: ResponsesState,
  event: SseEvent,
  apiKey: string,
): { events: ModelStreamEvent[]; stop: boolean } {
  const out: ModelStreamEvent[] = []
  const eventName = event.event ?? ''
  if (eventName === 'error') {
    let payload: unknown
    try {
      payload = JSON.parse(event.data) as unknown
    } catch {
      payload = { message: event.data }
    }
    return {
      events: [errorEvent(classifyProviderError(payload, { fallbackMessage: '模型流返回错误', apiKey }))],
      stop: true,
    }
  }
  if (event.data === '[DONE]') return { events: out, stop: false }
  let payload: unknown
  try {
    payload = JSON.parse(event.data) as unknown
  } catch {
    return {
      events: [errorEvent({ code: LLM_ERROR_CODES.INVALID_RESPONSE, message: '模型 SSE 数据不是合法 JSON', retryable: false })],
      stop: true,
    }
  }
  const ev = asRecord(payload)
  if (!ev) return { events: out, stop: false }
  const type = asString(ev.type) ?? eventName

  switch (type) {
    case 'response.created':
    case 'response.in_progress': {
      const response = asRecord(ev.response)
      const id = response ? asString(response.id) : undefined
      if (id !== undefined) state.responseId = id
      return { events: out, stop: false }
    }
    case 'response.output_item.added': {
      const outputIndex = asNumber(ev.output_index) ?? nextOutputIndex(state)
      const item = asRecord(ev.item)
      if (item && asString(item.type) === 'function_call') {
        state.sawFunctionCall = true
        const itemId = asString(item.id) ?? asString(ev.item_id)
        const acc = ensureResponsesAcc(state, outputIndex, itemId, asString(item.call_id), asString(item.name))
        applyItemMeta(state, acc, item, false)
        out.push(...startResponsesAcc(state, acc))
      }
      return { events: out, stop: false }
    }
    case 'response.output_text.delta': {
      const delta = asString(ev.delta) ?? ''
      if (delta.length > 0) {
        state.textEmitted = true
        out.push({ type: 'text.delta', text: delta })
      }
      return { events: out, stop: false }
    }
    case 'response.reasoning_summary_text.delta':
    case 'response.reasoning_text.delta':
    case 'response.reasoning.delta': {
      const delta = asString(ev.delta) ?? asString(ev.text) ?? ''
      if (delta.length > 0) {
        state.reasoningEmitted = true
        out.push({ type: 'reasoning.delta', text: delta })
      }
      return { events: out, stop: false }
    }
    case 'response.function_call_arguments.delta': {
      state.sawFunctionCall = true
      const outputIndex = asNumber(ev.output_index)
      const itemId = asString(ev.item_id)
      let acc = findResponsesAcc(state, outputIndex, itemId)
      if (!acc) {
        acc = ensureResponsesAcc(state, outputIndex ?? nextOutputIndex(state), itemId, undefined, undefined)
      }
      const delta = asString(ev.delta) ?? ''
      out.push(...appendResponsesArgs(state, acc, delta))
      return { events: out, stop: false }
    }
    case 'response.function_call_arguments.done': {
      state.sawFunctionCall = true
      const outputIndex = asNumber(ev.output_index)
      const itemId = asString(ev.item_id)
      let acc = findResponsesAcc(state, outputIndex, itemId)
      if (!acc) {
        acc = ensureResponsesAcc(state, outputIndex ?? nextOutputIndex(state), itemId, undefined, undefined)
      }
      const full = asString(ev.arguments)
      if (full !== undefined && full.length > 0 && !acc.doneEmitted) acc.arguments = full
      out.push(...startResponsesAcc(state, acc))
      return { events: out, stop: false }
    }
    case 'response.output_item.done': {
      const outputIndex = asNumber(ev.output_index) ?? nextOutputIndex(state)
      const item = asRecord(ev.item)
      if (!item) return { events: out, stop: false }
      const itemType = asString(item.type)
      if (itemType === 'function_call') {
        state.sawFunctionCall = true
        const itemId = asString(item.id) ?? asString(ev.item_id)
        const acc = ensureResponsesAcc(state, outputIndex, itemId, asString(item.call_id), asString(item.name))
        applyItemMeta(state, acc, item, true)
        out.push(...startResponsesAcc(state, acc))
        out.push(...tryEmitResponsesToolDone(state, acc))
      } else if (itemType === 'message') {
        // 没有收到 output_text.delta 的服务：从完整消息项里补发正文
        if (!state.textEmitted) {
          const text = extractOutputText(item)
          if (text.length > 0) {
            state.textEmitted = true
            out.push({ type: 'text.delta', text })
          }
        }
      } else if (itemType === 'reasoning') {
        if (!state.reasoningEmitted) {
          const text = extractReasoningText(item)
          if (text.length > 0) {
            state.reasoningEmitted = true
            out.push({ type: 'reasoning.delta', text })
          }
        }
      }
      return { events: out, stop: false }
    }
    case 'response.completed': {
      const response = asRecord(ev.response)
      const status = response ? asString(response.status) : undefined
      if (response && (status === 'failed' || (response.error !== undefined && response.error !== null))) {
        return {
          events: [
            errorEvent(
              classifyProviderError(
                { error: response.error, message: response.message, code: response.code },
                { fallbackMessage: '模型响应失败', apiKey },
              ),
            ),
          ],
          stop: true,
        }
      }
      const incomplete =
        response !== undefined &&
        (status === 'incomplete' || (response.incomplete_details !== undefined && response.incomplete_details !== null))
      const events = finishResponses(state, response, incomplete ? 'incomplete' : 'completed', ev)
      return { events, stop: true }
    }
    case 'response.incomplete': {
      const response = asRecord(ev.response)
      return { events: finishResponses(state, response, 'incomplete', ev), stop: true }
    }
    case 'response.failed': {
      const response = asRecord(ev.response)
      const errorPayload = {
        error: response?.error ?? ev.error,
        message: response?.message ?? ev.message,
        code: response?.code ?? ev.code,
      }
      return {
        events: [
          errorEvent(classifyProviderError(errorPayload, { fallbackMessage: '模型响应失败', apiKey })),
        ],
        stop: true,
      }
    }
    case 'error': {
      return {
        events: [errorEvent(classifyProviderError(ev, { fallbackMessage: '模型流返回错误', apiKey }))],
        stop: true,
      }
    }
    default:
      // response.output_text.done、content_part.*、reasoning_summary_part.* 等无需处理
      return { events: out, stop: false }
  }
}

// ── 适配器 ────────────────────────────────────────────────────────────────────

/** Responses 适配器构造选项（fetch 可注入、默认超时可按实例覆盖）。 */
export type ResponsesAdapterOptions = AdapterOptions

export class ResponsesAdapter implements LlmAdapter {
  readonly protocol = 'responses'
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
      url = joinRouteUrl(route.baseUrl, 'responses')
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

    const body = buildResponsesRequestBody(request)
    const state = createResponsesState()
    const timeoutSec = route.timeoutSec ?? this.timeoutSec

    for await (const item of openWire({ url, body, apiKey, signal, timeoutSec, fetchImpl: this.fetchImpl })) {
      if (item.type === 'failure') {
        yield errorEvent(item.error)
        return
      }
      if (item.type === 'json') {
        for (const event of handleResponsesJson(item.value, state, apiKey)) yield event
        return
      }
      const result = handleResponsesEvent(state, item.event, apiKey)
      for (const event of result.events) yield event
      if (result.stop) return
    }

    // 流自然结束却没有终态事件：断流 / 缺失结束原因（可在 core 按 MODEL_STREAM_INCOMPLETE 重试）
    if (state.invalidTool !== undefined) {
      yield errorEvent({ code: LLM_ERROR_CODES.INVALID_RESPONSE, message: state.invalidTool, retryable: false })
      return
    }
    yield errorEvent({
      code: LLM_ERROR_CODES.STREAM_INCOMPLETE,
      message: '模型流提前结束：未收到 response.completed / response.incomplete / response.failed',
      retryable: true,
    })
  }
}
