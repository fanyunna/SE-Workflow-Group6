import type { ReactNode } from 'react'
import type { InteractionView, ReviewView } from '@se-workflow/contracts'
import { Icon } from '../../components/icons.js'
import { Markdown } from '../../components/Markdown.js'
import { InteractionStateTag } from '../../components/Status.js'
import { INTERACTION_KIND_TITLES, REVIEW_SCOPE_TITLES } from '../../app/format.js'
import { ClarificationForm } from './ClarificationForm.js'
import { ProposalForm } from './ProposalForm.js'
import { ReviewForm } from './ReviewForm.js'
import { TopicDecisionForm } from './TopicDecisionForm.js'
import {
  asRecord,
  asString,
  asStringArray,
  isEditable,
  parseProposalPayload,
  parseReviewPayload,
  summarizeInteraction,
} from './interactions.js'
import type {
  InteractionFormProps,
  ProposalBatchContent,
  ProposalContentMap,
  ProposalFeedbackSource,
} from './interactions.js'
import { ProposalFeedbackNote, ProposalPastBatches } from './ProposalContent.js'
import { ReviewDetails, ReviewIssueList } from '../reviews/ReviewDetails.js'

export interface InteractionPanelProps extends Omit<InteractionFormProps, 'interaction'> {
  interaction: InteractionView
  contents?: ProposalContentMap
  contentHint?: string
  /** 全部方案批次正文（含此前批次）；历史页来自 `/proposals?atSeq`。 */
  batches?: ProposalBatchContent[]
  /** 当前方案批次的来源（最近一次 feedback 文本/针对项）。 */
  feedbackSource?: ProposalFeedbackSource
  /** 快照中的审查记录：用于已解决审查摘要显示受审版本/问题明细。 */
  reviews?: ReviewView[]
  /** 多个待办并存时的队列标识，如「待办 1/2」。 */
  headingPrefix?: string
}

export interface InteractionSummaryProps {
  interaction: InteractionView
  contents?: ProposalContentMap
  batches?: ProposalBatchContent[]
  feedbackSource?: ProposalFeedbackSource
  reviews?: ReviewView[]
}

/**
 * 已解决/过期/取消表单的只读摘要：只展示记录，不渲染任何提交控件。
 * - 方案：展示当时正文（来自 `/proposals` 或 payload 兜底）与此前批次折叠；
 * - 审查：显示受审版本、问题明细与勾选/补充/忽略处置（优先匹配 snapshot.reviews）。
 */
export function InteractionSummary({ interaction, contents, batches, feedbackSource, reviews }: InteractionSummaryProps) {
  const lines = summarizeInteraction(interaction)
  const payload = asRecord(interaction.payload) ?? {}
  const answer = asRecord(interaction.answer) ?? {}

  let extra: ReactNode = null
  if (interaction.kind === 'proposal') {
    // 只有在拿到了方案正文数据（/proposals 或快照批次）时才展开正文/来源；否则保留摘要行，
    // 避免在仅有 payload preview 的场景（如对话内用户操作记录）把 preview 冒充“当时正文”。
    const hasContentData = Boolean(contents) || (batches?.length ?? 0) > 0
    const parsed = parseProposalPayload(payload)
    const action = asString(answer.action)
    const batch = batches?.find((b) => b.batchNo === parsed.batchNo)
    const batchItems =
      batch && batch.items.length > 0
        ? batch.items
        : parsed.items.map((item) => ({
            proposalId: item.proposalId,
            title: item.title,
            content: contents?.[item.proposalId]?.content ?? item.preview ?? '',
            recommendation: item.recommendation ?? contents?.[item.proposalId]?.recommendation,
          }))
    const chosenId = asString(answer.proposalId)
    const targetId = asString(answer.targetId)
    let focusIds: string[]
    if (action === 'select' && chosenId) focusIds = [chosenId]
    else if (action === 'feedback' && targetId) focusIds = [targetId]
    else focusIds = batchItems.map((item) => item.proposalId)
    const focusItems = batchItems.filter((item) => focusIds.includes(item.proposalId))
    if (hasContentData && (focusItems.length > 0 || (batches && batches.some((b) => b.batchNo < parsed.batchNo)))) {
      extra = (
        <div className="proposal-summary-content">
          {focusItems.map((item) => (
            <section
              key={item.proposalId}
              className="proposal-summary-item"
              data-summary-proposal-id={item.proposalId}
              aria-label={`方案正文：${item.title}`}
            >
              <div className="row wrap">
                <b>{item.title}</b>
                <span className="tag tone-muted inline-tag">{item.proposalId}</span>
                {action === 'select' && item.proposalId === chosenId ? (
                  <span className="tag tone-ok inline-tag">
                    <Icon name="check" /> 已选
                  </span>
                ) : null}
                {targetId && item.proposalId === targetId ? (
                  <span className="tag tone-info inline-tag">反馈针对项</span>
                ) : null}
              </div>
              {item.recommendation ? <p className="hint proposal-recommendation">主持人建议：{item.recommendation}</p> : null}
              {item.content ? (
                <Markdown content={item.content} />
              ) : (
                <p className="hint">未记录方案正文。</p>
              )}
            </section>
          ))}
          <ProposalPastBatches batches={batches ?? []} currentBatchNo={parsed.batchNo} />
          <ProposalFeedbackNote source={feedbackSource} />
        </div>
      )
    }
  } else if (interaction.kind === 'requirement_review' || interaction.kind === 'code_review') {
    const parsed = parseReviewPayload(payload)
    const selected = asStringArray(answer.selectedIssueIds)
    const additions = asStringArray(answer.additions)
    const matched = reviews?.find((r) => r.reviewId === parsed.reviewId || r.reviewId === interaction.subjectId)
    if (matched) {
      extra = (
        <div className="review-summary">
          <ReviewDetails
            review={{
              ...matched,
              selectedIssueIds: matched.selectedIssueIds ?? selected,
              additions: matched.additions ?? additions,
            }}
          />
        </div>
      )
    } else {
      extra = (
        <div className="review-summary">
          <p className="hint review-summary-meta">
            <Icon name="review" /> 受审版本：{parsed.subjectVersion || String(interaction.subjectVersion)}
            {parsed.artifactVersionLabel ? ` · 产物版本 ${parsed.artifactVersionLabel}` : ''}
            {parsed.changeSetId ? ` · 变更集 ${parsed.changeSetId}` : ''} ·{' '}
            {REVIEW_SCOPE_TITLES[interaction.kind === 'code_review' ? 'code' : 'requirements']}
          </p>
          <ReviewIssueList
            issues={parsed.issues}
            selectedIssueIds={selected}
            additions={additions}
            ignoredIssueIds={asStringArray(answer.ignoredIssueIds)}
          />
        </div>
      )
    }
  }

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
      {extra}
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
  batches,
  feedbackSource,
  reviews,
  headingPrefix,
}: InteractionPanelProps) {
  if (interaction.state !== 'open') {
    return (
      <InteractionSummary
        interaction={interaction}
        contents={contents}
        batches={batches}
        feedbackSource={feedbackSource}
        reviews={reviews}
      />
    )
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
        <ProposalForm
          {...formCommon}
          contents={contents}
          contentHint={contentHint}
          batches={batches}
          feedbackSource={feedbackSource}
        />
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
