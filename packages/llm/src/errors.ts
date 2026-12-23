import type { ModelStreamEvent } from '@se-workflow/contracts'

/**
 * 统一模型错误码与映射。
 *
 * 错误事件（`ModelStreamEvent` 的 error 分支）只暴露归一化后的 code/message/retryable/status；
 * 所有 message 在生成前都会脱敏：绝不包含 Authorization、apiKey 或个人推理正文。
 * 注意：这些 code 是适配器与 core 之间的协议值，不要求全部出现在 contracts 的 HTTP 错误码表中。
 */
export const LLM_ERROR_CODES = {
  AUTH: 'MODEL_AUTH',
  RATE_LIMITED: 'MODEL_RATE_LIMITED',
  UNAVAILABLE: 'MODEL_UNAVAILABLE',
  OVERFLOW: 'MODEL_OVERFLOW',
  STREAM_INCOMPLETE: 'MODEL_STREAM_INCOMPLETE',
  INVALID_RESPONSE: 'MODEL_INVALID_RESPONSE',
  CANCELLED: 'CANCELLED',
  /** 输出因 length / max_output_tokens 截断（可重试的临时错误，由 core 映射）。 */
  TRUNCATED: 'MODEL_TRUNCATED',
  /** 供应商内容过滤拦截（不可重试）。 */
  CONTENT_FILTER: 'MODEL_CONTENT_FILTER',
  /** 测试替身脚本耗尽（仅 FakeLlmAdapter 使用）。 */
  FAKE_EXHAUSTED: 'FAKE_SCRIPT_EXHAUSTED',
} as const

export type LlmErrorCode = (typeof LLM_ERROR_CODES)[keyof typeof LLM_ERROR_CODES]

export interface LlmErrorInfo {
  code: string
  message: string
  retryable: boolean
  status?: number
}

/** 把归一化错误包装成流事件。 */
export function errorEvent(error: LlmErrorInfo): Extract<ModelStreamEvent, { type: 'error' }> {
  return { type: 'error', error }
}

/** 通用密钥/令牌脱敏（用于不持有具体 apiKey 的文本，如工具参数预览与日志性文本）。 */
const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\bsk-[A-Za-z0-9_-]{8,}\b/g, 'sk-***'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer ***'],
  [/\b(api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|secret|password|passwd|credential)\b(\s*["']?\s*[:=]\s*["']?)[A-Za-z0-9._~+/=-]{6,}/gi, '$1$2***'],
]

export function redactSecrets(text: string): string {
  let out = text
  for (const [pattern, replacement] of SECRET_PATTERNS) out = out.replace(pattern, replacement)
  return out
}

/** 先精确替换当前请求使用的 apiKey，再套用通用模式。 */
export function redactSecret(text: string, secret?: string): string {
  let out = text
  if (typeof secret === 'string' && secret.length >= 4) {
    out = out.split(secret).join('***')
  }
  return redactSecrets(out)
}

/** 把错误消息压成单行并限长（默认 500 字符），避免把供应商整段响应体写进事件。 */
export function clipMessage(text: string, max = 500): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, Math.max(0, max - 1))}…`
}

/** 上下文超限的常见报错特征（中英文供应商）。 */
const OVERFLOW_PATTERNS: RegExp[] = [
  /context[_\s-]?length/i,
  /context[_\s-]?window/i,
  /maximum context/i,
  /too many tokens/i,
  /prompt (?:is )?too long/i,
  /input (?:is )?too long/i,
  /reduce the length of the messages/i,
  /token limit/i,
  /max(?:imum)?[_\s-]*(?:context|input)[_\s-]*(?:tokens?|length)/i,
  /(?:context|input)[_\s-]*(?:tokens?|length).{0,24}(?:exceed|too (?:long|large)|limit)/i,
  /(?:exceed|over|beyond).{0,24}(?:context|token limit)/i,
  /(?:超出|超过).{0,10}(?:上下文|窗口|最大长度|token)/i,
  /上下文.{0,10}(?:超|过长|超过|上限|溢出)/,
]

export function isOverflowMessage(text: string): boolean {
  return OVERFLOW_PATTERNS.some((pattern) => pattern.test(text))
}

/** 从任意供应商错误载荷里提取可读信息。 */
export interface ProviderErrorHints {
  message: string
  code?: string
  type?: string
  status?: number
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 兼容 `{error:{message,code,type}}`、`{error:"..."}`、`{message,code,type}`、`{detail}` 等常见形状。 */
export function extractProviderError(payload: unknown): ProviderErrorHints | undefined {
  if (payload === null || payload === undefined) return undefined
  if (typeof payload === 'string') return { message: payload }
  const record = asRecord(payload)
  if (!record) return undefined
  const nested = record.error
  if (nested !== null && nested !== undefined) {
    const nestedRecord = asRecord(nested)
    if (nestedRecord) {
      const message =
        asString(nestedRecord.message) ??
        asString(nestedRecord.msg) ??
        asString(nestedRecord.detail) ??
        asString(nestedRecord.error) ??
        asString(nestedRecord.code) ??
        ''
      return {
        message,
        code: asString(nestedRecord.code) ?? asString(nestedRecord.type),
        type: asString(nestedRecord.type),
        status: asNumber(nestedRecord.status) ?? asNumber(nestedRecord.status_code),
      }
    }
    if (typeof nested === 'string') {
      return {
        message: nested,
        code: asString(record.code) ?? asString(record.type),
        type: asString(record.type),
      }
    }
  }
  const message =
    asString(record.message) ??
    asString(record.msg) ??
    asString(record.detail) ??
    asString(record.error_description) ??
    ''
  const code = asString(record.code) ?? asString(record.type)
  const type = asString(record.type)
  if (message !== '' || code !== undefined || type !== undefined) {
    return { message: message !== '' ? message : (code ?? ''), code, type, status: asNumber(record.status) }
  }
  return undefined
}

const RATE_LIMIT_RE = /rate[_\s-]?limit|too many requests|throttl|request.{0,8}too (?:many|frequent)|quota|频率|限流|请求过多|429/i
const AUTH_RE = /auth|api[_\s-]?key|unauthorized|forbidden|permission|credential|invalid[_\s-]?token|access[_\s-]?denied|insufficient[_\s-]?balance|余额|billing|无效.{0,4}(?:密钥|key|令牌)/i
const CONTENT_FILTER_RE = /content[_\s-]?filter|safety|moderation|policy|敏感|审核|违规/i
const UNAVAILABLE_RE = /server[_\s-]?error|overload|service[_\s-]?unavailable|temporar|try again|timeout|timed[_\s-]?out|internal[_\s-]?error|bad gateway|upstream|unavailable|system[_\s-]?busy|连接|网络|超时/i
const INVALID_RE = /invalid|bad[_\s-]?request|malformed|validation|unsupported|not[_\s-]?found|does not exist|参数|不支持/i

function fallbackByStatus(status: number | undefined): LlmErrorInfo {
  if (status === 429) return { code: LLM_ERROR_CODES.RATE_LIMITED, message: '模型请求被限流', retryable: true, status }
  if (status === 401 || status === 403 || status === 402) {
    return { code: LLM_ERROR_CODES.AUTH, message: '模型鉴权失败', retryable: false, status }
  }
  if (status !== undefined && status >= 500) {
    return { code: LLM_ERROR_CODES.UNAVAILABLE, message: '模型服务暂时不可用', retryable: true, status }
  }
  if (status !== undefined && status >= 400) {
    return { code: LLM_ERROR_CODES.INVALID_RESPONSE, message: '模型请求被拒绝', retryable: false, status }
  }
  // 既无明确特征也无状态码：按可重试的暂时性错误处理
  return { code: LLM_ERROR_CODES.UNAVAILABLE, message: '模型请求失败', retryable: true }
}

/**
 * 对“流内错误 / response.failed / error 事件”的归一化。
 * 优先按错误码与消息中的语义特征分类，其次才按 HTTP 状态兜底。
 */
export function classifyProviderError(
  payload: unknown,
  options: { fallbackMessage?: string; status?: number; apiKey?: string } = {},
): LlmErrorInfo {
  const hints = extractProviderError(payload) ?? { message: '' }
  const rawMessage = hints.message !== '' ? hints.message : (options.fallbackMessage ?? '模型返回错误')
  const message = clipMessage(redactSecret(rawMessage, options.apiKey), 500)
  const haystack = `${hints.code ?? ''} ${hints.type ?? ''} ${hints.message}`
  const status = hints.status ?? options.status

  if (isOverflowMessage(haystack)) {
    return { code: LLM_ERROR_CODES.OVERFLOW, message, retryable: false, status: status ?? 400 }
  }
  if (RATE_LIMIT_RE.test(haystack)) {
    return { code: LLM_ERROR_CODES.RATE_LIMITED, message, retryable: true, status: status ?? 429 }
  }
  if (AUTH_RE.test(haystack)) {
    return { code: LLM_ERROR_CODES.AUTH, message, retryable: false, status: status ?? 401 }
  }
  if (CONTENT_FILTER_RE.test(haystack)) {
    return { code: LLM_ERROR_CODES.CONTENT_FILTER, message, retryable: false, status }
  }
  if (UNAVAILABLE_RE.test(haystack)) {
    return { code: LLM_ERROR_CODES.UNAVAILABLE, message, retryable: true, status: status ?? 503 }
  }
  if (INVALID_RE.test(haystack)) {
    return { code: LLM_ERROR_CODES.INVALID_RESPONSE, message, retryable: false, status: status ?? 400 }
  }
  const fallback = fallbackByStatus(status)
  return { ...fallback, message, ...(status !== undefined ? { status } : {}) }
}

/**
 * HTTP 非 2xx 响应的错误映射：
 * - 429 → MODEL_RATE_LIMITED（可重试）
 * - 401/403/402 → MODEL_AUTH（不可重试）
 * - 400/413/422 且消息为上下文超限 → MODEL_OVERFLOW（不可重试；core 会直接失败）
 * - 5xx / 408 / 409 / 425 → MODEL_UNAVAILABLE（可重试）
 * - 其他 4xx → MODEL_INVALID_RESPONSE（不可重试）
 */
export function mapHttpError(status: number, bodyText: string, apiKey?: string): LlmErrorInfo {
  const raw = typeof bodyText === 'string' ? bodyText : ''
  let payload: unknown
  try {
    payload = JSON.parse(raw)
  } catch {
    payload = undefined
  }
  const hints = extractProviderError(payload) ?? (raw.trim() !== '' ? { message: raw } : undefined)
  const rawMessage = hints?.message && hints.message !== '' ? hints.message : `模型请求失败（HTTP ${status}）`
  const message = clipMessage(redactSecret(rawMessage, apiKey), 500)
  const haystack = `${hints?.code ?? ''} ${hints?.type ?? ''} ${hints?.message ?? ''}`

  if (status === 429) return { code: LLM_ERROR_CODES.RATE_LIMITED, message, retryable: true, status }
  if (status === 401 || status === 403 || status === 402) {
    return { code: LLM_ERROR_CODES.AUTH, message, retryable: false, status }
  }
  if (isOverflowMessage(haystack) || status === 413) {
    return { code: LLM_ERROR_CODES.OVERFLOW, message, retryable: false, status: status === 413 ? 413 : 400 }
  }
  if (status === 400 || status === 422 || status === 404) {
    return { code: LLM_ERROR_CODES.INVALID_RESPONSE, message, retryable: false, status }
  }
  if (status === 408 || status === 409 || status === 425) {
    return { code: LLM_ERROR_CODES.UNAVAILABLE, message, retryable: true, status }
  }
  if (status >= 500) return { code: LLM_ERROR_CODES.UNAVAILABLE, message, retryable: true, status }
  if (status >= 400) return { code: LLM_ERROR_CODES.INVALID_RESPONSE, message, retryable: false, status }
  return classifyProviderError(payload ?? raw, { status, apiKey })
}

/** 把 fetch / 读取流时抛出的任意异常转成可读文本（不含请求头与密钥）。 */
export function describeUnknownError(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as Error & { cause?: unknown }).cause
    if (cause instanceof Error && cause.message && cause.message !== error.message) {
      return `${error.message}: ${cause.message}`
    }
    return error.message
  }
  return String(error)
}
