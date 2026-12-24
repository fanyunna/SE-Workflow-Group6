import { describe, expect, it } from 'vitest'
import type { ApprovalView } from '@se-workflow/contracts'
import {
  applyApprovalDecision,
  approvalFingerprint,
  grantPolicyChange,
  markConsumed,
  revokePolicyChange,
  staleApprovalsOnRestart,
  verifyApprovalFingerprint,
  type ApprovalRecord,
} from '@se-workflow/interaction'

function approval(overrides: Partial<ApprovalRecord> & { approvalId: string }): ApprovalRecord {
  return {
    kind: 'shell',
    runId: 'W-1',
    workspaceId: 'ws-1',
    agentId: 'orchestrator',
    taskRevision: 1,
    command: 'npm test',
    cwd: '/ws',
    state: 'pending',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('approvalFingerprint：命令指纹', () => {
  const input = { command: 'npm test', cwd: '/ws', workspaceId: 'ws-1', taskRevision: 2, agentId: 'worker-ui', envDigest: 'env-abc' }

  it('sha256 十六进制、确定性、字段变化即变化、envDigest 缺省等价空串', () => {
    const fp = approvalFingerprint(input)
    expect(fp).toMatch(/^[0-9a-f]{64}$/)
    expect(approvalFingerprint({ ...input })).toBe(fp)
    const changes: Array<Partial<typeof input>> = [
      { command: 'npm test -- --watch' },
      { cwd: '/ws/sub' },
      { workspaceId: 'ws-2' },
      { taskRevision: 3 },
      { agentId: 'worker-api' },
      { envDigest: 'env-def' },
    ]
    for (const change of changes) {
      expect(approvalFingerprint({ ...input, ...change }), JSON.stringify(change)).not.toBe(fp)
    }
    expect(approvalFingerprint({ ...input, envDigest: undefined })).toBe(approvalFingerprint({ ...input, envDigest: '' }))
    // 命令不做 trim/改写：前后空格不同即不同指纹
    expect(approvalFingerprint({ ...input, command: ' npm test' })).not.toBe(approvalFingerprint({ ...input, command: 'npm test ' }))
  })

  it('verifyApprovalFingerprint：一致为 true；缺失/不一致为 false', () => {
    const fp = approvalFingerprint(input)
    expect(verifyApprovalFingerprint(fp, input)).toBe(true)
    expect(verifyApprovalFingerprint(fp, { ...input, taskRevision: 9 })).toBe(false)
    expect(verifyApprovalFingerprint(undefined, input)).toBe(false)
    expect(verifyApprovalFingerprint('', input)).toBe(false)
    expect(verifyApprovalFingerprint('deadbeef', input)).toBe(false)
  })

  it('缺少必填字段抛错', () => {
    expect(() => approvalFingerprint({ ...input, command: '' })).toThrow()
    expect(() => approvalFingerprint({ ...input, cwd: '' })).toThrow()
    expect(() => approvalFingerprint({ ...input, workspaceId: '' })).toThrow()
    expect(() => approvalFingerprint({ ...input, agentId: '' })).toThrow()
    expect(() => approvalFingerprint({ ...input, taskRevision: Number.NaN })).toThrow()
  })
})

describe('applyApprovalDecision：once / deny / all_for_run', () => {
  it('pending + once → granted（decision=once，auto=false，策略不变）；只影响目标', () => {
    const target = approval({ approvalId: 'A-1' })
    const res = applyApprovalDecision(target, { decision: 'once', policy: 'ask', now: '2026-01-02T00:00:00.000Z' })
    expect(res.code).toBe('APPLIED')
    expect(res.auto).toBe(false)
    expect(res.policy).toBe('ask')
    expect(res.approval).toMatchObject({ approvalId: 'A-1', state: 'granted', decision: 'once', auto: false, resolvedAt: '2026-01-02T00:00:00.000Z' })
    expect(res.affectedApprovalIds).toEqual(['A-1'])
    expect(res.grantedApprovals.map((a) => a.approvalId)).toEqual(['A-1'])
    expect(res.autoApprovedApprovals).toEqual([])
    // 输入不被修改
    expect(target.state).toBe('pending')
  })

  it('pending + deny → denied；保留拒绝原因；不授予', () => {
    const res = applyApprovalDecision(approval({ approvalId: 'A-1' }), { decision: 'deny', reason: '测试太慢', now: '2026-01-02T00:00:00.000Z' })
    expect(res.code).toBe('APPLIED')
    expect(res.auto).toBe(false)
    expect(res.approval).toMatchObject({ state: 'denied', decision: 'deny', auto: false, reason: '测试太慢' })
    expect(res.affectedApprovalIds).toEqual(['A-1'])
    expect(res.grantedApprovals).toEqual([])
    expect(res.policy).toBe('ask')
  })

  it('pending + all_for_run → 策略 allow_all；目标与其余 pending shell 逐个 granted(auto=true)；init 与非 pending 跳过', () => {
    const target = approval({ approvalId: 'A-1' })
    const pendingShell = approval({ approvalId: 'A-2', command: 'npm run build' })
    const pendingInit = approval({ approvalId: 'A-3', kind: 'init', command: 'git init' })
    const alreadyGranted = approval({ approvalId: 'A-4', state: 'granted', decision: 'once', auto: false })
    const consumed = approval({ approvalId: 'A-5', state: 'consumed', commandId: 'C-1' })
    const res = applyApprovalDecision(target, {
      decision: 'all_for_run',
      policy: 'ask',
      pendingApprovals: [target, pendingShell, pendingInit, alreadyGranted, consumed],
      now: '2026-01-02T00:00:00.000Z',
      reason: '本次运行全部批准',
    })
    expect(res.code).toBe('APPLIED')
    expect(res.policy).toBe('allow_all')
    expect(res.auto).toBe(true)
    expect(res.approval).toMatchObject({ approvalId: 'A-1', state: 'granted', decision: 'all_for_run', auto: true, resolvedAt: '2026-01-02T00:00:00.000Z', reason: '本次运行全部批准' })
    // 目标在前（decision=all_for_run），其余 pending shell 逐个自动批准（decision='auto'）
    expect(res.grantedApprovals.map((a) => a.approvalId)).toEqual(['A-1', 'A-2'])
    expect(res.autoApprovedApprovals.map((a) => a.approvalId)).toEqual(['A-2'])
    expect(res.autoApprovedApprovals[0]).toMatchObject({ state: 'granted', decision: 'auto', auto: true, resolvedAt: '2026-01-02T00:00:00.000Z' })
    expect(res.affectedApprovalIds).toEqual(['A-1', 'A-2'])
    // init 不被自动批准（仍未出现在结果中）
    expect(res.affectedApprovalIds).not.toContain('A-3')
    expect(pendingInit.state).toBe('pending')
    expect(res.affectedApprovalIds).not.toContain('A-4')
    expect(res.affectedApprovalIds).not.toContain('A-5')
    // 目标本身被 pendingApprovals 重复包含时不会重复授予
    const again = applyApprovalDecision(approval({ approvalId: 'A-9' }), {
      decision: 'all_for_run',
      pendingApprovals: [approval({ approvalId: 'A-9' }), approval({ approvalId: 'A-10' })],
    })
    expect(again.grantedApprovals.map((a) => a.approvalId)).toEqual(['A-9', 'A-10'])
    expect(again.affectedApprovalIds).toEqual(['A-9', 'A-10'])
  })

  it('init 审批选择 all_for_run 降级为 once：不开启 allow_all、不自动批准其它待批', () => {
    const initTarget = approval({ approvalId: 'I-1', kind: 'init', command: 'git init' })
    const otherShell = approval({ approvalId: 'A-2' })
    const res = applyApprovalDecision(initTarget, { decision: 'all_for_run', policy: 'ask', pendingApprovals: [initTarget, otherShell] })
    expect(res.code).toBe('APPLIED')
    expect(res.policy).toBe('ask')
    expect(res.auto).toBe(false)
    expect(res.approval).toMatchObject({ state: 'granted', decision: 'once', auto: false })
    expect(res.affectedApprovalIds).toEqual(['I-1'])
    expect(res.grantedApprovals.map((a) => a.approvalId)).toEqual(['I-1'])
    expect(res.autoApprovedApprovals).toEqual([])
    expect(otherShell.state).toBe('pending')
  })

  it('已决定/已消费不可重复决定：返回原结果（IDEMPOTENT / RESOLVED），受影响集合为空，策略不变', () => {
    const granted = approval({ approvalId: 'A-1', state: 'granted', decision: 'once', auto: false, resolvedAt: '2026-01-02T00:00:00.000Z' })
    const idem = applyApprovalDecision(granted, { decision: 'once', policy: 'ask' })
    expect(idem).toMatchObject({ code: 'IDEMPOTENT', policy: 'ask', affectedApprovalIds: [], auto: false, grantedApprovals: [], autoApprovedApprovals: [] })
    expect(idem.approval).toMatchObject({ approvalId: 'A-1', state: 'granted', decision: 'once', resolvedAt: '2026-01-02T00:00:00.000Z' })

    // 已 granted 后改点 all_for_run：不改变状态、不开启 allow_all
    const resolvedGranted = applyApprovalDecision(granted, { decision: 'all_for_run', policy: 'ask', pendingApprovals: [approval({ approvalId: 'A-2' })] })
    expect(resolvedGranted).toMatchObject({ code: 'RESOLVED', policy: 'ask', affectedApprovalIds: [] })
    expect(resolvedGranted.approval.state).toBe('granted')
    expect(resolvedGranted.approval.decision).toBe('once')

    const denied = approval({ approvalId: 'A-1', state: 'denied', decision: 'deny' })
    expect(applyApprovalDecision(denied, { decision: 'deny' })).toMatchObject({ code: 'IDEMPOTENT', affectedApprovalIds: [] })
    expect(applyApprovalDecision(denied, { decision: 'once' })).toMatchObject({ code: 'RESOLVED', policy: 'ask' })
    expect(applyApprovalDecision(denied, { decision: 'once' }).approval.state).toBe('denied')

    const consumed = approval({ approvalId: 'A-1', state: 'consumed', decision: 'once', commandId: 'C-1' })
    expect(applyApprovalDecision(consumed, { decision: 'once' })).toMatchObject({ code: 'RESOLVED', affectedApprovalIds: [], policy: 'ask' })
    expect(applyApprovalDecision(consumed, { decision: 'deny' }).approval.state).toBe('consumed')
    // auto 标记原样回传
    const autoGranted = approval({ approvalId: 'A-1', state: 'granted', decision: 'all_for_run', auto: true })
    const autoIdem = applyApprovalDecision(autoGranted, { decision: 'all_for_run' })
    expect(autoIdem).toMatchObject({ code: 'IDEMPOTENT', auto: true })
    // 自动批准（decision='auto'）不能再被用户决定改变
    const autoDecision = approval({ approvalId: 'A-1', state: 'granted', decision: 'auto', auto: true })
    expect(applyApprovalDecision(autoDecision, { decision: 'all_for_run' })).toMatchObject({ code: 'RESOLVED', affectedApprovalIds: [] })
    expect(applyApprovalDecision(autoDecision, { decision: 'once' }).approval.state).toBe('granted')
    // stale 不可复活
    const stale = approval({ approvalId: 'A-1', state: 'stale', decision: 'once' })
    expect(applyApprovalDecision(stale, { decision: 'once' })).toMatchObject({ code: 'RESOLVED', affectedApprovalIds: [] })
    expect(applyApprovalDecision(stale, { decision: 'once' }).approval.state).toBe('stale')
  })

  it('非法 decision → INVALID + INVALID_OPTION，不改变状态', () => {
    const target = approval({ approvalId: 'A-1' })
    const res = applyApprovalDecision(target, { decision: 'bogus' as never, policy: 'ask' })
    expect(res).toMatchObject({ code: 'INVALID', errorCode: 'INVALID_OPTION', policy: 'ask', affectedApprovalIds: [], auto: false })
    expect(res.approval.state).toBe('pending')
  })

  it('兼容 contracts 的 ApprovalView：额外字段（purpose/timeoutSec/createdAt 等）经泛型保留', () => {
    const view: ApprovalView = {
      approvalId: 'A-1',
      kind: 'shell',
      runId: 'W-1',
      workspaceId: 'ws-1',
      agentId: 'orchestrator',
      command: 'npm test',
      cwd: '/ws',
      purpose: '跑单元测试',
      timeoutSec: 60,
      state: 'pending',
      createdAt: '2026-01-01T00:00:00.000Z',
    }
    const res = applyApprovalDecision(view, { decision: 'once', now: '2026-01-02T00:00:00.000Z' })
    expect(res.approval.state).toBe('granted')
    expect(res.approval.purpose).toBe('跑单元测试')
    expect(res.approval.timeoutSec).toBe(60)
    expect(res.approval.createdAt).toBe('2026-01-01T00:00:00.000Z')
  })
})

describe('grantPolicyChange / revokePolicyChange：运行级 allow_all 开关', () => {
  it('grantPolicyChange：pending shell 逐个自动批准；init 待批与非 pending 跳过', () => {
    const a1 = approval({ approvalId: 'A-1' })
    const a2 = approval({ approvalId: 'A-2' })
    const init = approval({ approvalId: 'I-1', kind: 'init' })
    const grantedOnce = approval({ approvalId: 'A-3', state: 'granted', decision: 'once' })
    const consumed = approval({ approvalId: 'A-4', state: 'consumed', commandId: 'C-1' })
    const res = grantPolicyChange([a1, init, a2, grantedOnce, consumed], 'allow_all', { now: '2026-01-02T00:00:00.000Z', reason: '开启全部批准' })
    expect(res.policy).toBe('allow_all')
    expect(res.grantedApprovals.map((a) => a.approvalId)).toEqual(['A-1', 'A-2'])
    expect(res.affectedApprovalIds).toEqual(['A-1', 'A-2'])
    expect(res.skippedApprovalIds).toEqual(['I-1', 'A-3', 'A-4'])
    expect(res.grantedApprovals.every((a) => a.state === 'granted' && a.auto === true && a.decision === 'auto' && a.resolvedAt === '2026-01-02T00:00:00.000Z')).toBe(true)
    // 顺序保持，未变更记录原样返回
    expect(res.approvals.map((a) => a.approvalId)).toEqual(['A-1', 'I-1', 'A-2', 'A-3', 'A-4'])
    expect(res.approvals[1]).toBe(init)
    expect(res.approvals[3]).toBe(grantedOnce)
    expect(init.state).toBe('pending')
    // 空列表
    expect(grantPolicyChange([], 'allow_all')).toMatchObject({ policy: 'allow_all', grantedApprovals: [], affectedApprovalIds: [], skippedApprovalIds: [] })
    expect(() => grantPolicyChange([], 'ask' as never)).toThrow()
  })

  it('revokePolicyChange：未启动的自动批准退回 pending；已启动/已绑定命令的标 stale；once/consumed/denied 等跳过', () => {
    const notStarted = approval({ approvalId: 'A-1', state: 'granted', decision: 'all_for_run', auto: true, resolvedAt: '2026-01-02T00:00:00.000Z' })
    const started = approval({ approvalId: 'A-2', state: 'granted', decision: 'all_for_run', auto: true, started: true })
    const withCommand = approval({ approvalId: 'A-3', state: 'granted', decision: 'all_for_run', auto: true, commandId: 'C-3' })
    const consumedAt = approval({ approvalId: 'A-4', state: 'granted', decision: 'all_for_run', auto: true, consumedAt: '2026-01-02T00:00:00.000Z' })
    const once = approval({ approvalId: 'A-5', state: 'granted', decision: 'once', auto: false })
    const consumed = approval({ approvalId: 'A-6', state: 'consumed', decision: 'all_for_run', auto: true, commandId: 'C-6' })
    const denied = approval({ approvalId: 'A-7', state: 'denied', decision: 'deny' })
    const pending = approval({ approvalId: 'A-8', state: 'pending' })
    const res = revokePolicyChange([notStarted, started, withCommand, consumedAt, once, consumed, denied, pending], 'ask', {
      now: '2026-01-03T00:00:00.000Z',
      reason: '关闭全部批准',
    })
    expect(res.policy).toBe('ask')
    expect(res.revertedApprovalIds).toEqual(['A-1'])
    expect(res.staleApprovalIds).toEqual(['A-2', 'A-3', 'A-4'])
    expect(res.affectedApprovalIds).toEqual(['A-1', 'A-2', 'A-3', 'A-4'])
    expect(res.skippedApprovalIds).toEqual(['A-5', 'A-6', 'A-7', 'A-8'])
    expect(res.pendingApprovals.map((a) => a.approvalId)).toEqual(['A-1'])
    expect(res.staleApprovals.map((a) => a.approvalId)).toEqual(['A-2', 'A-3', 'A-4'])
    expect(res.approvals.map((a) => a.approvalId)).toEqual(['A-1', 'A-2', 'A-3', 'A-4', 'A-5', 'A-6', 'A-7', 'A-8'])
    // 退回待审：清空决定/auto/resolvedAt/reason
    const reverted = res.approvals[0]!
    expect(reverted).toMatchObject({ state: 'pending', auto: false })
    expect(reverted.decision).toBeUndefined()
    expect(reverted.resolvedAt).toBeUndefined()
    expect(reverted.reason).toBeUndefined()
    // 已启动：stale，保留决定供审计，不能复活
    const staled = res.approvals[1]!
    expect(staled).toMatchObject({ state: 'stale', auto: true, decision: 'all_for_run', staleReason: 'policy_revoked_after_start', resolvedAt: '2026-01-03T00:00:00.000Z' })
    // 未变更记录原样保留
    expect(res.approvals[4]).toBe(once)
    expect(res.approvals[5]).toBe(consumed)
    expect(res.approvals[6]).toBe(denied)
    expect(res.approvals[7]).toBe(pending)
    expect(notStarted.state).toBe('granted')
    // 退回 pending 后可重新逐条审批
    const reapprove = applyApprovalDecision(reverted, { decision: 'once' })
    expect(reapprove.approval.state).toBe('granted')
    // stale 不能消费
    expect(markConsumed(staled, { commandId: 'C-9' })).toMatchObject({ ok: false, errorCode: 'APPROVAL_NOT_GRANTED' })
    expect(() => revokePolicyChange([], 'allow_all' as never)).toThrow()
  })

  it('开启 → 关闭完整流程：pending → grant → 部分启动 → revoke → 重新审批', () => {
    const pending = [approval({ approvalId: 'A-1' }), approval({ approvalId: 'A-2' }), approval({ approvalId: 'I-1', kind: 'init' })]
    const opened = grantPolicyChange(pending, 'allow_all')
    expect(opened.approvals.map((a) => a.state)).toEqual(['granted', 'granted', 'pending'])
    // A-1 已启动并消费；A-2 尚未启动

    const consumed = markConsumed(opened.approvals[0]!, { commandId: 'C-1' })
    expect(consumed.ok).toBe(true)
    if (!consumed.ok) return
    expect(consumed.approval).toMatchObject({ state: 'consumed', commandId: 'C-1', started: true })
    // 消费后的记录以 state=consumed 存在于记录集；revoke 时跳过；A-2 退回 pending
    const closed = revokePolicyChange([consumed.approval, opened.approvals[1]!, opened.approvals[2]!], 'ask')
    expect(closed.revertedApprovalIds).toEqual(['A-2'])
    expect(closed.staleApprovalIds).toEqual([])
    expect(closed.skippedApprovalIds).toEqual(['A-1', 'I-1'])
    expect(closed.approvals[1]!.state).toBe('pending')
    expect(closed.approvals[2]!.state).toBe('pending')
  })
})

describe('markConsumed：只有 granted 可消费一次', () => {
  it('granted → consumed 一次；再次消费返回 APPROVAL_NOT_GRANTED/ALREADY_CONSUMED', () => {
    const granted = approval({ approvalId: 'A-1', state: 'granted', decision: 'once', auto: false, fingerprint: approvalFingerprint({ command: 'npm test', cwd: '/ws', workspaceId: 'ws-1', taskRevision: 1, agentId: 'orchestrator' }) })
    const res = markConsumed(granted, { commandId: 'C-1', now: '2026-01-02T00:00:00.000Z' })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.commandId).toBe('C-1')
    expect(res.approval).toMatchObject({ state: 'consumed', commandId: 'C-1', consumedAt: '2026-01-02T00:00:00.000Z', decision: 'once', started: true })
    expect(granted.state).toBe('granted')
    // 再次消费（用新返回的 consumed 记录）
    const second = markConsumed(res.approval, { commandId: 'C-2' })
    expect(second).toMatchObject({ ok: false, errorCode: 'APPROVAL_NOT_GRANTED', reason: 'ALREADY_CONSUMED' })
  })

  it('pending / denied / stale 不可消费 → APPROVAL_NOT_GRANTED/NOT_GRANTED', () => {
    for (const state of ['pending', 'denied', 'stale'] as const) {
      const res = markConsumed(approval({ approvalId: 'A-1', state }), { commandId: 'C-1' })
      expect(res, state).toMatchObject({ ok: false, errorCode: 'APPROVAL_NOT_GRANTED', reason: 'NOT_GRANTED' })
    }
  })

  it('all_for_run 自动批准的记录可消费一次；指纹不匹配/缺少 commandId 拒绝', () => {
    const auto = approval({ approvalId: 'A-1', state: 'granted', decision: 'all_for_run', auto: true })
    const ok = markConsumed(auto, { commandId: 'C-1' })
    expect(ok.ok).toBe(true)
    if (ok.ok) expect(ok.approval).toMatchObject({ state: 'consumed', auto: true, decision: 'all_for_run', commandId: 'C-1' })

    const input = { command: 'npm test', cwd: '/ws', workspaceId: 'ws-1', taskRevision: 1, agentId: 'orchestrator' }
    const withFp = approval({ approvalId: 'A-2', state: 'granted', decision: 'once', fingerprint: approvalFingerprint(input) })
    // 命令/目录/任务版本/环境变化 → 指纹不匹配，不能消费
    const changed = { ...input, taskRevision: 2 }
    expect(markConsumed(withFp, { commandId: 'C-1', fingerprint: approvalFingerprint(changed) })).toMatchObject({
      ok: false,
      errorCode: 'APPROVAL_NOT_GRANTED',
      reason: 'FINGERPRINT_MISMATCH',
    })
    expect(markConsumed(withFp, { commandId: 'C-1', fingerprint: approvalFingerprint(input) }).ok).toBe(true)
    // 审批记录没有指纹时不做指纹校验
    const noFp = approval({ approvalId: 'A-3', state: 'granted', decision: 'once' })
    expect(markConsumed(noFp, { commandId: 'C-1', fingerprint: 'whatever' }).ok).toBe(true)
    // commandId 缺失/空白
    expect(markConsumed(approval({ approvalId: 'A-4', state: 'granted' }), { commandId: '' })).toMatchObject({ ok: false, errorCode: 'APPROVAL_NOT_GRANTED', reason: 'INVALID_INPUT' })
  })
})

describe('staleApprovalsOnRestart：重启/取消/结束清理', () => {
  it('granted 未消费 → stale；pending 保持待批；consumed/denied/stale 保持；策略复位 ask', () => {
    const pending = approval({ approvalId: 'A-1', state: 'pending' })
    const grantedOnce = approval({ approvalId: 'A-2', state: 'granted', decision: 'once', auto: false })
    const grantedAuto = approval({ approvalId: 'A-3', state: 'granted', decision: 'all_for_run', auto: true })
    const consumed = approval({ approvalId: 'A-4', state: 'consumed', decision: 'once', commandId: 'C-1' })
    const denied = approval({ approvalId: 'A-5', state: 'denied', decision: 'deny' })
    const alreadyStale = approval({ approvalId: 'A-6', state: 'stale', decision: 'once' })
    const res = staleApprovalsOnRestart([pending, grantedOnce, grantedAuto, consumed, denied, alreadyStale], {
      now: '2026-01-03T00:00:00.000Z',
      reason: '服务重启',
    })
    expect(res.policy).toBe('ask')
    expect(res.staledApprovalIds).toEqual(['A-2', 'A-3'])
    expect(res.staledApprovals.map((a) => a.approvalId)).toEqual(['A-2', 'A-3'])
    expect(res.pendingApprovalIds).toEqual(['A-1'])
    expect(res.keptApprovalIds).toEqual(['A-4', 'A-5', 'A-6'])
    expect(res.affectedApprovalIds).toEqual(['A-2', 'A-3'])
    expect(res.approvals.map((a) => a.approvalId)).toEqual(['A-1', 'A-2', 'A-3', 'A-4', 'A-5', 'A-6'])
    // pending 原样保留（等重新审批）
    expect(res.approvals[0]).toBe(pending)
    // granted → stale，保留决定供审计
    expect(res.approvals[1]).toMatchObject({ state: 'stale', decision: 'once', auto: false, staleReason: 'restart_or_stop', resolvedAt: '2026-01-03T00:00:00.000Z', reason: '服务重启' })
    expect(res.approvals[2]).toMatchObject({ state: 'stale', decision: 'all_for_run', auto: true })
    // 未变化记录原样保留
    expect(res.approvals[3]).toBe(consumed)
    expect(res.approvals[4]).toBe(denied)
    expect(res.approvals[5]).toBe(alreadyStale)
    // 输入不被修改
    expect(grantedOnce.state).toBe('granted')

    // 重启后：pending 可重新逐条审批；stale 不可复活；已消费/拒绝不可再用
    expect(applyApprovalDecision(res.approvals[1]!, { decision: 'once' })).toMatchObject({ code: 'RESOLVED', affectedApprovalIds: [] })
    expect(markConsumed(res.approvals[1]!, { commandId: 'C-9' })).toMatchObject({ ok: false, errorCode: 'APPROVAL_NOT_GRANTED' })
    const reapproved = applyApprovalDecision(res.approvals[0]!, { decision: 'once' })
    expect(reapproved.approval.state).toBe('granted')
    expect(markConsumed(reapproved.approval, { commandId: 'C-1' }).ok).toBe(true)
    expect(markConsumed(res.approvals[3]!, { commandId: 'C-2' })).toMatchObject({ ok: false, reason: 'ALREADY_CONSUMED' })
    expect(applyApprovalDecision(res.approvals[4]!, { decision: 'once' }).approval.state).toBe('denied')
  })

  it('空列表与全新运行：策略复位 ask；旧运行 granted 全部 stale', () => {
    expect(staleApprovalsOnRestart([])).toMatchObject({ policy: 'ask', approvals: [], staledApprovalIds: [], pendingApprovalIds: [], keptApprovalIds: [] })
    const autoGranted = [approval({ approvalId: 'A-1', state: 'granted', decision: 'all_for_run', auto: true }), approval({ approvalId: 'A-2', state: 'granted', decision: 'all_for_run', auto: true })]
    const res = staleApprovalsOnRestart(autoGranted)
    expect(res.staledApprovalIds).toEqual(['A-1', 'A-2'])
    expect(res.policy).toBe('ask')
  })
})
