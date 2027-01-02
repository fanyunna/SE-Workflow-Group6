/**
 * 预约取书路由（DES-44、DES-34、DES-76；REQ-22、DEC-02、DEC-09②，L1 路由层）。
 *
 * | 方法 | 路径 | 守卫 | 成功响应 |
 * | --- | --- | --- | --- |
 * | POST | /api/admin/pickups | requireAdmin | 200 `{ data: PickupResult }` |
 *
 * 请求体两种方式（DES-44）：
 * - `{ reservationId, copyCode? }`：按预约取书（`copyCode` 给了就做「取书副本 = 锁定副本」核对）；
 * - `{ copyCode, cardNo }`：按副本编号 + 读者证件号取书（定位该读者在该书目上的预约）。
 *
 * 约定：
 * - 挂 `requireAdmin(ctx)`（DES-21 步 1 会话 → 步 2/4 仅管理员 → 步 3 未改初始口令门槛）；
 * - 全部校验顺序与业务判断在 `services/reservation.ts` 的 `pickupReservation`：
 *   读者存在 → 账号正常 → 预约存在 → 预约已到书待取 → 未过保留期 → 取书副本 = 锁定副本 → 借阅上限；
 *   **取书不检查冻结**（DEC-02）；超保留截止日 → 同事务失效处置（预约「已失效 / 到期未取」+「预约失效」通知
 *   + 释放副本并顺延）提交后返回 `E_HOLD_EXPIRED`；
 * - 路由层只做参数透传；失败响应体为统一 `{ code, message, field?, details? }`。
 *
 * 装配方式（T-10 在 `routes/index.ts` 调用）：`registerPickupsAdminRoutes(app, ctx)`。
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../../app';
import { requireAdmin } from '../../guards/rbac';
import { pickupReservation, type PickupInput } from '../../services/reservation';

function bodyOf(request: FastifyRequest): Record<string, unknown> {
  const body = request.body;
  return typeof body === 'object' && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

export function registerPickupsAdminRoutes(app: FastifyInstance, ctx: AppContext): void {
  // 步 1（会话 + 凭据版本回库比对）→ 步 2/4（仅管理员）→ 步 3（未改初始口令门槛）
  const adminOnly = requireAdmin(ctx);

  // POST /api/admin/pickups —— 预约取书（reservationId 或 copyCode + cardNo）
  app.post('/api/admin/pickups', { preHandler: adminOnly }, async (request, reply) => {
    reply.code(200).send({ data: pickupReservation(ctx.db, bodyOf(request) as PickupInput) });
  });
}
