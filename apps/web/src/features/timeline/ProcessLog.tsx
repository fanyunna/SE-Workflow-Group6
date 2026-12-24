import { useEffect, useState } from 'react'
import type { AttemptView, MessageView, NodeDetailView, RunSnapshot, ToolCallView } from '@se-workflow/contracts'
import { Icon } from '../../components/icons.js'
import { agentRoleTitle, formatElapsed, NODE_STATUS_TITLES, toolTitle } from '../../app/format.js'
import { ToolRow } from './ToolRow.js'

export function AttemptStatus({ attempt, snapshot, live }: {
  attempt: AttemptView
  snapshot: RunSnapshot
  live: boolean
}) {
  const [now, setNow] = useState(Date.now)
  const ticking = live && attempt.status === 'running'
  useEffect(() => {
    if (!ticking) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [ticking])
  const end = attempt.finishedAt ? Date.parse(attempt.finishedAt) : ticking ? now : Date.parse(snapshot.startedAt) + snapshot.elapsedMs
  const ms = end - Date.parse(attempt.startedAt)
  return (
    <div className="attempt-status">
      {NODE_STATUS_TITLES[attempt.status]}
      {Number.isFinite(ms) && ms >= 0 && <span>，用时 {formatElapsed(ms)}</span>}
    </div>
  )
}

function ThinkingRow({ message, name }: { message: MessageView; name?: string }) {
  return (
    <details className="tool-row thinking-row" data-message-id={message.messageId}>
      <summary>
        <span className="tool-op"><Icon name="idea" /><b>{name && name + ' · '}思考</b></span>
        <span aria-hidden="true">·</span>
        <span className="tool-target">{message.content}</span>
      </summary>
      <div className="tool-body">{message.content}</div>
    </details>
  )
}

export function ProcessLog({ entries, detail, snapshot, active }: {
  entries: (MessageView | ToolCallView)[]
  detail: NodeDetailView
  snapshot: RunSnapshot
  active: boolean
}) {
  const tools = entries.filter((e): e is ToolCallView => 'requestedSeq' in e)
  const first = entries[0]
  const name = snapshot.agents?.find(agent => agent.agentId === first?.agentId)?.name
  if (first && 'messageId' in first && entries.length === 1) {
    return <div className="process-rows"><ThinkingRow message={first} name={name ?? agentRoleTitle(first.role)} /></div>
  }
  const thoughts = entries.length - tools.length
  const counts = new Map<string, number>()
  for (const tool of tools) counts.set(tool.name, (counts.get(tool.name) ?? 0) + 1)
  const label = Array.from(counts, ([name, count]) => toolTitle(name) + (count > 1 ? ' × ' + count : '')).join('、')
  const unusual = tools.some((t) => t.status !== 'ok')
  return (
    <details className="process-log" open={active || unusual}>
      <summary title={label}>
        <span>{name && name + ' · '}{thoughts > 0 && (tools.length ? '思考、' : '思考')}{label}</span>
        <small>{[thoughts && thoughts + ' 条思考', tools.length && tools.length + ' 次操作'].filter(Boolean).join(' · ')}</small>
      </summary>
      <div className="process-rows">
        {entries.map((tool) => 'messageId' in tool ? (
          <ThinkingRow key={tool.messageId} message={tool} />
        ) : (
          <ToolRow key={tool.requestedSeq} tool={tool} approvals={detail.approvals ?? []}
            command={tool.approvalId ? snapshot.commands?.find((c) => c.approvalId === tool.approvalId) : undefined} />
        ))}
      </div>
    </details>
  )
}
