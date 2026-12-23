import type { AgentView, ApprovalDecision, ApprovalView } from '@se-workflow/contracts'
import { ApprovalStateTag } from '../../components/Status.js'
import { CopyButton } from '../../components/CopyButton.js'
import { Icon } from '../../components/icons.js'
import {
  AGENT_ROLE_TITLES,
  APPROVAL_KIND_TITLES,
  agentRoleTitle,
  formatDateTime,
} from '../../app/format.js'
import { approvalDecisionLabel, isPendingApproval } from './approvalRules.js'

export interface ApprovalCardProps {
  approval: ApprovalView
  agents?: AgentView[]
  /** 当前上下文是否允许提交（run 页需校验 runId 与 pending；首页仅 init）。 */
  canAct: boolean
  /** 只读记录（历史回放或已处理记录）：不渲染任何动作按钮。 */
  readOnly?: boolean
  busy?: boolean
  onDecision?: (decision: ApprovalDecision) => void
  /** 待批队列标识，如「队列 1/3」。 */
  queueLabel?: string
  /** 是否显示复制命令按钮（历史只读不显示，避免被误认为复用命令）。 */
  showCopy?: boolean
  /** 不可提交时的解释。 */
  blockedReason?: string
}

/** 单条审批：命令全文（等宽）+ cwd + 发起者/Agent + 理由 + 超时 + 状态 + 操作。 */
export function ApprovalCard({
  approval,
  agents,
  canAct,
  readOnly = false,
  busy = false,
  onDecision,
  queueLabel,
  showCopy = true,
  blockedReason,
}: ApprovalCardProps) {
  const pending = isPendingApproval(approval)
  const agent = approval.agentId ? agents?.find((a) => a.agentId === approval.agentId) : undefined
  const requester = approval.agentId
    ? `${agent?.name ?? approval.agentId}${agent?.role ? `（${agentRoleTitle(agent.role)}）` : ''}`
    : approval.kind === 'init'
      ? '工作区初始化'
      : '系统'
  const isInit = approval.kind === 'init'
  const actionable = pending && canAct && !readOnly && typeof onDecision === 'function'
  const command = approval.command || ''

  return (
    <article
      className={`approval-card ${pending ? 'pending' : 'resolved'} ${actionable ? 'actionable' : ''}`.trim()}
      data-approval-id={approval.approvalId}
      data-approval-state={approval.state}
      aria-label={`审批请求 ${approval.approvalId}：${APPROVAL_KIND_TITLES[approval.kind] ?? approval.kind}`}
    >
      <header className="approval-head">
        <div className="row wrap">
          {queueLabel ? <span className="tag tone-wait">{queueLabel}</span> : null}
          <span className="tag tone-muted">{APPROVAL_KIND_TITLES[approval.kind] ?? approval.kind}</span>
          <ApprovalStateTag state={approval.state} decision={approval.decision} />
          {pending && !actionable && !readOnly ? (
            <span className="tag tone-wait">
              <Icon name="lock" /> 不可在此处理
            </span>
          ) : null}
          {readOnly ? (
            <span className="tag tone-muted">
              <Icon name="lock" /> 只读记录
            </span>
          ) : null}
        </div>
        <small className="hint">{formatDateTime(approval.resolvedAt ?? approval.createdAt)}</small>
      </header>

      <p className="approval-purpose">
        <b>理由：</b>
        {approval.purpose || '未填写理由'}
      </p>

      <div className="command-wrap">
        <div className="command-bar">
          <span className="hint">
            <Icon name="terminal" /> 命令全文（等宽）
          </span>
          {showCopy && command ? <CopyButton text={command} label="复制命令" /> : null}
        </div>
        <pre className="command-block" tabIndex={0} aria-label="待执行命令全文">
          {command || '（无命令内容）'}
        </pre>
      </div>

      <dl className="approval-meta">
        <div>
          <dt>工作目录</dt>
          <dd>
            <code>{approval.cwd || '—'}</code>
          </dd>
        </div>
        <div>
          <dt>发起者</dt>
          <dd>{requester}</dd>
        </div>
        {approval.taskId ? (
          <div>
            <dt>关联任务</dt>
            <dd>
              {approval.taskId}
              {approval.taskRevision != null ? ` · 修订 v${approval.taskRevision}` : ''}
            </dd>
          </div>
        ) : null}
        {approval.agentId ? (
          <div>
            <dt>Agent</dt>
            <dd>
              {approval.agentId}
              {agent?.role ? ` · ${AGENT_ROLE_TITLES[agent.role] ?? agent.role}` : ''}
            </dd>
          </div>
        ) : null}
        <div>
          <dt>超时</dt>
          <dd>{approval.timeoutSec} 秒</dd>
        </div>
        <div>
          <dt>请求时间</dt>
          <dd>{formatDateTime(approval.createdAt)}</dd>
        </div>
        {approval.resolvedAt ? (
          <div>
            <dt>处理时间</dt>
            <dd>{formatDateTime(approval.resolvedAt)}</dd>
          </div>
        ) : null}
        {approval.decision ? (
          <div>
            <dt>处置</dt>
            <dd>{approvalDecisionLabel(approval.decision)}</dd>
          </div>
        ) : null}
        {approval.reason ? (
          <div>
            <dt>说明</dt>
            <dd>{approval.reason}</dd>
          </div>
        ) : null}
        {approval.auto ? (
          <div>
            <dt>方式</dt>
            <dd>按本次运行策略自动放行</dd>
          </div>
        ) : null}
      </dl>

      {actionable ? (
        <div className="approval-actions">
          <button
            type="button"
            className="btn danger"
            disabled={busy}
            onClick={() => onDecision?.('deny')}
            aria-label={`拒绝审批 ${approval.approvalId}`}
          >
            {busy ? <span className="spinner" aria-hidden="true" /> : <Icon name="close" />}
            <span>拒绝</span>
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            onClick={() => onDecision?.('once')}
            aria-label={`批准一次 ${approval.approvalId}`}
          >
            <Icon name="check" />
            <span>批准一次</span>
          </button>
          {!isInit ? (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => onDecision?.('all_for_run')}
              aria-label={`本次全部批准 ${approval.approvalId}`}
              title="开启本次运行全部批准：放行当前待批及接下来的 Shell 调用，仅限本次运行"
            >
              <Icon name="shield" />
              <span>本次全部批准</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {pending && !actionable && !readOnly ? (
        <p className="hint blocked-note">
          <Icon name="lock" /> {blockedReason ?? '该审批请求不属于当前运行，或已在其他位置处理；此处不提供提交按钮。'}
        </p>
      ) : null}
      {actionable ? (
        <p className="hint approval-hint">
          {isInit
            ? 'Git 初始化审批只支持“批准一次”或“拒绝”；拒绝后保持工作区原状。'
            : '“本次全部批准”仅限本次运行，会放行当前待批及后续 Shell 调用；工作目录无法限制 Shell 的访问范围。'}
        </p>
      ) : null}
    </article>
  )
}
