/**
 * Fastify 应用装配（DES-11、DES-12、DES-40、DES-48、DES-84）。
 *
 * 本文件负责：
 * 1. 统一错误兜底（DES-40/DES-48 失败响应体 `{ code, message, field?, details? }`；未捕获异常 → 500 通用文案，不泄露堆栈与 SQL）；
 * 2. 同源静态托管 `dist/web`（前端构建产物；哈希路由，缺失静态资源不退回 index.html）；
 * 3. 调用 `routes/index.ts` 的 `registerRoutes(app, ctx)` 完成路由装配（T-01 为占位，T-10 覆盖为完整装配）。
 *
 * 原因码与文案由 messages.ts（后续任务）产生：本文件只按「既有 25 码 → HTTP 状态」映射输出，
 * 不新增原因码（DEC-04）。业务代码抛出的错误对象满足 `AppErrorLike`（code + message + 可选 field/details）
 * 即按原因码响应；其余未知异常一律 500 通用文案。
 */

import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { AppConfig } from './config';
import type { Database } from './db/connection';
import { AppError } from './errors';
import { ADMIN_SITE_PORT, READER_SITE_PORT, requestSitePort } from './guards/session';
import { registerRoutes } from './routes';

/** 应用上下文：路由层、guard、service 通过它取得数据库连接与运行配置。 */
export interface AppContext {
  db: Database;
  config: AppConfig;
}

/** 上游表 A-1 的 25 个原因码（DES-40、DES-48；不得新增、不得改名）。 */
export const REASON_CODES = [
  'E_VALIDATION',
  'E_PARAM_RANGE',
  'E_AUTH_FAILED',
  'E_ACCOUNT_LOCKED',
  'E_ACCOUNT_DISABLED',
  'E_SESSION_EXPIRED',
  'E_MUST_CHANGE_PWD',
  'E_FORBIDDEN',
  'E_NOT_FOUND',
  'E_DUPLICATE_CARD',
  'E_DUPLICATE_COPY',
  'E_INVALID_STATE',
  'E_FROZEN_OVERDUE',
  'E_FROZEN_FINE',
  'E_FROZEN_DAMAGE',
  'E_LOAN_LIMIT',
  'E_COPY_NOT_AVAILABLE',
  'E_RENEW_LIMIT',
  'E_RENEW_RESERVED',
  'E_RESERVATION_NOT_ALLOWED',
  'E_RESERVATION_LIMIT',
  'E_RESERVATION_DUPLICATE',
  'E_HOLD_EXPIRED',
  'E_HOLD_NOT_READY',
  'E_FINE_ALREADY_PAID',
] as const;

export type ReasonCode = (typeof REASON_CODES)[number];

const REASON_CODE_SET: ReadonlySet<string> = new Set<string>(REASON_CODES);

/** HTTP 状态码与原因码的固定对应（DES-40；上游 7.4 第 4 条）。 */
export const HTTP_STATUS_BY_CODE: Readonly<Record<ReasonCode, number>> = Object.freeze({
  E_SESSION_EXPIRED: 401,
  E_AUTH_FAILED: 401,
  E_FORBIDDEN: 403,
  E_ACCOUNT_LOCKED: 403,
  E_ACCOUNT_DISABLED: 403,
  E_MUST_CHANGE_PWD: 403,
  E_NOT_FOUND: 404,
  E_VALIDATION: 400,
  E_PARAM_RANGE: 400,
  E_DUPLICATE_CARD: 409,
  E_DUPLICATE_COPY: 409,
  E_INVALID_STATE: 409,
  E_FROZEN_OVERDUE: 409,
  E_FROZEN_FINE: 409,
  E_FROZEN_DAMAGE: 409,
  E_LOAN_LIMIT: 409,
  E_COPY_NOT_AVAILABLE: 409,
  E_RENEW_LIMIT: 409,
  E_RENEW_RESERVED: 409,
  E_RESERVATION_NOT_ALLOWED: 409,
  E_RESERVATION_LIMIT: 409,
  E_RESERVATION_DUPLICATE: 409,
  E_HOLD_EXPIRED: 409,
  E_HOLD_NOT_READY: 409,
  E_FINE_ALREADY_PAID: 409,
});

/** 未捕获异常的统一 500 响应体（非业务原因码，仅表示服务端内部错误，不泄露堆栈与 SQL）。 */
export interface InternalErrorBody {
  code: 'E_INTERNAL';
  message: string;
}

export const INTERNAL_ERROR_MESSAGE = '服务器内部错误，请稍后重试';

/** 业务错误对象形状（由 guards / services 抛出；与 AppError 结构兼容）。 */
export interface AppErrorLike {
  code: ReasonCode;
  message: string;
  field?: string;
  details?: Record<string, unknown>;
  /** 可选显式 HTTP 状态；未给时按 HTTP_STATUS_BY_CODE 映射 */
  httpStatus?: number;
}

export function isReasonCode(value: unknown): value is ReasonCode {
  return typeof value === 'string' && REASON_CODE_SET.has(value);
}

export function isAppErrorLike(error: unknown): error is AppErrorLike {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { code?: unknown; message?: unknown };
  return isReasonCode(candidate.code) && typeof candidate.message === 'string';
}

export function httpStatusForCode(code: ReasonCode): number {
  return HTTP_STATUS_BY_CODE[code];
}

/** 统一失败响应体（DES-40）：`{ code, message, field?, details? }`。 */
export function errorBody(error: AppErrorLike): Record<string, unknown> {
  const body: Record<string, unknown> = { code: error.code, message: error.message };
  if (error.field !== undefined) body.field = error.field;
  if (error.details !== undefined) body.details = error.details;
  return body;
}

const MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
};

function isFile(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

/** 把 URL 相对路径安全地解析到静态根内（拒绝 `..` 越界与绝对路径逃逸）。 */
function safeResolveWithin(rootDir: string, relativePath: string): string | null {
  const normalized = path.normalize(relativePath).replace(/^([/\\]|\.\.([/\\]|$))+/, '');
  const absolute = path.resolve(rootDir, normalized);
  const rootWithSep = rootDir.endsWith(path.sep) ? rootDir : `${rootDir}${path.sep}`;
  if (absolute !== rootDir && !absolute.startsWith(rootWithSep)) return null;
  return absolute;
}

function sendStaticFile(reply: FastifyReply, absolutePath: string): void {
  const ext = path.extname(absolutePath).toLowerCase();
  const mime = MIME_TYPES[ext] ?? 'application/octet-stream';
  if (absolutePath.endsWith('index.html')) {
    reply.header('Cache-Control', 'no-cache');
  } else if (absolutePath.includes(`${path.sep}assets${path.sep}`)) {
    reply.header('Cache-Control', 'public, max-age=31536000, immutable');
  }
  reply.code(200).type(mime).send(fs.createReadStream(absolutePath));
}

/** 路径是否为 `/api` 命名空间（不参与静态托管）。 */
export function isApiPath(url: string): boolean {
  const pathname = url.split('?')[0].split('#')[0];
  return pathname === '/api' || pathname.startsWith('/api/');
}

/** 双站点部署中的站点侧别。 */
export type SiteSide = 'reader' | 'admin';

/** 按监听端口判定站点侧别；非 8080/8081（单端口模式与 app.inject() 测试）返回 null。 */
export function siteSideForPort(port: number | null): SiteSide | null {
  if (port === READER_SITE_PORT) return 'reader';
  if (port === ADMIN_SITE_PORT) return 'admin';
  return null;
}

/** 两端共用的 API 精确路径（健康检查、会话接口）。 */
const SITE_COMMON_API_PATHS: readonly string[] = Object.freeze([
  '/api/health',
  '/api/auth/me',
  '/api/auth/logout',
  '/api/auth/password/change',
]);
/** 两端共用的 API 目录前缀（图书检索与详情：匿名/读者/管理员均可访问）。 */
const SITE_COMMON_API_PREFIXES: readonly string[] = Object.freeze(['/api/books']);

/** 各站点额外允许访问的 API 精确路径或目录前缀。 */
const SITE_API_ALLOW: Readonly<Record<SiteSide, readonly string[]>> = Object.freeze({
  reader: Object.freeze(['/api/auth/reader/login', '/api/reader/']),
  admin: Object.freeze(['/api/auth/admin/login', '/api/admin/']),
});

/** 判断某 API 路径是否允许由指定站点访问。 */
export function isApiAllowedForSite(url: string, side: SiteSide): boolean {
  const pathname = url.split('?')[0].split('#')[0];
  if (SITE_COMMON_API_PATHS.includes(pathname)) return true;
  if (SITE_COMMON_API_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))) return true;
  return SITE_API_ALLOW[side].some((entry) =>
    entry.endsWith('/') ? pathname.startsWith(entry) : pathname === entry,
  );
}

/** 注册端口级 API 隔离钩子：8080 仅放行读者/公开接口，8081 仅放行管理接口。 */
export function registerSiteIsolation(app: FastifyInstance): void {
  app.addHook('onRequest', async (request) => {
    const side = siteSideForPort(requestSitePort(request));
    if (side === null) return;
    const url = request.raw.url ?? '/';
    if (!isApiPath(url)) return;
    if (!isApiAllowedForSite(url, side)) throw new AppError('E_FORBIDDEN', 'DEFAULT');
  });
}

/**
 * 尝试同源静态托管 `dist/web`。返回 true 表示已发送响应。
 * - `/api`、`/api/*` 不参与静态托管（交给路由 / 404 兜底）；
 * - 带扩展名的资源缺失时**不**退回 index.html（避免把 .js 请求返回 HTML）；
 * - 目录路径 / 无扩展名路径（哈希路由场景基本用不到）回退到 `index.html`。
 */
export function tryServeStatic(request: FastifyRequest, reply: FastifyReply, webDistDir: string): boolean {
  const rawUrl = request.raw.url ?? '/';
  const pathname = rawUrl.split('?')[0].split('#')[0];
  if (isApiPath(rawUrl)) return false;
  if (!fs.existsSync(webDistDir)) return false;

  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  const relative = decoded.replace(/^\/+/, '');
  const indexFile = path.join(webDistDir, 'index.html');

  if (relative !== '') {
    const candidate = safeResolveWithin(webDistDir, relative);
    if (candidate !== null && isFile(candidate)) {
      sendStaticFile(reply, candidate);
      return true;
    }
    if (path.extname(relative) !== '') return false;
  }
  if (isFile(indexFile)) {
    sendStaticFile(reply, indexFile);
    return true;
  }
  return false;
}

/** 统一错误兜底（DES-40、DES-48）。`webDistDir` 用于 404 兜底中的同源静态托管。 */
export function registerErrorHandler(app: FastifyInstance, webDistDir: string = ''): void {
  app.setErrorHandler((error, request, reply) => {
    if (isAppErrorLike(error)) {
      const status = error.httpStatus ?? httpStatusForCode(error.code);
      reply.code(status).type('application/json; charset=utf-8').send(errorBody(error));
      return;
    }
    // Fastify 入参 schema 校验失败（AJV）→ 400 + E_VALIDATION（文案由后续 messages.ts 接管细化）
    if (typeof error === 'object' && error !== null && (error as { validation?: unknown }).validation) {
      reply
        .code(400)
        .type('application/json; charset=utf-8')
        .send({ code: 'E_VALIDATION', message: '请求参数校验失败，请检查后重试' });
      return;
    }
    const statusCode = (error as { statusCode?: unknown } | null)?.statusCode;
    if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500 && statusCode !== 404) {
      // 客户端错误（如 JSON 解析失败）：仍按 400 + E_VALIDATION 输出，不泄露内部细节
      reply
        .code(400)
        .type('application/json; charset=utf-8')
        .send({ code: 'E_VALIDATION', message: '请求格式不正确，请检查后重试' });
      return;
    }
    // 未捕获异常：统一 500 + 通用文案；堆栈只写服务端控制台/运行日志，不回响应（DES-48）
    request.log.error({ err: error }, '未捕获异常');
    console.error(`[错误] ${request.method} ${request.url} 未捕获异常：`, error);
    reply
      .code(500)
      .type('application/json; charset=utf-8')
      .send({ code: 'E_INTERNAL', message: INTERNAL_ERROR_MESSAGE } satisfies InternalErrorBody);
  });

      app.setNotFoundHandler((request, reply) => {
    const isRead = request.method === 'GET' || request.method === 'HEAD';
    if (isRead && tryServeStatic(request, reply, webDistDir)) return;
    // 非 /api 的页面/资源请求：前端未构建时给出可执行的提示（而非 404）
    if (isRead && !isApiPath(request.raw.url ?? '/') && !fs.existsSync(webDistDir)) {
      reply
        .code(503)
        .type('text/html; charset=utf-8')
        .send(
          '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>前端资源尚未构建</title>' +
            '<body><h1>前端资源尚未构建</h1><p>请在项目根目录执行 <code>npm run build</code> 后重新启动服务。</p></body></html>',
        );
      return;
    }
    reply
      .code(404)
      .type('application/json; charset=utf-8')
      .send({ code: 'E_NOT_FOUND', message: '请求的资源不存在，请刷新页面后重试' });
  });
}

export interface BuildAppOptions {
  /** 是否开启 Fastify 内置日志（默认 false：避免请求日志记录 Cookie/令牌，运行日志由独立日志模块负责） */
  logger?: boolean;
  /** 是否由该实例启动到期失效定时任务（双站点部署时只让其中一个实例为 true，默认 true） */
  scheduler?: boolean;
}

/**
 * 构建 Fastify 应用实例（不监听端口；监听由 index.ts 负责，便于测试注入）。
 * 装配顺序：错误兜底 → 端口隔离钩子 → 路由装配（routes/index.ts）→ 静态托管（404 兜底中处理）。
 */
export function buildApp(ctx: AppContext, options: BuildAppOptions = {}): FastifyInstance {
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: 1024 * 1024,
    trustProxy: false,
    });
  registerErrorHandler(app, ctx.config.webDistDir);
  registerSiteIsolation(app);
  registerRoutes(app, ctx, { startScheduler: options.scheduler ?? true });

  // 健康检查占位：仅返回服务存活，不含任何业务数据（T-10 可按需扩展/覆盖）
  app.get('/api/health', async () => ({ data: { status: 'ok' } }));

  return app;
}
