/**
 * 会话守卫 —— DES-21 步 1（会话有效 + 凭据版本回库比对）与 DES-80 会话安全。
 *
 * 职责：
 * - 从 Cookie `lib_sid` 读取 32 字节随机令牌（`crypto.randomBytes(32).toString('base64url')`）；
 * - 库内只存 `sha256(token)`（`session.token_hash`），Cookie 明文令牌永不落库、不写日志；
 * - 每次请求以**一次联表查询**（`repo/auth.ts` 的 `findSessionWithAccount`）回库比对
 *   `session.cred_version` 与账号当前 `cred_version`（不缓存，DES-80、REQ-02 规则⑤、DEC-05）；
 * - 滑动有效期 8 小时（`last_active_at + 8h`）：有效请求每次顺延（REQ-04 规则①）；
 * - 步 1 失败一律 `E_SESSION_EXPIRED`（401，中性文案「登录已失效，请重新登录」，不提示口令被重置）；
 *   步 1 优先于步 3（DES-21：凭据版本不一致 + 未改初始口令同时命中时返回 `E_SESSION_EXPIRED`）。
 *
 * 分层：L2 guard（DES-11）。本模块只调用 `repo/auth.ts` 的 prepared statement，不做业务编排；
 * 步 2/4（命名空间与角色）在 `rbac.ts`，步 3（未改密门槛）在 `mustChangePwd.ts`，
 * 步 5（数据归属）由 service 用 `rbac.assertOwnership` 判定。
 */

import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Database } from '../db/connection';
import { now, nowPlusMinutes } from '../domain/clock';
import { AppError } from '../errors';
import { findSessionWithAccount, touchSession, type ReaderStatus, type ReaderType, type SubjectType } from '../repo/auth';

// 主体类型等值域类型统一来自 `repo/auth.ts`，在 guard 层再导出便于路由 / service 只从 guards 取类型。
export type { ReaderStatus, ReaderType, SubjectType } from '../repo/auth';

/** 默认会话 Cookie 名（DES-80；单端口模式与 app.inject() 测试沿用）。 */
export const SESSION_COOKIE_NAME = 'lib_sid';
/** 双站点部署：用户端监听端口与独立会话 Cookie 名。 */
export const READER_SITE_PORT = 8080;
export const READER_SESSION_COOKIE_NAME = 'lib_reader_sid';
/** 双站点部署：管理端监听端口与独立会话 Cookie 名。 */
export const ADMIN_SITE_PORT = 8081;
export const ADMIN_SESSION_COOKIE_NAME = 'lib_admin_sid';
/**
 * 按请求到达的监听端口决定会话 Cookie 名，使同主机不同端口的两站点会话互不覆盖
 * （浏览器 Cookie 按域名+路径隔离、不按端口隔离，因此仅靠端口无法隔离同名 Cookie）。
 * 未绑定上述双站点端口（如 app.inject() 测试或单端口启动）时回退默认 `lib_sid`。
 */
export function requestSitePort(request: FastifyRequest): number | null {
  const localPort = request.raw?.socket?.localPort;
  if (typeof localPort === 'number' && localPort > 0) return localPort;
  const host = request.headers.host;
  if (typeof host === 'string') {
    const port = Number(host.split(':').pop());
    if (Number.isInteger(port) && port > 0 && port <= 65535) return port;
  }
  return null;
}

export function cookieNameForRequest(request: FastifyRequest): string {
  const port = requestSitePort(request);
  if (port === READER_SITE_PORT) return READER_SESSION_COOKIE_NAME;
  if (port === ADMIN_SITE_PORT) return ADMIN_SESSION_COOKIE_NAME;
  return SESSION_COOKIE_NAME;
}
/** 滑动有效期：无操作 8 小时失效（REQ-04 规则①）。 */
export const SESSION_TTL_MINUTES = 8 * 60;
export const SESSION_TTL_SECONDS = SESSION_TTL_MINUTES * 60;
export const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;
/** 会话令牌随机字节数（DES-80：32 字节）。 */
export const SESSION_TOKEN_BYTES = 32;

/** guard 所需的最小上下文（`AppContext` 结构化兼容，避免 guards → app 的运行时循环依赖）。 */
export interface GuardContext {
  db: Database;
}

/** 管理员会话主体（信息来自每次请求的联表查询，不缓存）。 */
export interface AdminSubject {
  type: 'admin';
  id: number;
  username: string;
  mustChangePwd: boolean;
  credVersion: number;
  lockedUntil: string | null;
}

/** 读者会话主体（信息来自每次请求的联表查询，不缓存）。 */
export interface ReaderSubject {
  type: 'reader';
  id: number;
  name: string;
  cardNoNorm: string;
  cardNoDisplay: string;
  readerType: ReaderType;
  status: ReaderStatus;
  mustChangePwd: boolean;
  credVersion: number;
  lockedUntil: string | null;
}

export type AuthSubject = AdminSubject | ReaderSubject;

/** 已认证会话（由 `requireSession` 挂到 `request.auth`，供路由 / service 读取）。 */
export interface AuthContext {
  sessionId: number;
  tokenHash: string;
  /** 会话快照版本（与账号当前 `cred_version` 比对一致） */
  credVersion: number;
  lastActiveAt: string;
  expiresAt: string;
  subject: AuthSubject;
}

export type SubjectOfType<T extends SubjectType> = T extends 'admin' ? AdminSubject : ReaderSubject;

declare module 'fastify' {
  interface FastifyRequest {
    /** 由 `guards/session.ts` 的 `requireSession` 注入；未经该守卫的请求为 `undefined`。 */
    auth?: AuthContext;
  }
}

// ---------------------------------------------------------------------------
// 令牌与 Cookie 工具（DES-80）
// ---------------------------------------------------------------------------

/** 生成会话令牌：32 字节随机 → base64url（43 字符）。仅下发到 Cookie，不写库、不写日志。 */
export function generateSessionToken(): string {
  return crypto.randomBytes(SESSION_TOKEN_BYTES).toString('base64url');
}

/** 令牌的库内存储形态：`sha256(token)` 十六进制（库内不存明文令牌，DES-80）。 */
export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

/** 解析 `Cookie` 请求头为键值表（不依赖第三方 cookie 中间件）。 */
export function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (typeof header !== 'string' || header.length === 0) return result;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    if (name === '') continue;
    let value = part.slice(index + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    try {
      result[name] = decodeURIComponent(value);
    } catch {
      result[name] = value;
    }
  }
  return result;
}

/** 从请求 Cookie 中读取会话令牌；未携带时返回 null。Cookie 名按请求端口派生。 */
export function readSessionToken(request: FastifyRequest, cookieName: string = cookieNameForRequest(request)): string | null {
  const raw = request.headers.cookie;
  const header = Array.isArray(raw) ? raw.join('; ') : raw;
  const token = parseCookies(header)[cookieName];
  return typeof token === 'string' && token.length > 0 ? token : null;
}

/** `Set-Cookie` 值：HttpOnly + SameSite=Lax + Path=/（DES-80）。 */
export function buildSessionCookie(token: string, cookieName: string = SESSION_COOKIE_NAME): string {
  return `${cookieName}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}`;
}

/** 清除会话 Cookie 的 `Set-Cookie` 值（退出登录）。 */
export function buildClearSessionCookie(cookieName: string = SESSION_COOKIE_NAME): string {
  return `${cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

/** 在响应上设置会话 Cookie（登录成功后调用）。 */
export function setSessionCookie(reply: FastifyReply, token: string, cookieName: string = SESSION_COOKIE_NAME): void {
  reply.header('Set-Cookie', buildSessionCookie(token, cookieName));
}

/** 在响应上清除会话 Cookie（退出登录时调用）。 */
export function clearSessionCookie(reply: FastifyReply, cookieName: string = SESSION_COOKIE_NAME): void {
  reply.header('Set-Cookie', buildClearSessionCookie(cookieName));
}

// ---------------------------------------------------------------------------
// 步 1：会话解析 + 凭据版本回库比对 + 滑动顺延
// ---------------------------------------------------------------------------

function expired(): AppError {
  return new AppError('E_SESSION_EXPIRED', 'DEFAULT');
}

/**
 * 步 1（DES-21、DES-80）：
 * 1. 取 Cookie 令牌并取 `sha256(token)`；无令牌 / 无会话行 → `E_SESSION_EXPIRED`；
 * 2. 滑动有效期：`now >= last_active_at + 8h` 或 `now >= expires_at` → `E_SESSION_EXPIRED`；
 * 3. 凭据版本回库比对：`session.cred_version` 必须等于账号当前 `cred_version` → 否则 `E_SESSION_EXPIRED`；
 * 4. 主体账号停用（读者 `status='停用'`）→ `E_ACCOUNT_DISABLED`（停用时同事务已作废全部会话，此为兜底）；
 * 5. 通过后顺延 `last_active_at = now`、`expires_at = now + 8h`，并把会话快照挂到 `request.auth`。
 *
 * 失败一律抛 `AppError`（统一出口，DES-11 L2、DES-48）。
 */
export function authenticate(ctx: GuardContext, request: FastifyRequest): AuthContext {
  const token = readSessionToken(request);
  if (token === null) throw expired();

  const tokenHash = hashSessionToken(token);
  const row = findSessionWithAccount(ctx.db, tokenHash);
  if (row === undefined) throw expired();

  const nowIso = now();
  const nowMs = Date.parse(nowIso);

  // 滑动 8 小时：以 last_active_at 为准（expires_at 冗余存一份，二者任一过期即失效）
  const lastActiveMs = Date.parse(row.last_active_at);
  if (!Number.isFinite(lastActiveMs) || nowMs >= lastActiveMs + SESSION_TTL_MS) throw expired();
  if (row.expires_at !== null) {
    const expiresMs = Date.parse(row.expires_at);
    if (!Number.isFinite(expiresMs) || nowMs >= expiresMs) throw expired();
  }

  let subject: AuthSubject;
  if (row.subject_type === 'admin') {
    if (row.admin_id === null || row.admin_cred_version === null || row.admin_username === null) throw expired();
    if (row.admin_cred_version !== row.session_cred_version) throw expired();
    subject = {
      type: 'admin',
      id: row.admin_id,
      username: row.admin_username,
      mustChangePwd: row.admin_must_change_pwd === 1,
      credVersion: row.admin_cred_version,
      lockedUntil: row.admin_locked_until,
    };
  } else if (row.subject_type === 'reader') {
    if (
      row.reader_id === null ||
      row.reader_cred_version === null ||
      row.reader_name === null ||
      row.reader_card_no_norm === null ||
      row.reader_card_no_display === null ||
      row.reader_type === null ||
      row.reader_status === null
    ) {
      throw expired();
    }
    if (row.reader_cred_version !== row.session_cred_version) throw expired();
    if (row.reader_status === '停用') throw new AppError('E_ACCOUNT_DISABLED', 'DEFAULT');
    subject = {
      type: 'reader',
      id: row.reader_id,
      name: row.reader_name,
      cardNoNorm: row.reader_card_no_norm,
      cardNoDisplay: row.reader_card_no_display,
      readerType: row.reader_type,
      status: row.reader_status,
      mustChangePwd: row.reader_must_change_pwd === 1,
      credVersion: row.reader_cred_version,
      lockedUntil: row.reader_locked_until,
    };
  } else {
    throw expired();
  }

  // 滑动顺延：有效请求刷新有效期（REQ-04 规则①）
  const expiresAt = nowPlusMinutes(SESSION_TTL_MINUTES);
  touchSession(ctx.db, row.session_id, nowIso, expiresAt);

  const auth: AuthContext = {
    sessionId: row.session_id,
    tokenHash,
    credVersion: row.session_cred_version,
    lastActiveAt: nowIso,
    expiresAt,
    subject,
  };
  request.auth = auth;
  return auth;
}

/** Fastify preHandler 形态的守卫签名。 */
export type GuardPreHandler = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;

/**
 * 步 1 守卫：只校验会话有效性与凭据版本（不叠加步 2 命名空间与步 3 未改密门槛）。
 * 适用于「未改初始口令也必须放行」的自服务接口：`/api/auth/me`、`/api/auth/password/change`、`/api/auth/logout`。
 * 需要步 2/3 的接口请用 `rbac.ts` 的 `requireAdmin` / `requireReader`，或 `mustChangePwd.ts` 的 `requirePwdChanged`。
 */
export function requireSession(ctx: GuardContext): GuardPreHandler {
  return async (request: FastifyRequest): Promise<void> => {
    authenticate(ctx, request);
  };
}

/** 取当前请求的已认证会话；未经 `requireSession` 或会话无效时抛 `E_SESSION_EXPIRED`。 */
export function getAuth(request: FastifyRequest): AuthContext {
  const auth = request.auth;
  if (auth === undefined) throw expired();
  return auth;
}
