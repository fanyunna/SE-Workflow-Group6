/**
 * 读者端罚款路由（DES-36、DES-43、DES-81；REQ-24、REQ-25，L1 路由层）。
 *
 * | 方法 | 路径 | 守卫 | 成功响应 |
 * | --- | --- | --- | --- |
 * | GET | /api/reader/fines | requireReader | 200 `{ data: ReaderFineItem[], pagination: { total, page, pageSize } }` |
 *
 * 约定：
 * - 挂 `requireReader(ctx)`（步 1 会话 → 步 2/4 仅读者 → 步 3 未改初始口令门槛）；
 * - 步 5 数据归属（DES-21、DES-81）：读者 id 一律取自会话主体 `getAuth(request).subject.id`，
 *   **不接受**查询参数里的读者 id；仅本人罚款；
 * - 行结构：`id / loanId / title / overdueDays / amountFen / status / createdAt / paidAt`（与 reader client 对齐）；
 * - 路由层只做参数透传，业务判断在 `services/fine.ts`（DES-11）。
 *
 * 装配方式（T-10 在 `routes/index.ts` 调用）：`registerFinesReaderRoutes(app, ctx)`。
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../../app';
import { requireReader } from '../../guards/rbac';
import { getAuth, type ReaderSubject } from '../../guards/session';
import { listReaderFines, type ReaderFineListQuery } from '../../services/fine';

function queryOf(request: FastifyRequest): Record<string, unknown> {
  const query = request.query;
  return typeof query === 'object' && query !== null ? (query as Record<string, unknown>) : {};
}

/** 取当前会话的读者主体 id（步 5 数据归属的唯一来源；`requireReader` 已保证是读者会话）。 */
function readerIdOf(request: FastifyRequest): number {
  const subject = getAuth(request).subject;
  if (subject.type !== 'reader') throw new Error('读者路由的会话主体不是读者');
  return (subject as ReaderSubject).id;
}

export function registerFinesReaderRoutes(app: FastifyInstance, ctx: AppContext): void {
  // 步 1（会话）→ 步 2/4（仅读者）→ 步 3（未改初始口令门槛）
  const readerOnly = requireReader(ctx);

  // GET /api/reader/fines —— 我的罚款（仅本人；状态筛选 + 分页）
  app.get('/api/reader/fines', { preHandler: readerOnly }, async (request, reply) => {
    const result = listReaderFines(ctx.db, readerIdOf(request), queryOf(request) as ReaderFineListQuery);
    reply.code(200).send({ data: result.items, pagination: result.pagination });
  });
}
