import { Handle, Position } from '@xyflow/react'
import type { NodeProps } from '@xyflow/react'
import type { NodeKind } from '@se-workflow/contracts'
import { Icon } from '../../components/icons.js'
import type { IconName } from '../../components/icons.js'
import { StatusIcon } from '../../components/Status.js'
import { NODE_STATUS_TITLES, nodeStatusTone } from '../../app/format.js'
import { useFlowInteraction } from './flowContext.js'
import type { FlowNodeType, StageLabelNodeType } from './graphLayout.js'

export const NODE_KIND_ICONS: Record<NodeKind, IconName> = {
  clarify: 'chat',
  proposal: 'idea',
  discussion: 'users',
  requirements: 'file',
  requirement_review: 'review',
  design: 'layers',
  plan: 'flow',
  task: 'code',
  execution_summary: 'box',
  code_review: 'review',
  delivery: 'box',
}

/** 自定义节点：图标 + 标题 + 状态（图标+文字）+ 尝试次数/角色/任务修订/轮次/审批等待。 */
export function FlowNodeView({ data }: NodeProps<FlowNodeType>) {
  const { onSelectNode } = useFlowInteraction()
  const { node, selected, stageIndex, stageTitle, meta } = data
  const tone = nodeStatusTone(node.status)
  const statusLabel = NODE_STATUS_TITLES[node.status] ?? node.status
  const icon = NODE_KIND_ICONS[node.kind] ?? 'box'
  const metaParts: string[] = []
  if (meta.roleLabel) metaParts.push(meta.roleLabel)
  metaParts.push(`尝试 ${node.attemptNo}`)
  if (node.roundNo != null) metaParts.push(`第 ${node.roundNo} 轮`)
  if (meta.taskRevision != null) metaParts.push(`任务修订 v${meta.taskRevision}`)
  const aria = `${String(stageIndex).padStart(2, '0')} ${stageTitle}：${node.title}，${statusLabel}，${metaParts.join('，')}${meta.awaitingApproval ? '，等待审批' : ''}`
  const select = () => onSelectNode(node.nodeId)
  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={aria}
      data-node-id={node.nodeId}
      data-node-kind={node.kind}
      className={`flow-node tone-${tone} ${selected ? 'selected' : ''}`.trim()}
      onClick={(event) => {
        event.stopPropagation()
        select()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          event.stopPropagation()
          select()
        }
      }}
    >
      <Handle type="target" position={Position.Top} isConnectable={false} className="flow-handle" />
      <span className={`fn-icon tone-${tone}`} aria-hidden="true">
        <Icon name={icon} />
      </span>
      <span className="fn-main">
        <span className="fn-title" title={node.title}>
          {node.title}
        </span>
        <span className="fn-meta">{metaParts.join(' · ')}</span>
        {meta.awaitingApproval ? (
          <span className="fn-wait">
            <Icon name="shield" /> 等待审批
          </span>
        ) : null}
      </span>
      <span className="fn-status">
        <StatusIcon tone={tone} spinning={node.status === 'running'} />
        <span>{statusLabel}</span>
      </span>
      <Handle type="source" position={Position.Bottom} isConnectable={false} className="flow-handle" />
      <Handle id="rework" type="source" position={Position.Top} isConnectable={false} className="flow-handle" style={{ left: '75%' }} />
      <Handle id="rework" type="target" position={Position.Bottom} isConnectable={false} className="flow-handle" style={{ left: '75%' }} />
    </div>
  )
}

/** 阶段标签（装饰性、不可聚焦；不为未发生的阶段渲染）。 */
export function StageLabelView({ data }: NodeProps<StageLabelNodeType>) {
  return (
    <div className="stage-label" aria-hidden="true" data-stage-kind={data.kind}>
      <span className="stage-no">{String(data.index).padStart(2, '0')}</span>
      <span className="stage-name">{data.title}</span>
    </div>
  )
}
