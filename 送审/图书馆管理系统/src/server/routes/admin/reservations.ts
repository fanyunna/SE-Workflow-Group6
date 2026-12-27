/**
 * 管理端预约路由（DES-44 管理端 3 行、DES-35、DES-74、DES-75；REQ-20～REQ-23，L1 路由层）。
 *
 * | 方法 | 路径 | 守卫 | 成功响应 |
 * | --- | --- | --- | --- |
 * | GET  | /api/admin/reservations             | requireAdmin | 200 `{ data: ReservationView[], pagination: { total, page, pageSize } }` |
 * | POST | /api/admin/reservations             | requireAdmin | 201 `{ data: ReservationView }`（代读者下单：`cardNo` 或 `readerId` + `biblioId`） |
 * | POST | /api/admin/reservations/:id/cancel  | requireAdmin | 200 `{ data: CancelReservationResult }`（取消 / 释放并顺延队首） |
 *
 * 约定：
 * - 全部路由挂 `requireAdmin(ctx)`（DES-21 步 1 会话 → 步 2/4 仅管理员 → 步 3 未改初始口令门槛）；
 * - 路由层只做参数透传，业务判断在 `services/reservation.ts`（DES-11）；
 * - 取消「已到书待取」预约时，同事务释放锁定副本并顺延队首（`advanceQueue`），
 *   响应中的 `queueAdvanced` 给出顺延结果（被顺延预约 / 副本去向 / 通知编号）；
 * - 失败响应体为统一 `{ code, message, field?, details? }`，由 `registerErrorHandler` 统一输出。
 *
 * 装配方式（T-10 在 `routes/index.ts` 调用）：`registerReservationsAdminRoutes(app, ctx)`。
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../../app';
import { requireAdmin } from '../../guards/rbac';
import {
  cancelReservationByAdmin,
  createReservationByAdmin,
  listAdminReservations,
  type CreateReservationByAdminInput,
  type ReservationListQuery,
} from '../../services/reservation';

function bodyOf(request: FastifyRequest): Record<string, unknown> {
  const body = request.body;
  return typeof body === 'object' && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

function queryOf(request: FastifyRequest): Record<string, unknown> {
  const query = request.query;
  return typeof query === 'object' && query !== null ? (query as Record<string, unknown>) : {};
}

function idOf(request: FastifyRequest): unknown {
  const params = request.params as { id?: unknown } | undefined;
  return params?.id;
}

export function registerReservationsAdminRoutes(app: FastifyInstance, ctx: AppContext): void {
  // 步 1（会话 + 凭据版本回库比对）→ 步 2/4（仅管理员）→ 步 3（未改初始口令门槛）
  const adminOnly = requireAdmin(ctx);

  // GET /api/admin/reservations —— 预约列表（状态 / 书目 / 证件号 / 姓名 / 书名筛选 + 分页；含队列位次）
  app.get('/api/admin/reservations', { preHandler: adminOnly }, async (request, reply) => {
    const result = listAdminReservations(ctx.db, queryOf(request) as ReservationListQuery);
    reply.code(200).send({ data: result.items, pagination: result.pagination });
  });

  // POST /api/admin/reservations —— 代读者下单（cardNo 或 readerId + biblioId；校验顺序同读者下单）
  app.post('/api/admin/reservations', { preHandler: adminOnly }, async (request, reply) => {
    const input = bodyOf(request) as CreateReservationByAdminInput;
    reply.code(201).send({ data: createReservationByAdmin(ctx.db, input) });
  });

  // POST /api/admin/reservations/:id/cancel —— 取消 / 释放（已到书待取 → 释放锁定副本并顺延队首）
  app.post('/api/admin/reservations/:id/cancel', { preHandler: adminOnly }, async (request, reply) => {
    reply.code(200).send({ data: cancelReservationByAdmin(ctx.db, idOf(request)) });
  });
}
