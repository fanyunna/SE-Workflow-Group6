/**
 * 读者账号管理路由（DES-41 后 6 行、REQ-11、REQ-12，L1 路由层）。
 *
 * | 方法 | 路径 | 守卫 | 成功响应 |
 * | --- | --- | --- | --- |
 * | POST  | /api/admin/readers                    | requireAdmin（步 1→2/4→3） | 201 `{ data: ReaderDetail }` |
 * | GET   | /api/admin/readers                    | 同上 | 200 `{ data: ReaderDetail[], pagination: { total, page, pageSize } }` |
 * | GET   | /api/admin/readers/:id                | 同上 | 200 `{ data: ReaderDetail }` |
 * | PATCH | /api/admin/readers/:id                | 同上 | 200 `{ data: ReaderDetail }`（证件号不可改） |
 * | POST  | /api/admin/readers/:id/reset-password | 同上 | 200 `{ data: { id, cardNo, mustChangePassword: true, sessionsRevoked } }` |
 * | POST  | /api/admin/readers/:id/status         | 同上 | 200 `{ data: SetReaderStatusResult }` |
 *
 * 路径参数 `:id` 非正整数时按 `E_NOT_FOUND`（读者）处理（404，不提示对象是否存在，DES-81）。
 * 响应中的 `ReaderDetail` 绝不含口令哈希与凭据版本；重置口令响应绝不含明文口令。
 *
 * 装配方式（T-10 在 `routes/index.ts` 调用）：
 *   `registerReaderAdminRoutes(app, ctx)`  —— 或 `registerReaderAdminRoutes(app, ctx, { hooks: { advanceQueue } })`
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../../app';
import { notFoundError } from '../../errors';
import { requireAdmin } from '../../guards/rbac';
import {
  createReader,
  getReader,
  listReaders,
  resetReaderPassword,
  setReaderStatus,
  updateReader,
  type CreateReaderInput,
  type DisableReaderHooks,
  type ReaderListQuery,
  type ResetReaderPasswordInput,
  type SetReaderStatusInput,
  type UpdateReaderInput,
} from '../../services/auth';

// ---------------------------------------------------------------------------
// TODO(T-07)：读者停用时副本顺延的单点接入
//
// 停用读者需要把其「已到书待取」预约的锁定副本按队列顺延给下一位（REQ-12 规则①、DES-78）。
// 该顺延由 T-07 交付的预约模块函数完成：
//
//     import { advanceQueue } from '../services/reservation';
//     registerReaderAdminRoutes(app, ctx, { hooks: { advanceQueue } });
//
// 约定签名：`advanceQueue(tx, biblioId, releasedCopyId, readyDate)`，在**调用方已有事务**内同步执行
// （不自行 BEGIN/COMMIT，不抛非业务异常；无排队预约时把副本放回「在馆」、有则锁定队首发「预约到书」通知）。
// T-07 交付 `services/reservation.ts` 后，T-10 在 `routes/index.ts` 按上面的方式注入即可，
// **不需要**改动本文件的其它代码（`DisableReaderHooks.advanceQueue` 已声明在 `services/auth.ts`）。
// 未注入时的降级行为见 `services/auth.ts` 的 `setReaderStatus` 注释：
//   - 该书目无「排队中」预约 → 副本直接放回「在馆」；
//   - 该书目仍有「排队中」预约 → 副本保持「预约保留」等待顺延（不抢占队首顺延权）。
// ---------------------------------------------------------------------------

export interface ReaderAdminRoutesOptions {
  /** 注入 `services/auth.ts` 的停用读者钩子（`advanceQueue` 由 T-07 提供） */
  hooks?: DisableReaderHooks;
}

function bodyOf(request: FastifyRequest): Record<string, unknown> {
  const body = request.body;
  if (typeof body === 'object' && body !== null && !Array.isArray(body)) return body as Record<string, unknown>;
  return {};
}

function queryOf(request: FastifyRequest): Record<string, unknown> {
  const query = request.query;
  if (typeof query === 'object' && query !== null && !Array.isArray(query)) return query as Record<string, unknown>;
  return {};
}

/** 路径参数 `:id` 解析：仅接受正整数（无前导 0、不超过安全整数）；否则按「读者不存在」404。 */
function parseReaderId(request: FastifyRequest): number {
  const params = request.params as { id?: unknown } | undefined;
  const raw = params?.id;
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) throw notFoundError('读者');
  const id = Number(raw);
  if (!Number.isSafeInteger(id)) throw notFoundError('读者');
  return id;
}

export function registerReaderAdminRoutes(
  app: FastifyInstance,
  ctx: AppContext,
  options: ReaderAdminRoutesOptions = {},
): void {
  // 步 1（会话 + 凭据版本）→ 步 2/4（仅管理员）→ 步 3（未改初始口令门槛）
  const adminOnly = requireAdmin(ctx);

  // POST /api/admin/readers —— 开户
  app.post('/api/admin/readers', { preHandler: adminOnly }, async (request, reply) => {
    const reader = createReader(ctx.db, bodyOf(request) as CreateReaderInput);
    reply.code(201).send({ data: reader });
  });

  // GET /api/admin/readers —— 列表（证件号 / 姓名模糊，类型 / 状态筛选，分页）
  app.get('/api/admin/readers', { preHandler: adminOnly }, async (request, reply) => {
    const result = listReaders(ctx.db, queryOf(request) as ReaderListQuery);
    reply.code(200).send({ data: result.items, pagination: result.pagination });
  });

  // GET /api/admin/readers/:id —— 详情
  app.get('/api/admin/readers/:id', { preHandler: adminOnly }, async (request, reply) => {
    reply.code(200).send({ data: getReader(ctx.db, parseReaderId(request)) });
  });

  // PATCH /api/admin/readers/:id —— 编辑（姓名 / 读者类型 / 联系方式；证件号不可改）
  app.patch('/api/admin/readers/:id', { preHandler: adminOnly }, async (request, reply) => {
    const reader = updateReader(ctx.db, parseReaderId(request), bodyOf(request) as UpdateReaderInput);
    reply.code(200).send({ data: reader });
  });

  // POST /api/admin/readers/:id/reset-password —— 重置口令（清零、解锁、作废会话、凭据版本 +1、置未改初始口令）
  app.post('/api/admin/readers/:id/reset-password', { preHandler: adminOnly }, async (request, reply) => {
    const result = resetReaderPassword(ctx.db, parseReaderId(request), bodyOf(request) as ResetReaderPasswordInput);
    reply.code(200).send({
      data: {
        id: result.id,
        cardNo: result.cardNo,
        mustChangePassword: result.mustChangePassword,
        sessionsRevoked: result.sessionsRevoked,
      },
    });
  });

  // POST /api/admin/readers/:id/status —— 启停（停用含会话作废与预约释放，同事务）
  app.post('/api/admin/readers/:id/status', { preHandler: adminOnly }, async (request, reply) => {
    const result = setReaderStatus(
      ctx.db,
      parseReaderId(request),
      bodyOf(request) as SetReaderStatusInput,
      options.hooks ?? {},
    );
    reply.code(200).send({
      data: {
        reader: result.reader,
        changed: result.changed,
        cancelledReservationCount: result.cancelledReservationCount,
        releasedCopyCount: result.releasedCopyCount,
        queueAdvanced: result.queueAdvanced,
      },
    });
  });
}
