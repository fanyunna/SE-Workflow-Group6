/**
 * 图书检索与详情路由（DES-42 公开两行、DES-33、REQ-06、REQ-10，L1 路由层）。
 *
 * | 方法 | 路径 | 守卫 | 成功响应 |
 * | --- | --- | --- | --- |
 * | GET | /api/books       | 无（匿名 / 读者 / 管理员均可访问） | 200 `{ data: BookListItem[], pagination: { total, page, pageSize } }` |
 * | GET | /api/books/:id   | 无（匿名 / 读者 / 管理员均可访问） | 200 `{ data: BookDetail }` |
 *
 * 约定：
 * - `/api/books*` 命名空间在 `guards/rbac.ts` 的 `namespaceOfUrl` 中判为 `public`，
 *   本文件**不挂任何会话守卫**（匿名可访问白名单只含这两个 GET，DES-21 / DES-81）；
 * - 路由层只做参数透传，业务判断与校验在 `services/catalog.ts`（DES-11）；
 * - 详情不返回任何读者信息；已注销书目不在检索结果中，但详情仍可取（管理员查看与恢复用）；
 * - 查询参数：`categoryId`（分类，可空）、`keyword`（书名/作者/ISBN 关键字）、
 *   `onlyAvailable`（`true` = 仅有可借副本；别名 `inLibrary`，含义相同）、`page`（默认 1）、`pageSize`（默认 20，上限 100）。
 *
 * 装配方式（T-10 在 `routes/index.ts` 调用）：`registerBooksRoutes(app, ctx)`。
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../app';
import { getBookDetail, listBooks } from '../services/catalog';

function queryOf(request: FastifyRequest): Record<string, unknown> {
  const query = request.query;
  return typeof query === 'object' && query !== null ? (query as Record<string, unknown>) : {};
}

function idOf(request: FastifyRequest): unknown {
  const params = request.params as { id?: unknown } | undefined;
  return params?.id;
}

export function registerBooksRoutes(app: FastifyInstance, ctx: AppContext): void {
  // GET /api/books —— 图书检索（匿名可访问；分类 / 关键字 / 在馆状态筛选 + 分页）
  app.get('/api/books', async (request, reply) => {
    const result = listBooks(ctx.db, queryOf(request));
    reply.code(200).send({ data: result.items, pagination: result.pagination });
  });

  // GET /api/books/:id —— 图书详情（匿名可访问；含副本清单，不含任何读者信息）
  app.get('/api/books/:id', async (request, reply) => {
    reply.code(200).send({ data: getBookDetail(ctx.db, idOf(request)) });
  });
}
