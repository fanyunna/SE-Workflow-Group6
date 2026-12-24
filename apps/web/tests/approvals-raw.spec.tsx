// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { describe, expect, it } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import type { ApprovalView, RunSnapshot } from '@se-workflow/contracts'
import { HistoryApprovalsTab, RunApprovalsTab } from '../src/features/approvals/ApprovalsPanel.js'
import {
  findCalls,
  installFetchMock,
  jsonResponse,
  makeApproval,
  makeSnapshot,
  renderWithApp,
  sessionRoute,
} from './helpers.js'

const RAW_SECRET_COMMAND = 'curl -H "Authorization: Bearer sk-live-secret-123" https://api.example.test/orders'
const REDACTED_SECRET_COMMAND = 'curl -H "Authorization: Bearer ***" https://api.example.test/orders'

const pendingRedacted = makeApproval({
  approvalId: 'AP-raw',
  runId: 'W-1',
  command: REDACTED_SECRET_COMMAND,
  purpose: '同步订单数据',
  state: 'pending',
})

const resolvedRedacted = makeApproval({
  approvalId: 'AP-done',
  runId: 'W-1',
  command: REDACTED_SECRET_COMMAND,
  purpose: '已执行的历史命令',
  state: 'consumed',
  decision: 'once',
  resolvedAt: '2026-12-23T10:22:00.000Z',
})

function baseSnapshot(overrides: Partial<RunSnapshot> = {}): RunSnapshot {
  return makeSnapshot({
    runId: 'W-1',
    approvals: [pendingRedacted, resolvedRedacted],
    ...overrides,
  })
}

function apiApprovals(overrides: ApprovalView[] = []): ApprovalView[] {
  return [
    { ...pendingRedacted, command: RAW_SECRET_COMMAND },
    // 已处理行即使（错误地）返回原文，前端也不得覆盖快照中的脱敏文本。
    { ...resolvedRedacted, command: RAW_SECRET_COMMAND },
    ...overrides,
  ]
}

describe('审批原文与历史脱敏（C）', () => {
  it('pending 审批：用 GET /approvals?runId= 返回的原始 command 覆盖快照中的脱敏命令，并可按队列操作', async () => {
    const { calls } = installFetchMock([
      sessionRoute,
      {
        method: 'GET',
        path: '/api/v1/approvals',
        handler: ({ url }) => {
          expect(url.searchParams.get('runId')).toBe('W-1')
          return jsonResponse({ items: apiApprovals() })
        },
      },
    ])
    renderWithApp(<RunApprovalsTab runId="W-1" snapshot={baseSnapshot()} />)

    // 待批命令显示 API 原文（含密钥），不再显示快照中的脱敏文本
    expect(await screen.findByText(RAW_SECRET_COMMAND)).toBeInTheDocument()
    const pendingCard = screen.getByRole('article', { name: /审批请求 AP-raw/ })
    expect(within(pendingCard).getByText(RAW_SECRET_COMMAND)).toBeInTheDocument()
    expect(within(pendingCard).queryByText(REDACTED_SECRET_COMMAND)).toBeNull()
    // 待批仍可操作
    expect(within(pendingCard).getByRole('button', { name: '批准一次 AP-raw' })).toBeInTheDocument()
    expect(within(pendingCard).getByRole('button', { name: '拒绝审批 AP-raw' })).toBeInTheDocument()
    // 已处理记录仍只显示快照脱敏文本，且无动作/复制按钮
    const resolvedCard = screen.getByRole('article', { name: /审批请求 AP-done/ })
    expect(within(resolvedCard).getByText(REDACTED_SECRET_COMMAND)).toBeInTheDocument()
    expect(within(resolvedCard).queryByText(RAW_SECRET_COMMAND)).toBeNull()
    expect(within(resolvedCard).queryByRole('button')).toBeNull()

    await waitFor(() => {
      expect(findCalls(calls, 'GET', '/api/v1/approvals').length).toBeGreaterThan(0)
    })
  })

  it('resolved/denied/stale 行不会被 API 原始命令覆盖；历史只读仅使用快照脱敏数据且不请求 /approvals、不渲染动作', async () => {
    const { calls } = installFetchMock([
      sessionRoute,
      {
        method: 'GET',
        path: '/api/v1/approvals',
        handler: () => jsonResponse({ items: apiApprovals() }),
      },
    ])
    const snapshot = baseSnapshot({
      approvals: [
        pendingRedacted,
        resolvedRedacted,
        makeApproval({
          approvalId: 'AP-denied',
          runId: 'W-1',
          command: 'rm -rf /tmp/lab-booking-cache',
          state: 'denied',
          decision: 'deny',
          resolvedAt: '2026-12-23T10:23:00.000Z',
        }),
      ],
    })
    // 历史只读：即使 API 返回 pending 原文，也不使用
    renderWithApp(<HistoryApprovalsTab runId="W-1" snapshot={snapshot} />)
    expect((await screen.findAllByText(REDACTED_SECRET_COMMAND)).length).toBe(2)
    expect(screen.queryByText(RAW_SECRET_COMMAND)).toBeNull()
    // 历史页不渲染任何按钮（批准/拒绝/复制/停止）
    expect(screen.queryAllByRole('button')).toHaveLength(0)
    expect(findCalls(calls, 'GET', '/api/v1/approvals')).toHaveLength(0)
    // 快照中 pending 的历史审批只读展示为“待审批”记录，不提供动作
    const deniedCard = screen.getByRole('article', { name: /审批请求 AP-denied/ })
    expect(within(deniedCard).getByText('rm -rf /tmp/lab-booking-cache')).toBeInTheDocument()
    // 被拒绝审批没有 commandId，也应在命令记录保留“未执行证据”（审批卡 + 命令记录共两处）
    expect(screen.getAllByText('rm -rf /tmp/lab-booking-cache').length).toBe(2)
    expect(screen.getByText('审批被拒绝，命令未执行')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /批准一次/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /复制命令/ })).toBeNull()
  })
})
