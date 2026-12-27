/**
 * 「未改初始口令」门槛守卫 —— DES-21 步 3（REQ-01 规则③、REQ-05 规则⑤、DES-31）。
 *
 * 规则：
 * - 会话主体 `must_change_pwd = 1` 时，除「改密接口」与「退出登录」外一律拒绝，返回
 *   `E_MUST_CHANGE_PWD`（403，文案「请先修改初始口令后再继续使用」）；
 * - 判定依据是**本次请求回库取到的账号当前 `must_change_pwd`**（`request.auth.subject.mustChangePwd`，
 *   由 `guards/session.ts` 的联表查询带回，不缓存）；
 * - 顺序：步 1（会话有效 + 凭据版本一致）先于步 3 —— 两者同时命中时返回 `E_SESSION_EXPIRED`（DES-21）。
 *
 * 分层：L2 guard。本模块依赖 `session.ts`（单向），不被 `session.ts` 依赖，无循环导入。
 */

import { AppError } from '../errors';
import { getAuth, requireSession, type AuthContext, type GuardContext, type GuardPreHandler } from './session';

/**
 * 「未改初始口令」状态下仍可访问的接口路径白名单（REQ-01 规则③、REQ-05 规则⑤、DES-21 步 3）。
 * 这些接口由 `routes/auth.ts` 直接使用 `requireSession`（仅步 1），不叠加步 3 门槛。
 */
export const MUST_CHANGE_PWD_EXEMPT_PATHS: readonly string[] = Object.freeze([
  '/api/auth/me',
  '/api/auth/password/change',
  '/api/auth/logout',
]);

/** 路径是否属于「未改初始口令」可访问的白名单（忽略查询串与尾部斜杠）。 */
export function isMustChangePwdExemptPath(url: string): boolean {
  const pathname = url.split('?')[0].split('#')[0].replace(/\/+$/, '');
  return MUST_CHANGE_PWD_EXEMPT_PATHS.includes(pathname);
}

/** 步 3 断言：主体仍处于「未改初始口令」状态时抛 `E_MUST_CHANGE_PWD`（403）。 */
export function assertPwdChanged(auth: AuthContext): void {
  if (auth.subject.mustChangePwd) {
    throw new AppError('E_MUST_CHANGE_PWD', 'DEFAULT');
  }
}

/**
 * 步 1 + 步 3 组合守卫（不带命名空间限制）。
 * 用于「任何已登录主体都必须已改初始口令」的通用接口；管理端 / 读者端接口请用
 * `rbac.ts` 的 `requireAdmin` / `requireReader`（已含步 2/4 与步 3）。
 */
export function requirePwdChanged(ctx: GuardContext): GuardPreHandler {
  const base = requireSession(ctx);
  return async (request, reply): Promise<void> => {
    await base(request, reply); // 步 1（E_SESSION_EXPIRED 优先于步 3）
    assertPwdChanged(getAuth(request)); // 步 3
  };
}
