import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { isTerminalRunStatus } from '@se-workflow/contracts'
import type { AttemptView, NodeDetailView, NodeView, RunSnapshot } from '@se-workflow/contracts'
import { EmptyState, ErrorBanner, LoadingBlock } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import { NodeStatusTag, RunStatusTag } from '../../components/Status.js'
import { Tabs, tabPanelId } from '../../components/Tabs.js'
import type { TabItem } from '../../components/Tabs.js'
import {
  NODE_KIND_TITLES,
  agentRoleTitle,
  effortTitle,
  formatElapsed,
  phaseTitle,
} from '../../app/format.js'
import { detailScrollKey, useAppStore } from '../../transport/store.js'
import { AgentSwitcher } from '../execution/AgentSwitcher.js'
import { isNearBottom } from '../timeline/conversationFollow.js'
import { ConversationTab } from '../timeline/ConversationTab.js'
import { TraceTab } from '../timeline/TraceTab.js'
import { ArtifactsTab } from '../artifacts/ArtifactsTab.js'
import { FilesTab } from '../execution/FilesTab.js'
import { HistoryApprovalsTab, RunApprovalsTab } from '../approvals/ApprovalsPanel.js'
import { isApprovableForRun } from '../approvals/approvalRules.js'
import { DeliveryTab } from '../delivery/DeliveryTab.js'
import { findDiscussionContext } from '../discussion/discussionContext.js'
import { defaultAttemptId } from './attempts.js'

export { defaultAttemptId }

export type DetailTab = 'chat' | 'trace' | 'artifacts' | 'files' | 'approvals' | 'delivery'

export interface NodeDetailPanelProps {
  runId: string
  snapshot: RunSnapshot
  node: NodeView | null
  mode: 'run' | 'history'
  /** 历史回放固定序号；实时为 undefined。 */
  atSeq?: number
  tab: DetailTab
  onSelectNode?: (nodeId: string) => void
  onTabChange: (tab: DetailTab) => void
  attemptId: string | null
  onAttemptChange: (attemptId: string) => void
  detail: NodeDetailView | undefined
  detailLoading: boolean
  detailError: unknown
  onRetryDetail: () => void
  /** 底部待办区（运行页可提交表单 / 历史页只读待办）。 */
  dock?: ReactNode
}

/**
 * 右侧节点详情：节点标题、状态、尝试切换 + 标签页（对话/轨迹/产物/文件/审批）。
 * 未选中节点时，产物/文件/审批仍可查看（运行级内容）；对话/轨迹提示选择节点。
 * 长文本在 .scroll 内独立滚动；底部待办与状态栏固定。
 */
export function NodeDetailPanel({
  runId,
  snapshot,
  node,
  mode,
  atSeq,
  tab,
  onSelectNode,
  onTabChange,
  attemptId,
  onAttemptChange,
  detail,
  detailLoading,
  detailError,
  onRetryDetail,
  dock,
}: NodeDetailPanelProps) {
  const readOnly = mode === 'history' || snapshot.readOnly || isTerminalRunStatus(snapshot.status)
  const attempts =
    detail?.attempts ??
    (node
      ? [
          {
            attemptId: node.attemptId,
            attemptNo: node.attemptNo,
            status: node.status,
            startedAt: node.startedAt,
            agentId: node.agentId,
            role: node.role,
          },
        ]
      : [])

  const pendingApprovals = (snapshot.approvals ?? []).filter((a) =>
    mode === 'history' ? a.state === 'pending' : isApprovableForRun(a, runId, snapshot.workspaceId),
  ).length
  // 交付标签：存在交付记录或选中交付节点（历史回放同样按 as-of 快照展示）。
  const showDeliveryTab = (snapshot.deliveries?.length ?? 0) > 0 || node?.kind === 'delivery' || tab === 'delivery'
  const tabs: Array<TabItem<DetailTab>> = [
    { id: 'chat', label: '对话', icon: 'chat' },
    { id: 'trace', label: '轨迹', icon: 'list' },
    { id: 'artifacts', label: '产物', icon: 'file' },
    { id: 'files', label: '文件', icon: 'branch' },
    { id: 'approvals', label: '审批', icon: 'shield', badge: pendingApprovals || undefined },
    ...(showDeliveryTab ? [{ id: 'delivery' as const, label: '交付', icon: 'box' as const }] : []),
  ]

  const agentId = attempts.find(a => a.attemptId === attemptId)?.agentId ?? node?.agentId
  const activeAttempt = attemptId ?? node?.attemptId
  const thinkingAgent = activeAttempt && snapshot.agents?.find(a => a.thinkingAttemptId === activeAttempt)
  const selectedAgent = thinkingAgent || snapshot.agents?.find(a => a.agentId === agentId)
  const modelRef = selectedAgent?.modelRef ?? snapshot.modelRef
  const modelText = modelRef ? `${modelRef.providerId}/${modelRef.modelId}` : '—'
  const thinking = selectedAgent?.thinking ?? snapshot.config?.routeSnapshot?.thinking
  const effortText = thinking === false ? '已关闭' : effortTitle(modelRef?.effort)
  const usage = snapshot.usage
  const usageText =
    usage && (usage.inputTokens > 0 || usage.outputTokens > 0 || (usage.cachedTokens ?? 0) > 0)
      ? `输入 ${usage.inputTokens} · 输出 ${usage.outputTokens}${usage.cachedTokens ? ` · 缓存 ${usage.cachedTokens}` : ''}`
      : '用量未记录'

  const noNodeTitle = (() => {
    switch (tab) {
      case 'approvals':
        return '审批'
      case 'artifacts':
        return '产物'
      case 'files':
        return '文件变更'
      case 'delivery':
        return '交付清单'
      default:
        return '节点详情'
    }
  })()

  // 详情滚动位置：内存记录并在切回同一 mode/run/node/tab 时恢复。
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const scrollKey = detailScrollKey(mode, runId, node?.nodeId ?? null, tab === 'chat' && node?.kind === 'task' ? 'chat-' + attemptId : tab)
  const scrollKeyRef = useRef(scrollKey)
  scrollKeyRef.current = scrollKey
  const prevScrollPosRef = useRef<{ nodeId: string | null; tab: string } | null>(null)
  const setDetailScroll = useAppStore((s) => s.setDetailScroll)
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const nodeId = node?.nodeId ?? null
    const previous = prevScrollPosRef.current
    prevScrollPosRef.current = { nodeId, tab }
    const saved = useAppStore.getState().detailScroll[scrollKey]
    if (saved != null && !detailLoading) {
      el.scrollTop = saved === 'latest' ? el.scrollHeight : saved
      // 通知子组件（ConversationTab 自动跟随）当前已回到用户离开时的位置。
      el.dispatchEvent(new Event('scroll'))
      return
    }
    // 同一节点内切换标签（且无记录位置）：回到顶部；切换节点时保留对话自动跟随的初始滚动。
    if (previous && previous.nodeId === nodeId && previous.tab !== tab) {
      el.scrollTop = 0
      el.dispatchEvent(new Event('scroll'))
    }
    // 在 key 变化（切换节点/标签/运行）或节点详情加载完成时恢复；滚动过程本身不回写。
    // 详情异步到达时 ConversationTab 才挂载：在其自动跟随之后再次恢复记录位置并通知它停止跟随。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollKey, detailLoading])
  const onScroll = () => {
    const el = scrollRef.current
    if (!el || detailLoading) return
    // 任务离开时仍跟随底部，切回后定位到新增内容。上滚阅读时保存实际位置。
    const follow = tab === 'chat' && node?.kind === 'task' && isNearBottom(el)
    setDetailScroll(scrollKeyRef.current, follow ? 'latest' : el.scrollTop)
  }

  const discussion = node ? findDiscussionContext(snapshot, node) : null

  const scrollBody = (() => {
    if (tab === 'artifacts') {
      return <ArtifactsTab runId={runId} snapshot={snapshot} node={node} readOnly={readOnly} atSeq={atSeq} />
    }
    if (tab === 'files') {
      return <FilesTab runId={runId} snapshot={snapshot} node={node} readOnly={readOnly} atSeq={atSeq} />
    }
    if (tab === 'approvals') {
      return mode === 'history' || readOnly ? (
        <HistoryApprovalsTab runId={runId} snapshot={snapshot} nodeDetail={detail} />
      ) : (
        <RunApprovalsTab runId={runId} snapshot={snapshot} nodeDetail={detail} />
      )
    }
    if (tab === 'delivery') {
      return <DeliveryTab runId={runId} snapshot={snapshot} readOnly={readOnly} atSeq={atSeq} />
    }
    if (!node) {
      return (
        <div className="panel-empty-inline">
          <EmptyState icon="chat" title="选择一个节点查看详情">
            <p>点击画布节点或列表中的节点，查看该节点的公开对话与工具轨迹。</p>
            <p className="hint">当前阶段：{phaseTitle(snapshot.phase)}；节点不会拖动改变业务顺序。</p>
          </EmptyState>
        </div>
      )
    }
    // 对话 / 轨迹依赖节点详情
    if (detailLoading) return <LoadingBlock label="加载节点详情…" />
    if (detailError) {
      return <ErrorBanner error={detailError} title="节点详情加载失败" onRetry={onRetryDetail} />
    }
    if (!detail) {
      return (
        <EmptyState icon="chat" title="暂无节点详情">
          该节点尚未产生可展示的详情记录。
        </EmptyState>
      )
    }
    if (tab === 'chat') {
      return (
        <ConversationTab
          key={scrollKey}
          runId={runId}
          snapshot={snapshot}
          node={node}
          detail={detail}
          readOnly={readOnly}
          atSeq={atSeq}
        />
      )
    }
    return <TraceTab snapshot={snapshot} node={node} detail={detail} />
  })()

  return (
    <section className="panel" aria-label="节点详情">
      <div className="phead">
        <div className="phead-row">
          <div className="phead-title">
            {node ? <h2 title={node.title}>{node.title}</h2> : <h2>{noNodeTitle}</h2>}
            {node ? <NodeStatusTag status={node.status} /> : <RunStatusTag status={snapshot.status} />}
            {readOnly ? (
              <span className="tag tone-muted">
                <Icon name="lock" /> 只读
              </span>
            ) : null}
          </div>
          {node ? (
            <div className="attempt-picker">
              <label htmlFor={`attempt-select-${runId}-${node.nodeId}`}>尝试</label>
              <select
                id={`attempt-select-${runId}-${node.nodeId}`}
                value={attemptId ?? node.attemptId}
                onChange={(event) => onAttemptChange(event.target.value)}
                aria-label="选择尝试版本"
              >
                {attempts
                  .slice()
                  .sort((a, b) => a.attemptNo - b.attemptNo)
                  .map((attempt) => (
                    <option key={attempt.attemptId} value={attempt.attemptId}>
                      第 {attempt.attemptNo} 次 · {attempt.attemptId}
                    </option>
                  ))}
              </select>
            </div>
          ) : null}
        </div>
        {node ? (
          <div className="phead-meta">
            <span className="tag tone-muted">
              <Icon name="flow" /> {NODE_KIND_TITLES[node.kind] ?? node.kind}
            </span>
            {node.role || node.agentId ? (
              <span className="hint">
                {agentRoleTitle(node.role) || node.agentId}
                {node.agentId && agentRoleTitle(node.role) ? ` · ${node.agentId}` : ''}
              </span>
            ) : null}
            {node.taskId ? <span className="hint">任务 {node.taskId}</span> : null}
            {node.roundNo != null ? <span className="hint">第 {node.roundNo} 轮</span> : null}
            {node.cycleNo != null ? <span className="hint">第 {node.cycleNo} 周期</span> : null}
            {discussion?.topic ? (
              <span className="hint">
                议题：{discussion.topic.title}
                {discussion.roundNo != null ? ` · 第 ${discussion.roundNo} 轮` : ''}
              </span>
            ) : node.kind === 'discussion' && node.topicId ? (
              <span className="hint">
                议题 {node.topicId}
                {node.roundNo != null ? ` · 第 ${node.roundNo} 轮` : ''}
              </span>
            ) : null}
            {node.summary ? <span className="hint node-summary">摘要：{node.summary}</span> : null}
          </div>
        ) : (
          <div className="phead-meta">
            <span className="hint">
              阶段 {phaseTitle(snapshot.phase)} · 尚未选择节点；产物、文件与审批为运行级内容，可独立查看。
            </span>
          </div>
        )}
        <Tabs
          tabs={tabs}
          value={tab}
          onChange={onTabChange}
          ariaLabel="节点详情标签"
          idPrefix={`node-detail-${runId}`}
        />
        {tab === 'chat' && onSelectNode && node && (node.kind === 'task' || node.kind === 'plan') && (
          <AgentSwitcher snapshot={snapshot} node={node} onSelect={onSelectNode} />
        )}
      </div>
      <div
        ref={scrollRef}
        className={`scroll tab-scroll tab-${tab}`}
        onScroll={onScroll}
        role="tabpanel"
        id={tabPanelId(`node-detail-${runId}`, tab)}
        aria-labelledby={`node-detail-${runId}-tab-${tab}`}
        tabIndex={0}
      >
        {scrollBody}
      </div>
      {dock}
      <div className="stats" aria-label="运行与用量信息">
        <span className="cut" title={`阶段：${phaseTitle(snapshot.phase)}`}>
          <Icon name="layers" /> 阶段 {phaseTitle(snapshot.phase)}
        </span>
        <span className="cut extra" title={`${modelText} · 思考强度 ${effortText}`}>
          <Icon name="model" /> {modelText} · {effortText}
        </span>
        <span className="cut extra">{usageText}</span>
        <span className="cut">
          <Icon name="clock" /> 已用时 {formatElapsed(snapshot.elapsedMs)}
        </span>
      </div>
    </section>
  )
}

/** 读取当前选中节点的尝试 ID（无选中时返回 null）；手动选择优先，否则按默认策略。 */
export function useAttemptId(runId: string, node: NodeView | null, attempts?: AttemptView[] | null): string | null {
  const stored = useAppStore((s) => (node ? s.attempts[`${runId}:${node.nodeId}`] : undefined))
  return stored ?? defaultAttemptId(node, attempts)
}
