import { RUN_STATUSES } from '@se-workflow/contracts'
import type { RunStatus } from '@se-workflow/contracts'

/** 历史列表筛选条件（日期为本地 YYYY-MM-DD）。 */
export interface RunListFilters {
  trashed?: boolean
  workspaceId?: string
  q?: string
  status?: RunStatus | ''
  startDate?: string
  endDate?: string
  cursor?: string | null
  limit?: number
}

/** 实际发送给 GET /runs 的查询参数。 */
export interface RunListQueryParams {
  trashed?: boolean
  [key: string]: string | number | boolean | undefined
  workspaceId?: string
  q?: string
  status?: RunStatus
  startedFrom?: string
  startedBefore?: string
  cursor?: string
  limit: number
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

export function parseLocalDate(date: string): { year: number; month: number; day: number } | null {
  const m = DATE_RE.exec(date.trim())
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const probe = new Date(year, month - 1, day, 0, 0, 0, 0)
  if (probe.getFullYear() !== year || probe.getMonth() !== month - 1 || probe.getDate() !== day) return null
  return { year, month, day }
}

/** 本地日期 00:00 → UTC ISO（左闭）。 */
export function localDateStartToUtc(date: string): string | undefined {
  const parts = parseLocalDate(date)
  if (!parts) return undefined
  return new Date(parts.year, parts.month - 1, parts.day, 0, 0, 0, 0).toISOString()
}

/** 本地日期次日 00:00 → UTC ISO（右开），与 start 组成左闭右开区间。 */
export function localDateEndToUtcExclusive(date: string): string | undefined {
  const parts = parseLocalDate(date)
  if (!parts) return undefined
  return new Date(parts.year, parts.month - 1, parts.day + 1, 0, 0, 0, 0).toISOString()
}

/** 结束日期早于开始日期时返回 true（用于前端提示并阻止查询）。 */
export function isDateRangeInverted(filters: Pick<RunListFilters, 'startDate' | 'endDate'>): boolean {
  const start = filters.startDate ? parseLocalDate(filters.startDate) : null
  const end = filters.endDate ? parseLocalDate(filters.endDate) : null
  if (!start || !end) return false
  const s = Date.UTC(start.year, start.month - 1, start.day)
  const e = Date.UTC(end.year, end.month - 1, end.day)
  return e < s
}

/**
 * 构造历史列表查询：空条件全部省略（不发送空字符串）；q 去除首尾空白并截断到 100 字符；
 * 日期按本地日 → UTC 左闭右开；limit 默认 20。
 */
export function buildRunListQuery(filters: RunListFilters): RunListQueryParams {
  const query: RunListQueryParams = { limit: clampLimit(filters.limit) }
  if (filters.trashed) query.trashed = true
  const workspaceId = filters.workspaceId?.trim()
  if (workspaceId) query.workspaceId = workspaceId
  const q = filters.q?.trim().slice(0, 100)
  if (q) query.q = q
  const status = filters.status?.trim()
  if (status && (RUN_STATUSES as readonly string[]).includes(status)) {
    query.status = status as RunStatus
  }
  const startedFrom = filters.startDate ? localDateStartToUtc(filters.startDate) : undefined
  if (startedFrom) query.startedFrom = startedFrom
  const startedBefore = filters.endDate ? localDateEndToUtcExclusive(filters.endDate) : undefined
  if (startedBefore) query.startedBefore = startedBefore
  const cursor = filters.cursor?.trim()
  if (cursor) query.cursor = cursor
  return query
}

function clampLimit(limit: number | undefined): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return 20
  return Math.min(100, Math.max(1, Math.floor(limit)))
}

export interface TimelineQueryParams {
  throughSeq: number
  afterSeq?: number
  beforeSeq?: number
  nodeId?: string
  agentId?: string
  kind?: string
  limit?: number
}

/** 时间线查询：可选过滤条件为空时省略；throughSeq 必填。 */
export function buildTimelineQuery(params: TimelineQueryParams): Record<string, string | number | undefined> {
  const query: Record<string, string | number | undefined> = { throughSeq: params.throughSeq }
  if (typeof params.afterSeq === 'number' && Number.isFinite(params.afterSeq) && params.afterSeq >= 0 && params.afterSeq > 0) {
    query.afterSeq = params.afterSeq
  }
  if (typeof params.beforeSeq === 'number' && Number.isFinite(params.beforeSeq) && params.beforeSeq >= 1) {
    query.beforeSeq = Math.floor(params.beforeSeq)
  }
  if (params.nodeId?.trim()) query.nodeId = params.nodeId.trim()
  if (params.agentId?.trim()) query.agentId = params.agentId.trim()
  if (params.kind?.trim()) query.kind = params.kind.trim()
  if (typeof params.limit === 'number' && Number.isFinite(params.limit)) {
    query.limit = Math.min(100, Math.max(1, Math.floor(params.limit)))
  } else {
    query.limit = 50
  }
  return query
}
