import { useEffect, useState } from 'react'
import type { AttemptView, NodeDetailView, RunSnapshot, ToolCallView } from '@se-workflow/contracts'
import { formatElapsed, NODE_STATUS_TITLES, toolTitle } from '../../app/format.js'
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

export function ProcessLog({ tools, detail, snapshot, active }: {
  tools: ToolCallView[]
  detail: NodeDetailView
  snapshot: RunSnapshot
  active: boolean
}) {
  const counts = new Map<string, number>()
  for (const tool of tools) counts.set(tool.name, (counts.get(tool.name) ?? 0) + 1)
  const label = Array.from(counts, ([name, count]) => toolTitle(name) + (count > 1 ? ' × ' + count : '')).join('、')
  const unusual = tools.some((t) => t.status !== 'ok')
  const name = snapshot.agents?.find((agent) => agent.agentId === tools[0]?.agentId)?.name
  return (
    <details className="process-log" open={active || unusual}>
      <summary title={label}>
        <span>{name && name + ' · '}{label}</span>
        <small>{tools.length} 次操作</small>
      </summary>
      <div className="process-rows">
        {tools.map((tool) => (
          <ToolRow key={tool.requestedSeq} tool={tool} approvals={detail.approvals ?? []}
            command={tool.approvalId ? snapshot.commands?.find((c) => c.approvalId === tool.approvalId) : undefined} />
        ))}
      </div>
    </details>
  )
}
