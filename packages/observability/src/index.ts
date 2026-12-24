import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { Logger } from 'tslog'
import { redactSecrets, redactValue } from '@se-workflow/contracts'

export interface LogContext {
  component?: string
  requestId?: string
  runId?: string
  nodeId?: string
  agentId?: string
  sessionId?: string
  taskId?: string
  callId?: string
  eventSeq?: number
  durationMs?: number
  errorCode?: string
}

export interface AppLogger {
  debug(message: string, data?: Record<string, unknown>, ctx?: LogContext): void
  info(message: string, data?: Record<string, unknown>, ctx?: LogContext): void
  warn(message: string, data?: Record<string, unknown>, ctx?: LogContext): void
  error(message: string, data?: Record<string, unknown>, ctx?: LogContext): void
  child(ctx: LogContext): AppLogger
  readonly file: string | null
  readonly degraded: boolean
}

export interface LoggerOptions {
  /** 日志目录；为空时只输出到控制台（测试用 silent）。 */
  logsDir?: string
  level?: 'debug' | 'info' | 'warn' | 'error'
  retentionDays?: number
  silent?: boolean
  now?: () => Date
}

const LEVEL_ID: Record<string, number> = { debug: 2, info: 3, warn: 4, error: 5 }

function dayStamp(d: Date): string {
  return d.toISOString().slice(0, 10)
}

export function createAppLogger(options: LoggerOptions = {}): AppLogger {
  const level = options.level ?? 'info'
  const retentionDays = options.retentionDays ?? 14
  const now = options.now ?? (() => new Date())
  const silent = options.silent === true
  let degraded = false
  let file: string | null = null
  let tslog: Logger<unknown> | null = null
  let currentDay = ''

  if (options.logsDir) {
    try {
      mkdirSync(options.logsDir, { recursive: true })
      tslog = new Logger({
        name: 'se-workflow',
        // 文件日志由下方 transport 独占写入，避免 v5 默认 stdout 缓冲输出造成重复/丢失
        type: 'hidden',
        minLevel: LEVEL_ID[level] ?? 3,
        stack: { capture: 'off' },
      })
      tslog.attachTransport((record: Record<string, unknown>) => {
        try {
          const meta = record._logMeta as { date?: string; logLevelName?: string; name?: string; parentNames?: string[] } | undefined
          const date = meta?.date ? new Date(meta.date) : now()
          const day = dayStamp(date)
          if (day !== currentDay) {
            currentDay = day
            file = join(options.logsDir!, `se-workflow-${day}.log`)
            cleanupOldLogs(options.logsDir!, retentionDays, now)
          }
          // tslog v5 记录形如 { 0: message, 1: data, _logMeta }；兼容 v4 的 args 数组
          const rawArgs: unknown[] = Array.isArray(record.args)
            ? (record.args as unknown[])
            : [record['0'], record['1']].filter((v) => v !== undefined)
          const [message, data] = rawArgs
          const ctx = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {}
          const safeCtx = redactValue(ctx) as Record<string, unknown>
          const detail = safeCtx.message
          delete safeCtx.message
          const logRecord = {
            timestamp: date.toISOString(),
            level: meta?.logLevelName ?? 'INFO',
            component: (safeCtx.component as string) ?? meta?.parentNames?.[0] ?? meta?.name ?? 'app',
            ...safeCtx,
            ...(detail !== undefined ? { detail } : {}),
            message: redactSecrets(String(message ?? '')),
          }
          appendFileSync(file!, `${JSON.stringify(logRecord)}\n`, 'utf8')
        } catch {
          degraded = true
        }
      })
    } catch {
      degraded = true
      tslog = null
    }
  }

  const emit = (lvl: 'debug' | 'info' | 'warn' | 'error', message: string, data: Record<string, unknown> | undefined, ctx: LogContext | undefined): void => {
    if (silent) return
    const merged = { ...(data ?? {}), ...(ctx ?? {}) }
    if (tslog) {
      const safe = redactValue(merged) as Record<string, unknown>
      if (lvl === 'debug') tslog.debug(message, safe)
      else if (lvl === 'info') tslog.info(message, safe)
      else if (lvl === 'warn') tslog.warn(message, safe)
      else tslog.error(message, safe)
    } else if (!silent) {
      // 没有日志目录时退回标准错误输出（测试可通过 silent 关闭）
      const line = JSON.stringify({ timestamp: now().toISOString(), level: lvl.toUpperCase(), ...(redactValue(merged) as object), message: redactSecrets(message) })
      if (lvl === 'error' || lvl === 'warn') console.error(line)
      else if (options.logsDir === undefined && options.silent !== true && process.env.SE_WORKFLOW_LOG_STDOUT === '1') console.log(line)
    }
  }

  const make = (base: LogContext): AppLogger => ({
    debug: (m, d, c) => emit('debug', m, d, { ...base, ...c }),
    info: (m, d, c) => emit('info', m, d, { ...base, ...c }),
    warn: (m, d, c) => emit('warn', m, d, { ...base, ...c }),
    error: (m, d, c) => emit('error', m, d, { ...base, ...c }),
    child(c) {
      return make({ ...base, ...c })
    },
    get file() {
      return file
    },
    get degraded() {
      return degraded
    },
  })

  return make({ component: 'app' })
}

function cleanupOldLogs(dir: string, retentionDays: number, now: () => Date): void {
  try {
    const cutoff = now().getTime() - retentionDays * 24 * 60 * 60 * 1000
    for (const name of readdirSync(dir)) {
      if (!/^se-workflow-\d{4}-\d{2}-\d{2}\.log$/.test(name)) continue
      const full = join(dir, name)
      try {
        if (existsSync(full) && statSync(full).mtimeMs < cutoff) rmSync(full, { force: true })
      } catch {
        // 单个旧文件清理失败不影响日志
      }
    }
  } catch {
    // 目录不可读时忽略
  }
}

/** 创建静默 logger（单元测试用）。 */
export function silentLogger(): AppLogger {
  return createAppLogger({ silent: true })
}

/** 读取日志目录下最近一个日志文件的内容（测试与诊断导出用）。 */
export function readLatestLog(logsDir: string): string {
  try {
    const files = readdirSync(logsDir)
      .filter((f) => f.endsWith('.log'))
      .sort()
    if (files.length === 0) return ''
    return readFileSync(join(logsDir, files[files.length - 1]!), 'utf8')
  } catch {
    return ''
  }
}
