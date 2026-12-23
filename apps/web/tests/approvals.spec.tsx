// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { describe, expect, it } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HistoryApprovalsTab, RunApprovalsTab } from '../src/features/approvals/ApprovalsPanel.js'
import {
  CSRF_TOKEN,
  findCalls,
  installFetchMock,
  jsonResponse,
  makeAgent,
  makeApproval,
  makeSnapshot,
  renderWithApp,
  sessionRoute,
} from './helpers.js'

const shellApproval = makeApproval({
  approvalId: 'A-1',
  kind: 'shell',
  runId: 'W-1',
  taskId: 'T2',
  agentId: 'A-exec',
  command: 'npm run typecheck',
  purpose: '检查最新修改的 TypeScript 类型',
})

const otherRunApproval = makeApproval({
  approvalId: 'A-2',
  kind: 'shell',
  runId: 'W-2',
  command: 'rm -rf /tmp/other-run',
})

const initApproval = makeApproval({
  approvalId: 'A-3',
  kind: 'init',
  runId: 'W-1',
  taskId: undefined,
  taskRevision: undefined,
  agentId: undefined,
  command: 'git init',
  cwd: '/home/you/projects/lab-booking',
  purpose: '初始化 Git 仓库以采集基线',
  timeoutSec: 60,
})

const snapshot = makeSnapshot({
  runId: 'W-1',
  approvals: [shellApproval, otherRunApproval, initApproval],
  agents: [makeAgent(), makeAgent({ agentId: 'A-exec', role: 'executor', name: '后端 Agent' })],
})

function installDecisionRoutes() {
  return installFetchMock([
    sessionRoute,
    {
      method: 'POST',
      path: /^\/api\/v1\/approvals\/[^/]+\/decisions$/,
      handler: ({ url, body }) => {
        const approvalId = url.pathname.split('/')[4] ?? ''
        const approval = [shellApproval, initApproval].find((a) => a.approvalId === approvalId) ?? shellApproval
        const payload = body as { decision?: string; reason?: string }
        return jsonResponse(
          {
            approval: {
              ...approval,
              state: payload.decision === 'deny' ? 'denied' : 'granted',
              decision: payload.decision,
              resolvedAt: '2026-12-23T10:21:00.000Z',
            },
            affectedApprovalIds: payload.decision === 'all_for_run' ? ['A-1', 'A-3'] : [],
          },
          200,
        )
      },
    },
  ])
}

describe('审批面板（Approvals）', () => {
  it('批准一次 / 拒绝 / 本次全部批准按队列提交；只提交当前 run 的有效请求；init 仅允许批准一次或拒绝', async () => {
    const user = userEvent.setup()
    const { calls } = installDecisionRoutes()
    renderWithApp(<RunApprovalsTab runId="W-1" snapshot={snapshot} />)

    // 当前 run 的 shell 审批与 init 审批可见；其他运行的请求不渲染为可操作卡片
    const shellCard = screen.getByRole('article', { name: /审批请求 A-1/ })
    const initCard = screen.getByRole('article', { name: /审批请求 A-3/ })
    expect(screen.queryByRole('article', { name: /审批请求 A-2/ })).toBeNull()
    expect(screen.getByText(/另有 1 项待审批不属于当前运行/)).toBeInTheDocument()

    // 命令全文、cwd、理由、发起者、超时均展示
    expect(within(shellCard).getByText('npm run typecheck')).toBeInTheDocument()
    expect(within(shellCard).getByText('/home/you/projects/lab-booking')).toBeInTheDocument()
    expect(within(shellCard).getByText(/检查最新修改的 TypeScript 类型/)).toBeInTheDocument()
    expect(within(shellCard).getByText(/后端 Agent/)).toBeInTheDocument()
    expect(within(shellCard).getByText('120 秒')).toBeInTheDocument()

    // init 审批：只有 拒绝 / 批准一次，没有“本次全部批准”
    expect(within(initCard).getByRole('button', { name: '拒绝审批 A-3' })).toBeInTheDocument()
    expect(within(initCard).getByRole('button', { name: '批准一次 A-3' })).toBeInTheDocument()
    expect(within(initCard).queryByRole('button', { name: /本次全部批准/ })).toBeNull()

    // 1) 批准一次
    await user.click(within(shellCard).getByRole('button', { name: '批准一次 A-1' }))
    await waitFor(() => {
      expect(findCalls(calls, 'POST', '/api/v1/approvals/A-1/decisions')).toHaveLength(1)
    })
    const approveCall = findCalls(calls, 'POST', '/api/v1/approvals/A-1/decisions')[0]!
    expect(approveCall.body).toEqual({ decision: 'once' })
    expect(approveCall.headers['x-csrf-token']).toBe(CSRF_TOKEN)
    expect(approveCall.headers['idempotency-key']).toMatch(/^[0-9a-f-]{16,}$/i)
    await waitFor(() => {
      expect(within(shellCard).getByRole('button', { name: '拒绝审批 A-1' })).toBeEnabled()
    })

    // 2) 拒绝
    await user.click(within(shellCard).getByRole('button', { name: '拒绝审批 A-1' }))
    await waitFor(() => {
      expect(findCalls(calls, 'POST', '/api/v1/approvals/A-1/decisions')).toHaveLength(2)
    })
    expect(findCalls(calls, 'POST', '/api/v1/approvals/A-1/decisions')[1]!.body).toEqual({ decision: 'deny' })
    await waitFor(() => {
      expect(within(shellCard).getByRole('button', { name: '拒绝审批 A-1' })).toBeEnabled()
    })

    // 3) 本次全部批准
    await user.click(within(shellCard).getByRole('button', { name: '本次全部批准 A-1' }))
    await waitFor(() => {
      expect(findCalls(calls, 'POST', '/api/v1/approvals/A-1/decisions')).toHaveLength(3)
    })
    expect(findCalls(calls, 'POST', '/api/v1/approvals/A-1/decisions')[2]!.body).toEqual({ decision: 'all_for_run' })

    // 每次用户操作使用新的幂等键
    const keys = findCalls(calls, 'POST', '/api/v1/approvals/A-1/decisions').map((call) => call.headers['idempotency-key'])
    expect(new Set(keys).size).toBe(3)
  })

  it('历史回放的审批记录只读：展示命令全文但不渲染任何批准/拒绝/复制按钮', () => {
    renderWithApp(<HistoryApprovalsTab snapshot={snapshot} />)
    expect(screen.getByText('npm run typecheck')).toBeInTheDocument()
    expect(screen.getByText('git init')).toBeInTheDocument()
    expect(screen.getAllByText(/只读回放/).length).toBeGreaterThan(0)
    expect(screen.getAllByText('只读记录').length).toBeGreaterThan(0)
    // 历史页不出现任何审批动作按钮（也不出现复制命令按钮，避免被误认为复用命令）
    expect(screen.queryAllByRole('button')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: /批准一次/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /拒绝/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /本次全部批准/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /复制命令/ })).toBeNull()
  })
})
