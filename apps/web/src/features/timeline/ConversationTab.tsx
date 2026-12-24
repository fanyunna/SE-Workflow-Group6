import { useShallow } from 'zustand/react/shallow'
import { Fragment, memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import type { MessageView, NodeDetailView, NodeView, RunSnapshot, ToolCallView } from '@se-workflow/contracts'
import { EmptyState } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import { Markdown } from '../../components/Markdown.js'
import { InteractionSummary } from '../discussion/InteractionPanel.js'
import { TaskThread } from '../execution/TaskThread.js'
import { useTasks } from '../../transport/queries.js'
import { useAppStore } from '../../transport/store.js'
import { agentRoleTitle, formatTime } from '../../app/format.js'
import { AttemptStatus, ProcessLog } from './ProcessLog.js'
import { messageKindTitle } from './toolTrace.js'
import {
  bottomScrollTop,
  followStateAfterScroll,
} from './conversationFollow.js'
import {
  currentSeatForAgent,
  findDiscussionContext,
  seatStatusTitle,
} from '../discussion/discussionContext.js'

export interface ConversationTabProps {
  runId: string
  snapshot: RunSnapshot
  node: NodeView
  detail: NodeDetailView
  readOnly: boolean
  atSeq?: number
}

function avatarTone(role: string): string {
  switch (role) {
    case 'host':
    case 'orchestrator':
      return 'host'
    case 'design_author':
    case 'reviewer_requirements':
    case 'reviewer_code':
      return 'purple'
    case 'discussant':
      return 'orange'
    case 'executor':
      return 'teal'
    default:
      return 'host'
  }
}

function speakerName(message: MessageView, agentNames: Map<string, string>): string {
  return (
    message.speakerName ??
    agentNames.get(message.agentId) ??
    agentRoleTitle(message.role) ??
    message.agentId
  )
}

type ConversationItem =
  | { type: 'message'; seq: number; order: number; message: MessageView }
  | { type: 'tool'; seq: number; order: number; tool: ToolCallView }

function groupProcess(items: ConversationItem[]) {
  const groups: Array<Extract<ConversationItem, { type: 'message' }> | { type: 'process'; seq: number; entries: (MessageView | ToolCallView)[] }> = []
  for (const item of items) {
    const last = groups.at(-1)
    if (item.type === 'message' && !item.message.thinkingSummary) {
      groups.push(item)
      continue
    }
    const entry = item.type === 'message' ? item.message : item.tool
    const first = last?.type === 'process' ? last.entries[0] : undefined
    if (last?.type === 'process' && first && first.sessionId === entry.sessionId &&
        first.agentId === entry.agentId && first.turnSeq === entry.turnSeq) {
      last.entries.push(entry)
    } else {
      groups.push({ type: 'process', seq: item.seq, entries: [entry] })
    }
  }
  return groups
}

function CopyMessage({ content }: { content: string }) {
  const [result, setResult] = useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(content)
      setResult('已复制')
    } catch {
      setResult('复制失败，请手动复制')
    }
  }
  return <button type="button" className="copy-message" aria-label="复制消息" onClick={copy}>
    <Icon name="copy" /><span role="status">{result}</span>
  </button>
}

const PublishedMessage = memo(function PublishedMessage({ message, name }: { message: MessageView; name: string }) {
  const isUser = message.role === 'user' || message.agentId === 'user'
  if (isUser) {
    return (
      <article className="speaker user-message" data-message-id={message.messageId}>
        <div className="bubble-wrap">
          <div className="bubble-meta">
            <b>{name}</b>
            <time dateTime={message.at}>{formatTime(message.at)}</time>
            <CopyMessage content={message.content} />
          </div>
          <div className="bubble">
            <Markdown content={message.content} />
          </div>
        </div>
      </article>
    )
  }
  const roleLabel = agentRoleTitle(message.role)
  const tone = avatarTone(message.role)
  return (
    <article className="speaker" data-message-id={message.messageId}>
      <div className={`avatar ${tone}`} aria-hidden="true">
        {name.slice(0, 1)}
      </div>
      <div className="speaker-main">
        <div className="row wrap speaker-meta">
          <b>{name}</b>
          {roleLabel && message.role !== 'user' ? <span className="tag tone-muted inline-tag">{roleLabel}</span> : null}
          {message.kind !== 'speech' ? (
            <span className="tag tone-muted inline-tag">{messageKindTitle(message.kind)}</span>
          ) : null}
          {message.roundNo != null ? (
            <span className="tag tone-muted inline-tag">第 {message.roundNo} 轮</span>
          ) : null}
          {!message.complete ? <span className="tag tone-wait inline-tag">未完整</span> : null}
          <time className="push" dateTime={message.at}>
            {formatTime(message.at)}
          </time>
          <span className="sr-only">事件序号 {message.seq}</span>
        </div>
        <Markdown content={message.content} />
      </div>
    </article>
  )
})

const CachedMarkdown = memo(Markdown)

// 固定窗口采样，持续输出时也能看见进展。完成时直接渲染最后一版。
function LiveMarkdown({ content, completed, onRender }: { content: string; completed: boolean; onRender: () => void }) {
  const latest = useRef(content)
  const [sample, setSample] = useState(content)
  const delay = content.length > 5000 ? 400 : 200
  const dirty = content !== sample && !completed
  useEffect(() => {
    latest.current = content
  }, [content])
  useEffect(() => {
    if (!dirty) return
    const timer = setTimeout(() => setSample(latest.current), delay)
    return () => clearTimeout(timer)
  }, [dirty, delay, sample])
  const deferred = useDeferredValue(sample)
  const visible = completed ? content : deferred
  useEffect(onRender, [visible, onRender])
  return <CachedMarkdown content={visible} />
}

/**
 * 对话标签：
 * - 用户消息靠右、Agent 公开发言按角色与时间靠左，Markdown 渲染；只展示 visibility !== 'private' 的消息；
 * - 工具调用折叠为一行（操作/目标/状态）；
 * - 正在流式输出的 message.delta 分批追加显示（按 messageId 拼接，收到节点详情后自动替换）；
 * - 自动跟随：仅当用户接近底部时随新内容/流式增量滚动；用户上滚后停止并出现“返回最新”；
 * - 讨论阶段展示当前议题/轮次/席位与主持人总结，流式发言者高亮并标注当前席位；
 * - 不提供通用聊天输入框；已解决表单只读展示。
 */
export function ConversationTab({ runId, snapshot, node, detail, readOnly, atSeq }: ConversationTabProps) {
  const isTaskNode = Boolean(node.taskId) || (node.kind === 'task' && node.role !== 'orchestrator')
  const attempt = detail.attempts?.find((a) => a.attemptId === detail.attemptId) ?? node
  // 历史回放：任务图优先使用快照中截至 asOfSeq 的 tasks（避免读取未来修订）；实时页查询 /tasks。
  const tasksQuery = useTasks(runId, atSeq, isTaskNode && atSeq == null)
  const tasks = atSeq != null ? (snapshot.tasks ?? []) : (tasksQuery.data ?? snapshot.tasks ?? [])
  const task = useMemo(() => {
    if (!isTaskNode) return undefined
    if (node.taskId) {
      return tasks.find((t) => t.taskId === node.taskId) ?? tasks.find((t) => t.nodeId === node.nodeId)
    }
    return tasks.find((t) => t.nodeId === node.nodeId)
  }, [isTaskNode, node.taskId, node.nodeId, tasks])

  const agentNames = useMemo(() => {
    const map = new Map<string, string>()
    for (const agent of snapshot.agents ?? []) map.set(agent.agentId, agent.name)
    return map
  }, [snapshot.agents])

  // 方案待确认期间，方案正文已在底部待办卡片完整展示；对话流不再重复整段正文（仅保留工具行与提示），
  // 选择后/历史回放时仍完整展示当时的方案消息。公开消息的 role 是 Agent 角色（如 host），
  // 不是协议层的 assistant，因此按“非用户、非发言（speech）消息”判定待隐藏的公开分析正文。
  const proposalFormOpen = useMemo(
    () => (snapshot.interactions ?? []).some((i) => i.kind === 'proposal' && i.state === 'open'),
    [snapshot.interactions],
  )
  const hideProposalDraft = node.kind === 'proposal' && proposalFormOpen && !readOnly
  const isUserMessage = (message: { role: string; agentId: string }) => message.role === 'user' || message.agentId === 'user'
  // 防御式过滤私有消息：即使后端返回了 private 行，也不在公开对话中渲染。
  const publicMessages = useMemo(
    () =>
      (detail.messages ?? []).filter(
        (message) =>
          message.visibility !== 'private' &&
          !(hideProposalDraft && !message.thinkingSummary && !isUserMessage(message) && message.kind !== 'speech'),
      ),
    [detail.messages, hideProposalDraft],
  )
  const messageIds = useMemo(() => new Set(publicMessages.map((m) => m.messageId)), [publicMessages])
  const liveDeltas = useAppStore(
    useShallow((state) =>
      Object.values(state.deltas).filter((d) => {
        if (atSeq != null || readOnly) return false
        if (d.runId !== runId) return false
        if (messageIds.has(d.messageId)) return false
        if (attempt.status !== 'running') return false
        if (d.attemptId && d.attemptId !== attempt.attemptId) return false
        if (!d.attemptId && attempt.attemptId !== node.attemptId) return false
        if (d.nodeId) return d.nodeId === node.nodeId
        if (d.taskId) return d.taskId === node.taskId
        const candidates = snapshot.nodes.filter((n) => n.status === 'running' && (!d.agentId || n.agentId === d.agentId))
        return candidates.length === 1 && candidates[0]?.nodeId === node.nodeId
      }),
    ),
  )

  const items = useMemo<ConversationItem[]>(() => {
    const messages: ConversationItem[] = publicMessages.map((message) => ({
      type: 'message',
      seq: message.seq,
      order: 0,
      message,
    }))
    const tools: ConversationItem[] = (detail.tools ?? []).map((tool) => ({
      type: 'tool',
      seq: tool.requestedSeq || 0,
      order: 1,
      tool,
    }))
    return [...messages, ...tools].sort((a, b) => a.seq - b.seq || a.order - b.order)
  }, [publicMessages, detail.tools])

  const resolvedInteractions = useMemo(
    () => (detail.interactions ?? []).filter((i) => i.state !== 'open').slice().sort((a, b) => a.openedSeq - b.openedSeq),
    [detail.interactions],
  )

  const discussion = useMemo(() => findDiscussionContext(snapshot, node), [snapshot, node])
  const liveAgentIds = useMemo(
    () => new Set(liveDeltas.map((delta) => delta.agentId).filter((id): id is string => Boolean(id))),
    [liveDeltas],
  )

  // ── 自动跟随：监听最近的 .scroll 容器；仅接近底部时跟随，用户上滚后停止 ──
  const anchorRef = useRef<HTMLDivElement | null>(null)
  const scrollRef = useRef<HTMLElement | null>(null)
  const [following, setFollowing] = useState(true)
  const frame = useRef<number | null>(null)

  useEffect(() => {
    const el = anchorRef.current?.closest('.scroll') as HTMLElement | null
    scrollRef.current = el
    if (!el) return
    const onScroll = () => {
      setFollowing(
        followStateAfterScroll({
          scrollTop: el.scrollTop,
          clientHeight: el.clientHeight,
          scrollHeight: el.scrollHeight,
        }),
      )
    }
    el.addEventListener('scroll', onScroll)
    return () => el.removeEventListener('scroll', onScroll)
  }, [])

  const followLatest = useCallback(() => {
    if (!following || frame.current != null) return
    frame.current = requestAnimationFrame(() => {
      frame.current = null
      const el = scrollRef.current
      if (el) el.scrollTop = bottomScrollTop({ scrollHeight: el.scrollHeight })
    })
  }, [following])

  useEffect(() => {
    const el = scrollRef.current
    if (!el || !following || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(followLatest)
    observer.observe(el)
    return () => observer.disconnect()
  }, [followLatest, following])

  useEffect(() => {
    followLatest()
    return () => {
      if (frame.current != null) cancelAnimationFrame(frame.current)
      frame.current = null
    }
  }, [followLatest, items, liveDeltas.length, resolvedInteractions.length, isTaskNode])

  const stickToBottom = () => {
    const el = scrollRef.current ?? (anchorRef.current?.closest('.scroll') as HTMLElement | null)
    setFollowing(true)
    if (el) el.scrollTop = bottomScrollTop({ scrollHeight: el.scrollHeight })
  }

  const thinkingAgents = !readOnly && atSeq == null && snapshot.status === 'active' && attempt.status === 'running'
    ? (snapshot.agents ?? []).filter(a => a.thinkingAttemptId === attempt.attemptId)
    : []
  const hasConversation = thinkingAgents.length > 0 || items.length > 0 || liveDeltas.length > 0 || resolvedInteractions.length > 0
  const tools = detail.tools ?? []
  const groups = useMemo(() => groupProcess(items), [items])
  const firstReply = groups.findIndex((g) => g.type === 'process' || !isUserMessage(g.message))
  const status = <AttemptStatus attempt={attempt} snapshot={snapshot} live={!readOnly && atSeq == null} />

  return (
    <div className="conversation-tab" ref={anchorRef}>
      {node.kind === 'discussion' ? (
        <div className="listen-hint" role="note">
          <Icon name="users" />
          <span>旁听中 · 仅在需要裁决或审查时作答</span>
        </div>
      ) : null}
      {hideProposalDraft ? (
        <div className="listen-hint" role="note">
          <Icon name="idea" />
          <span>方案正文见下方待办卡片；请选择方案或填写意见。</span>
        </div>
      ) : null}

      {discussion && (discussion.topic || discussion.round || discussion.seats.length > 0 || discussion.topicId) ? (
        <section className="discussion-context" aria-label="当前议题与轮次">
          <div className="section-head">
            <h3 className="section-title">
              <Icon name="users" /> 当前议题与轮次
              {discussion.round ? (
                <small>第 {discussion.round.roundNo} 轮 · {discussion.round.status === 'open' ? '进行中' : '已结束'}</small>
              ) : discussion.roundNo != null ? (
                <small>第 {discussion.roundNo} 轮</small>
              ) : null}
            </h3>
            {discussion.topic?.status ? (
              <small className="hint">
                {discussion.topic.status === 'open' ? '讨论中' : discussion.topic.status === 'closed' ? '已结束' : '待讨论'}
                {discussion.cycleNo != null ? ` · 第 ${discussion.cycleNo} 周期` : ''}
              </small>
            ) : null}
          </div>
          {discussion.topic ? (
            <div className="discussion-topic" data-topic-id={discussion.topic.topicId}>
              <p className="discussion-topic-title">
                <b>{discussion.topic.title}</b>
              </p>
              <p className="discussion-topic-question">{discussion.topic.question}</p>
            </div>
          ) : (
            <p className="hint">
              当前节点尚未关联到议题正文（议题 {discussion.topicId ?? '—'}
              {discussion.roundNo != null ? ` · 第 ${discussion.roundNo} 轮` : ''}）。
            </p>
          )}
          {discussion.round && (discussion.round.outcome || discussion.round.consensus?.length || discussion.round.openIssues?.length) ? (
            <div className="discussion-round-meta">
              {discussion.round.outcome ? (
                <span className="tag tone-muted">
                  轮次结果：
                  {discussion.round.outcome === 'converged'
                    ? '已收敛'
                    : discussion.round.outcome === 'decision_required'
                      ? '需要裁决'
                      : '继续讨论'}
                </span>
              ) : null}
              {discussion.round.consensus?.length ? (
                <p className="hint">
                  <b>共识：</b>
                  {discussion.round.consensus.join('；')}
                </p>
              ) : null}
              {discussion.round.openIssues?.length ? (
                <p className="hint">
                  <b>未决问题：</b>
                  {discussion.round.openIssues.join('；')}
                </p>
              ) : null}
            </div>
          ) : null}
          {discussion.seats.length > 0 ? (
            <ul className="seat-list" aria-label="本轮席位">
              {discussion.seats.map((seat) => {
                const speaking = liveAgentIds.has(seat.agentId)
                return (
                  <li
                    key={`${seat.position}-${seat.agentId}`}
                    className={`seat-item ${speaking ? 'speaking' : ''}`.trim()}
                    data-seat-agent-id={seat.agentId}
                    aria-current={speaking ? 'true' : undefined}
                  >
                    <span className="tag tone-muted inline-tag">#{seat.position + 1}</span>
                    <b>{seat.name}</b>
                    <span className="hint">{agentRoleTitle(seat.role) || seat.role}</span>
                    <span className={`tag ${speaking ? 'tone-info' : seat.status === 'done' ? 'tone-ok' : 'tone-muted'} inline-tag`}>
                      {speaking ? '正在发言…' : seatStatusTitle(seat.status)}
                    </span>
                  </li>
                )
              })}
            </ul>
          ) : null}
          {discussion.summaryPreview ? (
            <div className="discussion-round-summary" aria-label="主持人总结">
              <div className="hint">
                <Icon name="chat" /> 主持人总结（第 {discussion.round?.roundNo ?? discussion.roundNo ?? '—'} 轮）
              </div>
              <CachedMarkdown content={discussion.summaryPreview} />
            </div>
          ) : null}
        </section>
      ) : null}

      {isTaskNode ? (
        <details className="task-context" open={!hasConversation}>
          <summary>任务分工与父子消息{task ? ' · ' + task.title : ''}</summary>
          <TaskThread runId={runId} node={node} task={task} agents={snapshot.agents ?? []} atSeq={atSeq} readOnly={readOnly} />
        </details>
      ) : null}

      {hasConversation ? (
        <>
          {items.length > 0 ? (
            <div className="conversation" aria-label="公开对话">
              {groups.map((item, index) => (
                <Fragment key={item.type === 'process' ? 'process-' + item.seq : item.message.messageId}>
                  {index === firstReply && status}
                  {item.type === 'process' ? (
                    <ProcessLog entries={item.entries} detail={detail} snapshot={snapshot}
                      active={attempt.status === 'running' && index === groups.length - 1} />
                  ) : (
                    <PublishedMessage message={item.message} name={speakerName(item.message, agentNames)} />
                  )}
                </Fragment>
              ))}
            </div>
          ) : null}

          {firstReply === -1 && status}
          {thinkingAgents.map(agent => (
            <div key={agent.agentId} className="attempt-status" role="status">
              <span className="spinner size-sm" aria-hidden="true" /> {agent.name} · 思考中…
            </div>
          ))}
          {liveDeltas.length > 0 ? (
            <div className="conversation live-stream" aria-label="正在生成的回复">
              {liveDeltas.map((delta) => {
                const seat = currentSeatForAgent(discussion, delta.agentId)
                const role = delta.role ?? seat?.role ?? ''
                const name = seat?.name ?? (delta.agentId ? agentNames.get(delta.agentId) : undefined) ?? (agentRoleTitle(role) || delta.agentId || 'Agent')
                const activeSpeaker = Boolean(seat) || node.kind === 'discussion'
                return (
                  <article
                    key={`live-${delta.messageId}`}
                    className={`speaker streaming ${activeSpeaker ? 'active-speaker' : ''}`.trim()}
                    data-live-message-id={delta.messageId}
                    data-seat-agent-id={seat?.agentId}
                    aria-current={activeSpeaker ? 'true' : undefined}
                  >
                    <div className={`avatar ${avatarTone(role)}`} aria-hidden="true">
                      {name.slice(0, 1)}
                    </div>
                    <div className="speaker-main">
                      <div className="row wrap speaker-meta">
                        <b>{name}</b>
                        {role ? <span className="tag tone-muted inline-tag">{agentRoleTitle(role)}</span> : null}
                        {seat ? (
                          <span className="tag tone-info inline-tag seat-tag" aria-label={`当前席位 ${seat.position + 1}：${seat.name}`}>
                            <Icon name="users" /> 当前席位 #{seat.position + 1}：{seat.name}（{agentRoleTitle(seat.role) || seat.role}）
                          </span>
                        ) : null}
                        <span className="tag tone-info inline-tag" role="status">
                          <span className="spinner size-sm" aria-hidden="true" /> {delta.completed ? '即将完成…' : '生成中…'}
                        </span>
                      </div>
                      {delta.content ? (
                        <LiveMarkdown content={delta.content} completed={delta.completed} onRender={followLatest} />
                      ) : (
                        <p className="hint">正在接收正文…</p>
                      )}
                    </div>
                  </article>
                )
              })}
            </div>
          ) : null}

          {resolvedInteractions.length > 0 ? (
            <section className="user-actions" aria-label="用户操作记录">
              <div className="section-head">
                <h3 className="section-title">
                  <Icon name="check" /> 用户操作记录
                  <small>{resolvedInteractions.length} 项</small>
                </h3>
              </div>
              {resolvedInteractions.map((interaction) => (
                <InteractionSummary key={interaction.interactionId} interaction={interaction} reviews={snapshot.reviews} />
              ))}
            </section>
          ) : null}
        </>
      ) : isTaskNode ? (
        <p className="hint">本节点暂无公开对话记录；上方为任务分工与父子消息。</p>
      ) : (
        <EmptyState icon="chat" title="尚无公开对话记录">
          该节点还没有公开发言、工具调用或用户操作；进行中的新内容会自动出现。
        </EmptyState>
      )}
      {hasConversation && !following ? (
        <div className="follow-latest-wrap">
          <button type="button" className="btn sm follow-latest" onClick={stickToBottom} aria-label="返回最新内容">
            <Icon name="down" />
            <span>返回最新</span>
          </button>
        </div>
      ) : null}
      <span className="sr-only">工具调用共 {tools.length} 次</span>
    </div>
  )
}
