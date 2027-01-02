/**
 * 认证路由（DES-31、DES-41 前 5 行，L1 路由层）。
 *
 * | 方法 | 路径 | 守卫 | 说明 |
 * | --- | --- | --- | --- |
 * | POST | /api/auth/admin/login  | 匿名 | 管理员登录，写 HttpOnly Cookie `lib_sid` |
 * | POST | /api/auth/reader/login | 匿名 | 读者登录，写 HttpOnly Cookie `lib_sid` |
 * | POST | /api/auth/logout       | 步 1（仅会话） | 作废当前会话并清 Cookie |
 * | GET  | /api/auth/me           | 步 1（仅会话） | 主体信息、改密标记、未读通知数 |
 * | POST | /api/auth/password/change | 步 1（仅会话，含未改密状态） | 本人改密（仅新口令 + 确认口令） |
 *
 * 说明：
 * - 这 3 个「已登录」接口属于 DES-21 步 3 的白名单（`guards/mustChangePwd.ts` 的
 *   `MUST_CHANGE_PWD_EXEMPT_PATHS`），因此只挂 `requireSession`（步 1），**不**叠加未改密门槛；
 * - 登录响应体只含主体信息（含 `mustChangePassword`），**不含**会话令牌明文（令牌只进 `Set-Cookie`）；
 * - 成功响应体统一 `{ data: ... }`（DES-40）。
 *
 * 装配方式（T-10 在 `routes/index.ts` 调用）：
 *   `registerAuthRoutes(app, ctx)`。
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../app';
import { clearSessionCookie, cookieNameForRequest, getAuth, requireSession, setSessionCookie } from '../guards/session';
import {
  adminLogin,
  changeOwnPassword,
  getMe,
  logout,
  readerLogin,
  type AdminLoginInput,
  type ChangeOwnPasswordInput,
  type ReaderLoginInput,
} from '../services/auth';

/** 取请求体为普通对象（缺失 / 非对象 → 空对象，由 service 按字段报 E_VALIDATION）。 */
function bodyOf(request: FastifyRequest): Record<string, unknown> {
  const body = request.body;
  if (typeof body === 'object' && body !== null && !Array.isArray(body)) return body as Record<string, unknown>;
  return {};
}

export function registerAuthRoutes(app: FastifyInstance, ctx: AppContext): void {
  // 步 1 守卫（会话有效 + 凭据版本回库比对）；不含步 2 / 步 3
  const sessionOnly = requireSession(ctx);

  // POST /api/auth/admin/login —— 匿名，成功写当前站点对应的会话 Cookie
  app.post('/api/auth/admin/login', async (request, reply) => {
    const result = adminLogin(ctx.db, bodyOf(request) as AdminLoginInput);
    setSessionCookie(reply, result.token, cookieNameForRequest(request));
    reply.code(200).send({ data: result.subject });
  });

  // POST /api/auth/reader/login —— 匿名，成功写当前站点对应的会话 Cookie
  app.post('/api/auth/reader/login', async (request, reply) => {
    const result = readerLogin(ctx.db, bodyOf(request) as ReaderLoginInput);
    setSessionCookie(reply, result.token, cookieNameForRequest(request));
    reply.code(200).send({ data: result.subject });
  });

  // POST /api/auth/logout —— 步 1；作废当前会话并清当前站点 Cookie
  app.post('/api/auth/logout', { preHandler: sessionOnly }, async (request, reply) => {
    const auth = getAuth(request);
    logout(ctx.db, auth.sessionId);
    clearSessionCookie(reply, cookieNameForRequest(request));
    reply.code(200).send({ data: { loggedOut: true } });
  });

  // GET /api/auth/me —— 步 1；主体信息 + 改密标记 + 未读通知数
  app.get('/api/auth/me', { preHandler: sessionOnly }, async (request, reply) => {
    reply.code(200).send({ data: getMe(ctx.db, getAuth(request)) });
  });

  // POST /api/auth/password/change —— 步 1（未改密状态也可访问）；仅新口令 + 确认口令
  app.post('/api/auth/password/change', { preHandler: sessionOnly }, async (request, reply) => {
    const result = changeOwnPassword(ctx.db, getAuth(request), bodyOf(request) as ChangeOwnPasswordInput);
    reply.code(200).send({
      data: {
        subjectType: result.subjectType,
        subjectId: result.subjectId,
        mustChangePassword: result.mustChangePassword,
      },
    });
  });
}
