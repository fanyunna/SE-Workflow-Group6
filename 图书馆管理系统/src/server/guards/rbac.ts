/**
 * 访问控制守卫 —— DES-21 步 2（入口命名空间匹配）、步 4（角色）、步 5（数据归属）与 DES-81。
 *
 * 五步守卫顺序固定（DES-21，命中即返回唯一码）：
 *   1. 会话有效 + 凭据版本回库比对（`session.ts` `authenticate`）→ `E_SESSION_EXPIRED`（401）
 *   2. 命名空间匹配：`/api/admin/*` 仅管理员，`/api/reader/*` 仅读者 → `E_FORBIDDEN`（403）
 *   3. 未改初始口令门槛（`mustChangePwd.ts`）→ `E_MUST_CHANGE_PWD`（403）
 *   4. 角色：读者不得触达管理端；管理员不代读读者通知 → `E_FORBIDDEN`（403）
 *   5. 数据归属：读者仅本人借阅 / 预约 / 罚款 / 通知 → `E_FORBIDDEN`（403）
 *
 * 要点：
 * - 步 1 优先于步 3：`requireAdmin` / `requireReader` 先执行步 1，再执行步 2/4，最后执行步 3；
 * - 越权统一 `E_FORBIDDEN`，不泄露对象是否存在（DES-81）：数据归属判定先做归属校验再看存在性；
 * - 分层：L2 guard；依赖 `session.ts` 与 `mustChangePwd.ts`（单向，无循环导入）。
 */

import { AppError } from '../errors';
import { assertPwdChanged } from './mustChangePwd';
import { getAuth, requireSession, type AuthContext, type GuardContext, type GuardPreHandler, type SubjectType } from './session';

/** 接口命名空间分类（DES-21 步 2、DES-81 入口分离）。 */
export type ApiNamespace = 'admin' | 'reader' | 'public' | 'other';

/** 按请求 URL 判定命名空间：`/api/admin/*` → admin，`/api/reader/*` → reader，`/api/books*` → public。 */
export function namespaceOfUrl(url: string): ApiNamespace {
  const pathname = url.split('?')[0].split('#')[0];
  if (pathname === '/api/admin' || pathname.startsWith('/api/admin/')) return 'admin';
  if (pathname === '/api/reader' || pathname.startsWith('/api/reader/')) return 'reader';
  if (pathname === '/api/books' || pathname.startsWith('/api/books/')) return 'public';
  return 'other';
}

/** 步 2 + 步 4：入口命名空间与角色必须与主体类型匹配（不匹配 → `E_FORBIDDEN`，不提示对象是否存在）。 */
export function assertNamespace(auth: AuthContext, required: SubjectType): void {
  if (auth.subject.type !== required) {
    throw new AppError('E_FORBIDDEN', 'DEFAULT');
  }
}

/** 步 4：角色断言（读者不得触达管理端；管理员不代读读者通知）。与 `assertNamespace` 同口径。 */
export function assertRole(auth: AuthContext, required: SubjectType): void {
  assertNamespace(auth, required);
}

/**
 * 步 5：数据归属断言 —— 读者仅可访问 `ownerReaderId` 本人的数据。
 * 越权统一 `E_FORBIDDEN`（不泄露对象是否存在，DES-81）：调用方应先调用本函数，再判断对象存在性。
 * 管理员会话访问读者专属数据时同样拒绝（管理员不代读读者通知等）。
 */
export function assertOwnership(auth: AuthContext, ownerReaderId: number): void {
  if (auth.subject.type !== 'reader' || auth.subject.id !== ownerReaderId) {
    throw new AppError('E_FORBIDDEN', 'DEFAULT');
  }
}

export interface RoleGuardOptions {
  /** 跳过步 3「未改初始口令」门槛（默认 false：必须已改初始口令） */
  allowMustChangePwd?: boolean;
}

function requireRole(
  ctx: GuardContext,
  required: SubjectType,
  options: RoleGuardOptions,
): GuardPreHandler {
  const base = requireSession(ctx);
  return async (request, reply): Promise<void> => {
    await base(request, reply); // 步 1（E_SESSION_EXPIRED 优先于步 3）
    const auth = getAuth(request);
    assertNamespace(auth, required); // 步 2 + 步 4 → E_FORBIDDEN
    if (options.allowMustChangePwd !== true) {
      assertPwdChanged(auth); // 步 3 → E_MUST_CHANGE_PWD
    }
  };
}

/**
 * 管理端接口守卫（`/api/admin/*`）：步 1 → 步 2/4（仅管理员会话）→ 步 3（未改初始口令门槛）。
 * 用法：`app.get('/api/admin/xxx', { preHandler: requireAdmin(ctx) }, handler)`。
 */
export function requireAdmin(ctx: GuardContext, options: RoleGuardOptions = {}): GuardPreHandler {
  return requireRole(ctx, 'admin', options);
}

/**
 * 读者端接口守卫（`/api/reader/*`）：步 1 → 步 2/4（仅读者会话）→ 步 3（未改初始口令门槛）。
 * 步 5（数据归属）由各 service 用 `assertOwnership` 判定。
 */
export function requireReader(ctx: GuardContext, options: RoleGuardOptions = {}): GuardPreHandler {
  return requireRole(ctx, 'reader', options);
}
