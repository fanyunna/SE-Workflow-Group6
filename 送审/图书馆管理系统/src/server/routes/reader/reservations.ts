/**
 * 读者端预约路由（DES-44 读者端 3 行、DES-35、DES-74；REQ-20、REQ-21，L1 路由层）。
 *
 * | 方法 | 路径 | 守卫 | 成功响应 |
 * | --- | --- | --- | --- |
 * | GET  | /api/reader/reservations           | requireReader | 200 `{ data: ReservationView[], pagination: { total, page, pageSize } }` |
 * | POST | /api/reader/reservations           | requireReader | 201 `{ data: ReservationView }`（下单：`biblioId`） |
 * | POST | /api/reader/reservations/:id/cancel | requireReader | 200 `{ data: CancelReservationResult }`（取消本人预约） |
 *
 * 约定：
 * - 全部路由挂 `requireReader(ctx)`（步 1 会话 → 步 2/4 仅读者 → 步 3 未改初始口令门槛）；
 * - 步 5 数据归属（DES-21、DES-81）：读者 id 一律取自会话主体 `getAuth(request).subject.id`，
 *   **不接受**请求体 / 查询参数里的读者 id；取消他人预约 → `E_FORBIDDEN`（不泄露对象信息）；
 * - 列表只允许「状态」与分页参数，忽略管理员专属筛选条件；
 * - 路由层只做参数透传，业务判断在 `services/reservation.ts`（DES-11）；
 * - 失败响应体为统一 `{ code, message, field?, details? }`，由 `registerErrorHandler` 统一输出。
 *
 * 装配方式（T-10 在 `routes/index.ts` 调用）：`registerReservationsReaderRoutes(app, ctx)`。
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../../app';
import { requireReader } from '../../guards/rbac';
import { getAuth, type ReaderSubject } from '../../guards/session';
import {
  cancelReservationByReader,
  createReservationByReader,
  listMyReservations,
  type CreateReservationByReaderInput,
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

/** 取当前会话的读者主体 id（步 5 数据归属的唯一来源；`requireReader` 已保证是读者会话）。 */
function readerIdOf(request: FastifyRequest): number {
  const subject = getAuth(request).subject;
  if (subject.type !== 'reader') throw new Error('读者路由的会话主体不是读者');
  return (subject as ReaderSubject).id;
}

export function registerReservationsReaderRoutes(app: FastifyInstance, ctx: AppContext): void {
  // 步 1（会话）→ 步 2/4（仅读者）→ 步 3（未改初始口令门槛）
  const readerOnly = requireReader(ctx);

  // GET /api/reader/reservations —— 我的预约（仅本人；含位次与保留截止日；状态筛选 + 分页）
  app.get('/api/reader/reservations', { preHandler: readerOnly }, async (request, reply) => {
    const result = listMyReservations(ctx.db, readerIdOf(request), queryOf(request) as ReservationListQuery);
    reply.code(200).send({ data: result.items, pagination: result.pagination });
  });

  // POST /api/reader/reservations —— 下单（biblioId；账号正常 → 冻结 → 预约上限 → 可借副本 → 重复 → 未还借阅）
  app.post('/api/reader/reservations', { preHandler: readerOnly }, async (request, reply) => {
    const input = bodyOf(request) as CreateReservationByReaderInput;
    reply.code(201).send({ data: createReservationByReader(ctx.db, readerIdOf(request), input) });
  });

  // POST /api/reader/reservations/:id/cancel —— 取消本人预约（非本人 → E_FORBIDDEN；终态 → E_INVALID_STATE）
  app.post('/api/reader/reservations/:id/cancel', { preHandler: readerOnly }, async (request, reply) => {
    reply.code(200).send({ data: cancelReservationByReader(ctx.db, readerIdOf(request), idOf(request)) });
  });
}
