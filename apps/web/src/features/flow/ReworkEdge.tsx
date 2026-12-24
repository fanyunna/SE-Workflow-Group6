import { BaseEdge } from '@xyflow/react'
import type { EdgeProps } from '@xyflow/react'
import { NODE_GAP_Y } from './graphLayout.js'
import type { ReworkEdgeType } from './graphLayout.js'

export function ReworkEdge({ id, data, sourceX, sourceY, targetX, targetY, ...props }: EdgeProps<ReworkEdgeType>) {
  if (!data) return null

  const { laneX } = data
  // 横向线段走行间空隙，避开与端点同行的其他卡片。
  const fromY = sourceY - NODE_GAP_Y / 2
  const toY = targetY + NODE_GAP_Y / 2
  const radius = 5
  const path = [
    `M ${sourceX} ${sourceY} V ${fromY + radius}`,
    `Q ${sourceX} ${fromY} ${sourceX + radius} ${fromY}`,
    `H ${laneX - radius} Q ${laneX} ${fromY} ${laneX} ${fromY - radius}`,
    `V ${toY + radius} Q ${laneX} ${toY} ${laneX - radius} ${toY}`,
    `H ${targetX + radius} Q ${targetX} ${toY} ${targetX} ${toY - radius}`,
    `V ${targetY}`,
  ].join(' ')

  return (
    <BaseEdge
      id={id}
      path={path}
      markerEnd={props.markerEnd}
      style={props.style}
      label={props.label}
      labelX={laneX}
      labelY={(fromY + toY) / 2}
      labelStyle={props.labelStyle}
      labelShowBg={props.labelShowBg}
      labelBgStyle={props.labelBgStyle}
      labelBgPadding={props.labelBgPadding}
      labelBgBorderRadius={props.labelBgBorderRadius}
    />
  )
}
