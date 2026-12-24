import { useMemo, useState } from 'react'
import { ErrorBanner } from '../../components/Feedback.js'
import { StatusIcon } from '../../components/Status.js'
import {
  buildClarificationPayload,
  isEditable,
  missingClarificationQuestions,
  parseClarificationAnswers,
  parseClarificationQuestions,
} from './interactions.js'
import type { ClarificationAnswerValue, InteractionFormProps } from './interactions.js'

/** 需求澄清表单：single / multi / text 三类问题；必答项未完成时禁止提交。 */
export function ClarificationForm({ interaction, readOnly, paused, submitting, error, onSubmit }: InteractionFormProps) {
  const questions = useMemo(() => parseClarificationQuestions(interaction.payload), [interaction.payload])
  const editable = isEditable(interaction, readOnly)
  const [answers, setAnswers] = useState<Record<string, ClarificationAnswerValue>>(() =>
    parseClarificationAnswers(interaction),
  )
  const missing = missingClarificationQuestions(questions, answers)

  const setAnswer = (qid: string, value: ClarificationAnswerValue) => {
    setAnswers((prev) => ({ ...prev, [qid]: value }))
  }
  const toggleMulti = (qid: string, optionId: string) => {
    setAnswers((prev) => {
      const current = Array.isArray(prev[qid]) ? (prev[qid] as string[]) : []
      const next = current.includes(optionId) ? current.filter((id) => id !== optionId) : [...current, optionId]
      return { ...prev, [qid]: next }
    })
  }
  const submit = () => {
    if (!editable || paused || missing.length > 0) return
    onSubmit(buildClarificationPayload(questions, answers))
  }

  if (questions.length === 0) {
    return (
      <div className="interaction-form">
        {error ? <ErrorBanner error={error} compact /> : null}
        <p className="hint">表单数据不完整，未找到需要回答的问题。</p>
      </div>
    )
  }

  return (
    <div className="interaction-form" aria-label="需求澄清表单">
      {error ? <ErrorBanner error={error} compact /> : null}
      {questions.map((q, index) => {
        const value = answers[q.id]
        const legendId = `clarify-${interaction.interactionId}-${q.id}-legend`
        return (
          <fieldset key={q.id} className="form-question" aria-labelledby={legendId}>
            <legend id={legendId}>
              <span className="q-index">Q{index + 1}</span>
              {q.prompt}
              {q.required ? (
                <span className="req" aria-label="必答">
                  *
                </span>
              ) : (
                <span className="tag tone-muted opt-tag">选填</span>
              )}
            </legend>
            {q.kind === 'single' ? (
              <div className="choices-col" role="radiogroup" aria-labelledby={legendId}>
                {q.options.map((opt) => {
                  const id = `clarify-${interaction.interactionId}-${q.id}-${opt.id}`
                  return (
                    <label key={opt.id} className="choice" htmlFor={id}>
                      <input
                        id={id}
                        type="radio"
                        name={`clarify-${interaction.interactionId}-${q.id}`}
                        value={opt.id}
                        checked={value === opt.id}
                        disabled={!editable}
                        onChange={() => setAnswer(q.id, opt.id)}
                      />
                      <span>
                        <b>{opt.label}</b>
                        {opt.description ? <small>{opt.description}</small> : null}
                      </span>
                    </label>
                  )
                })}
              </div>
            ) : null}
            {q.kind === 'multi' ? (
              <div className="choices-col" role="group" aria-labelledby={legendId}>
                {q.options.map((opt) => {
                  const id = `clarify-${interaction.interactionId}-${q.id}-${opt.id}`
                  const selected = Array.isArray(value) && value.includes(opt.id)
                  return (
                    <label key={opt.id} className="choice" htmlFor={id}>
                      <input
                        id={id}
                        type="checkbox"
                        value={opt.id}
                        checked={selected}
                        disabled={!editable}
                        onChange={() => toggleMulti(q.id, opt.id)}
                      />
                      <span>
                        <b>{opt.label}</b>
                        {opt.description ? <small>{opt.description}</small> : null}
                      </span>
                    </label>
                  )
                })}
              </div>
            ) : null}
            {q.kind === 'text' ? (
              <div className="field">
                <label htmlFor={`clarify-${interaction.interactionId}-${q.id}-text`} className="sr-only">
                  {q.prompt}
                </label>
                <textarea
                  id={`clarify-${interaction.interactionId}-${q.id}-text`}
                  rows={3}
                  maxLength={2000}
                  value={typeof value === 'string' ? value : ''}
                  disabled={!editable}
                  placeholder="请输入你的回答"
                  onChange={(event) => setAnswer(q.id, event.target.value)}
                />
              </div>
            ) : null}
          </fieldset>
        )
      })}
      {editable ? (
        <div className="form-actions">
          <span className="hint" aria-live="polite">
            {missing.length > 0 ? (
              <>
                <StatusIcon tone="wait" /> 还有 {missing.length} 个必答项未填写
              </>
            ) : (
              <>
                <StatusIcon tone="ok" /> 必答项已填写完整
              </>
            )}
          </span>
          <button type="button" className="btn primary" onClick={submit} disabled={missing.length > 0 || submitting || paused}>
            {submitting ? <span className="spinner" aria-hidden="true" /> : null}
            <span>提交回答</span>
          </button>
        </div>
      ) : (
        <p className="hint readonly-note">只读表单：不提供回答入口。</p>
      )}
    </div>
  )
}
