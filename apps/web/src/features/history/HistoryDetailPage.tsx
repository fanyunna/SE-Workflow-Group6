import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { TimelineEntry } from '@se-workflow/contracts'
import { Link, parseAtSeq, useLocation, useNavigate } from '../../app/router.js'
import { SidebarToggle } from '../../app/shell.js'
import { ErrorBanner, LoadingBlock } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import { RunStatusTag } from '../../components/Status.js'
import { formatDateTime, formatElapsed } from '../../app/format.js'
import { isApiError } from '../../transport/api.js'
import { useActiveRun, useHistorySnapshot, useHistoryTimeline, useHistoryTimelineOlder } from '../../transport/queries.js'
import { useAppStore } from '../../transport/store.js'
import { FlowCanvas } from '../flow/FlowCanvas.js'
import { useHistorySelection } from '../flow/useSelection.js'
import { GridDivider } from '../runs/RunDivider.js'
import { NodeDetailPanel } from '../runs/NodeDetailPanel.js'
import type { DetailTab } from '../runs/NodeDetailPanel.js'
import { useResolvedAttempt } from '../runs/useResolvedAttempt.js'
import { HistoryInteractionDock } from '../discussion/InteractionDock.js'
import { ActiveRunTodoPill } from '../approvals/ActiveRunTodoPill.js'
import { TimelinePanel, EMPTY_TIMELINE_FILTERS } from './TimelinePanel.js'
import type { TimelineFilterState } from './TimelinePanel.js'
import { historyDetailPath } from './historyQuery.js'
import { FilePreviewProvider } from '../files/FilePreview.js'

function useCollapsed(key: string) {
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(key) === 'true' } catch { return false }
  })
  function toggle() {
    setCollapsed(!collapsed)
    try { localStorage.setItem(key, String(!collapsed)) } catch { /* 仅在当前页面生效 */ }
  }
  return [collapsed, toggle] as const
}

/** 深 atSeq 时间线窗口：目标事件前最多回看 40 个序号，保证目标事件落在首批 50 条内。 */
export const TIMELINE_LOOKBACK_SEQ = 40

export interface HistoryDetailPageProps {
  runId: string
}

/**
 * 只读历史回放 /history/:runId：
 * - 顶部“只读回放”标识、状态、起止时间、工作区、耗时、停止原因、asOfSeq 与完整性提示；
 * - 左侧时间线（分页加载、节点/Agent/事件族过滤），点击条目把 atSeq 写入 URL 并选中节点；
 * - 画布/节点详情/产物/文件差异全部按 asOfSeq 展示；不渲染任何批准/回答/恢复/取消/重试/复用命令按钮；
 * - 活动运行待批时顶栏保留“返回当前运行 · 待办审批 N”入口（处理待办必须回活动运行）。
 */
export function HistoryDetailPage({ runId }: HistoryDetailPageProps) {
  const [timelineClosed, toggleTimeline] = useCollapsed('se-workflow.history.timelineClosed')
  const [detailClosed, toggleDetail] = useCollapsed('se-workflow.history.detailClosed')
  const { search } = useLocation()
  const navigate = useNavigate()
  const atSeqParam = parseAtSeq(search)
  const activeQuery = useActiveRun()
  const active = activeQuery.data?.active ?? null
  const mobilePane = useAppStore((s) => s.mobilePane)
  const setMobilePane = useAppStore((s) => s.setMobilePane)
  const setAttempt = useAppStore((s) => s.setAttempt)
  const clearAttempt = useAppStore((s) => s.clearAttempt)

  const [tab, setTab] = useState<DetailTab>('chat')
  // 用户未手动切换标签前，按选中节点自动选择更合适的默认标签：交付节点 → 交付清单，其余 → 对话。
  const userPickedTabRef = useRef(false)
  const [timelineFilters, setTimelineFilters] = useState<TimelineFilterState>(EMPTY_TIMELINE_FILTERS)

  const historyQuery = useHistorySnapshot(runId, atSeqParam)
  const snapshot = historyQuery.data
  const currentSeq = snapshot ? (atSeqParam ?? snapshot.asOfSeq) : undefined
  const throughSeq = snapshot ? Math.max(snapshot.lastSeq ?? 0, snapshot.asOfSeq ?? 0) : undefined
  // 以目标序号（atSeq 或最新 asOfSeq）为锚点，回看 40 条作为首批窗口：
  // 深 atSeq 与默认“最新”视图都能让目标事件落在首批 50 条内并可前后步进。
  const timelineAnchorSeq = atSeqParam ?? snapshot?.asOfSeq ?? snapshot?.lastSeq
  const timelineAfterSeq =
    timelineAnchorSeq != null && Number.isFinite(timelineAnchorSeq)
      ? Math.max(0, Math.floor(timelineAnchorSeq) - TIMELINE_LOOKBACK_SEQ)
      : undefined

  // 有筛选条件时从最早事件开始检索（否则审批/产物等更早事件会落在默认最新窗口之外而被误报为空）；
  // 无筛选时保持“以目标序号回看 40 条”的最新/定位窗口。
  const timelineFiltering = Boolean(timelineFilters.nodeId || timelineFilters.agentId || timelineFilters.kind)
  const timelineQuery = useHistoryTimeline(
    runId,
    {
      throughSeq,
      afterSeq: timelineFiltering ? undefined : timelineAfterSeq,
      nodeId: timelineFilters.nodeId || undefined,
      agentId: timelineFilters.agentId || undefined,
      kind: timelineFilters.kind || undefined,
      limit: 50,
    },
    Boolean(snapshot && throughSeq != null),
  )
  // 向前（更早事件）分页：默认不预取，用户点击“加载更早事件”后再按 beforeSeq 拉取，避免首批把目标事件挤出首屏。
  // 筛选模式下从 seq 1 起向后“加载更多”，不再需要向前分页。
  const olderBeforeSeq = !timelineFiltering && timelineAfterSeq != null && timelineAfterSeq > 0 ? timelineAfterSeq + 1 : undefined
  const [olderRequested, setOlderRequested] = useState(false)
  useEffect(() => {
    setOlderRequested(false)
  }, [runId, atSeqParam, timelineFilters.nodeId, timelineFilters.agentId, timelineFilters.kind])
  const olderQuery = useHistoryTimelineOlder(
    runId,
    {
      throughSeq,
      beforeSeq: olderBeforeSeq,
      nodeId: timelineFilters.nodeId || undefined,
      agentId: timelineFilters.agentId || undefined,
      kind: timelineFilters.kind || undefined,
      limit: 50,
    },
    Boolean(snapshot && throughSeq != null && olderRequested && olderBeforeSeq),
  )
  const timelineItems = useMemo(() => {
    const merged = new Map<number, TimelineEntry>()
    for (const page of olderQuery.data?.pages ?? []) for (const entry of page.items ?? []) merged.set(entry.seq, entry)
    for (const page of timelineQuery.data?.pages ?? []) for (const entry of page.items ?? []) merged.set(entry.seq, entry)
    return Array.from(merged.values()).sort((a, b) => a.seq - b.seq)
  }, [olderQuery.data, timelineQuery.data])
  const atEntry = useMemo(
    () => (atSeqParam != null ? timelineItems.find((entry) => entry.seq === atSeqParam) : undefined),
    [timelineItems, atSeqParam],
  )
  const nodes = useMemo(() => snapshot?.nodes ?? [], [snapshot?.nodes])
  const { selectedNodeId, onSelectNode, selectFromTimeline } = useHistorySelection(
    runId,
    nodes,
    atEntry?.nodeId ?? null,
  )
  const node = useMemo(() => nodes.find((n) => n.nodeId === selectedNodeId) ?? null, [nodes, selectedNodeId])
  useEffect(() => {
    if (userPickedTabRef.current || !snapshot) return
    const current = nodes.find((n) => n.nodeId === selectedNodeId)
    if (!current) return
    const next: DetailTab = current.kind === 'delivery' && (snapshot.deliveries?.length ?? 0) > 0 ? 'delivery' : 'chat'
    if (next !== tab) setTab(next)
  }, [selectedNodeId, nodes, snapshot, tab])
  // 默认尝试策略（优先最新已完成 attempt）与详情查询：用户手动选择/事件尝试优先。
  const { attemptId, detailQuery, manualAttemptId } = useResolvedAttempt(runId, node, currentSeq)

  // URL 中的 atSeq 变化（点击条目/前进后退/刷新）时，在时间线中找到对应事件并选中其 nodeId。
  // 若事件节点在当前 asOfSeq 快照中尚未出现（快照仍在加载），等新快照到达后再选中。
  const appliedAtSeqRef = useRef<number | undefined>(undefined)
  const pendingTimelineNodeRef = useRef<string | null>(null)
  const pendingTimelineAttemptRef = useRef<string | null>(null)
  useEffect(() => {
    if (atSeqParam == null) {
      appliedAtSeqRef.current = undefined
      pendingTimelineNodeRef.current = null
      pendingTimelineAttemptRef.current = null
      return
    }
    if (appliedAtSeqRef.current !== atSeqParam && atEntry) {
      appliedAtSeqRef.current = atSeqParam
      if (atEntry.nodeId) pendingTimelineNodeRef.current = atEntry.nodeId
      pendingTimelineAttemptRef.current = atEntry.attemptId ?? null
    }
    const pendingNodeId = pendingTimelineNodeRef.current
    if (pendingNodeId && nodes.some((n) => n.nodeId === pendingNodeId)) {
      pendingTimelineNodeRef.current = null
      const pendingAttemptId = pendingTimelineAttemptRef.current
      pendingTimelineAttemptRef.current = null
      selectFromTimeline(pendingNodeId)
      // 目标事件带有 attemptId 时同时选中该尝试（例如历史事件发生在旧尝试上）；用户随后仍可手动切换。
      if (pendingAttemptId) setAttempt(runId, pendingNodeId, pendingAttemptId)
    }
  }, [atSeqParam, atEntry, nodes, selectFromTimeline, setAttempt, runId])

  // 尝试版本失效（404）时回退到节点在当前 asOfSeq 的最新尝试。
  useEffect(() => {
    if (!node || !attemptId || currentSeq == null) return
    if (
      detailQuery.isError &&
      isApiError(detailQuery.error) &&
      detailQuery.error.code === 'NOT_FOUND' &&
      attemptId !== node.attemptId
    ) {
      if (manualAttemptId) clearAttempt(runId, node.nodeId)
      else setAttempt(runId, node.nodeId, node.attemptId)
    }
  }, [node, attemptId, currentSeq, detailQuery.isError, detailQuery.error, runId, clearAttempt, manualAttemptId, setAttempt])

  const handleSelectEntry = useCallback(
    (entry: TimelineEntry) => {
      if (entry.nodeId) {
        selectFromTimeline(entry.nodeId)
        // 事件尝试与节点最新尝试可能不同：点击事件时优先定位到事件记录的尝试。
        if (entry.attemptId) setAttempt(runId, entry.nodeId, entry.attemptId)
      }
      navigate(historyDetailPath(runId, entry.seq))
    },
    [navigate, runId, selectFromTimeline, setAttempt],
  )
  const handleBackToLatest = useCallback(() => {
    navigate(historyDetailPath(runId))
  }, [navigate, runId])

  const refreshAll = () => {
    void historyQuery.refetch()
    void timelineQuery.refetch()
    void olderQuery.refetch()
    if (node) void detailQuery.refetch()
  }

  const canvasSnapshot = useMemo(
    () =>
      snapshot
        ? {
            runId: snapshot.runId,
            nodes,
            tasks: snapshot.tasks ?? [],
            reviews: snapshot.reviews ?? [],
            approvals: snapshot.approvals ?? [],
            agents: snapshot.agents ?? [],
          }
        : null,
    [snapshot, nodes],
  )

  if (historyQuery.isPending) {
    return (
      <div className="page history-page">
        <header className="topbar">
          <SidebarToggle />
          <Link className="btn sm text" to="/history">
            <Icon name="left" />
            <span>运行历史</span>
          </Link>
          <h1 className="run-title">只读回放</h1>
          <span className="tag tone-info">
            <Icon name="lock" /> 只读回放
          </span>
        </header>
        <div className="page-center">
          <LoadingBlock label="正在加载历史回放…" />
        </div>
      </div>
    )
  }

  if (historyQuery.isError || !snapshot) {
    return (
      <div className="page history-page">
        <header className="topbar">
          <SidebarToggle />
          <Link className="btn sm text" to="/history">
            <Icon name="left" />
            <span>运行历史</span>
          </Link>
          <h1 className="run-title">只读回放不可用</h1>
          <span className="tag tone-info">
            <Icon name="lock" /> 只读回放
          </span>
          <div className="push" />
          <ActiveRunTodoPill activeRunId={active?.runId ?? null} />
        </header>
        <div className="page-scroll">
          <div className="content-narrow">
            <ErrorBanner
              error={historyQuery.error}
              title="历史回放加载失败"
              onRetry={() => void historyQuery.refetch()}
            />
            <p className="hint">
              无法加载运行 <code>{runId}</code> 的历史记录。
              {atSeqParam != null
                ? ` 当前定位到事件 #${atSeqParam}；若该序号超出记录范围或不可回放，可回到最新事件。`
                : ' 请确认运行记录是否存在，或稍后重试。'}
            </p>
            <div className="row wrap">
              {atSeqParam != null ? (
                <button type="button" className="btn primary" onClick={handleBackToLatest}>
                  <Icon name="refresh" />
                  <span>回到最新事件</span>
                </button>
              ) : null}
              <Link className="btn" to="/history">
                <Icon name="left" />
                <span>返回运行历史</span>
              </Link>
              {active ? (
                <Link className="btn" to={`/runs/${encodeURIComponent(active.runId)}`}>
                  <Icon name="play" />
                  <span>返回当前运行</span>
                </Link>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    )
  }

  const isPartial = snapshot.integrity === 'partial' || (snapshot.missingRanges?.length ?? 0) > 0
  const timelinePending = timelineQuery.isPending
  const timelineError = timelineQuery.error ?? (olderRequested ? olderQuery.error : null)
  const timelineHasMore = timelineQuery.hasNextPage ?? false
  const timelineLoadingMore = timelineQuery.isFetchingNextPage
  const timelineHasOlder = olderBeforeSeq != null && (olderRequested ? (olderQuery.hasNextPage ?? false) : true)
  const timelineLoadingOlder = olderRequested && (olderQuery.isPending || olderQuery.isFetchingNextPage)
  const refreshing = historyQuery.isFetching || timelineQuery.isFetching || (olderRequested && olderQuery.isFetching) || detailQuery.isFetching
  const stopReason = snapshot.stopReason ?? ''
  // 成功交付的原因固定为“交付完成”，不重复展示；失败/取消/暂停/等待才显示原因。
  const showStopReason = snapshot.status !== 'completed' && (Boolean(stopReason) || snapshot.status === 'failed' || snapshot.status === 'cancelled')

  return (
    <FilePreviewProvider runId={runId} mode="history">
      <div className={`page history-page ${mobilePane === 'map' ? 'map' : 'detail'}`}>
      <header className="topbar history-topbar">
        <SidebarToggle />
        <Link className="btn sm text" to="/history">
          <Icon name="left" />
          <span>运行历史</span>
        </Link>
        <h1 className="run-title" title={snapshot.title}>
          {snapshot.title}
        </h1>
        <span className="tag tone-info">
          <Icon name="lock" /> 只读回放
        </span>
        <RunStatusTag status={snapshot.status} />
        <div className="push" />
        <ActiveRunTodoPill activeRunId={active?.runId ?? null} />
        <button
          type="button"
          className="btn sm mobile-only"
          onClick={() => setMobilePane(mobilePane === 'map' ? 'detail' : 'map')}
          aria-label={mobilePane === 'map' ? '切换到详情' : '切换到流程与时间线'}
        >
          <Icon name={mobilePane === 'map' ? 'doc' : 'flow'} />
          <span>{mobilePane === 'map' ? '详情' : '流程'}</span>
        </button>
        <div className="history-toggles">
          <button type="button" className="btn sm" aria-expanded={!timelineClosed}
            aria-label={timelineClosed ? '展开事件时间线' : '收起事件时间线'} onClick={toggleTimeline}>
            <Icon name={timelineClosed ? 'right' : 'left'} /> 时间线
          </button>
          <button type="button" className="btn sm" aria-expanded={!detailClosed}
            aria-label={detailClosed ? '展开节点详情' : '收起节点详情'} onClick={toggleDetail}>
            详情 <Icon name={detailClosed ? 'left' : 'right'} />
          </button>
        </div>
      </header>

      <div className="history-meta" aria-label="只读回放摘要">
        <div className="row wrap">
          <span className="meta-item">
            <Icon name="folder" /> {snapshot.workspaceLabel}
          </span>
          <span className="meta-item">
            <Icon name="code" /> {runId}
          </span>
          <span className="meta-item">
            <Icon name="clock" /> 开始 {formatDateTime(snapshot.startedAt)}
          </span>
          <span className="meta-item">
            <Icon name="clock" /> 结束 {snapshot.endedAt ? formatDateTime(snapshot.endedAt) : '尚未结束（截至打开时刻）'}
          </span>
          <span className="meta-item">
            <Icon name="clock" /> 耗时 {formatElapsed(snapshot.elapsedMs)}
          </span>
          <span className="tag tone-info">
            <Icon name="clock" /> 截至事件 #{currentSeq ?? snapshot.asOfSeq}
            {atSeqParam == null ? '（最新）' : ''}
          </span>
          {isPartial ? (
            <span className="tag tone-wait">
              <Icon name="alert" /> 记录不完整（partial）
            </span>
          ) : null}
        </div>
        {showStopReason ? (
          <p className={`stop-reason ${snapshot.status === 'failed' || snapshot.status === 'cancelled' ? 'danger-text' : ''}`.trim()}>
            {snapshot.status === 'failed' || snapshot.status === 'cancelled' ? (
              <b>停止原因：</b>
            ) : snapshot.status === 'paused' || snapshot.status === 'pausing' ? (
              <b>暂停原因：</b>
            ) : null}
            {stopReason || '未记录停止原因'}
          </p>
        ) : null}
        {isPartial ? (
          <div className="warn-box" role="status">
            <b>缺失事件范围：</b>
            {(snapshot.missingRanges ?? []).length > 0
              ? (snapshot.missingRanges ?? []).map((range) => `#${range.from}–#${range.to}`).join('、')
              : '未知范围'}
            。画布与详情停在最后可信位置；历史不是项目备份，不能一键恢复磁盘文件。
          </div>
        ) : null}
        <p className="hint readonly-note">
          <Icon name="lock" /> 只读回放 · 不提供批准、回答、恢复、取消或复用命令；待办请返回当前运行处理。
        </p>
      </div>

      <div data-timeline-closed={timelineClosed} data-detail-closed={detailClosed} className={`history-detail ${mobilePane === 'map' ? 'map' : 'detail'}`}>
        <aside className="timeline-panel" aria-label="事件时间线">
          <TimelinePanel
            runId={runId}
            nodes={nodes}
            agents={snapshot.agents ?? []}
            items={timelineItems}
            currentSeq={currentSeq}
            selectedAtSeq={atSeqParam}
            filters={timelineFilters}
            onFiltersChange={setTimelineFilters}
            onSelectEntry={handleSelectEntry}
            onBackToLatest={handleBackToLatest}
            onRefresh={refreshAll}
            refreshing={refreshing}
            hasMore={timelineHasMore}
            loadingMore={timelineLoadingMore}
            onLoadMore={() => void timelineQuery.fetchNextPage()}
            hasOlder={timelineHasOlder}
            loadingOlder={timelineLoadingOlder}
            onLoadOlder={() => {
              if (!olderRequested) setOlderRequested(true)
              else void olderQuery.fetchNextPage()
            }}
            pending={timelinePending}
            error={timelineError}
            onRetry={() => {
              void timelineQuery.refetch()
              void olderQuery.refetch()
            }}
            onResetFilters={() => setTimelineFilters(EMPTY_TIMELINE_FILTERS)}
          />
        </aside>

        <GridDivider pane="timeline" />
        <div className="panels history-panels">
          <FlowCanvas
            snapshot={canvasSnapshot!}
            selectedNodeId={selectedNodeId}
            onSelectNode={onSelectNode}
            subtitle={`截至 #${currentSeq ?? snapshot.asOfSeq}`}
            viewportKey={`history:${runId}`}
            autoFocus
            emptyText="截至该事件时刻尚无已记录的节点"
          />
          <GridDivider pane="detail" />
          <NodeDetailPanel
            onSelectNode={onSelectNode}
            runId={runId}
            snapshot={snapshot}
            node={node}
            mode="history"
            atSeq={currentSeq}
            tab={tab}
            onTabChange={(next) => {
              userPickedTabRef.current = true
              setTab(next)
            }}
            attemptId={attemptId}
            onAttemptChange={(nextAttemptId) => {
              if (node) setAttempt(runId, node.nodeId, nextAttemptId)
            }}
            detail={detailQuery.data}
            detailLoading={Boolean(node) && detailQuery.isPending}
            detailError={detailQuery.error}
            onRetryDetail={() => void detailQuery.refetch()}
            dock={<HistoryInteractionDock runId={runId} snapshot={snapshot} nodeDetail={detailQuery.data} />}
          />
        </div>
      </div>
      </div>
    </FilePreviewProvider>
  )
}
