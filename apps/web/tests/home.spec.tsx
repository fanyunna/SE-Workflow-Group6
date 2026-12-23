// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { describe, expect, it } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { RunListItem, WorkspaceView } from '@se-workflow/contracts'
import { HomePage } from '../src/features/workspaces/HomePage.js'
import {
  CSRF_TOKEN,
  findCalls,
  installFetchMock,
  jsonResponse,
  makeApproval,
  renderWithApp,
  sessionRoute,
} from './helpers.js'

const workspace: WorkspaceView = {
  workspaceId: 'ws-1',
  name: 'lab-booking',
  realRoot: '/home/you/projects/lab-booking',
  gitState: 'ready',
  gitReady: true,
  head: 'abc1234567890',
  dirty: false,
  createdAt: '2026-12-20T08:00:00.000Z',
  updatedAt: '2026-12-20T08:00:00.000Z',
}

const noGitWorkspace: WorkspaceView = {
  workspaceId: 'ws-2',
  name: 'no-git-app',
  realRoot: '/home/you/projects/no-git-app',
  gitState: 'not_repo',
  gitReady: false,
  head: null,
  dirty: false,
  createdAt: '2026-12-21T08:00:00.000Z',
  updatedAt: '2026-12-21T08:00:00.000Z',
}

const activeRun: RunListItem = {
  runId: 'W-1',
  title: '实验室预约系统',
  workspaceId: 'ws-1',
  workspaceLabel: 'lab-booking',
  status: 'waiting',
  phase: 'propose',
  startedAt: '2026-12-23T10:00:00.000Z',
  endedAt: null,
  elapsedMs: 2_760_000,
  activeMs: 1_800_000,
  stopReason: null,
  lastSeq: 8,
}

const initApproval = makeApproval({
  approvalId: 'AP-init',
  kind: 'init',
  runId: undefined,
  workspaceId: 'ws-1',
  agentId: undefined,
  taskId: undefined,
  taskRevision: undefined,
  command: 'git init',
  cwd: '/home/you/projects/lab-booking',
  purpose: '初始化 Git 仓库以采集基线',
  timeoutSec: 60,
})

const runApproval = makeApproval({
  approvalId: 'AP-run',
  kind: 'shell',
  runId: 'W-1',
  command: 'npm run typecheck',
})

describe('工作台（HomePage）', () => {
  it('有活动运行时：展示运行卡片与全局待办，新建入口禁用并解释全局互斥；解绑工作区需确认并提交', async () => {
    const user = userEvent.setup()
    const { calls } = installFetchMock([
      sessionRoute,
      { method: 'GET', path: '/api/v1/runs/active', handler: () => jsonResponse({ active: activeRun }) },
      { method: 'GET', path: '/api/v1/workspaces', handler: () => jsonResponse({ items: [workspace, noGitWorkspace] }) },
      {
        method: 'GET',
        path: '/api/v1/approvals',
        handler: ({ url }) =>
          jsonResponse({ items: url.searchParams.get('state') === 'pending' ? [initApproval, runApproval] : [] }),
      },
      {
        method: 'POST',
        path: '/api/v1/workspaces/ws-1/unbind',
        handler: () => jsonResponse({ requestId: 'req-test', workspace: { ...workspace, unboundAt: '2026-12-23T10:30:00.000Z' } }),
      },
      {
        method: 'POST',
        path: '/api/v1/workspaces/ws-2/init-requests',
        handler: () => jsonResponse({ requestId: 'req-test', approvalId: 'AP-init-2', workspaceId: 'ws-2', state: 'pending' }, 201),
      },
    ])
    renderWithApp(<HomePage />, { path: '/' })

    // 活动运行卡片：标题、状态、阶段、继续/回放入口
    expect(await screen.findByRole('heading', { level: 2, name: '实验室预约系统' })).toBeInTheDocument()
    expect(screen.getByText('当前活动运行')).toBeInTheDocument()
    expect(screen.getByText('等待用户')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /继续运行/ })).toHaveAttribute('href', '/runs/W-1')
    expect(screen.getByRole('link', { name: /只读回放/ })).toHaveAttribute('href', '/history/W-1')

    // 全局唯一运行：新建表单不渲染，给出解释与入口
    expect(screen.getByText('已占用运行名额')).toBeInTheDocument()
    expect(screen.getByText(/已有一个活动运行/)).toBeInTheDocument()
    expect(screen.queryByLabelText('需求想法')).toBeNull()
    expect(screen.queryByRole('button', { name: /创建并开始运行/ })).toBeNull()

    // 工作区列表与解绑入口
    expect((await screen.findAllByText('/home/you/projects/lab-booking')).length).toBeGreaterThan(0)
    expect(screen.getByText('Git 已就绪')).toBeInTheDocument()
    // 默认选中第一个 Git 就绪工作区；已有活动运行时“用于新建/已选择”按钮全部禁用
    for (const button of screen.getAllByRole('button', { name: /已选择|用于新建/ })) {
      expect(button).toBeDisabled()
    }
    // Git 未初始化的工作区：可请求一次 Git 初始化审批（创建 init approval，不直接执行命令）
    expect(screen.getByText('Git 未初始化')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '为工作区 no-git-app 请求 Git 初始化审批' }))
    await waitFor(() => {
      expect(findCalls(calls, 'POST', '/api/v1/workspaces/ws-2/init-requests')).toHaveLength(1)
    })
    const initCall = findCalls(calls, 'POST', '/api/v1/workspaces/ws-2/init-requests')[0]!
    expect(initCall.headers['x-csrf-token']).toBe(CSRF_TOKEN)
    expect(initCall.headers['idempotency-key']).toBeTruthy()

    // 全局待办：无 runId 的 init 审批可批准/拒绝；运行内待批只给“前往当前运行处理”入口
    const initCard = await screen.findByRole('article', { name: /审批请求 AP-init/ })
    expect(within(initCard).getByRole('button', { name: '批准一次 AP-init' })).toBeInTheDocument()
    expect(within(initCard).getByRole('button', { name: '拒绝审批 AP-init' })).toBeInTheDocument()
    expect(within(initCard).queryByRole('button', { name: /本次全部批准/ })).toBeNull()
    expect(screen.queryByRole('article', { name: /审批请求 AP-run/ })).toBeNull()
    expect(screen.getByText('运行内待批')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /前往当前运行处理/ })).toHaveAttribute('href', '/runs/W-1')

    // 解绑：二次确认 → POST /workspaces/:id/unbind（带 CSRF 与幂等键）
    await user.click(screen.getByRole('button', { name: '解绑工作区 lab-booking' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('解绑工作区「lab-booking」？')
    await user.click(within(dialog).getByRole('button', { name: '确认解绑' }))
    await waitFor(() => {
      expect(findCalls(calls, 'POST', '/api/v1/workspaces/ws-1/unbind')).toHaveLength(1)
    })
    const unbindCall = findCalls(calls, 'POST', '/api/v1/workspaces/ws-1/unbind')[0]!
    expect(unbindCall.headers['x-csrf-token']).toBe(CSRF_TOKEN)
    expect(unbindCall.headers['idempotency-key']).toBeTruthy()
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
  })

  it('无活动运行时可新建：选工作区、填想法、默认 maxRounds=3；提交 POST /runs 后跳转 /runs/:runId', async () => {
    const user = userEvent.setup()
    const { calls } = installFetchMock([
      sessionRoute,
      { method: 'GET', path: '/api/v1/runs/active', handler: () => jsonResponse({ active: null }) },
      { method: 'GET', path: '/api/v1/workspaces', handler: () => jsonResponse({ items: [workspace] }) },
      { method: 'GET', path: '/api/v1/approvals', handler: () => jsonResponse({ items: [] }) },
      { method: 'GET', path: '/api/v1/providers', handler: () => jsonResponse({ items: [] }) },
      { method: 'GET', path: '/api/v1/models', handler: () => jsonResponse({ items: [] }) },
      {
        method: 'POST',
        path: '/api/v1/runs',
        handler: () =>
          jsonResponse(
            { runId: 'W-99', title: '图书借阅提醒', status: 'active', phase: 'preflight', version: 1 },
            201,
          ),
      },
    ])
    renderWithApp(<HomePage />, { path: '/' })

    // 空态说明 + 新建表单
    expect(await screen.findByText('当前没有活动运行')).toBeInTheDocument()
    const idea = (await screen.findByLabelText('需求想法')) as HTMLTextAreaElement
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: '工作区' })).toHaveValue('ws-1')
    })
    expect(screen.getByLabelText('最大讨论轮次')).toHaveValue(3)

    // 必填校验：空想法不提交
    await user.click(screen.getByRole('button', { name: /创建并开始运行/ }))
    expect(await screen.findByText('请填写需求想法后再创建运行。')).toBeInTheDocument()
    expect(findCalls(calls, 'POST', '/api/v1/runs')).toHaveLength(0)

    fireEvent.change(idea, { target: { value: '做一个图书借阅提醒工具，到期前一天提醒借阅人。' } })
    await user.click(screen.getByRole('button', { name: /创建并开始运行/ }))
    await waitFor(() => {
      expect(findCalls(calls, 'POST', '/api/v1/runs')).toHaveLength(1)
    })
    const createCall = findCalls(calls, 'POST', '/api/v1/runs')[0]!
    expect(createCall.body).toEqual({
      workspaceId: 'ws-1',
      idea: '做一个图书借阅提醒工具，到期前一天提醒借阅人。',
      maxRounds: 3,
    })
    expect(createCall.headers['x-csrf-token']).toBe(CSRF_TOKEN)
    expect(createCall.headers['idempotency-key']).toBeTruthy()
    await waitFor(() => {
      expect(window.location.pathname).toBe('/runs/W-99')
    })
  })
})
