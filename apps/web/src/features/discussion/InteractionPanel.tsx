import type { InteractionView } from '@se-workflow/contracts'
import { Icon } from '../../components/icons.js'
import { InteractionStateTag } from '../../components/Status.js'
import { INTERACTION_KIND_TITLES } from '../../app/format.js'
import { ClarificationForm } from './ClarificationForm.js'
import { ProposalForm } from './ProposalForm.js'
import { ReviewForm } from './ReviewForm.js'
import { TopicDecisionForm } from './TopicDecisionForm.js'
import { isEditable, summarizeInteraction } from './interactions.js'
import type { InteractionFormProps, ProposalContentMap } from './interactions.js'

export interface InteractionPanelProps extends Omit<InteractionFormProps, 'interaction'> {
  interaction: InteractionView
  contents?: ProposalContentMap
  contentHint?: string
  /** 多个待办并存时的队列标识，如「待办 1/2」。 */
  headingPrefix?: string
}

/** 已解决/过期/取消表单的只读摘要：只展示记录，不渲染任何提交控件。 */
export function InteractionSummary({ interaction }: { interaction: InteractionView }) {
  const lines = summarizeInteraction(interaction)
  return (
    <div className="interaction-summary" data-interaction-id={interaction.interactionId} data-interaction-kind={interaction.kind}>
      <div className="row between wrap">
        <div className="row wrap">
          <b>{INTERACTION_KIND_TITLES[interaction.kind] ?? interaction.kind}</b>
          <InteractionStateTag state={interaction.state} />
          <small className="hint">对象版本 v{interaction.version}</small>
        </div>
        <small className="hint">只读记录</small>
      </div>
      <ul className="summary-lines">
        {lines.map((line, index) => (
          <li key={index}>{line}</li>
        ))}
      </ul>
    </div>
  )
}

/**
 * 单次表单的展示容器：
 * - state==='open' 且非只读：渲染可提交表单；已解决/过期/取消：只读摘要。
 * - 历史回放（readOnly）：open 表单也只读展示，不渲染任何提交按钮。
 * 提交由上层校验 runId / interaction.version 并通过 expectedVersion 发送。
 */
export function InteractionPanel({
  interaction,
  runId,
  readOnly,
  submitting,
  error,
  onSubmit,
  contents,
  contentHint,
  headingPrefix,
}: InteractionPanelProps) {
  if (interaction.state !== 'open') {
    return <InteractionSummary interaction={interaction} />
  }
  const editable = isEditable(interaction, readOnly)
  const formCommon: InteractionFormProps = {
    interaction,
    runId,
    readOnly: readOnly || !editable,
    submitting,
    error,
    onSubmit,
  }
  const kindLabel = INTERACTION_KIND_TITLES[interaction.kind] ?? interaction.kind
  return (
    <section
      className="interaction-panel"
      id={`interaction-${interaction.interactionId}`}
      data-interaction-id={interaction.interactionId}
      data-interaction-kind={interaction.kind}
      aria-label={`${kindLabel}（${interaction.state === 'open' ? '待处理' : interaction.state}）`}
    >
      <header className="dock-head">
        <div className="row wrap">
          {headingPrefix ? <span className="tag tone-wait">{headingPrefix}</span> : null}
          <b>{kindLabel}</b>
          <InteractionStateTag state={interaction.state} />
          <small className="hint">对象版本 v{interaction.version}</small>
          {readOnly ? (
            <span className="tag tone-muted">
              <Icon name="lock" /> 只读回放
            </span>
          ) : null}
        </div>
        {!readOnly && !editable ? <small className="hint">当前不可提交（服务端标记 canAnswer=false），请等待状态刷新。</small> : null}
      </header>
      {interaction.kind === 'clarification' ? <ClarificationForm {...formCommon} /> : null}
      {interaction.kind === 'proposal' ? (
        <ProposalForm {...formCommon} contents={contents} contentHint={contentHint} />
      ) : null}
      {interaction.kind === 'topic_decision' ? <TopicDecisionForm {...formCommon} /> : null}
      {interaction.kind === 'requirement_review' || interaction.kind === 'code_review' ? (
        <ReviewForm {...formCommon} />
      ) : null}
      {readOnly ? (
        <p className="hint readonly-note">历史回放：此表单在所选事件时刻尚未处理，只读展示，不提供回答入口。</p>
      ) : null}
    </section>
  )
}
