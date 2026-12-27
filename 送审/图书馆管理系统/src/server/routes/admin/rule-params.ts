/**
 * 管理端规则参数与全局罚款单价路由（DES-42 管理端 11 行、DES-32、DES-46；REQ-13、REQ-14，L1 路由层）。
 *
 * | 方法 | 路径 | 守卫 | 成功响应 |
 * | --- | --- | --- | --- |
 * | GET | /api/admin/rule-params | requireAdmin | 200 `{ data: { fineUnitFen, params: RuleParamView[] } }` |
 * | PUT | /api/admin/rule-params | requireAdmin | 200 同上（保存后的最新值） |
 *
 * 约定：
 * - 全部路由挂 `requireAdmin(ctx)`（DES-21 步 1 会话 → 步 2/4 仅管理员 → 步 3 未改初始口令门槛）；
 * - `params` 顺序固定 学生 → 教师 → 其他读者；字段为 camelCase（`readerType / loanLimit / loanDays /
 *   maxRenew / renewDays / reserveLimit / holdDays`）与 `fineUnitFen`（分/册/天），与前端 A8 页面对齐；
 * - 失败响应体为统一 `{ code, message, field?, details? }`：越界 / 非整数 → 400 `E_PARAM_RANGE`
 *   （`field` 为 snake_case 参数名，如 `loan_days`、`fine_unit_fen`）；读者类型非法 / 重复 / 无内容 → 400 `E_VALIDATION`；
 * - 路由层只做参数透传，全部校验与写入在 `services/rule.ts`（DES-11）。
 *
 * 装配方式（T-10 在 `routes/index.ts` 调用）：`registerRuleParamsAdminRoutes(app, ctx)`。
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../../app';
import { requireAdmin } from '../../guards/rbac';
import { getRuleParams, saveRuleParams } from '../../services/rule';

function bodyOf(request: FastifyRequest): Record<string, unknown> {
  const body = request.body;
  return typeof body === 'object' && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

export function registerRuleParamsAdminRoutes(app: FastifyInstance, ctx: AppContext): void {
  // 步 1（会话 + 凭据版本回库比对）→ 步 2/4（仅管理员）→ 步 3（未改初始口令门槛）
  const adminOnly = requireAdmin(ctx);

  // GET /api/admin/rule-params —— 读取三类读者规则参数 + 全局日罚款单价
  app.get('/api/admin/rule-params', { preHandler: adminOnly }, async (_request, reply) => {
    reply.code(200).send({ data: getRuleParams(ctx.db) });
  });

  // PUT /api/admin/rule-params —— 保存规则参数与单价（整批校验、同事务生效、返回最新值）
  app.put('/api/admin/rule-params', { preHandler: adminOnly }, async (request, reply) => {
    reply.code(200).send({ data: saveRuleParams(ctx.db, bodyOf(request)) });
  });
}
