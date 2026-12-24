// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { describe, expect, it } from 'vitest'
import { screen, within } from '@testing-library/react'
import type { NodeDetailView, NodeView, RunSnapshot, ThreadView } from '@se-workflow/contracts'
import { ConversationTab } from '../src/features/timeline/ConversationTab.js'
import { TraceTab } from '../src/features/timeline/TraceTab.js'
import { useAppStore } from '../src/transport/store.js'
import { makeAgent, makeNode, makeSnapshot, renderWithApp } from './helpers.js'

const host = makeAgent({ agentId: 'A-host', role: 'host', name: '主持人' })
const discussant = makeAgent({ agentId: 'A-disc', role: 'discussant', name: '讨论成员甲' })

const thread: ThreadView = {
  threadId: 'TH-1',
  cycles: [
    {
      cycleNo: 1,
      status: 'open',
      topics: [
        {
          topicId: 'TP-1',
          threadId: 'TH-1',
          cycleNo: 1,
          agendaIndex: 0,
          title: '设备管理范围',
          question: '学生能否自行新增设备？',
          status: 'open',
          rounds: [
            {
              roundNo: 2,
              status: 'open',
              order: [
                { agentId: 'A-host', name: '主持人', role: 'host' },
                { agentId: 'A-disc', name: '讨论成员甲', role: 'discussant' },
              ],
              seats: [
                { position: 0, agentId: 'A-host', name: '主持人', role: 'host', status: 'done' },
                { position: 1, agentId: 'A-disc', name: '讨论成员甲', role: 'discussant', status: 'pending' },
              ],
              consensus: ['仅管理员可新增设备'],
              openIssues: ['单次预约最大时长'],
              outcome: 'continue',
              summaryPreview: '## 主持人总结\n\n本轮倾向由管理员统一维护设备清单。',
            },
          ],
        },
      ],
    },
  ],
}

const discussionNode: NodeView = makeNode({
  nodeId: 'N-disc',
  kind: 'discussion',
  title: '议题 设备管理范围 · 第 2 轮',
  status: 'running',
  attemptId: 'A-disc-attempt',
  attemptNo: 1,
  agentId: 'A-host',
  role: 'host',
  topicId: 'TP-1',
  threadId: 'TH-1',
  roundNo: 2,
  cycleNo: 1,
})

const snapshot: RunSnapshot = makeSnapshot({
  runId: 'W-1',
  status: 'active',
  phase: 'speak',
  agents: [host, discussant],
  nodes: [discussionNode],
  thread,
})

const detail: NodeDetailView = {
  runId: 'W-1',
  asOfSeq: 8,
  readOnly: false,
  node: discussionNode,
  attempts: [
    { attemptId: 'A-disc-attempt', attemptNo: 1, status: 'running', startedAt: '2026-12-23T10:00:00.000Z', agentId: 'A-host', role: 'host' },
  ],
  attemptId: 'A-disc-attempt',
  messages: [
    {
      messageId: 'M-open',
      sessionId: 'S-host',
      agentId: 'A-host',
      role: 'host',
      speakerName: '主持人',
      kind: 'analysis',
      visibility: 'public',
      ordinal: 1,
      complete: true,
      content: '开场：本轮讨论设备管理范围，请围绕学生能否新增设备发言。',
      seq: 1,
      at: '2026-12-23T10:00:10.000Z',
      nodeId: 'N-disc',
      roundNo: 2,
    },
    {
      messageId: 'M-private',
      sessionId: 'S-host',
      agentId: 'A-host',
      role: 'host',
      speakerName: '主持人',
      kind: 'analysis',
      visibility: 'private',
      ordinal: 2,
      complete: true,
      content: '私密内容：这是不应展示的内部推理。',
      seq: 2,
      at: '2026-12-23T10:00:20.000Z',
      nodeId: 'N-disc',
      roundNo: 2,
    },
    {
      messageId: 'M-speech',
      sessionId: 'S-disc',
      agentId: 'A-disc',
      role: 'discussant',
      speakerName: '讨论成员甲',
      kind: 'speech',
      visibility: 'public',
      ordinal: 3,
      complete: true,
      content: '我建议由管理员统一维护设备清单，学生只读。',
      seq: 3,
      at: '2026-12-23T10:00:30.000Z',
      nodeId: 'N-disc',
      roundNo: 2,
    },
  ],
  tools: [],
  interactions: [],
  approvals: [],
  artifacts: [],
  reviews: [],
}

describe('会议与讨论展示（G）', () => {
  it('对话：公开 analysis（开场/总结）正确显示 kind 与角色；议题/轮次/席位/主持人总结可见；私有内容不显示；流式发言者高亮并标当前席位', async () => {
    // 流式增量：当前由讨论成员甲发言
    useAppStore.getState().pushDelta(
      'W-1',
      { messageId: 'M-live', agentId: 'A-disc', role: 'discussant', delta: '我补充一点：候补队列也应算作设备占用。' },
      { nodeId: 'N-disc' },
    )
    renderWithApp(
      <div className="scroll">
        <ConversationTab runId="W-1" snapshot={snapshot} node={discussionNode} detail={detail} readOnly={false} />
      </div>,
    )

    // 当前议题 / 轮次 / 席位 / 主持人总结
    const context = screen.getByRole('region', { name: '当前议题与轮次' })
    expect(within(context).getByText('设备管理范围')).toBeInTheDocument()
    expect(within(context).getByText('学生能否自行新增设备？')).toBeInTheDocument()
    expect(within(context).getByText(/第 2 轮 · 进行中/)).toBeInTheDocument()
    expect(within(context).getByText(/仅管理员可新增设备/)).toBeInTheDocument()
    expect(within(context).getByText(/单次预约最大时长/)).toBeInTheDocument()
    // 席位：主持人已完成，讨论成员甲正在发言
    const seatHost = context.querySelector<HTMLElement>('[data-seat-agent-id="A-host"]')
    expect(seatHost).not.toBeNull()
    expect(seatHost!.textContent).toContain('主持人')
    expect(seatHost!.textContent).toContain('已完成')
    const seatDiscussant = context.querySelector<HTMLElement>('[data-seat-agent-id="A-disc"]')
    expect(seatDiscussant).not.toBeNull()
    expect(seatDiscussant).toHaveClass('speaking')
    expect(seatDiscussant).toHaveAttribute('aria-current', 'true')
    expect(seatDiscussant!.textContent).toContain('讨论成员甲')
    expect(seatDiscussant!.textContent).toContain('正在发言…')
    // 主持人总结正文（open_topic / summarize 的公开正文）
    expect(within(context).getByText(/本轮倾向由管理员统一维护设备清单/)).toBeInTheDocument()

    // 公开 analysis 消息：kind 标签“分析摘要” + 角色名“主持人” + 正文
    const openMsg = document.querySelector<HTMLElement>('[data-message-id="M-open"]')
    expect(openMsg).not.toBeNull()
    expect(openMsg!.textContent).toContain('主持人')
    expect(openMsg!.textContent).toContain('分析摘要')
    expect(openMsg!.textContent).toContain('开场：本轮讨论设备管理范围，请围绕学生能否新增设备发言。')

    // 普通公开发言（discussant）：角色名 + 正文
    const speech = document.querySelector<HTMLElement>('[data-message-id="M-speech"]')
    expect(speech).not.toBeNull()
    expect(speech!.textContent).toContain('讨论成员甲')
    expect(speech!.textContent).toContain('我建议由管理员统一维护设备清单，学生只读。')

    // 私有消息绝不显示
    expect(screen.queryByText(/私密内容：这是不应展示的内部推理/)).toBeNull()
    expect(document.querySelector('[data-message-id="M-private"]')).toBeNull()

    // 流式发言者高亮 + 当前席位信息
    const live = document.querySelector<HTMLElement>('article.active-speaker')
    expect(live).not.toBeNull()
    expect(live).toHaveAttribute('aria-current', 'true')
    expect(live).toHaveAttribute('data-seat-agent-id', 'A-disc')
    expect(live!.textContent).toContain('讨论成员甲')
    expect(live!.textContent).toContain('当前席位 #2：讨论成员甲（讨论成员）')
    expect(live!.textContent).toContain('生成中…')
    expect(live!.textContent).toContain('我补充一点：候补队列也应算作设备占用。')
  })

  it('轨迹：公开 analysis 与讨论议题信息可见，私有消息不显示', () => {
    renderWithApp(
      <div className="scroll">
        <TraceTab snapshot={snapshot} node={discussionNode} detail={detail} />
      </div>,
    )
    // 讨论元信息（议题 + 轮次）
    const meta = document.querySelector<HTMLElement>('.discussion-trace-meta')
    expect(meta).not.toBeNull()
    expect(meta!.textContent).toContain('设备管理范围')
    expect(meta!.textContent).toContain('第 2 轮')
    expect(meta!.textContent).toContain('学生能否自行新增设备？')
    // 公开 analysis 消息（开场）与普通发言
    expect(screen.getByText(/开场：本轮讨论设备管理范围/)).toBeInTheDocument()
    expect(screen.getByText(/我建议由管理员统一维护设备清单/)).toBeInTheDocument()
    // 私有内容不进入轨迹
    expect(screen.queryByText(/私密内容：这是不应展示的内部推理/)).toBeNull()
    // analysis 的 kind 标签
    expect(screen.getAllByText('分析摘要').length).toBeGreaterThan(0)
  })
})
