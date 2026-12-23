import type { AgentView, NodeView, TaskView } from '@se-workflow/contracts'
import { EmptyState, ErrorBanner, LoadingBlock } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import { Markdown } from '../../components/Markdown.js'
import { TaskStatusTag } from '../../components/Status.js'
import {
  AGENT_ROLE_TITLES,
  TASK_MESSAGE_KIND_TITLES,
  formatDateTime,
  formatTime,
} from '../../app/format.js'
import { useTaskMessages } from '../../transport/queries.js'

export interface TaskThreadProps {
  runId: string
  node: NodeView
  task?: TaskView
  agents: AgentView[]
  atSeq?: number
  readOnly?: boolean
}

function agentLabel(agentId: string, agents: AgentView[]): string {
  if (agentId === 'user') return '用户'
  if (agentId === 'orchestrator') return '编排器'
  const agent = agents.find((a) => a.agentId === agentId)
  if (agent) return `${agent.name}（${AGENT_ROLE_TITLES[agent.role] ?? agent.role}）`
  return agentId
}

/**
 * 执行节点（任务）的分工说明与父子往返消息：编排器与执行者的信箱记录。
 * 仅查询展示，不提供任何转发、改派或回复输入框。
 */
export function TaskThread({ runId, node, task, agents, atSeq }: TaskThreadProps) {
  const messagesQuery = useTaskMessages(runId, task?.taskId, atSeq)
  if (!task) {
    return (
      <EmptyState compact icon="code" title="未找到任务分工记录">
        任务节点尚未记录分工信息；请在“文件”标签查看已记录差异，或等待任务派发事件。
      </EmptyState>
    )
  }
  const messages = messagesQuery.data ?? []
  const owner = agents.find((a) => a.agentId === task.ownerAgentId)
  return (
    <div className="task-thread">
      <section className="task-brief" aria-label={`任务 ${task.taskId} 分工`}>
        <div className="row between wrap">
          <div className="row wrap">
            <span className="tag tone-info">
              <Icon name="code" /> {task.taskId}
            </span>
            <b>{task.title}</b>
            <TaskStatusTag status={task.status} />
            <span className="tag tone-muted">修订 v{task.revision}</span>
          </div>
          <small className="hint">
            负责人：{owner ? `${owner.name}（${AGENT_ROLE_TITLES[owner.role] ?? owner.role}）` : task.ownerAgentId}
          </small>
        </div>
        <p className="task-objective">{task.objective}</p>
        {task.dependencies.length > 0 ? (
          <p className="hint">
            <b>依赖：</b>
            {task.dependencies.join('、')}
          </p>
        ) : null}
        {task.requirements.length > 0 ? (
          <div className="task-requirements">
            <b>要求</b>
            <ul>
              {task.requirements.map((req, index) => (
                <li key={index}>{req}</li>
              ))}
            </ul>
          </div>
        ) : null}
        <div className="task-paths">
          {task.readPaths.length > 0 ? (
            <div>
              <b>读取范围：</b>
              {task.readPaths.map((p) => (
                <code key={p}>{p}</code>
              ))}
            </div>
          ) : null}
          {task.writePaths.length > 0 ? (
            <div>
              <b>写入范围：</b>
              {task.writePaths.map((p) => (
                <code key={p}>{p}</code>
              ))}
            </div>
          ) : null}
        </div>
        {task.handoff ? (
          <p className="hint">
            <b>交接：</b>
            {task.handoff}
          </p>
        ) : null}
        {task.acceptanceNotes ? (
          <p className="hint">
            <b>验收说明：</b>
            {task.acceptanceNotes}
          </p>
        ) : null}
      </section>

      <div className="section-head">
        <h3 className="section-title">
          <Icon name="chat" /> 父子往返消息
          <small>{messages.length} 条</small>
        </h3>
        <small className="hint">按收件箱序号排列；仅供查看，用户不充当转发人</small>
      </div>
      {messagesQuery.isPending ? <LoadingBlock label="加载任务消息…" /> : null}
      {messagesQuery.isError ? (
        <ErrorBanner error={messagesQuery.error} title="任务消息加载失败" onRetry={() => void messagesQuery.refetch()} />
      ) : null}
      {!messagesQuery.isPending && !messagesQuery.isError && messages.length === 0 ? (
        <EmptyState compact icon="chat" title="尚无父子往返消息">
          任务派发、确认、提问、答复与交接会记录在这里。
        </EmptyState>
      ) : null}
      <div className="task-messages">
        {messages.map((message) => {
          const senderAgent = agents.find((a) => a.agentId === message.from)
          const isParent = message.from === 'orchestrator' || senderAgent?.role === 'orchestrator'
          const side = isParent ? 'left' : 'right'
          return (
            <article
              key={message.messageId}
              className={`task-msg ${side} ${message.requiresReply ? 'requires-reply' : ''}`.trim()}
              data-message-id={message.messageId}
            >
              <header className="task-msg-head">
                <b>{agentLabel(message.from, agents)}</b>
                <Icon name="arrow" />
                <span>{agentLabel(message.to, agents)}</span>
                <span className="tag tone-muted inline-tag">{TASK_MESSAGE_KIND_TITLES[message.kind] ?? message.kind}</span>
                {message.taskRevision != null ? <span className="tag tone-muted inline-tag">修订 v{message.taskRevision}</span> : null}
                {message.requiresReply ? (
                  <span className="tag tone-wait inline-tag">
                    <Icon name="clock" /> 需要回复
                  </span>
                ) : null}
                <time className="push" dateTime={message.createdAt} title={formatDateTime(message.createdAt)}>
                  {formatTime(message.createdAt)}
                </time>
              </header>
              <div className="task-msg-body">
                <Markdown content={message.body} />
              </div>
              <footer className="task-msg-foot hint">
                <span>收件箱 #{message.inboxSeq}</span>
                {message.replyTo ? <span>回复 {message.replyTo}</span> : null}
                <span>{message.readAt ? `已读 ${formatTime(message.readAt)}` : '未读'}</span>
                <span>{message.ackAt ? `已确认 ${formatTime(message.ackAt)}` : '未确认'}</span>
                {message.refs.length > 0 ? <span>引用：{message.refs.join('、')}</span> : null}
              </footer>
            </article>
          )
        })}
      </div>
      {node.taskId && task.taskId !== node.taskId ? (
        <p className="hint">节点记录的 taskId 为 {node.taskId}，当前展示 {task.taskId}。</p>
      ) : null}
    </div>
  )
}
