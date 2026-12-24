import type { ApprovalView, InteractionView, RunSnapshot } from '@se-workflow/contracts'
import { isApprovableForRun } from '../approvals/approvalRules.js'

export interface RunTodoSummary {
  openInteractions: InteractionView[]
  pendingApprovals: ApprovalView[]
  todoCount: number
}

/** 顶栏待办数 = open 业务表单数 + 当前运行有效的 pending 审批数。 */
export function computeRunTodo(snapshot: RunSnapshot, runId: string): RunTodoSummary {
  const openInteractions = (snapshot.interactions ?? [])
    .filter((interaction) => interaction.state === 'open')
    .slice()
    .sort((a, b) => a.openedSeq - b.openedSeq)
  const pendingApprovals = (snapshot.approvals ?? [])
    .filter((approval) => isApprovableForRun(approval, runId, snapshot.workspaceId))
    .slice()
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  return {
    openInteractions,
    pendingApprovals,
    todoCount: openInteractions.length + pendingApprovals.length,
  }
}
