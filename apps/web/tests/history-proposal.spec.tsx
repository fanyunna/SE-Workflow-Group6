// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { describe, expect, it } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import type { InteractionView, NodeDetailView, NodeView, ReviewView, RunSnapshot } from '@se-workflow/contracts'
import { HistoryInteractionDock } from '../src/features/discussion/InteractionDock.js'
import { ProposalForm } from '../src/features/discussion/ProposalForm.js'
import { InteractionSummary } from '../src/features/discussion/InteractionPanel.js'
import {
  findCalls,
  installFetchMock,
  jsonResponse,
  makeInteraction,
  makeNode,
  makeReview,
  makeSnapshot,
  renderWithApp,
  sessionRoute,
} from './helpers.js'

const node: NodeView = makeNode({ nodeId: 'N-2', kind: 'proposal', title: '方案选择', attemptId: 'A-2' })

function detailWith(interactions: InteractionView[], runId = 'W-17'): NodeDetailView {
  return {
    runId,
    asOfSeq: 5,
    readOnly: true,
    node,
    attempts: [{ attemptId: 'A-2', attemptNo: 1, status: 'done', startedAt: '2026-12-21T06:12:00.000Z' }],
    attemptId: 'A-2',
    messages: [],
    tools: [],
    interactions,
    approvals: [],
    artifacts: [],
    reviews: [],
  }
}

const openBatch2 = makeInteraction({
  interactionId: 'I-open',
  kind: 'proposal',
  state: 'open',
  openedSeq: 5,
  version: 3,
  payload: {
    batchNo: 2,
    items: [
      { proposalId: 'P3', title: '新版方案', preview: '新预览摘要', recommendation: '优先保留候补队列' },
      { proposalId: 'P4', title: '另一新版方案', preview: '另一预览' },
    ],
  },
})

const feedbackBatch1 = makeInteraction({
  interactionId: 'I-prev',
  kind: 'proposal',
  state: 'resolved',
  openedSeq: 2,
  version: 2,
  payload: {
    batchNo: 1,
    items: [{ proposalId: 'P1', title: '按设备预约', preview: '旧预览摘要' }],
  },
  answer: { action: 'feedback', text: '希望增加候补队列', targetId: 'P1' },
})

const resolvedSelect = makeInteraction({
  interactionId: 'I-sel',
  kind: 'proposal',
  state: 'resolved',
  openedSeq: 3,
  version: 2,
  payload: {
    batchNo: 1,
    items: [{ proposalId: 'P1', title: '按设备预约', preview: '旧预览摘要' }],
  },
  answer: { action: 'select', proposalId: 'P1' },
})

const proposalsBody = {
  batches: [
    {
      batchNo: 1,
      state: 'closed',
      items: [{ proposalId: 'P1', title: '按设备预约', content: '## 按设备预约\n\n旧批次完整正文：设备日历 + 候补队列。' }],
    },
    {
      batchNo: 2,
      state: 'open',
      items: [
        { proposalId: 'P3', title: '新版方案', content: '## 新版方案\n\n当前批次完整正文（新版，含候补队列）。', recommendation: '优先保留候补队列' },
        { proposalId: 'P4', title: '另一新版方案', content: '## 另一新版方案\n\n另一份完整正文。' },
      ],
    },
  ],
}

function installProposalRoutes() {
  return installFetchMock([
    sessionRoute,
    {
      method: 'GET',
      path: '/api/v1/runs/W-17/proposals',
      handler: ({ url }) => {
        expect(url.searchParams.get('atSeq')).toBe('5')
        return jsonResponse(proposalsBody)
      },
    },
  ])
}

describe('方案此前批次与当前版本来源（F）', () => {
  it('ProposalForm：此前批次折叠展示（正文可读），当前版本来源显示最近一次 feedback 文本/针对项与主持人建议', async () => {
    renderWithApp(
      <ProposalForm
        interaction={openBatch2}
        runId="W-1"
        batches={proposalsBody.batches}
        contents={{
          P3: { title: '新版方案', content: '## 新版方案\n\n当前批次完整正文（新版，含候补队列）。', recommendation: '优先保留候补队列' },
          P4: { title: '另一新版方案', content: '## 另一新版方案\n\n另一份完整正文。' },
        }}
        feedbackSource={{ text: '希望增加候补队列', targetId: 'P1', targetTitle: '按设备预约', fromBatchNo: 1 }}
        onSubmit={() => {}}
      />,
    )
    // 当前版本来源：最近一次 feedback 文本 + 针对项
    expect(screen.getByText(/当前版本来源：据最近一次用户反馈重新提案/)).toBeInTheDocument()
    expect(screen.getByText('希望增加候补队列')).toBeInTheDocument()
    expect(screen.getByText(/按设备预约（P1）/)).toBeInTheDocument()
    // 此前批次折叠在 details 中（默认不展开），正文可读
    const past = document.querySelector<HTMLDetailsElement>('details.proposal-past')
    expect(past).not.toBeNull()
    expect(past).not.toHaveAttribute('open')
    expect(past!.querySelector('summary')?.textContent).toContain('此前批次（1 批')
    expect(within(past!).getByText(/旧批次完整正文：设备日历/)).toBeInTheDocument()
    // 当前批次的推荐建议（payload.recommendation）
    expect(screen.getByText(/主持人建议：优先保留候补队列/)).toBeInTheDocument()
    // 当前批次正文来自完整内容
    expect(screen.getByText(/当前批次完整正文（新版，含候补队列）/)).toBeInTheDocument()
    // 不展示“未来批次”（仅此前批次）
    expect(screen.queryByText(/旧批次完整正文/)).not.toBeNull()
  })

  it('HistoryInteractionDock：按 /proposals?atSeq= 拉取当时正文，显示此前批次、feedback 来源与当前完整正文', async () => {
    const snapshot: RunSnapshot = makeSnapshot({
      runId: 'W-17',
      status: 'cancelled',
      readOnly: true,
      lastSeq: 8,
      asOfSeq: 5,
      nodes: [node],
      interactions: [feedbackBatch1, openBatch2],
      proposals: {
        batches: [
          {
            batchNo: 1,
            state: 'closed',
            items: [{ proposalId: 'P1', title: '按设备预约', contentRef: 'obj-1', preview: '旧预览摘要' }],
          },
        ],
        selected: null,
      },
    })
    const { calls } = installProposalRoutes()
    renderWithApp(<HistoryInteractionDock runId="W-17" snapshot={snapshot} nodeDetail={detailWith([openBatch2])} />)

    // 当前批次完整正文（不是 preview）
    expect(await screen.findByText(/当前批次完整正文（新版，含候补队列）/)).toBeInTheDocument()
    // 此前批次折叠正文
    const past = document.querySelector<HTMLDetailsElement>('details.proposal-past')
    expect(past).not.toBeNull()
    expect(past).not.toHaveAttribute('open')
    expect(within(past!).getByText(/旧批次完整正文：设备日历/)).toBeInTheDocument()
    // 当前版本来源（来自 as-of 快照中最近一次 feedback）
    expect(screen.getByText('希望增加候补队列')).toBeInTheDocument()
    expect(screen.getByText(/按设备预约（P1）/)).toBeInTheDocument()
    // 不显示 preview 作为正文（完整正文已替换）
    expect(screen.queryByText('旧预览摘要')).toBeNull()
    // 只读：无任何提交按钮
    expect(screen.queryByRole('button', { name: /确认选择/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /提交意见/ })).toBeNull()
    // 历史请求带 atSeq，且不请求当前工作区文件
    await waitFor(() => {
      const proposalCall = calls.find((call) => call.url.pathname === '/api/v1/runs/W-17/proposals')
      expect(proposalCall).toBeTruthy()
      expect(proposalCall!.url.searchParams.get('atSeq')).toBe('5')
    })
    expect(findCalls(calls, 'GET', '/api/v1/runs/W-17/files/preview')).toHaveLength(0)
  })

  it('HistoryInteractionDock：已解决方案使用 /proposals?atSeq= 的当时正文而非 preview', async () => {
    const snapshot: RunSnapshot = makeSnapshot({
      runId: 'W-17',
      status: 'cancelled',
      readOnly: true,
      lastSeq: 8,
      asOfSeq: 5,
      nodes: [node],
      interactions: [resolvedSelect],
      proposals: {
        batches: [
          {
            batchNo: 1,
            state: 'selected',
            items: [{ proposalId: 'P1', title: '按设备预约', contentRef: 'obj-1', preview: '旧预览摘要' }],
          },
        ],
        selected: null,
      },
    })
    const { calls } = installProposalRoutes()
    renderWithApp(<HistoryInteractionDock runId="W-17" snapshot={snapshot} nodeDetail={detailWith([resolvedSelect])} />)

    expect(await screen.findByText(/旧批次完整正文：设备日历/)).toBeInTheDocument()
    expect(screen.getByText('已选择方案：按设备预约')).toBeInTheDocument()
    // 完整正文出现，而不是只显示 preview
    expect(screen.queryByText('旧预览摘要')).toBeNull()
    await waitFor(() => {
      const proposalCall = calls.find((call) => call.url.pathname === '/api/v1/runs/W-17/proposals')
      expect(proposalCall!.url.searchParams.get('atSeq')).toBe('5')
    })
  })
})

describe('已解决审查只读摘要（F）', () => {
  const review: ReviewView = makeReview({
    reviewId: 'R-code-1',
    scope: 'code',
    subjectVersion: 'CS-2',
    changeSetId: 'CS-2',
    state: 'revise',
    selectedIssueIds: ['IS-1'],
    additions: ['补充：失败重试需保留幂等键'],
    ignoredIssueIds: ['IS-2'],
    issues: [
      {
        issueId: 'IS-1',
        location: 'src/server/booking.ts:42',
        title: '并发批准缺少互斥保护',
        impact: '两名管理员同时批准可能产生重复预约',
        evidence: 'approve() 未在事务内检查冲突',
        suggestion: '在事务内检查时段占用',
        severity: 'high',
        origin: 'reviewer',
      },
      {
        issueId: 'IS-2',
        location: 'src/web/Calendar.tsx:76',
        title: '驳回原因没有展示给学生',
        impact: '学生不知道申请为何被驳回',
        evidence: '未渲染 reason 字段',
        suggestion: '在列表中展示驳回原因',
        severity: 'medium',
        origin: 'user',
      },
    ],
  })

  const resolvedReview = makeInteraction({
    interactionId: 'I-rev',
    kind: 'code_review',
    state: 'resolved',
    openedSeq: 6,
    version: 4,
    subjectId: 'R-code-1',
    payload: {
      reviewId: 'R-code-1',
      subjectVersion: 'CS-2',
      changeSetId: 'CS-2',
      canIgnoreAll: true,
      issues: review.issues,
    },
    answer: {
      action: 'resolve',
      selectedIssueIds: ['IS-1'],
      additions: ['补充：失败重试需保留幂等键'],
    },
  })

  it('匹配 snapshot.reviews：显示受审版本、问题明细（位置/影响/证据/建议/严重级/来源）与勾选/补充/忽略处置', () => {
    renderWithApp(
      <InteractionSummary
        interaction={resolvedReview}
        reviews={[review]}
        batches={[]}
        feedbackSource={undefined}
      />,
    )
    // 受审版本与审查类型
    const reviewCard = document.querySelector<HTMLElement>('[data-review-id="R-code-1"]')
    expect(reviewCard).not.toBeNull()
    expect(within(reviewCard!).getByText('代码审查')).toBeInTheDocument()
    expect(within(reviewCard!).getByText(/受审版本 CS-2/)).toBeInTheDocument()
    expect(within(reviewCard!).getByText(/变更集 CS-2/)).toBeInTheDocument()
    // 问题明细
    expect(within(reviewCard!).getByText('并发批准缺少互斥保护')).toBeInTheDocument()
    expect(within(reviewCard!).getByText(/src\/server\/booking\.ts:42/)).toBeInTheDocument()
    expect(within(reviewCard!).getByText('两名管理员同时批准可能产生重复预约')).toBeInTheDocument()
    expect(within(reviewCard!).getByText('approve() 未在事务内检查冲突')).toBeInTheDocument()
    expect(within(reviewCard!).getByText('在事务内检查时段占用')).toBeInTheDocument()
    expect(within(reviewCard!).getByText('重要')).toBeInTheDocument()
    expect(within(reviewCard!).getByText('审查者提出')).toBeInTheDocument()
    expect(within(reviewCard!).getByText('用户补充')).toBeInTheDocument()
    // 处置：勾选 / 忽略 / 补充
    expect(within(reviewCard!).getByText(/已勾选/)).toBeInTheDocument()
    expect(within(reviewCard!).getByText(/已忽略/)).toBeInTheDocument()
    expect(within(reviewCard!).getByText(/IS-1 并发批准缺少互斥保护/)).toBeInTheDocument()
    expect(within(reviewCard!).getByText(/IS-2 驳回原因没有展示给学生/)).toBeInTheDocument()
    expect(within(reviewCard!).getByText('补充：失败重试需保留幂等键')).toBeInTheDocument()
    // 摘要行仍显示已提交的审查意见
    expect(screen.getByText(/已提交审查意见：勾选 1 项，补充 1 条/)).toBeInTheDocument()
  })

  it('HistoryInteractionDock 中已解决审查使用 snapshot.reviews 明细（不发起 /proposals 请求）', async () => {
    const snapshot: RunSnapshot = makeSnapshot({
      runId: 'W-17',
      status: 'cancelled',
      readOnly: true,
      lastSeq: 8,
      asOfSeq: 5,
      nodes: [node],
      interactions: [resolvedReview],
      reviews: [review],
    })
    const { calls } = installFetchMock([sessionRoute])
    renderWithApp(<HistoryInteractionDock runId="W-17" snapshot={snapshot} nodeDetail={detailWith([resolvedReview])} />)
    const reviewCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-review-id="R-code-1"]')
      expect(el).not.toBeNull()
      return el!
    })
    expect(within(reviewCard).getByText('并发批准缺少互斥保护')).toBeInTheDocument()
    expect(within(reviewCard).getByText(/受审版本 CS-2/)).toBeInTheDocument()
    expect(findCalls(calls, 'GET', '/api/v1/runs/W-17/proposals')).toHaveLength(0)
  })
})
