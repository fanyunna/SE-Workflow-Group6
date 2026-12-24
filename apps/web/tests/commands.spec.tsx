// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { describe, expect, it } from 'vitest'
import { act, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { RunApprovalsTab } from '../src/features/approvals/ApprovalsPanel.js'
import { HistoryApprovalsTab } from '../src/features/approvals/ApprovalsPanel.js'
import { CommandRecords } from '../src/features/commands/CommandRecords.js'
import {
  commandExitLabel,
  commandsFromApprovals,
  readSnapshotCommands,
  selectCommandRecords,
} from '../src/features/commands/commands.js'
import { buildStopCommandPath, useStopCommand } from '../src/transport/mutations.js'
import { createQueryClient } from '../src/transport/queries.js'
import { ApiError } from '../src/transport/api.js'
import {
  CSRF_TOKEN,
  findCalls,
  installFetchMock,
  jsonResponse,
  makeApproval,
  makeCommand,
  makeSnapshot,
  renderWithApp,
  sessionRoute,
} from './helpers.js'

describe('命令记录模型（commands）', () => {
  it('防御式读取 snapshot.commands；缺失/非法项被忽略；approvals 兜底仅取已结束命令', () => {
    const running = makeCommand({ commandId: 'CMD-R', state: 'running', approvalId: 'AP-R' })
    const snap = makeSnapshot({ commands: [running, { garbage: true } as never] })
    expect(readSnapshotCommands(snap)).toHaveLength(1)
    expect(readSnapshotCommands(snap)[0]).toMatchObject({ commandId: 'CMD-R', state: 'running' })
    expect(readSnapshotCommands(makeSnapshot({ commands: [] }))).toEqual([])

    const approvals = [
      makeApproval({ approvalId: 'AP-1', commandId: 'CMD-1', state: 'consumed', command: 'npm test', resolvedAt: '2026-12-23T10:20:00.000Z' }),
      makeApproval({ approvalId: 'AP-2', commandId: 'CMD-2', state: 'denied', command: 'rm -rf x' }),
      makeApproval({ approvalId: 'AP-3', commandId: 'CMD-3', state: 'stale', command: 'echo old' }),
      makeApproval({ approvalId: 'AP-4', commandId: 'CMD-4', state: 'pending', command: 'echo pending' }),
      makeApproval({ approvalId: 'AP-5', state: 'consumed', command: 'no command id' }),
    ]
    const fallback = commandsFromApprovals(approvals)
    expect(fallback.map((c) => c.commandId)).toEqual(['CMD-1', 'CMD-2', 'CMD-3'])
    expect(fallback[0]).toMatchObject({ state: 'exited' })
    expect(fallback[1]).toMatchObject({ state: 'cancelled' })
    expect(fallback[1]?.reason).toContain('审批被拒绝')
    expect(fallback[2]?.reason).toContain('审批已过期')

    // 快照有 commands 时优先，不与审批兜底重复
    const selected = selectCommandRecords(makeSnapshot({ commands: [running], approvals }), approvals)
    expect(selected).toHaveLength(1)
    expect(selected[0]).toMatchObject({ commandId: 'CMD-R', source: 'snapshot' })
    const fallbackSelected = selectCommandRecords(makeSnapshot({ commands: [], approvals }), approvals)
    expect(fallbackSelected).toHaveLength(3)
    expect(fallbackSelected.every((c) => c.source === 'approval')).toBe(true)
  })

  it('退出码标签：优先退出码，其次信号，缺失时明确未记录', () => {
    expect(commandExitLabel({ exitCode: 0, state: 'exited' })).toBe('退出码 0')
    expect(commandExitLabel({ exitCode: 2, state: 'failed' })).toBe('退出码 2')
    expect(commandExitLabel({ signal: 'SIGTERM', state: 'cancelled' })).toBe('信号 SIGTERM')
    expect(commandExitLabel({ state: 'running' })).toBe('退出码未记录')
  })
})

describe('停止命令（D）', () => {
  it('buildStopCommandPath 校验 runId 与 commandId；任一为空抛出 VALIDATION_ERROR 且不发起请求', async () => {
    expect(buildStopCommandPath('W-1', 'CMD-1')).toBe('/runs/W-1/commands/CMD-1/stop')
    expect(buildStopCommandPath(' W-1 ', 'CMD/1')).toBe('/runs/W-1/commands/CMD%2F1/stop')
    for (const [runId, commandId] of [
      ['', 'CMD-1'],
      ['W-1', ''],
      ['   ', 'CMD-1'],
      ['W-1', '   '],
    ] as const) {
      let caught: unknown
      try {
        buildStopCommandPath(runId, commandId)
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(ApiError)
      expect((caught as ApiError).code).toBe('VALIDATION_ERROR')
    }

    const { calls } = installFetchMock([sessionRoute])
    const client = createQueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
    const { result } = renderHook(() => useStopCommand('W-1'), { wrapper })
    await act(async () => {
      await expect(result.current.mutateAsync('   ')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    })
    expect(calls).toHaveLength(0)
  })

  it('运行页审批标签的命令记录区：展示运行中状态与“停止命令”按钮，点击 POST /runs/:r/commands/:c/stop（含 CSRF/幂等头）', async () => {
    const user = userEvent.setup()
    const running = makeCommand({
      commandId: 'CMD-R',
      command: 'npm run dev',
      state: 'running',
      exitCode: undefined,
      outputPreview: 'listening on :5173',
      outputTruncated: false,
    })
    const stopped = makeCommand({
      commandId: 'CMD-E',
      command: 'npm run typecheck',
      state: 'exited',
      exitCode: 0,
      outputPreview: 'tsc ok',
      outputTruncated: false,
    })
    const snapshot = makeSnapshot({ runId: 'W-1', commands: [running, stopped] })
    const { calls } = installFetchMock([
      sessionRoute,
      { method: 'GET', path: '/api/v1/approvals', handler: () => jsonResponse({ items: [] }) },
      {
        method: 'POST',
        path: '/api/v1/runs/W-1/commands/CMD-R/stop',
        handler: () => jsonResponse({ commandId: 'CMD-R', state: 'stopping' }, 202),
      },
    ])
    renderWithApp(<RunApprovalsTab runId="W-1" snapshot={snapshot} />)

    const card = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-command-id="CMD-R"]')
      expect(el).not.toBeNull()
      return el!
    })
    expect(within(card).getByText('运行中')).toBeInTheDocument()
    expect(within(card).getByText(/停止命令/)).toBeInTheDocument()
    const stopBtn = within(card).getByRole('button', { name: '停止命令 CMD-R' })
    expect(stopBtn).toBeEnabled()
    await user.click(stopBtn)
    await waitFor(() => {
      expect(findCalls(calls, 'POST', '/api/v1/runs/W-1/commands/CMD-R/stop')).toHaveLength(1)
    })
    const call = findCalls(calls, 'POST', '/api/v1/runs/W-1/commands/CMD-R/stop')[0]!
    expect(call.body).toEqual({})
    expect(call.headers['x-csrf-token']).toBe(CSRF_TOKEN)
    expect(call.headers['idempotency-key']).toBeTruthy()

    // 已结束命令没有停止按钮；输出摘要可折叠
    const exited = document.querySelector<HTMLElement>('[data-command-id="CMD-E"]')!
    expect(within(exited).queryByRole('button', { name: /停止命令/ })).toBeNull()
    expect(within(exited).getByText('退出码 0')).toBeInTheDocument()
    const summary = within(exited).getByText(/输出摘要/).closest('summary')
    expect(summary?.closest('details')).not.toHaveAttribute('open')
  })

  it('历史/只读命令记录：可查看状态与折叠输出，但不渲染停止/复制按钮', () => {
    const snapshot = makeSnapshot({
      runId: 'W-1',
      status: 'cancelled',
      readOnly: true,
      approvals: [],
      commands: [
        makeCommand({
          commandId: 'CMD-H',
          command: 'npm run test',
          state: 'timed_out',
          exitCode: undefined,
          signal: 'SIGKILL',
          outputPreview: 'timeout after 120s',
          outputTruncated: true,
        }),
      ],
    })
    renderWithApp(<HistoryApprovalsTab snapshot={snapshot} />)
    const card = document.querySelector<HTMLElement>('[data-command-id="CMD-H"]')
    expect(card).not.toBeNull()
    expect(within(card!).getByText('已超时')).toBeInTheDocument()
    expect(within(card!).getByText('信号 SIGKILL')).toBeInTheDocument()
    // 折叠摘要标签与截断说明都提示“已截断”
    expect(within(card!).getAllByText(/已截断/).length).toBeGreaterThanOrEqual(1)
    expect(screen.queryByRole('button', { name: /停止命令/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /复制命令/ })).toBeNull()
    expect(screen.queryAllByRole('button')).toHaveLength(0)
  })

  it('CommandRecords：运行中命令可注入停止回调；只读时不显示停止按钮', async () => {
    const user = userEvent.setup()
    const { calls } = installFetchMock([
      sessionRoute,
      {
        method: 'POST',
        path: '/api/v1/runs/W-1/commands/CMD-R/stop',
        handler: () => jsonResponse({ commandId: 'CMD-R', state: 'stopping' }, 202),
      },
    ])
    const commands = [{ ...makeCommand({ commandId: 'CMD-R', state: 'running', exitCode: undefined }), source: 'snapshot' as const }]
    const { unmount } = renderWithApp(<CommandRecords runId="W-1" commands={commands} allowStop />)
    await user.click(screen.getByRole('button', { name: '停止命令 CMD-R' }))
    await waitFor(() => {
      expect(findCalls(calls, 'POST', '/api/v1/runs/W-1/commands/CMD-R/stop')).toHaveLength(1)
    })
    unmount()
    renderWithApp(<CommandRecords runId="W-1" commands={commands} readOnly allowStop />)
    expect(screen.queryByRole('button', { name: /停止命令/ })).toBeNull()
  })
})
