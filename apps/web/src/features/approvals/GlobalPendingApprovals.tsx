import { useMemo, useState } from 'react'
import { Link } from '../../app/router.js'
import type { ApprovalDecision, ApprovalView } from '@se-workflow/contracts'
import { ErrorBanner, LoadingBlock } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import { ApiError, isApiError } from '../../transport/api.js'
import { useApprovalDecision } from '../../transport/mutations.js'
import { useApprovals } from '../../transport/queries.js'
import { useAppStore } from '../../transport/store.js'
import { ApprovalCard } from './ApprovalCard.js'
import { APPROVAL_KIND_TITLES, formatDateTime } from '../../app/format.js'
import { isApprovableOnHome, isRunLinkedApproval } from './approvalRules.js'

export interface GlobalPendingApprovalsProps {
  activeRunId?: string | null
}

/**
 * 首页全局待办：
 * - 无 runId 的 init 审批可在此「批准一次/拒绝」；
 * - 运行内待批只给出「前往运行」入口（实际审批只能在活动运行页按 runId 校验后提交）。
 */
export function GlobalPendingApprovals({ activeRunId }: GlobalPendingApprovalsProps) {
  const query = useApprovals({ state: 'pending' })
  const mutation = useApprovalDecision()
  const showToast = useAppStore((s) => s.showToast)
  const [error, setError] = useState<unknown>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const items = query.data ?? []
  const initItems = useMemo(() => items.filter((a) => isApprovableOnHome(a)), [items])
  const runLinked = useMemo(() => items.filter((a) => isRunLinkedApproval(a)), [items])

  if (query.isPending) {
    return null
  }
  if (query.isError) {
    // 某些部署可能未启用全局待办查询；仅对非 404 错误给出提示，不阻塞首页。
    if (isApiError(query.error) && query.error.code === 'NOT_FOUND') return null
    return (
      <section className="card home-section" aria-label="全局待办审批">
        <ErrorBanner error={query.error} title="全局待办加载失败" onRetry={() => void query.refetch()} />
      </section>
    )
  }
  if (items.length === 0) return null

  const decide = (approval: ApprovalView, decision: ApprovalDecision) => {
    if (!isApprovableOnHome(approval)) {
      setError(
        new ApiError({
          code: 'FORBIDDEN',
          message: '该审批不属于首页可处理的 Git 初始化待办，请前往对应运行处理。',
          status: 403,
          requestId: '-',
        }),
      )
      return
    }
    if (decision === 'all_for_run') {
      setError(
        new ApiError({
          code: 'BAD_REQUEST',
          message: 'Git 初始化审批只支持“批准一次”或“拒绝”。',
          status: 400,
          requestId: '-',
        }),
      )
      return
    }
    setError(null)
    setBusyId(approval.approvalId)
    mutation.mutate(
      { approval, decision },
      {
        onSuccess: () => {
          setBusyId(null)
          showToast(decision === 'once' ? '已批准 Git 初始化命令' : '已拒绝 Git 初始化')
        },
        onError: (err) => {
          setBusyId(null)
          setError(err)
        },
      },
    )
  }

  return (
    <section className="card home-section" aria-label="全局待办审批">
      <div className="section-head">
        <h2>
          <Icon name="shield" /> 待办审批
        </h2>
        <span className="tag tone-wait">{items.length} 项</span>
      </div>
      {error ? <ErrorBanner error={error} title="审批提交失败" onRetry={() => setError(null)} retryLabel="关闭错误" /> : null}
      {initItems.length > 0 ? (
        <div className="approval-queue">
          {initItems.map((approval) => (
            <ApprovalCard
              key={approval.approvalId}
              approval={approval}
              canAct
              busy={busyId === approval.approvalId}
              onDecision={(decision) => decide(approval, decision)}
              queueLabel="Git 初始化"
            />
          ))}
        </div>
      ) : null}
      {runLinked.length > 0 ? (
        <div className="pending-run-list">
          <h3 className="section-title">运行内待批</h3>
          <ul>
            {runLinked.map((approval) => {
              const isCurrent = Boolean(activeRunId && approval.runId === activeRunId)
              return (
                <li key={approval.approvalId} className="pending-run-item">
                  <span className="tag tone-wait">
                    <Icon name="shield" /> {APPROVAL_KIND_TITLES[approval.kind] ?? approval.kind}
                  </span>
                  <span>
                    运行 <code>{approval.runId}</code> · 审批 <code>{approval.approvalId}</code> ·{' '}
                    {formatDateTime(approval.createdAt)}
                  </span>
                  {isCurrent ? (
                    <Link className="btn sm primary" to={`/runs/${encodeURIComponent(approval.runId ?? '')}`}>
                      <Icon name="arrow" /> 前往当前运行处理
                    </Link>
                  ) : activeRunId ? (
                    <span className="hint">属于其他运行，当前活动运行不匹配，不能在此处理。</span>
                  ) : (
                    <span className="hint">当前没有活动运行，无法处理该审批。</span>
                  )}
                </li>
              )
            })}
          </ul>
          <p className="hint">
            <Icon name="lock" /> 运行内审批只有在对应活动运行页核对命令、目录、版本后才能提交；历史回放不可批准。
          </p>
        </div>
      ) : null}
    </section>
  )
}
