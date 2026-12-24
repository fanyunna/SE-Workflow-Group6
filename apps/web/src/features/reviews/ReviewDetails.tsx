import type { ReviewIssue, ReviewView } from '@se-workflow/contracts'
import { Icon } from '../../components/icons.js'
import { StatusIcon } from '../../components/Status.js'
import {
  REVIEW_SCOPE_TITLES,
  REVIEW_STATE_TITLES,
  formatDateTime,
  reviewStateTone,
  severityTitle,
  severityTone,
} from '../../app/format.js'

/** 审查问题来源标签。 */
export function reviewOriginTitle(origin: string | undefined): string {
  return origin === 'user' ? '用户补充' : '审查者提出'
}

function issueLabel(issue: ReviewIssue): string {
  return `${issue.issueId} ${issue.title}`
}

export interface ReviewIssueListProps {
  issues: ReviewIssue[]
  selectedIssueIds?: string[]
  ignoredIssueIds?: string[]
  additions?: string[]
}

/** 审查问题明细 + 处置结果（勾选/补充/忽略）：交付清单与已解决审查只读摘要共用。 */
export function ReviewIssueList({ issues, selectedIssueIds, ignoredIssueIds, additions }: ReviewIssueListProps) {
  const selected = new Set(selectedIssueIds ?? [])
  const ignored = new Set(ignoredIssueIds ?? [])
  const issueIds = new Set(issues.map((i) => i.issueId))
  const labels = new Map(issues.map((i) => [i.issueId, issueLabel(i)]))
  const orphanSelected = (selectedIssueIds ?? []).filter((id) => !issueIds.has(id))
  const orphanIgnored = (ignoredIssueIds ?? []).filter((id) => !issueIds.has(id))
  const hasDisposition =
    (selectedIssueIds?.length ?? 0) > 0 || (ignoredIssueIds?.length ?? 0) > 0 || (additions?.length ?? 0) > 0
  return (
    <div className="review-details">
      {issues.length === 0 ? (
        <p className="hint">本次审查未列出具体问题。</p>
      ) : (
        <ul className="issue-list review-issue-list">
          {issues.map((issue) => {
            const isSelected = selected.has(issue.issueId)
            const isIgnored = ignored.has(issue.issueId)
            return (
              <li
                key={issue.issueId}
                className={`issue-card review-issue ${isSelected ? 'selected' : ''} ${isIgnored ? 'ignored' : ''}`.trim()}
                data-issue-id={issue.issueId}
              >
                <span className={`issue-state tone-${isSelected ? 'ok' : isIgnored ? 'muted' : 'wait'}`} aria-hidden="true">
                  <StatusIcon tone={isSelected ? 'ok' : isIgnored ? 'muted' : 'wait'} />
                </span>
                <div className="issue-main">
                  <div className="issue-head">
                    <b className="issue-title">{issue.title}</b>
                    <span className="tag tone-muted inline-tag">{issue.issueId}</span>
                    <span className={`tag tone-${severityTone(issue.severity)} inline-tag`}>
                      <StatusIcon tone={severityTone(issue.severity)} />
                      {severityTitle(issue.severity)}
                    </span>
                    <span className="tag tone-muted inline-tag">{reviewOriginTitle(issue.origin)}</span>
                    {isSelected ? (
                      <span className="tag tone-ok inline-tag">
                        <Icon name="check" /> 已勾选
                      </span>
                    ) : null}
                    {isIgnored ? (
                      <span className="tag tone-muted inline-tag">
                        <Icon name="xcircle" /> 已忽略
                      </span>
                    ) : null}
                  </div>
                  <div className="issue-loc">
                    <b>位置：</b>
                    {issue.location}
                  </div>
                  <div className="issue-grid">
                    <div>
                      <span className="issue-field">影响</span>
                      <p>{issue.impact}</p>
                    </div>
                    <div>
                      <span className="issue-field">证据</span>
                      <p>{issue.evidence}</p>
                    </div>
                    <div>
                      <span className="issue-field">建议</span>
                      <p>{issue.suggestion}</p>
                    </div>
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {hasDisposition ? (
      <dl className="review-disposition">
        <div>
          <dt>勾选问题</dt>
          <dd>
            {(selectedIssueIds ?? []).length === 0
              ? '无'
              : [...(selectedIssueIds ?? []).map((id) => labels.get(id) ?? id), ...orphanSelected].join('、')}
          </dd>
        </div>
        <div>
          <dt>补充问题</dt>
          <dd>
            {(additions ?? []).length === 0 ? (
              '无'
            ) : (
              <ul className="additions-list">
                {(additions ?? []).map((line, index) => (
                  <li key={index}>{line}</li>
                ))}
              </ul>
            )}
          </dd>
        </div>
        <div>
          <dt>忽略项</dt>
          <dd>
            {(ignoredIssueIds ?? []).length === 0
              ? '无'
              : [...(ignoredIssueIds ?? []).map((id) => labels.get(id) ?? id), ...orphanIgnored].join('、')}
          </dd>
        </div>
      </dl>
      ) : null}
    </div>
  )
}

export interface ReviewDetailsProps {
  review: ReviewView
  /** 是否纳入当前交付记录（delivery.reviewIds）。 */
  inDelivery?: boolean
}

/** 单次审查轮次明细：scope / subjectVersion / state / issues / 处置结果。 */
export function ReviewDetails({ review, inDelivery }: ReviewDetailsProps) {
  const tone = reviewStateTone(review.state)
  return (
    <article
      className="review-detail card"
      data-review-id={review.reviewId}
      data-review-scope={review.scope}
      aria-label={`${REVIEW_SCOPE_TITLES[review.scope] ?? review.scope} ${review.reviewId}`}
    >
      <header className="row wrap review-detail-head">
        <span className="tag tone-muted">
          <Icon name="review" /> {REVIEW_SCOPE_TITLES[review.scope] ?? review.scope}
        </span>
        <b>{review.reviewId}</b>
        <span className={`tag tone-${tone}`}>
          <StatusIcon tone={tone} />
          {REVIEW_STATE_TITLES[review.state] ?? review.state}
        </span>
        <span className="hint">受审版本 {review.subjectVersion}</span>
        {review.artifactVersionLabel ? <span className="hint">产物版本 {review.artifactVersionLabel}</span> : null}
        {review.changeSetId ? <span className="hint">变更集 {review.changeSetId}</span> : null}
        {inDelivery ? (
          <span className="tag tone-info inline-tag">
            <Icon name="check" /> 纳入本次交付
          </span>
        ) : null}
        <span className="push" />
        <small className="hint">记录于 {formatDateTime(review.createdAt)}</small>
        {review.resolvedAt ? <small className="hint">处置于 {formatDateTime(review.resolvedAt)}</small> : null}
      </header>
      <ReviewIssueList
        issues={review.issues ?? []}
        selectedIssueIds={review.selectedIssueIds}
        ignoredIssueIds={review.ignoredIssueIds}
        additions={review.additions}
      />
    </article>
  )
}
