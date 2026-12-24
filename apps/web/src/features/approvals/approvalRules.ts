import type { ApprovalView } from '@se-workflow/contracts'

/**
 * 审批归属与有效性校验（前后端一致）：
 * - run 页：只允许 pending 且 approval.runId === 当前 runId 的请求；
 *   init 审批可能没有 runId，仅当它绑定到当前 run 的工作区时允许（Git 初始化）。
 * - 历史页：任何审批都只读，不提供提交。
 * - 首页：仅处理没有 runId 的 init 审批；运行内审批只给出「前往运行」入口。
 */

export function isPendingApproval(approval: ApprovalView): boolean {
  return approval?.state === 'pending'
}

/** 审批是否属于当前运行上下文（run 内审批按 runId；无 runId 的 init 审批按工作区）。 */
export function belongsToRunContext(
  approval: ApprovalView,
  runId: string,
  workspaceId?: string | null,
): boolean {
  if (!approval) return false
  if (approval.runId) return approval.runId === runId
  if (approval.kind !== 'init') return false
  if (!workspaceId || !approval.workspaceId) return false
  return approval.workspaceId === workspaceId
}

export function isApprovableForRun(
  approval: ApprovalView,
  runId: string,
  workspaceId?: string | null,
): boolean {
  return approval?.state === 'pending' && belongsToRunContext(approval, runId, workspaceId)
}

/** 首页只处理无 runId 的 Git 初始化审批。 */
export function isApprovableOnHome(approval: ApprovalView): boolean {
  return approval?.state === 'pending' && approval.kind === 'init' && !approval.runId
}

export function isRunLinkedApproval(approval: ApprovalView): boolean {
  return approval?.state === 'pending' && Boolean(approval.runId)
}

/** 待批队列顺序：按创建时间先到先办；已处理记录按处理/创建时间倒序。 */
export function sortApprovals(approvals: ApprovalView[]): ApprovalView[] {
  const pending = approvals
    .filter((a) => a.state === 'pending')
    .slice()
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const others = approvals
    .filter((a) => a.state !== 'pending')
    .slice()
    .sort((a, b) => (b.resolvedAt ?? b.createdAt).localeCompare(a.resolvedAt ?? a.createdAt))
  return [...pending, ...others]
}

export function approvalDecisionLabel(decision: string | null | undefined): string {
  switch (decision) {
    case 'once':
      return '批准一次'
    case 'deny':
      return '拒绝'
    case 'all_for_run':
      return '本次全部批准'
    case 'auto':
      return '按本次运行策略自动放行'
    default:
      return '—'
  }
}

export function dedupeApprovals(...lists: Array<ApprovalView[] | undefined | null>): ApprovalView[] {
  const map = new Map<string, ApprovalView>()
  for (const list of lists) {
    for (const approval of list ?? []) {
      if (approval && approval.approvalId) map.set(approval.approvalId, approval)
    }
  }
  return Array.from(map.values())
}

/**
 * 合并 `GET /approvals?runId=` 的 pending 原始命令：
 * - 仅当接口行仍为 pending 且属于当前运行上下文时，按 approvalId 覆盖快照中的脱敏 command；
 * - resolved / denied / stale / consumed 行一律不覆盖（历史与已处理只使用快照中的脱敏文本）；
 * - 接口返回但快照尚未包含的 pending 行（属于当前运行上下文）追加到队列。
 */
export function overlayPendingCommands(
  base: ApprovalView[],
  live: ApprovalView[] | undefined | null,
  runId: string,
  workspaceId?: string | null,
): ApprovalView[] {
  const livePending = new Map<string, ApprovalView>()
  for (const approval of live ?? []) {
    if (!approval || approval.state !== 'pending') continue
    if (!belongsToRunContext(approval, runId, workspaceId)) continue
    livePending.set(approval.approvalId, approval)
  }
  const seen = new Set<string>()
  const out: ApprovalView[] = []
  for (const approval of base) {
    seen.add(approval.approvalId)
    const raw = livePending.get(approval.approvalId)
    if (raw && approval.state === 'pending') {
      out.push({ ...approval, command: raw.command })
    } else {
      out.push(approval)
    }
  }
  for (const raw of livePending.values()) {
    if (!seen.has(raw.approvalId)) out.push(raw)
  }
  return out
}
