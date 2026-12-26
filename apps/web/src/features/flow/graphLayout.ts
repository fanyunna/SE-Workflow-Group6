import { MarkerType } from '@xyflow/react'
import type { Edge, Node } from '@xyflow/react'
import type { ApprovalView, NodeKind, NodeView, ReviewView, RunSnapshot, TaskView } from '@se-workflow/contracts'
import { AGENT_ROLE_TITLES, NODE_KIND_ORDER, NODE_KIND_TITLES } from '../../app/format.js'

/**
 * 工作流画布布局：纯函数、稳定 ID、不引入布局库。
 * - 阶段按 NODE_KIND_ORDER 纵向排列（每个阶段一行/多行）；只包含快照中已有记录的节点。
 * - 讨论节点按 topic 分组、组内按轮次横向排列；任务节点按依赖层级放在不同列（DAG 层级）。
 * - 边：阶段顺序边 + 任务依赖边 + review → discussion（复议）/ review → plan|task（修复）返工边。
 */

export const NODE_WIDTH = 240
export const NODE_HEIGHT = 92
export const NODE_GAP_X = 24
export const NODE_GAP_Y = 22
export const STAGE_GAP_Y = 56
export const STAGE_LABEL_WIDTH = 104
export const STAGE_LABEL_HEIGHT = 30
export const CANVAS_PAD = 14
export const CONTENT_X = CANVAS_PAD + STAGE_LABEL_WIDTH + 18
export const STAGE_LABEL_GAP = 18

export interface FlowNodeMeta {
  roleLabel?: string
  taskRevision?: number
  awaitingApproval: boolean
  taskId?: string
}

export type FlowNodeData = {
  node: NodeView
  stageIndex: number
  stageTitle: string
  selected: boolean
  meta: FlowNodeMeta
} & Record<string, unknown>

export type StageLabelData = {
  index: number
  title: string
  kind: NodeKind
} & Record<string, unknown>

export type FlowNodeType = Node<FlowNodeData, 'flowNode'>
export type StageLabelNodeType = Node<StageLabelData, 'stageLabel'>
export type AppFlowNode = FlowNodeType | StageLabelNodeType
export type AppFlowEdge = Edge
export type ReworkEdgeType = Edge<{ laneX: number }, 'rework'>

export interface BuildFlowInput {
  snapshot: Pick<RunSnapshot, 'nodes' | 'tasks' | 'reviews' | 'approvals'> & {
    agents?: RunSnapshot['agents']
  }
  selectedNodeId?: string | null
}

export interface BuildFlowResult {
  nodes: AppFlowNode[]
  edges: AppFlowEdge[]
  width: number
  height: number
  stageCount: number
}

interface StageLayout {
  kind: NodeKind
  /** 行：每个行内节点按创建顺序排列（任务阶段按 DAG 层级分列，每列内按创建顺序）。 */
  rows: NodeView[][]
  positions: Map<string, { x: number; y: number }>
  blockWidth: number
  blockHeight: number
  /** 任务节点 → taskId（用于依赖/返工推导）。 */
  taskIdByNodeId: Map<string, string>
  taskDeps: Map<string, string[]>
}

export function nodeOrderIndex(nodes: NodeView[]): Map<string, number> {
  const map = new Map<string, number>()
  nodes.forEach((n, i) => map.set(n.nodeId, i))
  return map
}

/** 当前应聚焦的节点：优先仍在进行中的最后一个节点，否则最后创建的节点。 */
export function defaultActiveNodeId(nodes: NodeView[]): string | null {
  if (nodes.length === 0) return null
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    if (nodes[i]?.status === 'running') return nodes[i]?.nodeId ?? null
  }
  return nodes[nodes.length - 1]?.nodeId ?? null
}

function taskIdOfNode(node: NodeView, tasks: TaskView[]): string {
  if (node.taskId) return node.taskId
  return tasks.find((t) => t.nodeId === node.nodeId)?.taskId ?? node.nodeId
}

function pendingApprovalForNode(
  node: NodeView,
  taskId: string | undefined,
  pendingApprovals: ApprovalView[],
): boolean {
  return pendingApprovals.some((approval) => {
    if (approval.state !== 'pending') return false
    if (approval.taskId) {
      if (!taskId) return false
      return approval.taskId === taskId
    }
    if (approval.agentId && node.agentId) return approval.agentId === node.agentId
    return false
  })
}

function buildTaskLayout(
  nodes: NodeView[],
  tasks: TaskView[],
  taskIdByNodeId: Map<string, string>,
): StageLayout {
  const taskById = new Map(tasks.map((t) => [t.taskId, t]))
  const presentTaskIds = new Set<string>()
  for (const n of nodes) presentTaskIds.add(taskIdOfNode(n, tasks))

  const depsOf = (taskId: string): string[] => {
    const task = taskById.get(taskId)
    if (!task) return []
    return (task.dependencies ?? []).filter((d) => presentTaskIds.has(d))
  }

  // 依赖层级：level(task) = 0（无依赖）或 1 + max(level(dep))；带环保护。
  const levelMemo = new Map<string, number>()
  const visiting = new Set<string>()
  const levelOf = (taskId: string): number => {
    const cached = levelMemo.get(taskId)
    if (cached !== undefined) return cached
    if (visiting.has(taskId)) return 0
    visiting.add(taskId)
    const deps = depsOf(taskId)
    let level = 0
    for (const dep of deps) {
      level = Math.max(level, levelOf(dep) + 1)
    }
    visiting.delete(taskId)
    levelMemo.set(taskId, level)
    return level
  }

  const byLevel = new Map<number, NodeView[]>()
  for (const node of nodes) {
    const taskId = taskIdOfNode(node, tasks)
    taskIdByNodeId.set(node.nodeId, taskId)
    const level = levelOf(taskId)
    const bucket = byLevel.get(level) ?? []
    bucket.push(node)
    byLevel.set(level, bucket)
  }
  const levels = Array.from(byLevel.keys()).sort((a, b) => a - b)
  const maxLevel = levels.length > 0 ? levels[levels.length - 1] ?? 0 : 0
  const maxRows = Math.max(1, ...levels.map((l) => byLevel.get(l)?.length ?? 0))

  const positions = new Map<string, { x: number; y: number }>()
  for (const level of levels) {
    const bucket = byLevel.get(level) ?? []
    bucket.forEach((node, rowIndex) => {
      positions.set(node.nodeId, {
        x: level * (NODE_WIDTH + NODE_GAP_X),
        y: rowIndex * (NODE_HEIGHT + NODE_GAP_Y),
      })
    })
  }
  const taskDeps = new Map<string, string[]>()
  for (const taskId of presentTaskIds) taskDeps.set(taskId, depsOf(taskId))
  return {
    kind: 'task',
    rows: levels.map((l) => byLevel.get(l) ?? []),
    positions,
    blockWidth: (maxLevel + 1) * NODE_WIDTH + maxLevel * NODE_GAP_X,
    blockHeight: maxRows * NODE_HEIGHT + (maxRows - 1) * NODE_GAP_Y,
    taskIdByNodeId,
    taskDeps,
  }
}

function buildStandardLayout(kind: NodeKind, nodes: NodeView[]): StageLayout {
  let rows: NodeView[][]
  if (kind === 'discussion') {
    // 按 topic 分组（无 topic 归入同一组），每组一行、组内按轮次/创建顺序排列。
    const groups = new Map<string, NodeView[]>()
    for (const node of nodes) {
      const key = node.topicId ?? node.threadId ?? '_'
      const bucket = groups.get(key) ?? []
      bucket.push(node)
      groups.set(key, bucket)
    }
    rows = Array.from(groups.values())
  } else {
    rows = [nodes]
  }
  const maxCount = Math.max(1, ...rows.map((r) => r.length))
  const blockWidth = maxCount * NODE_WIDTH + (maxCount - 1) * NODE_GAP_X
  const blockHeight = rows.length * NODE_HEIGHT + (rows.length - 1) * NODE_GAP_Y
  const positions = new Map<string, { x: number; y: number }>()
  rows.forEach((row, rowIndex) => {
    const rowWidth = row.length * NODE_WIDTH + (row.length - 1) * NODE_GAP_X
    const offsetX = Math.max(0, (blockWidth - rowWidth) / 2)
    row.forEach((node, colIndex) => {
      positions.set(node.nodeId, {
        x: offsetX + colIndex * (NODE_WIDTH + NODE_GAP_X),
        y: rowIndex * (NODE_HEIGHT + NODE_GAP_Y),
      })
    })
  })
  return {
    kind,
    rows,
    positions,
    blockWidth,
    blockHeight,
    taskIdByNodeId: new Map(),
    taskDeps: new Map(),
  }
}

function stageLayout(kind: NodeKind, nodes: NodeView[], tasks: TaskView[]): StageLayout {
  if (kind === 'task') return buildTaskLayout(nodes, tasks, new Map())
  return buildStandardLayout(kind, nodes)
}

function edgeStyle(kind: 'stage' | 'task' | 'rework'): { color: string; dashed: boolean } {
  if (kind === 'task') return { color: 'var(--edge-task)', dashed: false }
  if (kind === 'rework') return { color: 'var(--edge-rework)', dashed: true }
  return { color: 'var(--edge-normal)', dashed: false }
}

/** 构建受控 nodes/edges。输入快照的 nodes 顺序视为创建顺序。 */
export function buildFlowGraph({ snapshot, selectedNodeId }: BuildFlowInput): BuildFlowResult {
  const nodes = snapshot.nodes ?? []
  const tasks = snapshot.tasks ?? []
  const reviews: ReviewView[] = snapshot.reviews ?? []
  const pendingApprovals = (snapshot.approvals ?? []).filter((a) => a.state === 'pending')
  const agents = snapshot.agents ?? []
  const indexOf = nodeOrderIndex(nodes)
  const tasksById = new Map(tasks.map((t) => [t.taskId, t]))

  const nodesByKind = new Map<NodeKind, NodeView[]>()
  for (const node of nodes) {
    const bucket = nodesByKind.get(node.kind) ?? []
    bucket.push(node)
    nodesByKind.set(node.kind, bucket)
  }

  const stageKinds = NODE_KIND_ORDER.filter((kind) => (nodesByKind.get(kind)?.length ?? 0) > 0)
  const layouts = new Map<NodeKind, StageLayout>()
  for (const kind of stageKinds) {
    layouts.set(kind, stageLayout(kind, nodesByKind.get(kind) ?? [], tasks))
  }

  const maxBlockWidth = Math.max(0, ...stageKinds.map((k) => layouts.get(k)?.blockWidth ?? 0))
  const totalWidth = CONTENT_X + maxBlockWidth + CANVAS_PAD

  const flowNodes: AppFlowNode[] = []
  let cursorY = CANVAS_PAD
  for (const kind of stageKinds) {
    const layout = layouts.get(kind)
    if (!layout) continue
    const stageIndex = NODE_KIND_ORDER.indexOf(kind) + 1
    const stageTitle = NODE_KIND_TITLES[kind]
    const blockX = CONTENT_X + Math.max(0, (maxBlockWidth - layout.blockWidth) / 2)
    flowNodes.push({
      id: `stage:${kind}`,
      type: 'stageLabel',
      position: { x: CANVAS_PAD, y: cursorY + 4 },
      data: { index: stageIndex, title: stageTitle, kind },
      draggable: false,
      selectable: false,
      focusable: false,
      connectable: false,
      style: { width: STAGE_LABEL_WIDTH, height: STAGE_LABEL_HEIGHT },
      zIndex: 2,
    })
    for (const node of nodesByKind.get(kind) ?? []) {
      const pos = layout.positions.get(node.nodeId) ?? { x: 0, y: 0 }
      const taskId = layout.taskIdByNodeId.get(node.nodeId)
      const task = taskId ? tasksById.get(taskId) : undefined
      const role = node.role ?? agents.find((a) => a.agentId === node.agentId)?.role
      const roleLabel = role ? (AGENT_ROLE_TITLES[role] ?? role) : undefined
      const awaitingApproval =
        pendingApprovalForNode(node, taskId, pendingApprovals) || task?.status === 'waiting_approval'
      const data: FlowNodeData = {
        node,
        stageIndex,
        stageTitle,
        selected: selectedNodeId === node.nodeId,
        meta: {
          roleLabel,
          taskRevision: task?.revision,
          awaitingApproval,
          taskId,
        },
      }
      flowNodes.push({
        id: node.nodeId,
        type: 'flowNode',
        position: { x: blockX + pos.x, y: cursorY + pos.y },
        data,
        draggable: false,
        selectable: false,
        focusable: false,
        connectable: false,
        style: { width: NODE_WIDTH, height: NODE_HEIGHT },
        zIndex: selectedNodeId === node.nodeId ? 3 : 1,
      })
    }
    cursorY += layout.blockHeight + STAGE_GAP_Y
  }
  const totalHeight = Math.max(CANVAS_PAD * 2, cursorY - STAGE_GAP_Y + CANVAS_PAD)

  // ── 边 ──
  const edges: AppFlowEdge[] = []
  const flowNodesById = new Map(flowNodes.map((node) => [node.id, node]))
  const seenPairs = new Set<string>()
  const addEdge = (source: string, target: string, kind: 'stage' | 'task' | 'rework', label?: string): void => {
    if (!source || !target || source === target) return
    const pair = `${source}->${target}`
    if (seenPairs.has(pair)) return
    const sourceNode = flowNodesById.get(source)
    const targetNode = flowNodesById.get(target)
    if (!sourceNode || !targetNode) return
    seenPairs.add(pair)
    const styleInfo = edgeStyle(kind)
    let laneX: number | undefined
    if (kind === 'rework') {
      // 只绕过起点与终点之间的卡片，其他阶段的宽度不影响返工线。
      const rightmost = flowNodes.reduce((right, node) => {
        if (node.type !== 'flowNode' || node.position.y < targetNode.position.y || node.position.y > sourceNode.position.y) return right
        return Math.max(right, node.position.x + NODE_WIDTH)
      }, 0)
      laneX = rightmost + 24
    }
    edges.push({
      id: `e:${kind}:${source}->${target}`,
      source,
      target,
      type: kind === 'rework' ? 'rework' : 'smoothstep',
      sourceHandle: kind === 'rework' ? 'rework' : undefined,
      targetHandle: kind === 'rework' ? 'rework' : undefined,
      className: `flow-edge edge-${kind}`,
      style: {
        stroke: styleInfo.color,
        strokeWidth: kind === 'rework' ? 1.9 : 1.6,
        strokeDasharray: styleInfo.dashed ? '5 4' : undefined,
      },
      markerEnd: {
        type: MarkerType.ArrowClosed,
        width: 16,
        height: 16,
        color: styleInfo.color,
      },
      label: label ?? undefined,
      labelShowBg: true,
      labelBgStyle: { fill: 'var(--surface)', fillOpacity: 0.94 },
      labelBgPadding: [4, 2] as [number, number],
      labelBgBorderRadius: 4,
      labelStyle: { fill: kind === 'rework' ? 'var(--w-ink)' : 'var(--m)', fontSize: 12, fontWeight: 600 },
      zIndex: kind === 'rework' ? 2 : 0,
      data: { kind, label: label ?? '', laneX },
    })
  }

  const listOf = (kind: NodeKind): NodeView[] => nodesByKind.get(kind) ?? []
  const lastOf = (list: NodeView[]): NodeView | undefined => list[list.length - 1]
  const taskNodes = listOf('task')
  const taskLayout = layouts.get('task')
  const taskIdByNodeId = taskLayout?.taskIdByNodeId ?? new Map<string, string>()
  const taskDeps = taskLayout?.taskDeps ?? new Map<string, string[]>()
  const taskIdOf = (node: NodeView): string => taskIdByNodeId.get(node.nodeId) ?? node.taskId ?? node.nodeId

  const roots = taskNodes.filter((n) => (taskDeps.get(taskIdOf(n)) ?? []).length === 0)
  const leafTasks = taskNodes.filter((n) => {
    const id = taskIdOf(n)
    return !taskNodes.some((other) => {
      const otherId = taskIdOf(other)
      if (otherId === id) return false
      return (taskDeps.get(otherId) ?? []).includes(id)
    })
  })

  const rankOf = (kind: NodeKind): number => NODE_KIND_ORDER.indexOf(kind)
  const idxOf = (node: NodeView): number => indexOf.get(node.nodeId) ?? 0

  // 1) 阶段顺序边（相邻的已出现阶段）：按创建顺序找“第一个下一阶段节点之前”的最后节点，
  //    避免返工产生的后置节点（如复议轮、修复任务）被误当作主链出口。
  for (let i = 0; i < stageKinds.length - 1; i += 1) {
    const fromKind = stageKinds[i]
    const toKind = stageKinds[i + 1]
    if (!fromKind || !toKind) continue
    const fromNodes = listOf(fromKind)
    const toNodes = listOf(toKind)
    if (fromNodes.length === 0 || toNodes.length === 0) continue
    const firstTarget = toNodes[0]
    if (!firstTarget) continue
    const firstTargetIndex = idxOf(firstTarget)

    if (fromKind === 'task') {
      const before = taskNodes.filter((n) => idxOf(n) < firstTargetIndex)
      const pool = before.length > 0 ? before : taskNodes
      const sources = leafTasks.filter((n) => pool.includes(n))
      const outgoing = sources.length > 0 ? sources : [pool[pool.length - 1]]
      for (const src of outgoing) {
        if (src) addEdge(src.nodeId, firstTarget.nodeId, 'stage')
      }
      continue
    }

    const before = fromNodes.filter((n) => idxOf(n) < firstTargetIndex)
    const source = before[before.length - 1] ?? fromNodes[fromNodes.length - 1]
    if (!source) continue

    if (toKind === 'task') {
      // 根任务：只连接在任务阶段之后的首个阶段节点之前创建的根任务（修复任务由返工边连接）。
      const taskRank = rankOf('task')
      let boundary = Number.POSITIVE_INFINITY
      for (const other of nodes) {
        if (rankOf(other.kind) > taskRank) boundary = Math.min(boundary, idxOf(other))
      }
      const rootsBefore = roots.filter((n) => idxOf(n) < boundary)
      const targets = rootsBefore.length > 0 ? rootsBefore : roots.length > 0 ? roots : [firstTarget]
      for (const dst of targets) {
        if (dst) addEdge(source.nodeId, dst.nodeId, 'stage')
      }
      continue
    }

    addEdge(source.nodeId, firstTarget.nodeId, 'stage')
  }

  // 2) 同阶段内的顺序边：按布局行依次串联；讨论多主题时，主题行之间也串联。
  for (const kind of stageKinds) {
    if (kind === 'task') continue
    const layout = layouts.get(kind)
    if (!layout) continue
    let previousLast: NodeView | undefined
    for (const row of layout.rows) {
      if (previousLast) {
        const first = row[0]
        if (first) addEdge(previousLast.nodeId, first.nodeId, 'stage')
      }
      for (let j = 0; j < row.length - 1; j += 1) {
        const a = row[j]
        const b = row[j + 1]
        if (a && b) addEdge(a.nodeId, b.nodeId, 'stage')
      }
      previousLast = row[row.length - 1]
    }
  }

  // 2b) 后续阶段续接：返工/修订产生的后置节点（复议轮、二次审查、修复任务等）若尚无阶段出边，
  //     连接到其后创建的最早的后续阶段节点（例如复议轮 → 设计、修复任务 → 交付）。
  const stageOutSources = new Set(
    edges.filter((edge) => String(edge.id).includes(':stage:')).map((edge) => edge.source),
  )
  const deliveryRank = rankOf('delivery')
  for (const node of nodes) {
    if (stageOutSources.has(node.nodeId)) continue
    const myRank = rankOf(node.kind)
    if (myRank >= deliveryRank) continue
    if (node.kind === 'task' && !leafTasks.includes(node)) continue
    const myIndex = idxOf(node)
    let best: NodeView | undefined
    for (const other of nodes) {
      const otherIndex = idxOf(other)
      if (otherIndex <= myIndex) continue
      if (rankOf(other.kind) <= myRank) continue
      if (!best || otherIndex < idxOf(best)) best = other
    }
    if (best) addEdge(node.nodeId, best.nodeId, 'stage')
  }

  // 3) 任务依赖边：依赖任务节点 → 当前任务节点。
  for (const node of taskNodes) {
    const id = taskIdOf(node)
    const deps = taskDeps.get(id) ?? []
    for (const dep of deps) {
      // 同一 taskId 若存在多个修订节点，取最后一个（最新）作为依赖来源。
      const depNodes = taskNodes.filter((m) => taskIdOf(m) === dep)
      const depNode = depNodes[depNodes.length - 1]
      if (depNode) addEdge(depNode.nodeId, node.nodeId, 'task')
    }
  }

  // 4) 返工边：需求审查 → 群聊复议；代码审查 → 任务编排/执行修复。
  const reviewNodes = listOf('requirement_review')
  if (reviewNodes.length > 0) {
    const discNodes = listOf('discussion')
    let source: NodeView | undefined
    let target: NodeView | undefined
    for (const rv of reviewNodes) {
      const rvIndex = indexOf.get(rv.nodeId) ?? -1
      const after = discNodes.filter((n) => (indexOf.get(n.nodeId) ?? -1) > rvIndex)
      if (after.length > 0) {
        source = rv
        target = after[after.length - 1]
      }
    }
    const reviewMarkedRevise = reviews.some(
      (r) =>
        r.scope === 'requirements' &&
        (r.state === 'revise' || (r.selectedIssueIds?.length ?? 0) > 0 || (r.additions?.length ?? 0) > 0),
    )
    if (!source && reviewMarkedRevise && discNodes.length > 0) {
      source = reviewNodes[reviewNodes.length - 1]
      target = discNodes[discNodes.length - 1]
    }
    if (source && target) addEdge(source.nodeId, target.nodeId, 'rework', '复议')
  }

  const codeReviewNodes = listOf('code_review')
  if (codeReviewNodes.length > 0) {
    const planNodes = listOf('plan')
    let source: NodeView | undefined
    let target: NodeView | undefined
    for (const cr of codeReviewNodes) {
      const crIndex = indexOf.get(cr.nodeId) ?? -1
      const planAfter = planNodes.filter((n) => (indexOf.get(n.nodeId) ?? -1) > crIndex)
      const taskAfter = taskNodes.filter((n) => (indexOf.get(n.nodeId) ?? -1) > crIndex)
      if (planAfter.length > 0 || taskAfter.length > 0) {
        source = cr
        target = planAfter[planAfter.length - 1] ?? taskAfter[taskAfter.length - 1]
      }
    }
    const codeMarkedRevise = reviews.some(
      (r) =>
        r.scope === 'code' &&
        (r.state === 'revise' || (r.selectedIssueIds?.length ?? 0) > 0 || (r.additions?.length ?? 0) > 0),
    )
    if (!source && codeMarkedRevise) {
      source = codeReviewNodes[codeReviewNodes.length - 1]
      target = planNodes[planNodes.length - 1] ?? taskNodes[taskNodes.length - 1]
    }
    if (source && target) addEdge(source.nodeId, target.nodeId, 'rework', '修复')
  }

  return {
    nodes: flowNodes,
    edges,
    width: totalWidth,
    height: totalHeight,
    stageCount: stageKinds.length,
  }
}
