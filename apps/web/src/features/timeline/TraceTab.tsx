import { useMemo } from 'react'
import type { InteractionView, MessageView, NodeDetailView, NodeView, RunSnapshot, ToolCallView } from '@se-workflow/contracts'
import { EmptyState } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import { InteractionStateTag, ToolStatusTag } from '../../components/Status.js'
import { agentRoleTitle, formatTime, toolTitle, truncate } from '../../app/format.js'
import {
  interactionKindLabel,
  summarizeInteraction,
} from '../discussion/interactions.js'
import { findDiscussionContext } from '../discussion/discussionContext.js'
import { messageKindTitle, approvalHintForTool } from './toolTrace.js'

export interface TraceTabProps {
  snapshot: RunSnapshot
  node: NodeView
  detail: NodeDetailView
}

type TraceItem =
  | { type: 'message'; seq: number; order: number; message: MessageView }
  | { type: 'tool'; seq: number; order: number; tool: ToolCallView }
  | { type: 'interaction'; seq: number; order: number; interaction: InteractionView }

/**
 * 轨迹标签：按事件序号回看消息、工具调用与用户动作。
 * 工具调用完整展示 name/status/argumentsSummary/resultPreview/error/审批状态；
 * 审批记录在“审批”标签单独展示。
 */
export function TraceTab({ snapshot, node, detail }: TraceTabProps) {
  const agentNames = useMemo(() => {
    const map = new Map<string, string>()
    for (const agent of snapshot.agents ?? []) map.set(agent.agentId, agent.name)
    return map
  }, [snapshot.agents])

  const items = useMemo<TraceItem[]>(() => {
    // 防御式过滤私有消息：公开轨迹不展示 private 内容。
    const messages: TraceItem[] = (detail.messages ?? [])
      .filter((message) => message.visibility !== 'private')
      .map((message) => ({
        type: 'message',
        seq: message.seq,
        order: 0,
        message,
      }))
    const tools: TraceItem[] = (detail.tools ?? []).map((tool) => ({
      type: 'tool',
      seq: tool.requestedSeq || 0,
      order: 1,
      tool,
    }))
    const interactions: TraceItem[] = (detail.interactions ?? []).map((interaction) => ({
      type: 'interaction',
      seq: interaction.openedSeq || 0,
      order: 2,
      interaction,
    }))
    return [...messages, ...tools, ...interactions].sort((a, b) => a.seq - b.seq || a.order - b.order)
  }, [detail.messages, detail.tools, detail.interactions])

  const approvals = useMemo(() => {
    const map = new Map<string, NonNullable<RunSnapshot['approvals']>[number]>()
    for (const a of snapshot.approvals ?? []) map.set(a.approvalId, a)
    for (const a of detail.approvals ?? []) map.set(a.approvalId, a)
    return Array.from(map.values())
  }, [snapshot.approvals, detail.approvals])
  const discussion = useMemo(() => findDiscussionContext(snapshot, node), [snapshot, node])

  if (items.length === 0) {
    return (
      <EmptyState icon="list" title="尚无公开轨迹记录">
        工具调用、公开发言与用户动作会按事件序号出现在这里；仅公开字段可回放，协议内部推理与受限凭据不会进入公共轨迹。
      </EmptyState>
    )
  }

  return (
    <div className="trace-tab">
      <p className="hint">
        <Icon name="list" /> 按事件序号排列；节点 {node.title}（尝试 {node.attemptNo}）
      </p>
      {node.kind === 'discussion' && discussion && (discussion.topic || discussion.roundNo != null) ? (
        <div className="discussion-trace-meta" role="note">
          <span className="tag tone-muted">
            <Icon name="users" /> 议题
          </span>
          {discussion.topic ? <b>{discussion.topic.title}</b> : <b>{discussion.topicId ?? '未记录'}</b>}
          {discussion.round ? <span className="hint">第 {discussion.round.roundNo} 轮 · {discussion.round.status === 'open' ? '进行中' : '已结束'}</span> : null}
          {discussion.topic?.question ? <p className="hint">{discussion.topic.question}</p> : null}
        </div>
      ) : null}
      <ol className="trace-list">
        {items.map((item) => {
          if (item.type === 'tool') {
            const tool = item.tool
            const hint = approvalHintForTool(tool, approvals)
            return (
              <li key={`tool-${tool.toolCallId}`} className="trace-item trace-tool" data-tool-call-id={tool.toolCallId}>
                <div className="trace-head">
                  <span className="trace-seq">#{tool.requestedSeq || '—'}</span>
                  <span className="tag tone-muted">
                    <Icon name="wrench" /> 工具调用
                  </span>
                  <b>{toolTitle(tool.name)}</b>
                  <code>{tool.name}</code>
                  <ToolStatusTag status={tool.status} />
                  {hint ? (
                    <span className={`tag tone-${hint.tone}`} title="相关审批状态">
                      <Icon name="shield" /> {hint.label}
                    </span>
                  ) : null}
                  <time className="push" dateTime={tool.createdAt}>
                    {formatTime(tool.createdAt)}
                  </time>
                </div>
                <dl className="kv">
                  <div>
                    <dt>argumentsSummary</dt>
                    <dd>
                      <code>{tool.argumentsSummary || '—'}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>resultPreview</dt>
                    <dd>{tool.resultPreview || '—'}</dd>
                  </div>
                  <div>
                    <dt>error</dt>
                    <dd className={tool.errorCode || tool.errorMessage ? 'danger' : ''}>
                      {[tool.errorCode, tool.errorMessage].filter(Boolean).join(' · ') || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt>审批状态</dt>
                    <dd>{hint ? hint.label : '无匹配审批记录'}</dd>
                  </div>
                  <div>
                    <dt>seq</dt>
                    <dd>
                      请求 #{tool.requestedSeq}
                      {tool.finishedSeq != null ? ` · 结束 #${tool.finishedSeq}` : ' · 尚未结束'}
                      {tool.taskId ? ` · 任务 ${tool.taskId}` : ''}
                    </dd>
                  </div>
                </dl>
              </li>
            )
          }
          if (item.type === 'interaction') {
            const interaction = item.interaction
            const lines = summarizeInteraction(interaction)
            return (
              <li key={`interaction-${interaction.interactionId}`} className="trace-item trace-interaction">
                <div className="trace-head">
                  <span className="trace-seq">#{interaction.openedSeq || '—'}</span>
                  <span className="tag tone-muted">
                    <Icon name="check" /> 用户表单
                  </span>
                  <b>{interactionKindLabel(interaction.kind)}</b>
                  <InteractionStateTag state={interaction.state} />
                  <small className="hint">对象版本 v{interaction.version}</small>
                </div>
                <ul className="summary-lines">
                  {lines.map((line, index) => (
                    <li key={index}>{line}</li>
                  ))}
                </ul>
              </li>
            )
          }
          const message = item.message
          const name =
            message.speakerName ?? agentNames.get(message.agentId) ?? agentRoleTitle(message.role) ?? message.agentId
          return (
            <li key={`msg-${message.messageId}`} className="trace-item trace-message">
              <div className="trace-head">
                <span className="trace-seq">#{message.seq}</span>
                <span className="tag tone-muted">
                  <Icon name="chat" /> {messageKindTitle(message.kind)}
                </span>
                <b>{name}</b>
                {message.role ? <span className="hint">{agentRoleTitle(message.role)}</span> : null}
                {message.roundNo != null ? <span className="hint">第 {message.roundNo} 轮</span> : null}
                <time className="push" dateTime={message.at}>
                  {formatTime(message.at)}
                </time>
              </div>
              <p className="trace-preview">{truncate(message.content.replace(/\s+/g, ' '), 240) || '（空消息）'}</p>
              {message.content.length > 240 ? (
                <details>
                  <summary>展开完整发言</summary>
                  <pre className="trace-full">{message.content}</pre>
                </details>
              ) : null}
            </li>
          )
        })}
      </ol>
    </div>
  )
}
