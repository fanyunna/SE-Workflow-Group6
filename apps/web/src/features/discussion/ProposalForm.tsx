import { useMemo, useRef, useState } from 'react'
import { ErrorBanner } from '../../components/Feedback.js'
import { Markdown } from '../../components/Markdown.js'
import { StatusIcon } from '../../components/Status.js'
import { useAppStore } from '../../transport/store.js'
import {
  interactionDraftKey,
  isEditable,
  parseProposalPayload,
} from './interactions.js'
import type {
  InteractionFormProps,
  ProposalBatchContent,
  ProposalContentMap,
  ProposalFeedbackSource,
} from './interactions.js'
import { ProposalFeedbackNote, ProposalPastBatches, stripLeadingProposalTitle } from './ProposalContent.js'

export interface ProposalFormProps extends InteractionFormProps {
  /** proposalId → 完整 Markdown 正文；缺失时退化为 payload.preview。 */
  contents?: ProposalContentMap
  /** 完整正文加载失败时的提示（不阻塞表单）。 */
  contentHint?: string
  /** 全部方案批次正文（含此前批次）；此前批次折叠展示，正文来自 /proposals 或 payload 兜底。 */
  batches?: ProposalBatchContent[]
  /** 当前批次来源（最近一次用户反馈文本/针对项）。 */
  feedbackSource?: ProposalFeedbackSource
}

const LETTERS = ['A', 'B', 'C', 'D']

/**
 * 方案确认表单：
 * - 1～3 张卡片（完整正文 Markdown），选择与反馈互斥：选择方案会清空意见，填写意见会取消选择。
 * - 空意见禁止提交反馈；未选择方案禁止确认选择；两者不会同时提交。
 */
export function ProposalForm({
  interaction,
  runId,
  readOnly,
  paused,
  submitting,
  error,
  onSubmit,
  contents,
  contentHint,
  batches,
  feedbackSource,
}: ProposalFormProps) {
  const payload = useMemo(() => parseProposalPayload(interaction.payload), [interaction.payload])
  const editable = isEditable(interaction, readOnly)
  const draftKey = interactionDraftKey(runId, interaction.interactionId, 'proposal-feedback')
  const feedback = useAppStore((s) => s.drafts[draftKey] ?? '')
  const setDraft = useAppStore((s) => s.setDraft)
  const clearDraft = useAppStore((s) => s.clearDraft)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [targetId, setTargetId] = useState<string | null>(null)
  const [validation, setValidation] = useState<string | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  const feedbackText = feedback.trim()
  const canSelect = editable && !paused && selectedId !== null
  const canFeedback = editable && !paused && feedbackText.length > 0 && selectedId === null

  const choose = (proposalId: string) => {
    setSelectedId(proposalId)
    setTargetId(null)
    // 互斥：选择方案即放弃已填写的意见。
    clearDraft(draftKey)
    setValidation(null)
  }
  const focusFeedback = (proposalId: string | null) => {
    setTargetId(proposalId)
    setSelectedId(null)
    setValidation(null)
    textareaRef.current?.focus()
  }
  const onFeedbackChange = (value: string) => {
    setDraft(draftKey, value)
    if (selectedId) setSelectedId(null)
    setValidation(null)
  }
  const submitSelect = () => {
    if (!selectedId || paused) {
      setValidation('请先选择一项方案，或填写意见后提交反馈。')
      return
    }
    setValidation(null)
    onSubmit({ action: 'select', proposalId: selectedId })
  }
  const submitFeedback = () => {
    if (!feedbackText || paused) {
      setValidation('请填写对方案的意见后再提交。')
      return
    }
    if (selectedId) {
      setValidation('不能同时选择方案和提交意见。')
      return
    }
    const body: Record<string, unknown> = { action: 'feedback', text: feedbackText }
    if (targetId) body.targetId = targetId
    setValidation(null)
    onSubmit(body)
  }

  return (
    <div className="interaction-form proposal-form" aria-label="方案选择表单">
      {error ? <ErrorBanner error={error} compact /> : null}
      <div className="form-meta">
        <span className="hint">
          方案批次 第 {payload.batchNo} 批 · 共 {payload.items.length} 项
        </span>
        {contentHint ? <span className="hint warn-text">{contentHint}</span> : null}
      </div>
      <ProposalFeedbackNote source={feedbackSource} />
      <ProposalPastBatches batches={batches ?? []} currentBatchNo={payload.batchNo} />
      {payload.items.length === 0 ? (
        <p className="hint">方案内容不完整，未找到可选择的方案。</p>
      ) : (
        <div className="proposal-grid">
          {payload.items.map((item, index) => {
            const selected = selectedId === item.proposalId
            const content = contents?.[item.proposalId]?.content ?? item.preview ?? ''
            const recommendation = item.recommendation ?? contents?.[item.proposalId]?.recommendation
            const target = targetId === item.proposalId
            return (
              <section
                key={item.proposalId}
                className={`proposal-card ${selected ? 'selected' : ''}`.trim()}
                aria-label={`方案 ${LETTERS[index] ?? index + 1}：${item.title}`}
                data-proposal-id={item.proposalId}
              >
                <div className="proposal-head">
                  <span className="proposal-letter" aria-hidden="true">
                    {LETTERS[index] ?? String(index + 1)}
                  </span>
                  <h3>{item.title}</h3>
                  {item.recommended ? (
                    <span className="tag tone-info">
                      <StatusIcon tone="info" /> 推荐
                    </span>
                  ) : null}
                  {selected ? (
                    <span className="tag tone-ok">
                      <StatusIcon tone="ok" /> 已选
                    </span>
                  ) : null}
                </div>
                {recommendation ? (
                  <p className="hint proposal-recommendation">
                    <StatusIcon tone="info" /> 主持人建议：{recommendation}
                  </p>
                ) : null}
                <div className="proposal-body">
                  {content ? (
                    <Markdown content={stripLeadingProposalTitle(content, item.title)} />
                  ) : (
                    <p className="hint">暂无方案正文摘要，可等待完整正文发布后查看。</p>
                  )}
                </div>
                {editable ? (
                  <div className="proposal-actions">
                    <button
                      type="button"
                      className={`btn sm ${selected ? 'primary' : ''}`.trim()}
                      aria-pressed={selected}
                      aria-label={`选择此方案：${item.title}`}
                      onClick={() => choose(item.proposalId)}
                    >
                      <StatusIcon tone={selected ? 'ok' : 'muted'} />
                      <span>{selected ? '已选此方案' : '选择此方案'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn text sm"
                      aria-pressed={target}
                      aria-label={`针对此项提意见：${item.title}`}
                      onClick={() => focusFeedback(target ? null : item.proposalId)}
                    >
                      <span>{target ? '已针对此项' : '针对此项提意见'}</span>
                    </button>
                  </div>
                ) : null}
              </section>
            )
          })}
        </div>
      )}

      {editable ? (
        <>
          <div className="field">
            <label htmlFor={`proposal-feedback-${interaction.interactionId}`}>对方案的意见</label>
            <textarea
              id={`proposal-feedback-${interaction.interactionId}`}
              ref={textareaRef}
              rows={3}
              maxLength={4000}
              value={feedback}
              placeholder="对某项方案不满意，或想换一个方向… 请说明希望修改的内容"
              aria-describedby={`proposal-feedback-hint-${interaction.interactionId}`}
              onChange={(event) => onFeedbackChange(event.target.value)}
            />
            <small id={`proposal-feedback-hint-${interaction.interactionId}`} className="hint">
              {targetId ? '意见将针对此方案提交；点击“选择此方案”会清空意见。' : '选择方案与提交意见只能二选一；选择会清空意见。'}
            </small>
          </div>
          {validation ? (
            <p className="form-error" role="alert">
              {validation}
            </p>
          ) : null}
          <div className="form-actions between wrap">
            <div className="row gap-sm">
              <button type="button" className="btn primary" onClick={submitSelect} disabled={!canSelect || submitting}>
                {submitting ? <span className="spinner" aria-hidden="true" /> : <StatusIcon tone="ok" />}
                <span>确认选择</span>
              </button>
              <button type="button" className="btn" onClick={submitFeedback} disabled={!canFeedback || submitting}>
                <StatusIcon tone="wait" />
                <span>提交意见，重新提案</span>
              </button>
            </div>
            <span className="hint" aria-live="polite">
              {selectedId ? `已选择方案：${payload.items.find((i) => i.proposalId === selectedId)?.title ?? selectedId}` : ''}
              {!selectedId && feedbackText ? '将提交意见，由主持人重新提案' : ''}
            </span>
          </div>
        </>
      ) : (
        <p className="hint readonly-note">
          {readOnly ? '只读回放：该方案表单在当前查看时刻尚未处理，不提供选择或反馈入口。' : '该方案批次已结束，仅供只读查看。'}
        </p>
      )}
    </div>
  )
}
