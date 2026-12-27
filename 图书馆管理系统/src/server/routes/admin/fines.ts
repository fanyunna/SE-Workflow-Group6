/**
 * 管理端罚款路由（DES-36、DES-43；REQ-24、REQ-25，L1 路由层）。
 *
 * | 方法 | 路径 | 守卫 | 成功响应 |
 * | --- | --- | --- | --- |
 * | GET  | /api/admin/fines            | requireAdmin | 200 `{ data: { items, totalAmountFen, unpaidAmountFen, paidAmountFen }, pagination }` |
 * | POST | /api/admin/fines/:id/payoff | requireAdmin | 200 `{ data: FinePayoffResult }`（核销，无撤销） |
 *
 * 约定：
 * - 全部路由挂 `requireAdmin(ctx)`（步 1 会话 → 步 2/4 仅管理员 → 步 3 未改初始口令门槛）；
 * - `GET /api/admin/fines` 的 `data` 为对象（`items` + 三项合计，按当前筛选全量、不受分页影响），
 *   与 A-7 页面 `api.admin.fines.listEnvelope` 的读法一致；`pagination` 另挂在响应包络上；
 * - 核销操作人 `paid_by` 取自会话主体（`getAuth(request).subject.id`），不接受请求体传入；
 * - 路由层只做参数透传，业务判断在 `services/fine.ts`（DES-11）；
 * - 失败响应体为统一 `{ code, message, field?, details? }`，由 `registerErrorHandler` 统一输出。
 *
 * 装配方式（T-10 在 `routes/index.ts` 调用）：`registerFinesAdminRoutes(app, ctx)`。
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../../app';
import { requireAdmin } from '../../guards/rbac';
import { getAuth, type AdminSubject } from '../../guards/session';
import { listAdminFines, payoffFine, type FineListQuery } from '../../services/fine';

function queryOf(request: FastifyRequest): Record<string, unknown> {
  const query = request.query;
  return typeof query === 'object' && query !== null ? (query as Record<string, unknown>) : {};
}

function idOf(request: FastifyRequest): unknown {
  const params = request.params as { id?: unknown } | undefined;
  return params?.id;
}

/** 取当前会话的管理员主体 id（核销 `paid_by` 的唯一来源；`requireAdmin` 已保证是管理员会话）。 */
function adminIdOf(request: FastifyRequest): number {
  const subject = getAuth(request).subject;
  if (subject.type !== 'admin') throw new Error('管理端路由的会话主体不是管理员');
  return (subject as AdminSubject).id;
}

export function registerFinesAdminRoutes(app: FastifyInstance, ctx: AppContext): void {
  // 步 1（会话）→ 步 2/4（仅管理员）→ 步 3（未改初始口令门槛）
  const adminOnly = requireAdmin(ctx);

  // GET /api/admin/fines —— 罚款列表 + 合计（证件号模糊 / 状态筛选 + 分页）
  app.get('/api/admin/fines', { preHandler: adminOnly }, async (request, reply) => {
    const result = listAdminFines(ctx.db, queryOf(request) as FineListQuery);
    reply.code(200).send({
      data: {
        items: result.items,
        totalAmountFen: result.totalAmountFen,
        unpaidAmountFen: result.unpaidAmountFen,
        paidAmountFen: result.paidAmountFen,
      },
      pagination: result.pagination,
    });
  });

  // POST /api/admin/fines/:id/payoff —— 核销（条件写；已缴 / 并发败者 E_FINE_ALREADY_PAID；无撤销）
  app.post('/api/admin/fines/:id/payoff', { preHandler: adminOnly }, async (request, reply) => {
    reply.code(200).send({ data: payoffFine(ctx.db, idOf(request), adminIdOf(request)) });
  });
}
