import crypto from 'node:crypto'
import type { ApprovalDecision, ApprovalKind, ApprovalState, ShellPolicy } from '@se-workflow/contracts'

/**
 * Shell / Git 初始化审批状态机（纯函数）。
 *
 * 状态：pending → granted / denied / stale → consumed。
 * - once：只批准当前命令调用一次；deny：拒绝；all_for_run：当前运行开启 allow_all，并把其余仍 pending 的 shell 审批逐个自动批准；
 * - Git 初始化（kind='init'）必须独立一次确认：不参与 allow_all 自动批准，对它点 all_for_run 也只按 once 处理；
 * - granted 不可重复决定（已决定的返回原结果：IDEMPOTENT / RESOLVED）；consumed 不可再决定；
 * - 只有 granted 可被原执行者消费一次（markConsumed），绑定 commandId；可校验审批指纹；
 * - 关闭 allow_all 时：尚未启动的自动批准退回 pending；已启动的自动批准标 stale（进程由 server 停止）；
 * - 重启 / 取消 / 结束：全部 granted 未消费 → stale；pending 保留待重新审批；deny/consumed/stale 保持；策略复位 ask。
 */

/** 审批决定值：用户三种决定 + 自动批准（contracts 的 ApprovalView/approval.resolved 已追加 'auto'）。 */
export type ApprovalDecisionValue = ApprovalDecision | 'auto'

/** 审批记录最小结构；server 的 ApprovalView/数据库行可结构性传入（额外字段经泛型保留）。 */
export interface ApprovalRecord {
  approvalId: string
  kind: ApprovalKind
  runId?: string
  workspaceId?: string
  agentId?: string
  taskId?: string
  taskRevision?: number
  command: string
  cwd: string
  purpose?: string
  timeoutSec?: number
  /** 审批指纹（sha256），由 approvalFingerprint 固化。 */
  fingerprint?: string
  state: ApprovalState
  /** 用户决定（once/deny/all_for_run）或自动批准（'auto'）。 */
  decision?: ApprovalDecisionValue
  /** true 表示非逐条确认的自动批准（all_for_run 的目标与其余待批、allow_all 期间的待批）。 */
  auto?: boolean
  createdAt?: string
  resolvedAt?: string
  reason?: string
  /** 关联的调用/命令 ID（消费后绑定）。 */
  commandId?: string
  consumedAt?: string
  /** 命令是否已启动（撤销 policy 时用于区分退回 pending 还是 stale）。 */
  started?: boolean
  /** stale 原因（重启/策略撤销/进程已启动等）。 */
  staleReason?: string
}

// ── 指纹 ──

export interface ApprovalFingerprintInput {
  /** 原始命令（不做 trim/改写）。 */
  command: string
  /** 规范化后的真实绝对工作目录。 */
  cwd: string
  workspaceId: string
  taskRevision: number
  agentId: string
  /** 受控环境摘要（如 shellEnvDigest(buildShellEnv(...))）；缺省视为空串。 */
  envDigest?: string
}

function assertFingerprintInput(input: ApprovalFingerprintInput): void {
  if (typeof input.command !== 'string' || input.command === '') throw new Error('审批指纹缺少 command')
  if (typeof input.cwd !== 'string' || input.cwd === '') throw new Error('审批指纹缺少 cwd')
  if (typeof input.workspaceId !== 'string' || input.workspaceId === '') throw new Error('审批指纹缺少 workspaceId')
  if (typeof input.agentId !== 'string' || input.agentId === '') throw new Error('审批指纹缺少 agentId')
  if (typeof input.taskRevision !== 'number' || !Number.isFinite(input.taskRevision)) throw new Error('审批指纹的 taskRevision 必须是数字')
}

/**
 * 固化审批指纹：sha256(命令、工作目录、工作区、任务版本、Agent、环境摘要)。
 * 命令内容、目录、工作区、执行环境或任务版本任一改变，指纹即变化，原授权作废。
 */
export function approvalFingerprint(input: ApprovalFingerprintInput): string {
  assertFingerprintInput(input)
  const payload = JSON.stringify([
    input.command,
    input.cwd,
    input.workspaceId,
    input.taskRevision,
    input.agentId,
    input.envDigest ?? '',
  ])
  return crypto.createHash('sha256').update(payload).digest('hex')
}

/** 校验给定指纹是否仍与当前请求一致。 */
export function verifyApprovalFingerprint(fingerprint: string | undefined, input: ApprovalFingerprintInput): boolean {
  if (typeof fingerprint !== 'string' || fingerprint === '') return false
  try {
    return approvalFingerprint(input) === fingerprint
  } catch {
    return false
  }
}

// ── 决定 ──

export type ApprovalDecisionCode = 'APPLIED' | 'IDEMPOTENT' | 'RESOLVED' | 'INVALID'

export interface ApplyApprovalDecisionInput<A extends ApprovalRecord = ApprovalRecord> {
  decision: ApprovalDecision
  /** 当前运行策略；once/deny 不改变策略；all_for_run 置 allow_all（init 除外）。缺省 ask。 */
  policy?: ShellPolicy
  /** 当前其它 pending 审批；all_for_run 时除目标外逐个自动批准（init 跳过、非 pending 跳过）。 */
  pendingApprovals?: readonly A[]
  /** 处置时间（ISO）；缺省当前时间。 */
  now?: string
  reason?: string
}

export interface ApplyApprovalDecisionResult<A extends ApprovalRecord = ApprovalRecord> {
  /** 目标审批的新记录（未变更时返回原记录）。 */
  approval: A
  policy: ShellPolicy
  /** 本次状态发生变化的全部审批 ID（含目标；幂等/已决定时为空）。 */
  affectedApprovalIds: string[]
  /** 本次是否自动批准语义（all_for_run 且生效时为 true；init 被降级为 once 时为 false）。 */
  auto: boolean
  code: ApprovalDecisionCode
  /** 所有从 pending 变 granted 的记录（目标在前，随后逐个自动批准），供 server 逐条落库/发事件。 */
  grantedApprovals: A[]
  /** 自动批准的其它审批（不含目标）。 */
  autoApprovedApprovals: A[]
  errorCode?: 'INVALID_OPTION'
  message?: string
}

const DECISIONS: readonly ApprovalDecision[] = ['once', 'deny', 'all_for_run']

/**
 * 对单个待批审批应用用户决定：
 * - pending + once → granted（decision=once，auto=false，策略不变）；
 * - pending + deny → denied；
 * - pending + all_for_run → 目标 granted(decision=all_for_run, auto=true) + 策略 allow_all；
 *   其余 pending shell 审批逐个 granted(auto=true, decision='auto')；init 审批不自动批准；
 * - 目标为 init 且选择 all_for_run：降级为 once（不开启 allow_all），auto=false；
 * - 非 pending：不改变任何状态；与已记录决定一致的返回 IDEMPOTENT，否则 RESOLVED（均返回原结果、policy 保持传入值）。
 */
export function applyApprovalDecision<A extends ApprovalRecord>(
  approval: A,
  input: ApplyApprovalDecisionInput<A>,
): ApplyApprovalDecisionResult<A> {
  const currentPolicy: ShellPolicy = input.policy ?? 'ask'
  const now = input.now ?? new Date().toISOString()
  const decision = input.decision
  const empty = (code: ApprovalDecisionCode, policy: ShellPolicy, extra: Partial<ApplyApprovalDecisionResult<A>> = {}): ApplyApprovalDecisionResult<A> => ({
    approval: { ...approval } as A,
    policy,
    affectedApprovalIds: [],
    auto: approval.auto === true,
    code,
    grantedApprovals: [],
    autoApprovedApprovals: [],
    ...extra,
  })

  if (!DECISIONS.includes(decision)) {
    return {
      approval: { ...approval } as A,
      policy: currentPolicy,
      affectedApprovalIds: [],
      auto: false,
      code: 'INVALID',
      grantedApprovals: [],
      autoApprovedApprovals: [],
      errorCode: 'INVALID_OPTION',
      message: `未知的审批决定：${String(decision)}`,
    }
  }

  if (approval.state !== 'pending') {
    // 已决定 / 已消费：不重复决定，返回原结果
    if (approval.state === 'granted' && approval.decision === decision) {
      return { ...empty('IDEMPOTENT', currentPolicy), approval: { ...approval } as A }
    }
    if (approval.state === 'denied' && decision === 'deny') {
      return { ...empty('IDEMPOTENT', currentPolicy), approval: { ...approval } as A }
    }
    return { ...empty('RESOLVED', currentPolicy), approval: { ...approval } as A }
  }

  // init 必须独立一次确认：all_for_run 降级为 once
  const effectiveDecision: ApprovalDecision = approval.kind === 'init' && decision === 'all_for_run' ? 'once' : decision

  if (effectiveDecision === 'deny') {
    const next = { ...approval, state: 'denied' as const, decision: 'deny' as const, auto: false, resolvedAt: now } as A
    if (input.reason !== undefined) next.reason = input.reason
    return {
      approval: next,
      policy: currentPolicy,
      affectedApprovalIds: [approval.approvalId],
      auto: false,
      code: 'APPLIED',
      grantedApprovals: [],
      autoApprovedApprovals: [],
    }
  }

  if (effectiveDecision === 'once') {
    const next = {
      ...approval,
      state: 'granted' as const,
      decision: 'once' as const,
      auto: false,
      resolvedAt: now,
    } as A
    if (input.reason !== undefined) next.reason = input.reason
    return {
      approval: next,
      policy: currentPolicy,
      affectedApprovalIds: [approval.approvalId],
      auto: false,
      code: 'APPLIED',
      grantedApprovals: [next],
      autoApprovedApprovals: [],
    }
  }

  // all_for_run（shell）：目标（用户显式决定 all_for_run）+ 其余 pending shell 逐个自动批准（decision='auto'）
  const target = {
    ...approval,
    state: 'granted' as const,
    decision: 'all_for_run' as const,
    auto: true,
    resolvedAt: now,
  } as A
  if (input.reason !== undefined) target.reason = input.reason
  const autoApproved: A[] = []
  const seen = new Set<string>([approval.approvalId])
  for (const other of input.pendingApprovals ?? []) {
    if (!other || typeof other.approvalId !== 'string' || seen.has(other.approvalId)) continue
    seen.add(other.approvalId)
    if (other.state !== 'pending' || other.kind === 'init') continue
    const granted = {
      ...other,
      state: 'granted' as const,
      decision: 'auto' as const,
      auto: true,
      resolvedAt: now,
    } as A
    if (input.reason !== undefined) granted.reason = input.reason
    autoApproved.push(granted)
  }
  const grantedApprovals = [target, ...autoApproved]
  return {
    approval: target,
    policy: 'allow_all',
    affectedApprovalIds: grantedApprovals.map((item) => item.approvalId),
    auto: true,
    code: 'APPLIED',
    grantedApprovals,
    autoApprovedApprovals: autoApproved,
  }
}

// ── 运行级策略切换 ──

export interface GrantPolicyChangeOptions {
  now?: string
  reason?: string
}

export interface GrantPolicyChangeResult<A extends ApprovalRecord = ApprovalRecord> {
  policy: 'allow_all'
  /** 与输入同序的记录（已授予的替换为新记录，其余保持原记录）。 */
  approvals: A[]
  /** 本次由 pending 自动授予的审批（逐个）。 */
  grantedApprovals: A[]
  affectedApprovalIds: string[]
  /** 未变更的审批（init 待批 / 非 pending）。 */
  skippedApprovalIds: string[]
}

/**
 * 开启 allow_all：把仍 pending 的 shell 审批逐个自动批准（granted、auto=true、decision='auto'）。
 * kind='init' 的待批审批不自动批准（保持 pending）；非 pending 记录不变。
 */
export function grantPolicyChange<A extends ApprovalRecord>(
  approvals: readonly A[],
  policy: 'allow_all',
  opts: GrantPolicyChangeOptions = {},
): GrantPolicyChangeResult<A> {
  if (policy !== 'allow_all') throw new Error('grantPolicyChange 仅支持 allow_all 策略')
  const now = opts.now ?? new Date().toISOString()
  const out: A[] = []
  const grantedApprovals: A[] = []
  const affectedApprovalIds: string[] = []
  const skippedApprovalIds: string[] = []
  for (const approval of approvals) {
    if (approval.state === 'pending' && approval.kind !== 'init') {
      const next = {
        ...approval,
        state: 'granted' as const,
        decision: 'auto' as const,
        auto: true,
        resolvedAt: now,
      } as A
      if (opts.reason !== undefined) next.reason = opts.reason
      out.push(next)
      grantedApprovals.push(next)
      affectedApprovalIds.push(approval.approvalId)
    } else {
      out.push(approval)
      skippedApprovalIds.push(approval.approvalId)
    }
  }
  return { policy: 'allow_all', approvals: out, grantedApprovals, affectedApprovalIds, skippedApprovalIds }
}

export interface RevokePolicyChangeOptions {
  now?: string
  reason?: string
}

export interface RevokePolicyChangeResult<A extends ApprovalRecord = ApprovalRecord> {
  policy: 'ask'
  approvals: A[]
  /** 退回 pending 等待逐条重新审批的审批（尚未启动的自动批准）。 */
  pendingApprovals: A[]
  /** 已启动/已绑定命令、无法退回待审的自动批准 → stale（进程由 server 单独停止）。 */
  staleApprovals: A[]
  revertedApprovalIds: string[]
  staleApprovalIds: string[]
  affectedApprovalIds: string[]
  /** 未变更的审批（once 批准、已消费、已拒绝、stale、非 auto 等）。 */
  skippedApprovalIds: string[]
}

/**
 * 关闭 allow_all：把仍 granted 且 auto=true 的自动批准撤销——
 * - 尚未启动（无 commandId/started/consumedAt）→ 退回 pending（清空 decision/auto，等待重新逐条审批）；
 * - 已启动（started=true 或带 commandId/consumedAt）→ 标记 stale（不能复活，进程由 server 停止）；
 * - 非 auto（once 批准）与已消费/已拒绝/已 stale 的记录不变。
 */
export function revokePolicyChange<A extends ApprovalRecord>(
  approvals: readonly A[],
  policy: 'ask',
  opts: RevokePolicyChangeOptions = {},
): RevokePolicyChangeResult<A> {
  if (policy !== 'ask') throw new Error('revokePolicyChange 仅支持 ask 策略')
  const now = opts.now ?? new Date().toISOString()
  const out: A[] = []
  const pendingApprovals: A[] = []
  const staleApprovals: A[] = []
  const revertedApprovalIds: string[] = []
  const staleApprovalIds: string[] = []
  const affectedApprovalIds: string[] = []
  const skippedApprovalIds: string[] = []
  for (const approval of approvals) {
    if (approval.state === 'granted' && approval.auto === true) {
      const started = approval.started === true || approval.commandId !== undefined || approval.consumedAt !== undefined
      if (started) {
        const next = {
          ...approval,
          state: 'stale' as const,
          staleReason: 'policy_revoked_after_start',
          resolvedAt: now,
        } as A
        if (opts.reason !== undefined) next.reason = opts.reason
        out.push(next)
        staleApprovals.push(next)
        staleApprovalIds.push(approval.approvalId)
        affectedApprovalIds.push(approval.approvalId)
      } else {
        const next = {
          ...approval,
          state: 'pending' as const,
          decision: undefined,
          auto: false,
          resolvedAt: undefined,
          reason: undefined,
        } as A
        out.push(next)
        pendingApprovals.push(next)
        revertedApprovalIds.push(approval.approvalId)
        affectedApprovalIds.push(approval.approvalId)
      }
      continue
    }
    out.push(approval)
    skippedApprovalIds.push(approval.approvalId)
  }
  return {
    policy: 'ask',
    approvals: out,
    pendingApprovals,
    staleApprovals,
    revertedApprovalIds,
    staleApprovalIds,
    affectedApprovalIds,
    skippedApprovalIds,
  }
}

// ── 消费 ──

export interface MarkConsumedInput {
  /** 本次调用/命令 ID；审批消费后与该 ID 绑定。 */
  commandId: string
  now?: string
  /** 可选：执行前复核指纹；与审批记录的 fingerprint 不一致则拒绝消费。 */
  fingerprint?: string
}

export type MarkConsumedErrorCode = 'APPROVAL_NOT_GRANTED'

export type MarkConsumedReason = 'NOT_GRANTED' | 'ALREADY_CONSUMED' | 'FINGERPRINT_MISMATCH' | 'INVALID_INPUT'

export type MarkConsumedResult<A extends ApprovalRecord = ApprovalRecord> =
  | { ok: true; approval: A; commandId: string }
  | { ok: false; errorCode: MarkConsumedErrorCode; reason: MarkConsumedReason; message: string }

/**
 * 消费审批：只有 granted 可消费一次。成功后 state=consumed、绑定 commandId 与 consumedAt；
 * 重复消费、对 pending/denied/stale 消费、缺少 commandId 或指纹不匹配均返回 APPROVAL_NOT_GRANTED。
 * 注意：`APPROVAL_NOT_GRANTED` 是交互层错误码，不在 contracts 的 ERROR_CODES 中；server 映射为 ToolResult.errorCode 字符串即可。
 */
export function markConsumed<A extends ApprovalRecord>(approval: A, input: MarkConsumedInput): MarkConsumedResult<A> {
  if (typeof input.commandId !== 'string' || input.commandId.trim() === '') {
    return { ok: false, errorCode: 'APPROVAL_NOT_GRANTED', reason: 'INVALID_INPUT', message: '消费审批必须提供非空 commandId' }
  }
  if (approval.state === 'consumed') {
    return {
      ok: false,
      errorCode: 'APPROVAL_NOT_GRANTED',
      reason: 'ALREADY_CONSUMED',
      message: `审批 ${approval.approvalId} 已被消费，不能再次使用`,
    }
  }
  if (approval.state !== 'granted') {
    return {
      ok: false,
      errorCode: 'APPROVAL_NOT_GRANTED',
      reason: 'NOT_GRANTED',
      message: `审批 ${approval.approvalId} 当前状态为 ${approval.state}，只有 granted 才能被消费`,
    }
  }
  if (input.fingerprint !== undefined && approval.fingerprint !== undefined && input.fingerprint !== approval.fingerprint) {
    return {
      ok: false,
      errorCode: 'APPROVAL_NOT_GRANTED',
      reason: 'FINGERPRINT_MISMATCH',
      message: '命令、目录、工作区、环境或任务版本已变化，原授权作废，请重新申请审批',
    }
  }
  const now = input.now ?? new Date().toISOString()
  const next = {
    ...approval,
    state: 'consumed' as const,
    commandId: input.commandId,
    consumedAt: now,
    started: true,
    decision: approval.decision ?? ('once' as const),
  } as A
  return { ok: true, approval: next, commandId: input.commandId }
}

// ── 重启 / 取消 / 结束清理 ──

export interface StaleApprovalsOptions {
  now?: string
  reason?: string
}

export interface StaleApprovalsOnRestartResult<A extends ApprovalRecord = ApprovalRecord> {
  /** 策略复位为 ask（allow_all 仅当前运行有效）。 */
  policy: 'ask'
  approvals: A[]
  /** 由 granted 未消费转为 stale 的审批。 */
  staledApprovals: A[]
  staledApprovalIds: string[]
  /** 保持 pending 的审批（未启动请求，等待重新逐条审批）。 */
  pendingApprovalIds: string[]
  /** 其它未变化的审批（denied / consumed / 已 stale）。 */
  keptApprovalIds: string[]
  affectedApprovalIds: string[]
}

/**
 * 重启 / 取消 / 结束时的审批清理：
 * - granted 且未消费 → stale（不可复活，需重新审批）；
 * - pending → 保持 pending（未启动请求重新审批）；
 * - denied / consumed / 已 stale → 保持；
 * - 运行策略复位为 ask。
 */
export function staleApprovalsOnRestart<A extends ApprovalRecord>(
  approvals: readonly A[],
  opts: StaleApprovalsOptions = {},
): StaleApprovalsOnRestartResult<A> {
  const now = opts.now ?? new Date().toISOString()
  const out: A[] = []
  const staledApprovals: A[] = []
  const staledApprovalIds: string[] = []
  const pendingApprovalIds: string[] = []
  const keptApprovalIds: string[] = []
  for (const approval of approvals) {
    if (approval.state === 'granted') {
      const next = {
        ...approval,
        state: 'stale' as const,
        staleReason: 'restart_or_stop',
        resolvedAt: now,
      } as A
      if (opts.reason !== undefined) next.reason = opts.reason
      out.push(next)
      staledApprovals.push(next)
      staledApprovalIds.push(approval.approvalId)
    } else {
      out.push(approval)
      if (approval.state === 'pending') pendingApprovalIds.push(approval.approvalId)
      else keptApprovalIds.push(approval.approvalId)
    }
  }
  return {
    policy: 'ask',
    approvals: out,
    staledApprovals,
    staledApprovalIds,
    pendingApprovalIds,
    keptApprovalIds,
    affectedApprovalIds: staledApprovalIds,
  }
}
