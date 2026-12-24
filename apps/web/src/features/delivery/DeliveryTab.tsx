import { useMemo } from 'react'
import type { DeliveryView, ReviewView, RunSnapshot } from '@se-workflow/contracts'
import { EmptyState } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import { StatusIcon } from '../../components/Status.js'
import {
  ARTIFACT_KIND_TITLES,
  REVIEW_SCOPE_TITLES,
  formatDateTime,
  taskStatusTitle,
  taskStatusTone,
} from '../../app/format.js'
import { CommandRecords } from '../commands/CommandRecords.js'
import { selectCommandRecords } from '../commands/commands.js'
import { ReviewDetails } from '../reviews/ReviewDetails.js'

export interface DeliveryTabProps {
  runId: string
  snapshot: RunSnapshot
  /** 历史回放/只读：同样只展示 as-of 数据，不读取当前工作区或触发命令。 */
  readOnly?: boolean
  atSeq?: number
}

interface IgnoredEntry {
  issueId: string
  title?: string
  location?: string
  reviewId?: string
  scope?: string
}

function collectIgnoredEntries(
  deliveries: DeliveryView[],
  reviews: ReviewView[],
): IgnoredEntry[] {
  const reviewById = new Map(reviews.map((r) => [r.reviewId, r]))
  const issueIndex = new Map<string, { title: string; location: string; reviewId: string; scope: string }>()
  for (const review of reviews) {
    for (const issue of review.issues ?? []) {
      issueIndex.set(issue.issueId, {
        title: issue.title,
        location: issue.location,
        reviewId: review.reviewId,
        scope: review.scope,
      })
    }
  }
  const entries = new Map<string, IgnoredEntry>()
  const add = (issueId: string, reviewId?: string) => {
    if (!issueId || entries.has(issueId)) return
    const fromIndex = issueIndex.get(issueId)
    const review = reviewId ? reviewById.get(reviewId) : undefined
    entries.set(issueId, {
      issueId,
      title: fromIndex?.title,
      location: fromIndex?.location,
      reviewId: fromIndex?.reviewId ?? reviewId ?? review?.reviewId,
      scope: fromIndex?.scope ?? review?.scope,
    })
  }
  for (const delivery of deliveries) {
    for (const id of delivery.ignoredIssueIds ?? []) add(id)
  }
  for (const review of reviews) {
    for (const id of review.ignoredIssueIds ?? []) add(id, review.reviewId)
  }
  return Array.from(entries.values())
}

/**
 * 交付清单标签（R17）：
 * - 交付记录元信息（deliveryId、时间、changeSetId、验证结论；testsRun=false 明示“未执行测试”）；
 * - 产物版本、任务状态、审查轮次（snapshot.reviews 全量明细）、用户忽略项汇总、命令记录；
 * - 历史回放仅使用 as-of 快照数据；不读取当前工作区文件、不提供停止/复用命令动作。
 */
export function DeliveryTab({ runId, snapshot, readOnly = false, atSeq }: DeliveryTabProps) {
  const deliveries = useMemo(() => snapshot.deliveries ?? [], [snapshot.deliveries])
  const reviews = useMemo(() => snapshot.reviews ?? [], [snapshot.reviews])
  const commands = useMemo(() => selectCommandRecords(snapshot, snapshot.approvals), [snapshot])
  const ignored = useMemo(() => collectIgnoredEntries(deliveries, reviews), [deliveries, reviews])
  const taskById = useMemo(() => new Map((snapshot.tasks ?? []).map((t) => [t.taskId, t])), [snapshot.tasks])

  const latest = deliveries[deliveries.length - 1]
  const deliveredReviewIds = useMemo(
    () => new Set(deliveries.flatMap((d) => d.reviewIds ?? [])),
    [deliveries],
  )
  const missingReviewIds = useMemo(() => {
    const known = new Set(reviews.map((r) => r.reviewId))
    return Array.from(deliveredReviewIds).filter((id) => !known.has(id))
  }, [deliveredReviewIds, reviews])

  const artifactVersions = useMemo(() => {
    if (latest && (latest.artifactVersions?.length ?? 0) > 0) return latest.artifactVersions ?? []
    const latestVersions = [
      ...(snapshot.artifacts?.requirements ?? []),
      ...(snapshot.artifacts?.design ?? []),
      ...(snapshot.artifacts?.tasks ?? []),
    ].map((v) => ({ kind: v.kind, versionNo: v.versionNo, versionId: v.versionId, versionLabel: v.versionLabel }))
    const seen = new Set<string>()
    return latestVersions.filter((v) => {
      if (seen.has(v.kind)) return false
      seen.add(v.kind)
      return true
    })
  }, [latest, snapshot.artifacts])

  const taskStatuses = useMemo(() => {
    if (latest && (latest.taskStatuses?.length ?? 0) > 0) return latest.taskStatuses ?? []
    return (snapshot.tasks ?? []).map((t) => ({ taskId: t.taskId, status: t.status, revision: t.revision }))
  }, [latest, snapshot.tasks])

  return (
    <div className="delivery-tab">
      {readOnly || atSeq != null ? (
        <p className="hint readonly-note">
          <Icon name="lock" /> 只读展示：交付清单按截至事件 #{atSeq ?? snapshot.asOfSeq} 的记录回放，不读取当前工作区文件，也不提供重试或复用命令动作。
        </p>
      ) : null}

      {deliveries.length === 0 ? (
        <EmptyState compact icon="box" title="尚未生成交付记录">
          交付阶段冻结清单后会在此展示交付元信息、产物版本、任务状态、审查轮次与命令记录；当前还没有交付记录。
        </EmptyState>
      ) : (
        <section className="delivery-section" aria-label="交付记录">
          <div className="section-head">
            <h3 className="section-title">
              <Icon name="box" /> 交付记录
              <small>{deliveries.length} 条</small>
            </h3>
            <small className="hint">交付时冻结的清单引用</small>
          </div>
          {deliveries.map((delivery) => {
            const testsRun = delivery.verification?.testsRun === true
            return (
              <article key={delivery.deliveryId} className="card delivery-record" data-delivery-id={delivery.deliveryId}>
                <header className="row wrap delivery-record-head">
                  <span className="tag tone-info">
                    <Icon name="box" /> 交付 {delivery.deliveryId}
                  </span>
                  <span className="hint">记录时间 {formatDateTime(delivery.recordedAt)}</span>
                  <span className="hint">
                    变更集 {delivery.changeSetId ? <code>{delivery.changeSetId}</code> : '未记录（无变更集）'}
                  </span>
                  <span className="push" />
                  <span className={`tag ${testsRun ? 'tone-ok' : 'tone-wait'}`}>
                    <StatusIcon tone={testsRun ? 'ok' : 'wait'} />
                    {testsRun ? '已执行测试' : '未执行测试'}
                  </span>
                </header>
                <div className={`warn-box delivery-verification ${testsRun ? 'tests-run' : 'tests-not-run'}`} role="note">
                  <b>验证结论：</b>
                  {testsRun ? '已执行测试' : '未执行测试'}
                  {delivery.verification?.notes ? <> · {delivery.verification.notes}</> : null}
                </div>

                <div className="delivery-grid">
                  <section className="delivery-block" aria-label="产物版本">
                    <h4>
                      <Icon name="file" /> 产物版本
                    </h4>
                    {artifactVersions.length === 0 ? (
                      <p className="hint">交付记录未包含产物版本。</p>
                    ) : (
                      <ul className="delivery-list">
                        {artifactVersions.map((v) => (
                          <li key={`${v.kind}-${v.versionId}`}>
                            <span className="tag tone-muted">{ARTIFACT_KIND_TITLES[v.kind] ?? v.kind}</span>
                            <b>{v.versionLabel}</b>
                            <small className="hint">
                              v{v.versionNo} · <code>{v.versionId}</code>
                            </small>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>

                  <section className="delivery-block" aria-label="任务状态">
                    <h4>
                      <Icon name="code" /> 任务状态
                    </h4>
                    {taskStatuses.length === 0 ? (
                      <p className="hint">交付记录未包含任务状态。</p>
                    ) : (
                      <ul className="delivery-list">
                        {taskStatuses.map((t) => {
                          const tone = taskStatusTone(t.status)
                          const title = taskById.get(t.taskId)?.title
                          return (
                            <li key={`${t.taskId}-${t.revision}`}>
                              <span className="tag tone-muted">{t.taskId}</span>
                              {title ? <span>{title}</span> : null}
                              <span className={`tag tone-${tone}`}>
                                <StatusIcon tone={tone} />
                                {taskStatusTitle(t.status)}
                              </span>
                              <small className="hint">修订 v{t.revision}</small>
                            </li>
                          )
                        })}
                      </ul>
                    )}
                  </section>
                </div>

                <section className="delivery-block" aria-label="交付审查引用">
                  <h4>
                    <Icon name="review" /> 交付引用的审查
                  </h4>
                  {(delivery.reviewIds ?? []).length === 0 ? (
                    <p className="hint">交付记录未引用审查轮次。</p>
                  ) : (
                    <div className="row wrap">
                      {(delivery.reviewIds ?? []).map((id) => {
                        const review = reviews.find((r) => r.reviewId === id)
                        return (
                          <span key={id} className="tag tone-muted">
                            {review ? `${REVIEW_SCOPE_TITLES[review.scope] ?? review.scope} ` : '审查 '}
                            {id}
                          </span>
                        )
                      })}
                    </div>
                  )}
                </section>
              </article>
            )
          })}
        </section>
      )}

      <section className="delivery-section" aria-label="用户忽略项汇总">
        <div className="section-head">
          <h3 className="section-title">
            <Icon name="xcircle" /> 用户忽略项汇总
            <small>{ignored.length} 项</small>
          </h3>
          <small className="hint">来自审查处置与交付冻结的 ignoredIssueIds</small>
        </div>
        {ignored.length === 0 ? (
          <p className="hint">没有用户忽略项。</p>
        ) : (
          <ul className="delivery-list ignored-list">
            {ignored.map((entry) => (
              <li key={entry.issueId} data-ignored-issue-id={entry.issueId}>
                <span className="tag tone-muted">{entry.issueId}</span>
                {entry.title ? <b>{entry.title}</b> : <span className="hint">（未找到问题明细）</span>}
                {entry.location ? <small className="hint">位置：{entry.location}</small> : null}
                {entry.scope ? <span className="tag tone-muted">{REVIEW_SCOPE_TITLES[entry.scope as 'requirements' | 'code'] ?? entry.scope}</span> : null}
                {entry.reviewId ? <small className="hint">审查 {entry.reviewId}</small> : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="delivery-section" aria-label="审查轮次">
        <div className="section-head">
          <h3 className="section-title">
            <Icon name="review" /> 审查轮次
            <small>{reviews.length} 次</small>
          </h3>
          <small className="hint">按 snapshot.reviews 列出需求审查 / 代码审查；含问题明细与处置结果</small>
        </div>
        {reviews.length === 0 ? (
          <p className="hint">尚无审查记录。</p>
        ) : (
          <div className="review-rounds">
            {reviews.map((review) => (
              <ReviewDetails key={review.reviewId} review={review} inDelivery={deliveredReviewIds.has(review.reviewId)} />
            ))}
          </div>
        )}
        {missingReviewIds.length > 0 ? (
          <p className="hint warn-text">
            <Icon name="alert" /> 交付记录引用了 {missingReviewIds.length} 次未出现在当前快照中的审查：{missingReviewIds.join('、')}。
          </p>
        ) : null}
      </section>

      <section className="delivery-section" aria-label="交付命令记录">
        <div className="section-head">
          <h3 className="section-title">
            <Icon name="terminal" /> 命令记录
            <small>{commands.length} 条</small>
          </h3>
          <small className="hint">优先 snapshot.commands；缺失时以已结束审批兜底；长输出折叠并标“已截断”</small>
        </div>
        <CommandRecords
          runId={runId}
          commands={commands}
          readOnly
          allowStop={false}
          emptyHint="交付清单中暂无命令记录：快照未提供命令列表，也没有已结束的审批命令。"
        />
      </section>
    </div>
  )
}
