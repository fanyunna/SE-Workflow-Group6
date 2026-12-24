import type { ActorRef } from '@se-workflow/contracts'

export interface DiscussionError {
  code: string
  message: string
  field?: string
}

export interface ProposalValidation {
  ok: boolean
  errors: DiscussionError[]
  items: Array<{ id: string; title: string; blockId: string; content: string }>
}

/** 校验 present_proposals：1～3 项、ID 唯一、正文块已解析且非空；多于一项时正文块必须不同。 */
export function validatePresentProposals(
  items: Array<{ id: string; title: string; blockId: string; recommendation?: string }>,
  resolveBlock: (blockId: string) => string | null,
): ProposalValidation {
  const errors: DiscussionError[] = []
  if (items.length < 1 || items.length > 3) {
    errors.push({ code: 'INVALID_PROPOSAL_COUNT', message: '每批方案数量必须为 1～3 个' })
  }
  const ids = new Set<string>()
  const blockIds = new Set<string>()
  const resolved: ProposalValidation['items'] = []
  items.forEach((item, index) => {
    if (ids.has(item.id)) errors.push({ code: 'DUPLICATE_PROPOSAL_ID', message: `方案编号重复：${item.id}`, field: `items[${index}].id` })
    ids.add(item.id)
    const content = resolveBlock(item.blockId)
    if (content == null || content.trim().length === 0) {
      errors.push({ code: 'INVALID_BLOCK_REFERENCE', message: `方案 ${item.id} 引用的正文块 ${item.blockId} 不存在或为空`, field: `items[${index}].blockId` })
    } else {
      resolved.push({ id: item.id, title: item.title, blockId: item.blockId, content: content.trim() })
    }
    if (items.length > 1 && blockIds.has(item.blockId)) {
      errors.push({ code: 'DUPLICATE_PROPOSAL_BLOCK', message: `多个方案不能共用同一正文块 ${item.blockId}，请分别输出方案正文`, field: `items[${index}].blockId` })
    }
    blockIds.add(item.blockId)
  })
  return { ok: errors.length === 0, errors, items: resolved }
}

export interface OpenTopicValidation {
  ok: boolean
  errors: DiscussionError[]
}

/** 校验 open_topic：名单非空、无重复、属于本届参会者。 */
export function validateOpenTopic(
  input: { orderedAgentIds: string[]; question: string },
  memberIds: string[],
): OpenTopicValidation {
  const errors: DiscussionError[] = []
  if (input.question.trim().length === 0) errors.push({ code: 'EMPTY_QUESTION', message: '议题问题不能为空' })
  if (input.orderedAgentIds.length === 0) errors.push({ code: 'EMPTY_ORDER', message: '发言名单不能为空' })
  const seen = new Set<string>()
  for (const id of input.orderedAgentIds) {
    if (seen.has(id)) errors.push({ code: 'DUPLICATE_SPEAKER', message: `发言名单重复：${id}` })
    seen.add(id)
    if (!memberIds.includes(id)) errors.push({ code: 'NOT_A_MEMBER', message: `${id} 不在本届参会者中` })
  }
  return { ok: errors.length === 0, errors }
}

/** 校验 select_participants：角色引用去重合并，议程 1～10 项且标题非空。 */
export function validateSelectParticipants(
  input: { roleRefs: string[]; agenda: Array<{ title: string; issueRefs?: string[] }>; issueRefs?: string[] },
  resolveRole: (ref: string) => string | null,
  cycleRefs: readonly string[] = [],
): { ok: boolean; errors: DiscussionError[]; memberIds: string[] } {
  const errors: DiscussionError[] = []
  const members: string[] = []
  const seen = new Set<string>()
  for (const ref of input.roleRefs) {
    const agentId = resolveRole(ref)
    if (!agentId) {
      errors.push({ code: 'UNKNOWN_ROLE_REF', message: `角色引用不存在：${ref}` })
      continue
    }
    if (seen.has(agentId)) continue
    seen.add(agentId)
    members.push(agentId)
  }
  if (members.length === 0) errors.push({ code: 'EMPTY_ROSTER', message: '至少需要一名参会者' })
  if (input.agenda.length === 0) errors.push({ code: 'EMPTY_AGENDA', message: '至少需要一个议题' })
  if (input.agenda.length > 10) errors.push({ code: 'TOO_MANY_TOPICS', message: '议程最多 10 项' })
  input.agenda.forEach((item, i) => {
    if (!item.title || item.title.trim().length === 0) {
      errors.push({ code: 'EMPTY_TOPIC_TITLE', message: `议程第 ${i + 1} 项缺少标题` })
      return
    }
  })
  const allowed = new Set(cycleRefs)
  const coversCycle = (refs: string[]) =>
    refs.length === allowed.size && new Set(refs).size === allowed.size && refs.every((id) => allowed.has(id))
  const assigned = input.agenda.flatMap((item) => item.issueRefs ?? [])
  const implicit = input.agenda.length === 1 && input.agenda[0]?.issueRefs == null
  if ((input.issueRefs && !coversCycle(input.issueRefs)) ||
      (!implicit && (!coversCycle(assigned) || (allowed.size > 0 && input.agenda.some((item) => !item.issueRefs?.length))))) {
    errors.push({
      code: 'INVALID_ISSUE_SCOPE',
      message: allowed.size
        ? '复议仅限 ' + cycleRefs.join('、') + '。每题填写非空 issueRefs，每个问题恰好分配一次。顶层 issueRefs 可省略或填写全部编号。'
        : '首次讨论没有复议问题，请移除 issueRefs。',
    })
  }
  return { ok: errors.length === 0, errors, memberIds: members }
}

export type RoundDecision =
  | { kind: 'converged'; consensus: string[]; openIssues: [] }
  | { kind: 'next_round'; roundNo: number; consensus: string[]; openIssues: string[]; order: string[] }
  | { kind: 'decision_required'; consensus: string[]; openIssues: string[]; roundNo: number }

export interface FinishRoundResult {
  ok: boolean
  errors: DiscussionError[]
  decision?: RoundDecision
}

/**
 * 校验 finish_round 并计算下一步：
 * - 明确结论且未决项为空才可收敛；即使模型填 continue 也按规则收敛。
 * - 未收敛且未到上限 → 下一轮；达到上限仍有未决项（或没有明确结论）→ 强制用户裁决。
 */
export function evaluateFinishRound(input: {
  consensus: string[]
  openIssues: string[]
  outcome: 'converged' | 'continue'
  nextOrder?: string[]
  roundNo: number
  maxRounds: number
  currentOrder: string[]
  memberIds: string[]
}): FinishRoundResult {
  const errors: DiscussionError[] = []
  const consensus = input.consensus.map((s) => s.trim()).filter((s) => s.length > 0)
  const openIssues = input.openIssues.map((s) => s.trim()).filter((s) => s.length > 0)

  let order = input.currentOrder
  if (input.nextOrder && input.nextOrder.length > 0) {
    const seen = new Set<string>()
    for (const id of input.nextOrder) {
      if (seen.has(id)) errors.push({ code: 'DUPLICATE_SPEAKER', message: `下一轮名单重复：${id}` })
      seen.add(id)
      if (!input.memberIds.includes(id)) errors.push({ code: 'NOT_A_MEMBER', message: `${id} 不是本届参会者` })
    }
    order = input.nextOrder
  }
  if (errors.length > 0) return { ok: false, errors }

  if (input.outcome === 'converged') {
    if (consensus.length === 0) errors.push({ code: 'CONVERGED_WITHOUT_CONSENSUS', message: '标为收敛时必须给出至少一条明确共识' })
    if (openIssues.length > 0) errors.push({ code: 'CONVERGED_WITH_OPEN_ISSUES', message: '仍有未决项时不能标记收敛' })
    if (errors.length > 0) return { ok: false, errors }
    return { ok: true, errors: [], decision: { kind: 'converged', consensus, openIssues: [] } }
  }

  // outcome === 'continue'：未决项为空且有明确共识时按规则视为收敛
  if (openIssues.length === 0 && consensus.length > 0) {
    return { ok: true, errors: [], decision: { kind: 'converged', consensus, openIssues: [] } }
  }
  if (input.roundNo >= input.maxRounds) {
    return { ok: true, errors: [], decision: { kind: 'decision_required', consensus, openIssues, roundNo: input.roundNo } }
  }
  return {
    ok: true,
    errors: [],
    decision: { kind: 'next_round', roundNo: input.roundNo + 1, consensus, openIssues, order: order.length > 0 ? order : input.currentOrder },
  }
}

export interface TopicDecisionValidation {
  ok: boolean
  errors: DiscussionError[]
  optionId?: string
  text: string
}

/** 校验用户议题裁决：选项必须属于提供选项，或独立文本非空，二者取一。 */
export function validateTopicDecision(
  payload: { optionId?: string; customText?: string },
  options: Array<{ optionId: string; label: string }>,
): TopicDecisionValidation {
  const errors: DiscussionError[] = []
  const hasOption = payload.optionId != null
  const hasText = payload.customText != null
  if (hasOption && hasText) {
    errors.push({ code: 'AMBIGUOUS_DECISION', message: '请在选项与独立裁决文本中只提供一种' })
  }
  if (!hasOption && !hasText) {
    errors.push({ code: 'EMPTY_DECISION', message: '裁决内容不能为空' })
  }
  if (errors.length > 0) return { ok: false, errors, text: '' }
  if (hasOption) {
    const option = options.find((o) => o.optionId === payload.optionId)
    if (!option) {
      errors.push({ code: 'UNKNOWN_OPTION', message: `选项不存在：${payload.optionId}` })
      return { ok: false, errors, text: '' }
    }
    return { ok: true, errors: [], optionId: option.optionId, text: option.label }
  }
  const text = (payload.customText ?? '').trim()
  if (text.length === 0) {
    errors.push({ code: 'EMPTY_DECISION', message: '裁决文本不能为空' })
    return { ok: false, errors, text: '' }
  }
  return { ok: true, errors: [], text }
}

/** 给定当前议题与议程，返回下一题或是否需要进入需求编写。 */
export function nextTopicAction(
  topics: Array<{ topicId: string; status: string }>,
  currentTopicId?: string,
): { kind: 'next_topic'; topicId: string } | { kind: 'requirements' } {
  const idx = currentTopicId ? topics.findIndex((t) => t.topicId === currentTopicId) : -1
  const remaining = topics.slice(idx + 1)
  const next = remaining.find((t) => t.status === 'planned' || t.status === 'open')
  if (next) return { kind: 'next_topic', topicId: next.topicId }
  return { kind: 'requirements' }
}

export function orderToActors(order: string[], resolve: (agentId: string) => ActorRef | null): ActorRef[] {
  return order.map((id) => resolve(id) ?? { agentId: id, name: id, role: 'discussant' })
}

