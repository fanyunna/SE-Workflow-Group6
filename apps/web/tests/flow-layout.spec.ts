import { describe, expect, it } from 'vitest'
import type { NodeView, ReviewView, TaskView } from '@se-workflow/contracts'
import { buildFlowGraph, defaultActiveNodeId, NODE_HEIGHT, NODE_WIDTH } from '../src/features/flow/graphLayout.js'

function node(overrides: Partial<NodeView> & Pick<NodeView, 'nodeId' | 'kind' | 'title'>): NodeView {
  return {
    status: 'done',
    attemptId: `A-${overrides.nodeId}`,
    attemptNo: 1,
    startedAt: '2026-12-23T10:00:00.000Z',
    ...overrides,
  }
}

function task(overrides: Partial<TaskView> & Pick<TaskView, 'taskId' | 'title'>): TaskView {
  return {
    revision: 1,
    objective: overrides.title,
    requirements: [],
    designRefs: [],
    dependencies: [],
    ownerAgentId: 'A-exec',
    readPaths: [],
    writePaths: [],
    handoff: '',
    acceptanceNotes: '',
    priority: 50,
    status: 'done',
    ...overrides,
  }
}

const nodes: NodeView[] = [
  node({ nodeId: 'C1', kind: 'clarify', title: '需求澄清' }),
  node({ nodeId: 'P1', kind: 'proposal', title: '方案选择' }),
  node({ nodeId: 'D1', kind: 'discussion', title: '第 1 轮 · 议题 A', topicId: 'TP1', roundNo: 1 }),
  node({ nodeId: 'D2', kind: 'discussion', title: '第 2 轮 · 议题 A', topicId: 'TP1', roundNo: 2 }),
  node({ nodeId: 'R1', kind: 'requirements', title: '需求规格' }),
  node({ nodeId: 'RV1', kind: 'requirement_review', title: '需求审查' }),
  node({ nodeId: 'D3', kind: 'discussion', title: '复议轮 · 议题 B', topicId: 'TP2', roundNo: 1 }),
  node({ nodeId: 'DS1', kind: 'design', title: '设计规格' }),
  node({ nodeId: 'PL1', kind: 'plan', title: '任务编排' }),
  node({ nodeId: 'T1', kind: 'task', title: 'T1 · 共享契约', taskId: 'T1' }),
  node({ nodeId: 'T2', kind: 'task', title: 'T2 · 服务接口', taskId: 'T2', status: 'running' }),
  node({ nodeId: 'T3', kind: 'task', title: 'T3 · 日历界面', taskId: 'T3' }),
  node({ nodeId: 'ES1', kind: 'execution_summary', title: '执行总结' }),
  node({ nodeId: 'CR1', kind: 'code_review', title: '代码审查' }),
  node({ nodeId: 'T4', kind: 'task', title: 'T4 · 修复并发保护', taskId: 'T4', status: 'running' }),
  node({ nodeId: 'DL1', kind: 'delivery', title: '代码交付' }),
]

const tasks: TaskView[] = [
  task({ taskId: 'T1', title: '共享契约' }),
  task({ taskId: 'T2', title: '服务接口', dependencies: ['T1'], revision: 2, status: 'running' }),
  task({ taskId: 'T3', title: '日历界面', dependencies: ['T1'] }),
  task({ taskId: 'T4', title: '修复并发保护', status: 'running' }),
]

const reviews: ReviewView[] = [
  {
    reviewId: 'R-req',
    scope: 'requirements',
    subjectVersion: 'v1',
    issues: [],
    state: 'revise',
    selectedIssueIds: ['Q-1'],
    createdAt: '2026-12-23T10:20:00.000Z',
  },
  {
    reviewId: 'R-code',
    scope: 'code',
    subjectVersion: 'cs-2',
    issues: [],
    state: 'revise',
    selectedIssueIds: ['C-1'],
    createdAt: '2026-12-23T10:40:00.000Z',
  },
]

function build() {
  return buildFlowGraph({
    snapshot: { nodes, tasks, reviews, approvals: [] },
    selectedNodeId: 'T2',
  })
}

describe('工作流画布布局（纯函数）', () => {
  it('稳定 ID、只渲染有记录节点与阶段标签、节点不重叠；任务按依赖分列；返工边与阶段边正确', () => {
    const graph = build()
    const second = build()
    expect(graph.nodes.map((n) => n.id)).toEqual(second.nodes.map((n) => n.id))
    expect(graph.edges.map((e) => e.id)).toEqual(second.edges.map((e) => e.id))

    // 只包含真实节点 + 已发生阶段的标签；节点 ID 稳定
    const realNodes = graph.nodes.filter((n) => n.type === 'flowNode')
    const labels = graph.nodes.filter((n) => n.type === 'stageLabel')
    expect(realNodes.map((n) => n.id).sort()).toEqual(nodes.map((n) => n.nodeId).sort())
    expect(labels.map((n) => n.id)).toContain('stage:clarify')
    expect(labels.map((n) => n.id)).toContain('stage:delivery')
    expect(new Set(graph.nodes.map((n) => n.id)).size).toBe(graph.nodes.length)

    // 选中标记由 selectedNodeId 驱动；不可拖动
    const t2 = graph.nodes.find((n) => n.id === 'T2')!
    expect(t2.draggable).toBe(false)
    expect(t2.data.selected).toBe(true)
    expect(graph.nodes.find((n) => n.id === 'T1')!.data.selected).toBe(false)

    // 任意两个真实节点不重叠（含任务同层多行）
    const rects = realNodes.map((n) => ({
      id: n.id,
      x: n.position.x,
      y: n.position.y,
      w: NODE_WIDTH,
      h: NODE_HEIGHT,
    }))
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        const a = rects[i]!
        const b = rects[j]!
        const overlap = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
        expect(overlap, `${a.id} 与 ${b.id} 重叠`).toBe(false)
      }
    }
    // 阶段标签在左侧，不与节点重叠
    for (const label of labels) {
      for (const rect of rects) {
        const overlap =
          label.position.x < rect.x + rect.w &&
          label.position.x + 104 > rect.x &&
          label.position.y < rect.y + rect.h &&
          label.position.y + 30 > rect.y
        expect(overlap, `阶段标签 ${label.id} 与 ${rect.id} 重叠`).toBe(false)
      }
    }

    // 任务 DAG：T1 第 0 列；T2/T3 依赖 T1 → 第 1 列（不同行）；T4 无依赖 → 第 0 列
    const pos = (id: string) => graph.nodes.find((n) => n.id === id)!.position
    expect(pos('T2').x).toBeGreaterThan(pos('T1').x)
    expect(pos('T3').x).toBe(pos('T2').x)
    expect(pos('T3').y).not.toBe(pos('T2').y)
    expect(pos('T4').x).toBe(pos('T1').x)
    expect(pos('T4').y).not.toBe(pos('T1').y)
    // 阶段纵向排列：需求规格在需求审查上方，任务在编排下方
    expect(pos('R1').y).toBeGreaterThan(pos('D3').y)
    expect(pos('RV1').y).toBeGreaterThan(pos('R1').y)
    expect(pos('PL1').y).toBeGreaterThan(pos('DS1').y)
    expect(pos('T1').y).toBeGreaterThan(pos('PL1').y)
    expect(pos('DL1').y).toBeGreaterThan(pos('CR1').y)

    const hasEdge = (source: string, target: string, kind?: string) =>
      graph.edges.find((e) => e.source === source && e.target === target && (!kind || String(e.id).includes(`:${kind}:`)))

    // 阶段顺序边
    expect(hasEdge('C1', 'P1', 'stage')).toBeTruthy()
    expect(hasEdge('P1', 'D1', 'stage')).toBeTruthy()
    expect(hasEdge('D2', 'R1', 'stage')).toBeTruthy()
    expect(hasEdge('R1', 'RV1', 'stage')).toBeTruthy()
    expect(hasEdge('RV1', 'DS1', 'stage')).toBeTruthy()
    expect(hasEdge('DS1', 'PL1', 'stage')).toBeTruthy()
    // 编排 → 初始根任务 T1；T4 是代码审查后的修复任务，由返工边连接并续接到交付
    expect(hasEdge('PL1', 'T1', 'stage')).toBeTruthy()
    expect(hasEdge('PL1', 'T4', 'stage')).toBeFalsy()
    // 叶任务 → 执行总结（修复任务 T4 在审查之后创建，不接向执行总结）
    expect(hasEdge('T2', 'ES1', 'stage')).toBeTruthy()
    expect(hasEdge('T3', 'ES1', 'stage')).toBeTruthy()
    expect(hasEdge('T4', 'ES1', 'stage')).toBeFalsy()
    expect(hasEdge('T4', 'DL1', 'stage')).toBeTruthy()
    expect(hasEdge('ES1', 'CR1', 'stage')).toBeTruthy()
    expect(hasEdge('CR1', 'DL1', 'stage')).toBeTruthy()

    // 任务依赖边
    expect(hasEdge('T1', 'T2', 'task')).toBeTruthy()
    expect(hasEdge('T1', 'T3', 'task')).toBeTruthy()
    expect(hasEdge('T1', 'T2', 'task')!.style?.stroke).toBe('var(--edge-task)')

    // 返工边：需求审查 → 复议轮（同一需求审查之后出现的讨论节点）；代码审查 → 修复任务
    const rework = graph.edges.filter((e) => String(e.id).includes(':rework:'))
    const reqRework = rework.find((e) => e.label === '复议')
    expect(reqRework).toBeTruthy()
    expect(reqRework!.source).toBe('RV1')
    expect(reqRework!.target).toBe('D3')
    expect(reqRework!.style?.strokeDasharray).toBe('5 4')

    const codeRework = rework.find((e) => e.label === '修复')
    expect(codeRework).toBeTruthy()
    expect(codeRework!.source).toBe('CR1')
    expect(codeRework!.target).toBe('T4')

    // 默认聚焦节点：最后一个仍在进行的节点
    expect(defaultActiveNodeId(nodes)).toBe('T4')
    expect(defaultActiveNodeId([])).toBeNull()
  })

  it('只渲染快照中已有记录的阶段：未发生的阶段不出现节点或标签', () => {
    const graph = buildFlowGraph({
      snapshot: {
        nodes: [
          node({ nodeId: 'C1', kind: 'clarify', title: '需求澄清' }),
          node({ nodeId: 'D1', kind: 'discussion', title: '第 1 轮', topicId: 'TP1' }),
        ],
        tasks: [],
        reviews: [],
        approvals: [],
      },
    })
    expect(graph.stageCount).toBe(2)
    expect(graph.nodes.filter((n) => n.type === 'flowNode').map((n) => n.id)).toEqual(['C1', 'D1'])
    expect(graph.nodes.filter((n) => n.type === 'stageLabel').map((n) => n.id)).toEqual(['stage:clarify', 'stage:discussion'])
    expect(graph.nodes.some((n) => n.id === 'stage:delivery')).toBe(false)
    expect(graph.edges).toHaveLength(1)
    expect(graph.edges[0]?.source).toBe('C1')
    expect(graph.edges[0]?.target).toBe('D1')
  })
})
