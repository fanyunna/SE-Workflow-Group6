/**
 * 读者端站内通知路由（DES-37、DES-45、DES-47、DES-81；REQ-28，L1 路由层）。
 *
 * | 方法 | 路径 | 守卫 | 成功响应 |
 * | --- | --- | --- | --- |
 * | GET  | /api/reader/notifications            | requireReader | 200 `{ data: NotificationView[], pagination, unreadCount }` |
 * | POST | /api/reader/notifications/:id/read   | requireReader | 200 `{ data: { id, isRead, changed } }`（幂等） |
 * | POST | /api/reader/notifications/read-all   | requireReader | 200 `{ data: { updatedCount, unreadCount } }`（幂等） |
 *
 * 约定：
 * - 挂 `requireReader(ctx)`（步 1 会话 → 步 2/4 仅读者 → 步 3 未改初始口令门槛）；管理员无通知入口；
 * - 步 5 数据归属（DES-21、DES-81）：读者 id 一律取自会话主体 `getAuth(request).subject.id`，
 *   非本人通知 → `E_FORBIDDEN`（统一文案，不泄露归属）；
 * - 行字段与 reader client 对齐：`id / type / title / body / isRead / createdAt / biblioId / reservationId`；
 * - 未读总数 `unreadCount` 与 `/api/auth/me` 的 `unreadNotificationCount` 同口径；
 * - 路由层只做参数透传，业务判断在 `services/notify.ts`（DES-11）。
 *
 * 装配方式（T-10 在 `routes/index.ts` 调用）：`registerNotificationsReaderRoutes(app, ctx)`。
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../../app';
import { requireReader } from '../../guards/rbac';
import { getAuth, type ReaderSubject } from '../../guards/session';
import {
  listMyNotifications,
  markAllMyNotificationsRead,
  markMyNotificationRead,
  type NotificationListQuery,
} from '../../services/notify';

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

export function registerNotificationsReaderRoutes(app: FastifyInstance, ctx: AppContext): void {
  // 步 1（会话）→ 步 2/4（仅读者）→ 步 3（未改初始口令门槛）
  const readerOnly = requireReader(ctx);

  // GET /api/reader/notifications —— 通知列表（仅本人，倒序分页；unreadOnly / isRead 筛选）
  app.get('/api/reader/notifications', { preHandler: readerOnly }, async (request, reply) => {
    const result = listMyNotifications(ctx.db, readerIdOf(request), queryOf(request) as NotificationListQuery);
    reply.code(200).send({
      data: result.items,
      pagination: result.pagination,
      unreadCount: result.unreadCount,
    });
  });

  // POST /api/reader/notifications/:id/read —— 标记单条已读（幂等；非本人 E_FORBIDDEN）
  app.post('/api/reader/notifications/:id/read', { preHandler: readerOnly }, async (request, reply) => {
    reply
      .code(200)
      .send({ data: markMyNotificationRead(ctx.db, readerIdOf(request), idOf(request)) });
  });

  // POST /api/reader/notifications/read-all —— 全部标为已读（仅本人未读行；幂等）
  app.post('/api/reader/notifications/read-all', { preHandler: readerOnly }, async (request, reply) => {
    reply
      .code(200)
      .send({ data: markAllMyNotificationsRead(ctx.db, readerIdOf(request)) });
  });
}
