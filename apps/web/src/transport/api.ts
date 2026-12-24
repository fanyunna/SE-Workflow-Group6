import { API_PREFIX, DEFAULT_ERROR_STATUS } from '@se-workflow/contracts'
import type { ApiErrorBody, ErrorCode } from '@se-workflow/contracts'

/**
 * 本机 API 客户端：同源 cookie 会话 + CSRF + 每次用户操作一个幂等键。
 * 所有错误统一抛出 ApiError（含 code / message / requestId / retryable / details）。
 */

let csrfToken: string | null = null
let sessionPromise: Promise<SessionResponse> | null = null

export interface SessionResponse {
  csrfToken: string
  authenticated: boolean
}

export class ApiError extends Error {
  readonly code: ErrorCode | string
  readonly status: number
  readonly requestId: string
  readonly retryable: boolean
  readonly details?: Record<string, unknown>
  readonly body?: unknown

  constructor(init: {
    code: ErrorCode | string
    message: string
    status?: number
    requestId?: string
    retryable?: boolean
    details?: Record<string, unknown>
    body?: unknown
  }) {
    super(init.message)
    this.name = 'ApiError'
    this.code = init.code
    this.status = init.status ?? statusOfCode(init.code)
    this.requestId = init.requestId ?? '-'
    this.retryable = init.retryable ?? false
    this.details = init.details
    this.body = init.body
  }

  get isStale(): boolean {
    return this.code.startsWith('STALE_') || this.code === 'TASK_REVISION_CHANGED'
  }

  get isConflict(): boolean {
    return this.status === 409
  }
}

function statusOfCode(code: string): number {
  return (DEFAULT_ERROR_STATUS as Record<string, number>)[code] ?? 0
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError
}

export function isStaleError(error: unknown): boolean {
  return error instanceof ApiError && error.isStale
}

export function getCsrfToken(): string | null {
  return csrfToken
}

export function setCsrfToken(token: string | null): void {
  csrfToken = token
  if (token === null) sessionPromise = null
}

export function resetSession(): void {
  csrfToken = null
  sessionPromise = null
}

export function newIdempotencyKey(): string {
  const cryptoObj = globalThis.crypto
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID()
  }
  return `idem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

export function buildUrl(path: string, query?: Record<string, string | number | boolean | undefined | null>): string {
  const url = path.startsWith('/api/') ? path : `${API_PREFIX}${path.startsWith('/') ? '' : '/'}${path}`
  if (!query) return url
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue
    params.set(key, String(value))
  }
  const qs = params.toString()
  return qs ? `${url}${url.includes('?') ? '&' : '?'}${qs}` : url
}

async function parseErrorResponse(res: Response): Promise<ApiError> {
  let body: unknown = undefined
  let text = ''
  try {
    text = await res.text()
    if (text) body = JSON.parse(text)
  } catch {
    body = undefined
  }
  const headerRequestId = res.headers.get('x-request-id') ?? undefined
  if (body && typeof body === 'object') {
    const b = body as Partial<ApiErrorBody> & { error?: Partial<ApiErrorBody> }
    const envelope = b.error && typeof b.error === 'object' ? b.error : b
    const code = typeof envelope.code === 'string' ? envelope.code : statusToFallbackCode(res.status)
    return new ApiError({
      code,
      message: typeof envelope.message === 'string' && envelope.message ? envelope.message : `请求失败（HTTP ${res.status}）`,
      status: res.status,
      requestId: (typeof envelope.requestId === 'string' && envelope.requestId) || headerRequestId || '-',
      retryable: typeof envelope.retryable === 'boolean' ? envelope.retryable : res.status >= 500 || res.status === 429,
      details: envelope.details && typeof envelope.details === 'object' ? (envelope.details as Record<string, unknown>) : undefined,
      body,
    })
  }
  return new ApiError({
    code: statusToFallbackCode(res.status),
    message: text && text.length < 300 ? text : `请求失败（HTTP ${res.status}）`,
    status: res.status,
    requestId: headerRequestId || '-',
    retryable: res.status >= 500 || res.status === 429,
    body,
  })
}

function statusToFallbackCode(status: number): string {
  switch (status) {
    case 400:
      return 'BAD_REQUEST'
    case 401:
      return 'UNAUTHORIZED'
    case 403:
      return 'FORBIDDEN'
    case 404:
      return 'NOT_FOUND'
    case 409:
      return 'CONFLICT'
    case 413:
      return 'PAYLOAD_TOO_LARGE'
    case 422:
      return 'VALIDATION_ERROR'
    case 429:
      return 'MODEL_RATE_LIMITED'
    case 503:
      return 'UNAVAILABLE'
    default:
      return 'INTERNAL'
  }
}

/** 拉取会话并保存 CSRF 令牌。页面启动时调用一次；写操作前会自动补齐。 */
export async function fetchSession(): Promise<SessionResponse> {
  let res: Response
  try {
    res = await fetch(buildUrl('/session'), {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
  } catch {
    throw new ApiError({
      code: 'UNAVAILABLE',
      message: '无法连接本地服务，请确认服务已启动后重试。',
      status: 0,
      requestId: '-',
      retryable: true,
    })
  }
  if (!res.ok) throw await parseErrorResponse(res)
  let data: unknown
  try {
    data = await res.json()
  } catch {
    throw new ApiError({
      code: 'INTERNAL',
      message: '会话响应不是有效的 JSON。',
      status: res.status,
      requestId: res.headers.get('x-request-id') ?? '-',
      retryable: true,
    })
  }
  const obj = data as Partial<SessionResponse> | null
  if (!obj || typeof obj.csrfToken !== 'string' || !obj.csrfToken) {
    throw new ApiError({
      code: 'UNAUTHORIZED',
      message: '会话响应缺少防伪令牌，无法提交写操作。',
      status: 401,
      requestId: res.headers.get('x-request-id') ?? '-',
    })
  }
  csrfToken = obj.csrfToken
  return { csrfToken: obj.csrfToken, authenticated: obj.authenticated !== false }
}

/** 写操作前确保已有 CSRF 令牌。并发调用共享同一个会话请求。 */
export async function ensureCsrfToken(): Promise<string> {
  if (csrfToken) return csrfToken
  if (!sessionPromise) {
    sessionPromise = fetchSession().finally(() => {
      sessionPromise = null
    })
  }
  const session = await sessionPromise
  return session.csrfToken
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface RequestOptions {
  method?: HttpMethod
  body?: unknown
  query?: Record<string, string | number | boolean | undefined | null>
  /** 同一次用户操作的幂等键；写操作未提供时自动生成。 */
  idempotencyKey?: string
  signal?: AbortSignal
  headers?: Record<string, string>
  /** 内部使用：CSRF 失效后只重试一次。 */
  allowCsrfRetry?: boolean
}

function isWrite(method: HttpMethod): boolean {
  return method !== 'GET'
}

async function rawRequest<T>(path: string, opts: RequestOptions): Promise<T> {
  const method = opts.method ?? 'GET'
  const idempotencyKey = isWrite(method) ? (opts.idempotencyKey ?? newIdempotencyKey()) : undefined
  const headers: Record<string, string> = { Accept: 'application/json', ...(opts.headers ?? {}) }
  if (isWrite(method)) {
    const token = await ensureCsrfToken()
    headers['x-csrf-token'] = token
    if (idempotencyKey) headers['idempotency-key'] = idempotencyKey
    if (opts.body !== undefined) headers['content-type'] = 'application/json'
  }
  let res: Response
  try {
    res = await fetch(buildUrl(path, opts.query), {
      method,
      credentials: 'same-origin',
      headers,
      body: isWrite(method) && opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new ApiError({
      code: 'UNAVAILABLE',
      message: '无法连接本地服务，请检查服务是否正在运行后重试。',
      status: 0,
      requestId: '-',
      retryable: true,
    })
  }
  if (!res.ok) {
    const err = await parseErrorResponse(res)
    // CSRF 失效（例如会话重启）时刷新令牌后按同一幂等键重试一次。
    if (err.code === 'CSRF_INVALID' && opts.allowCsrfRetry !== false && isWrite(method)) {
      resetSession()
      try {
        await fetchSession()
      } catch {
        throw err
      }
      return rawRequest<T>(path, { ...opts, idempotencyKey, allowCsrfRetry: false })
    }
    throw err
  }
  if (res.status === 204) return undefined as T
  const contentType = res.headers.get('content-type') ?? ''
  if (contentType.includes('application/json')) {
    try {
      return (await res.json()) as T
    } catch {
      throw new ApiError({
        code: 'INTERNAL',
        message: '服务端返回了无法解析的 JSON。',
        status: res.status,
        requestId: res.headers.get('x-request-id') ?? '-',
        retryable: true,
      })
    }
  }
  return (await res.text()) as unknown as T
}

/** 底层请求：GET 不带会话头，非 GET 自动补 CSRF 与幂等键。 */
export function apiRequest<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  return rawRequest<T>(path, opts)
}

export function apiGet<T>(
  path: string,
  query?: Record<string, string | number | boolean | undefined | null>,
  opts?: Omit<RequestOptions, 'method' | 'query' | 'body'>,
): Promise<T> {
  return rawRequest<T>(path, { ...opts, method: 'GET', query })
}

export function apiPost<T>(
  path: string,
  body?: unknown,
  opts?: Omit<RequestOptions, 'method' | 'body'>,
): Promise<T> {
  return rawRequest<T>(path, { ...opts, method: 'POST', body: body ?? {} })
}

export function apiPut<T>(path: string, body?: unknown, opts?: Omit<RequestOptions, 'method' | 'body'>): Promise<T> {
  return rawRequest<T>(path, { ...opts, method: 'PUT', body: body ?? {} })
}

export function apiPatch<T>(path: string, body?: unknown, opts?: Omit<RequestOptions, 'method' | 'body'>): Promise<T> {
  return rawRequest<T>(path, { ...opts, method: 'PATCH', body: body ?? {} })
}

/** 把未知错误转成可展示文案（含错误码与 requestId，便于排障）。 */
export function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    const parts = [error.message]
    if (error.code) parts.push(`错误码 ${error.code}`)
    if (error.requestId && error.requestId !== '-') parts.push(`requestId ${error.requestId}`)
    return parts.join(' · ')
  }
  if (error instanceof Error) return error.message
  return '发生未知错误'
}
