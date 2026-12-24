import type { IssueSeverity, ReviewIssue, ReviewScope } from '@se-workflow/contracts'

export interface ReviewError {
  code: string
  message: string
  field?: string
}

export interface ReviewSubmissionInput {
  issues: Array<{
    location: string
    title: string
    impact: string
    evidence: string
    suggestion: string
    severity: IssueSeverity
  }>
}

export interface ReviewSubmissionCheck {
  ok: boolean
  errors: ReviewError[]
}

/** 提交审查意见前校验 subjectVersion 与当前受审对象一致；过期版本不能放行或绑定。 */
export function validateReviewSubmission(input: {
  scope: ReviewScope
  subjectVersion: string
  expectedSubjectVersion: string | null
  issues: Array<{ location: string; title: string; impact: string; evidence: string; suggestion: string; severity: IssueSeverity }>
}): ReviewSubmissionCheck {
  const errors: ReviewError[] = []
  if (!input.expectedSubjectVersion) {
    errors.push({ code: 'NO_REVIEW_SUBJECT', message: '当前没有待审版本，不能提交审查意见' })
  } else if (input.subjectVersion !== input.expectedSubjectVersion) {
    errors.push({
      code: 'STALE_REVIEW',
      message: `待审版本已变化：期望 ${input.expectedSubjectVersion}，收到 ${input.subjectVersion}。请重新读取当前版本后再提交`,
      field: 'subjectVersion',
    })
  }
  input.issues.forEach((issue, i) => {
    for (const field of ['location', 'title', 'impact', 'evidence', 'suggestion'] as const) {
      if (!issue[field] || issue[field].trim().length === 0) {
        errors.push({ code: 'INCOMPLETE_ISSUE', message: `第 ${i + 1} 个问题缺少 ${field}`, field: `issues[${i}].${field}` })
      }
    }
  })
  return { ok: errors.length === 0, errors }
}

/** 为审查问题分配稳定编号：需求审查 Q-n，代码审查 C-n。 */
export function assignReviewIssueIds(
  issues: ReviewSubmissionInput['issues'],
  opts: { nextNo: number; prefix: 'Q' | 'C' },
): ReviewIssue[] {
  return issues.map((issue, index) => ({
    issueId: `${opts.prefix}-${opts.nextNo + index}`,
    location: issue.location.trim(),
    title: issue.title.trim(),
    impact: issue.impact.trim(),
    evidence: issue.evidence.trim(),
    suggestion: issue.suggestion.trim(),
    severity: issue.severity,
    origin: 'reviewer' as const,
  }))
}

export interface ReviewResolution {
  action: 'revise' | 'ignore_all'
  selectedIssueIds: string[]
  additions: string[]
  ignoredIssueIds: string[]
}

export interface ReviewResolutionCheck {
  ok: boolean
  errors: ReviewError[]
  resolution?: ReviewResolution
}

/**
 * 校验用户对审查意见的处置：
 * - resolve：必须选中至少一个属于该审查的问题或补充新问题；不能混空提交。
 * - ignore_all：显式忽略全部，不携带选中项或补充项。
 */
export function validateReviewResolution(input: {
  payload:
    | { action: 'resolve'; selectedIssueIds?: string[]; additions?: string[] }
    | { action: 'ignore_all' }
  issueIds: string[]
}): ReviewResolutionCheck {
  const errors: ReviewError[] = []
  const allIds = [...input.issueIds]
  if (input.payload.action === 'ignore_all') {
    const raw = input.payload as { selectedIssueIds?: string[]; additions?: string[] }
    if ((raw.selectedIssueIds && raw.selectedIssueIds.length > 0) || (raw.additions && raw.additions.length > 0)) {
      errors.push({ code: 'IGNORE_MIXED_WITH_SELECTION', message: '“全部忽略”不能同时携带勾选项或补充项' })
    }
    if (errors.length > 0) return { ok: false, errors }
    return { ok: true, errors: [], resolution: { action: 'ignore_all', selectedIssueIds: [], additions: [], ignoredIssueIds: allIds } }
  }
  const selected = [...new Set(input.payload.selectedIssueIds ?? [])]
  const additions = (input.payload.additions ?? []).map((a) => a.trim()).filter((a) => a.length > 0)
  for (const id of selected) {
    if (!allIds.includes(id)) {
      errors.push({ code: 'UNKNOWN_ISSUE_ID', message: `问题 ${id} 不属于当前审查`, field: 'selectedIssueIds' })
    }
  }
  if (selected.length === 0 && additions.length === 0) {
    errors.push({ code: 'EMPTY_RESOLUTION', message: '请勾选要处理的问题、补充新问题，或显式选择全部忽略' })
  }
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, errors: [], resolution: { action: 'revise', selectedIssueIds: selected, additions, ignoredIssueIds: [] } }
}

export function isIssueSelected(issueId: string, selected: string[]): boolean {
  return selected.includes(issueId)
}
