import {
  INTERACTION_KINDS,
  type InteractionKind,
  type InteractionState as InteractionLifecycleState,
} from '@se-workflow/contracts'

/**
 * 一次性业务表单（澄清 / 方案 / 裁决 / 审查）的纯状态与校验 helpers。
 *
 * 约定：
 * - 状态：open → resolved（用户回答，一次消费）| stale（对象失效）| cancelled（被新版本/系统取消）；
 *   非 open 状态再次回答 → STALE_INTERACTION；
 * - `version` 为表单自身版本（乐观并发用），`subjectVersion` 为被回答对象（批次/议题/审查）的版本；
 *   `expectedVersion` 与表单 `version` 比较；对象版本由调用方通过 subjectMatches / currentSubjectVersion 传入；
 * - 回答内容校验失败统一返回 `INVALID_OPTION`（中文 message + 可选 key/field），通过时返回规范化后的 `value`。
 */

/** 与 contracts InteractionState 值域一致。 */
export type InteractionFormState = InteractionLifecycleState

export interface InteractionState {
  interactionId: string
  kind: InteractionKind
  subjectId: string
  subjectVersion: number
  state: InteractionFormState
  payload: Record<string, unknown>
  /** 表单自身版本；回答成功后 +1。 */
  version: number
  openedAt: string
  openedSeq?: number
  resolvedAt?: string
  answer?: Record<string, unknown>
  decisionId?: string
  resolvedBy?: 'user' | 'system'
  reason?: string
  /** 可选过期时间（ISO）；过期后不能再回答。 */
  expiresAt?: string
  staleReason?: string
}

export interface CreateInteractionInput {
  interactionId: string
  kind: InteractionKind
  subjectId: string
  subjectVersion: number
  payload: Record<string, unknown>
  /** 表单版本，默认 1。 */
  version?: number
  openedAt?: string
  openedSeq?: number
  expiresAt?: string
  now?: () => Date
}

function assertNonEmptyString(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${label} 不能为空`)
}

/** 创建 open 状态的表单记录（纯构造）。 */
export function createInteractionState(input: CreateInteractionInput): InteractionState {
  assertNonEmptyString(input.interactionId, 'interactionId')
  assertNonEmptyString(input.subjectId, 'subjectId')
  if (!(INTERACTION_KINDS as readonly string[]).includes(input.kind)) {
    throw new Error(`未知的表单类型：${String(input.kind)}`)
  }
  if (!Number.isInteger(input.subjectVersion) || input.subjectVersion < 1) {
    throw new Error('subjectVersion 必须是大于等于 1 的整数')
  }
  const version = input.version ?? 1
  if (!Number.isInteger(version) || version < 1) throw new Error('version 必须是大于等于 1 的整数')
  if (input.payload === null || typeof input.payload !== 'object' || Array.isArray(input.payload)) {
    throw new Error('payload 必须是对象')
  }
  const now = input.now ?? (() => new Date())
  const state: InteractionState = {
    interactionId: input.interactionId,
    kind: input.kind,
    subjectId: input.subjectId,
    subjectVersion: input.subjectVersion,
    state: 'open',
    payload: input.payload,
    version,
    openedAt: input.openedAt ?? now().toISOString(),
  }
  if (input.openedSeq !== undefined) state.openedSeq = input.openedSeq
  if (input.expiresAt !== undefined) state.expiresAt = input.expiresAt
  return state
}

// ── 是否可回答 ──

export type CanAnswerReason = 'NOT_OPEN' | 'KIND_MISMATCH' | 'VERSION_MISMATCH' | 'SUBJECT_STALE' | 'EXPIRED'

export interface CanAnswerOptions {
  kind: InteractionKind
  /** 请求携带的期望表单版本（与 interaction.version 比较）。 */
  expectedVersion: number
  now?: string | number | Date
  /** 调用方核对的对象版本匹配结果；false 表示对象已不是当前版本（STALE_INTERACTION / SUBJECT_STALE）。 */
  subjectMatches?: boolean
  /** 或直接传入对象当前版本，与 interaction.subjectVersion 比较。 */
  currentSubjectVersion?: number
}

export type CanAnswerResult = { ok: true } | { ok: false; errorCode: 'STALE_INTERACTION'; reason: CanAnswerReason; message: string }

function toMillis(value: string | number | Date | undefined): number {
  if (value === undefined) return Date.now()
  if (typeof value === 'number') return value
  if (value instanceof Date) return value.getTime()
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? Date.now() : parsed
}

function canAnswerFail(reason: CanAnswerReason, message: string): CanAnswerResult {
  return { ok: false, errorCode: 'STALE_INTERACTION', reason, message }
}

/**
 * 判断表单当前是否接受该回答请求：
 * - 必须为 open（resolved/stale/cancelled 均 STALE_INTERACTION）；
 * - kind 必须匹配；
 * - expectedVersion 必须等于表单当前 version；
 * - 对象版本匹配（调用方结果或 currentSubjectVersion）；
 * - 未过期（若设置了 expiresAt）。
 */
export function canAnswer(interaction: InteractionState, opts: CanAnswerOptions): CanAnswerResult {
  if (interaction.state !== 'open') {
    return canAnswerFail('NOT_OPEN', `表单已处理（${interaction.state}），不能再次回答`)
  }
  if (opts.kind !== interaction.kind) {
    return canAnswerFail('KIND_MISMATCH', `回答类型 ${String(opts.kind)} 与当前表单类型 ${interaction.kind} 不匹配`)
  }
  if (opts.expectedVersion !== interaction.version) {
    return canAnswerFail('VERSION_MISMATCH', `表单版本已变化（期望 v${opts.expectedVersion}，当前 v${interaction.version}），请刷新后重试`)
  }
  if (opts.subjectMatches === false) {
    return canAnswerFail('SUBJECT_STALE', '回答所针对的对象版本已失效，请基于最新版本重新作答')
  }
  if (opts.currentSubjectVersion !== undefined && opts.currentSubjectVersion !== interaction.subjectVersion) {
    return canAnswerFail('SUBJECT_STALE', '回答所针对的对象版本已变化，请基于最新版本重新作答')
  }
  if (interaction.expiresAt !== undefined) {
    const expires = Date.parse(interaction.expiresAt)
    if (!Number.isNaN(expires) && toMillis(opts.now) > expires) {
      return canAnswerFail('EXPIRED', '表单已过期，请基于最新状态重新作答')
    }
  }
  return { ok: true }
}

// ── 状态迁移 ──

export type InteractionAction =
  | {
      type: 'answer'
      answer: Record<string, unknown>
      /** 可选：携带期望版本，乐观并发校验。 */
      expectedVersion?: number
      decisionId?: string
      now?: string | Date
    }
  | { type: 'stale'; reason?: string; now?: string | Date }
  | { type: 'cancel'; reason?: string; reasonCode?: string; now?: string | Date; resolvedBy?: 'user' | 'system' }

export type InteractionTransitionErrorCode = 'STALE_INTERACTION' | 'INVALID_ACTION'

export type InteractionTransitionResult =
  | { ok: true; interaction: InteractionState; previousState: InteractionFormState }
  | {
      ok: false
      errorCode: InteractionTransitionErrorCode
      reason: 'NOT_OPEN' | 'VERSION_MISMATCH' | 'EXPIRED' | 'INVALID_ACTION'
      message: string
    }

/**
 * 表单状态迁移（纯函数）：
 * - answer：open → resolved（写入 answer/decisionId/resolvedAt，version+1）；一次消费，之后再次回答返回 STALE_INTERACTION；
 * - stale：open → stale（对象失效/被替代）；cancel：open → cancelled（系统或用户取消）；
 * - 只有 open 可以迁移；其它状态一律 STALE_INTERACTION；
 * - answer 携带 expectedVersion 时校验，校验过期时间。
 */
export function transitionInteraction(state: InteractionState, action: InteractionAction): InteractionTransitionResult {
  if (state.state !== 'open') {
    return {
      ok: false,
      errorCode: 'STALE_INTERACTION',
      reason: 'NOT_OPEN',
      message: `表单已处理（${state.state}），不能重复回答或再次关闭`,
    }
  }
  if (!action || typeof action !== 'object') {
    return { ok: false, errorCode: 'INVALID_ACTION', reason: 'INVALID_ACTION', message: '未知的表单动作' }
  }
  const now = action.now === undefined ? new Date() : action.now instanceof Date ? action.now : new Date(action.now)
  const nowMs = Number.isNaN(now.getTime()) ? Date.now() : now.getTime()
  const resolvedAt = new Date(nowMs).toISOString()

  if (action.type === 'answer') {
    if (action.expectedVersion !== undefined && action.expectedVersion !== state.version) {
      return {
        ok: false,
        errorCode: 'STALE_INTERACTION',
        reason: 'VERSION_MISMATCH',
        message: `表单版本已变化（期望 v${action.expectedVersion}，当前 v${state.version}），不能提交回答`,
      }
    }
    if (state.expiresAt !== undefined) {
      const expires = Date.parse(state.expiresAt)
      if (!Number.isNaN(expires) && nowMs > expires) {
        return { ok: false, errorCode: 'STALE_INTERACTION', reason: 'EXPIRED', message: '表单已过期，不能提交回答' }
      }
    }
    if (action.answer === null || typeof action.answer !== 'object' || Array.isArray(action.answer)) {
      return { ok: false, errorCode: 'INVALID_ACTION', reason: 'INVALID_ACTION', message: '回答内容必须是对象' }
    }
    const next: InteractionState = {
      ...state,
      state: 'resolved',
      version: state.version + 1,
      answer: action.answer,
      resolvedAt,
      resolvedBy: 'user',
    }
    if (action.decisionId !== undefined) next.decisionId = action.decisionId
    return { ok: true, interaction: next, previousState: state.state }
  }

  if (action.type === 'stale') {
    const next: InteractionState = {
      ...state,
      state: 'stale',
      version: state.version + 1,
      resolvedAt,
      resolvedBy: 'system',
    }
    if (action.reason !== undefined) {
      next.reason = action.reason
      next.staleReason = action.reason
    }
    return { ok: true, interaction: next, previousState: state.state }
  }

  if (action.type === 'cancel') {
    const next: InteractionState = {
      ...state,
      state: 'cancelled',
      version: state.version + 1,
      resolvedAt,
      resolvedBy: action.resolvedBy ?? 'system',
    }
    if (action.reason !== undefined) next.reason = action.reason
    if (action.reasonCode !== undefined) next.staleReason = action.reasonCode
    return { ok: true, interaction: next, previousState: state.state }
  }

  return { ok: false, errorCode: 'INVALID_ACTION', reason: 'INVALID_ACTION', message: '未知的表单动作' }
}

// ── 回答内容校验 ──

export interface FormValidationOk<T> {
  ok: true
  /** 规范化后的回答（去除首尾空白、multi 去重、resolve 去重等）。 */
  value: T
}

export interface FormValidationErr {
  ok: false
  errorCode: 'INVALID_OPTION'
  message: string
  /** 问题 key / 字段名（便于前端定位）。 */
  key?: string
  field?: string
}

export type FormValidationResult<T> = FormValidationOk<T> | FormValidationErr

function invalid(message: string, extra: { key?: string; field?: string } = {}): FormValidationErr {
  return { ok: false, errorCode: 'INVALID_OPTION', message, ...extra }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

// ── 澄清表单 ──

export interface ClarificationQuestionOption {
  id: string
  label?: string
  description?: string
}

export interface ClarificationQuestion {
  key: string
  prompt?: string
  kind: 'single' | 'multi' | 'text'
  options?: readonly ClarificationQuestionOption[]
  /** 默认 true。 */
  required?: boolean
}

export interface ClarificationAnswerValue {
  answers: Record<string, string | string[]>
}

/**
 * 校验澄清回答：
 * - payload 形如 `{answers: { [questionKey]: string | string[] }}`；
 * - 未知 key、缺必答、空值、选项非法、single 提交数组/多值、multi 非数组/空/含非法选项均 INVALID_OPTION；
 * - text 去首尾空白；multi 去重；非必答问题可省略或留空。
 */
export function validateClarificationAnswer(
  payload: unknown,
  questions: readonly ClarificationQuestion[],
): FormValidationResult<ClarificationAnswerValue> {
  if (!isPlainObject(payload)) return invalid('澄清回答必须是对象', { field: 'payload' })
  const answers = payload.answers
  if (!isPlainObject(answers)) return invalid('澄清回答缺少 answers 对象', { field: 'answers' })

  const questionMap = new Map<string, ClarificationQuestion>()
  for (const q of questions) {
    if (q && typeof q.key === 'string') questionMap.set(q.key, q)
  }
  for (const key of Object.keys(answers)) {
    if (!questionMap.has(key)) return invalid(`回答包含未知问题 key：${key}`, { key })
  }

  const normalized: Record<string, string | string[]> = {}
  for (const question of questions) {
    const key = question.key
    const required = question.required !== false
    const present = hasOwn(answers, key) && answers[key] !== undefined && answers[key] !== null
    const raw = present ? answers[key] : undefined
    const isEmptyValue =
      raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '') || (Array.isArray(raw) && raw.length === 0)

    if (isEmptyValue) {
      if (required) return invalid(`问题 ${key} 为必答，不能留空`, { key })
      continue
    }

    const optionIds = new Set((question.options ?? []).map((o) => o.id))
    if (question.kind === 'text') {
      if (typeof raw !== 'string') return invalid(`问题 ${key} 是文本题，回答必须是字符串`, { key })
      const trimmed = raw.trim()
      if (trimmed === '') {
        if (required) return invalid(`问题 ${key} 为必答，不能留空`, { key })
        continue
      }
      normalized[key] = trimmed
      continue
    }
    if (question.kind === 'single') {
      if (typeof raw !== 'string') return invalid(`问题 ${key} 是单选题，只能提交一个选项值`, { key })
      if (!optionIds.has(raw)) return invalid(`问题 ${key} 的选项非法：${raw}`, { key })
      normalized[key] = raw
      continue
    }
    if (question.kind === 'multi') {
      if (!Array.isArray(raw)) return invalid(`问题 ${key} 是多选题，回答必须是选项数组`, { key })
      const picked: string[] = []
      for (const item of raw) {
        if (typeof item !== 'string' || !optionIds.has(item)) {
          return invalid(`问题 ${key} 的选项非法：${String(item)}`, { key })
        }
        if (!picked.includes(item)) picked.push(item)
      }
      if (picked.length === 0) {
        if (required) return invalid(`问题 ${key} 为必答，至少选择一项`, { key })
        continue
      }
      normalized[key] = picked
      continue
    }
    return invalid(`问题 ${key} 的类型非法：${String((question as { kind?: unknown }).kind)}`, { key })
  }
  return { ok: true, value: { answers: normalized } }
}

// ── 方案确认表单 ──

export interface ProposalBatchInfo {
  /** 批次状态；open 才能回答（缺省视为 open，由调用方保证）。 */
  state?: 'open' | 'closed' | 'selected'
  items: readonly { proposalId: string }[]
  batchNo?: number
}

export type ProposalAnswerValue =
  | { action: 'select'; proposalId: string }
  | { action: 'feedback'; text: string; targetId?: string }

/**
 * 校验方案回答：
 * - select 与 feedback 互斥（不能同时带 proposalId 与 text/feedback 字段）；
 * - select：proposalId 必须在开放批次中；批次非 open 时拒绝；
 * - feedback：text 去空白后非空；可带 targetId（针对单个方案），提供时必须在批次中；
 * - 空 feedback / 空 proposalId / 非法 action → INVALID_OPTION。
 */
export function validateProposalAnswer(payload: unknown, batch: ProposalBatchInfo): FormValidationResult<ProposalAnswerValue> {
  if (!isPlainObject(payload)) return invalid('方案回答必须是对象', { field: 'payload' })
  if (batch.state !== undefined && batch.state !== 'open') {
    return invalid('方案批次已关闭，不能提交选择或反馈', { field: 'batch' })
  }
  const ids = new Set((batch.items ?? []).map((item) => item.proposalId))
  const action = payload.action
  if (action !== 'select' && action !== 'feedback') {
    return invalid('方案回答的 action 必须是 select 或 feedback', { field: 'action' })
  }
  if (action === 'select') {
    if (hasOwn(payload, 'text') || hasOwn(payload, 'targetId')) {
      return invalid('选择方案与提交反馈互斥，不能同时提交', { field: 'action' })
    }
    const proposalId = payload.proposalId
    if (typeof proposalId !== 'string' || proposalId.trim() === '') {
      return invalid('选择方案必须提供非空 proposalId', { field: 'proposalId' })
    }
    if (!ids.has(proposalId)) return invalid(`proposalId 不在当前开放批次中：${proposalId}`, { field: 'proposalId' })
    return { ok: true, value: { action: 'select', proposalId } }
  }
  // feedback
  if (hasOwn(payload, 'proposalId')) {
    return invalid('提交反馈与选择方案互斥，不能同时携带 proposalId', { field: 'proposalId' })
  }
  const text = payload.text
  if (typeof text !== 'string' || text.trim() === '') {
    return invalid('反馈内容不能为空', { field: 'text' })
  }
  const trimmed = text.trim()
  const value: ProposalAnswerValue = { action: 'feedback', text: trimmed }
  if (payload.targetId !== undefined && payload.targetId !== null) {
    if (typeof payload.targetId !== 'string' || payload.targetId.trim() === '') {
      return invalid('targetId 必须是非空字符串', { field: 'targetId' })
    }
    if (!ids.has(payload.targetId)) return invalid(`targetId 不在当前开放批次中：${payload.targetId}`, { field: 'targetId' })
    value.targetId = payload.targetId
  }
  return { ok: true, value }
}

// ── 议题裁决表单 ──

export interface TopicDecisionContext {
  options: readonly { optionId: string }[]
}

export type TopicDecisionAnswerValue = { optionId: string } | { customText: string }

/**
 * 校验议题裁决回答：optionId（必须存在于选项）或 customText（非空）二选一，不能同时提供，也不能都为空。
 * 返回规范化值（customText 去首尾空白）。
 */
export function validateTopicDecisionAnswer(
  payload: unknown,
  context: TopicDecisionContext,
): FormValidationResult<TopicDecisionAnswerValue> {
  if (!isPlainObject(payload)) return invalid('裁决回答必须是对象', { field: 'payload' })
  const hasOption = hasOwn(payload, 'optionId') && payload.optionId !== undefined && payload.optionId !== null
  const hasCustom = hasOwn(payload, 'customText') && payload.customText !== undefined && payload.customText !== null
  if (hasOption && hasCustom) return invalid('optionId 与 customText 只能二选一，不能同时提供', { field: 'optionId' })
  if (!hasOption && !hasCustom) return invalid('裁决回答必须提供 optionId 或 customText', { field: 'optionId' })
  if (hasOption) {
    const optionId = payload.optionId
    if (typeof optionId !== 'string' || optionId.trim() === '') return invalid('optionId 必须是非空字符串', { field: 'optionId' })
    const ids = new Set((context.options ?? []).map((o) => o.optionId))
    if (!ids.has(optionId)) return invalid(`optionId 不在当前裁决选项中：${optionId}`, { field: 'optionId' })
    return { ok: true, value: { optionId } }
  }
  const customText = payload.customText
  if (typeof customText !== 'string' || customText.trim() === '') {
    return invalid('自定义意见不能为空', { field: 'customText' })
  }
  return { ok: true, value: { customText: customText.trim() } }
}

// ── 审查处置表单 ──

export interface ReviewIssueLike {
  issueId: string
}

export interface ReviewAnswerContext {
  /** 当前审查的意见列表（issueId 集合）。 */
  issues: readonly ReviewIssueLike[]
  reviewId?: string
}

export type ReviewAnswerValue =
  | { action: 'resolve'; selectedIssueIds: string[]; additions: string[] }
  | { action: 'ignore_all'; ignoredIssueIds: string[] }

/**
 * 校验审查处置回答：
 * - resolve：selectedIssueIds 与 additions 合并后必须非空（至少勾选一项或补充一条）；
 *   selectedIssueIds 每个必须属于该 review；additions 每条去空白后非空；均去重保序；
 * - ignore_all：不得混入非空的 selectedIssueIds / additions；返回该 review 全部 issueId 作为 ignoredIssueIds；
 * - 返回的 selected/additions 仍是字符串数组（issue 对象由 server 统一组装）。
 */
export function validateReviewAnswer(payload: unknown, context: ReviewAnswerContext): FormValidationResult<ReviewAnswerValue> {
  if (!isPlainObject(payload)) return invalid('审查回答必须是对象', { field: 'payload' })
  const action = payload.action
  if (action !== 'resolve' && action !== 'ignore_all') {
    return invalid('审查回答的 action 必须是 resolve 或 ignore_all', { field: 'action' })
  }
  const issueIds = new Set((context.issues ?? []).map((issue) => issue.issueId))

  if (action === 'ignore_all') {
    const selected = payload.selectedIssueIds
    const additions = payload.additions
    if (selected !== undefined && (!Array.isArray(selected) || selected.length > 0)) {
      return invalid('ignore_all 不能混入勾选的问题', { field: 'selectedIssueIds' })
    }
    if (additions !== undefined && (!Array.isArray(additions) || additions.length > 0)) {
      return invalid('ignore_all 不能混入补充问题', { field: 'additions' })
    }
    return {
      ok: true,
      value: { action: 'ignore_all', ignoredIssueIds: (context.issues ?? []).map((issue) => issue.issueId) },
    }
  }

  // resolve
  const rawSelected = payload.selectedIssueIds
  if (rawSelected !== undefined && !Array.isArray(rawSelected)) {
    return invalid('selectedIssueIds 必须是字符串数组', { field: 'selectedIssueIds' })
  }
  const selected: string[] = []
  for (const item of (rawSelected as unknown[] | undefined) ?? []) {
    if (typeof item !== 'string' || item.trim() === '') {
      return invalid('selectedIssueIds 含非法项', { field: 'selectedIssueIds' })
    }
    if (!issueIds.has(item)) return invalid(`issueId 不属于当前审查：${item}`, { field: 'selectedIssueIds' })
    if (!selected.includes(item)) selected.push(item)
  }
  const rawAdditions = payload.additions
  if (rawAdditions !== undefined && !Array.isArray(rawAdditions)) {
    return invalid('additions 必须是字符串数组', { field: 'additions' })
  }
  const additions: string[] = []
  for (const item of (rawAdditions as unknown[] | undefined) ?? []) {
    if (typeof item !== 'string' || item.trim() === '') {
      return invalid('additions 不能包含空内容或非字符串项', { field: 'additions' })
    }
    const trimmed = item.trim()
    if (!additions.includes(trimmed)) additions.push(trimmed)
  }
  if (selected.length === 0 && additions.length === 0) {
    return invalid('退回修改至少需要勾选一个问题或补充一条问题；若全部接受请显式选择全部忽略', { field: 'selectedIssueIds' })
  }
  return { ok: true, value: { action: 'resolve', selectedIssueIds: selected, additions } }
}
