// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type {
  NodeDetailView,
  RunListItem,
  RunSnapshot,
  RunStatus,
  TaskMessageView,
  TaskView,
} from '@se-workflow/contracts'
import { RunPage } from '../src/features/runs/RunPage.js'
import {
  CSRF_TOKEN,
  createFakeEventSource,
  findCalls,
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
const executor = makeAgent({ agentId: 'A-exec', role: 'executor', name: '后端 Agent' })

const n1 = makeNode({ nodeId: 'N-1', kind: 'clarify', title: '需求澄清', status: 'done', attemptId: 'A-1', attemptNo: 1 })
const n2 = makeNode({
  nodeId: 'N-2',
  kind: 'proposal',
  title: '方案选择',
  status: 'running',
  attemptId: 'A-2',
  attemptNo: 2,
  role: 'host',
  agentId: 'A-host',
})
const n3 = makeNode({
  nodeId: 'N-3',
  kind: 'task',
  title: 'T2 · 服务接口',
  status: 'running',
  attemptId: 'A-3',
  attemptNo: 1,
  role: 'executor',
  agentId: 'A-exec',
  taskId: 'T2',
})

const task: TaskView = {
  taskId: 'T2',
  revision: 2,
  title: '服务接口',
  objective: '实现审批接口，仅修改服务目录。',
  requirements: ['支持批准与拒绝'],
  designRefs: ['DES-07'],
  dependencies: [],
  ownerAgentId: 'A-exec',
  readPaths: ['src/server/**'],
  writePaths: ['src/server/**'],
  handoff: '',
  acceptanceNotes: '',
  priority: 50,
  status: 'waiting_approval',
  nodeId: 'N-3',
}

const taskMessage: TaskMessageView = {
  messageId: 'TM-1',
  runId: 'W-1',
  taskId: 'T2',
  taskRevision: 2,
  from: 'orchestrator',
  to: 'A-exec',
  kind: 'assign',
  requiresReply: true,
  body: '请实现审批接口，仅修改服务目录。',
  refs: ['src/server/booking.ts'],
  inboxSeq: 1,
  createdAt: '2026-12-23T10:10:00.000Z',
}

const pendingApproval = makeApproval({
  approvalId: 'AP-1',
  runId: 'W-1',
  taskId: 'T2',
  taskRevision: 2,
  agentId: 'A-exec',
  command: 'npm run typecheck',
  cwd: '/home/you/projects/lab-booking',
  purpose: '检查最新修改的 TypeScript 类型',
})

const proposalInteraction = makeInteraction({
  interactionId: 'I-prop',
  kind: 'proposal',
  version: 2,
})

function baseSnapshot(overrides: Partial<RunSnapshot> = {}): RunSnapshot {
  return makeSnapshot({
    runId: 'W-1',
    title: '实验室预约系统',
    status: 'waiting',
    phase: 'propose',
    version: 2,
    lastSeq: 8,
    asOfSeq: 8,
    nodes: [n1, n2, n3],
    tasks: [task],
    approvals: [pendingApproval],
    interactions: [proposalInteraction],
    agents: [host, executor],
    modelRef: { providerId: 'deepseek', modelId: 'deepseek-chat', effort: 'high' },
    ...overrides,
  })
}

function detailFor(nodeId: string): NodeDetailView {
  if (nodeId === 'N-2') {
    return {
      runId: 'W-1',
      asOfSeq: 8,
      readOnly: false,
      node: n2,
      attempts: [
        { attemptId: 'A-1', attemptNo: 1, status: 'done', startedAt: '2026-12-23T10:00:00.000Z', role: 'host', agentId: 'A-host' },
        { attemptId: 'A-2', attemptNo: 2, status: 'running', startedAt: '2026-12-23T10:04:00.000Z', role: 'host', agentId: 'A-host' },
      ],
      attemptId: 'A-2',
      messages: [
        {
          messageId: 'M-1',
          sessionId: 'S-host',
          agentId: 'A-host',
          role: 'host',
          speakerName: '主持人',
          kind: 'speech',
          visibility: 'public',
          ordinal: 1,
          complete: true,
          content: '我把预约方式归纳为两种，请查看方案卡片。',
          seq: 6,
          at: '2026-12-23T10:05:00.000Z',
          nodeId: 'N-2',
        },
      ],
      tools: [
        {
          toolCallId: 'TC-1',
          callId: 'C-1',
          agentId: 'A-host',
          sessionId: 'S-host',
          name: 'present_proposals',
          status: 'ok',
          argumentsSummary: 'items=2',
          resultPreview: '已发布 2 个方案',
          requestedSeq: 7,
          finishedSeq: 7,
          createdAt: '2026-12-23T10:05:00.000Z',
        },
      ],
      interactions: [proposalInteraction],
      approvals: [],
      artifacts: [],
      reviews: [],
    }
  }
  if (nodeId === 'N-3') {
    return {
      runId: 'W-1',
      asOfSeq: 8,
      readOnly: false,
      node: n3,
      attempts: [{ attemptId: 'A-3', attemptNo: 1, status: 'running', startedAt: '2026-12-23T10:09:00.000Z' }],
      attemptId: 'A-3',
      messages: [],
      tools: [],
      interactions: [],
      approvals: [pendingApproval],
      artifacts: [],
      reviews: [],
    }
  }
  return {
    runId: 'W-1',
    asOfSeq: 8,
    readOnly: false,
    node: n1,
    attempts: [{ attemptId: 'A-1', attemptNo: 1, status: 'done', startedAt: '2026-12-23T10:00:00.000Z' }],
    attemptId: 'A-1',
    messages: [],
    tools: [],
    interactions: [],
    approvals: [],
    artifacts: [],
    reviews: [],
  }
}

function activeItem(status: RunStatus): RunListItem {
  return {
    runId: 'W-1',
    title: '实验室预约系统',
    workspaceId: 'ws-1',
    workspaceLabel: 'lab-booking',
    status,
    phase: 'propose',
    startedAt: '2026-12-23T10:00:00.000Z',
    endedAt: null,
    elapsedMs: 2_760_000,
    activeMs: 1_800_000,
    stopReason: null,
    lastSeq: 8,
  }
}

function installRunRoutes(getSnapshot: () => RunSnapshot, getActive: () => RunListItem) {
  const mock = installFetchMock([
    sessionRoute,
    { method: 'GET', path: '/api/v1/runs/active', handler: () => jsonResponse({ active: getActive() }) },
    { method: 'GET', path: '/api/v1/runs/W-1', handler: () => jsonResponse(getSnapshot()) },
    { method: 'GET', path: '/api/v1/runs/W-1/nodes/N-2', handler: () => jsonResponse(detailFor('N-2')) },
    { method: 'GET', path: '/api/v1/runs/W-1/nodes/N-3', handler: () => jsonResponse(detailFor('N-3')) },
    { method: 'GET', path: '/api/v1/runs/W-1/nodes/N-1', handler: () => jsonResponse(detailFor('N-1')) },
    { method: 'GET', path: '/api/v1/runs/W-1/tasks', handler: () => jsonResponse({ items: [task] }) },
    { method: 'GET', path: '/api/v1/runs/W-1/tasks/T2/messages', handler: () => jsonResponse({ items: [taskMessage] }) },
    {
      method: 'GET',
      path: '/api/v1/runs/W-1/proposals',
      handler: () =>
        jsonResponse({
          batches: [
            {
              batchNo: 1,
              state: 'open',
              items: [
                {
                  proposalId: 'P1',
                  title: '按设备预约',
                  content: '## 按设备预约\n\n学生查看每台设备的可用日历，自选时段后提交申请。',
                },
                {
                  proposalId: 'P2',
                  title: '课程优先排期',
                  content: '## 课程优先排期\n\n老师先锁定教学时段，学生再申请剩余时间。',
                },
              ],
            },
          ],
        }),
    },
  ])
  return mock
}

describe('运行页（RunPage）：快照/节点渲染、待办与 SSE', () => {
  it('渲染顶栏状态/待办、节点状态与审批等待、任务父子消息；选中节点不产生通用聊天输入框；SSE 按 lastSeq 建连', async () => {
    const user = userEvent.setup()
    const snapshot = baseSnapshot()
    const { calls } = installRunRoutes(
      () => snapshot,
      () => activeItem('waiting'),
    )
    const fakeEs = createFakeEventSource()
    vi.stubGlobal('EventSource', fakeEs.Impl)

    renderWithApp(<RunPage runId="W-1" />, { path: '/runs/W-1' })

    // 顶栏：标题、状态文字、待办数、审批模式、暂停/取消入口
    await screen.findByRole('heading', { level: 1, name: '实验室预约系统' })
    expect(await screen.findByText('等待用户')).toBeInTheDocument()
    expect(await screen.findByText('待办 2')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /审批模式：逐条审批/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '暂停运行' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '取消运行' })).toBeInTheDocument()

    // 画布节点：状态图标+文字、尝试次数、角色、任务修订、轮次、审批等待；默认选中最后进行中的任务节点
    const taskNode = document.querySelector<HTMLElement>('.flow-node[data-node-id="N-3"]')
    expect(taskNode).not.toBeNull()
    expect(taskNode).toHaveAttribute('aria-pressed', 'true')
    expect(taskNode!.textContent).toContain('进行中')
    expect(taskNode!.textContent).toContain('执行者')
    expect(taskNode!.textContent).toContain('尝试 1')
    expect(taskNode!.textContent).toContain('任务修订 v2')
    expect(taskNode!.textContent).toContain('等待审批')
    const proposalNode = document.querySelector<HTMLElement>('.flow-node[data-node-id="N-2"]')
    expect(proposalNode).not.toBeNull()
    expect(proposalNode).toHaveAttribute('aria-pressed', 'false')
    expect(proposalNode!.textContent).toContain('尝试 2')
    expect(proposalNode!.textContent).toContain('主持人')
    const clarifyNode = document.querySelector<HTMLElement>('.flow-node[data-node-id="N-1"]')
    expect(clarifyNode!.textContent).toContain('已完成')

    // 任务节点详情：父子往返消息（只读展示）
    await screen.findByRole('heading', { level: 2, name: 'T2 · 服务接口' })
    expect(await screen.findByText('父子往返消息')).toBeInTheDocument()
    expect(await screen.findByText('请实现审批接口，仅修改服务目录。')).toBeInTheDocument()
    expect(screen.getByText(/需要回复/)).toBeInTheDocument()

    // 待办表单：open 的 proposal 表单渲染在底部 Dock；完整方案正文来自 /proposals
    expect(await screen.findByText('学生查看每台设备的可用日历，自选时段后提交申请。')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '选择此方案：按设备预约' })).toBeInTheDocument()

    // 讨论/任务对话区域没有通用聊天输入框（仅待办表单里有输入控件）
    const taskPanel = document.getElementById('node-detail-W-1-panel-chat')
    expect(taskPanel).not.toBeNull()
    expect(within(taskPanel!).queryByRole('textbox')).toBeNull()

    // 点击方案节点：选中并加载其对话；工具行折叠显示操作/目标/状态
    // 注：jsdom 无布局，React Flow 节点保持未测量态（pointer-events:none），用 fireEvent 触发点击。
    fireEvent.click(proposalNode!)
    await screen.findByRole('heading', { level: 2, name: '方案选择' })
    expect(await screen.findByText(/我把预约方式归纳为两种/)).toBeInTheDocument()
    expect(await screen.findByText('提交方案')).toBeInTheDocument()
    // 工具行摘要与展开详情各出现一次工具名
    expect(screen.getAllByText('present_proposals').length).toBeGreaterThan(0)
    const chatPanel = document.getElementById('node-detail-W-1-panel-chat')
    expect(within(chatPanel!).queryByRole('textbox')).toBeNull()
    // 对话详情中不存在通用聊天输入框；意见输入框位于 Dock 表单内
    expect(within(chatPanel!).queryByPlaceholderText(/想说的|发送消息|输入消息/)).toBeNull()

    // SSE：以快照 lastSeq 作为 after 建立连接
    await waitFor(() => {
      expect(fakeEs.instances).toHaveLength(1)
    })
    expect(fakeEs.instances[0]!.url).toContain('/api/v1/runs/W-1/events?after=8')
    expect(findCalls(calls, 'GET', '/api/v1/runs/W-1/nodes/N-2').length).toBeGreaterThan(0)
  })

  it('审批模式切换（本次运行全部批准）与暂停：提交 expectedVersion 与 CSRF/幂等头，过渡态禁用控制', async () => {
    const user = userEvent.setup()
    let status: RunStatus = 'waiting'
    let shellPolicy: 'ask' | 'allow_all' = 'ask'
    const snapshotNow = () =>
      baseSnapshot({
        status,
        config: { ...baseSnapshot().config, shellPolicy },
      })
    const { calls } = installFetchMock([
      sessionRoute,
      { method: 'GET', path: '/api/v1/runs/active', handler: () => jsonResponse({ active: activeItem(status) }) },
      { method: 'GET', path: '/api/v1/runs/W-1', handler: () => jsonResponse(snapshotNow()) },
      { method: 'GET', path: '/api/v1/runs/W-1/nodes/N-2', handler: () => jsonResponse(detailFor('N-2')) },
      { method: 'GET', path: '/api/v1/runs/W-1/nodes/N-3', handler: () => jsonResponse(detailFor('N-3')) },
      { method: 'GET', path: '/api/v1/runs/W-1/tasks', handler: () => jsonResponse({ items: [task] }) },
      { method: 'GET', path: '/api/v1/runs/W-1/tasks/T2/messages', handler: () => jsonResponse({ items: [taskMessage] }) },
      { method: 'GET', path: '/api/v1/runs/W-1/proposals', handler: () => jsonResponse({ batches: [] }) },
      {
        method: 'PUT',
        path: '/api/v1/runs/W-1/shell-policy',
        handler: ({ body }) => {
          const next = (body as { policy: 'ask' | 'allow_all' }).policy
          shellPolicy = next
          return jsonResponse({ runId: 'W-1', policy: next, affectedApprovalIds: [] })
        },
      },
      {
        method: 'POST',
        path: '/api/v1/runs/W-1/pause',
        handler: ({ body }) => {
          expect(body).toEqual({ expectedVersion: 2 })
          status = 'pausing'
          return jsonResponse({ runId: 'W-1', status: 'pausing', phase: 'propose', version: 2 }, 202)
        },
      },
    ])
    const fakeEs = createFakeEventSource()
    vi.stubGlobal('EventSource', fakeEs.Impl)

    renderWithApp(<RunPage runId="W-1" />, { path: '/runs/W-1' })
    await screen.findByRole('button', { name: /审批模式：逐条审批/ })

    // 切换审批模式：弹窗确认后 PUT shell-policy
    await user.click(screen.getByRole('button', { name: /审批模式：逐条审批/ }))
    const policyDialog = await screen.findByRole('dialog')
    expect(within(policyDialog).getByText(/全部批准仅限本次运行/)).toBeInTheDocument()
    await user.click(within(policyDialog).getByRole('button', { name: '本次运行全部批准' }))
    await waitFor(() => {
      expect(findCalls(calls, 'PUT', '/api/v1/runs/W-1/shell-policy')).toHaveLength(1)
    })
    const policyCall = findCalls(calls, 'PUT', '/api/v1/runs/W-1/shell-policy')[0]!
    expect(policyCall.body).toEqual({ policy: 'allow_all' })
    expect(policyCall.headers['x-csrf-token']).toBe(CSRF_TOKEN)
    expect(policyCall.headers['idempotency-key']).toBeTruthy()
    // 快照刷新后顶栏显示“本次全部批准”
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /审批模式：本次全部批准/ })).toBeInTheDocument()
    })

    // 暂停：POST pause，携带 expectedVersion；进入 pausing 过渡态后禁用按钮
    await user.click(screen.getByRole('button', { name: '暂停运行' }))
    await waitFor(() => {
      expect(findCalls(calls, 'POST', '/api/v1/runs/W-1/pause')).toHaveLength(1)
    })
    const pauseCall = findCalls(calls, 'POST', '/api/v1/runs/W-1/pause')[0]!
    expect(pauseCall.body).toEqual({ expectedVersion: 2 })
    expect(pauseCall.headers['x-csrf-token']).toBe(CSRF_TOKEN)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '暂停中' })).toBeDisabled()
    })
    // 过渡态期间取消运行仍可发起（cancelling 之前），暂停按钮禁用；状态标签显示“暂停中”
    expect(screen.getAllByText('暂停中').length).toBeGreaterThan(0)
  })
})
