import type { ReactNode } from 'react'
import type {
  ApprovalState,
  InteractionState,
  NodeStatus,
  RunStatus,
  TaskStatus,
} from '@se-workflow/contracts'
import { Icon } from './icons.js'
import type { IconName } from './icons.js'
import {
  APPROVAL_STATE_TITLES,
  INTERACTION_STATE_TITLES,
  NODE_STATUS_TITLES,
  REVIEW_STATE_TITLES,
  TOOL_STATUS_TITLES,
  approvalStateTone,
  interactionStateTone,
  nodeStatusTone,
  reviewStateTone,
  runStatusTone,
  runStatusTitle,
  taskStatusTone,
  taskStatusTitle,
  toolStatusTone,
} from '../app/format.js'
import type { Tone } from '../app/format.js'

export function toneIcon(tone: Tone): IconName {
  switch (tone) {
    case 'ok':
      return 'circle'
    case 'wait':
      return 'clock'
    case 'err':
      return 'xcircle'
    case 'info':
      return 'play'
    default:
      return 'stop'
  }
}

export interface StatusIconProps {
  tone: Tone
  /** 运行中的 "info" 状态使用旋转图标表达进行中。 */
  spinning?: boolean
  className?: string
}

/** 状态图标：与文字成对出现，颜色不单独承载语义。 */
export function StatusIcon({ tone, spinning, className }: StatusIconProps) {
  return (
    <Icon
      name={spinning ? 'refresh' : toneIcon(tone)}
      className={`ico status-icon ${spinning ? 'spinning' : ''} ${className ?? ''}`.trim()}
    />
  )
}

export interface TagProps {
  tone?: Tone
  icon?: IconName
  children: ReactNode
  title?: string
  className?: string
}

export function Tag({ tone = 'muted', icon, children, title, className }: TagProps) {
  return (
    <span className={`tag tone-${tone} ${className ?? ''}`.trim()} title={title}>
      <StatusIcon tone={tone} />
      {icon ? <Icon name={icon} /> : null}
      <span>{children}</span>
    </span>
  )
}

export function RunStatusTag({ status }: { status: RunStatus }) {
  const tone = runStatusTone(status)
  const spinning = status === 'active' || status === 'recovering' || status === 'pausing' || status === 'cancelling'
  return (
    <span className={`tag tone-${tone} run-status-tag`} data-run-status={status}>
      <StatusIcon tone={tone} spinning={spinning} />
      <span>{runStatusTitle(status)}</span>
    </span>
  )
}

export function NodeStatusTag({ status }: { status: NodeStatus }) {
  const tone = nodeStatusTone(status)
  return (
    <span className={`tag tone-${tone}`} data-node-status={status}>
      <StatusIcon tone={tone} spinning={status === 'running'} />
      <span>{NODE_STATUS_TITLES[status] ?? status}</span>
    </span>
  )
}

export function TaskStatusTag({ status }: { status: TaskStatus }) {
  const tone = taskStatusTone(status)
  return (
    <span className={`tag tone-${tone}`} data-task-status={status}>
      <StatusIcon tone={tone} spinning={status === 'running'} />
      <span>{taskStatusTitle(status)}</span>
    </span>
  )
}

export function ApprovalStateTag({ state, decision }: { state: ApprovalState; decision?: string | null }) {
  const tone = approvalStateTone(state)
  const label =
    state === 'granted' && decision === 'all_for_run'
      ? '本次全部批准'
      : state === 'granted' && decision === 'auto'
        ? '按策略放行'
        : state === 'pending'
          ? '待审批'
          : (APPROVAL_STATE_TITLES[state] ?? state)
  return (
    <span className={`tag tone-${tone}`} data-approval-state={state}>
      <StatusIcon tone={tone} />
      <span>{label}</span>
    </span>
  )
}

export function InteractionStateTag({ state }: { state: InteractionState }) {
  const tone = interactionStateTone(state)
  return (
    <span className={`tag tone-${tone}`} data-interaction-state={state}>
      <StatusIcon tone={tone} />
      <span>{INTERACTION_STATE_TITLES[state] ?? state}</span>
    </span>
  )
}

export function ReviewStateTag({ state }: { state: string }) {
  const tone = reviewStateTone(state)
  return (
    <span className={`tag tone-${tone}`} data-review-state={state}>
      <StatusIcon tone={tone} />
      <span>{REVIEW_STATE_TITLES[state] ?? state}</span>
    </span>
  )
}

export function ToolStatusTag({ status }: { status: string }) {
  const tone = toolStatusTone(status)
  return (
    <span className={`tag tone-${tone}`} data-tool-status={status}>
      <StatusIcon tone={tone} spinning={status === 'pending'} />
      <span>{TOOL_STATUS_TITLES[status] ?? status}</span>
    </span>
  )
}
