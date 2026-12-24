import { useEffect, useMemo, useRef } from 'react'
import type { AgentView, NodeView, TimelineEntry } from '@se-workflow/contracts'
import { EmptyState, ErrorBanner, LoadingBlock } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import {
  EVENT_FAMILY_ORDER,
  EVENT_FAMILY_TITLES,
  eventFamilyLabel,
  eventKindDescription,
  formatTime,
  truncate,
} from '../../app/format.js'

export interface TimelineFilterState {
  nodeId: string
  agentId: string
  kind: string
}

export const EMPTY_TIMELINE_FILTERS: TimelineFilterState = { nodeId: '', agentId: '', kind: '' }

export interface TimelinePanelProps {
  runId: string
  nodes: NodeView[]
  agents: AgentView[]
  items: TimelineEntry[]
  /** 当前查看的序号（atSeq 或 asOfSeq）。 */
  currentSeq: number | undefined
  /** URL 中显式选择的 atSeq（未选择时为 undefined，高亮最新一条）。 */
  selectedAtSeq: number | undefined
  filters: TimelineFilterState
  onFiltersChange: (filters: TimelineFilterState) => void
  onSelectEntry: (entry: TimelineEntry) => void
  onBackToLatest: () => void
  onRefresh: () => void
  refreshing: boolean
  hasMore: boolean
  loadingMore: boolean
  onLoadMore: () => void
  /** 是否还有更早事件可加载（beforeSeq 向前分页）。 */
  hasOlder?: boolean
  loadingOlder?: boolean
  onLoadOlder?: () => void
  pending: boolean
  error: unknown
  onRetry: () => void
  onResetFilters: () => void
}

/**
 * 历史详情左侧事件时间线：
 * - 按 seq 顺序分页加载（加载更多）；支持按节点 / Agent / 事件族（kind）过滤；
 * - 点击条目把 atSeq 写入 URL 并选中对应节点；只读，不触发任何业务动作。
 */
export function TimelinePanel({
  nodes,
  agents,
  items,
  currentSeq,
  selectedAtSeq,
  filters,
  onFiltersChange,
  onSelectEntry,
  onBackToLatest,
  onRefresh,
  refreshing,
  hasMore,
  loadingMore,
  onLoadMore,
  hasOlder = false,
  loadingOlder = false,
  onLoadOlder,
  pending,
  error,
  onRetry,
  onResetFilters,
}: TimelinePanelProps) {
  const highlightedSeq = selectedAtSeq ?? currentSeq
  const listRef = useRef<HTMLDivElement | null>(null)
  // 定位/步进后把当前事件滚入时间线可视区（只滚最近容器，不改变其他区域滚动）。
  useEffect(() => {
    if (highlightedSeq == null) return
    const root = listRef.current
    if (!root) return
    const target = root.querySelector<HTMLElement>(`button.hevent[data-seq="${highlightedSeq}"]`)
    target?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [highlightedSeq, items.length])
  const currentIndex = useMemo(
    () => (highlightedSeq != null ? items.findIndex((entry) => entry.seq === highlightedSeq) : -1),
    [items, highlightedSeq],
  )
  const prevEntry = currentIndex > 0 ? items[currentIndex - 1] : undefined
  const nextEntry = currentIndex >= 0 && currentIndex < items.length - 1 ? items[currentIndex + 1] : undefined
  const targetLoaded = selectedAtSeq == null || items.some((entry) => entry.seq === selectedAtSeq)
  const kindIsFamily = !filters.kind || EVENT_FAMILY_ORDER.includes(filters.kind)

  const nodeOptions = useMemo(() => {
    const map = new Map<string, string>()
    for (const node of nodes) map.set(node.nodeId, `${node.title}（${node.nodeId}）`)
    for (const entry of items) {
      if (entry.nodeId && !map.has(entry.nodeId)) map.set(entry.nodeId, entry.nodeId)
    }
    return Array.from(map.entries()).map(([id, label]) => ({ id, label }))
  }, [nodes, items])

  const agentOptions = useMemo(() => {
    const map = new Map<string, string>()
    for (const agent of agents) map.set(agent.agentId, `${agent.name}（${agent.agentId}）`)
    for (const entry of items) {
      if (entry.agentId && !map.has(entry.agentId)) map.set(entry.agentId, entry.agentId)
    }
    return Array.from(map.entries()).map(([id, label]) => ({ id, label }))
  }, [agents, items])

  const hasFilter = Boolean(filters.nodeId || filters.agentId || filters.kind)

  return (
    <div className="timeline-inner">
      <div className="timeline-head">
        <div className="row between wrap">
          <b className="timeline-title">
            <Icon name="clock" /> 事件时间线
          </b>
          <div className="row wrap">
            {selectedAtSeq != null ? (
              <button type="button" className="btn text sm" onClick={onBackToLatest}>
                <Icon name="arrow" />
                <span>回到最新</span>
              </button>
            ) : null}
            <button type="button" className="btn sm" onClick={onRefresh} disabled={refreshing} aria-label="刷新只读回放">
              {refreshing ? <span className="spinner" aria-hidden="true" /> : <Icon name="refresh" />}
              <span>刷新</span>
            </button>
          </div>
        </div>
        <p className="hint" aria-live="polite">
          {currentSeq != null ? (
            <>
              <b>#{currentSeq}</b>
              {selectedAtSeq == null ? '（最新）' : '（历史定位）'} · 已加载 {items.length} 条
            </>
          ) : (
            '加载中…'
          )}
        </p>
        <div className="timeline-step row wrap" role="group" aria-label="事件步进">
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              if (prevEntry) onSelectEntry(prevEntry)
            }}
            disabled={!prevEntry}
            aria-label={prevEntry ? `上一条事件 #${prevEntry.seq}` : '上一条事件'}
            title={prevEntry ? `上一条事件 #${prevEntry.seq}` : '已到达已加载事件的开头'}
          >
            <Icon name="left" />
            <span>上一条</span>
          </button>
          <span className="hint" aria-live="polite">
            {currentIndex >= 0 ? `第 ${currentIndex + 1}/${items.length} 条` : '未定位到当前事件'}
          </span>
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              if (nextEntry) onSelectEntry(nextEntry)
            }}
            disabled={!nextEntry}
            aria-label={nextEntry ? `下一条事件 #${nextEntry.seq}` : '下一条事件'}
            title={nextEntry ? `下一条事件 #${nextEntry.seq}` : '已到达已加载事件的末尾'}
          >
            <span>下一条</span>
            <Icon name="right" />
          </button>
        </div>
        <div className="timeline-filters">
          <div className="field">
            <label htmlFor="tl-node">节点</label>
            <select
              id="tl-node"
              value={filters.nodeId}
              onChange={(event) => onFiltersChange({ ...filters, nodeId: event.target.value })}
            >
              <option value="">全部节点</option>
              {nodeOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="tl-agent">Agent</label>
            <select
              id="tl-agent"
              value={filters.agentId}
              onChange={(event) => onFiltersChange({ ...filters, agentId: event.target.value })}
            >
              <option value="">全部 Agent</option>
              {agentOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="tl-kind">事件族</label>
            <select
              id="tl-kind"
              value={filters.kind}
              onChange={(event) => onFiltersChange({ ...filters, kind: event.target.value })}
            >
              <option value="">全部事件</option>
              {EVENT_FAMILY_ORDER.map((family) => (
                <option key={family} value={family}>
                  {EVENT_FAMILY_TITLES[family] ?? family}
                </option>
              ))}
              {!kindIsFamily ? (
                <option value={filters.kind}>
                  {filters.kind === 'decision.made' ? '裁决（decision.made）' : filters.kind}
                </option>
              ) : null}
            </select>
          </div>
          <button
            type="button"
            className={`btn sm timeline-quick ${filters.kind === 'decision.made' ? 'primary' : ''}`.trim()}
            aria-pressed={filters.kind === 'decision.made'}
            onClick={() =>
              onFiltersChange({ ...filters, kind: filters.kind === 'decision.made' ? '' : 'decision.made' })
            }
            title="快捷筛选裁决事件（kind=decision.made）"
          >
            <Icon name="check" />
            <span>裁决</span>
          </button>
          {hasFilter ? (
            <button type="button" className="btn sm timeline-clear" onClick={onResetFilters}>
              <Icon name="close" />
              <span>清空筛选</span>
            </button>
          ) : null}
        </div>
      </div>

      <div className="timeline-list" ref={listRef} aria-label="事件列表">
        {hasOlder ? (
          <div className="timeline-more timeline-older">
            <button type="button" className="btn sm" onClick={onLoadOlder} disabled={loadingOlder}>
              {loadingOlder ? <span className="spinner" aria-hidden="true" /> : <Icon name="up" />}
              <span>{loadingOlder ? '正在加载…' : '加载更早事件'}</span>
            </button>
          </div>
        ) : null}
        {pending ? <LoadingBlock label="加载事件时间线…" /> : null}
        {error ? (
          <ErrorBanner error={error} title="时间线加载失败" onRetry={onRetry} compact />
        ) : null}
        {!pending && !error && !targetLoaded ? (
          <p className="hint warn-text timeline-target-missing" role="status">
            <Icon name="alert" /> 目标事件 #{selectedAtSeq} 不在当前已加载/筛选结果中；可清空筛选或加载更多。
          </p>
        ) : null}
        {!pending && !error && items.length === 0 ? (
          <EmptyState compact icon="list" title={hasFilter ? '没有符合筛选的事件' : '尚无事件记录'}>
            {hasFilter ? (
              <button type="button" className="btn sm" onClick={onResetFilters}>
                清空筛选
              </button>
            ) : (
              '该运行尚未记录事件；或事件超出可回放范围。'
            )}
          </EmptyState>
        ) : null}
        {items.length > 0 ? (
          <ol className="timeline-entries">
            {items.map((entry) => {
              const active = entry.seq === highlightedSeq
              const nodeLabel = entry.nodeId ? (nodes.find((n) => n.nodeId === entry.nodeId)?.title ?? entry.nodeId) : ''
              const agentLabel = entry.agentId
                ? (agents.find((a) => a.agentId === entry.agentId)?.name ?? entry.agentId)
                : ''
              return (
                <li key={`${entry.seq}-${entry.kind}`}>
                  <button
                    type="button"
                    className={`hevent ${active ? 'chosen' : ''}`.trim()}
                    data-seq={entry.seq}
                    aria-pressed={active}
                    onClick={() => onSelectEntry(entry)}
                    title={`${eventFamilyLabel(entry.kind)} · ${eventKindDescription(entry.kind)}`}
                  >
                    <span className="hevent-seq">#{entry.seq}</span>
                    <span className="hevent-main">
                      <span className="hevent-top">
                        <span className="tag tone-muted inline-tag">{eventFamilyLabel(entry.kind)}</span>
                        <time dateTime={entry.at}>{formatTime(entry.at)}</time>
                        {entry.nodeId ? (
                          <span className="hevent-ref">
                            <Icon name="flow" /> {truncate(nodeLabel, 22)}
                          </span>
                        ) : null}
                        {entry.agentId ? (
                          <span className="hevent-ref">
                            <Icon name="users" /> {truncate(agentLabel, 18)}
                          </span>
                        ) : null}
                      </span>
                      <span className="hevent-summary">{entry.summary || eventKindDescription(entry.kind)}</span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ol>
        ) : null}
        {items.length > 0 ? (
          <div className="timeline-more">
            {hasMore ? (
              <button type="button" className="btn" onClick={onLoadMore} disabled={loadingMore}>
                {loadingMore ? <span className="spinner" aria-hidden="true" /> : <Icon name="down" />}
                <span>{loadingMore ? '正在加载…' : '加载更多事件'}</span>
              </button>
            ) : !hasOlder ? (
              <span className="hint">
                <Icon name="check" /> 已加载全部事件（共 {items.length} 条）
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}
