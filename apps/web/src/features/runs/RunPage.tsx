import { useCallback, useEffect, useMemo, useState } from 'react'
import { isTerminalRunStatus } from '@se-workflow/contracts'
import { Link } from '../../app/router.js'
import { SidebarToggle } from '../../app/shell.js'
import { ErrorBanner, LoadingBlock } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import { RunDivider } from './RunDivider.js'
import { FlowCanvas } from '../flow/FlowCanvas.js'
import { useRunSelection } from '../flow/useSelection.js'
import { InteractionDock, HistoryInteractionDock } from '../discussion/InteractionDock.js'
import { NodeDetailPanel } from './NodeDetailPanel.js'
import type { DetailTab } from './NodeDetailPanel.js'
import { useResolvedAttempt } from './useResolvedAttempt.js'
import { RunTopBar } from './RunTopBar.js'
import { computeRunTodo } from './runTodo.js'
import { useRunEvents } from './useRunEvents.js'
import { isApiError } from '../../transport/api.js'
import { useActiveRun, useRunSnapshot } from '../../transport/queries.js'
import { useAppStore } from '../../transport/store.js'
import { FilePreviewProvider } from '../files/FilePreview.js'

export interface RunPageProps {
  runId: string
}

/**
 * ≤760 窄屏在画布/详情间单面板切换。桌面与历史页仍同时渲染两栏；
 * 窄屏详情态卸载画布，避免隐藏后的 React Flow 以 0 尺寸测量并产生 SVG NaN 警告。
 */
function useNarrowPaneViewport(): boolean {
  const query = '(max-width: 760px)'
  const read = (): boolean => {
    if (typeof window === 'undefined') return false
    if (typeof window.matchMedia === 'function') return window.matchMedia(query).matches
    return window.innerWidth <= 760
  }
  const [narrow, setNarrow] = useState(read)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mql = window.matchMedia(query)
    const onChange = (): void => setNarrow(mql.matches)
    onChange()
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }, [])
  return narrow
}

/**
 * 活动运行页：/runs/:runId
 * 顶栏（状态/审批模式/暂停恢复/取消/待办） + 45% 受控 React Flow 画布 + 55% 节点详情。
 * 运行终态后关闭 SSE；终态运行页只读并提供“查看历史回放”。历史回放请走 /history/:runId。
 */
export function RunPage({ runId }: RunPageProps) {
  const snapshotQuery = useRunSnapshot(runId)
  const activeQuery = useActiveRun()
  const [tab, setTab] = useState<DetailTab>('chat')
  const mobilePane = useAppStore((s) => s.mobilePane)
  const narrowPane = useNarrowPaneViewport()
  const showCanvas = !narrowPane || mobilePane === 'map'
  const setMobilePane = useAppStore((s) => s.setMobilePane)
  const setAttempt = useAppStore((s) => s.setAttempt)
  const clearAttempt = useAppStore((s) => s.clearAttempt)

  const snapshot = snapshotQuery.data
  const nodes = useMemo(() => snapshot?.nodes ?? [], [snapshot?.nodes])
  const { selectedNodeId, onSelectNode, pinned } = useRunSelection(runId, nodes)
  const node = useMemo(() => nodes.find((n) => n.nodeId === selectedNodeId) ?? null, [nodes, selectedNodeId])
  // 默认尝试策略（优先最新已完成 attempt）与详情查询：用户手动选择始终优先。
  const { attemptId, detailQuery, manualAttemptId } = useResolvedAttempt(runId, node)

  // SSE：快照非终态且非只读时连接；终态自动停止。
  useRunEvents(runId, snapshot ?? null)

  useEffect(() => {
    setTab('chat')
    setMobilePane('map')
  }, [runId, setMobilePane])

  // 尝试版本失效（404）时回退到节点最新尝试。
  useEffect(() => {
    if (!node || !attemptId) return
    if (
      detailQuery.isError &&
      isApiError(detailQuery.error) &&
      detailQuery.error.code === 'NOT_FOUND' &&
      attemptId !== node.attemptId
    ) {
      // 手动选择的尝试已失效：清除手动选择，回到默认策略；若默认策略仍失效（404），回退到节点最新尝试。
      if (manualAttemptId) clearAttempt(runId, node.nodeId)
      else setAttempt(runId, node.nodeId, node.attemptId)
    }
  }, [node, attemptId, detailQuery.isError, detailQuery.error, runId, clearAttempt, manualAttemptId, setAttempt])

  const todo = useMemo(
    () =>
      snapshot
        ? computeRunTodo(snapshot, runId)
        : { openInteractions: [], pendingApprovals: [], todoCount: 0 },
    [snapshot, runId],
  )

  const onOpenTodos = useCallback(() => {
    if (todo.todoCount === 0) return
    setMobilePane('detail')
    if (todo.openInteractions.length > 0) {
      window.setTimeout(() => {
        const dock = document.getElementById('interaction-dock')
        if (!dock) return
        dock.scrollIntoView?.({ block: 'nearest' })
        const first = dock.querySelector<HTMLElement>(
          'textarea:not([disabled]), input:not([disabled]), select:not([disabled]), button:not([disabled])',
        )
        first?.focus({ preventScroll: true })
      }, 40)
      return
    }
    setTab('approvals')
    window.setTimeout(() => {
      const panel = document.getElementById(`node-detail-${runId}-panel-approvals`)
      if (panel?.contains(document.activeElement)) return
      panel?.scrollIntoView?.({ block: 'start' })
      panel?.focus?.({ preventScroll: true })
    }, 60)
  }, [todo, runId, setMobilePane])

  const snapshotForCanvas = useMemo(
    () =>
      snapshot
        ? {
            runId: snapshot.runId,
            nodes: snapshot.nodes ?? [],
            tasks: snapshot.tasks ?? [],
            reviews: snapshot.reviews ?? [],
            approvals: snapshot.approvals ?? [],
            agents: snapshot.agents ?? [],
          }
        : null,
    [snapshot],
  )

  if (snapshotQuery.isPending) {
    return (
      <div className="page">
        <header className="topbar">
          <SidebarToggle />
          <h1 className="run-title">加载运行…</h1>
        </header>
        <div className="page-center">
          <LoadingBlock label="正在加载运行快照…" />
        </div>
      </div>
    )
  }

  if (snapshotQuery.isError || !snapshot) {
    return (
      <div className="page">
        <header className="topbar">
          <SidebarToggle />
          <h1 className="run-title">运行不可用</h1>
          <div className="push" />
          <Link className="btn sm" to="/">
            <Icon name="home" /> 返回工作台
          </Link>
        </header>
        <div className="page-scroll">
          <div className="content-narrow">
            <ErrorBanner
              error={snapshotQuery.error}
              title="运行快照加载失败"
              onRetry={() => void snapshotQuery.refetch()}
            />
            <p className="hint">
              无法加载运行 <code>{runId}</code>。可返回工作台确认运行是否仍存在，或到运行历史查看只读记录。
            </p>
            <div className="row wrap">
              <Link className="btn" to="/history">
                <Icon name="history" /> 运行历史
              </Link>
              <Link className="btn" to="/">
                <Icon name="home" /> 返回工作台
              </Link>
            </div>
          </div>
        </div>
      </div>
    )
  }

  const activeRunId = activeQuery.data?.active?.runId ?? null
  const terminal = isTerminalRunStatus(snapshot.status)
  const readOnlyView = snapshot.readOnly || terminal

  const dock = readOnlyView ? (
    todo.openInteractions.length > 0 ? (
      <HistoryInteractionDock page="run" runId={runId} snapshot={snapshot} nodeDetail={detailQuery.data} />
    ) : null
  ) : (
    <InteractionDock runId={runId} snapshot={snapshot} />
  )

  return (
    <FilePreviewProvider runId={runId} mode={readOnlyView ? 'history' : 'live'}>
      <div className={`page run-page ${mobilePane === 'map' ? 'map' : 'detail'}`}>
      <RunTopBar runId={runId} snapshot={snapshot} activeRunId={activeRunId} todo={todo} onOpenTodos={onOpenTodos} />
      {snapshot.stopReason && !(terminal && snapshot.status === 'completed') ? (
        <div className="topbar-error" role="status">
          <div className={`warn-box ${terminal ? 'stop-box' : ''}`.trim()}>
            <b>{terminal ? '结束原因：' : snapshot.status === 'paused' || snapshot.status === 'pausing' ? '暂停原因：' : '运行提示：'}</b>
            {snapshot.stopReason}
          </div>
        </div>
      ) : null}
      <div className="panels">
        {showCanvas ? (
          <FlowCanvas
            snapshot={snapshotForCanvas!}
            selectedNodeId={selectedNodeId}
            onSelectNode={onSelectNode}
            subtitle={readOnlyView ? '只读 · 实时流已关闭' : '实时'}
            viewportKey={`run:${runId}`}
            focusCurrent
            autoFocus={!pinned}
          />
        ) : null}
        {!narrowPane && <RunDivider />}
        <NodeDetailPanel
          onSelectNode={onSelectNode}
          runId={runId}
          snapshot={snapshot}
          node={node}
          mode="run"
          tab={tab}
          onTabChange={setTab}
          attemptId={attemptId}
          onAttemptChange={(nextAttemptId) => {
            if (node) setAttempt(runId, node.nodeId, nextAttemptId)
          }}
          detail={detailQuery.data}
          detailLoading={Boolean(node) && detailQuery.isPending}
          detailError={detailQuery.error}
          onRetryDetail={() => void detailQuery.refetch()}
          dock={dock}
        />
      </div>
      </div>
    </FilePreviewProvider>
  )
}
