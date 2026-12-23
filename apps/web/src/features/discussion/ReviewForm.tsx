import { useMemo, useState } from 'react'
import { ErrorBanner } from '../../components/Feedback.js'
import { ConfirmDialog } from '../../components/Modal.js'
import { StatusIcon } from '../../components/Status.js'
import { useAppStore } from '../../transport/store.js'
import { severityTitle, severityTone } from '../../app/format.js'
import {
  interactionDraftKey,
  isEditable,
  parseAdditionsText,
  parseReviewPayload,
} from './interactions.js'
import type { InteractionFormProps } from './interactions.js'

/**
 * 需求审查 / 代码审查表单：
 * - 勾选问题或补充新问题；两者都为空时禁止提交 resolve。
 * - “全部忽略并继续”必须二次确认后才提交 { action: 'ignore_all' }；
 * - 忽略提交不携带勾选项（不混入选项）。
 */
export function ReviewForm({ interaction, runId, readOnly, submitting, error, onSubmit }: InteractionFormProps) {
  const payload = useMemo(() => parseReviewPayload(interaction.payload), [interaction.payload])
  const editable = isEditable(interaction, readOnly)
  const isCode = interaction.kind === 'code_review'
  const scopeLabel = isCode ? '代码审查' : '需求审查'
  const draftKey = interactionDraftKey(runId, interaction.interactionId, 'review-additions')
  const additionsText = useAppStore((s) => s.drafts[draftKey] ?? '')
  const setDraft = useAppStore((s) => s.setDraft)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [confirmOpen, setConfirmOpen] = useState(false)
  const additions = useMemo(() => parseAdditionsText(additionsText), [additionsText])
  const hasInput = selected.size > 0 || additions.length > 0
  const canIgnoreAll = payload.canIgnoreAll !== false

  const toggle = (issueId: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(issueId)) next.delete(issueId)
      else next.add(issueId)
      return next
    })
  }
  const submitResolve = () => {
    if (!editable || !hasInput) return
    onSubmit({
      action: 'resolve',
      selectedIssueIds: Array.from(selected),
      additions,
    })
  }
  const requestIgnoreAll = () => {
    if (!editable || !canIgnoreAll) return
    setConfirmOpen(true)
  }
  const confirmIgnoreAll = () => {
    setConfirmOpen(false)
    // 全部忽略：不混入任何勾选项或补充。
    onSubmit({ action: 'ignore_all' })
  }
  const resolveLabel = isCode ? '提交并交编排器修复' : '提交并返回群聊复议'

  return (
    <div className="interaction-form review-form" aria-label={`${scopeLabel}表单`}>
      {error ? <ErrorBanner error={error} compact /> : null}
      <div className="review-meta">
        <span className="hint">
          {scopeLabel} · 审查 {payload.reviewId || '—'}
          {payload.artifactVersionLabel ? ` · 受审版本 ${payload.artifactVersionLabel}` : ''}
          {payload.subjectVersion ? ` · 对象版本 ${payload.subjectVersion}` : ''}
          {payload.changeSetId ? ` · 变更集 ${payload.changeSetId}` : ''}
        </span>
        {isCode ? (
          <span className="hint">勾选问题后将交给编排器创建修复任务并再次审查；忽略则进入交付。</span>
        ) : (
          <span className="hint">勾选问题后将返回原群聊复议并重新生成需求；忽略则自动生成设计规格与任务清单。</span>
        )}
      </div>

      {payload.issues.length === 0 ? (
        <p className="hint">本轮审查未列出具体问题，可直接选择“全部忽略并继续”。</p>
      ) : (
        <ul className="issue-list">
          {payload.issues.map((issue) => {
            const inputId = `issue-${interaction.interactionId}-${issue.issueId}`
            const checked = selected.has(issue.issueId)
            return (
              <li key={issue.issueId} className={`issue-card ${checked ? 'selected' : ''}`.trim()}>
                {editable ? (
                  <input
                    id={inputId}
                    type="checkbox"
                    className="issue-check"
                    checked={checked}
                    aria-label={`选择问题：${issue.title}`}
                    onChange={() => toggle(issue.issueId)}
                  />
                ) : (
                  <span className={`issue-state tone-${checked ? 'ok' : 'muted'}`} aria-hidden="true">
                    <StatusIcon tone={checked ? 'ok' : 'muted'} />
                  </span>
                )}
                <div className="issue-main">
                  <div className="issue-head">
                    {editable ? (
                      <label htmlFor={inputId} className="issue-title">
                        {issue.title}
                      </label>
                    ) : (
                      <b className="issue-title">{issue.title}</b>
                    )}
                    <span className="tag tone-muted inline-tag">
                      <StatusIcon tone="muted" />
                      {issue.issueId}
                    </span>
                    <span className={`tag tone-${severityTone(issue.severity)} inline-tag`}>
                      <StatusIcon tone={severityTone(issue.severity)} />
                      {severityTitle(issue.severity)}
                    </span>
                    <span className="tag tone-muted inline-tag">{issue.origin === 'user' ? '用户补充' : '审查者提出'}</span>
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

      <div className="field">
        <label htmlFor={`review-additions-${interaction.interactionId}`}>补充其他问题（可选，每行一条，最多 20 条）</label>
        <textarea
          id={`review-additions-${interaction.interactionId}`}
          rows={3}
          maxLength={4000}
          value={additionsText}
          disabled={!editable}
          placeholder="例如：补充节假日的审批时限"
          onChange={(event) => setDraft(draftKey, event.target.value)}
        />
        <small className="hint">
          已识别 {additions.length} 条补充问题；勾选 {selected.size} 项。空勾选且空补充时不能提交审查意见。
        </small>
      </div>

      {editable ? (
        <>
          <div className="form-actions between wrap">
            <button
              type="button"
              className="btn text danger-text"
              onClick={requestIgnoreAll}
              disabled={!canIgnoreAll || submitting}
              title="忽略全部审查意见并继续；不会携带已勾选的问题"
            >
              <StatusIcon tone="wait" />
              <span>全部忽略并继续</span>
            </button>
            <button type="button" className="btn primary" onClick={submitResolve} disabled={!hasInput || submitting}>
              {submitting ? <span className="spinner" aria-hidden="true" /> : <StatusIcon tone="ok" />}
              <span>{resolveLabel}</span>
            </button>
          </div>
          {!hasInput ? (
            <p className="hint" role="status">
              请勾选至少一个问题，或填写补充问题；若接受全部风险，请选择“全部忽略并继续”。
            </p>
          ) : null}
        </>
      ) : (
        <p className="hint readonly-note">只读表单：不提供审查处置入口。</p>
      )}

      <ConfirmDialog
        open={confirmOpen}
        title="忽略全部审查意见？"
        confirmLabel="确认全部忽略"
        cancelLabel="返回"
        danger
        busy={submitting}
        onConfirm={confirmIgnoreAll}
        onCancel={() => setConfirmOpen(false)}
      >
        <p>被忽略的问题会保留在交付记录中，本次不会勾选或补充任何问题。</p>
        <p>
          {isCode
            ? '确认后将进入交付清单；代码审查标记为已忽略，不再创建修复任务。'
            : '确认后系统将自动生成设计规格和任务清单，并开始执行，不再返回群聊复议。'}
        </p>
        <p className="warn-text">只读历史回放不会提供此操作；当前为正在等待处置的审查表单。</p>
      </ConfirmDialog>
    </div>
  )
}
