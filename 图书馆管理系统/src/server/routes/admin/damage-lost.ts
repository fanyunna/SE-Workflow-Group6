/**
 * 管理端损坏 / 丢失 / 找回路由（DES-36、DES-45、DES-77；REQ-27，L1 路由层）。
 *
 * | 方法 | 路径 | 守卫 | 成功响应 |
 * | --- | --- | --- | --- |
 * | POST | /api/admin/copies/:id/damage   | requireAdmin | 200 `{ data: DamageRegistrationResult }`（body `{ loanId?, note? }`） |
 * | POST | /api/admin/damages/:id/resolve | requireAdmin | 200 `{ data: DamageResolveResult }`（`:id` 为**副本 ID**） |
 * | POST | /api/admin/copies/:id/lost     | requireAdmin | 200 `{ data: LostRegistrationResult }`（含预约两分支摘要） |
 * | POST | /api/admin/copies/:id/found    | requireAdmin | 200 `{ data: FoundResult }`（已失效预约不恢复） |
 *
 * 约定：
 * - 全部路由挂 `requireAdmin(ctx)`（步 1 会话 → 步 2/4 仅管理员 → 步 3 未改初始口令门槛）；
 * - 处置类接口 `data` 为 camelCase 摘要对象（含 `summary` 可读文本与明细字段），供 A-5 页面
 *   `summaryEntries(outcome.data)` 原样展示；
 * - `POST /api/admin/damages/:id/resolve` 的 `:id` 为**副本 ID**（与 A-5「损坏记录 ID」入参一致）；
 * - 路由层只做参数透传，业务判断在 `services/fine.ts`（DES-11）；
 * - 失败响应体为统一 `{ code, message, field?, details? }`，由 `registerErrorHandler` 统一输出。
 *
 * 装配方式（T-10 在 `routes/index.ts` 调用）：`registerDamageLostAdminRoutes(app, ctx)`。
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../../app';
import { requireAdmin } from '../../guards/rbac';
import { registerDamage, registerFound, registerLost, resolveDamage } from '../../services/fine';

function bodyOf(request: FastifyRequest): Record<string, unknown> {
  const body = request.body;
  return typeof body === 'object' && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

function idOf(request: FastifyRequest): unknown {
  const params = request.params as { id?: unknown } | undefined;
  return params?.id;
}

export function registerDamageLostAdminRoutes(app: FastifyInstance, ctx: AppContext): void {
  // 步 1（会话）→ 步 2/4（仅管理员）→ 步 3（未改初始口令门槛）
  const adminOnly = requireAdmin(ctx);

  // POST /api/admin/copies/:id/damage —— 登记损坏（damage_flag → 未处理，副本状态不变；关联借阅可空）
  app.post('/api/admin/copies/:id/damage', { preHandler: adminOnly }, async (request, reply) => {
    reply.code(200).send({ data: registerDamage(ctx.db, idOf(request), bodyOf(request)) });
  });

  // POST /api/admin/damages/:id/resolve —— 损坏标记置已处理（:id 为副本 ID）
  app.post('/api/admin/damages/:id/resolve', { preHandler: adminOnly }, async (request, reply) => {
    reply.code(200).send({ data: resolveDamage(ctx.db, idOf(request), bodyOf(request)) });
  });

  // POST /api/admin/copies/:id/lost —— 丢失登记（丢失结案 + 罚款 + 锁定副本丢失两分支，同事务）
  app.post('/api/admin/copies/:id/lost', { preHandler: adminOnly }, async (request, reply) => {
    reply.code(200).send({ data: registerLost(ctx.db, idOf(request), bodyOf(request)) });
  });

  // POST /api/admin/copies/:id/found —— 找回（仅 丢失 → 在馆；已失效预约不恢复）
  app.post('/api/admin/copies/:id/found', { preHandler: adminOnly }, async (request, reply) => {
    reply.code(200).send({ data: registerFound(ctx.db, idOf(request), bodyOf(request)) });
  });
}
