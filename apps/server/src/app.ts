import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import Fastify, { type FastifyInstance } from 'fastify'
import fastifyStatic from '@fastify/static'
import { DEFAULT_ERROR_STATUS } from '@se-workflow/contracts'
import { HistoryReader } from '@se-workflow/history'
import { createHistorySource } from './history-source.js'
import { createAppLogger, silentLogger, type AppLogger } from '@se-workflow/observability'
import { acquireInstanceLock, openStore, systemClock, type Clock, type InstanceLock, type Store } from '@se-workflow/storage'
import { ApiError, errorBody, isApiError } from './errors.js'
import { SecurityManager } from './security.js'
import { EventHub } from './sse.js'
import { Runtime } from './runtime.js'
import { registerRoutes } from './routes.js'
import { showWindowsPicker } from './directory-picker.js'

export interface CreateAppOptions {
  showPicker?: typeof showWindowsPicker
  /** 数据目录；缺省 SE_WORKFLOW_DATA_DIR 或系统应用数据目录下的 se-workflow。 */
  dataDir?: string
  /** 浏览器静态产物目录；缺省 apps/web/dist（存在时启用）。传 null 禁用静态服务。 */
  webDist?: string | null
  clock?: Clock
  logger?: AppLogger
  silent?: boolean
  llmFactory?: ConstructorParameters<typeof Runtime>[0]['llmFactory']
  pollIntervalMs?: number
  retryDelayMs?: number
  maxWorkers?: number
  allowedOrigins?: string[]
  /** 是否取得单实例锁（测试可关闭；正式启动必须开启）。 */
  acquireLock?: boolean
  autoStart?: boolean
}

export interface AppHandle {
  app: FastifyInstance
  store: Store
  runtime: Runtime
  hub: EventHub
  security: SecurityManager
  reader: HistoryReader
  logger: AppLogger
  dataDir: string
  port: number | null
  listen(port?: number, host?: string): Promise<{ url: string; port: number }>
  close(): Promise<void>
}

export function defaultDataDir(): string {
  if (process.env.SE_WORKFLOW_DATA_DIR && process.env.SE_WORKFLOW_DATA_DIR.trim() !== '') {
    return resolve(process.env.SE_WORKFLOW_DATA_DIR.trim())
  }
  const home = homedir()
  if (process.platform === 'win32') return join(process.env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'se-workflow')
  if (process.platform === 'darwin') return join(home, 'Library', 'Application Support', 'se-workflow')
  return join(process.env.XDG_DATA_HOME && process.env.XDG_DATA_HOME.trim() !== '' ? process.env.XDG_DATA_HOME : join(home, '.local', 'share'), 'se-workflow')
}

const DEFAULT_WEB_DIST = fileURLToPath(new URL('../../web/dist', import.meta.url))

/** 识别 SQLite 只读/磁盘满/忙等“暂时不可用”错误，映射为 503 UNAVAILABLE，而非 500 代码缺陷。 */
function isStorageUnavailable(err: unknown): boolean {
  const fe = err as { code?: string; message?: string } | null
  const code = typeof fe?.code === 'string' ? fe.code : ''
  if (/^SQLITE_(READONLY|FULL|BUSY|LOCKED|IOERR|CANTOPEN|CORRUPT|PROTOCOL|NOTADB)/.test(code)) return true
  const msg = typeof fe?.message === 'string' ? fe.message : err instanceof Error ? err.message : ''
  return /readonly database|database is locked|database table is locked|disk I\/O error|database disk image is malformed|unable to open database file/i.test(msg)
}

export async function createApp(options: CreateAppOptions = {}): Promise<AppHandle> {
  const dataDir = resolve(options.dataDir ?? defaultDataDir())
  const clock = options.clock ?? systemClock
  let lock: InstanceLock | null = null
  if (options.acquireLock !== false) {
    lock = acquireInstanceLock(dataDir)
  }
  let store: Store
  try {
    store = openStore({ dataDir, clock })
  } catch (err) {
    lock?.release()
    throw err
  }
  const logLevelRaw = String(store.getSetting<string>('logging.level') ?? 'info')
  const logLevel = (['debug', 'info', 'warn', 'error'] as const).includes(logLevelRaw as never) ? (logLevelRaw as 'debug' | 'info' | 'warn' | 'error') : 'info'
  const retentionRaw = Number(store.getSetting<number>('logging.retentionDays') ?? 14)
  const retentionDays = Number.isFinite(retentionRaw) && retentionRaw >= 1 ? Math.floor(retentionRaw) : 14
  const logger =
    options.logger ??
    (options.silent
      ? silentLogger()
      : createAppLogger({ logsDir: join(dataDir, 'logs'), now: () => clock.now(), level: logLevel, retentionDays }))
  const hub = new EventHub()
  const reader = new HistoryReader(createHistorySource(store), { now: () => clock.now() })
  const security = new SecurityManager({ allowedOrigins: options.allowedOrigins, now: () => clock.now() })
  const runtime = new Runtime({
    store,
    reader,
    logger: logger.child({ component: 'runtime' }),
    hub,
    clock,
    ...(options.llmFactory ? { llmFactory: options.llmFactory } : {}),
    ...(options.pollIntervalMs != null ? { pollIntervalMs: options.pollIntervalMs } : {}),
    ...(options.retryDelayMs != null ? { retryDelayMs: options.retryDelayMs } : {}),
    ...(options.maxWorkers != null ? { maxWorkersOverride: options.maxWorkers } : {}),
  })

  const app = Fastify({
    logger: false,
    bodyLimit: 2 * 1024 * 1024,
    trustProxy: false,
    disableRequestLogging: true,
    ignoreTrailingSlash: true,
  })

  app.addHook('onRequest', async (req, reply) => {
    const headerId = req.headers['x-request-id']
    const requestId = typeof headerId === 'string' && headerId.trim() !== '' && headerId.length <= 100 ? headerId.trim() : `req_${Math.random().toString(36).slice(2, 10)}`
    ;(req as FastifyRequestWithId).requestId = requestId
    reply.header('x-request-id', requestId)
    reply.header('x-content-type-options', 'nosniff')
    reply.header('referrer-policy', 'no-referrer')
  })

  app.setErrorHandler((err, req, reply) => {
    const requestId = (req as FastifyRequestWithId).requestId ?? `req_${Math.random().toString(36).slice(2, 10)}`
    if (isApiError(err)) {
      if (err.status >= 500) logger.error('请求失败', { code: err.code, path: req.url, message: err.message }, { requestId })
      else logger.warn('请求被拒绝', { code: err.code, path: req.url, message: err.message }, { requestId })
      return reply.code(err.status).send(errorBody(err, requestId))
    }
    const fe = err as { validation?: unknown; statusCode?: number; code?: string; message?: string }
    if (fe.validation || fe.code === 'FST_ERR_CTP_INVALID_JSON_BODY' || fe.code === 'FST_ERR_CTP_EMPTY_JSON_BODY' || fe.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') {
      const e = new ApiError('BAD_REQUEST', fe.code === 'FST_ERR_CTP_INVALID_JSON_BODY' ? '请求体不是合法 JSON' : (fe.message ?? '请求格式无效'))
      return reply.code(400).send(errorBody(e, requestId))
    }
    if (fe.statusCode === 413) {
      return reply.code(413).send(errorBody(new ApiError('PAYLOAD_TOO_LARGE', '请求体过大（上限 2 MiB）'), requestId))
    }
    if (isStorageUnavailable(err)) {
      const e = new ApiError('UNAVAILABLE', '存储暂不可写或不可用（只读、磁盘空间不足或数据库忙）；请检查数据目录与磁盘空间后重试', { sqliteCode: fe.code ?? null }, 503)
      logger.error('存储不可用', { path: req.url, sqliteCode: fe.code ?? null, errorMessage: fe.message ?? String(err) }, { requestId })
      return reply.code(503).send(errorBody(e, requestId))
    }
    logger.error('未处理的服务异常', { path: req.url, errorMessage: fe.message ?? String(err), stack: err instanceof Error ? err.stack?.split('\n').slice(0, 8).join(' | ') : undefined }, { requestId })
    return reply.code(500).send(errorBody(new ApiError('INTERNAL', '服务内部错误；请携带 requestId 查看诊断日志'), requestId))
  })

  const webDist = options.webDist === null ? null : (options.webDist ?? DEFAULT_WEB_DIST)
  const serveWeb = webDist != null && existsSync(join(webDist, 'index.html'))
  if (serveWeb && webDist) {
    // Vite 重新构建会更换文件名，按请求查找，避免只注册启动时的文件。
    await app.register(fastifyStatic, {
      root: webDist,
      wildcard: true,
      allowedPath: (_path, _root, req) => !req.url.startsWith('/api/'),
    })
  }

  app.setNotFoundHandler((req, reply) => {
    const requestId = (req as FastifyRequestWithId).requestId ?? `req_${Math.random().toString(36).slice(2, 10)}`
    const url = req.url.split('?')[0] ?? '/'
    if (url.startsWith('/api/')) {
      return reply.code(404).send(errorBody(new ApiError('NOT_FOUND', `接口不存在：${req.method} ${url}`, undefined, 404), requestId))
    }
    if (req.method === 'GET' && serveWeb && !url.startsWith('/assets/')) {
      return reply.type('text/html; charset=utf-8').sendFile('index.html')
    }
    return reply.code(404).type('text/plain; charset=utf-8').send('Not Found')
  })

  registerRoutes(app, {
    showPicker: options.showPicker ?? showWindowsPicker,
    store,
    runtime,
    reader,
    security,
    hub,
    logger: logger.child({ component: 'http' }),
    dataDir,
    webDist: serveWeb ? (webDist ?? null) : null,
  })

  let closed = false
  const handle: AppHandle = {
    app,
    store,
    runtime,
    hub,
    security,
    reader,
    logger,
    dataDir,
    port: null,
    async listen(port?: number, host?: string): Promise<{ url: string; port: number }> {
      const listenPort = port ?? (process.env.SE_WORKFLOW_PORT ? Number(process.env.SE_WORKFLOW_PORT) : 3088)
      const listenHost = host ?? '127.0.0.1'
      // 先完成启动恢复（核对中断现场/重置 outbox/清理旧授权）再开放可写入口
      await runtime.whenReady()
      await app.listen({ port: listenPort, host: listenHost })
      const address = app.server.address()
      const actualPort = typeof address === 'object' && address ? address.port : listenPort
      handle.port = actualPort
      return { url: `http://${listenHost}:${actualPort}`, port: actualPort }
    },
    async close(): Promise<void> {
      if (closed) return
      closed = true
      try {
        await runtime.close()
      } catch {
        // ignore
      }
      try {
        hub.close()
      } catch {
        // ignore
      }
      try {
        await app.close()
      } catch {
        // ignore
      }
      try {
        store.close()
      } catch {
        // ignore
      }
      lock?.release()
    },
  }

  if (options.autoStart !== false) {
    runtime.start()
  }
  return handle
}

interface FastifyRequestWithId {
  requestId?: string
}

export { DEFAULT_ERROR_STATUS }
