import type { AgentView, ApprovalView, NodeView, TaskView } from '@se-workflow/contracts'
import { Icon } from '../../components/icons.js'
import { EmptyState } from '../../components/Feedback.js'
import { StatusIcon } from '../../components/Status.js'
import {
  AGENT_ROLE_TITLES,
  NODE_KIND_ORDER,
  NODE_KIND_TITLES,
  NODE_STATUS_TITLES,
  nodeStatusTone,
} from '../../app/format.js'
import { NODE_KIND_ICONS } from './FlowNode.js'

export interface NodeListViewProps {
  nodes: NodeView[]
  tasks: TaskView[]
  agents: AgentView[]
  approvals: ApprovalView[]
  selectedNodeId: string | null
  onSelectNode: (nodeId: string) => void
  emptyText?: string
}

/**
 * 列表替代视图（窄屏与无障碍）：按阶段分组，节点是普通按钮，可用 Tab/Enter 完成选择。
 */
export function NodeListView({
  nodes,
  tasks,
  agents,
  approvals,
  selectedNodeId,
  onSelectNode,
  emptyText = '尚无已记录的节点',
}: NodeListViewProps) {
  if (nodes.length === 0) {
    return (
      <div className="node-list-view">
        <EmptyState icon="flow" title={emptyText}>
          运行开始后，阶段节点会出现在这里。
        </EmptyState>
      </div>
    )
  }
  const pendingApprovals = approvals.filter((a) => a.state === 'pending')
  const tasksById = new Map(tasks.map((t) => [t.taskId, t]))
  const agentsById = new Map(agents.map((a) => [a.agentId, a]))
  const groups = NODE_KIND_ORDER.map((kind) => ({
    kind,
    title: NODE_KIND_TITLES[kind],
    index: NODE_KIND_ORDER.indexOf(kind) + 1,
    items: nodes.filter((n) => n.kind === kind),
  })).filter((g) => g.items.length > 0)

  return (
    <div className="node-list-view" aria-label="节点列表">
      {groups.map((group) => (
        <section key={group.kind} className="node-list-group" aria-label={`${group.title}阶段`}>
          <h3 className="node-list-heading">
            <span className="stage-no">{String(group.index).padStart(2, '0')}</span>
            {group.title}
            <small>{group.items.length} 个节点</small>
          </h3>
          <ul className="node-list">
            {group.items.map((node) => {
              const tone = nodeStatusTone(node.status)
              const statusLabel = NODE_STATUS_TITLES[node.status] ?? node.status
              const taskId = node.taskId ?? tasks.find((t) => t.nodeId === node.nodeId)?.taskId
              const task = taskId ? tasksById.get(taskId) : undefined
              const role = node.role ?? (node.agentId ? agentsById.get(node.agentId)?.role : undefined)
              const awaitingApproval =
                task?.status === 'waiting_approval' ||
                pendingApprovals.some((a) => {
                  if (a.taskId) return Boolean(taskId) && a.taskId === taskId
                  return Boolean(a.agentId && node.agentId && a.agentId === node.agentId)
                })
              const meta: string[] = []
              if (role) meta.push(AGENT_ROLE_TITLES[role] ?? role)
              meta.push(`尝试 ${node.attemptNo}`)
              if (node.roundNo != null) meta.push(`第 ${node.roundNo} 轮`)
              if (task) meta.push(`任务修订 v${task.revision}`)
              return (
                <li key={node.nodeId}>
                  <button
                    type="button"
                    className={`node-list-item tone-${tone} ${selectedNodeId === node.nodeId ? 'selected' : ''}`.trim()}
                    aria-pressed={selectedNodeId === node.nodeId}
                    data-node-id={node.nodeId}
                    onClick={() => onSelectNode(node.nodeId)}
                  >
                    <span className={`fn-icon tone-${tone}`} aria-hidden="true">
                      <Icon name={NODE_KIND_ICONS[node.kind] ?? 'box'} />
                    </span>
                    <span className="fn-main">
                      <span className="fn-title">{node.title}</span>
                      <span className="fn-meta">{meta.join(' · ')}</span>
                      {awaitingApproval ? (
                        <span className="fn-wait">
                          <Icon name="shield" /> 等待审批
                        </span>
                      ) : null}
                    </span>
                    <span className="fn-status">
                      <StatusIcon tone={tone} spinning={node.status === 'running'} />
                      <span>{statusLabel}</span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </div>
  )
}
