// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type {
  AgentView,
  NodeDetailView,
  NodeView,
  RunListItem,
  RunSnapshot,
  TimelineEntry,
} from '@se-workflow/contracts'
import { HistoryDetailPage } from '../src/features/history/HistoryDetailPage.js'
import { HistoryListPage } from '../src/features/history/HistoryListPage.js'
import { TimelinePanel } from '../src/features/history/TimelinePanel.js'
import type { TimelineFilterState } from '../src/features/history/TimelinePanel.js'
import { NodeDetailPanel } from '../src/features/runs/NodeDetailPanel.js'
import type { DetailTab } from '../src/features/runs/NodeDetailPanel.js'
import { useHistorySelection } from '../src/features/flow/useSelection.js'
import { useAppStore } from '../src/transport/store.js'
import {
  installFetchMock,
  jsonResponse,
  makeAgent,
  makeNode,
  makeSnapshot,
  renderWithApp,
  sessionRoute,
} from './helpers.js'

const host = makeAgent({ agentId: 'A-host', role: 'host', name: '主持人' })

// ── 深 atSeq：目标事件在 50 条之后仍能定位 ──

const targetNode = makeNode({ nodeId: 'N-150', kind: 'requirements', title: '目标阶段', attemptId: 'A-new', attemptNo: 2 })
const otherNode = makeNode({ nodeId: 'N-other', kind: 'proposal', title: '其他节点', attemptId: 'A-other', attemptNo: 1 })

const deepSnapshot: RunSnapshot = makeSnapshot({
  runId: 'W-200',
  title: '深回放',
  status: 'completed',
  readOnly: true,
  lastSeq: 200,
  asOfSeq: 150,
  startedAt: '2026-12-21T06:10:00.000Z',
  endedAt: '2026-12-21T06:56:00.000Z',
  agents: [host],
  nodes: [targetNode, otherNode],
  interactions: [],
})

function minimalDetail(node: NodeView, atSeq: number | null): NodeDetailView {
  return {
    runId: 'W-200',
    asOfSeq: atSeq ?? 150,
    readOnly: true,
    node,
    attempts:
      node.nodeId === 'N-150'
        ? [
            { attemptId: 'A-old', attemptNo: 1, status: 'done', startedAt: '2026-12-21T06:12:00.000Z' },
            { attemptId: 'A-new', attemptNo: 2, status: 'done', startedAt: '2026-12-21T06:16:00.000Z' },
          ]
        : [{ attemptId: node.attemptId, attemptNo: 1, status: 'done', startedAt: '2026-12-21T06:12:00.000Z' }],
    attemptId: node.attemptId,
    messages: [],
    tools: [],
    interactions: [],
    approvals: [],
    artifacts: [],
    reviews: [],
  }
}

function installDeepRoutes() {
  return installFetchMock([
    sessionRoute,
    { method: 'GET', path: '/api/v1/runs/active', handler: () => jsonResponse({ active: null }) },
    {
      method: 'GET',
      path: '/api/v1/runs/W-200/history/timeline',
      handler: ({ url }) => {
        const afterSeq = Number(url.searchParams.get('afterSeq') ?? '0')
        const beforeRaw = url.searchParams.get('beforeSeq')
        const beforeSeq = beforeRaw == null ? null : Number(beforeRaw)
        const throughSeq = Number(url.searchParams.get('throughSeq') ?? '200')
        const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') ?? '50')))
        const all = Array.from({ length: 200 }, (_, i) => i + 1).filter(
          (seq) => seq > afterSeq && seq <= throughSeq && (beforeSeq == null || seq < beforeSeq),
        )
        const backward = beforeSeq != null
        const window = backward ? all.slice(-limit) : all.slice(0, limit)
        const items: TimelineEntry[] = window.map((seq) => ({
          seq,
          kind: seq === 150 ? 'artifact.published' : 'run.heartbeat',
          family: seq === 150 ? 'artifact' : 'run',
          at: '2026-12-21T06:18:00.000Z',
          ...(seq === 150 ? { nodeId: 'N-150', attemptId: 'A-old' } : {}),
          summary: `事件 ${seq}`,
          payload: {},
        }))
        return jsonResponse({
          items,
          nextAfterSeq: window.at(-1) ?? 0,
          hasMore: backward ? false : all.length > window.length,
          asOfSeq: 150,
          ...(backward
            ? { hasMoreBefore: all.length > window.length, ...(all.length > window.length ? { nextBeforeSeq: window[0] } : {}) }
            : {}),
        })
      },
    },
    {
      method: 'GET',
      path: '/api/v1/runs/W-200/history',
      handler: () => jsonResponse(deepSnapshot),
    },
    {
      method: 'GET',
      path: '/api/v1/runs/W-200/nodes/N-150',
      handler: ({ url }) => jsonResponse(minimalDetail(targetNode, url.searchParams.get('atSeq') ? Number(url.searchParams.get('atSeq')) : null)),
    },
    {
      method: 'GET',
      path: '/api/v1/runs/W-200/nodes/N-other',
      handler: ({ url }) => jsonResponse(minimalDetail(otherNode, url.searchParams.get('atSeq') ? Number(url.searchParams.get('atSeq')) : null)),
    },
    { method: 'GET', path: '/api/v1/runs/W-200/proposals', handler: () => jsonResponse({ batches: [] }) },
  ])
}

describe('历史回放修复（F）', () => {
  it('深 atSeq：以 atSeq 为中心加载时间线（afterSeq=atSeq-40），目标事件 #150 可见并选中其节点', async () => {
    const { calls } = installDeepRoutes()
    renderWithApp(<HistoryDetailPage runId="W-200" />, { path: '/history/W-200?atSeq=150' })

    // 目标事件在 50 条之后：旧逻辑首屏只取 1..50，会定位不到 #150
    const entry150 = await waitFor(() => {
      const el = document.querySelector<HTMLButtonElement>('button.hevent[data-seq="150"]')
      expect(el).not.toBeNull()
      return el!
    })
    expect(entry150).toBeInTheDocument()
    // 时间线请求：afterSeq=110、throughSeq=200、limit=50
    await waitFor(() => {
      const timelineCall = calls.find((call) => call.url.pathname === '/api/v1/runs/W-200/history/timeline')
      expect(timelineCall).toBeTruthy()
      expect(timelineCall!.url.searchParams.get('afterSeq')).toBe('110')
      expect(timelineCall!.url.searchParams.get('throughSeq')).toBe('200')
      expect(timelineCall!.url.searchParams.get('limit')).toBe('50')
    })
    // 目标事件对应的节点被选中，节点详情按 atSeq=150 查询；事件记录的旧尝试 A-old 被选中
    await screen.findByRole('heading', { level: 2, name: '目标阶段' })
    await waitFor(() => {
      const nodeCall = calls.find(
        (call) =>
          call.url.pathname === '/api/v1/runs/W-200/nodes/N-150' &&
          call.url.searchParams.get('attemptId') === 'A-old',
      )
      expect(nodeCall).toBeTruthy()
      expect(nodeCall!.url.searchParams.get('atSeq')).toBe('150')
    })
    expect(useAppStore.getState().attempts['W-200:N-150']).toBe('A-old')
    const selected = document.querySelector<HTMLElement>('.flow-node[data-node-id="N-150"]')
    expect(selected).toHaveAttribute('aria-pressed', 'true')
    // 步进按钮按已加载事件（合并向前分页后为 61..160）定位：上一条 #149、下一条 #151 可用
    expect(screen.getByRole('button', { name: '上一条事件 #149' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '下一条事件 #151' })).toBeEnabled()
  })

  it('默认最新视图：首批加载最近 50 条（目标 #200 在窗口内），上一条可用；可加载更早事件', async () => {
    const latestSnapshot = makeSnapshot({
      runId: 'W-300',
      title: '最新回放',
      status: 'completed',
      readOnly: true,
      lastSeq: 200,
      asOfSeq: 200,
      agents: [host],
      nodes: [],
      interactions: [],
    })
    const { calls } = installFetchMock([
      sessionRoute,
      { method: 'GET', path: '/api/v1/runs/active', handler: () => jsonResponse({ active: null }) },
      {
        method: 'GET',
        path: '/api/v1/runs/W-300/history/timeline',
        handler: ({ url }) => {
          const afterSeq = Number(url.searchParams.get('afterSeq') ?? '0')
          const beforeRaw = url.searchParams.get('beforeSeq')
          const beforeSeq = beforeRaw == null ? null : Number(beforeRaw)
          const throughSeq = Number(url.searchParams.get('throughSeq') ?? '200')
          const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') ?? '50')))
          const all = Array.from({ length: 200 }, (_, i) => i + 1).filter(
            (seq) => seq > afterSeq && seq <= throughSeq && (beforeSeq == null || seq < beforeSeq),
          )
          const backward = beforeSeq != null
          const window = backward ? all.slice(-limit) : all.slice(0, limit)
          const items: TimelineEntry[] = window.map((seq) => ({
            seq,
            kind: 'run.heartbeat',
            family: 'run',
            at: '2026-12-21T06:18:00.000Z',
            summary: `事件 ${seq}`,
            payload: {},
          }))
          return jsonResponse({
            items,
            nextAfterSeq: window.at(-1) ?? 0,
            hasMore: backward ? false : all.length > window.length,
            asOfSeq: 200,
            ...(backward
              ? { hasMoreBefore: all.length > window.length, ...(all.length > window.length ? { nextBeforeSeq: window[0] } : {}) }
              : {}),
          })
        },
      },
      { method: 'GET', path: '/api/v1/runs/W-300/history', handler: () => jsonResponse(latestSnapshot) },
    ])
    renderWithApp(<HistoryDetailPage runId="W-300" />, { path: '/history/W-300' })

    // 默认最新视图：afterSeq=160 的首批窗口 161..200，目标 #200 在窗口内并高亮
    const entry200 = await waitFor(() => {
      const el = document.querySelector<HTMLButtonElement>('button.hevent[data-seq="200"]')
      expect(el).not.toBeNull()
      return el!
    })
    expect(entry200).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => {
      const initial = calls.find((call) => call.url.pathname === '/api/v1/runs/W-300/history/timeline' && call.url.searchParams.get('beforeSeq') == null)
      expect(initial).toBeTruthy()
      expect(initial!.url.searchParams.get('afterSeq')).toBe('160')
      expect(initial!.url.searchParams.get('throughSeq')).toBe('200')
    })
    // 上一条 #199 可步进；#200 已是最新，下一条禁用
    expect(screen.getByRole('button', { name: '上一条事件 #199' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '下一条事件' })).toBeDisabled()
    // 加载更早：beforeSeq=161 → 111..160；再次加载更早 → 61..110；目标 #200 始终保留
    const loadOlder = await screen.findByRole('button', { name: /加载更早事件/ })
    await userEvent.click(loadOlder)
    await waitFor(() => {
      expect(document.querySelector('button.hevent[data-seq="111"]')).not.toBeNull()
      expect(document.querySelector('button.hevent[data-seq="200"]')).not.toBeNull()
    })
    expect(
      calls.some(
        (call) =>
          call.url.pathname === '/api/v1/runs/W-300/history/timeline' && call.url.searchParams.get('beforeSeq') === '161',
      ),
    ).toBe(true)
    await userEvent.click(screen.getByRole('button', { name: /加载更早事件/ }))
    await waitFor(() => {
      expect(document.querySelector('button.hevent[data-seq="61"]')).not.toBeNull()
    })
    expect(
      calls.some(
        (call) =>
          call.url.pathname === '/api/v1/runs/W-300/history/timeline' && call.url.searchParams.get('beforeSeq') === '111',
      ),
    ).toBe(true)
  })
})

// ── 时间线：上一条/下一条步进 + 裁决快捷筛选 ──

const tlNodes: NodeView[] = [makeNode({ nodeId: 'N-1', title: '需求澄清' }), makeNode({ nodeId: 'N-2', title: '方案选择' }), makeNode({ nodeId: 'N-3', title: '需求规格' })]
const tlAgents: AgentView[] = [host]
const tlItems: TimelineEntry[] = [
  { seq: 2, kind: 'run.created', family: 'run', at: '2026-12-21T06:10:00.000Z', summary: '创建运行', payload: {} },
  { seq: 5, kind: 'message.completed', family: 'message', at: '2026-12-21T06:18:00.000Z', nodeId: 'N-2', agentId: 'A-host', summary: '主持人发言', payload: {} },
  { seq: 8, kind: 'artifact.published', family: 'artifact', at: '2026-12-21T06:23:00.000Z', nodeId: 'N-3', summary: '发布需求', payload: {} },
]

function renderTimeline(selectedAtSeq: number | undefined, onSelectEntry: (entry: TimelineEntry) => void) {
  const filters: TimelineFilterState = { nodeId: '', agentId: '', kind: '' }
  return render(
    <TimelinePanel
      runId="W-17"
      nodes={tlNodes}
      agents={tlAgents}
      items={tlItems}
      currentSeq={selectedAtSeq ?? 8}
      selectedAtSeq={selectedAtSeq}
      filters={filters}
      onFiltersChange={() => {}}
      onSelectEntry={onSelectEntry}
      onBackToLatest={() => {}}
      onRefresh={() => {}}
      refreshing={false}
      hasMore={false}
      loadingMore={false}
      onLoadMore={() => {}}
      pending={false}
      error={null}
      onRetry={() => {}}
      onResetFilters={() => {}}
    />,
  )
}

function TimelineFilterHarness({ initial }: { initial: TimelineFilterState }) {
  const [filters, setFilters] = useState<TimelineFilterState>(initial)
  const [selected, setSelected] = useState<number | undefined>(5)
  return (
    <TimelinePanel
      runId="W-17"
      nodes={tlNodes}
      agents={tlAgents}
      items={tlItems}
      currentSeq={selected ?? 8}
      selectedAtSeq={selected}
      filters={filters}
      onFiltersChange={setFilters}
      onSelectEntry={(entry) => setSelected(entry.seq)}
      onBackToLatest={() => setSelected(undefined)}
      onRefresh={() => {}}
      refreshing={false}
      hasMore={false}
      loadingMore={false}
      onLoadMore={() => {}}
      pending={false}
      error={null}
      onRetry={() => {}}
      onResetFilters={() => setFilters({ nodeId: '', agentId: '', kind: '' })}
    />
  )
}

describe('历史时间线步进与裁决快捷筛选（F/H）', () => {
  it('上一条/下一条按已加载事件选择相邻项，边界禁用', async () => {
    const user = userEvent.setup()
    const onSelectEntry = vi.fn()
    const { unmount } = renderTimeline(5, onSelectEntry)
    // 当前 #5：上一条 #2，下一条 #8
    expect(screen.getByRole('button', { name: '上一条事件 #2' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '下一条事件 #8' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: '下一条事件 #8' }))
    expect(onSelectEntry).toHaveBeenLastCalledWith(expect.objectContaining({ seq: 8 }))
    await user.click(screen.getByRole('button', { name: '上一条事件 #2' }))
    expect(onSelectEntry).toHaveBeenLastCalledWith(expect.objectContaining({ seq: 2 }))
    unmount()

    // 边界：选中最前事件时“上一条”禁用；最后事件时“下一条”禁用
    const first = renderTimeline(2, onSelectEntry)
    expect(screen.getByRole('button', { name: '上一条事件' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '下一条事件 #5' })).toBeEnabled()
    first.unmount()

    renderTimeline(8, onSelectEntry)
    expect(screen.getByRole('button', { name: '上一条事件 #5' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '下一条事件' })).toBeDisabled()
  })

  it('“裁决”快捷选项：点击后筛选 kind=decision.made，再次点击取消；事件族下拉保留该选项', async () => {
    const user = userEvent.setup()
    render(<TimelineFilterHarness initial={{ nodeId: '', agentId: '', kind: '' }} />)
    const decisionBtn = screen.getByRole('button', { name: '裁决' })
    expect(decisionBtn).toHaveAttribute('aria-pressed', 'false')
    await user.click(decisionBtn)
    expect(screen.getByRole('button', { name: '裁决' })).toHaveAttribute('aria-pressed', 'true')
    // 事件族下拉显示“裁决（decision.made）”，且清空筛选按钮出现
    expect(screen.getByLabelText('事件族')).toHaveValue('decision.made')
    expect(screen.getByRole('option', { name: /裁决（decision\.made）/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /清空筛选/ })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '裁决' }))
    expect(screen.getByRole('button', { name: '裁决' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByLabelText('事件族')).toHaveValue('')
  })
})

// ── per-run 选中与详情滚动恢复 ──

function SelectionProbe({ runId, nodes, selectId }: { runId: string; nodes: NodeView[]; selectId: string }) {
  const { selectedNodeId, selectFromTimeline } = useHistorySelection(runId, nodes, null)
  return (
    <div>
      <span data-testid={`selected-${runId}`}>{selectedNodeId}</span>
      <button type="button" onClick={() => selectFromTimeline(selectId)}>
        选中 {selectId}
      </button>
    </div>
  )
}

const nodesA = [makeNode({ nodeId: 'A-1', title: 'A1' }), makeNode({ nodeId: 'A-2', title: 'A2' }), makeNode({ nodeId: 'A-3', title: 'A3' })]
const nodesB = [makeNode({ nodeId: 'B-1', title: 'B1' }), makeNode({ nodeId: 'B-2', title: 'B2' })]

describe('历史选中以 runId 为键 + 详情滚动恢复（F）', () => {
  it('打开另一个 run 再返回原运行：原运行仍保留手动选中的节点（互不覆盖）', async () => {
    const user = userEvent.setup()
    const first = render(<SelectionProbe runId="WA" nodes={nodesA} selectId="A-2" />)
    // 初始自动跟随默认节点（最后节点 A-3）
    expect(screen.getByTestId('selected-WA')).toHaveTextContent('A-3')
    await user.click(screen.getByRole('button', { name: '选中 A-2' }))
    expect(screen.getByTestId('selected-WA')).toHaveTextContent('A-2')
    first.unmount()

    // 打开另一个运行 WB：自动选中其默认节点 B-2
    const second = render(<SelectionProbe runId="WB" nodes={nodesB} selectId="B-2" />)
    expect(screen.getByTestId('selected-WB')).toHaveTextContent('B-2')
    second.unmount()

    // 返回 WA：仍保留 A-2（不是默认 A-3，也未被 WB 覆盖）
    render(<SelectionProbe runId="WA" nodes={nodesA} selectId="A-2" />)
    expect(screen.getByTestId('selected-WA')).toHaveTextContent('A-2')
    expect(useAppStore.getState().selections.WA).toMatchObject({ nodeId: 'A-2', pinned: true })
    expect(useAppStore.getState().selections.WB).toMatchObject({ nodeId: 'B-2' })
  })

  it('节点详情滚动位置在内存中记录，切回时恢复', async () => {
    const node = makeNode({ nodeId: 'N-1', kind: 'requirements', title: '需求规格', attemptId: 'A-1' })
    const snapshot = makeSnapshot({ runId: 'W-1', nodes: [node] })
    const detail: NodeDetailView = {
      runId: 'W-1',
      asOfSeq: 8,
      readOnly: true,
      node,
      attempts: [{ attemptId: 'A-1', attemptNo: 1, status: 'done', startedAt: '2026-12-23T10:00:00.000Z' }],
      attemptId: 'A-1',
      messages: [],
      tools: [],
      interactions: [],
      approvals: [],
      artifacts: [],
      reviews: [],
    }
    const scrollKey = 'history:W-1:N-1:trace'
    useAppStore.setState({ detailScroll: { [scrollKey]: 120 } })
    function Panel() {
      const [tab, setTab] = useState<DetailTab>('trace')
      return (
        <div>
          <button type="button" onClick={() => setTab('trace')}>
            轨迹
          </button>
          <NodeDetailPanel
            runId="W-1"
            snapshot={snapshot}
            node={node}
            mode="history"
            tab={tab}
            onTabChange={setTab}
            attemptId="A-1"
            onAttemptChange={() => {}}
            detail={detail}
            detailLoading={false}
            detailError={null}
            onRetryDetail={() => {}}
          />
        </div>
      )
    }
    const first = renderWithApp(<Panel />)
    const scrollEl = document.querySelector<HTMLElement>('.panel .scroll')!
    expect(scrollEl).not.toBeNull()
    await waitFor(() => {
      expect(scrollEl.scrollTop).toBe(120)
    })
    // 用户滚动：位置记录到内存 store
    scrollEl.scrollTop = 240
    fireEvent.scroll(scrollEl)
    await waitFor(() => {
      expect(useAppStore.getState().detailScroll[scrollKey]).toBe(240)
    })
    first.unmount()

    // 再次进入同一节点/标签：恢复到最后位置
    renderWithApp(<Panel />)
    const scrollAgain = document.querySelector<HTMLElement>('.panel .scroll')!
    await waitFor(() => {
      expect(scrollAgain.scrollTop).toBe(240)
    })
    // 清除记录后进入其他标签不受影响
    expect(within(document.querySelector<HTMLElement>('.panel')!).getByRole('tab', { name: /轨迹/ })).toBeInTheDocument()
  })
})

// ── 历史列表等待/停止原因标签 ──

const waitingItem: RunListItem = {
  runId: 'W-wait',
  title: '等待中的运行',
  workspaceId: 'ws-1',
  workspaceLabel: 'lab-booking',
  status: 'waiting',
  phase: 'choose',
  startedAt: '2026-12-21T06:10:00.000Z',
  endedAt: null,
  elapsedMs: 120_000,
  activeMs: 60_000,
  stopReason: '等待用户审批命令',
  lastSeq: 12,
}

describe('历史列表等待/停止原因标签（F）', () => {
  it('waiting 的 stopReason 直接以等待原因展示（不重复加“停止原因”前缀）', async () => {
    installFetchMock([
      sessionRoute,
      { method: 'GET', path: '/api/v1/runs/active', handler: () => jsonResponse({ active: null }) },
      { method: 'GET', path: '/api/v1/workspaces', handler: () => jsonResponse({ items: [] }) },
      { method: 'GET', path: '/api/v1/runs', handler: () => jsonResponse({ items: [waitingItem], nextCursor: null }) },
    ])
    renderWithApp(<HistoryListPage />, { path: '/history' })
    expect(await screen.findByText('等待用户审批命令')).toBeInTheDocument()
  })
})
