/**
 * 管理端馆藏 / 书目 / 分类路由（DES-42 管理端 10 行、DES-33、REQ-07～REQ-09，L1 路由层）。
 *
 * | 方法 | 路径 | 守卫 | 成功响应 |
 * | --- | --- | --- | --- |
 * | POST  | /api/admin/biblio                    | requireAdmin | 201 `{ data: BookDetail }` |
 * | PATCH | /api/admin/biblio/:id                | requireAdmin | 200 `{ data: BookDetail }` |
 * | POST  | /api/admin/biblio/:id/deregister     | requireAdmin | 200 `{ data: { id, status, changed, totalCopyCount, nonShelvedCopyCount } }` |
 * | POST  | /api/admin/biblio/:id/restore        | requireAdmin | 200 同上（status = '正常'） |
 * | POST  | /api/admin/biblio/:id/copies         | requireAdmin | 201 `{ data: BookCopyItem }` |
 * | PATCH | /api/admin/copies/:id                | requireAdmin | 200 `{ data: BookCopyItem }`（仅馆藏位置） |
 * | POST  | /api/admin/copies/:id/status         | requireAdmin | 200 `{ data: CopyStatusChangeResult }`（下架 / 上架 / 找回） |
 * | GET   | /api/admin/categories                | requireAdmin | 200 `{ data: CategoryItem[] }` |
 * | POST  | /api/admin/categories                | requireAdmin | 201 `{ data: CategoryItem }` |
 * | PATCH | /api/admin/categories                | requireAdmin | 200 `{ data: CategoryItem }`（body 带 `id`；`name` / `enabled`） |
 *
 * 兼容别名（与上表同实现，便于前端或联调按 REST 风格调用）：
 * - `PATCH /api/admin/categories/:id`（等价于 body 带 `id` 的 `PATCH /api/admin/categories`）；
 * - `PATCH /api/admin/biblio/:id/deregister` 不提供（注销 / 恢复为 POST 动作端点，DES-42）。
 *
 * 约定：
 * - 全部路由挂 `requireAdmin(ctx)`（DES-21 步 1 会话 → 步 2/4 仅管理员 → 步 3 未改初始口令门槛）；
 * - 路径参数 `:id` 非正整数时按「{对象名称}不存在」处理（404，不提示对象是否存在，DES-81）；
 * - 请求体中的 `status`（除副本状态端点的目标状态外）/ 应还日 / 逾期天数 / 金额 / 快照字段一律忽略（NFR-15）；
 * - 路由层只做参数透传，全部业务判断在 `services/catalog.ts`（DES-11）。
 *
 * 装配方式（T-10 在 `routes/index.ts` 调用）：`registerCatalogAdminRoutes(app, ctx)`。
 *
 * 注：副本的损坏登记 / 丢失登记 / 找回（含罚款与预约处置）属 DES-45（T-08）的
 * `/api/admin/copies/:id/damage`、`/lost`、`/found`；本文件的 `/api/admin/copies/:id/status`
 * 只负责馆藏管理页的「下架 / 上架 / 找回（丢失 → 在馆）」纯状态迁移。
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../../app';
import { requireAdmin } from '../../guards/rbac';
import {
  addCopy,
  changeCopyStatusByAdmin,
  createBiblio,
  createCategory,
  deregisterBiblio,
  listCategories,
  restoreBiblio,
  updateBiblio,
  updateCategory,
  updateCopyLocation,
} from '../../services/catalog';

function bodyOf(request: FastifyRequest): Record<string, unknown> {
  const body = request.body;
  return typeof body === 'object' && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

function idOf(request: FastifyRequest): unknown {
  const params = request.params as { id?: unknown } | undefined;
  return params?.id;
}

export function registerCatalogAdminRoutes(app: FastifyInstance, ctx: AppContext): void {
  // 步 1（会话 + 凭据版本回库比对）→ 步 2/4（仅管理员）→ 步 3（未改初始口令门槛）
  const adminOnly = requireAdmin(ctx);

  // -------------------------------------------------------------------------
  // 书目
  // -------------------------------------------------------------------------

  // POST /api/admin/biblio —— 新建书目
  app.post('/api/admin/biblio', { preHandler: adminOnly }, async (request, reply) => {
    reply.code(201).send({ data: createBiblio(ctx.db, bodyOf(request)) });
  });

  // PATCH /api/admin/biblio/:id —— 编辑书目（部分更新；证件号式不可改字段不涉及）
  app.patch('/api/admin/biblio/:id', { preHandler: adminOnly }, async (request, reply) => {
    reply.code(200).send({ data: updateBiblio(ctx.db, idOf(request), bodyOf(request)) });
  });

  // POST /api/admin/biblio/:id/deregister —— 注销（全部副本均为「下架」时）
  app.post('/api/admin/biblio/:id/deregister', { preHandler: adminOnly }, async (request, reply) => {
    reply.code(200).send({ data: deregisterBiblio(ctx.db, idOf(request)) });
  });

  // POST /api/admin/biblio/:id/restore —— 恢复注销（已注销 → 正常）
  app.post('/api/admin/biblio/:id/restore', { preHandler: adminOnly }, async (request, reply) => {
    reply.code(200).send({ data: restoreBiblio(ctx.db, idOf(request)) });
  });

  // -------------------------------------------------------------------------
  // 副本
  // -------------------------------------------------------------------------

  // POST /api/admin/biblio/:id/copies —— 登记副本（copy_code 全局唯一）
  app.post('/api/admin/biblio/:id/copies', { preHandler: adminOnly }, async (request, reply) => {
    reply.code(201).send({ data: addCopy(ctx.db, idOf(request), bodyOf(request)) });
  });

  // PATCH /api/admin/copies/:id —— 修改馆藏位置
  app.patch('/api/admin/copies/:id', { preHandler: adminOnly }, async (request, reply) => {
    reply.code(200).send({ data: updateCopyLocation(ctx.db, idOf(request), bodyOf(request)) });
  });

  // POST /api/admin/copies/:id/status —— 下架 / 上架 / 找回（表外迁移与预约保留直改一律 E_INVALID_STATE）
  app.post('/api/admin/copies/:id/status', { preHandler: adminOnly }, async (request, reply) => {
    reply.code(200).send({ data: changeCopyStatusByAdmin(ctx.db, idOf(request), bodyOf(request)) });
  });

  // -------------------------------------------------------------------------
  // 分类字典
  // -------------------------------------------------------------------------

  // GET /api/admin/categories —— 分类列表（含引用计数）
  app.get('/api/admin/categories', { preHandler: adminOnly }, async (_request, reply) => {
    reply.code(200).send({ data: listCategories(ctx.db) });
  });

  // POST /api/admin/categories —— 新建分类（名称唯一）
  app.post('/api/admin/categories', { preHandler: adminOnly }, async (request, reply) => {
    reply.code(201).send({ data: createCategory(ctx.db, bodyOf(request)) });
  });

  // PATCH /api/admin/categories —— 改名 / 启停（body 携带 id）
  app.patch('/api/admin/categories', { preHandler: adminOnly }, async (request, reply) => {
    reply.code(200).send({ data: updateCategory(ctx.db, bodyOf(request)) });
  });

  // PATCH /api/admin/categories/:id —— 改名 / 启停（路径参数 id 与 body 合并，等价别名）
  app.patch('/api/admin/categories/:id', { preHandler: adminOnly }, async (request, reply) => {
    reply.code(200).send({ data: updateCategory(ctx.db, { ...bodyOf(request), id: idOf(request) }) });
  });
}
