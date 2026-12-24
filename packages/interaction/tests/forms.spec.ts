import { describe, expect, it } from 'vitest'
import {
  canAnswer,
  createInteractionState,
  transitionInteraction,
  validateClarificationAnswer,
  validateProposalAnswer,
  validateReviewAnswer,
  validateTopicDecisionAnswer,
  type ClarificationQuestion,
  type InteractionState,
} from '@se-workflow/interaction'

function openClarification(overrides: Partial<InteractionState> = {}): InteractionState {
  return {
    ...createInteractionState({
      interactionId: 'I-1',
      kind: 'clarification',
      subjectId: 'clarify-1',
      subjectVersion: 1,
      payload: { questions: [] },
      openedAt: '2026-01-01T00:00:00.000Z',
      now: () => new Date('2026-01-01T00:00:00.000Z'),
    }),
    ...overrides,
  }
}

describe('createInteractionState', () => {
  it('创建 open 状态表单：默认版本 1、时间与字段', () => {
    const state = createInteractionState({
      interactionId: 'I-1',
      kind: 'proposal',
      subjectId: 'batch-1',
      subjectVersion: 2,
      payload: { batchNo: 1, items: [] },
      now: () => new Date('2026-01-02T03:04:05.000Z'),
    })
    expect(state).toMatchObject({
      interactionId: 'I-1',
      kind: 'proposal',
      subjectId: 'batch-1',
      subjectVersion: 2,
      state: 'open',
      version: 1,
      openedAt: '2026-01-02T03:04:05.000Z',
    })
    expect(state.answer).toBeUndefined()
    expect(state.resolvedAt).toBeUndefined()
  })

  it('非法输入抛错：空 ID、未知 kind、非法版本、非对象 payload', () => {
    const base = { interactionId: 'I-1', kind: 'clarification' as const, subjectId: 's', subjectVersion: 1, payload: {} }
    expect(() => createInteractionState({ ...base, interactionId: ' ' })).toThrow()
    expect(() => createInteractionState({ ...base, subjectId: '' })).toThrow()
    expect(() => createInteractionState({ ...base, kind: 'unknown' as never })).toThrow()
    expect(() => createInteractionState({ ...base, subjectVersion: 0 })).toThrow()
    expect(() => createInteractionState({ ...base, version: 0 })).toThrow()
    expect(() => createInteractionState({ ...base, payload: [] as never })).toThrow()
  })
})

describe('canAnswer', () => {
  it('open 且 kind/版本/对象匹配时允许回答', () => {
    const state = openClarification()
    expect(canAnswer(state, { kind: 'clarification', expectedVersion: 1 })).toEqual({ ok: true })
    expect(canAnswer(state, { kind: 'clarification', expectedVersion: 1, subjectMatches: true, currentSubjectVersion: 1 })).toEqual({ ok: true })
  })

  it('非 open（resolved/stale/cancelled）→ STALE_INTERACTION / NOT_OPEN', () => {
    for (const status of ['resolved', 'stale', 'cancelled'] as const) {
      const state = openClarification({ state: status, version: 2 })
      const res = canAnswer(state, { kind: 'clarification', expectedVersion: 2 })
      expect(res, status).toMatchObject({ ok: false, errorCode: 'STALE_INTERACTION', reason: 'NOT_OPEN' })
    }
  })

  it('kind 不符 → STALE_INTERACTION / KIND_MISMATCH', () => {
    const res = canAnswer(openClarification(), { kind: 'proposal', expectedVersion: 1 })
    expect(res).toMatchObject({ ok: false, errorCode: 'STALE_INTERACTION', reason: 'KIND_MISMATCH' })
    if (!res.ok) expect(res.message).toContain('proposal')
  })

  it('版本失效 → STALE_INTERACTION / VERSION_MISMATCH', () => {
    const res = canAnswer(openClarification({ version: 2 }), { kind: 'clarification', expectedVersion: 1 })
    expect(res).toMatchObject({ ok: false, errorCode: 'STALE_INTERACTION', reason: 'VERSION_MISMATCH' })
    // 旧版本表单（version 1）用 expectedVersion 2 回答同样失效
    expect(canAnswer(openClarification(), { kind: 'clarification', expectedVersion: 2 })).toMatchObject({ ok: false, reason: 'VERSION_MISMATCH' })
  })

  it('对象版本失效：subjectMatches=false 或 currentSubjectVersion 不符 → SUBJECT_STALE', () => {
    const state = openClarification({ subjectVersion: 2 })
    expect(canAnswer(state, { kind: 'clarification', expectedVersion: 1, subjectMatches: false })).toMatchObject({ ok: false, reason: 'SUBJECT_STALE' })
    expect(canAnswer(state, { kind: 'clarification', expectedVersion: 1, currentSubjectVersion: 1 })).toMatchObject({ ok: false, reason: 'SUBJECT_STALE' })
    expect(canAnswer(state, { kind: 'clarification', expectedVersion: 1, currentSubjectVersion: 2 })).toEqual({ ok: true })
  })

  it('过期表单 → EXPIRED（now 可为 ISO/时间戳/Date）', () => {
    const state = openClarification({ expiresAt: '2026-01-01T00:00:00.000Z' })
    const after = '2026-01-02T00:00:00.000Z'
    expect(canAnswer(state, { kind: 'clarification', expectedVersion: 1, now: after })).toMatchObject({ ok: false, reason: 'EXPIRED' })
    expect(canAnswer(state, { kind: 'clarification', expectedVersion: 1, now: Date.parse(after) })).toMatchObject({ ok: false, reason: 'EXPIRED' })
    expect(canAnswer(state, { kind: 'clarification', expectedVersion: 1, now: new Date(after) })).toMatchObject({ ok: false, reason: 'EXPIRED' })
    expect(canAnswer(state, { kind: 'clarification', expectedVersion: 1, now: '2025-12-31T23:59:59.000Z' })).toEqual({ ok: true })
  })
})

describe('transitionInteraction：一次消费与关闭', () => {
  it('answer：open → resolved，版本 +1，记录回答/时间/决定；再次回答返回 STALE_INTERACTION', () => {
    const state = openClarification()
    const res = transitionInteraction(state, {
      type: 'answer',
      answer: { answers: { scope: 'a' } },
      expectedVersion: 1,
      decisionId: 'D-1',
      now: '2026-01-02T00:00:00.000Z',
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.previousState).toBe('open')
    expect(res.interaction).toMatchObject({
      state: 'resolved',
      version: 2,
      answer: { answers: { scope: 'a' } },
      resolvedAt: '2026-01-02T00:00:00.000Z',
      resolvedBy: 'user',
      decisionId: 'D-1',
    })
    // 原对象不被修改
    expect(state.state).toBe('open')

    // 二次回答（携带旧版本或新版本）都返回 STALE_INTERACTION
    const second = transitionInteraction(res.interaction, { type: 'answer', answer: { answers: {} }, expectedVersion: 1 })
    expect(second).toMatchObject({ ok: false, errorCode: 'STALE_INTERACTION', reason: 'NOT_OPEN' })
    const secondNew = transitionInteraction(res.interaction, { type: 'answer', answer: { answers: {} }, expectedVersion: 2 })
    expect(secondNew).toMatchObject({ ok: false, errorCode: 'STALE_INTERACTION', reason: 'NOT_OPEN' })
    // 已 resolved 后不能再 stale/cancel
    expect(transitionInteraction(res.interaction, { type: 'stale' })).toMatchObject({ ok: false, errorCode: 'STALE_INTERACTION', reason: 'NOT_OPEN' })
    expect(transitionInteraction(res.interaction, { type: 'cancel' })).toMatchObject({ ok: false, errorCode: 'STALE_INTERACTION', reason: 'NOT_OPEN' })
  })

  it('answer 携带错误 expectedVersion → STALE_INTERACTION / VERSION_MISMATCH，不消费', () => {
    const state = openClarification({ version: 3 })
    const res = transitionInteraction(state, { type: 'answer', answer: { ok: true }, expectedVersion: 2 })
    expect(res).toMatchObject({ ok: false, errorCode: 'STALE_INTERACTION', reason: 'VERSION_MISMATCH' })
    expect(state.state).toBe('open')
    // 不携带 expectedVersion 时仅按当前状态迁移
    expect(transitionInteraction(state, { type: 'answer', answer: { ok: true } }).ok).toBe(true)
  })

  it('过期表单 answer → EXPIRED', () => {
    const state = openClarification({ expiresAt: '2026-01-01T00:00:00.000Z' })
    expect(transitionInteraction(state, { type: 'answer', answer: {}, now: '2026-01-02T00:00:00.000Z' })).toMatchObject({
      ok: false,
      errorCode: 'STALE_INTERACTION',
      reason: 'EXPIRED',
    })
  })

  it('stale：open → stale（记录原因，版本 +1）；之后不能回答', () => {
    const state = openClarification()
    const res = transitionInteraction(state, { type: 'stale', reason: '批次被新版本替代', now: '2026-01-02T00:00:00.000Z' })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.interaction).toMatchObject({
      state: 'stale',
      version: 2,
      resolvedBy: 'system',
      reason: '批次被新版本替代',
      staleReason: '批次被新版本替代',
      resolvedAt: '2026-01-02T00:00:00.000Z',
    })
    expect(transitionInteraction(res.interaction, { type: 'answer', answer: {} })).toMatchObject({ ok: false, errorCode: 'STALE_INTERACTION', reason: 'NOT_OPEN' })
    expect(transitionInteraction(res.interaction, { type: 'stale' })).toMatchObject({ ok: false, errorCode: 'STALE_INTERACTION' })
  })

  it('cancel：open → cancelled；resolvedBy 可指定；之后不能回答', () => {
    const state = openClarification()
    const res = transitionInteraction(state, { type: 'cancel', reason: '用户取消', resolvedBy: 'user', now: '2026-01-02T00:00:00.000Z' })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.interaction).toMatchObject({ state: 'cancelled', version: 2, resolvedBy: 'user', reason: '用户取消' })
    expect(transitionInteraction(res.interaction, { type: 'answer', answer: {} })).toMatchObject({ ok: false, errorCode: 'STALE_INTERACTION', reason: 'NOT_OPEN' })

    const systemCancel = transitionInteraction(state, { type: 'cancel', reasonCode: 'SUPERSEDED' })
    expect(systemCancel.ok).toBe(true)
    if (systemCancel.ok) {
      expect(systemCancel.interaction.state).toBe('cancelled')
      expect(systemCancel.interaction.resolvedBy).toBe('system')
      expect(systemCancel.interaction.staleReason).toBe('SUPERSEDED')
    }
  })

  it('非法动作/回答内容非对象 → INVALID_ACTION 且不消费', () => {
    const state = openClarification()
    expect(transitionInteraction(state, { type: 'bogus' } as never)).toMatchObject({ ok: false, errorCode: 'INVALID_ACTION' })
    expect(transitionInteraction(state, null as never)).toMatchObject({ ok: false, errorCode: 'INVALID_ACTION' })
    expect(transitionInteraction(state, { type: 'answer', answer: [] as never })).toMatchObject({ ok: false, errorCode: 'INVALID_ACTION' })
    expect(state.state).toBe('open')
  })
})

describe('validateClarificationAnswer', () => {
  const questions: ClarificationQuestion[] = [
    { key: 'scope', kind: 'single', options: [{ id: 'a' }, { id: 'b' }], required: true },
    { key: 'features', kind: 'multi', options: [{ id: 'x' }, { id: 'y' }, { id: 'z' }], required: true },
    { key: 'note', kind: 'text', required: true },
    { key: 'extra', kind: 'text', required: false },
    { key: 'optionalSingle', kind: 'single', options: [{ id: 'o1' }, { id: 'o2' }], required: false },
    { key: 'optionalMulti', kind: 'multi', options: [{ id: 'm1' }, { id: 'm2' }], required: false },
  ]

  it('合法回答：规范化文本去空白、multi 去重、非必答可省略', () => {
    const res = validateClarificationAnswer(
      { answers: { scope: 'a', features: ['x', 'y', 'x'], note: '  需要登录  ', extra: '  可选项  ' } },
      questions,
    )
    expect(res).toEqual({
      ok: true,
      value: { answers: { scope: 'a', features: ['x', 'y'], note: '需要登录', extra: '可选项' } },
    })
    // 非必答留空/省略均可
    expect(validateClarificationAnswer({ answers: { scope: 'b', features: ['z'], note: 'n', extra: '   ' } }, questions).ok).toBe(true)
    expect(validateClarificationAnswer({ answers: { scope: 'b', features: ['z'], note: 'n', optionalMulti: [] } }, questions).ok).toBe(true)
  })

  it('缺必答 → INVALID_OPTION（key 定位）', () => {
    const missingNote = validateClarificationAnswer({ answers: { scope: 'a', features: ['x'] } }, questions)
    expect(missingNote).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', key: 'note' })
    const missingAll = validateClarificationAnswer({ answers: {} }, questions)
    expect(missingAll).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', key: 'scope' })
    const emptyText = validateClarificationAnswer({ answers: { scope: 'a', features: ['x'], note: '   ' } }, questions)
    expect(emptyText).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', key: 'note' })
    const emptyMulti = validateClarificationAnswer({ answers: { scope: 'a', features: [], note: 'n' } }, questions)
    expect(emptyMulti).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', key: 'features' })
  })

  it('未知 key → INVALID_OPTION', () => {
    expect(validateClarificationAnswer({ answers: { scope: 'a', features: ['x'], note: 'n', ghost: 'x' } }, questions)).toMatchObject({
      ok: false,
      errorCode: 'INVALID_OPTION',
      key: 'ghost',
    })
  })

  it('选项非法 / 类型不符：single 只能一个值、multi 必须数组、text 必须字符串', () => {
    const base = { scope: 'a', features: ['x'], note: 'n' }
    expect(validateClarificationAnswer({ answers: { ...base, scope: 'c' } }, questions)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', key: 'scope' })
    // single 提交数组（多值）→ 非法
    expect(validateClarificationAnswer({ answers: { ...base, scope: ['a'] } }, questions)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', key: 'scope' })
    expect(validateClarificationAnswer({ answers: { ...base, scope: 1 } }, questions)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', key: 'scope' })
    // multi 提交字符串 → 非法（要求数组）
    expect(validateClarificationAnswer({ answers: { ...base, features: 'x' } }, questions)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', key: 'features' })
    // multi 含非法选项
    expect(validateClarificationAnswer({ answers: { ...base, features: ['x', 'bad'] } }, questions)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', key: 'features' })
    // text 提交数组
    expect(validateClarificationAnswer({ answers: { ...base, note: ['n'] } }, questions)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', key: 'note' })
    // 非必答若提供则仍需合法
    expect(validateClarificationAnswer({ answers: { ...base, optionalSingle: 'bad' } }, questions)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', key: 'optionalSingle' })
    expect(validateClarificationAnswer({ answers: { ...base, optionalMulti: ['m1', 'bad'] } }, questions)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', key: 'optionalMulti' })
  })

  it('payload 结构非法：非对象 / 缺 answers', () => {
    expect(validateClarificationAnswer(null, questions)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', field: 'payload' })
    expect(validateClarificationAnswer({ answers: [] }, questions)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', field: 'answers' })
    expect(validateClarificationAnswer({}, questions)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', field: 'answers' })
  })
})

describe('validateProposalAnswer', () => {
  const batch = { state: 'open' as const, items: [{ proposalId: 'p1' }, { proposalId: 'p2' }], batchNo: 1 }

  it('select：proposalId 必须在开放批次中；与 feedback 互斥', () => {
    expect(validateProposalAnswer({ action: 'select', proposalId: 'p1' }, batch)).toEqual({ ok: true, value: { action: 'select', proposalId: 'p1' } })
    expect(validateProposalAnswer({ action: 'select', proposalId: 'p3' }, batch)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', field: 'proposalId' })
    expect(validateProposalAnswer({ action: 'select', proposalId: '' }, batch)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION' })
    expect(validateProposalAnswer({ action: 'select', proposalId: 'p1', text: 'x' }, batch)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION' })
    expect(validateProposalAnswer({ action: 'select', proposalId: 'p1', targetId: 'p2' }, batch)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION' })
  })

  it('feedback：空 feedback 拒绝；可针对整批或单项（targetId 必须在批次中）；与 select 互斥', () => {
    expect(validateProposalAnswer({ action: 'feedback', text: '  更快一点  ' }, batch)).toEqual({ ok: true, value: { action: 'feedback', text: '更快一点' } })
    expect(validateProposalAnswer({ action: 'feedback', text: '改这个', targetId: 'p2' }, batch)).toEqual({
      ok: true,
      value: { action: 'feedback', text: '改这个', targetId: 'p2' },
    })
    expect(validateProposalAnswer({ action: 'feedback', text: '   ' }, batch)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', field: 'text' })
    expect(validateProposalAnswer({ action: 'feedback', text: '' }, batch)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION' })
    expect(validateProposalAnswer({ action: 'feedback', text: 'x', targetId: 'p9' }, batch)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', field: 'targetId' })
    expect(validateProposalAnswer({ action: 'feedback', text: 'x', targetId: '' }, batch)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION' })
    expect(validateProposalAnswer({ action: 'feedback', text: 'x', proposalId: 'p1' }, batch)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION' })
  })

  it('批次非 open 一律拒绝；缺省 state 视为 open；非法 action/payload', () => {
    for (const state of ['closed', 'selected'] as const) {
      expect(validateProposalAnswer({ action: 'select', proposalId: 'p1' }, { ...batch, state }), state).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION' })
      expect(validateProposalAnswer({ action: 'feedback', text: 'x' }, { ...batch, state }), state).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION' })
    }
    expect(validateProposalAnswer({ action: 'select', proposalId: 'p1' }, { items: batch.items }).ok).toBe(true)
    expect(validateProposalAnswer({ action: 'other' }, batch)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', field: 'action' })
    expect(validateProposalAnswer(null, batch)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', field: 'payload' })
    expect(validateProposalAnswer({ action: 'feedback', text: 'x', targetId: null }, batch).ok).toBe(true)
  })
})

describe('validateTopicDecisionAnswer', () => {
  const context = { options: [{ optionId: 'a' }, { optionId: 'b' }] }

  it('optionId 存在或 customText 非空，二选一', () => {
    expect(validateTopicDecisionAnswer({ optionId: 'a' }, context)).toEqual({ ok: true, value: { optionId: 'a' } })
    expect(validateTopicDecisionAnswer({ customText: '  自定义方案  ' }, context)).toEqual({ ok: true, value: { customText: '自定义方案' } })
  })

  it('同时提供 / 都不提供 / 非法 optionId / 空 customText 均拒绝', () => {
    expect(validateTopicDecisionAnswer({ optionId: 'a', customText: 'x' }, context)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', field: 'optionId' })
    expect(validateTopicDecisionAnswer({}, context)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION' })
    expect(validateTopicDecisionAnswer({ optionId: 'c' }, context)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', field: 'optionId' })
    expect(validateTopicDecisionAnswer({ optionId: '' }, context)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION' })
    expect(validateTopicDecisionAnswer({ optionId: 5 }, context)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION' })
    expect(validateTopicDecisionAnswer({ customText: '   ' }, context)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', field: 'customText' })
    expect(validateTopicDecisionAnswer({ customText: '' }, context)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION' })
    // optionId 为空串 + customText → 仍视为同时提供（二选一）
    expect(validateTopicDecisionAnswer({ optionId: '', customText: 'x' }, context)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION' })
    expect(validateTopicDecisionAnswer(null, context)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', field: 'payload' })
  })
})

describe('validateReviewAnswer', () => {
  const context = { issues: [{ issueId: 'I-1' }, { issueId: 'I-2' }, { issueId: 'I-3' }], reviewId: 'R-1' }

  it('resolve：至少勾选一项或补充一条；issueId 必须属于该 review；去重保序', () => {
    const both = validateReviewAnswer(
      { action: 'resolve', selectedIssueIds: ['I-1', 'I-1'], additions: ['  补充问题  ', '补充问题', '另一条'] },
      context,
    )
    expect(both).toEqual({
      ok: true,
      value: { action: 'resolve', selectedIssueIds: ['I-1'], additions: ['补充问题', '另一条'] },
    })
    expect(validateReviewAnswer({ action: 'resolve', selectedIssueIds: ['I-2'] }, context)).toEqual({
      ok: true,
      value: { action: 'resolve', selectedIssueIds: ['I-2'], additions: [] },
    })
    expect(validateReviewAnswer({ action: 'resolve', additions: ['只补充'] }, context)).toEqual({
      ok: true,
      value: { action: 'resolve', selectedIssueIds: [], additions: ['只补充'] },
    })
    // 均为空 → 拒绝
    expect(validateReviewAnswer({ action: 'resolve', selectedIssueIds: [], additions: [] }, context)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION' })
    expect(validateReviewAnswer({ action: 'resolve' }, context)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION' })
    // 未知 issueId
    expect(validateReviewAnswer({ action: 'resolve', selectedIssueIds: ['I-9'] }, context)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', field: 'selectedIssueIds' })
    expect(validateReviewAnswer({ action: 'resolve', selectedIssueIds: 'I-1' }, context)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION' })
    expect(validateReviewAnswer({ action: 'resolve', selectedIssueIds: [''] }, context)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION' })
    expect(validateReviewAnswer({ action: 'resolve', additions: ['   '] }, context)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', field: 'additions' })
    expect(validateReviewAnswer({ action: 'resolve', additions: [1] }, context)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION' })
  })

  it('ignore_all：不得混入选项或补充；返回全部 issueId 作为忽略清单', () => {
    expect(validateReviewAnswer({ action: 'ignore_all' }, context)).toEqual({
      ok: true,
      value: { action: 'ignore_all', ignoredIssueIds: ['I-1', 'I-2', 'I-3'] },
    })
    // 空数组可容忍（无选项混入）
    expect(validateReviewAnswer({ action: 'ignore_all', selectedIssueIds: [], additions: [] }, context)).toEqual({
      ok: true,
      value: { action: 'ignore_all', ignoredIssueIds: ['I-1', 'I-2', 'I-3'] },
    })
    expect(validateReviewAnswer({ action: 'ignore_all', selectedIssueIds: ['I-1'] }, context)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', field: 'selectedIssueIds' })
    expect(validateReviewAnswer({ action: 'ignore_all', additions: ['x'] }, context)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', field: 'additions' })
    expect(validateReviewAnswer({ action: 'ignore_all', selectedIssueIds: 'I-1' }, context)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION' })
  })

  it('非法 action / payload', () => {
    expect(validateReviewAnswer({ action: 'pass' }, context)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', field: 'action' })
    expect(validateReviewAnswer(null, context)).toMatchObject({ ok: false, errorCode: 'INVALID_OPTION', field: 'payload' })
  })
})
