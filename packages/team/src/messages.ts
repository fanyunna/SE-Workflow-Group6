import {
  TASK_MESSAGE_KINDS,
  type TaskMessageKind,
  type TaskStatus,
} from '@se-workflow/contracts'

/**
 * 任务信箱与双向消息协议的纯逻辑：
 * - inboxSeq 单调分配与排序；
 * - 消息路由校验（orchestrator↔worker、kind/方向/负责人/当前 revision/任务状态）；
 * - 冻结判定（requiresReply 的 question/blocked 冻结相关任务）；
 * - 消息对任务状态的影响（纯函数，返回新状态，不写库）。
 */

// ── 信箱序号与排序 ──

/** 下一个 inboxSeq：现有序号最大值 + 1（空为 1）；忽略非法值，不修改输入。 */
export function nextInboxSeq(existingSeqs: readonly number[]): number {
  let max = 0
  for (const seq of existingSeqs) {
    if (typeof seq === 'number' && Number.isFinite(seq) && seq > max) max = Math.floor(seq)
  }
  return max + 1
}

export interface InboxOrderable {
  inboxSeq: number
  messageId?: string
  createdAt?: string
}

/** 按 inboxSeq 升序比较；相同 seq 时以 messageId / createdAt 稳定排序。 */
export function compareInboxMessages(a: InboxOrderable, b: InboxOrderable): number {
  if (a.inboxSeq !== b.inboxSeq) return a.inboxSeq - b.inboxSeq
  const am = a.messageId ?? ''
  const bm = b.messageId ?? ''
  if (am !== bm) return am < bm ? -1 : 1
  const ac = a.createdAt ?? ''
  const bc = b.createdAt ?? ''
  if (ac !== bc) return ac < bc ? -1 : 1
  return 0
}

/** 返回按 inboxSeq 排序的新数组（不修改输入）。 */
export function sortInboxMessages<T extends InboxOrderable>(messages: readonly T[]): T[] {
  return [...messages].sort(compareInboxMessages)
}

// ── 消息路由校验 ──

export interface AgentIdentity {
  agentId: string
  /** contracts 的 AgentRole 值；`orchestrator` 为编排器，其余视为执行/子 Agent。 */
  role: string
  name?: string
}

/** 支持数组形式（推荐）或 `{ [agentId]: { role } | role }` 映射形式。 */
export type AgentIdentityList =
  | readonly AgentIdentity[]
  | Readonly<Record<string, { role?: string } | string>>

/** 消息关联的任务快照（发送时引用的 revision 必须为当前 revision）。 */
export interface TaskMessageTask {
  taskId: string
  revision: number
  ownerAgentId: string
  status?: TaskStatus
  /** 是否处于 requiresReply 冻结中（needs_clarification）。 */
  frozen?: boolean
}

/** 发送通道：用于强制 ack 走 ack_assignment、handoff/report_blocked 走对应工具。 */
export type MessageVia = 'send_message' | 'ack_assignment' | 'handoff' | 'report_blocked'

export interface MessageTransitionInput {
  sender: string
  recipient: string
  kind: TaskMessageKind | string
  /** 关联任务；ack/handoff/stopped/assign/revise 必填。 */
  task?: TaskMessageTask | null
  agents: AgentIdentityList
  /** 任务在数据库中的当前 revision；提供时要求 task.revision 与之相等（旧 revision 拒绝）。 */
  currentTaskRevision?: number
  /** 发送通道（可选）；`send_message` 不允许发送 ack，`ack_assignment` 只能发送 ack 等。 */
  via?: MessageVia
}

export type MessageTransitionErrorCode = 'FORBIDDEN_RECIPIENT' | 'STALE_TASK' | 'INVALID_MESSAGE_KIND'

export type ValidateMessageTransitionResult =
  | { ok: true }
  | { ok: false; errorCode: MessageTransitionErrorCode; message: string }

/** 必须关联任务的消息类型。 */
const TASK_REQUIRED_KINDS: ReadonlySet<string> = new Set(['assign', 'revise', 'ack', 'handoff', 'stopped'])

/** 仅任务负责人可发送的消息类型（需关联任务时校验 sender === task.ownerAgentId）。 */
const OWNER_ONLY_KINDS: ReadonlySet<string> = new Set(['ack', 'handoff', 'stopped', 'blocked', 'progress'])

/** 编排器 → 执行者 允许的消息类型。 */
const ORCHESTRATOR_TO_WORKER: ReadonlySet<string> = new Set(['assign', 'revise', 'question', 'answer', 'stop'])

/** 执行者 → 编排器 允许的消息类型。 */
const WORKER_TO_ORCHESTRATOR: ReadonlySet<string> = new Set(['ack', 'question', 'answer', 'blocked', 'progress', 'handoff', 'stopped'])

const CLOSED_STATUSES: ReadonlySet<TaskStatus> = new Set(['done', 'failed', 'cancelled'])

function normalizeAgents(agents: AgentIdentityList | undefined): Map<string, string> {
  const map = new Map<string, string>()
  if (!agents) return map
  if (Array.isArray(agents)) {
    for (const agent of agents as readonly AgentIdentity[]) {
      if (agent && typeof agent.agentId === 'string' && agent.agentId !== '') {
        map.set(agent.agentId, typeof agent.role === 'string' ? agent.role : '')
      }
    }
    return map
  }
  for (const [agentId, value] of Object.entries(agents as Readonly<Record<string, { role?: string } | string>>)) {
    if (typeof value === 'string') map.set(agentId, value)
    else if (value && typeof value.role === 'string') map.set(agentId, value.role)
  }
  return map
}

function fail(errorCode: MessageTransitionErrorCode, message: string): ValidateMessageTransitionResult {
  return { ok: false, errorCode, message }
}

/**
 * 校验一条任务消息是否允许发送：
 * - 发送者/接收者存在且不同；只允许 orchestrator ↔ worker（worker 不能发给 worker，编排器不能发给自己）；
 * - assign/revise/stop 仅编排器；ack/handoff/stopped 等仅执行者发给编排器；ack 必须经 ack_assignment；
 * - ack/handoff/stopped/blocked/progress 必须是任务负责人发出；handoff 不能用于已终态或冻结中的任务；
 * - 关联任务的 revision 必须等于 currentTaskRevision（旧 revision 拒绝，STALE_TASK）。
 */
export function validateMessageTransition(input: MessageTransitionInput): ValidateMessageTransitionResult {
  const kind = input.kind
  if (typeof kind !== 'string' || !(TASK_MESSAGE_KINDS as readonly string[]).includes(kind)) {
    return fail('INVALID_MESSAGE_KIND', `未知的消息类型：${String(kind)}`)
  }

  const agents = normalizeAgents(input.agents)
  const senderRole = agents.get(input.sender)
  const recipientRole = agents.get(input.recipient)
  if (senderRole === undefined || recipientRole === undefined) {
    return fail('FORBIDDEN_RECIPIENT', '发送者或接收者不在当前运行的角色中，禁止投递')
  }
  if (input.sender === input.recipient) {
    return fail('FORBIDDEN_RECIPIENT', '不能给自己发送任务消息')
  }
  const senderIsOrchestrator = senderRole === 'orchestrator'
  const recipientIsOrchestrator = recipientRole === 'orchestrator'
  if (senderIsOrchestrator === recipientIsOrchestrator) {
    return fail(
      'FORBIDDEN_RECIPIENT',
      senderIsOrchestrator ? '编排器不能向编排器发送任务消息' : '执行者之间不能直接通信，请通过编排器转达',
    )
  }
  const direction: 'orch_to_worker' | 'worker_to_orch' = senderIsOrchestrator ? 'orch_to_worker' : 'worker_to_orch'

  // 发送通道约束：ack 用 ack_assignment；handoff/report_blocked 用各自专用工具
  if (input.via === 'send_message' && kind === 'ack') {
    return fail('INVALID_MESSAGE_KIND', 'ack 消息必须通过 ack_assignment 发送，不能通过 send_message')
  }
  if (input.via === 'ack_assignment' && kind !== 'ack') {
    return fail('INVALID_MESSAGE_KIND', 'ack_assignment 只能发送 ack 消息')
  }
  if (input.via === 'handoff' && kind !== 'handoff') {
    return fail('INVALID_MESSAGE_KIND', 'handoff 工具只能发送 handoff 消息')
  }
  if (input.via === 'report_blocked' && kind !== 'blocked') {
    return fail('INVALID_MESSAGE_KIND', 'report_blocked 工具只能发送 blocked 消息')
  }

  const allowed = direction === 'orch_to_worker' ? ORCHESTRATOR_TO_WORKER : WORKER_TO_ORCHESTRATOR
  if (!allowed.has(kind)) {
    return fail(
      'INVALID_MESSAGE_KIND',
      direction === 'orch_to_worker'
        ? `编排器不能向执行者发送 ${kind} 消息`
        : `执行者不能向编排器发送 ${kind} 消息`,
    )
  }

  const task = input.task ?? null
  if (TASK_REQUIRED_KINDS.has(kind) && !task) {
    return fail('INVALID_MESSAGE_KIND', `${kind} 消息必须关联任务（taskId 与 taskRevision）`)
  }

  if (task) {
    if (input.currentTaskRevision !== undefined && task.revision !== input.currentTaskRevision) {
      return fail(
        'STALE_TASK',
        `任务 ${task.taskId} 的 revision 已过期（消息引用 v${task.revision}，当前 v${input.currentTaskRevision}）`,
      )
    }
    // 负责人校验（任务绑定的 ack/handoff/stopped/blocked/progress）
    if (OWNER_ONLY_KINDS.has(kind) && input.sender !== task.ownerAgentId) {
      return fail('FORBIDDEN_RECIPIENT', `${kind} 消息只能由任务 ${task.taskId} 的负责人发送`)
    }
    const status = task.status
    if (status && CLOSED_STATUSES.has(status)) {
      if (kind === 'stopped') {
        // 终止确认允许在 cancelled 状态到达；done/failed 已无停止语义
        if (status !== 'cancelled') {
          return fail('STALE_TASK', `任务 ${task.taskId} 已结束（${status}），不能确认停止`)
        }
      } else if (kind === 'revise' || kind === 'assign' || kind === 'question' || kind === 'answer') {
        // 允许重新安排/重新派发/澄清问答；不因状态拒绝
      } else if (kind === 'stop') {
        return fail('STALE_TASK', `任务 ${task.taskId} 已结束（${status}），无需停止`)
      } else {
        return fail('STALE_TASK', `任务 ${task.taskId} 已结束（${status}），不能发送 ${kind} 消息`)
      }
    }
    if (kind === 'handoff' && task.frozen) {
      return fail('STALE_TASK', `任务 ${task.taskId} 处于待澄清冻结状态，不能交接`)
    }
  }

  return { ok: true }
}

// ── 冻结判定 ──

/** 消息是否冻结相关任务的新副作用：仅 `requiresReply` 为真的 question / blocked 消息。 */
export function freezeOnMessage(input: { kind: TaskMessageKind | string; requiresReply?: boolean }): boolean {
  if (input.requiresReply !== true) return false
  return input.kind === 'question' || input.kind === 'blocked'
}

// ── 消息对任务状态的影响 ──

export interface TaskStateLike {
  taskId: string
  revision: number
  status: TaskStatus
  ownerAgentId?: string
  /** 已确认的 revision；null/缺省表示尚未确认（status 为 acknowledged/ready/running 时可视为已确认）。 */
  ackRevision?: number | null
  frozen?: boolean
  /** 冻结前状态，用于 answer 解冻回原状态。 */
  frozenFromStatus?: TaskStatus | null
  /** 终止中（stop 已发出、stopped 未确认）。 */
  stopping?: boolean
}

export interface TaskMessageLike {
  kind: TaskMessageKind | string
  requiresReply?: boolean
  /** 消息携带的任务版本；非 assign/revise 消息若与当前 revision 不符则视为过期，不改变状态。 */
  taskRevision?: number
  from?: string
  to?: string
}

export interface TaskStateUpdate {
  taskId: string
  revision: number
  status: TaskStatus
  ackRevision: number | null
  frozen: boolean
  frozenFromStatus: TaskStatus | null
  stopping: boolean
  /** 是否有字段变化（server 可据此决定是否写 task.changed 事件）。 */
  changed: boolean
  /** 是否因旧 revision 被拒绝（未改变状态）。 */
  stale: boolean
  /** 变更原因（中文/英文稳定标识）。 */
  reason: string
}

const RUNNABLE_FOR_ACK: ReadonlySet<TaskStatus> = new Set(['acknowledged', 'ready', 'running'])
const TERMINAL_TASK: ReadonlySet<TaskStatus> = new Set(['done', 'failed', 'cancelled'])

/**
 * 应用一条消息对任务状态的影响（纯函数，不写库）：
 * - question / blocked 且 requiresReply → status=needs_clarification、frozen=true（记录冻结前状态与确认 revision）；
 * - blocked 且 requiresReply=false → status=blocked（不冻结，但 answer 可解冻）；
 * - answer → 解冻回冻结前状态；原状态为 running 或缺失时回 ready（已确认）/offered（未确认）；
 * - ack → status=acknowledged、ackRevision=当前 revision（旧 revision 拒绝）；
 * - revise → revision 递增（或采用消息给出的更大 revision）、status=offered、清空旧确认与冻结；
 * - assign → status=offered、清空旧确认与冻结（revision 不递减）；
 * - stop → status=cancelled、stopping=true（终止中）；stopped → status=cancelled、stopping=false；
 * - handoff → status=done；progress → 不改变状态；
 * - 旧 revision（非 assign/revise 的 taskRevision 不等于当前 revision）→ stale=true、不改变状态；
 * - 终态任务忽略除 stopped 确认外的消息；stopped 允许在 cancelled 状态确认。
 */
export function applyMessageToTask(
  task: TaskStateLike,
  msg: TaskMessageLike,
  current?: Partial<TaskStateLike>,
): TaskStateUpdate {
  const effective: TaskStateLike = { ...task, ...(current ?? {}) }
  const base = {
    revision: effective.revision,
    status: effective.status,
    ackRevision: effective.ackRevision ?? null,
    frozen: effective.frozen === true,
    frozenFromStatus: effective.frozenFromStatus ?? null,
    stopping: effective.stopping === true,
  }
  const make = (
    partial: Partial<typeof base>,
    reason: string,
    stale = false,
  ): TaskStateUpdate => {
    const next = { ...base, ...partial }
    const changed =
      next.revision !== base.revision ||
      next.status !== base.status ||
      next.ackRevision !== base.ackRevision ||
      next.frozen !== base.frozen ||
      next.frozenFromStatus !== base.frozenFromStatus ||
      next.stopping !== base.stopping
    return { taskId: effective.taskId, ...next, changed, stale, reason }
  }
  const terminal = TERMINAL_TASK.has(base.status)
  const kind = msg.kind

  // 旧 revision 拒绝（assign/revise 自身负责递增/设置版本）
  if (kind !== 'assign' && kind !== 'revise' && msg.taskRevision !== undefined && msg.taskRevision !== effective.revision) {
    return make({}, 'stale_revision', true)
  }

  if (kind === 'assign') {
    let revision = effective.revision
    if (msg.taskRevision !== undefined) {
      if (msg.taskRevision < effective.revision) return make({}, 'stale_revision', true)
      revision = Math.max(revision, msg.taskRevision)
    }
    return make({ revision, status: 'offered', ackRevision: null, frozen: false, frozenFromStatus: null, stopping: false }, 'assigned')
  }

  if (kind === 'revise') {
    const revision = msg.taskRevision !== undefined && msg.taskRevision > effective.revision ? msg.taskRevision : effective.revision + 1
    return make({ revision, status: 'offered', ackRevision: null, frozen: false, frozenFromStatus: null, stopping: false }, 'revised')
  }

  if (kind === 'ack') {
    if (terminal) return make({}, 'terminal')
    const newAck = effective.revision
    if (base.frozen || base.status === 'needs_clarification') {
      // 冻结期间确认版本：记录确认但不解除冻结（仍需 answer）
      return make({ ackRevision: newAck }, 'acknowledged_while_frozen')
    }
    return make({ status: 'acknowledged', ackRevision: newAck, frozen: false, frozenFromStatus: null }, 'acknowledged')
  }

  if (kind === 'question' || kind === 'blocked') {
    if (terminal) return make({}, 'terminal')
    const requiresReply = msg.requiresReply === true
    if (freezeOnMessage({ kind, requiresReply })) {
      const ackedNow =
        effective.ackRevision ?? (RUNNABLE_FOR_ACK.has(base.status) || base.frozenFromStatus === 'running' ? effective.revision : null)
      const prev =
        base.status !== 'needs_clarification' && base.status !== 'blocked'
          ? base.status
          : base.frozenFromStatus
      return make(
        {
          status: 'needs_clarification',
          frozen: true,
          frozenFromStatus: prev ?? null,
          ackRevision: ackedNow,
        },
        'frozen',
      )
    }
    if (kind === 'blocked') {
      if (base.frozen || base.status === 'needs_clarification') {
        return make({}, 'blocked_while_frozen')
      }
      const ackedNow = effective.ackRevision ?? (RUNNABLE_FOR_ACK.has(base.status) ? effective.revision : null)
      const prev = base.status !== 'blocked' ? base.status : base.frozenFromStatus
      return make(
        {
          status: 'blocked',
          frozen: false,
          frozenFromStatus: prev ?? null,
          ackRevision: ackedNow,
        },
        'blocked',
      )
    }
    // question 且不需要回复：仅通知，不冻结
    return make({}, 'no_freeze')
  }

  if (kind === 'answer') {
    if (terminal) return make({}, 'terminal')
    if (!base.frozen && base.status !== 'needs_clarification' && base.status !== 'blocked') {
      return make({}, 'no_freeze')
    }
    const prev = base.frozenFromStatus
    const acked =
      base.ackRevision !== null
        ? base.ackRevision === effective.revision
        : ['acknowledged', 'ready', 'running'].includes(base.status) ||
          prev === 'running' ||
          prev === 'acknowledged' ||
          prev === 'ready'
    let target: TaskStatus
    if (prev === 'offered' || prev === 'planned') {
      // 冻结前尚未确认：期间若已 ack（ack 不解除冻结）则解冻后直接 ready，否则维持原待确认状态
      target = acked ? 'ready' : prev
    } else if (prev && !['needs_clarification', 'blocked', 'running', 'done', 'failed', 'cancelled'].includes(prev)) {
      target = prev
    } else if (acked) {
      target = 'ready'
    } else {
      target = 'offered'
    }
    return make(
      {
        status: target,
        frozen: false,
        frozenFromStatus: null,
        ackRevision: base.ackRevision ?? (acked ? effective.revision : null),
      },
      'unfrozen',
    )
  }

  if (kind === 'progress') {
    if (terminal) return make({}, 'terminal')
    return make({}, 'progress')
  }

  if (kind === 'handoff') {
    if (terminal) return make({}, 'terminal')
    return make({ status: 'done', frozen: false, frozenFromStatus: null, stopping: false }, 'handed_off')
  }

  if (kind === 'stop') {
    if (terminal) return make({}, 'terminal')
    return make({ status: 'cancelled', stopping: true, frozen: false, frozenFromStatus: null }, 'stopping')
  }

  if (kind === 'stopped') {
    if (base.status === 'done' || base.status === 'failed') return make({}, 'terminal')
    return make({ status: 'cancelled', stopping: false, frozen: false, frozenFromStatus: null }, 'stopped')
  }

  return make({}, 'unknown_kind')
}
