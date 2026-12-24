// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { AttemptView, NodeDetailView, NodeView, RunSnapshot } from '@se-workflow/contracts'
import { RunTopBar } from '../src/features/runs/RunTopBar.js'
import { RunPage } from '../src/features/runs/RunPage.js'
import { NodeDetailPanel, defaultAttemptId, useAttemptId } from '../src/features/runs/NodeDetailPanel.js'
import { useAppStore } from '../src/transport/store.js'
import {
  CSRF_TOKEN,
  createFakeEventSource,
  findCalls,
  installFetchMock,
  jsonResponse,
  makeAgent,
  makeNode,
  makeSnapshot,
  renderWithApp,
  sessionRoute,
} from './helpers.js'

describe('运行页顶栏：pausing 仍允许取消（H）', () => {
  it('pausing 过渡态：暂停按钮禁用、取消按钮仍可用；确认后 POST /runs/:r/cancel 携带 expectedVersion 与 CSRF/幂等头', async () => {
    const user = userEvent.setup()
    const snapshot: RunSnapshot = makeSnapshot({
      runId: 'W-1',
      title: '实验室预约系统',
      workspaceLabel: 'lab-booking',
      status: 'pausing',
      version: 2,
      lastSeq: 8,
    })
    const { calls } = installFetchMock([
      sessionRoute,
      {
        method: 'POST',
        path: '/api/v1/runs/W-1/cancel',
        handler: ({ body }) => {
          expect(body).toEqual({ expectedVersion: 2 })
          return jsonResponse({ runId: 'W-1', status: 'cancelled', phase: 'propose', version: 3 }, 202)
        },
      },
    ])
    renderWithApp(
      <RunTopBar
        runId="W-1"
        snapshot={snapshot}
        activeRunId="W-1"
        todo={{ openInteractions: [], pendingApprovals: [], todoCount: 0 }}
        onOpenTodos={() => {}}
      />,
    )
    // 暂停按钮处于“暂停中”禁用；“取消运行”仍可点击
    expect(screen.getByRole('button', { name: '暂停中' })).toBeDisabled()
    const cancelBtn = screen.getByRole('button', { name: '取消运行' })
    expect(cancelBtn).toBeEnabled()
    // 工作区在顶栏 crumb 中可见
    expect(document.querySelector('.topbar .crumb')?.textContent).toContain('lab-booking')

    await user.click(cancelBtn)
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/取消本次运行/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '确认取消运行' }))
    await waitFor(() => {
      expect(findCalls(calls, 'POST', '/api/v1/runs/W-1/cancel')).toHaveLength(1)
    })
    const call = findCalls(calls, 'POST', '/api/v1/runs/W-1/cancel')[0]!
    expect(call.body).toEqual({ expectedVersion: 2 })
    expect(call.headers['x-csrf-token']).toBe(CSRF_TOKEN)
    expect(call.headers['idempotency-key']).toBeTruthy()
  })

  it('cancelling 过渡态不可再次取消；终态不提供取消入口', () => {
    const cancelling = makeSnapshot({ runId: 'W-1', status: 'cancelling', version: 2 })
    const first = renderWithApp(
      <RunTopBar
        runId="W-1"
        snapshot={cancelling}
        activeRunId="W-1"
        todo={{ openInteractions: [], pendingApprovals: [], todoCount: 0 }}
        onOpenTodos={() => {}}
      />,
    )
    expect(screen.getByRole('button', { name: '取消中' })).toBeDisabled()
    first.unmount()

    const completed = makeSnapshot({ runId: 'W-1', status: 'completed', readOnly: true, version: 9 })
    renderWithApp(
      <RunTopBar
        runId="W-1"
        snapshot={completed}
        activeRunId={null}
        todo={{ openInteractions: [], pendingApprovals: [], todoCount: 0 }}
        onOpenTodos={() => {}}
      />,
    )
    expect(screen.queryByRole('button', { name: /取消运行|取消中/ })).toBeNull()
    expect(screen.getByRole('link', { name: /查看历史回放/ })).toBeInTheDocument()
  })
})

describe('尝试默认选择（H）', () => {
  const runningNode: NodeView = makeNode({ nodeId: 'N-1', status: 'running', attemptId: 'A-2', attemptNo: 2 })
  const attempts: AttemptView[] = [
    { attemptId: 'A-1', attemptNo: 1, status: 'done', startedAt: '2026-12-23T10:00:00.000Z' },
    { attemptId: 'A-2', attemptNo: 2, status: 'running', startedAt: '2026-12-23T10:04:00.000Z' },
  ]

  it('defaultAttemptId：最新 attempt 仍在运行且已有历史完成 attempt → 默认最新完成；其余保持最新', () => {
    // 最新 attempt 运行中 + 历史完成 → 默认最新完成（A-1）
    expect(defaultAttemptId(runningNode, attempts)).toBe('A-1')
    // 最新 attempt 已完成 → 默认最新（A-2）
    expect(
      defaultAttemptId(runningNode, [
        { attemptId: 'A-1', attemptNo: 1, status: 'done', startedAt: '2026-12-23T10:00:00.000Z' },
        { attemptId: 'A-2', attemptNo: 2, status: 'done', startedAt: '2026-12-23T10:04:00.000Z' },
      ]),
    ).toBe('A-2')
    // 最新运行中但没有已完成 attempt（只有失败）→ 保持最新运行中
    expect(
      defaultAttemptId(runningNode, [
        { attemptId: 'A-1', attemptNo: 1, status: 'failed', startedAt: '2026-12-23T10:00:00.000Z' },
        { attemptId: 'A-2', attemptNo: 2, status: 'running', startedAt: '2026-12-23T10:04:00.000Z' },
      ]),
    ).toBe('A-2')
    // 最新失败 → 保持最新（让用户看到失败尝试）
    expect(
      defaultAttemptId(runningNode, [
        { attemptId: 'A-1', attemptNo: 1, status: 'done', startedAt: '2026-12-23T10:00:00.000Z' },
        { attemptId: 'A-2', attemptNo: 2, status: 'failed', startedAt: '2026-12-23T10:04:00.000Z' },
      ]),
    ).toBe('A-2')
    // 无 attempts / 无节点
    expect(defaultAttemptId(runningNode, [])).toBe('A-2')
    expect(defaultAttemptId(runningNode, undefined)).toBe('A-2')
    expect(defaultAttemptId(null, attempts)).toBeNull()
  })

  function AttemptProbe() {
    const attemptId = useAttemptId('W-1', runningNode, attempts)
    const stored = useAppStore((s) => s.attempts['W-1:N-1'])
    return (
      <div>
        <span data-testid="current-attempt">{attemptId}</span>
        <span data-testid="manual-attempt">{stored ?? ''}</span>
        <button type="button" onClick={() => useAppStore.getState().setAttempt('W-1', 'N-1', 'A-2')}>
          手动选择 A-2
        </button>
        <button type="button" onClick={() => useAppStore.getState().clearAttempt('W-1', 'N-1')}>
          清除手动选择
        </button>
      </div>
    )
  }

  it('useAttemptId：未手动选择时使用默认（最新完成）；手动选择保留；清除后回到默认', async () => {
    const user = userEvent.setup()
    render(<AttemptProbe />)
    expect(screen.getByTestId('current-attempt')).toHaveTextContent('A-1')
    await user.click(screen.getByRole('button', { name: '手动选择 A-2' }))
    expect(screen.getByTestId('current-attempt')).toHaveTextContent('A-2')
    expect(screen.getByTestId('manual-attempt')).toHaveTextContent('A-2')
    await user.click(screen.getByRole('button', { name: '清除手动选择' }))
    expect(screen.getByTestId('current-attempt')).toHaveTextContent('A-1')
    expect(screen.getByTestId('manual-attempt')).toHaveTextContent('')
  })
})

describe('运行页尝试默认接线（H）', () => {
  it('最新尝试仍在运行且已有历史完成尝试：默认打开最新完成尝试；手动切换后保留手动选择', async () => {
    const user = userEvent.setup()
    const node: NodeView = makeNode({
      nodeId: 'N-1',
      kind: 'design',
      title: '设计规格',
      status: 'running',
      attemptId: 'A-2',
      attemptNo: 2,
      agentId: 'A-design',
      role: 'design_author',
    })
    const designAgent = makeAgent({ agentId: 'A-design', role: 'design_author', name: '设计作者' })
    const snapshot = makeSnapshot({
      runId: 'W-1',
      status: 'waiting',
      phase: 'design',
      nodes: [node],
      agents: [designAgent],
    })
    const detailFor = (attemptId: string): NodeDetailView => ({
      runId: 'W-1',
      asOfSeq: 8,
      readOnly: false,
      node,
      attempts: [
        { attemptId: 'A-1', attemptNo: 1, status: 'done', startedAt: '2026-12-23T10:00:00.000Z', agentId: 'A-design', role: 'design_author' },
        { attemptId: 'A-2', attemptNo: 2, status: 'running', startedAt: '2026-12-23T10:04:00.000Z', agentId: 'A-design', role: 'design_author' },
      ],
      attemptId,
      messages: [],
      tools: [],
      interactions: [],
      approvals: [],
      artifacts: [],
      reviews: [],
    })
    const { calls } = installFetchMock([
      sessionRoute,
      { method: 'GET', path: '/api/v1/runs/active', handler: () => jsonResponse({ active: null }) },
      { method: 'GET', path: '/api/v1/runs/W-1', handler: () => jsonResponse(snapshot) },
      {
        method: 'GET',
        path: '/api/v1/runs/W-1/nodes/N-1',
        handler: ({ url }) => jsonResponse(detailFor(url.searchParams.get('attemptId') ?? 'A-2')),
      },
    ])
    const fakeEs = createFakeEventSource()
    vi.stubGlobal('EventSource', fakeEs.Impl)
    renderWithApp(<RunPage runId="W-1" />, { path: '/runs/W-1' })

    // 最终应请求并选中最新已完成尝试 A-1（而不是运行中的 A-2）
    await waitFor(() => {
      expect(
        calls.some(
          (call) =>
            call.url.pathname === '/api/v1/runs/W-1/nodes/N-1' &&
            call.url.searchParams.get('attemptId') === 'A-1',
        ),
      ).toBe(true)
    })
    const select = (await screen.findByLabelText('选择尝试版本')) as HTMLSelectElement
    await waitFor(() => {
      expect(select.value).toBe('A-1')
    })
    expect(useAppStore.getState().attempts['W-1:N-1']).toBeUndefined()

    // 用户手动选择 A-2：保留手动选择，并请求 A-2
    await user.selectOptions(select, 'A-2')
    await waitFor(() => {
      expect(useAppStore.getState().attempts['W-1:N-1']).toBe('A-2')
    })
    expect((screen.getByLabelText('选择尝试版本') as HTMLSelectElement).value).toBe('A-2')
  })
})

describe('窄屏状态条（H）', () => {
  it('底部统计保留阶段与耗时（非 extra，≤760 仍显示）；模型/用量等次要信息归入 extra', () => {
    const snapshot = makeSnapshot({ runId: 'W-1', workspaceLabel: 'lab-booking' })
    renderWithApp(
      <NodeDetailPanel
        runId="W-1"
        snapshot={snapshot}
        node={null}
        mode="history"
        tab="trace"
        onTabChange={() => {}}
        attemptId={null}
        onAttemptChange={() => {}}
        detail={undefined}
        detailLoading={false}
        detailError={null}
        onRetryDetail={() => {}}
      />,
    )
    const stats = document.querySelector<HTMLElement>('.stats')
    expect(stats).not.toBeNull()
    const nonExtra = Array.from(stats!.querySelectorAll<HTMLElement>('.cut')).filter((el) => !el.classList.contains('extra'))
    // 窄屏（≤760）会隐藏 .extra；阶段与耗时必须在窄屏仍可见
    expect(nonExtra.some((el) => el.textContent?.includes('阶段'))).toBe(true)
    expect(nonExtra.some((el) => el.textContent?.includes('已用时'))).toBe(true)
    // 工作区/模型/用量不再重复堆在状态条（工作区由顶栏 crumb 展示）
    expect(stats!.querySelector('.workspace-stat')).toBeNull()
    expect(nonExtra.some((el) => el.textContent?.includes('lab-booking'))).toBe(false)
  })
})
