import { useEffect, useMemo, useState } from 'react'
import { ConfirmDialog } from '../../components/Modal.js'
import { useHistoryTrash } from '../../transport/mutations.js'
import { RUN_STATUSES, isTerminalRunStatus } from '@se-workflow/contracts'
import type { RunListItem, RunStatus } from '@se-workflow/contracts'
import { Link } from '../../app/router.js'
import { SidebarToggle } from '../../app/shell.js'
import { EmptyState, ErrorBanner, LoadingBlock } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import { RunStatusTag, StatusIcon } from '../../components/Status.js'
import {
  formatDateTime,
  formatElapsed,
  phaseTitle,
  runStatusTitle,
  runStatusTone,
  shortRunId,
} from '../../app/format.js'
import { useActiveRun, useRunHistoryList, useWorkspaces } from '../../transport/queries.js'
import { ActiveRunTodoPill } from '../approvals/ActiveRunTodoPill.js'
import {
  EMPTY_HISTORY_FILTERS,
  hasActiveHistoryFilters,
  isDateRangeInverted,
  localDateEndToUtcExclusive,
  localDateStartToUtc,
} from './historyQuery.js'
import type { HistoryFilterState } from './historyQuery.js'

const PAGE_LIMIT = 20
const NARROW_FILTER_QUERY = '(max-width: 760px)'

function isNarrowViewport(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(NARROW_FILTER_QUERY).matches
    : false
}

/**
 * 运行历史列表 /history：
 * - 默认筛选当前工作区（有活动运行取其工作区，否则全部工作区），可切“全部工作区”；
 * - 关键词（≤100 字符）、状态、开始日期起止（本地日 → UTC 左闭右开）；
 * - 每页 20 条，使用游标栈上一页/下一页；筛选变化重置游标；清空筛选；
 * - 窄屏默认折叠筛选表单，点击“筛选”展开，避免挤压列表。
 */
export function HistoryListPage() {
  const trash = useHistoryTrash()
  const [trashed, setTrashed] = useState(false)
  const [target, setTarget] = useState<RunListItem | null>(null)
  const activeQuery = useActiveRun()
  const workspacesQuery = useWorkspaces()
  const active = activeQuery.data?.active ?? null
  const workspaces = workspacesQuery.data ?? []

  const [filters, setFilters] = useState<HistoryFilterState>(EMPTY_HISTORY_FILTERS)
  const [defaultApplied, setDefaultApplied] = useState(false)
  const [cursorStack, setCursorStack] = useState<Array<string | null>>([null])
  const [narrow, setNarrow] = useState(isNarrowViewport)
  const [filtersOpen, setFiltersOpen] = useState(false)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia(NARROW_FILTER_QUERY)
    const onChange = () => setNarrow(mq.matches)
    onChange()
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  // 默认工作区：有活动运行时取其工作区；否则全部工作区。只应用一次，之后由用户控制。
  useEffect(() => {
    if (defaultApplied || activeQuery.isPending) return
    if (active?.workspaceId) {
      setFilters((prev) => (prev.workspaceId ? prev : { ...prev, workspaceId: active.workspaceId }))
    }
    setDefaultApplied(true)
  }, [defaultApplied, activeQuery.isPending, active])

  const cursor = cursorStack[cursorStack.length - 1] ?? undefined
  const inverted = isDateRangeInverted(filters)
  const ready = defaultApplied && !inverted
  const listQuery = useRunHistoryList(
    {
      workspaceId: filters.workspaceId,
      q: filters.q,
      status: filters.status,
      startDate: filters.startDate,
      endDate: filters.endDate,
      trashed,
      cursor,
      limit: PAGE_LIMIT,
    },
    ready,
  )

  const data = listQuery.data
  const items = data?.items ?? []
  const nextCursor = data?.nextCursor ?? null
  const page = cursorStack.length
  const fetching = listQuery.isFetching
  const hasFilter = hasActiveHistoryFilters(filters)
  const showFilters = !narrow || filtersOpen

  useEffect(() => {
    if (ready && listQuery.isSuccess && !fetching && !items.length && page > 1) {
      setCursorStack((stack) => stack.slice(0, -1))
    }
  }, [ready, listQuery.isSuccess, fetching, items.length, page])

  const workspaceOptions = useMemo(() => {
    const options = workspaces.map((ws) => ({ id: ws.workspaceId, label: ws.name }))
    if (active && !options.some((o) => o.id === active.workspaceId)) {
      options.push({ id: active.workspaceId, label: active.workspaceLabel })
    }
    return options
  }, [workspaces, active])

  const updateFilters = (patch: Partial<HistoryFilterState>) => {
    setFilters((prev) => ({ ...prev, ...patch }))
    setCursorStack([null])
  }
  const clearFilters = () => {
    setFilters(EMPTY_HISTORY_FILTERS)
    setCursorStack([null])
  }
  const goNext = () => {
    if (!nextCursor || fetching) return
    setCursorStack((stack) => [...stack, nextCursor])
  }
  const goPrev = () => {
    if (cursorStack.length <= 1 || fetching) return
    setCursorStack((stack) => stack.slice(0, -1))
  }

  const rangeHint =
    filters.startDate || filters.endDate
      ? `UTC 查询区间：${filters.startDate ? (localDateStartToUtc(filters.startDate) ?? '—') : '不限'} ～ ${filters.endDate ? (localDateEndToUtcExclusive(filters.endDate) ?? '—') : '不限'}（含起止日）`
      : '按本机日期筛选，包含起止当天。'

  return (
    <div className="page history-list-page">
      <header className="topbar">
        <SidebarToggle />
        <h1 className="run-title">运行历史</h1>
        <span className="tag tone-muted desktop-only">
          <Icon name="lock" /> 只读回放
        </span>
        <div className="push" />
        <ActiveRunTodoPill activeRunId={active?.runId ?? null} />
        <Link className="btn sm" to="/">
          <Icon name="home" />
          <span>工作台</span>
        </Link>
      </header>
      <div className="page-scroll">
        <div className="content history-list-content">
          <section className="card" aria-label="历史筛选">
            <div className="section-head">
              <div className="hfilter-head">
                <h2>
                  <Icon name="search" /> 查找运行
                </h2>
                {narrow ? (
                  <button
                    type="button"
                    className="btn sm hfilter-toggle"
                    aria-expanded={filtersOpen}
                    aria-controls="history-filter-form"
                    onClick={() => setFiltersOpen((open) => !open)}
                  >
                    <Icon name="settings" />
                    <span>{filtersOpen ? '收起筛选' : '筛选'}</span>
                    {hasFilter ? <span className="tag tone-info">已启用</span> : null}
                  </button>
                ) : null}
              </div>
              <small className="hint">默认跟随活动运行的工作区；无活动运行时为全部。同名记录看短 ID 与开始时间。</small>
            </div>
            {showFilters ? (
              <form
                id="history-filter-form"
                className="hfilter"
                onSubmit={(event) => event.preventDefault()}
                aria-label="运行历史筛选表单"
              >
                <div className="field">
                  <label htmlFor="hf-q">关键词（标题或运行 ID）</label>
                  <input
                    id="hf-q"
                    type="text"
                    maxLength={100}
                    value={filters.q}
                    placeholder="例如 实验室预约 或 W-17"
                    onChange={(event) => updateFilters({ q: event.target.value })}
                  />
                </div>
                <div className="field">
                  <label htmlFor="hf-ws">工作区</label>
                  <select
                    id="hf-ws"
                    value={filters.workspaceId}
                    onChange={(event) => updateFilters({ workspaceId: event.target.value })}
                  >
                    <option value="">全部工作区</option>
                    {workspaceOptions.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="hf-status">状态</label>
                  <select
                    id="hf-status"
                    value={filters.status}
                    onChange={(event) => updateFilters({ status: event.target.value as RunStatus | '' })}
                  >
                    <option value="">全部状态</option>
                    {RUN_STATUSES.map((status) => (
                      <option key={status} value={status}>
                        {runStatusTitle(status)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="hf-start">开始日期从</label>
                  <input
                    id="hf-start"
                    type="date"
                    value={filters.startDate}
                    onChange={(event) => updateFilters({ startDate: event.target.value })}
                  />
                </div>
                <div className="field">
                  <label htmlFor="hf-end">开始日期到</label>
                  <input
                    id="hf-end"
                    type="date"
                    value={filters.endDate}
                    onChange={(event) => updateFilters({ endDate: event.target.value })}
                  />
                </div>
                <div className="hfilter-actions">
                  <button type="button" className="btn" onClick={clearFilters} disabled={!hasFilter}>
                    <Icon name="refresh" />
                    <span>清空筛选</span>
                  </button>
                </div>
              </form>
            ) : null}
            <p className="hint">{inverted ? '结束日期不能早于开始日期，请调整日期范围。' : rangeHint}</p>
            {inverted ? (
              <p className="form-error" role="alert">
                <Icon name="alert" /> 结束日期不能早于开始日期，已暂停查询。
              </p>
            ) : null}
          </section>

          {!defaultApplied || activeQuery.isPending ? (
            <div className="card">
              <LoadingBlock label="正在准备历史列表…" />
            </div>
          ) : null}

          {defaultApplied && !inverted ? (
            <section className="card history-results" aria-label="历史运行列表" aria-busy={fetching}>
              <div className="section-head">
                <h2>
                  <Icon name={trashed ? 'trash' : 'history'} /> {trashed ? '回收站' : '运行记录'}
                  <small>{items.length > 0 ? `本页 ${items.length} 条` : ''}</small>
                </h2>
                <button
                  type="button"
                  className="btn sm"
                  disabled={trash.isPending}
                  onClick={() => {
                    trash.reset()
                    setCursorStack([null])
                    setTrashed(!trashed)
                  }}
                >
                  <Icon name={trashed ? 'history' : 'trash'} />
                  {trashed ? '返回运行记录' : '回收站'}
                </button>
                {fetching ? (
                  <span className="hint" role="status">
                    <span className="spinner size-sm" aria-hidden="true" /> 正在查询…
                  </span>
                ) : null}
              </div>
              {trashed && <p className="hint">记录仍保存在本机。恢复后可在运行记录中查看，工作流不会重新启动。</p>}
              {!target && trash.isError && <ErrorBanner error={trash.error} title="恢复记录失败" />}
              {listQuery.isError ? (
                <ErrorBanner
                  error={listQuery.error}
                  title="运行历史加载失败"
                  onRetry={() => void listQuery.refetch()}
                />
              ) : null}
              {listQuery.isPending ? <LoadingBlock label="加载运行历史…" /> : null}
              {!listQuery.isPending && !listQuery.isError && items.length === 0 ? (
                hasFilter ? (
                  <EmptyState
                    icon="search"
                    title="没有匹配的运行记录"
                    action={
                      <button type="button" className="btn" onClick={clearFilters}>
                        <Icon name="refresh" />
                        <span>清空筛选</span>
                      </button>
                    }
                  >
                    <p>可放宽关键词、切换为“全部工作区”或调整日期范围。</p>
                  </EmptyState>
                ) : trashed ? (
                  <EmptyState icon="trash" title="回收站为空" />
                ) : (
                  <EmptyState
                    icon="history"
                    title="还没有运行记录"
                    action={
                      <Link className="btn primary" to="/">
                        <Icon name="plus" />
                        <span>去工作台新建运行</span>
                      </Link>
                    }
                  >
                    <p>每次创建的工作流都会留下独立记录；结束、取消或失败的运行也可回放。</p>
                  </EmptyState>
                )
              ) : null}
              {items.length > 0 ? (
                <ul className="hlist" aria-label="运行记录">
                  {items.map((item) => {
                    const tone = runStatusTone(item.status)
                    return (
                      <li key={item.runId}>
                        <Link
                          className="hitem"
                          to={`/history/${encodeURIComponent(item.runId)}`}
                          aria-label={`查看运行 ${item.title}（${item.runId}）的只读回放`}
                        >
                          <span className={`avatar hstatus tone-${tone}`} aria-hidden="true">
                            <StatusIcon tone={tone} spinning={item.status === 'active' || item.status === 'recovering'} />
                          </span>
                          <span className="hitem-main">
                            <span className="hitem-title">
                              <b title={item.title}>{item.title}</b>
                              <span className="hshort" title={`运行短 ID：${shortRunId(item.runId)}`}>
                                #{shortRunId(item.runId)}
                              </span>
                            </span>
                            <small>
                              {item.workspaceLabel} · 开始 {formatDateTime(item.startedAt)}
                              {item.endedAt ? ` · 结束 ${formatDateTime(item.endedAt)}` : ' · 尚未结束'}
                            </small>
                            {item.stopReason && item.status !== 'completed' ? (
                              item.status === 'failed' || item.status === 'cancelled' ? (
                                <small className="danger-text">
                                  <Icon name="alert" /> 停止原因：{item.stopReason}
                                </small>
                              ) : (
                                <small className="hint">
                                  <Icon name="clock" />{' '}
                                  {item.status === 'paused' || item.status === 'pausing'
                                    ? `暂停原因：${item.stopReason}`
                                    : item.stopReason}
                                </small>
                              )
                            ) : null}
                          </span>
                          <span className="hitem-side">
                            <RunStatusTag status={item.status} />
                            <small>
                              {phaseTitle(item.phase)} · 耗时 {formatElapsed(item.elapsedMs)}
                            </small>
                          </span>
                        </Link>
                        {isTerminalRunStatus(item.status) && (
                          <button
                            type="button"
                            className={trashed ? 'btn sm' : 'btn sm text history-delete'}
                            title={trashed ? '恢复记录' : '删除记录'}
                            aria-label={`${trashed ? '恢复' : '删除'}记录 ${item.title}（${item.runId}）`}
                            disabled={trash.isPending || fetching || listQuery.isError}
                            onClick={() => {
                              if (trashed) trash.mutate({ runId: item.runId, trashed: false })
                              else {
                                trash.reset()
                                setTarget(item)
                              }
                            }}
                          >
                            {trashed ? '恢复' : <Icon name="trash" />}
                          </button>
                        )}
                      </li>
                    )
                  })}
                </ul>
              ) : null}
              {!listQuery.isError ? (
                <div className="pager row between wrap">
                  <button type="button" className="btn sm" onClick={goPrev} disabled={cursorStack.length <= 1 || fetching}>
                    <Icon name="left" />
                    <span>上一页</span>
                  </button>
                  <span className="hint" aria-live="polite" title="基于游标翻页：新记录不会挤掉已读页">
                    第 {page} 页 · 每页 {PAGE_LIMIT} 条
                  </span>
                  <button type="button" className="btn sm" onClick={goNext} disabled={!nextCursor || fetching}>
                    <span>下一页</span>
                    <Icon name="right" />
                  </button>
                </div>
              ) : null}
            </section>
          ) : null}

          <ConfirmDialog
            open={!!target}
            title="删除运行记录？"
            confirmLabel="移入回收站"
            danger
            busy={trash.isPending}
            error={trash.error}
            onCancel={() => {
              trash.reset()
              setTarget(null)
            }}
            onConfirm={() => {
              if (target) trash.mutate({ runId: target.runId, trashed: true }, { onSuccess: () => setTarget(null) })
            }}
          >
            <p>将「{target?.title}」（{target?.runId}）移入回收站？</p>
            <p>可随时恢复。记录仍占用本机空间，项目文件和 Git 提交不会改变。</p>
          </ConfirmDialog>
          <p className="hint">
            <Icon name="info" /> 只读查询：不占用运行名额，不会执行命令或写入文件；已解绑工作区的历史仍可查看。
          </p>
        </div>
      </div>
    </div>
  )
}
