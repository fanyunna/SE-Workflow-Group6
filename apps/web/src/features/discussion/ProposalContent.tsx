import { Icon } from '../../components/icons.js'
import { Markdown } from '../../components/Markdown.js'
import { formatTime } from '../../app/format.js'
import type { ProposalBatchContent, ProposalFeedbackSource } from './interactions.js'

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
        <Icon name="history" /> 此前批次（{past.length} 批，点击展开查看正文/摘要）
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
                <Markdown content={item.content} />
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
  if (!source) {
    return (
      <p className="hint proposal-feedback-source" role="note">
        <Icon name="info" /> 当前版本来源：首批方案（此前没有用户反馈）。
      </p>
    )
  }
  return (
    <div className="proposal-feedback-source" role="note">
      <p className="hint">
        <Icon name="history" /> 当前版本来源：据最近一次用户反馈重新提案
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
