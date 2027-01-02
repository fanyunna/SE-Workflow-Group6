/**
 * 路由装配入口（DES-12、DES-20、DES-21、DES-40、DES-63、DES-84）。
 *
 * 本文件由 T-10 覆盖 T-01 占位实现，负责把全部业务路由模块装配到 `buildApp` 创建的 Fastify 实例上：
 *
 * | 模块 | 导出 | 路由数 | 匿名可访问 |
 * | --- | --- | --- | --- |
 * | `routes/auth.ts` | `registerAuthRoutes` | 5 | POST /api/auth/admin/login、POST /api/auth/reader/login |
 * | `routes/books.ts` | `registerBooksRoutes` | 2 | GET /api/books、GET /api/books/:id |
 * | `routes/admin/catalog.ts` | `registerCatalogAdminRoutes` | 11 | — |
 * | `routes/admin/readers.ts` | `registerReaderAdminRoutes`（注入 T-07 `advanceQueue`） | 6 | — |
 * | `routes/admin/rule-params.ts` | `registerRuleParamsAdminRoutes` | 2 | — |
 * | `routes/admin/loans.ts` | `registerLoansAdminRoutes` | 5 | — |
 * | `routes/reader/loans.ts` | `registerLoansReaderRoutes` | 3 | — |
 * | `routes/admin/reservations.ts` | `registerReservationsAdminRoutes` | 3 | — |
 * | `routes/reader/reservations.ts` | `registerReservationsReaderRoutes` | 3 | — |
 * | `routes/admin/pickups.ts` | `registerPickupsAdminRoutes` | 1 | — |
 * | `routes/admin/fines.ts` | `registerFinesAdminRoutes` | 2 | — |
 * | `routes/reader/fines.ts` | `registerFinesReaderRoutes` | 1 | — |
 * | `routes/admin/damage-lost.ts` | `registerDamageLostAdminRoutes` | 4 | — |
 * | `routes/reader/notifications.ts` | `registerNotificationsReaderRoutes` | 3 | — |
 * | `routes/admin/reports.ts` | `registerReportsAdminRoutes` | 3 | — |
 * | 健康检查（本文件） | `GET /api/health` | 1 | 匿名（仅返回 `{ data: { status: 'ok' } }`） |
 *
 * 合计 54 条业务路由 + 1 条健康检查 = 55 条。
 *
 * 约定：
 * - **匿名白名单只有四条**：`GET /api/books`、`GET /api/books/:id`、`POST /api/auth/admin/login`、
 *   `POST /api/auth/reader/login`（外加不含业务数据的 `GET /api/health`）。其余路由均由各模块自行挂
 *   `requireSession` / `requireAdmin` / `requireReader`（DES-21 五步守卫），本文件不额外增删守卫。
 * - **错误兜底不在本文件**：`app.ts` 的 `registerErrorHandler` 负责 AppError → HTTP（`HTTP_STATUS_BY_CODE`）
 *   与表 A-3 文案渲染，未捕获异常统一 500 `{ code: 'E_INTERNAL', message: '服务器内部错误，请稍后重试' }`，
 *   不泄露堆栈与 SQL；本文件不覆盖错误处理器，也不注册会绕过它的钩子。
 * - **T-07 接入点**：`registerReaderAdminRoutes(app, ctx, { hooks: { advanceQueue } })` 显式注入
 *   `services/reservation.ts` 的 `advanceQueue`（停用读者时：释放锁定副本 → 顺延队首）。
 *   同时，本文件静态导入 `services/reservation.ts`，其模块加载即执行 `setQueueAdvancer(advanceQueue)`，
 *   使 T-06 还书后的队列推进接入点生效。
 * - **定时任务**：`db/cron.ts` 的 `startExpiryScheduler` 在本文件通过 Fastify `onListen` 钩子启动
 *   （只在服务真正 `listen` 后启动：启动补扫一次 + 每日本地 00:10 触发），`onClose` 钩子调用
 *   `stop()` 停表。这样用 `app.inject()` 的测试不会触发定时清扫副作用；`src/server/index.ts`
 *   无需改动（`startServer` → `buildApp` → `listen` / `app.close` 自然触发上述钩子）。
 * - **初始化原子性**由 `db/seed.ts` 的 `bootstrapDatabase`（单事务 schema + 初始数据）与
 *   `src/server/index.ts` 的启动顺序保证，本文件不触碰初始化逻辑。
 * - **重复装配保护**：全部路由模块放在 `app.register(...)` 子插件内延迟到 boot 时装配，并按
 *   「方法 + 路径」用 `hasRoute` 检查是否已由调用方（`buildApp` 之后的测试）先注册过：
 *   整组已存在 → 跳过；部分存在 → 整组跳过并告警（避免 Fastify `FST_ERR_DUPLICATED_ROUTE`）。
 *   生产启动时调用方不会预先注册任何路由，55 条路由全部由本文件装配。
 */

import type { FastifyInstance, HTTPMethods } from 'fastify';
import type { AppContext } from '../app';
import { startExpiryScheduler, type ExpirySchedulerHandle } from '../db/cron';
import { advanceQueue } from '../services/reservation';

import { registerAuthRoutes } from './auth';
import { registerBooksRoutes } from './books';
import { registerCatalogAdminRoutes } from './admin/catalog';
import { registerReaderAdminRoutes } from './admin/readers';
import { registerRuleParamsAdminRoutes } from './admin/rule-params';
import { registerLoansAdminRoutes } from './admin/loans';
import { registerLoansReaderRoutes } from './reader/loans';
import { registerReservationsAdminRoutes } from './admin/reservations';
import { registerReservationsReaderRoutes } from './reader/reservations';
import { registerPickupsAdminRoutes } from './admin/pickups';
import { registerFinesAdminRoutes } from './admin/fines';
import { registerFinesReaderRoutes } from './reader/fines';
import { registerDamageLostAdminRoutes } from './admin/damage-lost';
import { registerNotificationsReaderRoutes } from './reader/notifications';
import { registerReportsAdminRoutes } from './admin/reports';

/** 健康检查路径（只返回服务存活，不含任何业务数据）。 */
export const HEALTH_PATH = '/api/health';

/**
 * 匿名可访问的业务接口白名单（不含健康检查）：DES-21 / DES-81。
 * 仅用于说明与核对；守卫由各路由模块自行挂载（`routes/books.ts` 不挂守卫，两个登录接口在 `routes/auth.ts` 中匿名）。
 */
export const ANONYMOUS_ENDPOINTS: readonly string[] = Object.freeze([
  'GET /api/books',
  'GET /api/books/:id',
  'POST /api/auth/admin/login',
  'POST /api/auth/reader/login',
]);

/** 一条路由签名：[HTTP 方法, 路径]。 */
type RouteSignature = readonly [method: HTTPMethods, url: string];

/** 路由模块元信息：名称、它注册的全部路由签名、注册函数。 */
export interface RouteModule {
  readonly name: string;
  readonly routes: readonly RouteSignature[];
  readonly register: (target: FastifyInstance, ctx: AppContext) => void;
}

/**
 * 全部业务路由模块及各自的路由签名（顺序即装配顺序）。
 * 该表同时用于：① 延迟装配时的重复路由检查；② 冒烟脚本/测试核对「已注册路由总数」。
 */
export const ROUTE_MODULES: readonly RouteModule[] = Object.freeze([
  {
    name: 'auth',
    routes: [
      ['POST', '/api/auth/admin/login'],
      ['POST', '/api/auth/reader/login'],
      ['POST', '/api/auth/logout'],
      ['GET', '/api/auth/me'],
      ['POST', '/api/auth/password/change'],
    ],
    register: (target, ctx) => registerAuthRoutes(target, ctx),
  },
  {
    name: 'books',
    routes: [
      ['GET', '/api/books'],
      ['GET', '/api/books/:id'],
    ],
    register: (target, ctx) => registerBooksRoutes(target, ctx),
  },
  {
    name: 'admin/catalog',
    routes: [
      ['POST', '/api/admin/biblio'],
      ['PATCH', '/api/admin/biblio/:id'],
      ['POST', '/api/admin/biblio/:id/deregister'],
      ['POST', '/api/admin/biblio/:id/restore'],
      ['POST', '/api/admin/biblio/:id/copies'],
      ['PATCH', '/api/admin/copies/:id'],
      ['POST', '/api/admin/copies/:id/status'],
      ['GET', '/api/admin/categories'],
      ['POST', '/api/admin/categories'],
      ['PATCH', '/api/admin/categories'],
      ['PATCH', '/api/admin/categories/:id'],
    ],
    register: (target, ctx) => registerCatalogAdminRoutes(target, ctx),
  },
  {
    name: 'admin/readers',
    routes: [
      ['POST', '/api/admin/readers'],
      ['GET', '/api/admin/readers'],
      ['GET', '/api/admin/readers/:id'],
      ['PATCH', '/api/admin/readers/:id'],
      ['POST', '/api/admin/readers/:id/reset-password'],
      ['POST', '/api/admin/readers/:id/status'],
    ],
    // T-07 接入点：显式注入 advanceQueue（停用读者 → 释放锁定副本 → 顺延队首）。
    register: (target, ctx) => registerReaderAdminRoutes(target, ctx, { hooks: { advanceQueue } }),
  },
  {
    name: 'admin/rule-params',
    routes: [
      ['GET', '/api/admin/rule-params'],
      ['PUT', '/api/admin/rule-params'],
    ],
    register: (target, ctx) => registerRuleParamsAdminRoutes(target, ctx),
  },
  {
    name: 'admin/loans',
    routes: [
      ['GET', '/api/admin/loans'],
      ['GET', '/api/admin/loans/:id'],
      ['POST', '/api/admin/loans'],
      ['POST', '/api/admin/loans/return'],
      ['POST', '/api/admin/loans/renew'],
    ],
    register: (target, ctx) => registerLoansAdminRoutes(target, ctx),
  },
  {
    name: 'reader/loans',
    routes: [
      ['GET', '/api/reader/loans'],
      ['GET', '/api/reader/loans/:id'],
      ['POST', '/api/reader/loans/:id/renew'],
    ],
    register: (target, ctx) => registerLoansReaderRoutes(target, ctx),
  },
  {
    name: 'admin/reservations',
    routes: [
      ['GET', '/api/admin/reservations'],
      ['POST', '/api/admin/reservations'],
      ['POST', '/api/admin/reservations/:id/cancel'],
    ],
    register: (target, ctx) => registerReservationsAdminRoutes(target, ctx),
  },
  {
    name: 'reader/reservations',
    routes: [
      ['GET', '/api/reader/reservations'],
      ['POST', '/api/reader/reservations'],
      ['POST', '/api/reader/reservations/:id/cancel'],
    ],
    register: (target, ctx) => registerReservationsReaderRoutes(target, ctx),
  },
  {
    name: 'admin/pickups',
    routes: [['POST', '/api/admin/pickups']],
    register: (target, ctx) => registerPickupsAdminRoutes(target, ctx),
  },
  {
    name: 'admin/fines',
    routes: [
      ['GET', '/api/admin/fines'],
      ['POST', '/api/admin/fines/:id/payoff'],
    ],
    register: (target, ctx) => registerFinesAdminRoutes(target, ctx),
  },
  {
    name: 'reader/fines',
    routes: [['GET', '/api/reader/fines']],
    register: (target, ctx) => registerFinesReaderRoutes(target, ctx),
  },
  {
    name: 'admin/damage-lost',
    routes: [
      ['POST', '/api/admin/copies/:id/damage'],
      ['POST', '/api/admin/damages/:id/resolve'],
      ['POST', '/api/admin/copies/:id/lost'],
      ['POST', '/api/admin/copies/:id/found'],
    ],
    register: (target, ctx) => registerDamageLostAdminRoutes(target, ctx),
  },
  {
    name: 'reader/notifications',
    routes: [
      ['GET', '/api/reader/notifications'],
      ['POST', '/api/reader/notifications/:id/read'],
      ['POST', '/api/reader/notifications/read-all'],
    ],
    register: (target, ctx) => registerNotificationsReaderRoutes(target, ctx),
  },
  {
    name: 'admin/reports',
    routes: [
      ['GET', '/api/admin/reports/loan-rank'],
      ['GET', '/api/admin/reports/collection'],
      ['GET', '/api/admin/reports/reader-activity'],
    ],
    register: (target, ctx) => registerReportsAdminRoutes(target, ctx),
  },
]);

/** 全部业务路由签名（不含健康检查），供冒烟脚本与交接核对使用。 */
export const BUSINESS_ROUTES: readonly string[] = Object.freeze(
  ROUTE_MODULES.flatMap((module) => module.routes.map(([method, url]) => `${method} ${url}`)),
);

/** 健康检查路由签名。 */
export const HEALTH_ROUTE = `GET ${HEALTH_PATH}` as const;

/** 是否已注册某条路由（`method + url`）。 */
function hasRoute(target: FastifyInstance, method: HTTPMethods, url: string): boolean {
  return target.hasRoute({ method, url });
}

/**
 * 把全部业务路由模块 + 健康检查装配到给定实例：
 * - 某模块的全部路由已由调用方预先注册 → 整组跳过（不报重复路由）；
 * - 某模块仅部分路由已存在 → 整组跳过并打印告警（不抛 `FST_ERR_DUPLICATED_ROUTE`）；
 * - 否则整组注册。
 * 返回实际注册的路由条数（含健康检查）与被跳过的模块名，便于冒烟脚本核对。
 */
export function registerAllRouteModules(
  target: FastifyInstance,
  ctx: AppContext,
): { registeredRoutes: number; registeredModules: string[]; skippedModules: string[] } {
  const registeredModules: string[] = [];
  const skippedModules: string[] = [];
  let registeredRoutes = 0;

  if (hasRoute(target, 'GET', HEALTH_PATH)) {
    skippedModules.push('health');
  } else {
    target.get(HEALTH_PATH, async () => ({ data: { status: 'ok' } }));
    registeredRoutes += 1;
  }

  for (const module of ROUTE_MODULES) {
    const existing = module.routes.filter(([method, url]) => hasRoute(target, method, url)).length;
    if (existing === module.routes.length) {
      // 调用方已完整装配该模块（如测试在 buildApp 之后自行 registerXxxRoutes）
      skippedModules.push(module.name);
      continue;
    }
    if (existing > 0) {
      // 部分已存在：无法安全重复注册整组（会触发 FST_ERR_DUPLICATED_ROUTE），整组跳过并告警
      console.warn(
        `[路由装配] 模块 ${module.name} 已有 ${existing}/${module.routes.length} 条路由被外部装配，为避免重复注册整组跳过`,
      );
      skippedModules.push(module.name);
      continue;
    }
    module.register(target, ctx);
    registeredModules.push(module.name);
    registeredRoutes += module.routes.length;
  }

  return { registeredRoutes, registeredModules, skippedModules };
}

/**
 * 路由装配入口（`app.ts` 的 `buildApp` 调用；`ctx` 由 `buildApp` 传入 `{ db, config }`）。
 *
 * - 路由模块延迟到 boot 时在 `app.register(...)` 子插件内装配（见上方「重复装配保护」）；
 * - `onListen`：启动每日到期失效定时任务（`startExpiryScheduler(ctx.db)`：启动补扫一次 + 每日本地 00:10）；
 * - `onClose`：停止定时任务（`stop()`），保证 `app.close()` / 进程退出后无遗留定时器。
 */
export function registerRoutes(
  app: FastifyInstance,
  ctx?: AppContext,
  options: { startScheduler?: boolean } = {},
): void {
  // 兼容 T-01 占位签名：无上下文时不装配任何路由（`buildApp` 始终传入 ctx）。
  if (ctx === undefined) return;

  const startScheduler = options.startScheduler ?? true;
  let scheduler: ExpirySchedulerHandle | null = null;

  // 只在服务真正 listen（= `startServer` 启动服务）且该实例负责调度后启动定时任务：
  // 用 `app.inject()` 的 API 测试不触发 onListen，因此不会有定时清扫副作用；
  // 双站点部署时仅用户端实例启动，避免两份定时器重复补扫。
  app.addHook('onListen', async () => {
    if (!startScheduler || scheduler !== null) return;
    scheduler = startExpiryScheduler(ctx.db);
  });

  app.addHook('onClose', async () => {
    if (scheduler === null) return;
    scheduler.stop();
    scheduler = null;
  });

  app.register(async (instance) => {
    registerAllRouteModules(instance, ctx);
  });
}
