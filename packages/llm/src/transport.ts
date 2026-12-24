import {
  LLM_ERROR_CODES,
  clipMessage,
  describeUnknownError,
  mapHttpError,
  redactSecret,
  type LlmErrorInfo,
} from './errors.js'
import { parseSseStream, parseSseText, type SseEvent } from './sse.js'

/** 可注入的 fetch 实现；默认使用 globalThis.fetch。 */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export const defaultFetch: FetchLike = (input, init) => globalThis.fetch(input, init)

export interface AdapterOptions {
  /** 可注入的 fetch（默认 globalThis.fetch），便于测试与代理。 */
  fetch?: FetchLike
  /** 路由未指定 timeoutSec 时使用的默认超时（秒）；缺省不设超时。 */
  timeoutSec?: number
}

/** 传输层产出的“原始线上事件”，由两种协议各自映射为 ModelStreamEvent。 */
export type WireItem =
  | { type: 'sse'; event: SseEvent }
  | { type: 'json'; value: unknown }
  | { type: 'failure'; error: LlmErrorInfo }

export interface WireOptions {
  url: string
  body: unknown
  /** 已解析的非空密钥；只用于请求头与错误脱敏。 */
  apiKey: string
  signal?: AbortSignal
  timeoutSec?: number
  fetchImpl: FetchLike
}

/**
 * 打开一次模型请求并把响应归一成 WireItem：
 * - 超时：用 AbortSignal.any 合并调用方 signal 与内部 timeoutSec 计时器；
 * - 调用方中止 → CANCELLED；超时 → MODEL_UNAVAILABLE（retryable，由 core 按退避重试）；
 * - HTTP 非 2xx → mapHttpError；网络错误 → MODEL_UNAVAILABLE（retryable）；
 * - 2xx 且 content-type 为 text/event-stream → 逐条 SSE 事件；
 * - 否则按 JSON 回退；若正文实际是 `data:` SSE 也兼容解析；
 * - 读取流中断 → MODEL_STREAM_INCOMPLETE（retryable）。
 */
export async function* openWire(options: WireOptions): AsyncGenerator<WireItem> {
  const { url, body, apiKey, signal, fetchImpl } = options
  const timeoutSec = options.timeoutSec
  let timedOut = false
  let timeoutController: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let mergedSignal: AbortSignal | undefined = signal
  if (timeoutSec !== undefined && Number.isFinite(timeoutSec) && timeoutSec > 0) {
    timeoutController = new AbortController()
    const ms = Math.max(1, Math.round(timeoutSec * 1000))
    timer = setTimeout(() => {
      timedOut = true
      timeoutController?.abort()
    }, ms)
    mergedSignal = signal ? AbortSignal.any([signal, timeoutController.signal]) : timeoutController.signal
  }

  const abortInfo = (): LlmErrorInfo | undefined => {
    if (signal?.aborted) {
      return { code: LLM_ERROR_CODES.CANCELLED, message: '模型请求已取消', retryable: false }
    }
    if (timedOut) {
      return {
        code: LLM_ERROR_CODES.UNAVAILABLE,
        message: `模型请求超时（${timeoutSec ?? 0} 秒）`,
        retryable: true,
      }
    }
    return undefined
  }

  const networkFailure = (prefix: string, error: unknown): LlmErrorInfo => {
    const aborted = abortInfo()
    if (aborted) return aborted
    const detail = clipMessage(redactSecret(describeUnknownError(error), apiKey), 300)
    return {
      code: LLM_ERROR_CODES.UNAVAILABLE,
      message: `${prefix}：${detail}`,
      retryable: true,
    }
  }

  try {
    let response: Response
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: mergedSignal,
      })
    } catch (error) {
      yield { type: 'failure', error: networkFailure('模型请求失败', error) }
      return
    }

    if (!response.ok) {
      let raw = ''
      try {
        raw = await response.text()
      } catch {
        raw = ''
      }
      const aborted = abortInfo()
      if (aborted) {
        yield { type: 'failure', error: aborted }
        return
      }
      yield { type: 'failure', error: mapHttpError(response.status, raw, apiKey) }
      return
    }

    const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
    if (contentType.includes('text/event-stream')) {
      if (!response.body) {
        yield {
          type: 'failure',
          error: {
            code: LLM_ERROR_CODES.STREAM_INCOMPLETE,
            message: '模型响应缺少正文流',
            retryable: true,
          },
        }
        return
      }
      try {
        for await (const event of parseSseStream(response.body)) {
          yield { type: 'sse', event }
        }
      } catch (error) {
        yield { type: 'failure', error: networkFailure('模型流读取中断', error) }
      }
      return
    }

    // ── 非 SSE：按 JSON 回退（也兼容 content-type 缺失/错误但正文是 SSE 的服务）──
    let text: string
    try {
      text = await response.text()
    } catch (error) {
      yield { type: 'failure', error: networkFailure('模型响应读取中断', error) }
      return
    }
    const aborted = abortInfo()
    if (aborted) {
      yield { type: 'failure', error: aborted }
      return
    }
    const trimmed = text.trim()
    if (trimmed === '') {
      yield {
        type: 'failure',
        error: { code: LLM_ERROR_CODES.INVALID_RESPONSE, message: '模型响应为空', retryable: false },
      }
      return
    }
    if (trimmed.startsWith('data:') || trimmed.startsWith('event:') || trimmed.startsWith(':')) {
      for (const event of parseSseText(text)) yield { type: 'sse', event }
      return
    }
    try {
      yield { type: 'json', value: JSON.parse(trimmed) as unknown }
    } catch {
      yield {
        type: 'failure',
        error: {
          code: LLM_ERROR_CODES.INVALID_RESPONSE,
          message: `模型响应不是合法 JSON：${clipMessage(redactSecret(trimmed, apiKey), 120)}`,
          retryable: false,
        },
      }
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
