import { useEffect, useRef } from 'react'
import type { NodeView, RunSnapshot, TaskView } from '@se-workflow/contracts'
import { NODE_STATUS_TITLES, taskStatusTitle } from '../../app/format.js'

interface Props {
  snapshot: RunSnapshot
  node: NodeView
  onSelect: (id: string) => void
}

export function AgentSwitcher({ snapshot, node, onSelect }: Props) {
  const bar = useRef<HTMLDivElement>(null)
  useEffect(() => {
    bar.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [node.nodeId])

  const tasks = snapshot.tasks ?? []
  const nodes = snapshot.nodes.filter((n) => n.kind === 'task')
  const plan = snapshot.nodes.find((n) => n.kind === 'plan')
  const coordinator = nodes.find((n) => !n.taskId && n.role === 'orchestrator') ?? plan
  if (!tasks.length && !nodes.length) return null

  function entry(target: NodeView | undefined, task?: TaskView) {
    const taskId = task?.taskId ?? target?.taskId
    const owner = snapshot.agents?.find((a) => a.agentId === (task?.ownerAgentId ?? target?.agentId))
    const label = taskId ? [taskId, owner?.name ?? task?.ownerName ?? task?.ownerAgentId ?? target?.agentId].filter(Boolean).join(' · ') : '编排器'
    const status = task ? taskStatusTitle(task.status) : target ? NODE_STATUS_TITLES[target.status] : '等待派发'
    const waiting = taskId && snapshot.approvals?.some((a) => a.taskId === taskId && a.state === 'pending')
    return (
      <button key={target?.nodeId ?? taskId} type="button" disabled={!target}
        aria-pressed={target?.nodeId === node.nodeId}
        title={task?.title ?? target?.title}
        onClick={() => target && onSelect(target.nodeId)}>
        <strong>{label}</strong>
        <small>{waiting ? '等待审批' : status}{task && !target ? ' · 尚未启动' : ''}</small>
      </button>
    )
  }

  return (
    <div className="agent-switcher" role="group" aria-label="切换执行 Agent" ref={bar}>
      {coordinator && entry(coordinator)}
      {plan && coordinator !== plan && node.kind === 'plan' && (
        <button type="button" aria-pressed="true" onClick={() => onSelect(plan.nodeId)}>任务编排</button>
      )}
      {tasks.map((task) => entry(nodes.find((n) => n.nodeId === task.nodeId || n.taskId === task.taskId), task))}
      {nodes.filter((n) => n.taskId && !tasks.some((t) => t.taskId === n.taskId || t.nodeId === n.nodeId)).map((n) => entry(n))}
    </div>
  )
}
