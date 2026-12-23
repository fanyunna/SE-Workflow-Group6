// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { describe, expect, it } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { NodeDetailView, RunSnapshot, TimelineResponse } from '@se-workflow/contracts'
import { HistoryDetailPage } from '../src/features/history/HistoryDetailPage.js'
import {
  installFetchMock,
  jsonResponse,
  makeAgent,
  makeApproval,
  makeInteraction,
  makeNode,
  makeSnapshot,
  renderWithApp,
  sessionRoute,
} from './helpers.js'

const host = makeAgent({ agentId: 'A-host', role: 'host', name: '主持人' })

const n1 = makeNode({ nodeId: 'N-1', kind: 'clarify', title: '需求澄清', status: 'done', attemptId: 'A-1', attemptNo: 1 })
const n2 = makeNode({
  nodeId: 'N-2',
  kind: 'proposal',
  title: '方案选择',
  status: 'done',
  attemptId: 'A-2',
  attemptNo: 2,
  role: 'host',
  agentId: 'A-host',
})
const n3 = makeNode({ nodeId: 'N-3', kind: 'requirements', title: '需求规格', status: 'done', attemptId: 'A-3', attemptNo: 1 })

const pendingApproval = makeApproval({
  approvalId: 'AP-9',
  runId: 'W-17',
  taskId: 'T2',
  agentId: 'A-exec',
  command: 'npm run build',
  purpose: '验证构建是否通过',
  state: 'pending',
  createdAt: '2026-12-21T06:30:00.000Z',
})

const resolvedProposal = makeInteraction({
  interactionId: 'I-prop',
  kind: 'proposal',
  state: 'resolved',
  version: 2,
  openedSeq: 3,
  answer: { action: 'select', proposalId: 'P1' },
  canAnswer: false,
})

const baseHistory = {
  runId: 'W-17',
  title: '实验室预约系统',
  workspaceId: 'ws-1',
  workspaceLabel: 'lab-booking',
  status: 'cancelled' as const,
  phase: 'propose' as const,
  readOnly: true,
  lastSeq: 8,
  stopReason: '用户取消：需要先明确设备管理范围',
  startedAt: '2026-12-21T06:10:00.000Z',
  endedAt: '2026-12-21T06:23:00.000Z',
  elapsedMs: 780_000,
  agents: [host],
  approvals: [pendingApproval],
  interactions: [resolvedProposal],
}

const snapshotAt5: RunSnapshot = makeSnapshot({
  ...baseHistory,
  asOfSeq: 5,
  nodes: [n1, n2],
})

const snapshotAt8: RunSnapshot = makeSnapshot({
  ...baseHistory,
  asOfSeq: 8,
  nodes: [n1, n2, n3],
})

const timeline: TimelineResponse = {
  items: [
    {
      seq: 2,
      kind: 'run.created',
      family: 'run',
      at: '2026-12-21T06:10:00.000Z',
      summary: '创建运行：实验室预约系统',
      payload: {},
    },
    {
      seq: 5,
      kind: 'message.completed',
      family: 'message',
      at: '2026-12-21T06:18:00.000Z',
      nodeId: 'N-2',
      agentId: 'A-host',
      summary: '主持人发言：请查看两种预约方案',
      payload: {},
    },
    {
      seq: 8,
      kind: 'artifact.published',
      family: 'artifact',
      at: '2026-12-21T06:23:00.000Z',
      nodeId: 'N-3',
      summary: '发布需求规格 requirements-v1',
      payload: {},
    },
  ],
  nextAfterSeq: 8,
  hasMore: false,
  asOfSeq: 8,
}

function nodeDetailFor(nodeId: string, atSeq: string | null): NodeDetailView {
  if (nodeId === 'N-2') {
    return {
      runId: 'W-17',
      asOfSeq: Number(atSeq ?? 8),
      readOnly: true,
      node: n2,
      attempts: [
        { attemptId: 'A-1', attemptNo: 1, status: 'done', startedAt: '2026-12-21T06:12:00.000Z', role: 'host', agentId: 'A-host' },
        { attemptId: 'A-2', attemptNo: 2, status: 'done', startedAt: '2026-12-21T06:16:00.000Z', role: 'host', agentId: 'A-host' },
      ],
      attemptId: 'A-2',
      messages: [
        {
          messageId: 'M-1',
          sessionId: 'S-1',
          agentId: 'A-host',
          role: 'host',
          speakerName: '主持人',
          kind: 'speech',
          visibility: 'public',
          ordinal: 1,
          complete: true,
          content: '我整理了两种预约方式，请查看方案卡片。',
          seq: 6,
          at: '2026-12-21T06:18:00.000Z',
          nodeId: 'N-2',
        },
      ],
      tools: [
        {
          toolCallId: 'TC-1',
          callId: 'C-1',
          agentId: 'A-host',
          sessionId: 'S-1',
          name: 'present_proposals',
          status: 'ok',
          argumentsSummary: 'items=2',
          resultPreview: '已发布 2 个方案',
          requestedSeq: 7,
          finishedSeq: 7,
          createdAt: '2026-12-21T06:18:00.000Z',
        },
      ],
      interactions: [resolvedProposal],
      approvals: [pendingApproval],
      artifacts: [],
      reviews: [],
    }
  }
  return {
    runId: 'W-17',
    asOfSeq: Number(atSeq ?? 8),
    readOnly: true,
    node: n3,
    attempts: [{ attemptId: 'A-3', attemptNo: 1, status: 'done', startedAt: '2026-12-21T06:21:00.000Z' }],
    attemptId: 'A-3',
    messages: [
      {
        messageId: 'M-2',
        sessionId: 'S-2',
        agentId: 'A-host',
        role: 'host',
        speakerName: '主持人',
        kind: 'speech',
        visibility: 'public',
        ordinal: 1,
        complete: true,
        content: '需求规格 v1 已发布，等待审查。',
        seq: 8,
        at: '2026-12-21T06:23:00.000Z',
        nodeId: 'N-3',
      },
    ],
    tools: [],
    interactions: [],
    approvals: [],
    artifacts: [],
    reviews: [],
  }
}

function installHistoryDetailRoutes() {
  return installFetchMock([
    sessionRoute,
    { method: 'GET', path: '/api/v1/runs/active', handler: () => jsonResponse({ active: null }) },
    { method: 'GET', path: '/api/v1/runs/W-17/history/timeline', handler: () => jsonResponse(timeline) },
    {
      method: 'GET',
      path: '/api/v1/runs/W-17/history',
      handler: ({ url }) => jsonResponse(url.searchParams.get('atSeq') === '8' ? snapshotAt8 : snapshotAt5),
    },
    {
      method: 'GET',
      path: '/api/v1/runs/W-17/nodes/N-2',
      handler: ({ url }) => jsonResponse(nodeDetailFor('N-2', url.searchParams.get('atSeq'))),
    },
    {
      method: 'GET',
      path: '/api/v1/runs/W-17/nodes/N-3',
      handler: ({ url }) => jsonResponse(nodeDetailFor('N-3', url.searchParams.get('atSeq'))),
    },
  ])
}

const FORBIDDEN_ACTION = /批准一次|拒绝审批|本次全部批准|恢复运行|取消运行|提交回答|全部忽略并继续|确认选择|提交裁决|提交并|选择此方案|复制命令/

describe('历史详情只读回放（HistoryDetailPage）', () => {
  it('只读展示：无审批/回答/恢复等动作按钮；事件节点与 atSeq 驱动历史查询；点击事件写入 URL 并重新查询', async () => {
    const user = userEvent.setup()
    const { calls } = installHistoryDetailRoutes()
    renderWithApp(<HistoryDetailPage runId="W-17" />, { path: '/history/W-17?atSeq=5' })

    // 只读回放标识 + 快照/节点渲染：标题、当前节点详情、消息 Markdown
    await screen.findByRole('heading', { level: 2, name: '方案选择' })
    expect((await screen.findAllByText('只读回放')).length).toBeGreaterThan(0)
    expect((await screen.findAllByText('截至事件 #5')).length).toBeGreaterThan(0)
    expect(await screen.findByText(/我整理了两种预约方式/)).toBeInTheDocument()
    // 已解决表单只读摘要（不渲染选择/反馈按钮）
    expect((await screen.findAllByText('已选择方案：按设备预约')).length).toBeGreaterThan(0)

    // 初始查询：history?atSeq=5；timeline throughSeq=lastSeq(8)；节点详情带 atSeq=5 与 attemptId
    await waitFor(() => {
      expect(
        calls.some(
          (call) => call.url.pathname === '/api/v1/runs/W-17/history' && call.url.searchParams.get('atSeq') === '5',
        ),
      ).toBe(true)
      const timelineCall = calls.find((call) => call.url.pathname === '/api/v1/runs/W-17/history/timeline')
      expect(timelineCall).toBeTruthy()
      expect(timelineCall!.url.searchParams.get('throughSeq')).toBe('8')
      expect(timelineCall!.url.searchParams.has('afterSeq')).toBe(false)
      const nodeCall = calls.find((call) => call.url.pathname === '/api/v1/runs/W-17/nodes/N-2')
      expect(nodeCall).toBeTruthy()
      expect(nodeCall!.url.searchParams.get('atSeq')).toBe('5')
      expect(nodeCall!.url.searchParams.get('attemptId')).toBe('A-2')
    })

    // 历史页不存在任何批准/回答/恢复/取消/重试/复用命令类按钮
    const forbiddenAtStart = screen
      .queryAllByRole('button')
      .filter((button) => FORBIDDEN_ACTION.test(`${button.getAttribute('aria-label') ?? ''} ${button.textContent ?? ''}`))
    expect(forbiddenAtStart).toHaveLength(0)

    // 审批标签：命令只读展示，不提供批准/拒绝/复制按钮
    await user.click(screen.getByRole('tab', { name: /审批/ }))
    expect(await screen.findByText('npm run build')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /批准一次/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /拒绝/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /复制命令/ })).toBeNull()
    expect(screen.getAllByText('只读记录').length).toBeGreaterThan(0)

    // 点击时间线事件 #8：atSeq 写入 URL，重新查询 history/nodes 的 atSeq=8 版本，并选中对应节点
    const entry8 = document.querySelector<HTMLButtonElement>('button.hevent[data-seq="8"]')
    expect(entry8).not.toBeNull()
    await user.click(entry8!)
    await waitFor(() => {
      expect(window.location.search).toBe('?atSeq=8')
    })
    await waitFor(() => {
      expect(
        calls.some(
          (call) => call.url.pathname === '/api/v1/runs/W-17/history' && call.url.searchParams.get('atSeq') === '8',
        ),
      ).toBe(true)
      const nodeCall = calls.find((call) => call.url.pathname === '/api/v1/runs/W-17/nodes/N-3')
      expect(nodeCall).toBeTruthy()
      expect(nodeCall!.url.searchParams.get('atSeq')).toBe('8')
    })
    await screen.findByRole('heading', { level: 2, name: '需求规格' })
    expect((await screen.findAllByText('截至事件 #8')).length).toBeGreaterThan(0)

    // 切换 asOfSeq 后仍无任何动作按钮
    const forbiddenAfter = screen
      .queryAllByRole('button')
      .filter((button) => FORBIDDEN_ACTION.test(`${button.getAttribute('aria-label') ?? ''} ${button.textContent ?? ''}`))
    expect(forbiddenAfter).toHaveLength(0)
  })
})
