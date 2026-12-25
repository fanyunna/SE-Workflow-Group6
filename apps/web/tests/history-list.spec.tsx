// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { RunListItem } from '@se-workflow/contracts'
import { HistoryListPage } from '../src/features/history/HistoryListPage.js'
import { installFetchMock, jsonResponse, renderWithApp, sessionRoute } from './helpers.js'

const item1: RunListItem = {
  runId: 'W-17',
  title: '实验室预约系统',
  workspaceId: 'ws-1',
  workspaceLabel: 'lab-booking',
  status: 'completed',
  phase: 'deliver',
  startedAt: '2026-12-21T06:10:00.000Z',
  endedAt: '2026-12-21T06:56:00.000Z',
  elapsedMs: 2_760_000,
  activeMs: 1_800_000,
  stopReason: null,
  lastSeq: 370,
}

const item2: RunListItem = {
  runId: 'W-15',
  title: '实验室预约系统',
  workspaceId: 'ws-1',
  workspaceLabel: 'lab-booking',
  status: 'cancelled',
  phase: 'choose',
  startedAt: '2026-12-18T02:15:00.000Z',
  endedAt: '2026-12-18T02:23:00.000Z',
  elapsedMs: 480_000,
  activeMs: 300_000,
  stopReason: '用户取消：需要先明确设备管理范围',
  lastSeq: 20,
}

const item3: RunListItem = {
  runId: 'W-14',
  title: '图书借阅提醒',
  workspaceId: 'ws-2',
  workspaceLabel: 'library-tools',
  status: 'completed',
  phase: 'deliver',
  startedAt: '2026-12-16T11:00:00.000Z',
  endedAt: '2026-12-16T11:32:00.000Z',
  elapsedMs: 1_920_000,
  activeMs: 1_500_000,
  stopReason: null,
  lastSeq: 80,
}

function installHistoryRoutes() {
  const mock = installFetchMock([
    sessionRoute,
    { method: 'GET', path: '/api/v1/runs/active', handler: () => jsonResponse({ active: null }) },
    { method: 'GET', path: '/api/v1/workspaces', handler: () => jsonResponse({ items: [] }) },
    {
      method: 'GET',
      path: '/api/v1/runs',
      handler: ({ url }) => {
        const cursor = url.searchParams.get('cursor')
        if (cursor === 'cursor-page-2') {
          return jsonResponse({ items: [item3], nextCursor: null })
        }
        return jsonResponse({ items: [item1, item2], nextCursor: 'cursor-page-2' })
      },
    },
  ])
  const listCalls = () => mock.calls.filter((call) => call.method === 'GET' && call.url.pathname === '/api/v1/runs')
  return { ...mock, listCalls }
}

describe('运行历史列表（HistoryListPage）', () => {
  it('等待中的运行没有删除入口，失败后保留记录，删除末条后退回上一页', async () => {
    let attempts = 0
    installFetchMock([
      sessionRoute,
      { method: 'GET', path: '/api/v1/runs/active', handler: () => jsonResponse({ active: null }) },
      { method: 'GET', path: '/api/v1/workspaces', handler: () => jsonResponse({ items: [] }) },
      { method: 'GET', path: '/api/v1/runs', handler: ({ url }) => jsonResponse(
        url.searchParams.has('cursor')
          ? { items: attempts < 2 ? [item3] : [], nextCursor: null }
          : { items: [{ ...item1, status: 'waiting', endedAt: null }], nextCursor: attempts < 2 ? 'next' : null },
      ) },
      { method: 'DELETE', path: '/api/v1/runs/W-14', handler: () => ++attempts === 1
        ? jsonResponse({ code: 'CONFLICT', message: '操作冲突', requestId: 'conflict', retryable: false }, 409)
        : jsonResponse({ runId: 'W-14', trashed: true }) },
    ])
    renderWithApp(<HistoryListPage />, { path: '/history' })
    await screen.findByText('#W-17')
    expect(screen.queryByRole('button', { name: /删除记录/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '下一页' }))
    fireEvent.click(await screen.findByRole('button', { name: /删除记录.*W-14/ }))
    fireEvent.click(screen.getByRole('button', { name: '移入回收站' }))
    await screen.findByText(/操作冲突/)
    expect(screen.getByText('#W-14')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '移入回收站' }))
    await screen.findByText('#W-17')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('默认查询构造：limit=20，无空参数；本地日期转为 UTC 左闭右开；清空筛选恢复为空条件', async () => {
    const { listCalls } = installHistoryRoutes()
    renderWithApp(<HistoryListPage />, { path: '/history' })

    // 列表渲染：同名标题靠短 ID 与开始时间区分；展示状态、阶段、耗时
    await screen.findByRole('link', { name: /查看运行 实验室预约系统（W-17）/ })
    expect(screen.getAllByRole('link', { name: /的只读回放/ })).toHaveLength(2)
    expect(screen.getByRole('link', { name: /查看运行 实验室预约系统（W-15）/ })).toBeInTheDocument()
    expect(screen.getByText(/用户取消：需要先明确设备管理范围/)).toBeInTheDocument()
    expect(screen.getByText(/耗时 00:46:00/)).toBeInTheDocument()
    expect(screen.getByText('#W-17')).toBeInTheDocument()

    const first = listCalls()[0]!
    expect(first.url.searchParams.get('limit')).toBe('20')
    for (const key of ['workspaceId', 'q', 'status', 'startedFrom', 'startedBefore', 'cursor']) {
      expect(first.url.searchParams.has(key)).toBe(false)
    }
    expect(screen.getByRole('button', { name: /上一页/ })).toBeDisabled()

    // 设置开始日期起止：本地 2026-12-21 00:00 → UTC 左闭；结束日次日 00:00 → UTC 右开
    fireEvent.change(screen.getByLabelText('开始日期从'), { target: { value: '2026-12-21' } })
    fireEvent.change(screen.getByLabelText('开始日期到'), { target: { value: '2026-12-21' } })
    const start = new Date(2026, 11, 21, 0, 0, 0, 0).toISOString()
    const end = new Date(2026, 11, 22, 0, 0, 0, 0).toISOString()
    await waitFor(() => {
      const last = listCalls().at(-1)!
      expect(last.url.searchParams.get('startedFrom')).toBe(start)
      expect(last.url.searchParams.get('startedBefore')).toBe(end)
      expect(last.url.searchParams.has('cursor')).toBe(false)
      expect(last.url.searchParams.has('q')).toBe(false)
    })

    // 清空筛选：再次只带 limit，不带任何空条件
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /清空筛选/ }))
    await waitFor(() => {
      const last = listCalls().at(-1)!
      expect(last.url.searchParams.get('limit')).toBe('20')
      for (const key of ['workspaceId', 'q', 'status', 'startedFrom', 'startedBefore', 'cursor']) {
        expect(last.url.searchParams.has(key)).toBe(false)
      }
    })
    expect(screen.getByLabelText('开始日期从')).toHaveValue('')
    expect(screen.getByLabelText('开始日期到')).toHaveValue('')

    // 结束日期早于开始日期：暂停查询并提示
    fireEvent.change(screen.getByLabelText('开始日期到'), { target: { value: '2026-12-21' } })
    await waitFor(() => {
      expect(listCalls().at(-1)!.url.searchParams.get('startedBefore')).toBe(
        new Date(2026, 11, 22, 0, 0, 0, 0).toISOString(),
      )
    })
    const before = listCalls().length
    fireEvent.change(screen.getByLabelText('开始日期从'), { target: { value: '2026-12-22' } })
    expect((await screen.findAllByText(/结束日期不能早于开始日期/)).length).toBeGreaterThan(0)
    expect(listCalls().length).toBe(before)
  })

  it('关键词查询与游标翻页：下一页带 cursor；上一页回到无 cursor；筛选变化重置游标栈', async () => {
    const user = userEvent.setup()
    const { listCalls } = installHistoryRoutes()
    renderWithApp(<HistoryListPage />, { path: '/history' })
    await screen.findByRole('link', { name: /查看运行 实验室预约系统（W-17）/ })

    // 关键词
    fireEvent.change(screen.getByLabelText(/关键词/), { target: { value: '预约' } })
    await waitFor(() => {
      const last = listCalls().at(-1)!
      expect(last.url.searchParams.get('q')).toBe('预约')
      expect(last.url.searchParams.has('cursor')).toBe(false)
      expect(last.url.searchParams.get('limit')).toBe('20')
    })
    expect(screen.getByRole('button', { name: /上一页/ })).toBeDisabled()

    // 下一页：携带上一页返回的 nextCursor
    await user.click(screen.getByRole('button', { name: /下一页/ }))
    await waitFor(() => {
      const last = listCalls().at(-1)!
      expect(last.url.searchParams.get('cursor')).toBe('cursor-page-2')
      expect(last.url.searchParams.get('q')).toBe('预约')
    })
    await screen.findByRole('link', { name: /查看运行 图书借阅提醒（W-14）/ })
    expect(screen.getByRole('button', { name: /上一页/ })).toBeEnabled()
    expect(screen.getByRole('button', { name: /下一页/ })).toBeDisabled()

    // 上一页：从游标栈弹出，回到无 cursor 的第一页
    await user.click(screen.getByRole('button', { name: /上一页/ }))
    await waitFor(() => {
      const last = listCalls().at(-1)!
      expect(last.url.searchParams.has('cursor')).toBe(false)
      expect(last.url.searchParams.get('q')).toBe('预约')
    })
    await screen.findByRole('link', { name: /查看运行 实验室预约系统（W-17）/ })

    // 筛选变化重置游标栈：先翻到第二页，再改关键词 → 请求不带 cursor
    await user.click(screen.getByRole('button', { name: /下一页/ }))
    await screen.findByRole('link', { name: /查看运行 图书借阅提醒（W-14）/ })
    fireEvent.change(screen.getByLabelText(/关键词/), { target: { value: '实验室' } })
    await waitFor(() => {
      const last = listCalls().at(-1)!
      expect(last.url.searchParams.get('q')).toBe('实验室')
      expect(last.url.searchParams.has('cursor')).toBe(false)
    })
    expect(screen.getByRole('button', { name: /上一页/ })).toBeDisabled()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('窄屏默认折叠筛选表单，点击“筛选”展开且保留已启用条件', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          matches: query === '(max-width: 760px)',
          media: query,
          onchange: null,
          addListener: () => {},
          removeListener: () => {},
          addEventListener: () => {},
          removeEventListener: () => {},
          dispatchEvent: () => false,
        }) as unknown as MediaQueryList,
    )
    const user = userEvent.setup()
    const { listCalls } = installHistoryRoutes()
    renderWithApp(<HistoryListPage />, { path: '/history' })
    await screen.findByRole('link', { name: /查看运行 实验室预约系统（W-17）/ })

    const toggle = screen.getByRole('button', { name: /筛选/ })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('form', { name: '运行历史筛选表单' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/关键词/)).not.toBeInTheDocument()

    await user.click(toggle)
    expect(screen.getByRole('button', { name: /收起筛选/ })).toHaveAttribute('aria-expanded', 'true')
    fireEvent.change(screen.getByLabelText(/关键词/), { target: { value: '预约' } })
    await waitFor(() => {
      expect(listCalls().at(-1)!.url.searchParams.get('q')).toBe('预约')
    })
    expect(screen.getByText('已启用')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /收起筛选/ }))
    expect(screen.getByRole('button', { name: /筛选/ })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByLabelText(/关键词/)).not.toBeInTheDocument()
    expect(screen.getByText('已启用')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /筛选/ }))
    expect(screen.getByLabelText(/关键词/)).toHaveValue('预约')
  })
})
