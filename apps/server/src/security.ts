import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { CSRF_HEADER, IDEMPOTENCY_HEADER, SESSION_COOKIE } from '@se-workflow/contracts'
import { ApiError } from './errors.js'

export interface SessionInfo {
  sessionId: string
  csrfToken: string
  createdAt: number
}

export interface SecurityOptions {
  /** 额外允许的非回环 Origin（例如自定义开发域名）；默认只允许回环地址。 */
  allowedOrigins?: string[]
  /** 会话有效期（毫秒），默认 12 小时。 */
  sessionTtlMs?: number
  now?: () => Date
}

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

function hostnameOf(hostHeader: string | undefined): string {
  if (!hostHeader) return ''
  try {
    return new URL(`http://${hostHeader}`).hostname
  } catch {
    return ''
  }
}

function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_HOSTNAMES.has(hostname) || hostname === '::1' || hostname.startsWith('127.')
}

function originHostname(origin: string | undefined): string | null {
  if (!origin) return null
  try {
    return new URL(origin).hostname
  } catch {
    return null
  }
}

/**
 * 本机服务安全边界：只接受回环 Host 与回环 Origin、同源会话 Cookie、写请求 CSRF 令牌与幂等键。
 * 这是单用户本机应用，不是多用户远程服务；不信任浏览器传入的 Agent 身份。
 */
export class SecurityManager {
  private readonly sessions = new Map<string, SessionInfo>()
  private readonly secret = randomBytes(32).toString('hex')
  private readonly allowedOrigins: Set<string>
  private readonly sessionTtlMs: number
  private readonly now: () => Date

  constructor(options: SecurityOptions = {}) {
    this.allowedOrigins = new Set(options.allowedOrigins ?? [])
    this.sessionTtlMs = options.sessionTtlMs ?? 12 * 60 * 60 * 1000
    this.now = options.now ?? (() => new Date())
  }

  private prune(): void {
    const now = this.now().getTime()
    for (const [id, info] of this.sessions) {
      if (now - info.createdAt > this.sessionTtlMs) this.sessions.delete(id)
    }
  }

  issueSession(): { session: SessionInfo; cookie: string } {
    this.prune()
    const sessionId = randomBytes(18).toString('base64url')
    const csrfToken = randomBytes(24).toString('base64url')
    const info: SessionInfo = { sessionId, csrfToken, createdAt: this.now().getTime() }
    this.sessions.set(sessionId, info)
    const sig = createHmac('sha256', this.secret).update(sessionId).digest('base64url')
    const cookie = `${SESSION_COOKIE}=${sessionId}.${sig}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(this.sessionTtlMs / 1000)}`
    return { session: info, cookie }
  }

  parseSessionCookie(cookieHeader: string | undefined): string | null {
    if (!cookieHeader) return null
    for (const part of cookieHeader.split(';')) {
      const idx = part.indexOf('=')
      if (idx < 0) continue
      const name = part.slice(0, idx).trim()
      if (name !== SESSION_COOKIE) continue
      const value = part.slice(idx + 1).trim()
      const dot = value.lastIndexOf('.')
      if (dot <= 0) return null
      const sid = value.slice(0, dot)
      const sig = value.slice(dot + 1)
      const expected = createHmac('sha256', this.secret).update(sid).digest('base64url')
      if (sig.length !== expected.length) return null
      try {
        if (!timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null
      } catch {
        return null
      }
      return sid
    }
    return null
  }

  getSessionFromRequest(req: FastifyRequest): SessionInfo | null {
    this.prune()
    const sid = this.parseSessionCookie(req.headers.cookie)
    if (!sid) return null
    return this.sessions.get(sid) ?? null
  }

  /** 校验 Host 与 Origin（用于所有 /api 请求）。 */
  assertRequestSource(req: FastifyRequest): void {
    const host = hostnameOf(req.headers.host)
    if (!isLoopbackHostname(host)) {
      throw new ApiError('HOST_FORBIDDEN', '本机服务只接受回环地址的 Host 请求')
    }
    const origin = req.headers.origin
    if (origin !== undefined) {
      const originHost = originHostname(origin)
      const allowed = origin !== '' && (originHost !== null && (isLoopbackHostname(originHost) || this.allowedOrigins.has(origin)))
      if (!allowed) {
        throw new ApiError('ORIGIN_FORBIDDEN', '跨源请求被拒绝；本机服务只接受同源或回环来源')
      }
    }
  }

  /** 校验会话存在（除 GET /session 外的 /api 请求）。 */
  requireSession(req: FastifyRequest): SessionInfo {
    const session = this.getSessionFromRequest(req)
    if (!session) throw new ApiError('UNAUTHORIZED', '缺少或已失效的本机会话；请刷新页面重新建立会话')
    return session
  }

  /** 写请求校验：会话 + CSRF 令牌 + 幂等键。 */
  assertMutation(req: FastifyRequest): { session: SessionInfo; idempotencyKey: string } {
    this.assertRequestSource(req)
    const session = this.requireSession(req)
    const csrf = req.headers[CSRF_HEADER]
    const token = Array.isArray(csrf) ? csrf[0] : csrf
    if (!token) throw new ApiError('CSRF_INVALID', '缺少写请求防伪令牌（x-csrf-token）')
    const expected = Buffer.from(session.csrfToken)
    const actual = Buffer.from(token)
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      throw new ApiError('CSRF_INVALID', '写请求防伪令牌无效；请刷新页面重新建立会话')
    }
    const rawKey = req.headers[IDEMPOTENCY_HEADER]
    const key = Array.isArray(rawKey) ? rawKey[0] : rawKey
    if (!key || key.trim().length === 0) {
      throw new ApiError('IDEMPOTENCY_REQUIRED', '变更请求必须携带 Idempotency-Key')
    }
    if (key.length > 200) throw new ApiError('BAD_REQUEST', 'Idempotency-Key 过长（最多 200 字符）')
    return { session, idempotencyKey: key.trim() }
  }
}
