import {
  PHASES,
  RUN_PHASE_TITLES,
  type AgentRole,
  type NodeKind,
  type Phase,
} from '@se-workflow/contracts'

/**
 * 主业务状态表。任何模板、工具或自由文本都无权任意设置下一阶段；只允许下表中的后继。
 */
export const PHASE_TRANSITIONS: Record<Phase, Phase[]> = {
  preflight: ['clarify'],
  clarify: ['propose'],
  propose: ['choose'],
  choose: ['propose', 'roster'],
  roster: ['open_topic'],
  open_topic: ['speak'],
  speak: ['summarize_round'],
  summarize_round: ['speak', 'next_topic', 'decide'],
  decide: ['next_topic'],
  next_topic: ['open_topic', 'requirements'],
  requirements: ['review_req'],
  review_req: ['design', 'resolve_req'],
  resolve_req: ['roster', 'design'],
  design: ['plan'],
  plan: ['execute'],
  execute: ['summarize_execution', 'plan'],
  summarize_execution: ['review_code'],
  review_code: ['deliver', 'resolve_code'],
  resolve_code: ['plan', 'deliver', 'review_code'],
  deliver: ['review_code'],
}

export function canTransitionPhase(from: Phase, to: Phase): boolean {
  return PHASE_TRANSITIONS[from].includes(to)
}

export function assertPhaseTransition(from: Phase, to: Phase): void {
  if (!canTransitionPhase(from, to)) {
    throw new Error(`非法阶段转换：${from} → ${to}`)
  }
}

/** 画布节点稳定 ID 规则。循环回到同一节点时创建新 attempt，保留旧节点输出。 */
export function nodeIdForClarify(): string {
  return 'N-clarify'
}
export function nodeIdForProposal(batchNo: number): string {
  return `N-proposal-b${batchNo}`
}
export function nodeIdForDiscussion(topicId: string, roundNo: number): string {
  return `N-discussion-${topicId}-r${roundNo}`
}
export function nodeIdForRequirements(): string {
  return 'N-requirements'
}
export function nodeIdForRequirementReview(reviewNo: number): string {
  return `N-review-req-${reviewNo}`
}
export function nodeIdForDesign(): string {
  return 'N-design'
}
export function nodeIdForPlan(): string {
  return 'N-plan'
}
export function nodeIdForTask(taskId: string): string {
  return `N-task-${taskId}`
}
export function nodeIdForExecutionSummary(): string {
  return 'N-execution-summary'
}
export function nodeIdForCodeReview(reviewNo: number): string {
  return `N-review-code-${reviewNo}`
}
export function nodeIdForDelivery(): string {
  return 'N-delivery'
}

export const NODE_KIND_BY_PHASE: Partial<Record<Phase, NodeKind>> = {
  clarify: 'clarify',
  propose: 'proposal',
  requirements: 'requirements',
  review_req: 'requirement_review',
  design: 'design',
  plan: 'plan',
  summarize_execution: 'execution_summary',
  review_code: 'code_review',
  deliver: 'delivery',
}

/** 该阶段是否由某个固定岗位发起模型回合（讨论与执行由席位/任务驱动）。 */
export function actingRoleForPhase(phase: Phase): AgentRole | null {
  switch (phase) {
    case 'clarify':
    case 'propose':
    case 'roster':
    case 'open_topic':
    case 'requirements':
    case 'decide':
      return 'host'
    case 'design':
      return 'design_author'
    case 'plan':
    case 'summarize_execution':
    case 'execute':
      return 'orchestrator'
    case 'review_req':
      return 'reviewer_requirements'
    case 'review_code':
      return 'reviewer_code'
    default:
      return null
  }
}

/**
 * 这些阶段需要模型在回合内提交一个业务动作；若回合正常结束但阶段未推进/未产生待办，
 * server 会用“请继续”提醒重试有限次数。讨论发言与执行总结属于纯文本完成型，不在此列。
 */
export function phaseRequiresSubmission(phase: Phase): boolean {
  return (
    phase === 'clarify' ||
    phase === 'propose' ||
    phase === 'roster' ||
    phase === 'open_topic' ||
    phase === 'summarize_round' ||
    phase === 'decide' ||
    phase === 'requirements' ||
    phase === 'review_req' ||
    phase === 'review_code' ||
    phase === 'design' ||
    phase === 'plan'
  )
}

/** 阶段在界面上的标题。 */
export function phaseTitle(phase: Phase): string {
  return RUN_PHASE_TITLES[phase]
}

export function nextPhaseList(phase: Phase): Phase[] {
  return [...PHASE_TRANSITIONS[phase]]
}

export function isKnownPhase(value: string): value is Phase {
  return (PHASES as readonly string[]).includes(value)
}
