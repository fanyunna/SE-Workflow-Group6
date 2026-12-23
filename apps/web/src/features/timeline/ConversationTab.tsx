import { useMemo } from 'react'
import type { MessageView, NodeDetailView, NodeView, RunSnapshot, ToolCallView } from '@se-workflow/contracts'
import { EmptyState } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import { Markdown } from '../../components/Markdown.js'
import { InteractionSummary } from '../discussion/InteractionPanel.js'
import { TaskThread } from '../execution/TaskThread.js'
import { useTasks } from '../../transport/queries.js'
import { useAppStore } from '../../transport/store.js'
import { agentRoleTitle, formatTime } from '../../app/format.js'
import { ToolRow } from './ToolRow.js'
import { messageKindTitle } from './toolTrace.js'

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

/**
 * 对话标签：
 * - 用户消息靠右、Agent 公开发言按角色与时间靠左，Markdown 渲染；
 * - 工具调用折叠为一行（操作/目标/状态）；
 * - 正在流式输出的 message.delta 即时追加显示（按 messageId 拼接，收到节点详情后自动替换）；
 * - 讨论阶段提示“旁听中…”，不提供通用聊天输入框；已解决表单只读展示。
 */
export function ConversationTab({ runId, snapshot, node, detail, readOnly, atSeq }: ConversationTabProps) {
  const isTaskNode = node.kind === 'task' || Boolean(node.taskId)
  // 历史回放：任务图优先使用快照中截至 asOfSeq 的 tasks（避免读取未来修订）；实时页查询 /tasks。
  const tasksQuery = useTasks(runId, atSeq, isTaskNode && atSeq == null)
  const tasks = atSeq != null ? (snapshot.tasks ?? []) : (tasksQuery.data ?? [])
  const task = useMemo(() => {
    if (!isTaskNode) return undefined
    if (node.taskId) {
      return tasks.find((t) => t.taskId === node.taskId) ?? tasks.find((t) => t.nodeId === node.nodeId)
    }
    return tasks.find((t) => t.nodeId === node.nodeId)
  }, [isTaskNode, node.taskId, node.nodeId, tasks])

  const deltas = useAppStore((s) => s.deltas)
  const agentNames = useMemo(() => {
    const map = new Map<string, string>()
    for (const agent of snapshot.agents ?? []) map.set(agent.agentId, agent.name)
    return map
  }, [snapshot.agents])

  const messageIds = useMemo(() => new Set(detail.messages.map((m) => m.messageId)), [detail.messages])
  const liveDeltas = useMemo(
    () =>
      Object.values(deltas).filter((d) => {
        if (d.runId !== runId) return false
        if (messageIds.has(d.messageId)) return false
        if (d.nodeId) return d.nodeId === node.nodeId
        if (d.agentId && node.agentId) return d.agentId === node.agentId
        return node.status === 'running'
      }),
    [deltas, runId, messageIds, node.nodeId, node.agentId, node.status],
  )

  const items = useMemo<ConversationItem[]>(() => {
    const messages: ConversationItem[] = detail.messages.map((message) => ({
      type: 'message',
      seq: message.seq,
      order: 0,
      message,
    }))
    const tools: ConversationItem[] = detail.tools.map((tool) => ({
      type: 'tool',
      seq: tool.requestedSeq || 0,
      order: 1,
      tool,
    }))
    return [...messages, ...tools].sort((a, b) => a.seq - b.seq || a.order - b.order)
  }, [detail.messages, detail.tools])

  const resolvedInteractions = useMemo(
    () => (detail.interactions ?? []).filter((i) => i.state !== 'open').slice().sort((a, b) => a.openedSeq - b.openedSeq),
    [detail.interactions],
  )

  const hasConversation = items.length > 0 || liveDeltas.length > 0 || resolvedInteractions.length > 0
  const tools = detail.tools ?? []
  const approvalsForTools = detail.approvals ?? []

  return (
    <div className="conversation-tab">
      {node.kind === 'discussion' ? (
        <div className="listen-hint" role="note">
          <Icon name="users" />
          <span>旁听中，仅在主持人请求裁决/审查处理时作答。</span>
        </div>
      ) : null}

      {isTaskNode ? (
        <TaskThread runId={runId} node={node} task={task} agents={snapshot.agents ?? []} atSeq={atSeq} readOnly={readOnly} />
      ) : null}

      {hasConversation ? (
        <>
          {items.length > 0 ? (
            <div className="conversation" aria-label="公开对话">
              {items.map((item) => {
                if (item.type === 'tool') {
                  return (
                    <div key={`tool-${item.tool.toolCallId}`} className="conv-tool-row">
                      <ToolRow tool={item.tool} approvals={approvalsForTools} />
                    </div>
                  )
                }
                const message = item.message
                const isUser = message.role === 'user' || message.agentId === 'user'
                const name = speakerName(message, agentNames)
                if (isUser) {
                  return (
                    <article key={`msg-${message.messageId}`} className="speaker user-message" data-message-id={message.messageId}>
                      <div className="bubble-wrap">
                        <div className="bubble-meta">
                          <b>{name}</b>
                          <time dateTime={message.at}>{formatTime(message.at)}</time>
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
                  <article key={`msg-${message.messageId}`} className="speaker" data-message-id={message.messageId}>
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
              })}
            </div>
          ) : null}

          {liveDeltas.length > 0 ? (
            <div className="conversation live-stream" aria-label="正在生成的回复">
              {liveDeltas.map((delta) => {
                const role = delta.role ?? ''
                const name = (delta.agentId ? agentNames.get(delta.agentId) : undefined) ?? agentRoleTitle(role) ?? 'Agent'
                return (
                  <article key={`live-${delta.messageId}`} className="speaker streaming" data-live-message-id={delta.messageId}>
                    <div className={`avatar ${avatarTone(role)}`} aria-hidden="true">
                      {name.slice(0, 1)}
                    </div>
                    <div className="speaker-main">
                      <div className="row wrap speaker-meta">
                        <b>{name}</b>
                        {role ? <span className="tag tone-muted inline-tag">{agentRoleTitle(role)}</span> : null}
                        <span className="tag tone-info inline-tag" role="status">
                          <span className="spinner size-sm" aria-hidden="true" /> {delta.completed ? '即将完成…' : '生成中…'}
                        </span>
                      </div>
                      {delta.content ? (
                        <Markdown content={delta.content} />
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
                <small className="hint">已解决的表单只读展示</small>
              </div>
              {resolvedInteractions.map((interaction) => (
                <InteractionSummary key={interaction.interactionId} interaction={interaction} />
              ))}
            </section>
          ) : null}
        </>
      ) : isTaskNode ? (
        <p className="hint">本节点暂无公开对话记录；上方为任务分工与父子消息。</p>
      ) : (
        <EmptyState icon="chat" title="尚无公开对话记录">
          该节点还没有公开发言、工具调用或用户操作。节点进行中时，新的公开内容会自动出现。
        </EmptyState>
      )}
      <span className="sr-only">工具调用共 {tools.length} 次</span>
    </div>
  )
}
