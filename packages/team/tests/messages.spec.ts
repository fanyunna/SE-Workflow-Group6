import { describe, expect, it } from 'vitest'
import type { TaskStatus } from '@se-workflow/contracts'
import {
  applyMessageToTask,
  compareInboxMessages,
  freezeOnMessage,
  nextInboxSeq,
  sortInboxMessages,
  validateMessageTransition,
  type AgentIdentity,
  type MessageTransitionInput,
  type TaskMessageTask,
  type TaskStateLike,
} from '@se-workflow/team'

const agents: AgentIdentity[] = [
  { agentId: 'orchestrator', role: 'orchestrator', name: '编排器' },
  { agentId: 'worker-ui', role: 'executor', name: 'UI 执行者' },
  { agentId: 'worker-api', role: 'executor', name: 'API 执行者' },
]

const ORCH = 'orchestrator'
const A = 'worker-ui'
const B = 'worker-api'

function msg(overrides: Partial<MessageTransitionInput> & { sender: string; recipient: string; kind: string }): MessageTransitionInput {
  return { agents, ...overrides }
}

function task(overrides: Partial<TaskMessageTask> = {}): TaskMessageTask {
  return { taskId: 'T-01', revision: 1, ownerAgentId: A, status: 'running', ...overrides }
}

function errOf(result: ReturnType<typeof validateMessageTransition>): string | undefined {
  return result.ok ? undefined : result.errorCode
}

describe('信箱序号与排序', () => {
  it('nextInboxSeq 单调递增：空为 1、取最大+1、忽略非法值', () => {
    expect(nextInboxSeq([])).toBe(1)
    expect(nextInboxSeq([1])).toBe(2)
    expect(nextInboxSeq([1, 2, 3])).toBe(4)
    expect(nextInboxSeq([5, 2, 9])).toBe(10)
    expect(nextInboxSeq([3, 3])).toBe(4)
    expect(nextInboxSeq([Number.NaN, -5, 0])).toBe(1)
    // 连续分配严格单调
    const seqs: number[] = []
    for (let i = 0; i < 5; i++) seqs.push(nextInboxSeq(seqs))
    expect(seqs).toEqual([1, 2, 3, 4, 5])
  })

  it('sortInboxMessages 按 inboxSeq 排序、稳定且不修改输入', () => {
    const input = [
      { messageId: 'M-3', inboxSeq: 3 },
      { messageId: 'M-1', inboxSeq: 1 },
      { messageId: 'M-2b', inboxSeq: 2 },
      { messageId: 'M-2a', inboxSeq: 2 },
    ]
    const sorted = sortInboxMessages(input)
    expect(sorted.map((m) => m.messageId)).toEqual(['M-1', 'M-2a', 'M-2b', 'M-3'])
    expect(input.map((m) => m.messageId)).toEqual(['M-3', 'M-1', 'M-2b', 'M-2a'])
    expect(compareInboxMessages({ inboxSeq: 1 }, { inboxSeq: 2 })).toBeLessThan(0)
    expect(compareInboxMessages({ inboxSeq: 2, messageId: 'a' }, { inboxSeq: 2, messageId: 'b' })).toBeLessThan(0)
    expect(sortInboxMessages([])).toEqual([])
  })
})

describe('validateMessageTransition：路由与方向', () => {
  it('orchestrator→worker：assign/revise/question/answer/stop 允许', () => {
    for (const kind of ['assign', 'revise', 'question', 'answer', 'stop']) {
      const t = task({ status: 'running' })
      const res = validateMessageTransition(msg({ sender: ORCH, recipient: A, kind, task: t, currentTaskRevision: 1 }))
      expect(res.ok, kind).toBe(true)
    }
  })

  it('worker→orchestrator：ack/question/answer/blocked/progress/handoff/stopped 允许', () => {
    const cases: Array<{ kind: string; task?: TaskMessageTask; via?: MessageTransitionInput['via'] }> = [
      { kind: 'ack', task: task(), via: 'ack_assignment' },
      { kind: 'question', task: task() },
      { kind: 'answer', task: task() },
      { kind: 'blocked', task: task() },
      { kind: 'progress', task: task() },
      { kind: 'handoff', task: task(), via: 'handoff' },
      { kind: 'stopped', task: task({ status: 'cancelled' }) },
    ]
    for (const c of cases) {
      const res = validateMessageTransition(msg({ sender: A, recipient: ORCH, kind: c.kind, task: c.task, via: c.via, currentTaskRevision: 1 }))
      expect(res.ok, c.kind).toBe(true)
    }
    // 无关联任务的通知类消息
    expect(validateMessageTransition(msg({ sender: A, recipient: ORCH, kind: 'blocked' })).ok).toBe(true)
    expect(validateMessageTransition(msg({ sender: A, recipient: ORCH, kind: 'progress' })).ok).toBe(true)
  })

  it('禁止的关系：worker↔worker、自发送、未知角色', () => {
    expect(errOf(validateMessageTransition(msg({ sender: A, recipient: B, kind: 'question' })))).toBe('FORBIDDEN_RECIPIENT')
    expect(errOf(validateMessageTransition(msg({ sender: ORCH, recipient: ORCH, kind: 'assign', task: task() })))).toBe('FORBIDDEN_RECIPIENT')
    expect(errOf(validateMessageTransition(msg({ sender: A, recipient: A, kind: 'question' })))).toBe('FORBIDDEN_RECIPIENT')
    expect(errOf(validateMessageTransition(msg({ sender: 'ghost', recipient: ORCH, kind: 'question' })))).toBe('FORBIDDEN_RECIPIENT')
    expect(errOf(validateMessageTransition(msg({ sender: A, recipient: 'ghost', kind: 'question' })))).toBe('FORBIDDEN_RECIPIENT')
  })

  it('消息类型与方向不符或未知 → INVALID_MESSAGE_KIND', () => {
    // 编排器不能发 ack/handoff/stopped/progress/blocked
    for (const kind of ['ack', 'handoff', 'stopped', 'progress', 'blocked']) {
      const t = task({ status: kind === 'stopped' ? 'cancelled' : 'running' })
      expect(errOf(validateMessageTransition(msg({ sender: ORCH, recipient: A, kind, task: t, currentTaskRevision: 1 }))), kind).toBe('INVALID_MESSAGE_KIND')
    }
    // 执行者不能发 assign/revise/stop
    for (const kind of ['assign', 'revise', 'stop']) {
      expect(errOf(validateMessageTransition(msg({ sender: A, recipient: ORCH, kind, task: task(), currentTaskRevision: 1 }))), kind).toBe('INVALID_MESSAGE_KIND')
    }
    expect(errOf(validateMessageTransition(msg({ sender: ORCH, recipient: A, kind: 'bogus', task: task() })))).toBe('INVALID_MESSAGE_KIND')
    expect(errOf(validateMessageTransition(msg({ sender: A, recipient: ORCH, kind: '', task: task() })))).toBe('INVALID_MESSAGE_KIND')
  })

  it('ack 必须走 ack_assignment；via 与 kind 必须匹配', () => {
    expect(errOf(validateMessageTransition(msg({ sender: A, recipient: ORCH, kind: 'ack', task: task(), via: 'send_message' })))).toBe('INVALID_MESSAGE_KIND')
    expect(validateMessageTransition(msg({ sender: A, recipient: ORCH, kind: 'ack', task: task(), via: 'ack_assignment' })).ok).toBe(true)
    expect(errOf(validateMessageTransition(msg({ sender: A, recipient: ORCH, kind: 'question', task: task(), via: 'ack_assignment' })))).toBe('INVALID_MESSAGE_KIND')
    expect(validateMessageTransition(msg({ sender: A, recipient: ORCH, kind: 'handoff', task: task(), via: 'handoff' })).ok).toBe(true)
    expect(errOf(validateMessageTransition(msg({ sender: A, recipient: ORCH, kind: 'question', task: task(), via: 'handoff' })))).toBe('INVALID_MESSAGE_KIND')
    expect(validateMessageTransition(msg({ sender: A, recipient: ORCH, kind: 'blocked', task: task(), via: 'report_blocked' })).ok).toBe(true)
    expect(errOf(validateMessageTransition(msg({ sender: A, recipient: ORCH, kind: 'progress', task: task(), via: 'report_blocked' })))).toBe('INVALID_MESSAGE_KIND')
  })

  it('必须关联任务的消息缺 task → INVALID_MESSAGE_KIND', () => {
    for (const [sender, recipient, kind] of [
      [ORCH, A, 'assign'],
      [ORCH, A, 'revise'],
      [A, ORCH, 'ack'],
      [A, ORCH, 'handoff'],
      [A, ORCH, 'stopped'],
    ] as const) {
      expect(errOf(validateMessageTransition(msg({ sender, recipient, kind }))), kind).toBe('INVALID_MESSAGE_KIND')
    }
  })

  it('旧 revision 拒绝 → STALE_TASK（所有任务绑定消息，含 assign/revise）', () => {
    const t = task({ revision: 1 })
    expect(errOf(validateMessageTransition(msg({ sender: ORCH, recipient: A, kind: 'assign', task: t, currentTaskRevision: 2 })))).toBe('STALE_TASK')
    expect(errOf(validateMessageTransition(msg({ sender: ORCH, recipient: A, kind: 'revise', task: t, currentTaskRevision: 2 })))).toBe('STALE_TASK')
    expect(errOf(validateMessageTransition(msg({ sender: ORCH, recipient: A, kind: 'question', task: t, currentTaskRevision: 2 })))).toBe('STALE_TASK')
    expect(errOf(validateMessageTransition(msg({ sender: A, recipient: ORCH, kind: 'question', task: t, currentTaskRevision: 2 })))).toBe('STALE_TASK')
    expect(errOf(validateMessageTransition(msg({ sender: A, recipient: ORCH, kind: 'ack', task: t, via: 'ack_assignment', currentTaskRevision: 2 })))).toBe('STALE_TASK')
    expect(errOf(validateMessageTransition(msg({ sender: A, recipient: ORCH, kind: 'handoff', task: t, currentTaskRevision: 2 })))).toBe('STALE_TASK')
    expect(errOf(validateMessageTransition(msg({ sender: ORCH, recipient: A, kind: 'stop', task: t, currentTaskRevision: 2 })))).toBe('STALE_TASK')
    // 未提供 currentTaskRevision 时不校验版本
    expect(validateMessageTransition(msg({ sender: A, recipient: ORCH, kind: 'ack', task: t, via: 'ack_assignment' })).ok).toBe(true)
  })

  it('负责人校验：ack/handoff/stopped/blocked/progress 仅 owner；question/answer 双方可发', () => {
    for (const kind of ['ack', 'handoff', 'stopped', 'blocked', 'progress']) {
      const status: TaskStatus = kind === 'stopped' ? 'cancelled' : 'running'
      const t = task({ ownerAgentId: A, status })
      expect(errOf(validateMessageTransition(msg({ sender: B, recipient: ORCH, kind, task: t, via: kind === 'ack' ? 'ack_assignment' : undefined }))), kind).toBe('FORBIDDEN_RECIPIENT')
      expect(validateMessageTransition(msg({ sender: A, recipient: ORCH, kind, task: t, via: kind === 'ack' ? 'ack_assignment' : undefined })).ok, kind).toBe(true)
    }
    // question/answer 不要求 owner
    const t = task({ ownerAgentId: A })
    expect(validateMessageTransition(msg({ sender: B, recipient: ORCH, kind: 'question', task: t })).ok).toBe(true)
    expect(validateMessageTransition(msg({ sender: ORCH, recipient: B, kind: 'question', task: t })).ok).toBe(true)
    expect(validateMessageTransition(msg({ sender: ORCH, recipient: B, kind: 'answer', task: t })).ok).toBe(true)
    // 无关联任务时不做 owner 校验
    expect(validateMessageTransition(msg({ sender: B, recipient: ORCH, kind: 'progress' })).ok).toBe(true)
  })

  it('任务状态约束：终态/冻结', () => {
    const closed: TaskStatus[] = ['done', 'failed', 'cancelled']
    for (const status of closed) {
      // ack/handoff/progress/blocked 在终态一律 STALE_TASK（ack 走 ack_assignment）
      for (const kind of ['ack', 'handoff', 'progress', 'blocked']) {
        expect(
          errOf(validateMessageTransition(msg({ sender: A, recipient: ORCH, kind, task: task({ status }), via: kind === 'ack' ? 'ack_assignment' : undefined }))),
          `${kind}@${status}`,
        ).toBe('STALE_TASK')
      }
      // stop 在终态也拒绝
      expect(errOf(validateMessageTransition(msg({ sender: ORCH, recipient: A, kind: 'stop', task: task({ status }) }))), `stop@${status}`).toBe('STALE_TASK')
    }
    // stopped 允许在 cancelled 确认；done/failed 拒绝
    for (const status of closed) {
      const res = validateMessageTransition(msg({ sender: A, recipient: ORCH, kind: 'stopped', task: task({ status }) }))
      if (status === 'cancelled') expect(res.ok).toBe(true)
      else expect(errOf(res)).toBe('STALE_TASK')
    }
    // handoff 冻结中拒绝
    expect(errOf(validateMessageTransition(msg({ sender: A, recipient: ORCH, kind: 'handoff', task: task({ frozen: true }) })))).toBe('STALE_TASK')
    // 进行中允许 stopped
    expect(validateMessageTransition(msg({ sender: A, recipient: ORCH, kind: 'stopped', task: task({ status: 'running' }) })).ok).toBe(true)
    // 已结束任务允许修订/重新派发/问答
    expect(validateMessageTransition(msg({ sender: ORCH, recipient: A, kind: 'revise', task: task({ status: 'done' }) })).ok).toBe(true)
    expect(validateMessageTransition(msg({ sender: ORCH, recipient: A, kind: 'question', task: task({ status: 'done' }) })).ok).toBe(true)
    expect(validateMessageTransition(msg({ sender: ORCH, recipient: A, kind: 'answer', task: task({ status: 'failed' }) })).ok).toBe(true)
  })

  it('agents 支持映射形式', () => {
    const mapAgents = { orchestrator: { role: 'orchestrator' }, 'worker-ui': { role: 'executor' } }
    expect(validateMessageTransition({ sender: ORCH, recipient: A, kind: 'assign', task: task(), agents: mapAgents, currentTaskRevision: 1 }).ok).toBe(true)
    expect(errOf(validateMessageTransition({ sender: A, recipient: 'other', kind: 'question', agents: mapAgents }))).toBe('FORBIDDEN_RECIPIENT')
    expect(validateMessageTransition({ sender: A, recipient: ORCH, kind: 'question', agents: { [ORCH]: 'orchestrator', [A]: 'executor' } }).ok).toBe(true)
  })
})

describe('freezeOnMessage', () => {
  it('仅 requiresReply 为真的 question / blocked 冻结任务', () => {
    expect(freezeOnMessage({ kind: 'question', requiresReply: true })).toBe(true)
    expect(freezeOnMessage({ kind: 'blocked', requiresReply: true })).toBe(true)
    expect(freezeOnMessage({ kind: 'question', requiresReply: false })).toBe(false)
    expect(freezeOnMessage({ kind: 'question' })).toBe(false)
    expect(freezeOnMessage({ kind: 'blocked' })).toBe(false)
    for (const kind of ['answer', 'ack', 'progress', 'handoff', 'stop', 'stopped', 'assign', 'revise']) {
      expect(freezeOnMessage({ kind, requiresReply: true }), kind).toBe(false)
    }
  })
})

describe('applyMessageToTask：冻结/解冻/确认/修订/终止/交接', () => {
  const running = (overrides: Partial<TaskStateLike> = {}): TaskStateLike => ({
    taskId: 'T-01',
    revision: 1,
    status: 'running',
    ownerAgentId: A,
    ackRevision: 1,
    frozen: false,
    frozenFromStatus: null,
    stopping: false,
    ...overrides,
  })

  it('question+requiresReply 冻结为 needs_clarification；answer 解冻回原状态（running → ready）', () => {
    const frozen = applyMessageToTask(running(), { kind: 'question', requiresReply: true })
    expect(frozen).toMatchObject({ status: 'needs_clarification', frozen: true, frozenFromStatus: 'running', ackRevision: 1, changed: true, stale: false, reason: 'frozen' })
    const answered = applyMessageToTask(running({ status: 'needs_clarification', frozen: true, frozenFromStatus: 'running' }), { kind: 'answer' })
    expect(answered).toMatchObject({ status: 'ready', frozen: false, frozenFromStatus: null, ackRevision: 1, changed: true, reason: 'unfrozen' })
    // 再次 answer：无冻结可解 → 不变
    const again = applyMessageToTask(running({ status: 'ready', frozen: false }), { kind: 'answer' })
    expect(again).toMatchObject({ status: 'ready', changed: false, stale: false, reason: 'no_freeze' })
  })

  it('ready/acknowledged 冻结后解冻回原状态；offered 冻结后解冻仍为 offered（未确认不能就绪）', () => {
    const ready = applyMessageToTask(running({ status: 'ready', ackRevision: 1 }), { kind: 'question', requiresReply: true })
    expect(ready).toMatchObject({ status: 'needs_clarification', frozenFromStatus: 'ready', ackRevision: 1 })
    const back = applyMessageToTask(running({ status: 'needs_clarification', frozen: true, frozenFromStatus: 'ready', ackRevision: 1 }), { kind: 'answer' })
    expect(back).toMatchObject({ status: 'ready', frozen: false, ackRevision: 1 })

    const acked = applyMessageToTask(running({ status: 'acknowledged', ackRevision: 1 }), { kind: 'question', requiresReply: true })
    expect(acked).toMatchObject({ frozenFromStatus: 'acknowledged', ackRevision: 1 })
    expect(applyMessageToTask(running({ status: 'needs_clarification', frozen: true, frozenFromStatus: 'acknowledged', ackRevision: 1 }), { kind: 'answer' })).toMatchObject({ status: 'acknowledged' })

    const offered = applyMessageToTask(running({ status: 'offered', ackRevision: null }), { kind: 'question', requiresReply: true })
    expect(offered).toMatchObject({ status: 'needs_clarification', frozen: true, frozenFromStatus: 'offered', ackRevision: null })
    const offeredBack = applyMessageToTask(running({ status: 'needs_clarification', frozen: true, frozenFromStatus: 'offered', ackRevision: null }), { kind: 'answer' })
    expect(offeredBack).toMatchObject({ status: 'offered', frozen: false, ackRevision: null })
  })

  it('冻结期间 ack 只记录确认、不解除冻结；answer 后因已确认回到 ready', () => {
    const frozen = applyMessageToTask(running({ status: 'offered', ackRevision: null }), { kind: 'question', requiresReply: true })
    expect(frozen).toMatchObject({ frozen: true, ackRevision: null })
    const ackedWhileFrozen = applyMessageToTask(running({ status: 'needs_clarification', frozen: true, frozenFromStatus: 'offered', ackRevision: null }), {
      kind: 'ack',
      taskRevision: 1,
    })
    expect(ackedWhileFrozen).toMatchObject({ status: 'needs_clarification', frozen: true, ackRevision: 1, changed: true, reason: 'acknowledged_while_frozen' })
    const answered = applyMessageToTask(running({ status: 'needs_clarification', frozen: true, frozenFromStatus: 'offered', ackRevision: 1 }), { kind: 'answer' })
    expect(answered).toMatchObject({ status: 'ready', frozen: false })
  })

  it('blocked：requiresReply=true 冻结为 needs_clarification；requiresReply=false → blocked 不冻结，answer 可恢复', () => {
    const frozen = applyMessageToTask(running(), { kind: 'blocked', requiresReply: true })
    expect(frozen).toMatchObject({ status: 'needs_clarification', frozen: true, frozenFromStatus: 'running' })
    const back = applyMessageToTask(running({ status: 'needs_clarification', frozen: true, frozenFromStatus: 'running', ackRevision: 1 }), { kind: 'answer' })
    expect(back).toMatchObject({ status: 'ready', frozen: false })

    const blocked = applyMessageToTask(running(), { kind: 'blocked', requiresReply: false })
    expect(blocked).toMatchObject({ status: 'blocked', frozen: false, frozenFromStatus: 'running', ackRevision: 1, changed: true, reason: 'blocked' })
    const unblocked = applyMessageToTask(running({ status: 'blocked', frozen: false, frozenFromStatus: 'running', ackRevision: 1 }), { kind: 'answer' })
    expect(unblocked).toMatchObject({ status: 'ready', frozen: false, frozenFromStatus: null })

    // 未确认任务 blocked 后 answer 回到 offered
    const offeredBlocked = applyMessageToTask(running({ status: 'offered', ackRevision: null }), { kind: 'blocked', requiresReply: false })
    expect(offeredBlocked).toMatchObject({ status: 'blocked', frozenFromStatus: 'offered', ackRevision: null })
    expect(applyMessageToTask(offeredBlocked, { kind: 'answer' })).toMatchObject({ status: 'offered', frozen: false })
  })

  it('question 且 requiresReply=false：仅通知，不改变状态', () => {
    const res = applyMessageToTask(running(), { kind: 'question', requiresReply: false })
    expect(res).toMatchObject({ status: 'running', frozen: false, changed: false, stale: false, reason: 'no_freeze' })
  })

  it('ack：当前 revision 确认 → acknowledged；旧 revision 拒绝（stale 不改状态）', () => {
    const acked = applyMessageToTask(running({ status: 'offered', ackRevision: null }), { kind: 'ack', taskRevision: 1 })
    expect(acked).toMatchObject({ status: 'acknowledged', ackRevision: 1, frozen: false, changed: true, stale: false, reason: 'acknowledged' })

    const stale = applyMessageToTask(running({ status: 'offered', ackRevision: null, revision: 2 }), { kind: 'ack', taskRevision: 1 })
    expect(stale).toMatchObject({ status: 'offered', ackRevision: null, changed: false, stale: true, reason: 'stale_revision' })

    // 已终态任务 ack 无效
    const terminal = applyMessageToTask(running({ status: 'done' }), { kind: 'ack', taskRevision: 1 })
    expect(terminal).toMatchObject({ status: 'done', changed: false, reason: 'terminal' })
  })

  it('revise：revision 递增、status=offered、清空旧确认与冻结；旧确认失效（调度器据此不再启动）', () => {
    const res = applyMessageToTask(running({ revision: 2, status: 'acknowledged', ackRevision: 2 }), { kind: 'revise' })
    expect(res).toMatchObject({
      revision: 3,
      status: 'offered',
      ackRevision: null,
      frozen: false,
      frozenFromStatus: null,
      stopping: false,
      changed: true,
      reason: 'revised',
    })
    // 消息给出更大的 revision 时采用
    expect(applyMessageToTask(running({ revision: 2 }), { kind: 'revise', taskRevision: 5 })).toMatchObject({ revision: 5, status: 'offered' })
    // 消息给出旧 revision 时仍递增
    expect(applyMessageToTask(running({ revision: 3 }), { kind: 'revise', taskRevision: 3 })).toMatchObject({ revision: 4, status: 'offered' })
    // 冻结中的任务被修订：清除冻结
    const revisedFrozen = applyMessageToTask(running({ status: 'needs_clarification', frozen: true, frozenFromStatus: 'ready' }), { kind: 'revise' })
    expect(revisedFrozen).toMatchObject({ revision: 2, status: 'offered', frozen: false, frozenFromStatus: null, ackRevision: null })
    // 修订失败任务以重试（允许重新安排）
    expect(applyMessageToTask(running({ status: 'failed' }), { kind: 'revise' })).toMatchObject({ revision: 2, status: 'offered' })
  })

  it('assign：offered 并清空旧确认；消息 revision 不能小于当前（stale）', () => {
    const res = applyMessageToTask(running({ revision: 1, status: 'cancelled', ackRevision: 1, stopping: false }), { kind: 'assign', taskRevision: 1 })
    expect(res).toMatchObject({ revision: 1, status: 'offered', ackRevision: null, frozen: false, stopping: false, changed: true, reason: 'assigned' })
    expect(applyMessageToTask(running({ revision: 1 }), { kind: 'assign', taskRevision: 3 })).toMatchObject({ revision: 3, status: 'offered' })
    expect(applyMessageToTask(running({ revision: 2 }), { kind: 'assign', taskRevision: 1 })).toMatchObject({ stale: true, changed: false, reason: 'stale_revision' })
  })

  it('stop → cancelled + stopping=true（终止中）；stopped 确认 → stopping=false；终态忽略 stop', () => {
    const stopping = applyMessageToTask(running(), { kind: 'stop' })
    expect(stopping).toMatchObject({ status: 'cancelled', stopping: true, frozen: false, changed: true, reason: 'stopping' })
    const stopped = applyMessageToTask(stopping, { kind: 'stopped' })
    expect(stopped).toMatchObject({ status: 'cancelled', stopping: false, changed: true, reason: 'stopped' })
    // 重复确认：无变化
    expect(applyMessageToTask(stopped, { kind: 'stopped' })).toMatchObject({ status: 'cancelled', stopping: false, changed: false, reason: 'stopped' })
    // 终态任务忽略 stop
    expect(applyMessageToTask(running({ status: 'done' }), { kind: 'stop' })).toMatchObject({ status: 'done', changed: false, reason: 'terminal' })
    // done/failed 不能被 stopped 改状态
    expect(applyMessageToTask(running({ status: 'done' }), { kind: 'stopped' })).toMatchObject({ status: 'done', changed: false, reason: 'terminal' })
    // 取消中的任务收到旧 revision 的 stopped → stale
    expect(applyMessageToTask(stopping, { kind: 'stopped', taskRevision: 9 })).toMatchObject({ stale: true, changed: false, status: 'cancelled' })
  })

  it('handoff → done；终态/旧 revision 忽略；progress 不改状态', () => {
    const done = applyMessageToTask(running(), { kind: 'handoff' })
    expect(done).toMatchObject({ status: 'done', frozen: false, stopping: false, changed: true, reason: 'handed_off' })
    expect(applyMessageToTask(done, { kind: 'handoff' })).toMatchObject({ status: 'done', changed: false, reason: 'terminal' })
    expect(applyMessageToTask(running({ revision: 2 }), { kind: 'handoff', taskRevision: 1 })).toMatchObject({ stale: true, changed: false, status: 'running' })
    expect(applyMessageToTask(running(), { kind: 'progress' })).toMatchObject({ status: 'running', changed: false, reason: 'progress' })
    // 失败任务不能交接
    expect(applyMessageToTask(running({ status: 'failed' }), { kind: 'handoff' })).toMatchObject({ status: 'failed', changed: false, reason: 'terminal' })
  })

  it('旧 revision 的 answer 不解除冻结；current 可覆盖 task 快照', () => {
    const frozenState = running({ revision: 2, status: 'needs_clarification', frozen: true, frozenFromStatus: 'ready', ackRevision: 2 })
    const staleAnswer = applyMessageToTask(frozenState, { kind: 'answer', taskRevision: 1 })
    expect(staleAnswer).toMatchObject({ status: 'needs_clarification', frozen: true, stale: true, changed: false, reason: 'stale_revision' })

    // current 覆盖 task 快照（旧快照 + 当前状态）
    const base = running({ revision: 1, status: 'running' })
    const revised = applyMessageToTask(base, { kind: 'revise' }, { revision: 2, status: 'acknowledged', ackRevision: 2 })
    expect(revised).toMatchObject({ revision: 3, status: 'offered', ackRevision: null, changed: true })
    // current 的 revision 用于旧版本判定
    const stale = applyMessageToTask(base, { kind: 'handoff', taskRevision: 1 }, { revision: 2 })
    expect(stale).toMatchObject({ stale: true, changed: false, status: 'running' })
  })

  it('完整协作时序：派发 → 确认 → 提问冻结 → 答复 → 交接 → 修订重开', () => {
    let state: TaskStateLike = running({ revision: 1, status: 'offered', ackRevision: null })
    state = { ...state, ...applyMessageToTask(state, { kind: 'ack', taskRevision: 1 }) }
    expect(state).toMatchObject({ status: 'acknowledged', ackRevision: 1 })

    state = { ...state, ...applyMessageToTask(state, { kind: 'question', requiresReply: true, taskRevision: 1 }) }
    expect(state).toMatchObject({ status: 'needs_clarification', frozen: true, frozenFromStatus: 'acknowledged' })
    // 冻结期间不能直接交接（路由层拒绝）；answer 解冻
    expect(errOf(validateMessageTransition(msg({ sender: A, recipient: ORCH, kind: 'handoff', task: task({ status: state.status, frozen: state.frozen, ownerAgentId: A }) })))).toBe('STALE_TASK')
    state = { ...state, ...applyMessageToTask(state, { kind: 'answer', taskRevision: 1 }) }
    expect(state).toMatchObject({ status: 'acknowledged', frozen: false, frozenFromStatus: null })

    state = { ...state, ...applyMessageToTask(state, { kind: 'handoff', taskRevision: 1 }) }
    expect(state.status).toBe('done')

    // 修订重开：旧确认失效，需重新 ack
    state = { ...state, ...applyMessageToTask(state, { kind: 'revise' }) }
    expect(state).toMatchObject({ revision: 2, status: 'offered', ackRevision: null })
  })
})
