/**
 * 管理端统计报表路由（DES-37、DES-46、DES-62；REQ-29、REQ-30、REQ-31，L1 路由层）。
 *
 * | 方法 | 路径 | 守卫 | 成功响应 |
 * | --- | --- | --- | --- |
 * | GET | /api/admin/reports/loan-rank | requireAdmin | 200 `{ data: LoanRankReport }` |
 * | GET | /api/admin/reports/collection | requireAdmin | 200 `{ data: CollectionReport }` |
 * | GET | /api/admin/reports/reader-activity | requireAdmin | 200 `{ data: ReaderActivityReport }` |
 *
 * 约定：
 * - 三条路由全部挂 `requireAdmin(ctx)`（会话 → 仅管理员 → 未改初始口令门槛）；
 * - 报表口径固定（DES-37）：**不提供时间区间与导出参数**，查询串一律忽略、不校验；
 * - 路由层只做装配与响应包装 `{ data: … }`，聚合口径与字段在 `services/report.ts`；
 * - 字段名与已落地 A-9 页面锁定（camelCase，见 `services/report.ts` 的返回类型）；
 * - 空态返回空数组 / 0 / `"0.0%"` 的结构而非错误（200）。
 *
 * 装配方式（T-10 在 `routes/index.ts` 调用）：`registerReportsAdminRoutes(app, ctx)`。
 */

import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../app';
import { requireAdmin } from '../../guards/rbac';
import {
  getCollectionReport,
  getLoanRankReport,
  getReaderActivityReport,
} from '../../services/report';

export function registerReportsAdminRoutes(app: FastifyInstance, ctx: AppContext): void {
  // 步 1（会话 + 凭据版本回库比对）→ 步 2/4（仅管理员）→ 步 3（未改初始口令门槛）
  const adminOnly = requireAdmin(ctx);

  // GET /api/admin/reports/loan-rank —— 借阅量排行（书目 Top 10 + 分类 Top 10）
  app.get('/api/admin/reports/loan-rank', { preHandler: adminOnly }, async (_request, reply) => {
    reply.code(200).send({ data: getLoanRankReport(ctx.db) });
  });

  // GET /api/admin/reports/collection —— 馆藏概况 + 副本状态分布 + 分类分布
  app.get('/api/admin/reports/collection', { preHandler: adminOnly }, async (_request, reply) => {
    reply.code(200).send({ data: getCollectionReport(ctx.db) });
  });

  // GET /api/admin/reports/reader-activity —— 读者活跃度 Top 10（脱敏证件号）
  app.get('/api/admin/reports/reader-activity', { preHandler: adminOnly }, async (_request, reply) => {
    reply.code(200).send({ data: getReaderActivityReport(ctx.db) });
  });
}
