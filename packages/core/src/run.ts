import {
  TOOL_TITLES,
  type ModelFinishReason,
  type ModelMessage,
  type ModelRequest,
  type ModelStreamEvent,
  type ModelToolCall,
  type ModelUsage,
  type ToolResult,
} from '@se-workflow/contracts'
import type {
  AgentTurnHooks,
  AgentTurnInput,
  AgentTurnResult,
  ExistingToolResult,
  ToolOutcome,
} from './types.js'
import { clipPreview, makeArgumentsPreview, sanitizePreview } from './preview.js'

/**
 * runAgentTurn：一次 Agent 回合的确定性执行循环。
 *
 * 流程：
 *   1. 恢复：若 messages 末尾的 assistant 带有未配对的工具调用，先按顺序补齐这些调用
 *      （已有 tool 结果的跳过；findExistingToolResult 命中则纯复用；其余交给 toolExecutor），
 *      然后才进入模型请求循环。恢复执行工具不计模型步。
 *   2. 模型循环：每次请求生成 requestId（hooks.nextMessageId()），流式正文逐段 emit message.delta
 *      （offset 为已发正文字符数），结束后 saveAssistantMessage；推理只收进 private，不公开。
 *   3. 工具：顺序执行；每个调用 emit tool.requested → toolExecutor → saveToolResult → emit tool.finished；
 *      pending 时保存后续调用的 SKIPPED_PENDING 错误结果后返回 waiting；terminate 时保存结果后返回 completed。
 *   4. 重试：retryable 错误按 retryDelayMs * 2^attempt 退避重试 maxRetries 次；MODEL_OVERFLOW/AUTH 等直接失败；
 *      length 截断按 MODEL_TRUNCATED 重试；缺结束原因/断流按 MODEL_STREAM_INCOMPLETE 重试。
 *   5. 重复调用保护：连续相同 (name+arguments) 的第 3 次先返回工具错误并继续；第 4 次失败 TOOL_STALLED。
 *   6. 取消：signal 中止时保存已开始流的 partial incomplete，返回 cancelled。
 *   7. hooks 抛异常：返回 failed INTERNAL，不重试。
 *
 * 不负责业务权限、状态转换、arguments 解析/Schema 校验（由 server 的 toolExecutor 负责）。
 */

const DEFAULT_MAX_STEPS = 16
const DEFAULT_MAX_RETRIES = 2
const DEFAULT_RETRY_DELAY_MS = 200

const SKIPPED_PENDING_CODE = 'SKIPPED_PENDING'
const SKIPPED_PENDING_MESSAGE = '前一个调用正在等待用户处理，未执行'
const STALLED_CODE = 'TOOL_STALLED'
/** 第 3 次重复：先返回工具错误提示改法；第 4 次重复：停止回合。 */
const REPEAT_HINT_AT = 3
const REPEAT_FAIL_AT = 4

/** core 内部生成/约定的错误码（导出便于 server 与测试引用）。 */
export const CORE_ERROR_CODES = {
  /** pending 之后未执行的后续调用所保存的错误结果。 */
  SKIPPED_PENDING: 'SKIPPED_PENDING',
  /** 连续重复且无进展的工具调用。 */
  TOOL_STALLED: 'TOOL_STALLED',
  /** toolExecutor 抛异常时转换出的错误结果。 */
  TOOL_FAILED: 'TOOL_FAILED',
  /** 工具执行器返回无效结果或未知状态时使用。 */
  INTERNAL: 'INTERNAL',
} as const

/** 回合默认保护参数（导出便于 server 展示与测试对齐）。 */
export const CORE_TURN_DEFAULTS = {
  maxSteps: 16,
  maxRetries: 2,
  retryDelayMs: 200,
} as const

/** 即使适配器误标 retryable=true，这些错误也不重试。 */
const NON_RETRYABLE_CODES = new Set([
  'MODEL_AUTH',
  'MODEL_OVERFLOW',
  'MODEL_INVALID_RESPONSE',
  'MODEL_CONTENT_FILTER',
  'CANCELLED',
  'TOOL_STALLED',
  'INTERNAL',
])

interface TurnState {
  steps: number
}

interface LlmFailure {
  code: string
  message: string
  retryable: boolean
  status?: number
}

type AttemptOutcome =
  | {
      kind: 'success'
      messageId: string
      text: string
      reasoning: string
      toolCalls: ModelToolCall[]
      finishReason: 'stop' | 'tool_calls'
      responseId?: string
    }
  | { kind: 'failure'; failure: LlmFailure; messageId: string }
  | { kind: 'cancelled'; messageId: string }

type ModelStepOutcome =
  | { kind: 'success'; text: string; reasoning: string; toolCalls: ModelToolCall[]; messageId: string }
  | { kind: 'failure'; errorCode: string; reason: string }
  | { kind: 'cancelled' }

type ToolExecOutcome =
  | { kind: 'continue' }
  | { kind: 'waiting'; reason: 'approval' | 'interaction' }
  | { kind: 'terminate' }
  | { kind: 'failed'; errorCode: string; reason: string }
  | { kind: 'cancelled' }

/** 钩子/内部异常包装：由 runAgentTurn 顶层统一转成 failed(INTERNAL)，不进入重试。 */
class HookError extends Error {
  readonly hook: string
  readonly causeError: unknown
  constructor(hook: string, causeError: unknown) {
    super(`钩子 ${hook} 调用失败：${describeError(causeError)}`)
    this.name = 'HookError'
    this.hook = hook
    this.causeError = causeError
  }
}

async function callHook<T>(hook: string, fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    throw new HookError(hook, error)
  }
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message !== '' ? error.message : error.name
  return String(error)
}

function normalizeCount(value: number | undefined, fallback: number): number {
  if (value === undefined || typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(0, Math.floor(value))
}

function normalizeDelay(value: number | undefined): number {
  if (value === undefined || typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_RETRY_DELAY_MS
  return Math.max(0, value)
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function makeErrorResult(errorCode: string, errorMessage: string): ToolResult {
  return { ok: false, errorCode, errorMessage }
}

/** 工具结果是否表示失败：优先 ToolResult.ok，兼容执行器额外带 isError 的情况。 */
function isToolError(result: ToolResult): boolean {
  const raw = result as ToolResult & { isError?: unknown }
  return result.ok !== true || raw.isError === true
}

/** 把 ToolResult 序列化成 tool 消息正文（供模型读取；完整保留 data）。 */
function serializeToolResult(result: ToolResult): string {
  try {
    const json = JSON.stringify(result)
    if (typeof json === 'string') return json
  } catch {
    // 循环引用 / BigInt 等无法序列化时降级为摘要
  }
  const fallback = isToolError(result)
    ? (result.errorMessage ?? result.errorCode ?? '工具执行失败')
    : (result.summary ?? '')
  return JSON.stringify({ ok: result.ok === true, summary: fallback })
}

class TurnRunner {
  private readonly input: AgentTurnInput
  private readonly state: TurnState
  private readonly working: ModelMessage[]
  private readonly maxSteps: number
  private readonly maxRetries: number
  private readonly retryDelayMs: number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly signal: AbortSignal | undefined
  /** 最近一次成功 assistant 消息（或恢复时末尾 assistant）的正文，用于 terminate 的 finalText。 */
  private lastAssistantText: string | undefined
  /** 重复调用保护：上一次调用的 (name, arguments) 与连续次数。 */
  private lastSignature: string | undefined
  private repeatCount = 0

  constructor(input: AgentTurnInput, state: TurnState) {
    this.input = input
    this.state = state
    this.working = [...input.messages]
    this.maxSteps = normalizeCount(input.maxSteps, DEFAULT_MAX_STEPS)
    this.maxRetries = normalizeCount(input.maxRetries, DEFAULT_MAX_RETRIES)
    this.retryDelayMs = normalizeDelay(input.retryDelayMs)
    this.sleep = input.sleep ?? defaultSleep
    this.signal = input.signal
  }

  async run(): Promise<AgentTurnResult> {
    if (this.signal?.aborted) return { status: 'cancelled', reason: 'aborted', steps: this.state.steps }
    // 恢复优先：先补齐末尾 assistant 未配对的工具调用
    const recovery = await this.recoverPendingToolCalls()
    if (recovery !== undefined && recovery.kind !== 'continue') {
      return this.resultFromToolExec(recovery)
    }
    return this.modelLoop()
  }

  private resultFromToolExec(exec: ToolExecOutcome): AgentTurnResult {
    switch (exec.kind) {
      case 'continue':
        return { status: 'failed', errorCode: 'INTERNAL', reason: '内部状态异常：continue 不应直接结束回合', steps: this.state.steps }
      case 'waiting':
        return { status: 'waiting', reason: exec.reason, steps: this.state.steps }
      case 'terminate':
        return {
          status: 'completed',
          reason: 'tool_terminate',
          finalText: this.lastAssistantText ?? '',
          steps: this.state.steps,
        }
      case 'failed':
        return { status: 'failed', errorCode: exec.errorCode, reason: exec.reason, steps: this.state.steps }
      case 'cancelled':
        return { status: 'cancelled', reason: 'aborted', steps: this.state.steps }
    }
  }

  // ── 模型请求循环 ────────────────────────────────────────────────────────────

  private async modelLoop(): Promise<AgentTurnResult> {
    for (;;) {
      if (this.signal?.aborted) return { status: 'cancelled', reason: 'aborted', steps: this.state.steps }
      if (this.state.steps >= this.maxSteps) {
        return {
          status: 'failed',
          errorCode: 'STEP_LIMIT',
          reason: `达到最大模型步数（${this.maxSteps}）`,
          steps: this.state.steps,
        }
      }
      const step = await this.runModelStep()
      if (step.kind === 'cancelled') return { status: 'cancelled', reason: 'aborted', steps: this.state.steps }
      if (step.kind === 'failure') {
        return { status: 'failed', errorCode: step.errorCode, reason: step.reason, steps: this.state.steps }
      }

      this.lastAssistantText = step.text
      if (step.toolCalls.length === 0) {
        return { status: 'completed', finalText: step.text, steps: this.state.steps }
      }

      // 把带工具调用的 assistant 消息追加进本地上下文；private 推理回传给下一请求（仅同一适配器使用）
      const assistantMessage: ModelMessage = {
        role: 'assistant',
        content: step.text,
        toolCalls: step.toolCalls,
        ...(step.reasoning !== '' ? { private: { reasoningContent: step.reasoning } } : {}),
      }
      this.working.push(assistantMessage)

      const exec = await this.executeToolCalls(step.toolCalls, false)
      if (exec.kind !== 'continue') return this.resultFromToolExec(exec)
    }
  }

  /**
   * 执行一个模型步骤（含重试）。每次实际 llm.stream 调用都计入 steps（重试占步）。
   * 返回 success / failure / cancelled；partial incomplete 消息已在 attemptRequest 内保存。
   */
  private async runModelStep(): Promise<ModelStepOutcome> {
    let attempt = 0
    for (;;) {
      if (this.signal?.aborted) return { kind: 'cancelled' }
      this.state.steps += 1
      const outcome = await this.attemptRequest()
      if (outcome.kind === 'cancelled') return { kind: 'cancelled' }
      if (outcome.kind === 'success') {
        return {
          kind: 'success',
          text: outcome.text,
          reasoning: outcome.reasoning,
          toolCalls: outcome.toolCalls,
          messageId: outcome.messageId,
        }
      }

      const failure = outcome.failure
      const retryable = failure.retryable && !NON_RETRYABLE_CODES.has(failure.code)
      if (retryable && attempt < this.maxRetries) {
        // steps 已按实际请求计数：预算不足以再发一次请求时，直接返回最后一次真实错误（不再空等退避）
        if (this.state.steps >= this.maxSteps) {
          return { kind: 'failure', errorCode: failure.code, reason: failure.message }
        }
        const delay = this.retryDelayMs * 2 ** attempt
        attempt += 1
        const slept = await this.sleepOrAbort(delay)
        if (!slept) return { kind: 'cancelled' }
        continue
      }
      return { kind: 'failure', errorCode: failure.code, reason: failure.message }
    }
  }

  /** 退避等待；等待期间 signal 中止则提前返回 false。 */
  private async sleepOrAbort(ms: number): Promise<boolean> {
    if (this.signal?.aborted) return false
    if (!this.signal) {
      await this.sleep(ms)
      return true
    }
    const signal = this.signal
    if (ms <= 0) {
      await this.sleep(0)
      return !signal.aborted
    }
    return await new Promise<boolean>((resolve) => {
      let settled = false
      const onAbort = (): void => {
        if (settled) return
        settled = true
        resolve(false)
      }
      signal.addEventListener('abort', onAbort, { once: true })
      void Promise.resolve(this.sleep(ms)).then(
        () => {
          if (settled) return
          settled = true
          signal.removeEventListener('abort', onAbort)
          resolve(!signal.aborted)
        },
        () => {
          if (settled) return
          settled = true
          signal.removeEventListener('abort', onAbort)
          resolve(!signal.aborted)
        },
      )
    })
  }

  /**
   * 发起一次模型请求并消费事件流；无论成功/失败/取消都在此保存对应 assistant 消息。
   * 成功时 saveAssistantMessage complete:true；失败/截断/取消保存 partial complete:false（可能为空串）。
   */
  private async attemptRequest(): Promise<AttemptOutcome> {
    const { meta, hooks, llm } = this.input
    const messageId = await callHook('nextMessageId', () => hooks.nextMessageId())
    const request: ModelRequest = {
      meta: { ...meta, requestId: messageId },
      route: this.input.route,
      // 传浅拷贝数组：适配器若保留 request 引用，也不会因后续追加 assistant/tool 消息而看到变化
      messages: [...this.working],
      tools: this.input.tools,
      stream: true,
      ...(this.input.maxOutputTokens !== undefined ? { maxOutputTokens: this.input.maxOutputTokens } : {}),
    }

    let text = ''
    let reasoning = ''
    let sawDone = false
    let finishReason: ModelFinishReason | undefined
    let responseId: string | undefined
    let usage: ModelUsage | undefined
    let usageRecorded = false
    let errorInfo: LlmFailure | undefined
    const toolStates = new Map<number, { callId: string; name: string; arguments: string; closed: boolean }>()

    const recordUsageOnce = async (value: ModelUsage): Promise<void> => {
      if (usageRecorded) return
      usageRecorded = true
      await callHook('recordUsage', () => hooks.recordUsage(value, messageId))
    }

    try {
      for await (const event of llm.stream(request, this.signal)) {
        if (this.signal?.aborted) break
        switch (event.type) {
          case 'text.delta': {
            if (event.text === '') break
            const offset = text.length
            text += event.text
            // 正文逐段公开；offset 为已发正文字符数（JS 字符串长度 / UTF-16 码元）
            await callHook('emit', () =>
              hooks.emit({
                kind: 'message.delta',
                payload: {
                  messageId,
                  sessionId: meta.sessionId,
                  agentId: meta.agentId,
                  role: meta.role,
                  offset,
                  delta: event.text,
                },
              }),
            )
            break
          }
          case 'reasoning.delta': {
            // 推理只收进 private，不发任何公开事件
            reasoning += event.text
            break
          }
          case 'tool_call.start': {
            const existing = toolStates.get(event.index)
            if (existing) {
              if (event.callId !== '') existing.callId = event.callId
              if (event.name !== '') existing.name = event.name
            } else {
              toolStates.set(event.index, { callId: event.callId, name: event.name, arguments: '', closed: false })
            }
            break
          }
          case 'tool_call.delta': {
            let acc = toolStates.get(event.index)
            if (!acc) {
              acc = { callId: event.callId ?? '', name: '', arguments: '', closed: false }
              toolStates.set(event.index, acc)
            }
            if ((event.callId ?? '') !== '' && acc.callId === '') acc.callId = event.callId ?? ''
            acc.arguments += event.argumentsDelta
            break
          }
          case 'tool_call.done': {
            toolStates.set(event.index, {
              callId: event.callId,
              name: event.name,
              arguments: event.arguments,
              closed: true,
            })
            break
          }
          case 'usage': {
            usage = {
              inputTokens: event.usage.inputTokens ?? 0,
              outputTokens: event.usage.outputTokens ?? 0,
              ...(event.usage.cachedTokens !== undefined ? { cachedTokens: event.usage.cachedTokens } : {}),
            }
            await recordUsageOnce(usage)
            break
          }
          case 'done': {
            // 重复结束事件只处理一次
            if (!sawDone) {
              sawDone = true
              finishReason = event.finishReason
              responseId = event.responseId
            }
            break
          }
          case 'error': {
            errorInfo = {
              code: typeof event.error.code === 'string' && event.error.code !== '' ? event.error.code : 'MODEL_UNAVAILABLE',
              message: event.error.message !== '' ? event.error.message : '模型返回错误',
              retryable: event.error.retryable === true,
              ...(event.error.status !== undefined ? { status: event.error.status } : {}),
            }
            break
          }
        }
        if (errorInfo !== undefined) break
      }
    } catch (error) {
      // 钩子异常（emit/recordUsage 抛错）必须原样上抛为 failed INTERNAL，不能被当作可重试的模型流异常
      if (error instanceof HookError) throw error
      // 适配器/网络异常：正常适配器应产出 error 事件；这里兜底为可重试的模型流异常（取消优先）
      if (!this.signal?.aborted) {
        errorInfo = {
          code: 'MODEL_UNAVAILABLE',
          message: `模型流异常：${clipPreview(describeError(error), 300)}`,
          retryable: true,
        }
      }
    }

    // 1) 调用方中止：保留已开始的流（即使为空）为 incomplete，返回 cancelled
    if (this.signal?.aborted) {
      await this.saveAssistant(messageId, text, false, [], reasoning, 'CANCELLED')
      return { kind: 'cancelled', messageId }
    }

    // 2) 错误事件（或适配器抛出的异常）
    if (errorInfo !== undefined) {
      if (errorInfo.code === 'CANCELLED') {
        await this.saveAssistant(messageId, text, false, [], reasoning, 'CANCELLED')
        return { kind: 'cancelled', messageId }
      }
      await this.saveAssistant(messageId, text, false, [], reasoning, errorInfo.code)
      return { kind: 'failure', failure: errorInfo, messageId }
    }

    // 3) 没有 done / 没有结束原因：断流，按可重试的 MODEL_STREAM_INCOMPLETE 处理
    if (!sawDone || finishReason === undefined) {
      const failure: LlmFailure = {
        code: 'MODEL_STREAM_INCOMPLETE',
        message: '模型流提前结束：未收到结束事件（done）',
        retryable: true,
      }
      await this.saveAssistant(messageId, text, false, [], reasoning, failure.code)
      return { kind: 'failure', failure, messageId }
    }

    // 4) 截断 / 内容过滤 / 错误结束：保存 incomplete（不执行工具调用）
    if (finishReason === 'length') {
      if (!usageRecorded) await recordUsageOnce({ inputTokens: 0, outputTokens: 0, cachedTokens: null })
      await this.saveAssistant(messageId, text, false, [], reasoning, 'MODEL_TRUNCATED')
      return {
        kind: 'failure',
        failure: { code: 'MODEL_TRUNCATED', message: '模型输出因长度限制被截断（finishReason=length）', retryable: true },
        messageId,
      }
    }
    if (finishReason === 'content_filter') {
      if (!usageRecorded) await recordUsageOnce({ inputTokens: 0, outputTokens: 0, cachedTokens: null })
      await this.saveAssistant(messageId, text, false, [], reasoning, 'MODEL_CONTENT_FILTER')
      return {
        kind: 'failure',
        failure: { code: 'MODEL_CONTENT_FILTER', message: '模型输出被内容过滤拦截（finishReason=content_filter）', retryable: false },
        messageId,
      }
    }
    if (finishReason === 'error') {
      if (!usageRecorded) await recordUsageOnce({ inputTokens: 0, outputTokens: 0, cachedTokens: null })
      await this.saveAssistant(messageId, text, false, [], reasoning, 'MODEL_UNAVAILABLE')
      return {
        kind: 'failure',
        failure: { code: 'MODEL_UNAVAILABLE', message: '模型流以错误状态结束（finishReason=error）', retryable: true },
        messageId,
      }
    }

    // 5) stop / tool_calls：正常完成
    if (!usageRecorded) await recordUsageOnce({ inputTokens: 0, outputTokens: 0, cachedTokens: null })

    // 未闭合的工具调用（有 start/delta 但无 done）：不执行任何工具，按非法响应失败
    const hasUnclosed = [...toolStates.values()].some((state) => !state.closed)
    if (hasUnclosed) {
      const failure: LlmFailure = {
        code: 'MODEL_INVALID_RESPONSE',
        message: '模型返回了未闭合的工具调用，未执行任何工具',
        retryable: false,
      }
      await this.saveAssistant(messageId, text, false, [], reasoning, failure.code)
      return { kind: 'failure', failure, messageId }
    }

    // 组装 ModelToolCall：按 index 升序；callId 缺省/重复时生成稳定 id（call_<messageId>_<index>）
    const ordered = [...toolStates.entries()].sort((a, b) => a[0] - b[0])
    const usedIds = new Set<string>()
    const toolCalls: ModelToolCall[] = []
    for (const [index, state] of ordered) {
      if (!state.closed) continue
      let callId = state.callId.trim() !== '' ? state.callId.trim() : `call_${messageId}_${index}`
      if (usedIds.has(callId)) callId = `${callId}_${index}`
      usedIds.add(callId)
      toolCalls.push({ callId, name: state.name, arguments: state.arguments })
    }
    if (finishReason === 'tool_calls' && toolCalls.length === 0) {
      const failure: LlmFailure = {
        code: 'MODEL_INVALID_RESPONSE',
        message: '模型以 tool_calls 结束，但没有收到任何完整工具调用',
        retryable: false,
      }
      await this.saveAssistant(messageId, text, false, [], reasoning, failure.code)
      return { kind: 'failure', failure, messageId }
    }

    await this.saveAssistant(messageId, text, true, toolCalls, reasoning)
    return {
      kind: 'success',
      messageId,
      text,
      reasoning,
      toolCalls,
      finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
      ...(responseId !== undefined ? { responseId } : {}),
    }
  }

  /** 保存 assistant 消息（成功/失败/取消共用）。private 仅携带 reasoningContent。 */
  private async saveAssistant(
    messageId: string,
    content: string,
    complete: boolean,
    toolCalls: ModelToolCall[],
    reasoning: string,
    errorCode?: string,
  ): Promise<void> {
    const message: Parameters<AgentTurnHooks['saveAssistantMessage']>[0] = {
      messageId,
      content,
      complete,
      toolCalls,
      ...(reasoning !== '' ? { private: { reasoningContent: reasoning } } : {}),
      ...(errorCode !== undefined ? { errorCode } : {}),
    }
    await callHook('saveAssistantMessage', () => this.input.hooks.saveAssistantMessage(message))
  }

  // ── 恢复 ────────────────────────────────────────────────────────────────────

  /**
   * 末尾 assistant 的未配对工具调用：已有 tool 结果的跳过；findExistingToolResult 命中纯复用；
   * 其余按顺序重新执行。返回 undefined 表示没有需要恢复的调用（可进入模型循环）。
   */
  private async recoverPendingToolCalls(): Promise<ToolExecOutcome | undefined> {
    const messages = this.working
    let assistantIndex = messages.length - 1
    while (assistantIndex >= 0 && messages[assistantIndex].role === 'tool') assistantIndex -= 1
    if (assistantIndex < 0) return undefined
    const assistant = messages[assistantIndex]
    if (assistant.role !== 'assistant') return undefined
    const calls = assistant.toolCalls ?? []
    if (calls.length === 0) return undefined

    const trailing = messages.slice(assistantIndex + 1)
    const matched = new Set<number>()
    // 第一轮：按 toolCallId 精确配对（tool.toolCallId === assistant.toolCalls[].callId）
    for (const message of trailing) {
      if (message.role !== 'tool') continue
      const id = message.toolCallId
      if (id === undefined || id === '') continue
      const callIndex = calls.findIndex((call, index) => !matched.has(index) && call.callId === id)
      if (callIndex >= 0) matched.add(callIndex)
    }
    // 第二轮：兼容缺少 toolCallId 的旧数据——按 name 匹配首个未配对调用，否则按顺序兜底
    for (const message of trailing) {
      if (message.role !== 'tool') continue
      if (message.toolCallId !== undefined && message.toolCallId !== '') continue
      let callIndex = -1
      if (message.name !== undefined) {
        callIndex = calls.findIndex((call, index) => !matched.has(index) && call.name === message.name)
      }
      if (callIndex < 0) callIndex = calls.findIndex((_, index) => !matched.has(index))
      if (callIndex >= 0) matched.add(callIndex)
    }

    const pending: ModelToolCall[] = []
    calls.forEach((call, index) => {
      if (!matched.has(index)) pending.push(call)
    })
    if (pending.length === 0) return undefined

    this.lastAssistantText = assistant.content
    const used = new Set<string>()
    const normalized: ModelToolCall[] = pending.map((call, index) => {
      let callId = typeof call.callId === 'string' && call.callId.trim() !== '' ? call.callId.trim() : `call_${this.input.meta.agentId}_${index}`
      if (used.has(callId)) callId = `${callId}_${index}`
      used.add(callId)
      return { callId, name: call.name, arguments: call.arguments }
    })
    return this.executeToolCalls(normalized, true)
  }

  // ── 工具执行 ────────────────────────────────────────────────────────────────

  /**
   * 顺序执行一组工具调用。
   * - recovery=true：先查 findExistingToolResult；命中则纯复用（不执行、不保存、不发事件）并继续；
   * - 每次正常调用：emit tool.requested → toolExecutor → saveToolResult → emit tool.finished；
   * - pending：当前调用只发 finished(pending) 不保存；后续调用逐个保存 SKIPPED_PENDING 错误结果后返回 waiting；
   * - terminate：保存结果后返回 terminate（由调用方转为 completed）；
   * - 连续重复：第 3 次先返回 TOOL_STALLED 错误结果继续；第 4 次保存错误结果后返回 failed TOOL_STALLED。
   */
  private async executeToolCalls(calls: ModelToolCall[], recovery: boolean): Promise<ToolExecOutcome> {
    for (let index = 0; index < calls.length; index += 1) {
      if (this.signal?.aborted) return { kind: 'cancelled' }
      const call = calls[index]

      // 1) 恢复复用：已有持久化结果 → 纯复用（不执行、不保存、不发事件）
      if (recovery) {
        const existing = await this.findExistingToolResult(call.callId)
        if (existing !== undefined) {
          this.appendToolMessage(call, existing.content, existing.isError)
          continue
        }
      }

      // 2) 重复调用保护：连续相同 (name + arguments) 计数；不同调用重置
      const signature = `${call.name}\u0000${call.arguments}`
      if (signature === this.lastSignature) {
        this.repeatCount += 1
      } else {
        this.lastSignature = signature
        this.repeatCount = 1
      }
      const repeated = this.repeatCount

      await this.emitToolRequested(call)

      if (repeated >= REPEAT_FAIL_AT) {
        // 提示过仍重复：保存错误结果 + tool.finished 后失败
        const stalled = makeErrorResult(
          STALLED_CODE,
          '连续多次完全相同的工具调用且没有进展，已停止本回合；请改变做法或向用户说明阻塞',
        )
        await this.finishToolWithResult(call, stalled)
        return {
          kind: 'failed',
          errorCode: STALLED_CODE,
          reason: '连续重复且无进展的工具调用，回合已停止（TOOL_STALLED）',
        }
      }
      if (repeated === REPEAT_HINT_AT) {
        // 第 3 次：先返回工具错误提示改法，继续模型循环（不执行该调用）
        const hint = makeErrorResult(
          STALLED_CODE,
          '检测到连续三次完全相同的工具调用且没有进展；请改变做法（更换工具、调整参数或向用户说明），不要重复同一调用',
        )
        await this.finishToolWithResult(call, hint)
        continue
      }

      // 3) 执行工具；异常转成 error ToolResult 继续，不崩回合
      let outcome: ToolOutcome
      try {
        outcome = await this.input.toolExecutor({ callId: call.callId, name: call.name, arguments: call.arguments })
      } catch (error) {
        outcome = {
          status: 'result',
          result: makeErrorResult('TOOL_FAILED', `工具执行异常：${clipPreview(describeError(error), 300)}`),
        }
      }
      if (outcome === null || typeof outcome !== 'object') {
        outcome = { status: 'result', result: makeErrorResult('INTERNAL', '工具执行器返回了无效结果') }
      }

      if (outcome.status === 'pending') {
        // 当前调用挂起：只发 finished(pending)，不保存结果；后续未执行调用补 SKIPPED_PENDING 错误结果
        await this.emitToolFinished(call, { status: 'pending' })
        for (let next = index + 1; next < calls.length; next += 1) {
          const skipped = calls[next]
          await this.emitToolRequested(skipped)
          const skippedResult = makeErrorResult(SKIPPED_PENDING_CODE, SKIPPED_PENDING_MESSAGE)
          await this.finishToolWithResult(skipped, skippedResult)
        }
        if (this.signal?.aborted) return { kind: 'cancelled' }
        return { kind: 'waiting', reason: outcome.reason === 'interaction' ? 'interaction' : 'approval' }
      }

      if (outcome.status !== 'result') {
        const fallback = makeErrorResult('INTERNAL', `工具执行器返回未知状态：${String((outcome as { status?: unknown }).status)}`)
        await this.finishToolWithResult(call, fallback)
        if (this.signal?.aborted) return { kind: 'cancelled' }
        continue
      }

      const result = outcome.result
      if (result === null || result === undefined || typeof result !== 'object' || typeof result.ok !== 'boolean') {
        const fallback = makeErrorResult('INTERNAL', '工具执行器返回了无效的 ToolResult')
        await this.finishToolWithResult(call, fallback)
        if (this.signal?.aborted) return { kind: 'cancelled' }
        continue
      }

      await this.finishToolWithResult(call, result)
      if (this.signal?.aborted) return { kind: 'cancelled' }
      if (outcome.terminate === true) return { kind: 'terminate' }
    }
    return { kind: 'continue' }
  }

  /** 发送 tool.requested：summary 取 TOOL_TITLES（未知工具用名字），参数预览脱敏并限长 ≤600。 */
  private async emitToolRequested(call: { callId: string; name: string; arguments: string }): Promise<void> {
    const meta = this.input.meta
    const title = (TOOL_TITLES as Record<string, string>)[call.name] ?? call.name
    await callHook('emit', () =>
      this.input.hooks.emit({
        kind: 'tool.requested',
        payload: {
          toolCallId: call.callId,
          callId: call.callId,
          agentId: meta.agentId,
          sessionId: meta.sessionId,
          name: call.name,
          summary: sanitizePreview(title),
          argumentsPreview: makeArgumentsPreview(call.arguments),
        },
      }),
    )
  }

  /** 发送 tool.finished；status 只由 ToolResult 判定（ok/error），errorCode 等单独传递。 */
  private async emitToolFinished(
    call: { callId: string; name: string },
    details: {
      status: 'ok' | 'error' | 'denied' | 'pending' | 'unknown'
      resultPreview?: string
      errorCode?: string
      errorMessage?: string
    },
  ): Promise<void> {
    const meta = this.input.meta
    const payload: Record<string, unknown> = {
      toolCallId: call.callId,
      callId: call.callId,
      agentId: meta.agentId,
      sessionId: meta.sessionId,
      name: call.name,
      status: details.status,
    }
    if (details.resultPreview !== undefined) payload.resultPreview = details.resultPreview
    if (details.errorCode !== undefined && details.errorCode !== '') payload.errorCode = details.errorCode
    if (details.errorMessage !== undefined) payload.errorMessage = details.errorMessage
    await callHook('emit', () => this.input.hooks.emit({ kind: 'tool.finished', payload }))
  }

  /**
   * 统一收口一个工具结果：saveToolResult → emit tool.finished → 追加本地 tool 消息。
   * 事件里的 resultPreview / errorMessage 都脱敏并限长 ≤600；保存的 content 保留完整结果。
   */
  private async finishToolWithResult(call: { callId: string; name: string }, result: ToolResult): Promise<void> {
    const isError = isToolError(result)
    const content = serializeToolResult(result)
    await callHook('saveToolResult', () =>
      this.input.hooks.saveToolResult({
        callId: call.callId,
        name: call.name,
        content,
        isError,
        toolCallId: call.callId,
      }),
    )
    const errorMessage = isError ? sanitizePreview(result.errorMessage ?? result.errorCode ?? '工具执行失败') : undefined
    const resultPreview = isError ? errorMessage : sanitizePreview(result.summary ?? content)
    await this.emitToolFinished(call, {
      status: isError ? 'error' : 'ok',
      ...(resultPreview !== undefined ? { resultPreview } : {}),
      ...(isError && result.errorCode !== undefined && result.errorCode !== '' ? { errorCode: result.errorCode } : {}),
      ...(errorMessage !== undefined ? { errorMessage } : {}),
    })
    this.appendToolMessage(call, content, isError)
  }

  private appendToolMessage(call: { callId: string; name: string }, content: string, isError: boolean): void {
    this.working.push({ role: 'tool', content, toolCallId: call.callId, name: call.name, isError })
  }

  /** 恢复时查询已有工具结果；兼容 ExistingToolResult 与 contracts 的 ToolResult 两种返回形态。 */
  private async findExistingToolResult(callId: string): Promise<ExistingToolResult | undefined> {
    const hook = this.input.hooks.findExistingToolResult
    if (hook === undefined) return undefined
    let found: ExistingToolResult | ToolResult | undefined
    try {
      found = await hook(callId)
    } catch (error) {
      throw new HookError('findExistingToolResult', error)
    }
    if (found === null || found === undefined) return undefined
    const maybeExisting = found as ExistingToolResult
    if (typeof maybeExisting.content === 'string') {
      return {
        content: maybeExisting.content,
        isError: maybeExisting.isError === true,
        ...(maybeExisting.errorCode !== undefined ? { errorCode: maybeExisting.errorCode } : {}),
        ...(maybeExisting.errorMessage !== undefined ? { errorMessage: maybeExisting.errorMessage } : {}),
        ...(maybeExisting.resultPreview !== undefined ? { resultPreview: maybeExisting.resultPreview } : {}),
      }
    }
    const result = found as ToolResult
    const isError = isToolError(result)
    const content = serializeToolResult(result)
    const preview = isError
      ? sanitizePreview(result.errorMessage ?? result.errorCode ?? '工具执行失败')
      : sanitizePreview(result.summary ?? content)
    return {
      content,
      isError,
      ...(result.errorCode !== undefined ? { errorCode: result.errorCode } : {}),
      ...(result.errorMessage !== undefined ? { errorMessage: result.errorMessage } : {}),
      resultPreview: preview,
    }
  }
}

/**
 * 运行一个 Agent 回合。
 *
 * - 不抛异常：所有失败都以 AgentTurnResult 返回（hooks 抛异常 → failed errorCode=INTERNAL）；
 * - 不负责业务权限/状态转换；工具参数解析与 Schema 校验由 toolExecutor 负责，core 原样传字符串；
 * - 只 emit message.delta / tool.requested / tool.finished 三类公开事件，reasoning 不进入公开事件。
 */
export async function runAgentTurn(input: AgentTurnInput): Promise<AgentTurnResult> {
  const state: TurnState = { steps: 0 }
  try {
    return await new TurnRunner(input, state).run()
  } catch (error) {
    if (error instanceof HookError) {
      return {
        status: 'failed',
        errorCode: 'INTERNAL',
        reason: `钩子 ${error.hook} 异常：${clipPreview(describeError(error.causeError), 300)}`,
        steps: state.steps,
      }
    }
    return {
      status: 'failed',
      errorCode: 'INTERNAL',
      reason: `回合内部异常：${clipPreview(describeError(error), 300)}`,
      steps: state.steps,
    }
  }
}
