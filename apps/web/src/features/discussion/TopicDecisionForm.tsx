import { useMemo, useState } from 'react'
import { ErrorBanner } from '../../components/Feedback.js'
import { StatusIcon } from '../../components/Status.js'
import { useAppStore } from '../../transport/store.js'
import {
  interactionDraftKey,
  isEditable,
  parseTopicDecisionPayload,
} from './interactions.js'
import type { InteractionFormProps } from './interactions.js'

/**
 * 议题裁决表单：选择建议项或填写自定义裁决，二者互斥；无有效内容时禁止提交。
 * 仅在主持人请求裁决时出现（会议常规发言阶段不提供输入框）。
 */
export function TopicDecisionForm({ interaction, runId, readOnly, paused, submitting, error, onSubmit }: InteractionFormProps) {
  const payload = useMemo(() => parseTopicDecisionPayload(interaction.payload), [interaction.payload])
  const editable = isEditable(interaction, readOnly)
  const draftKey = interactionDraftKey(runId, interaction.interactionId, 'topic-custom')
  const customText = useAppStore((s) => s.drafts[draftKey] ?? '')
  const setDraft = useAppStore((s) => s.setDraft)
  const clearDraft = useAppStore((s) => s.clearDraft)
  const [optionId, setOptionId] = useState<string | null>(null)
  const trimmed = customText.trim()
  const canSubmit = editable && !paused && (optionId !== null || trimmed.length > 0)

  const chooseOption = (id: string) => {
    setOptionId(id)
    clearDraft(draftKey)
  }
  const onCustomChange = (value: string) => {
    setDraft(draftKey, value)
    if (optionId) setOptionId(null)
  }
  const submit = () => {
    if (!editable || paused) return
    if (optionId) {
      onSubmit({ optionId })
      return
    }
    if (trimmed) {
      onSubmit({ customText: trimmed })
    }
  }

  return (
    <div className="interaction-form topic-form" aria-label="议题裁决表单">
      {error ? <ErrorBanner error={error} compact /> : null}
      <div className="topic-box">
        <div className="hint">
          议题 {payload.topicId || '—'}
          {payload.roundNo != null ? ` · 第 ${payload.roundNo} 轮` : ''}
          {payload.recommendation ? ` · 主持人建议：${payload.recommendation}` : ''}
        </div>
        {payload.question ? <h3>{payload.question}</h3> : null}
      </div>
      {payload.openIssues.length > 0 ? (
        <div className="warn-box">
          <b>仍待明确的问题</b>
          <ul>
            {payload.openIssues.map((issue, index) => (
              <li key={index}>{issue}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <fieldset className="form-question">
        <legend>你的裁决</legend>
        <div className="choices-col">
          {payload.options.map((opt) => {
            const id = `topic-${interaction.interactionId}-${opt.optionId}`
            const checked = optionId === opt.optionId
            return (
              <label key={opt.optionId} className={`choice ${checked ? 'chosen' : ''}`.trim()} htmlFor={id}>
                <input
                  id={id}
                  type="radio"
                  name={`topic-${interaction.interactionId}`}
                  value={opt.optionId}
                  checked={checked}
                  disabled={!editable}
                  onChange={() => chooseOption(opt.optionId)}
                />
                <span>
                  <b>
                    {opt.label}
                    {opt.recommended ? (
                      <span className="tag tone-info inline-tag">
                        <StatusIcon tone="info" /> 建议
                      </span>
                    ) : null}
                  </b>
                  {opt.description ? <small>{opt.description}</small> : null}
                </span>
              </label>
            )
          })}
        </div>
      </fieldset>
      <div className="field">
        <label htmlFor={`topic-custom-${interaction.interactionId}`}>其他意见（自定义裁决）</label>
        <textarea
          id={`topic-custom-${interaction.interactionId}`}
          rows={3}
          maxLength={4000}
          value={customText}
          disabled={!editable}
          placeholder="如果以上选项都不合适，请写出你的明确结论（选择某项后此处会清空）"
          onChange={(event) => onCustomChange(event.target.value)}
        />
        <small className="hint">只能提交一种裁决：选择选项或填写自定义意见。</small>
      </div>
      {editable ? (
        <div className="form-actions">
          <span className="hint" aria-live="polite">
            {optionId
              ? `将提交：${payload.options.find((o) => o.optionId === optionId)?.label ?? optionId}`
              : trimmed
                ? '将提交自定义裁决'
                : '请选择一个选项或填写自定义裁决'}
          </span>
          <button type="button" className="btn primary" onClick={submit} disabled={!canSubmit || submitting}>
            {submitting ? <span className="spinner" aria-hidden="true" /> : <StatusIcon tone="ok" />}
            <span>提交裁决</span>
          </button>
        </div>
      ) : (
        <p className="hint readonly-note">只读表单：不提供裁决入口。</p>
      )}
    </div>
  )
}
