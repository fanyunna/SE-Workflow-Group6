export {
  buildRunListQuery,
  buildTimelineQuery,
  isDateRangeInverted,
  localDateStartToUtc,
  localDateEndToUtcExclusive,
  parseLocalDate,
} from '../../transport/queryParams.js'
export type { RunListFilters, RunListQueryParams, TimelineQueryParams } from '../../transport/queryParams.js'

import type { RunStatus } from '@se-workflow/contracts'

export interface HistoryFilterState {
  workspaceId: string
  q: string
  status: RunStatus | ''
  startDate: string
  endDate: string
}

export const EMPTY_HISTORY_FILTERS: HistoryFilterState = {
  workspaceId: '',
  q: '',
  status: '',
  startDate: '',
  endDate: '',
}

export function hasActiveHistoryFilters(filters: HistoryFilterState): boolean {
  return Boolean(
    filters.workspaceId.trim() ||
      filters.q.trim() ||
      filters.status ||
      filters.startDate ||
      filters.endDate,
  )
}

/** 历史详情 URL：atSeq 写入查询参数（刷新可复原）。 */
export function historyDetailPath(runId: string, atSeq?: number | null): string {
  const base = `/history/${encodeURIComponent(runId)}`
  return typeof atSeq === 'number' && Number.isFinite(atSeq) && atSeq >= 0 ? `${base}?atSeq=${Math.floor(atSeq)}` : base
}
