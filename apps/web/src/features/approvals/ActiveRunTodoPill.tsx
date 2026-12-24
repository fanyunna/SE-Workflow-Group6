import { Link } from '../../app/router.js'
import { Icon } from '../../components/icons.js'
import { useApprovals } from '../../transport/queries.js'

export interface ActiveRunTodoPillProps {
  activeRunId?: string | null
}

/**
 * 历史/只读页面顶栏的活动运行入口与待办提示：
 * 从 /approvals?state=pending 读取全局待办（含 init），不查询历史快照以外的运行内动作。
 * 处理待办必须回到活动运行页；这里只显示提示与入口，不提供批准/回答操作。
 */
export function ActiveRunTodoPill({ activeRunId }: ActiveRunTodoPillProps) {
  const approvalsQuery = useApprovals({ state: 'pending', enabled: Boolean(activeRunId) })
  if (!activeRunId) return null
  const pending = (approvalsQuery.data ?? []).filter(
    (approval) => approval.runId === activeRunId || (approval.kind === 'init' && !approval.runId),
  )
  return (
    <Link
      to={`/runs/${encodeURIComponent(activeRunId)}`}
      className={`btn sm todo-link ${pending.length > 0 ? 'wait-outline' : ''}`.trim()}
      aria-label={
        pending.length > 0
          ? `返回当前运行；当前活动运行有 ${pending.length} 项待批审批，历史回放不可批准`
          : '返回当前运行'
      }
      title={
        pending.length > 0
          ? `当前活动运行有 ${pending.length} 项待批审批；请返回当前运行核对命令后处理，历史回放不可批准`
          : '返回当前活动运行'
      }
    >
      <Icon name={pending.length > 0 ? 'clock' : 'play'} />
      <span>{pending.length > 0 ? `返回当前运行 · 待办审批 ${pending.length}` : '返回当前运行'}</span>
    </Link>
  )
}
