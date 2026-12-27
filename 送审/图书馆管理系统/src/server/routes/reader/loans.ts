/**
 * 读者端借阅路由（DES-42 读者端 5 行、DES-34、DES-43；REQ-17～REQ-19，L1 路由层）。
 *
 * | 方法 | 路径 | 守卫 | 成功响应 |
 * | --- | --- | --- | --- |
 * | GET  | /api/reader/loans           | requireReader | 200 `{ data: LoanRecordView[], pagination: { total, page, pageSize } }` |
 * | GET  | /api/reader/loans/:id       | requireReader | 200 `{ data: LoanRecordView }`（非本人 → 403 `E_FORBIDDEN`） |
 * | POST | /api/reader/loans/:id/renew | requireReader | 200 `{ data: RenewResult }`（非本人 → 403 `E_FORBIDDEN`） |
 *
 * 约定：
 * - 全部路由挂 `requireReader(ctx)`（步 1 会话 → 步 2/4 仅读者 → 步 3 未改初始口令门槛）；
 * - 步 5 数据归属（DES-21）：读者 id 一律取自会话主体 `getAuth(request).subject.id`，**不接受**
 *   请求参数里的读者 id，越权统一 `E_FORBIDDEN`（不泄露对象是否存在之外的信息，DES-81）；
 * - 列表只允许「状态」与分页参数，忽略管理员专属筛选条件（证件号 / 姓名 / 副本编号 / 书名 / 借出日区间）；
 * - 路由层只做参数透传，业务判断在 `services/loan.ts`（DES-11）。
 *
 * 装配方式（T-10 在 `routes/index.ts` 调用）：`registerLoansReaderRoutes(app, ctx)`。
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../../app';
import { requireReader } from '../../guards/rbac';
import { getAuth, type ReaderSubject } from '../../guards/session';
import { getMyLoanDetail, listMyLoans, renewLoanByReader } from '../../services/loan';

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

export function registerLoansReaderRoutes(app: FastifyInstance, ctx: AppContext): void {
  // 步 1（会话）→ 步 2/4（仅读者）→ 步 3（未改初始口令门槛）
  const readerOnly = requireReader(ctx);

  // GET /api/reader/loans —— 我的借阅（仅本人；状态筛选 + 分页，倒序 loan_date DESC, id DESC）
  app.get('/api/reader/loans', { preHandler: readerOnly }, async (request, reply) => {
    const result = listMyLoans(ctx.db, readerIdOf(request), queryOf(request));
    reply.code(200).send({ data: result.items, pagination: result.pagination });
  });

  // GET /api/reader/loans/:id —— 我的借阅详情（非本人 → E_FORBIDDEN）
  app.get('/api/reader/loans/:id', { preHandler: readerOnly }, async (request, reply) => {
    reply.code(200).send({ data: getMyLoanDetail(ctx.db, readerIdOf(request), idOf(request)) });
  });

  // POST /api/reader/loans/:id/renew —— 读者自助续借（仅本人）
  app.post('/api/reader/loans/:id/renew', { preHandler: readerOnly }, async (request, reply) => {
    reply.code(200).send({ data: renewLoanByReader(ctx.db, readerIdOf(request), idOf(request)) });
  });
}
