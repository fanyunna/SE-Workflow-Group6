import type { ApprovalView, ToolCallView } from '@se-workflow/contracts'
import { APPROVAL_STATE_TITLES, approvalStateTone } from '../../app/format.js'
import type { Tone } from '../../app/format.js'

export interface ApprovalHint {
  label: string
  tone: Tone
}

/** 为工具调用匹配相关审批状态（同一任务或同一 Agent），用于轨迹页展示“审批状态”。 */
export function approvalHintForTool(tool: ToolCallView, approvals: ApprovalView[]): ApprovalHint | null {
  if (!approvals || approvals.length === 0) return null
  const matched = approvals.filter((approval) => {
    if (tool.approvalId) return approval.approvalId === tool.approvalId
    if (tool.taskId && approval.taskId) return approval.taskId === tool.taskId
    if (approval.taskId && !tool.taskId) return false
    if (approval.agentId && tool.agentId) return approval.agentId === tool.agentId
    return false
  })
  if (matched.length === 0) return null
  const pending = matched.find((a) => a.state === 'pending')
  const latest = pending ?? matched.slice().sort((a, b) => (b.resolvedAt ?? b.createdAt).localeCompare(a.resolvedAt ?? a.createdAt))[0]
  if (!latest) return null
  if (latest.state === 'granted' && latest.decision === 'all_for_run') {
    return { label: '本次全部批准', tone: 'ok' }
  }
  return {
    label: APPROVAL_STATE_TITLES[latest.state] ?? latest.state,
    tone: approvalStateTone(latest.state),
  }
}

export const MESSAGE_KIND_TITLES: Record<string, string> = {
  speech: '公开发言',
  round_summary: '轮次总结',
  execution_summary: '执行总结',
  handoff: '交接',
  analysis: '分析摘要',
  message: '消息',
}

export function messageKindTitle(kind: string): string {
  return MESSAGE_KIND_TITLES[kind] ?? kind
}
