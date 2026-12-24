import { useMemo, useState } from 'react'
import type { ApprovalDecision, ApprovalView, NodeDetailView, RunSnapshot } from '@se-workflow/contracts'
import { ErrorBanner, EmptyState } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import { ApiError } from '../../transport/api.js'
import { useApprovalDecision } from '../../transport/mutations.js'
import { useApprovals } from '../../transport/queries.js'
import { useAppStore } from '../../transport/store.js'
import { ApprovalCard } from './ApprovalCard.js'
import { CommandRecords } from '../commands/CommandRecords.js'
import { selectCommandRecords } from '../commands/commands.js'
import {
  belongsToRunContext,
  dedupeApprovals,
  isApprovableForRun,
  overlayPendingCommands,
  sortApprovals,
} from './approvalRules.js'

export interface RunApprovalsTabProps {
  runId: string
  snapshot: RunSnapshot
  nodeDetail?: NodeDetailView | null
}

/**
 * 运行页「审批」标签：
 * - 仅对当前运行的有效待批请求（pending 且 runId 匹配）显示操作按钮；多个请求按队列展示。
 * - 已处理/相关审批只读展示；不属于当前运行的 pending 不提供操作。
 */
export function RunApprovalsTab({ runId, snapshot, nodeDetail }: RunApprovalsTabProps) {
  const mutation = useApprovalDecision()
  const showToast = useAppStore((s) => s.showToast)
  const [error, setError] = useState<unknown>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  // 待批审批的原始命令由 GET /approvals?runId= 提供（快照仍全部脱敏）；
  // 只有 pending 行会覆盖快照 command，已处理行保持快照中的脱敏文本。
  const liveApprovals = useApprovals({ runId })

  const all = useMemo(
    () =>
      overlayPendingCommands(
        dedupeApprovals(snapshot.approvals, nodeDetail?.approvals),
        liveApprovals.data,
        runId,
        snapshot.workspaceId,
      ),
    [snapshot.approvals, nodeDetail?.approvals, liveApprovals.data, runId, snapshot.workspaceId],
  )
  const scoped = useMemo(
    () => all.filter((a) => belongsToRunContext(a, runId, snapshot.workspaceId)),
    [all, runId, snapshot.workspaceId],
  )
  const validPending = useMemo(() => sortApprovals(scoped.filter((a) => isApprovableForRun(a, runId, snapshot.workspaceId))), [scoped, runId, snapshot.workspaceId])
  const ignoredPending = all.filter((a) => a.state === 'pending' && !isApprovableForRun(a, runId, snapshot.workspaceId))
  const resolved = useMemo(() => sortApprovals(scoped.filter((a) => a.state !== 'pending')), [scoped])
  const commands = useMemo(() => selectCommandRecords(snapshot, all), [snapshot, all])

  const decide = (approval: ApprovalView, decision: ApprovalDecision) => {
    // 二次校验：只提交属于当前运行且仍为 pending 的审批。
    if (!isApprovableForRun(approval, runId, snapshot.workspaceId)) {
      setError(
        new ApiError({
          code: 'FORBIDDEN',
          message: '该审批不属于当前运行或已不是待批状态，已拒绝提交。',
          status: 403,
          requestId: '-',
        }),
      )
      return
    }
    if (approval.kind === 'init' && decision === 'all_for_run') {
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
          showToast(
            decision === 'once'
              ? '已批准一次，命令将按审批执行'
              : decision === 'deny'
                ? '已拒绝该命令，不会执行'
                : '已开启本次运行全部批准',
          )
        },
        onError: (err) => {
          setBusyId(null)
          setError(err)
        },
      },
    )
  }

  return (
    <div className="approvals-tab">
      {error ? <ErrorBanner error={error} title="审批提交失败" onRetry={() => setError(null)} retryLabel="关闭错误" /> : null}
      <div className="section-head">
        <h3 id="approvals-heading" className="section-title">
          <Icon name="shield" /> 待审批
          <small>{validPending.length} 项</small>
        </h3>
        <small className="hint">命令按队列逐条办理；批准后显示执行状态</small>
      </div>
      {validPending.length === 0 ? (
        <EmptyState compact icon="shield" title="当前没有待审批请求">
          当 Agent 请求执行 Shell 命令或需要初始化 Git 时，审批会出现在这里；处理前不会执行。
        </EmptyState>
      ) : (
        <div className="approval-queue">
          {validPending.map((approval, index) => (
            <ApprovalCard
              key={approval.approvalId}
              approval={approval}
              agents={snapshot.agents}
              canAct
              busy={busyId === approval.approvalId}
              onDecision={(decision) => decide(approval, decision)}
              queueLabel={validPending.length > 1 ? `队列 ${index + 1}/${validPending.length}` : undefined}
            />
          ))}
        </div>
      )}
      {ignoredPending.length > 0 ? (
        <p className="hint blocked-note">
          <Icon name="lock" /> 另有 {ignoredPending.length} 项待审批不属于当前运行，已忽略，不会在此提交。
        </p>
      ) : null}

      <div className="section-head">
        <h3 className="section-title">
          <Icon name="history" /> 已处理 / 相关审批
          <small>{resolved.length} 项</small>
        </h3>
      </div>
      {resolved.length === 0 ? (
        <p className="hint">尚无已处理的审批记录。</p>
      ) : (
        <div className="approval-queue">
          {resolved.map((approval) => (
            <ApprovalCard
              key={approval.approvalId}
              approval={approval}
              agents={snapshot.agents}
              canAct={false}
              readOnly
              showCopy={false}
            />
          ))}
        </div>
      )}

      <div className="section-head">
        <h3 className="section-title">
          <Icon name="terminal" /> 命令记录
          <small>{commands.length} 条</small>
        </h3>
        <small className="hint">运行中/已结束状态、退出码与输出摘要；运行中的命令可在此停止</small>
      </div>
      <CommandRecords
        runId={runId}
        commands={commands}
        allowStop
        emptyHint="尚无命令记录：快照未提供命令列表，也没有已结束的审批命令。"
      />
    </div>
  )
}

export interface HistoryApprovalsTabProps {
  runId?: string
  snapshot: RunSnapshot
  nodeDetail?: NodeDetailView | null
}

/**
 * 历史详情「审批」标签：只读记录，不渲染任何批准/拒绝/停止/复制按钮。
 * 只使用快照中的脱敏审批与命令数据（不请求 /approvals 的原始命令）。
 */
export function HistoryApprovalsTab({ runId, snapshot, nodeDetail }: HistoryApprovalsTabProps) {
  const all = useMemo(
    () => sortApprovals(dedupeApprovals(snapshot.approvals, nodeDetail?.approvals)),
    [snapshot.approvals, nodeDetail?.approvals],
  )
  const commands = useMemo(() => selectCommandRecords(snapshot, snapshot.approvals), [snapshot])
  if (all.length === 0) {
    return commands.length > 0 ? (
      <div className="approvals-tab readonly">
        <div className="section-head">
          <h3 className="section-title">
            <Icon name="terminal" /> 命令记录
            <small>{commands.length} 条</small>
          </h3>
        </div>
        <CommandRecords runId={runId ?? snapshot.runId} commands={commands} readOnly allowStop={false} />
      </div>
    ) : (
      <EmptyState compact icon="shield" title="当时没有审批记录">
        该运行在所选事件时刻之前未产生 Shell 或 Git 初始化审批。
      </EmptyState>
    )
  }
  return (
    <div className="approvals-tab readonly">
      <p className="hint readonly-note">
        <Icon name="lock" /> 只读回放：审批状态按所选事件时刻展示，不提供批准、拒绝或复用命令等操作。
      </p>
      <div className="approval-queue">
        {all.map((approval) => (
          <ApprovalCard
            key={approval.approvalId}
            approval={approval}
            agents={snapshot.agents}
            canAct={false}
            readOnly
            showCopy={false}
            blockedReason="历史回放只读，不能重新批准或复用命令。"
          />
        ))}
      </div>
      {commands.length > 0 ? (
        <>
          <div className="section-head">
            <h3 className="section-title">
              <Icon name="terminal" /> 命令记录
              <small>{commands.length} 条</small>
            </h3>
            <small className="hint">只读：展示状态、退出码与输出摘要，不提供停止或复用命令</small>
          </div>
          <CommandRecords runId={runId ?? snapshot.runId} commands={commands} readOnly allowStop={false} />
        </>
      ) : null}
    </div>
  )
}
