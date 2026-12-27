/**
 * 管理端借阅路由（DES-42 管理端 7～10 行、DES-34、DES-43；REQ-15～REQ-19，L1 路由层）。
 *
 * | 方法 | 路径 | 守卫 | 成功响应 |
 * | --- | --- | --- | --- |
 * | GET  | /api/admin/loans        | requireAdmin | 200 `{ data: LoanRecordView[], pagination: { total, page, pageSize } }` |
 * | GET  | /api/admin/loans/:id    | requireAdmin | 200 `{ data: LoanRecordView }` |
 * | POST | /api/admin/loans        | requireAdmin | 200 `{ data: BorrowResult }`（借出：`cardNo` + `copyCode`） |
 * | POST | /api/admin/loans/return | requireAdmin | 200 `{ data: ReturnResult }`（还书结案：`copyCode`） |
 * | POST | /api/admin/loans/renew  | requireAdmin | 200 `{ data: RenewResult }`（代办续借：`copyCode`） |
 *
 * 约定：
 * - 全部路由挂 `requireAdmin(ctx)`（DES-21 步 1 会话 → 步 2/4 仅管理员 → 步 3 未改初始口令门槛）；
 * - 路由层只做参数透传，全部校验与业务判断在 `services/loan.ts`（DES-11）；
 * - `POST /api/admin/loans/return` 与 `/renew` 必须先于 `/:id` 之外的任何通配路由注册（当前无冲突，
 *   但 Fastify 的静态路径优先于参数路径，故注册顺序不影响匹配）；
 * - 失败响应体为统一 `{ code, message, field?, details? }`，由 `registerErrorHandler` 统一输出。
 *
 * 装配方式（T-10 在 `routes/index.ts` 调用）：`registerLoansAdminRoutes(app, ctx)`。
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../../app';
import { requireAdmin } from '../../guards/rbac';
import {
  borrowBook,
  getLoanDetail,
  listLoanRecords,
  renewLoanByAdmin,
  returnBook,
  type BorrowInput,
  type RenewAdminInput,
  type ReturnInput,
} from '../../services/loan';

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

export function registerLoansAdminRoutes(app: FastifyInstance, ctx: AppContext): void {
  // 步 1（会话 + 凭据版本回库比对）→ 步 2/4（仅管理员）→ 步 3（未改初始口令门槛）
  const adminOnly = requireAdmin(ctx);

  // GET /api/admin/loans —— 借阅记录筛选与分页（证件号 / 姓名 / 副本编号 / 书名 / 状态 / 借出日区间）
  app.get('/api/admin/loans', { preHandler: adminOnly }, async (request, reply) => {
    const result = listLoanRecords(ctx.db, queryOf(request));
    reply.code(200).send({ data: result.items, pagination: result.pagination });
  });

  // GET /api/admin/loans/:id —— 借阅详情（含快照与罚款；逾期天数为派生值）
  app.get('/api/admin/loans/:id', { preHandler: adminOnly }, async (request, reply) => {
    reply.code(200).send({ data: getLoanDetail(ctx.db, idOf(request)) });
  });

  // POST /api/admin/loans —— 借出（cardNo + copyCode）：固定校验顺序 + 条件写抢占
  app.post('/api/admin/loans', { preHandler: adminOnly }, async (request, reply) => {
    reply.code(200).send({ data: borrowBook(ctx.db, bodyOf(request) as BorrowInput) });
  });

  // POST /api/admin/loans/return —— 还书结案（copyCode）：逾期生成唯一待缴罚款 + 副本去向，同事务
  app.post('/api/admin/loans/return', { preHandler: adminOnly }, async (request, reply) => {
    reply.code(200).send({ data: returnBook(ctx.db, bodyOf(request) as ReturnInput) });
  });

  // POST /api/admin/loans/renew —— 代办续借（copyCode）：+snap_renew_days 顺延、剩余次数 −1
  app.post('/api/admin/loans/renew', { preHandler: adminOnly }, async (request, reply) => {
    reply.code(200).send({ data: renewLoanByAdmin(ctx.db, bodyOf(request) as RenewAdminInput) });
  });
}
