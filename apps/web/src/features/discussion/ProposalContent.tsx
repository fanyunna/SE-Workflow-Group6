import { Icon } from '../../components/icons.js'
import { Markdown } from '../../components/Markdown.js'
import { formatTime } from '../../app/format.js'
import type { ProposalBatchContent, ProposalFeedbackSource } from './interactions.js'

/**
 * 方案正文首行标题与卡片标题相同时去掉重复标题（卡片已展示方案名）。
 * 仅移除完全一致（忽略首尾空白与 Markdown 标题标记）的第一行标题；不同则原样展示。
 */
export function stripLeadingProposalTitle(markdown: string, title: string): string {
  const lines = markdown.split(/\r?\n/)
  let i = 0
  while (i < lines.length && lines[i]!.trim() === '') i += 1
  const match = /^#{1,4}\s+(.*)$/.exec((lines[i] ?? '').trim())
  const heading = match?.[1]?.replace(/[*_`]/g, '').trim() ?? ''
  if (!match || heading !== title.trim()) return markdown
  const rest = lines.slice(i + 1)
  while (rest.length > 0 && rest[0]!.trim() === '') rest.shift()
  return rest.join('\n')
}

/** 方案此前批次折叠区（ProposalForm / 已解决摘要共用）：正文来自 /proposals 或 payload 兜底。 */
export function ProposalPastBatches({
  batches,
  currentBatchNo,
}: {
  batches: ProposalBatchContent[]
  currentBatchNo: number
}) {
  const past = batches
    .filter((batch) => batch.batchNo < currentBatchNo)
    .slice()
    .sort((a, b) => a.batchNo - b.batchNo)
  if (past.length === 0) return null
  return (
    <details className="proposal-past">
      <summary>
        <Icon name="history" /> 此前批次（{past.length} 批）
      </summary>
      {past.map((batch) => (
        <section key={batch.batchNo} className="proposal-past-batch" data-past-batch-no={batch.batchNo}>
          <h4>
            第 {batch.batchNo} 批
            {batch.state ? <small className="hint"> · {batch.state === 'selected' ? '已选定' : batch.state === 'closed' ? '已结束' : '开放中'}</small> : null}
          </h4>
          {batch.items.map((item) => (
            <article
              key={item.proposalId}
              className="proposal-past-item"
              data-past-proposal-id={item.proposalId}
              aria-label={`此前批次 ${batch.batchNo} 方案：${item.title}`}
            >
              <div className="row wrap">
                <b>{item.title}</b>
                <span className="tag tone-muted inline-tag">{item.proposalId}</span>
                {item.recommended ? <span className="tag tone-info inline-tag">推荐</span> : null}
              </div>
              {item.recommendation ? (
                <p className="hint proposal-recommendation">主持人建议：{item.recommendation}</p>
              ) : null}
              {item.content ? (
                <Markdown content={stripLeadingProposalTitle(item.content, item.title)} />
              ) : (
                <p className="hint">该批次未记录正文内容。</p>
              )}
            </article>
          ))}
        </section>
      ))}
    </details>
  )
}

/** 当前版本来源：最近一次 feedback 文本与针对项。 */
export function ProposalFeedbackNote({ source }: { source?: ProposalFeedbackSource }) {
  // 首批方案没有用户反馈来源，不显示说明行（避免无信息量的灰字）。
  if (!source) return null
  return (
    <div className="proposal-feedback-source" role="note">
      <p className="hint">
        <Icon name="history" /> 据最近一次反馈重新提案
        {source.fromBatchNo != null ? `（来自第 ${source.fromBatchNo} 批` : ''}
        {source.at ? ` · ${formatTime(source.at)}` : ''}
        {source.fromBatchNo != null ? '）' : ''}
      </p>
      <p className="proposal-feedback-text">
        <b>上一轮意见：</b>
        {source.text}
      </p>
      {source.targetId ? (
        <p className="hint">
          <b>针对方案：</b>
          {source.targetTitle ? `${source.targetTitle}（${source.targetId}）` : source.targetId}
        </p>
      ) : null}
    </div>
  )
}
