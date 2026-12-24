import {
  redactSecrets,
  type ArtifactKind,
  type ReviewIssue,
  type RunRecord,
  type ToolResult,
} from '@se-workflow/contracts'
import {
  validateClarificationAnswer,
  validateProposalAnswer,
  validateReviewAnswer,
  validateTopicDecisionAnswer,
} from '@se-workflow/interaction'
import type { InteractionRow, Store } from '@se-workflow/storage'
import { nextTopicAction, validateReviewResolution } from '@se-workflow/workflow'
import { ApiError } from './errors.js'
import type { Runtime } from './runtime.js'

export interface AnswerInput {
  kind: string
  expectedVersion: number
  payload: Record<string, unknown>
}

export interface AnswerResult {
  interactionId: string
  state: 'resolved'
  decisionId?: string
}

function validationError(message: string, details?: Record<string, unknown>): ApiError {
  return new ApiError('VALIDATION_ERROR', message, details, 422)
}

function stale(message: string, details?: Record<string, unknown>): ApiError {
  return new ApiError('STALE_INTERACTION', message, details, 409)
}

function toolCallResultSummary(text: string): string {
  return redactSecrets(text).replace(/\s+/g, ' ').trim().slice(0, 500)
}

/**
 * 用户回答一次性业务表单：校验对象版本/kind、题型、选项合法性，事务内落业务状态与事件、补写待处理工具结果，
 * 再按阶段调度下一步（回到群聊复议 / 进入设计 / 追加修复任务 / 交付）。同一请求只消费一次。
 */
export async function applyInteractionAnswer(runtime: Runtime, runId: string, interactionId: string, input: AnswerInput): Promise<AnswerResult> {
  const store = runtime.store
  const run = store.getRun(runId)
  if (!run) throw new ApiError('NOT_FOUND', `运行不存在：${runId}`)
  const interaction = store.getInteraction(runId, interactionId)
  if (!interaction) throw new ApiError('NOT_FOUND', `表单不存在：${interactionId}`)
  if (interaction.state !== 'open') {
    throw stale(`表单已处理或失效（当前状态 ${interaction.state}），不能重复提交；请刷新查看最新待办。`, { state: interaction.state })
  }
  if (interaction.version !== input.expectedVersion) {
    throw stale(`表单版本已变化：期望 ${input.expectedVersion}，当前 ${interaction.version}；请刷新后重试。`, { currentVersion: interaction.version })
  }
  if (interaction.kind !== input.kind) {
    throw stale(`表单类型不匹配：当前是 ${interaction.kind}，提交的是 ${input.kind}。`, { currentKind: interaction.kind })
  }
  if (run.status === 'paused' || run.status === 'pausing') {
    throw new ApiError('CONFLICT', '运行已暂停；请先恢复运行再处理表单', { status: run.status })
  }
  if (['completed', 'cancelled', 'failed'].includes(run.status)) {
    throw new ApiError('CONFLICT', `运行已结束（${run.status}），表单已失效`)
  }
  if (run.status === 'cancelling' || run.status === 'recovering') {
    throw new ApiError('CONFLICT', `运行处于 ${run.status}，暂不能处理表单`)
  }

  switch (interaction.kind) {
    case 'clarification':
      return answerClarification(runtime, run, interaction, input)
    case 'proposal':
      return answerProposal(runtime, run, interaction, input)
    case 'topic_decision':
      return answerTopicDecision(runtime, run, interaction, input)
    case 'requirement_review':
      return answerReview(runtime, run, interaction, input, 'requirements')
    case 'code_review':
      return answerReview(runtime, run, interaction, input, 'code')
    default:
      throw new ApiError('BAD_REQUEST', `未知表单类型：${interaction.kind}`)
  }
}

// ───────────────────────── 澄清 ─────────────────────────

function answerClarification(runtime: Runtime, run: RunRecord, interaction: InteractionRow, input: AnswerInput): AnswerResult {
  const store = runtime.store
  const runId = run.runId
  const questions = (interaction.payload.questions as Array<{ questionId?: string; key: string; prompt?: string; kind: 'single' | 'multi' | 'text'; options?: Array<{ id: string; label?: string }>; required?: boolean }>) ?? []
  const incoming = (input.payload.answers as Record<string, unknown> | undefined) ?? {}
  if (incoming === null || typeof incoming !== 'object' || Array.isArray(incoming)) throw validationError('澄清回答缺少 answers 对象')
  const allowedKeys = new Set<string>()
  for (const q of questions) {
    if (q.questionId) allowedKeys.add(q.questionId)
    allowedKeys.add(q.key)
  }
  for (const k of Object.keys(incoming)) {
    if (!allowedKeys.has(k)) throw validationError(`回答包含未知问题：${k}`, { field: k })
  }
  const forValidator: Record<string, unknown> = {}
  for (const q of questions) {
    const v = incoming[q.questionId ?? q.key] !== undefined ? incoming[q.questionId ?? q.key] : incoming[q.key]
    if (v !== undefined) forValidator[q.key] = v
  }
  const verdict = validateClarificationAnswer({ answers: forValidator }, questions)
  if (!verdict.ok) throw validationError(verdict.message, { field: verdict.field, key: verdict.key })
  const normalizedByQid: Record<string, string | string[]> = {}
  for (const q of questions) {
    const val = verdict.value.answers[q.key]
    if (val !== undefined) normalizedByQid[q.questionId ?? q.key] = val
  }
  const answer = { answers: normalizedByQid }
  const summary = `用户已回答澄清问题：${Object.entries(normalizedByQid)
    .map(([k, v]) => `${k}=${Array.isArray(v) ? v.join('、') : v}`)
    .join('；')}`

  const phaseBefore = store.getRun(runId)!.phase
  store.tx(() => {
    const tool = store.getToolCallByInteraction(runId, interaction.interactionId)
    store.resolveInteraction(runId, interaction.interactionId, { state: 'resolved', answer })
    runtime.appendEvent(runId, 'interaction.resolved', { interactionId: interaction.interactionId, kind: 'clarification', state: 'resolved', answer, resolvedBy: 'user' })
    const followUp =
      phaseBefore === 'clarify'
        ? '请基于答复提出 1～3 个备选方案（先输出方案正文块，再调用 present_proposals）；如仍有影响方案的关键歧义，也可先再次调用 ask_user 追问。'
        : '这是方案提出前的补充澄清。如仍有影响方案的关键歧义，可再次调用 ask_user 追问；否则请基于全部答复提出 1～3 个备选方案（先输出方案正文块，再调用 present_proposals）。'
    if (tool) runtime.resolvePendingTool(runId, tool, { ok: true, summary: `${summary}。${followUp}`, data: { answers: normalizedByQid, phase: phaseBefore === 'clarify' ? 'propose' : phaseBefore } }, 'ok')
    if (phaseBefore === 'clarify') {
      runtime.setPhaseTx(runId, 'propose', { finishNodes: true, summary: '已收到澄清答复，进入方案提出' })
    }
    runtime.setRunActiveIfWaitingTx(runId)
  })
  runtime.resumeAfterInteractionTool(runId, interaction.interactionId)
  runtime.maybeSetWaiting(runId)
  return { interactionId: interaction.interactionId, state: 'resolved' }
}

// ───────────────────────── 方案确认 ─────────────────────────

function answerProposal(runtime: Runtime, run: RunRecord, interaction: InteractionRow, input: AnswerInput): AnswerResult {
  const store = runtime.store
  const runId = run.runId
  const batchNo = Number(interaction.payload.batchNo)
  const batches = store.getBatches(runId)
  const batch = batches.find((b) => b.batchNo === batchNo)
  if (!batch) throw new ApiError('NOT_FOUND', `方案批次不存在：${batchNo}`)
  const verdict = validateProposalAnswer(input.payload, { state: batch.state as 'open' | 'closed' | 'selected', items: batch.proposals.map((p) => ({ proposalId: p.proposalId })), batchNo })
  if (!verdict.ok) throw validationError(verdict.message, { field: verdict.field })
  const value = verdict.value

  if (value.action === 'select') {
    const chosen = batch.proposals.find((p) => p.proposalId === value.proposalId)!
    const toolResult: ToolResult = {
      ok: true,
      summary: `用户已确认方案 ${chosen.proposalId}「${chosen.title}」。进入 roster 阶段：请先用 list_roles 查看角色，必要时 create_discussion_role，然后调用 select_participants 选择参会者与议程。`,
      data: { action: 'select', batchNo, proposalId: chosen.proposalId, title: chosen.title, next: 'roster' },
    }
    store.tx(() => {
      const tool = store.getToolCallByInteraction(runId, interaction.interactionId)
      store.closeBatch(runId, batchNo, 'selected')
      runtime.appendEvent(runId, 'proposal.batch.closed', { batchNo, reason: 'selected' })
      runtime.appendEvent(runId, 'proposal.selected', { batchNo, proposalId: chosen.proposalId, title: chosen.title })
      store.resolveInteraction(runId, interaction.interactionId, { state: 'resolved', answer: { action: 'select', proposalId: chosen.proposalId } })
      runtime.appendEvent(runId, 'interaction.resolved', { interactionId: interaction.interactionId, kind: 'proposal', state: 'resolved', answer: { action: 'select', proposalId: chosen.proposalId }, resolvedBy: 'user' })
      if (tool) runtime.resolvePendingTool(runId, tool, toolResult, 'ok')
      runtime.setPhaseTx(runId, 'roster', { finishNodes: true, summary: `确认方案 ${chosen.proposalId}「${chosen.title}」` })
      runtime.setRunActiveIfWaitingTx(runId)
    })
    runtime.resumeAfterInteractionTool(runId, interaction.interactionId)
    runtime.maybeSetWaiting(runId)
    return { interactionId: interaction.interactionId, state: 'resolved' }
  }

  const feedback = value.text
  const nextBatchNo = store.nextBatchNo(runId)
  const toolResult: ToolResult = {
    ok: true,
    summary: `用户对第 ${batchNo} 批方案提出反馈：${feedback}${value.targetId ? `（针对方案 ${value.targetId}）` : ''}。请说明本版改动与保留的取舍，重新输出方案正文块（往期正文块仍可读取，新方案请输出新正文并用新块引用），然后调用 present_proposals 发布第 ${nextBatchNo} 批方案。`,
    data: { action: 'feedback', batchNo, text: feedback, ...(value.targetId ? { targetId: value.targetId } : {}), nextBatchNo },
  }
  store.tx(() => {
    const tool = store.getToolCallByInteraction(runId, interaction.interactionId)
    store.closeBatch(runId, batchNo, 'closed')
    runtime.appendEvent(runId, 'proposal.batch.closed', { batchNo, reason: 'feedback' })
    store.resolveInteraction(runId, interaction.interactionId, { state: 'resolved', answer: { action: 'feedback', text: feedback, ...(value.targetId ? { targetId: value.targetId } : {}) } })
    runtime.appendEvent(runId, 'interaction.resolved', { interactionId: interaction.interactionId, kind: 'proposal', state: 'resolved', answer: { action: 'feedback', text: feedback, ...(value.targetId ? { targetId: value.targetId } : {}) }, resolvedBy: 'user' })
    if (tool) runtime.resolvePendingTool(runId, tool, toolResult, 'ok')
    // 反馈关闭当前批次：choose → propose（新批次由下一回合编写）
    runtime.setPhaseTx(runId, 'propose', { finishNodes: false, summary: `第 ${batchNo} 批方案收到用户反馈，重新提案` })
    runtime.setRunActiveIfWaitingTx(runId)
  })
  runtime.resumeAfterInteractionTool(runId, interaction.interactionId)
  runtime.maybeSetWaiting(runId)
  return { interactionId: interaction.interactionId, state: 'resolved' }
}

// ───────────────────────── 议题裁决 ─────────────────────────

function answerTopicDecision(runtime: Runtime, run: RunRecord, interaction: InteractionRow, input: AnswerInput): AnswerResult {
  const store = runtime.store
  const runId = run.runId
  const options = (interaction.payload.options as Array<{ optionId: string; label: string }>) ?? []
  const verdict = validateTopicDecisionAnswer(input.payload, { options })
  if (!verdict.ok) throw validationError(verdict.message, { field: verdict.field })
  const topicId = String(interaction.payload.topicId ?? interaction.subjectId)
  let optionId: string | undefined
  let text: string
  let answer: Record<string, unknown>
  if ('optionId' in verdict.value) {
    optionId = verdict.value.optionId
    text = options.find((o) => o.optionId === optionId)?.label ?? optionId
    answer = { optionId }
  } else {
    text = verdict.value.customText
    answer = { customText: text }
  }
  if (text.trim().length === 0) throw validationError('裁决文本不能为空')
  const priorDecisions = store.listDecisions(runId).filter((d) => d.topicId === topicId)
  const supersedes = priorDecisions.length > 0 ? priorDecisions.map((d) => d.decisionId) : undefined
  let decisionId = ''
  store.tx(() => {
    const tool = store.getToolCallByInteraction(runId, interaction.interactionId)
    decisionId = `DEC-${String(store.nextDecisionNo(runId)).padStart(2, '0')}`
    store.resolveInteraction(runId, interaction.interactionId, { state: 'resolved', answer, decisionId })
    store.insertDecision({ runId, decisionId, interactionId: interaction.interactionId, topicId, kind: 'topic', ...(optionId ? { optionId } : {}), text, ...(supersedes ? { supersedes } : {}), atSeq: store.getLastSeq(runId) + 1 })
    runtime.appendEvent(runId, 'decision.made', { decisionId, interactionId: interaction.interactionId, topicId, ...(optionId ? { optionId } : {}), text, ...(supersedes ? { supersedes } : {}) })
    runtime.appendEvent(runId, 'interaction.resolved', { interactionId: interaction.interactionId, kind: 'topic_decision', state: 'resolved', answer, decisionId, resolvedBy: 'user' })
    if (tool) {
      runtime.resolvePendingTool(runId, tool, {
        ok: true,
        summary: `用户已作出裁决 ${decisionId}：${text}。该决定约束后续条款与设计，不得擅自恢复被否决的方向。请继续处理下一议题或撰写完整需求。`,
        data: { decisionId, topicId, text, ...(optionId ? { optionId } : {}) },
      }, 'ok')
    }
    store.updateTopic(runId, topicId, { status: 'closed', outcome: 'decided', decisionId, closedAt: runtime.nowIso() })
    runtime.appendEvent(runId, 'topic.closed', { topicId, outcome: 'decided', decisionId })
    runtime.setPhaseTx(runId, 'next_topic', { topicId, finishNodes: true, summary: `用户裁决 ${decisionId}：${text}` })
    runtime.setRunActiveIfWaitingTx(runId)
  })
  runtime.resumeAfterInteractionTool(runId, interaction.interactionId)
  runtime.maybeSetWaiting(runId)
  return { interactionId: interaction.interactionId, state: 'resolved', decisionId }
}

// ───────────────────────── 审查处置 ─────────────────────────

function nextIssuePrefix(scope: 'requirements' | 'code'): 'Q' | 'C' {
  return scope === 'requirements' ? 'Q' : 'C'
}

function answerReview(runtime: Runtime, run: RunRecord, interaction: InteractionRow, input: AnswerInput, scope: 'requirements' | 'code'): Promise<AnswerResult> {
  return answerReviewAsync(runtime, run, interaction, input, scope)
}

async function answerReviewAsync(runtime: Runtime, run: RunRecord, interaction: InteractionRow, input: AnswerInput, scope: 'requirements' | 'code'): Promise<AnswerResult> {
  const store = runtime.store
  const runId = run.runId
  const reviewId = String(interaction.payload.reviewId ?? interaction.subjectId)
  const review = store.getReview(runId, reviewId)
  if (!review) throw new ApiError('NOT_FOUND', `审查记录不存在：${reviewId}`)
  if (review.scope !== scope) throw stale('审查范围与表单不一致')
  const reviewerIssues = store.listIssues(runId, reviewId)
  const verdict = validateReviewAnswer(input.payload, { issues: reviewerIssues.map((i) => ({ issueId: i.issueId })), reviewId })
  if (!verdict.ok) throw validationError(verdict.message, { field: verdict.field })
  const value = verdict.value
  const artifactVersionId = review.artifactVersionId
  const changeSetId = review.changeSetId
  const prefix = nextIssuePrefix(scope)

  if (value.action === 'ignore_all') {
    // 代码审查：审查后对象已变 → 更新差异并重新审查，旧忽略记录保留历史
    let changedAfterReview = false
    let newChangeSetId: string | undefined
    if (scope === 'code' && changeSetId) {
      const reviewed = store.getChangeSet(runId, changeSetId)
      if (reviewed) {
        const still = await runtime.changeSetStillCurrent(runId, reviewed)
        if (!still.current) {
          changedAfterReview = true
          newChangeSetId = still.newChangeSet?.changeSetId ?? store.listChangeSets(runId).at(-1)?.changeSetId
        }
      }
    }
    let toolSummary: string
    if (changedAfterReview) {
      toolSummary = `用户选择忽略全部旧审查问题，但审查后代码已变化（新变更集 ${newChangeSetId}）；旧忽略记录保留历史，将基于新差异重新审查，不能套用旧审查结论。`
    } else if (scope === 'requirements') {
      toolSummary = `用户显式忽略全部 ${reviewerIssues.length} 个需求审查问题；需求版本 ${review.artifactVersionLabel ?? review.subjectVersion} 放行，忽略记录随交付清单保留。`
    } else {
      toolSummary = `用户显式忽略全部 ${reviewerIssues.length} 个代码审查问题；风险随交付清单交付，审查记录保留。`
    }
    store.tx(() => {
      const tool = store.getToolCallByInteraction(runId, interaction.interactionId)
      store.resolveReview(runId, reviewId, { state: 'ignored', ignoredIssueIds: value.ignoredIssueIds })
      store.insertResolution({ runId, reviewId, interactionId: interaction.interactionId, action: 'ignored' })
      runtime.appendEvent(runId, 'review.resolved', { reviewId, scope, action: 'ignored', ignoredIssueIds: value.ignoredIssueIds, ...(artifactVersionId ? { artifactVersionId } : {}), ...(changeSetId ? { changeSetId } : {}) })
      store.resolveInteraction(runId, interaction.interactionId, { state: 'resolved', answer: { action: 'ignore_all' } })
      runtime.appendEvent(runId, 'interaction.resolved', { interactionId: interaction.interactionId, kind: scope === 'requirements' ? 'requirement_review' : 'code_review', state: 'resolved', answer: { action: 'ignore_all' }, resolvedBy: 'user' })
      if (tool) runtime.resolvePendingTool(runId, tool, { ok: true, summary: toolSummary, data: { action: 'ignore_all', ignoredIssueIds: value.ignoredIssueIds, ...(newChangeSetId ? { changeSetId: newChangeSetId } : {}) } }, 'ok')
      if (scope === 'requirements') {
        runtime.setPhaseTx(runId, 'design', { finishNodes: true, summary: '用户全部忽略需求审查问题，放行进入设计' })
      } else if (changedAfterReview) {
        runtime.setPhaseTx(runId, 'review_code', { finishNodes: true, summary: `审查后文件变化，基于 ${newChangeSetId ?? '新变更集'} 重新审查` })
      } else {
        runtime.setPhaseTx(runId, 'deliver', { finishNodes: true, summary: '用户全部忽略代码审查问题，风险随清单交付' })
      }
      runtime.setRunActiveIfWaitingTx(runId)
    })
    runtime.resumeAfterInteractionTool(runId, interaction.interactionId)
    runtime.maybeSetWaiting(runId)
    return { interactionId: interaction.interactionId, state: 'resolved' }
  }

  // resolve：勾选问题 + 用户补充问题
  const selectedIssueIds = value.selectedIssueIds
  const additions = value.additions
  const nextNo = store.nextIssueNo(runId, prefix)
  const userIssues: ReviewIssue[] = additions.map((text, i) => ({
    issueId: `${prefix}-${nextNo + i}`,
    location: '用户补充',
    title: text.length > 80 ? `${text.slice(0, 79)}…` : text,
    impact: '用户补充的问题需要在修订中处理',
    evidence: '用户审查补充',
    suggestion: text,
    severity: 'medium',
    origin: 'user',
  }))
  const allIssues: ReviewIssue[] = [...reviewerIssues, ...userIssues]
  const issueRefs = [...selectedIssueIds, ...userIssues.map((i) => i.issueId)]

  if (scope === 'requirements') {
    const latestReq = store.getLatestArtifactVersion(runId, 'requirements')
    const latestCycle = store.getLatestCycle(runId)
    const threadId = latestCycle?.threadId ?? 'H-1'
    const newCycleNo = (latestCycle?.cycleNo ?? 1) + 1
    store.tx(() => {
      const tool = store.getToolCallByInteraction(runId, interaction.interactionId)
      for (const issue of userIssues) store.insertIssue({ runId, reviewId, issue })
      store.resolveReview(runId, reviewId, { state: 'revise', selectedIssueIds, additions, ignoredIssueIds: [] })
      store.insertResolution({ runId, reviewId, interactionId: interaction.interactionId, action: 'revise', selectedIssueIds, additions })
      runtime.appendEvent(runId, 'review.submitted', {
        reviewId,
        scope,
        subjectVersion: review.subjectVersion,
        ...(latestReq ? { artifactVersionId: latestReq.versionId, artifactVersionLabel: latestReq.versionLabel } : {}),
        issues: allIssues,
      }, { agentId: review.reviewerAgentId })
      runtime.appendEvent(runId, 'review.resolved', {
        reviewId,
        scope,
        action: 'revise',
        selectedIssueIds,
        additions,
        ...(latestReq ? { artifactVersionId: latestReq.versionId } : {}),
        cycleNo: newCycleNo,
      })
      store.resolveInteraction(runId, interaction.interactionId, { state: 'resolved', answer: { action: 'resolve', selectedIssueIds, additions } })
      runtime.appendEvent(runId, 'interaction.resolved', { interactionId: interaction.interactionId, kind: 'requirement_review', state: 'resolved', answer: { action: 'resolve', selectedIssueIds, additions }, resolvedBy: 'user' })
      if (tool) {
        runtime.resolvePendingTool(runId, tool, {
          ok: true,
          summary: `用户已处理需求审查意见：勾选 ${selectedIssueIds.join('、') || '无'}，补充 ${additions.length} 项。原群聊线程 ${threadId} 将开始第 ${newCycleNo} 次复议（cycle ${newCycleNo}），重新选人、只重开相关议题，产出完整新版需求后再审。`,
          data: { action: 'resolve', selectedIssueIds, additions, threadId, cycleNo: newCycleNo, issueRefs },
        }, 'ok')
      }
      store.createCycle(runId, threadId, newCycleNo, { issueRefs: [...new Set(issueRefs)], ...(latestReq ? { previousVersion: latestReq.versionLabel } : {}) })
      runtime.appendEvent(runId, 'cycle.started', { threadId, cycleNo: newCycleNo, issueRefs: [...new Set(issueRefs)], ...(latestReq ? { previousVersion: latestReq.versionLabel } : {}) })
      runtime.setPhaseTx(runId, 'roster', { finishNodes: true, summary: `复议 cycle ${newCycleNo}：${issueRefs.join('、')}` })
      runtime.setRunActiveIfWaitingTx(runId)
    })
    runtime.resumeAfterInteractionTool(runId, interaction.interactionId)
    runtime.maybeSetWaiting(runId)
    return { interactionId: interaction.interactionId, state: 'resolved' }
  }

  // 代码审查 resolve：追加修复任务回编排器
  store.tx(() => {
    const tool = store.getToolCallByInteraction(runId, interaction.interactionId)
    for (const issue of userIssues) store.insertIssue({ runId, reviewId, issue })
    store.resolveReview(runId, reviewId, { state: 'revise', selectedIssueIds, additions, ignoredIssueIds: [] })
    store.insertResolution({ runId, reviewId, interactionId: interaction.interactionId, action: 'revise', selectedIssueIds, additions })
    runtime.appendEvent(runId, 'review.submitted', {
      reviewId,
      scope,
      subjectVersion: review.subjectVersion,
      ...(changeSetId ? { changeSetId } : {}),
      issues: allIssues,
    }, { agentId: review.reviewerAgentId })
    runtime.appendEvent(runId, 'review.resolved', {
      reviewId,
      scope,
      action: 'revise',
      selectedIssueIds,
      additions,
      ...(changeSetId ? { changeSetId } : {}),
    })
    store.resolveInteraction(runId, interaction.interactionId, { state: 'resolved', answer: { action: 'resolve', selectedIssueIds, additions } })
    runtime.appendEvent(runId, 'interaction.resolved', { interactionId: interaction.interactionId, kind: 'code_review', state: 'resolved', answer: { action: 'resolve', selectedIssueIds, additions }, resolvedBy: 'user' })
    if (tool) {
      runtime.resolvePendingTool(runId, tool, {
        ok: true,
        summary: `用户选择处理代码审查问题：勾选 ${selectedIssueIds.join('、') || '无'}，补充 ${additions.length} 项。编排器将修改 task.md 并追加修复任务，重新执行、汇总后对累计变更再次审查；已完成任务不重做。`,
        data: { action: 'resolve', selectedIssueIds, additions, issueRefs },
      }, 'ok')
    }
    runtime.setPhaseTx(runId, 'plan', { finishNodes: true, summary: `代码修复：${issueRefs.join('、')}` })
    runtime.setRunActiveIfWaitingTx(runId)
  })
  runtime.resumeAfterInteractionTool(runId, interaction.interactionId)
  runtime.maybeSetWaiting(runId)
  return { interactionId: interaction.interactionId, state: 'resolved' }
}
