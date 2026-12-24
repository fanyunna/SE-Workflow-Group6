import type { InteractionView, ReviewIssue, RunSnapshot } from '@se-workflow/contracts'
import { INTERACTION_KIND_TITLES, INTERACTION_STATE_TITLES } from '../../app/format.js'
import type { ProposalsResponse } from '../../transport/queries.js'

/** 表单 payload 解析与校验辅助；所有字段做防御式读取，不信任 payload 形状。 */

export interface InteractionFormProps {
  interaction: InteractionView
  runId: string
  readOnly?: boolean
  /** 运行暂停中：保留输入与草稿，但禁用提交（恢复后可继续）。 */
  paused?: boolean
  submitting?: boolean
  error?: unknown
  onSubmit: (payload: Record<string, unknown>) => void
}

/** 只有 open 且 canAnswer 的表单可提交；历史回放或已解决/过期表单只读。 */
export function isEditable(interaction: InteractionView, readOnly?: boolean): boolean {
  return !readOnly && interaction.state === 'open' && interaction.canAnswer !== false
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

export function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

export function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((v): v is string => typeof v === 'string' && v.length > 0)
}

// ── clarification ──

export interface ClarificationOption {
  id: string
  label: string
  description?: string
}

export interface ClarificationQuestion {
  /** 提交 answers 使用的键：优先 questionId，其次 key。 */
  id: string
  prompt: string
  kind: 'single' | 'multi' | 'text'
  options: ClarificationOption[]
  required: boolean
}

export function parseClarificationQuestions(payload: Record<string, unknown>): ClarificationQuestion[] {
  const raw = Array.isArray(payload.questions) ? payload.questions : []
  const out: ClarificationQuestion[] = []
  for (const entry of raw) {
    const rec = asRecord(entry)
    if (!rec) continue
    const id = asString(rec.questionId) ?? asString(rec.key)
    if (!id) continue
    const kind = rec.kind === 'single' || rec.kind === 'multi' || rec.kind === 'text' ? rec.kind : 'text'
    const rawOptions = Array.isArray(rec.options) ? rec.options : []
    const options: ClarificationOption[] = []
    for (const opt of rawOptions) {
      const o = asRecord(opt)
      if (!o) continue
      const oid = asString(o.id)
      const label = asString(o.label)
      if (!oid || !label) continue
      options.push({ id: oid, label, description: asString(o.description) })
    }
    out.push({
      id,
      prompt: asString(rec.prompt) ?? id,
      kind,
      options,
      required: rec.required !== false,
    })
  }
  return out
}

export type ClarificationAnswerValue = string | string[]

export function parseClarificationAnswers(interaction: InteractionView): Record<string, ClarificationAnswerValue> {
  const answer = asRecord(interaction.answer)
  const answers = asRecord(answer?.answers)
  const out: Record<string, ClarificationAnswerValue> = {}
  if (!answers) return out
  for (const [key, value] of Object.entries(answers)) {
    if (typeof value === 'string') out[key] = value
    else if (Array.isArray(value)) out[key] = value.filter((v): v is string => typeof v === 'string')
  }
  return out
}

/** 返回未满足的必答问题 id 列表。 */
export function missingClarificationQuestions(
  questions: ClarificationQuestion[],
  answers: Record<string, ClarificationAnswerValue>,
): string[] {
  const missing: string[] = []
  for (const q of questions) {
    const value = answers[q.id]
    const empty =
      value === undefined ||
      (typeof value === 'string' && value.trim().length === 0) ||
      (Array.isArray(value) && value.filter((v) => v.trim().length > 0).length === 0)
    if (q.required && empty) missing.push(q.id)
  }
  return missing
}

/** 仅保留有效答案并用 questionId/key 作为键。 */
export function buildClarificationPayload(
  questions: ClarificationQuestion[],
  answers: Record<string, ClarificationAnswerValue>,
): { answers: Record<string, string | string[]> } {
  const out: Record<string, string | string[]> = {}
  for (const q of questions) {
    const value = answers[q.id]
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed) out[q.id] = trimmed
    } else if (Array.isArray(value)) {
      const list = value.map((v) => v.trim()).filter(Boolean)
      if (list.length > 0) out[q.id] = list
    }
  }
  return { answers: out }
}

// ── proposal ──

export interface ProposalPayloadItem {
  proposalId: string
  title: string
  preview: string
  recommended?: boolean
  /** 主持人建议（可选；旧交互 payload 可能没有）。 */
  recommendation?: string
}

export interface ProposalPayload {
  batchNo: number
  items: ProposalPayloadItem[]
}

export function parseProposalPayload(payload: Record<string, unknown>): ProposalPayload {
  const rawItems = Array.isArray(payload.items) ? payload.items : []
  const items: ProposalPayloadItem[] = []
  for (const entry of rawItems) {
    const rec = asRecord(entry)
    if (!rec) continue
    const proposalId = asString(rec.proposalId)
    if (!proposalId) continue
    items.push({
      proposalId,
      title: asString(rec.title) ?? proposalId,
      preview: asString(rec.preview) ?? '',
      recommended: rec.recommended === true,
      recommendation: asString(rec.recommendation),
    })
  }
  const batchNo = typeof payload.batchNo === 'number' && Number.isFinite(payload.batchNo) ? Math.floor(payload.batchNo) : 1
  return { batchNo, items }
}

export interface ProposalContentMap {
  [proposalId: string]: { title: string; content: string; recommendation?: string }
}

export interface ProposalBatchContentItem {
  proposalId: string
  title: string
  content: string
  recommended?: boolean
  recommendation?: string
}

export interface ProposalBatchContent {
  batchNo: number
  state?: string
  items: ProposalBatchContentItem[]
}

export interface ProposalFeedbackSource {
  text: string
  targetId?: string
  targetTitle?: string
  fromBatchNo?: number
  at?: string
}

/**
 * 组装方案批次正文：优先使用 `/proposals`（历史页带 `atSeq`）的完整正文；
 * 快照中缺失的批次用 payload/preview 兜底（旧批次仍可折叠查看摘要）。
 */
export function buildProposalBatches(
  data: ProposalsResponse | undefined,
  snapshot: RunSnapshot | undefined,
): ProposalBatchContent[] {
  const batches: ProposalBatchContent[] = []
  for (const batch of data?.batches ?? []) {
    batches.push({
      batchNo: batch.batchNo,
      state: batch.state,
      items: (batch.items ?? []).map((item) => ({
        proposalId: item.proposalId,
        title: item.title ?? item.proposalId,
        content: item.content ?? '',
        recommended: item.recommended,
        recommendation: item.recommendation,
      })),
    })
  }
  for (const batch of snapshot?.proposals?.batches ?? []) {
    if (batches.some((b) => b.batchNo === batch.batchNo)) continue
    const items = (batch.items ?? []).map((item) => {
      const rec = item as { recommendation?: unknown }
      return {
        proposalId: item.proposalId,
        title: item.title ?? item.proposalId,
        content: item.preview ?? '',
        recommended: item.recommended,
        recommendation: typeof rec.recommendation === 'string' ? rec.recommendation : undefined,
      }
    })
    if (items.length > 0) batches.push({ batchNo: batch.batchNo, state: batch.state, items })
  }
  return batches.sort((a, b) => a.batchNo - b.batchNo)
}

/** 从批次构建 proposalId → 正文映射（供方案卡片与历史摘要复用）。 */
export function proposalContentsFromBatches(batches: ProposalBatchContent[]): ProposalContentMap {
  const map: ProposalContentMap = {}
  for (const batch of batches) {
    for (const item of batch.items ?? []) {
      if (!item || typeof item.proposalId !== 'string') continue
      map[item.proposalId] = {
        title: item.title ?? item.proposalId,
        content: item.content ?? '',
        ...(item.recommendation ? { recommendation: item.recommendation } : {}),
      }
    }
  }
  return map
}

/**
 * 当前方案批次的来源：最近一次已解决的 feedback 意见（文本与针对项）。
 * 仅使用快照中的历史交互；历史回放按 as-of 快照自然只包含当时之前的反馈。
 */
export function findLatestProposalFeedback(
  interactions: InteractionView[] | null | undefined,
  beforeSeq?: number,
): ProposalFeedbackSource | undefined {
  let best: { seq: number; source: ProposalFeedbackSource } | undefined
  for (const interaction of interactions ?? []) {
    if (interaction.kind !== 'proposal' || interaction.state === 'open') continue
    if (beforeSeq != null && interaction.openedSeq >= beforeSeq) continue
    const answer = asRecord(interaction.answer)
    if (!answer || answer.action !== 'feedback') continue
    const text = asString(answer.text)
    if (!text) continue
    const targetId = asString(answer.targetId)
    const items = parseProposalPayload(asRecord(interaction.payload) ?? {}).items
    const targetTitle = targetId ? items.find((item) => item.proposalId === targetId)?.title : undefined
    const payload = asRecord(interaction.payload)
    const fromBatchNo = typeof payload?.batchNo === 'number' ? Math.floor(payload.batchNo) : undefined
    const seq = interaction.openedSeq
    if (!best || seq >= best.seq) {
      best = {
        seq,
        source: {
          text,
          ...(targetId ? { targetId } : {}),
          ...(targetTitle ? { targetTitle } : {}),
          ...(fromBatchNo != null ? { fromBatchNo } : {}),
          ...(interaction.resolvedAt ? { at: interaction.resolvedAt } : {}),
        },
      }
    }
  }
  return best?.source
}

// ── topic_decision ──

export interface TopicOption {
  optionId: string
  label: string
  description?: string
  recommended?: boolean
}

export interface TopicDecisionPayload {
  topicId: string
  question: string
  options: TopicOption[]
  recommendation?: string
  openIssues: string[]
  roundNo?: number
}

export function parseTopicDecisionPayload(payload: Record<string, unknown>): TopicDecisionPayload {
  const rawOptions = Array.isArray(payload.options) ? payload.options : []
  const options: TopicOption[] = []
  for (const entry of rawOptions) {
    const rec = asRecord(entry)
    if (!rec) continue
    const optionId = asString(rec.optionId)
    if (!optionId) continue
    options.push({
      optionId,
      label: asString(rec.label) ?? optionId,
      description: asString(rec.description),
      recommended: rec.recommended === true,
    })
  }
  return {
    topicId: asString(payload.topicId) ?? '',
    question: asString(payload.question) ?? '',
    options,
    recommendation: asString(payload.recommendation),
    openIssues: asStringArray(payload.openIssues),
    roundNo: typeof payload.roundNo === 'number' && Number.isFinite(payload.roundNo) ? Math.floor(payload.roundNo) : undefined,
  }
}

// ── requirement_review / code_review ──

export interface ReviewPayload {
  reviewId: string
  subjectVersion: string
  artifactVersionLabel?: string
  changeSetId?: string
  issues: ReviewIssue[]
  canIgnoreAll: boolean
}

function asSeverity(value: unknown): ReviewIssue['severity'] {
  return value === 'low' || value === 'medium' || value === 'high' || value === 'critical' ? value : 'medium'
}

function asOrigin(value: unknown): ReviewIssue['origin'] {
  return value === 'user' ? 'user' : 'reviewer'
}

export function parseReviewPayload(payload: Record<string, unknown>): ReviewPayload {
  const rawIssues = Array.isArray(payload.issues) ? payload.issues : []
  const issues: ReviewIssue[] = []
  for (const entry of rawIssues) {
    const rec = asRecord(entry)
    if (!rec) continue
    const issueId = asString(rec.issueId)
    if (!issueId) continue
    issues.push({
      issueId,
      location: asString(rec.location) ?? '—',
      title: asString(rec.title) ?? issueId,
      impact: asString(rec.impact) ?? '—',
      evidence: asString(rec.evidence) ?? '—',
      suggestion: asString(rec.suggestion) ?? '—',
      severity: asSeverity(rec.severity),
      origin: asOrigin(rec.origin),
    })
  }
  return {
    reviewId: asString(payload.reviewId) ?? '',
    subjectVersion: asString(payload.subjectVersion) ?? '',
    artifactVersionLabel: asString(payload.artifactVersionLabel),
    changeSetId: asString(payload.changeSetId),
    issues,
    canIgnoreAll: payload.canIgnoreAll !== false,
  }
}

/** 补充问题文本 → additions 数组：按行拆分、去空、每行截断 2000 字符、最多 20 条。 */
export function parseAdditionsText(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim().slice(0, 2000))
    .filter((line) => line.length > 0)
    .slice(0, 20)
}

export function formatAdditionsText(additions: string[] | undefined): string {
  return (additions ?? []).join('\n')
}

// ── 草稿键 ──

export type InteractionDraftField = 'proposal-feedback' | 'topic-custom' | 'review-additions'

export function interactionDraftKey(runId: string, interactionId: string, field: InteractionDraftField): string {
  return `${runId}:${interactionId}:${field}`
}

export const INTERACTION_DRAFT_FIELDS: InteractionDraftField[] = [
  'proposal-feedback',
  'topic-custom',
  'review-additions',
]

// ── 只读摘要（已解决/旧表单） ──

export function interactionKindLabel(kind: string): string {
  return (INTERACTION_KIND_TITLES as Record<string, string>)[kind] ?? kind
}

export function interactionStateLabel(state: string): string {
  return (INTERACTION_STATE_TITLES as Record<string, string>)[state] ?? state
}

function answerRecord(interaction: InteractionView): Record<string, unknown> {
  return asRecord(interaction.answer) ?? {}
}

function optionLabel(options: Array<{ id?: string; optionId?: string; label: string }>, id: string | undefined): string {
  if (!id) return ''
  const found = options.find((o) => (o.id ?? o.optionId) === id)
  return found?.label ?? id
}

/**
 * 将一次表单交互（含用户回答）归纳为只读文本行，用于旧表单/已解决表单与历史回放。
 * 未回答时给出说明，不渲染任何提交控件。
 */
export function summarizeInteraction(interaction: InteractionView): string[] {
  const payload = asRecord(interaction.payload) ?? {}
  const answer = answerRecord(interaction)
  const lines: string[] = []
  switch (interaction.kind) {
    case 'clarification': {
      const questions = parseClarificationQuestions(payload)
      const answers = parseClarificationAnswers(interaction)
      if (questions.length === 0) {
        lines.push('表单内容缺失')
        break
      }
      for (const q of questions) {
        const value = answers[q.id]
        let text = '未回答'
        if (typeof value === 'string' && value.trim()) {
          text = q.kind === 'single' ? optionLabel(q.options, value) || value : value
        } else if (Array.isArray(value) && value.length > 0) {
          text = value.map((id) => optionLabel(q.options, id) || id).join('、')
        }
        lines.push(`${q.prompt}：${text}`)
      }
      break
    }
    case 'proposal': {
      const { items } = parseProposalPayload(payload)
      const action = asString(answer.action)
      if (action === 'select') {
        const proposalId = asString(answer.proposalId)
        const item = items.find((i) => i.proposalId === proposalId)
        lines.push(`已选择方案：${item?.title ?? proposalId ?? '—'}`)
      } else if (action === 'feedback') {
        const text = asString(answer.text) ?? ''
        const targetId = asString(answer.targetId)
        const target = items.find((i) => i.proposalId === targetId)
        lines.push(`提交意见：${text || '—'}`)
        if (target) lines.push(`针对方案：${target.title}`)
      } else {
        lines.push('未提交方案选择或意见')
      }
      break
    }
    case 'topic_decision': {
      const parsed = parseTopicDecisionPayload(payload)
      const optionId = asString(answer.optionId)
      const customText = asString(answer.customText)
      if (optionId) lines.push(`裁决：${optionLabel(parsed.options, optionId) || optionId}`)
      else if (customText) lines.push(`自定义裁决：${customText}`)
      else lines.push('尚未作出裁决')
      break
    }
    case 'requirement_review':
    case 'code_review': {
      const parsed = parseReviewPayload(payload)
      const action = asString(answer.action)
      if (action === 'ignore_all') {
        lines.push('已选择全部忽略并继续')
      } else if (action === 'resolve') {
        const selected = asStringArray(answer.selectedIssueIds)
        const additions = asStringArray(answer.additions)
        const titles = selected.map((id) => parsed.issues.find((i) => i.issueId === id)?.title ?? id)
        lines.push(`已提交审查意见：勾选 ${selected.length} 项，补充 ${additions.length} 条`)
        for (const title of titles) lines.push(`勾选：${title}`)
        for (const addition of additions) lines.push(`补充：${addition}`)
      } else {
        lines.push('尚未处置审查意见')
      }
      break
    }
    default:
      lines.push('未知表单类型')
  }
  return lines
}
