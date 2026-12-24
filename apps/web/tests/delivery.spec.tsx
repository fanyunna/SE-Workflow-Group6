// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { DeliveryView, NodeView, ReviewView, RunSnapshot } from '@se-workflow/contracts'
import { NodeDetailPanel } from '../src/features/runs/NodeDetailPanel.js'
import type { DetailTab } from '../src/features/runs/NodeDetailPanel.js'
import { DeliveryTab } from '../src/features/delivery/DeliveryTab.js'
import {
  makeApproval,
  makeCommand,
  makeNode,
  makeReview,
  makeSnapshot,
  renderWithApp,
} from './helpers.js'

const node: NodeView = makeNode({ nodeId: 'N-delivery', kind: 'delivery', title: '代码交付', status: 'done', attemptId: 'A-d' })

const requirementsReview: ReviewView = makeReview({
  reviewId: 'R-req',
  scope: 'requirements',
  subjectVersion: 'requirements-v1',
  artifactVersionLabel: 'requirements-v1',
  state: 'revise',
  selectedIssueIds: ['IS-1'],
  ignoredIssueIds: ['IS-2'],
  additions: ['补充节假日的审批时限'],
  issues: [
    {
      issueId: 'IS-1',
      location: 'docs/requirements.md:14',
      title: '审批时限未定义',
      impact: '管理员可能无限期搁置申请',
      evidence: '需求条目仅写“及时审批”',
      suggestion: '明确 24 小时内审批',
      severity: 'high',
      origin: 'reviewer',
    },
    {
      issueId: 'IS-2',
      location: 'docs/requirements.md:22',
      title: '未说明驳回原因展示',
      impact: '学生不知道申请为何被驳回',
      evidence: '未提及驳回原因',
      suggestion: '在申请列表展示驳回原因',
      severity: 'medium',
      origin: 'user',
    },
  ],
})

const codeReview: ReviewView = makeReview({
  reviewId: 'R-code',
  scope: 'code',
  subjectVersion: 'CS-9',
  changeSetId: 'CS-9',
  state: 'ignored',
  selectedIssueIds: [],
  additions: [],
  ignoredIssueIds: ['IS-3'],
  issues: [
    {
      issueId: 'IS-3',
      location: 'src/server/booking.ts:42',
      title: '并发批准缺少互斥保护',
      impact: '重复预约',
      evidence: 'approve() 未检查冲突',
      suggestion: '事务内检查时段占用',
      severity: 'critical',
      origin: 'reviewer',
    },
  ],
})

const delivery: DeliveryView = {
  deliveryId: 'DL-1',
  runId: 'W-1',
  changeSetId: 'CS-9',
  artifactVersions: [
    { kind: 'requirements', versionNo: 1, versionId: 'AV-req', versionLabel: 'requirements-v1' },
    { kind: 'design', versionNo: 2, versionId: 'AV-des', versionLabel: 'design-v2' },
    { kind: 'tasks', versionNo: 3, versionId: 'AV-task', versionLabel: 'tasks-v3' },
  ],
  taskStatuses: [
    { taskId: 'T2', status: 'done', revision: 2 },
    { taskId: 'T3', status: 'failed', revision: 1 },
  ],
  reviewIds: ['R-req', 'R-code', 'R-missing'],
  ignoredIssueIds: ['IS-2'],
  verification: { testsRun: false, notes: '未执行测试：工作流不强制验证；命令轨迹中未检测到测试命令。' },
  recordedAt: '2026-12-23T10:40:00.000Z',
}

const commands = [
  makeCommand({ commandId: 'CMD-1', command: 'npm run typecheck', exitCode: 0, outputPreview: 'tsc ok' }),
  makeCommand({
    commandId: 'CMD-2',
    command: 'npm run test',
    state: 'failed',
    exitCode: 1,
    outputPreview: 'FAIL src/booking.spec.ts\n' + 'x'.repeat(200),
    outputTruncated: true,
  }),
  makeCommand({ commandId: 'CMD-3', command: 'npm run build', state: 'running', exitCode: undefined, outputPreview: undefined }),
]

function baseSnapshot(overrides: Partial<RunSnapshot> = {}): RunSnapshot {
  return makeSnapshot({
    runId: 'W-1',
    status: 'completed',
    readOnly: true,
    lastSeq: 40,
    asOfSeq: 40,
    nodes: [node],
    reviews: [requirementsReview, codeReview],
    deliveries: [delivery],
    commands,
    tasks: [],
    ...overrides,
  })
}

function PanelHarness({ snapshot, selectedNode }: { snapshot: RunSnapshot; selectedNode: NodeView | null }) {
  const [tab, setTab] = useState<DetailTab>('chat')
  return (
    <NodeDetailPanel
      runId={snapshot.runId}
      snapshot={snapshot}
      node={selectedNode}
      mode="history"
      atSeq={snapshot.asOfSeq}
      tab={tab}
      onTabChange={setTab}
      attemptId={selectedNode?.attemptId ?? null}
      onAttemptChange={() => {}}
      detail={undefined}
      detailLoading={false}
      detailError={null}
      onRetryDetail={() => {}}
    />
  )
}

describe('交付清单（DeliveryTab / R17）', () => {
  it('交付标签接入节点详情：有 deliveries 或选中 delivery 节点时显示；否则隐藏', async () => {
    const user = userEvent.setup()
    const withDelivery = baseSnapshot()
    const { unmount } = renderWithApp(<PanelHarness snapshot={withDelivery} selectedNode={makeNode({ nodeId: 'N-1' })} />)
    const deliveryTab = await screen.findByRole('tab', { name: /交付/ })
    expect(deliveryTab).toBeInTheDocument()
    await user.click(deliveryTab)
    // 接入验证：点击“交付”标签后渲染 DeliveryTab 内容（只读 as-of 数据）
    expect(await screen.findByText('交付 DL-1')).toBeInTheDocument()
    expect(screen.getAllByText(/未执行测试/).length).toBeGreaterThan(0)
    unmount()

    const noDelivery = baseSnapshot({ deliveries: [] })
    const second = renderWithApp(<PanelHarness snapshot={noDelivery} selectedNode={makeNode({ nodeId: 'N-1' })} />)
    expect(screen.queryByRole('tab', { name: /交付/ })).toBeNull()
    second.unmount()

    renderWithApp(<PanelHarness snapshot={noDelivery} selectedNode={makeNode({ nodeId: 'N-delivery', kind: 'delivery' })} />)
    expect(await screen.findByRole('tab', { name: /交付/ })).toBeInTheDocument()
  })

  it('展示交付元信息、未执行测试、产物版本、任务状态、审查明细、忽略项汇总与命令输出折叠', async () => {
    renderWithApp(<DeliveryTab runId="W-1" snapshot={baseSnapshot()} readOnly atSeq={40} />)

    // 交付记录元信息
    expect(await screen.findByText('交付 DL-1')).toBeInTheDocument()
    expect(screen.getByText('CS-9')).toBeInTheDocument()
    expect(screen.getByText(/记录时间/)).toBeInTheDocument()
    // verification.testsRun=false：明示“未执行测试”原文
    expect(screen.getAllByText(/未执行测试/).length).toBeGreaterThan(0)
    expect(screen.getByText(/未执行测试：工作流不强制验证；命令轨迹中未检测到测试命令。/)).toBeInTheDocument()
    expect(screen.getByText(/只读展示：交付清单按截至事件 #40/)).toBeInTheDocument()

    // 产物版本标签
    expect(screen.getByText('requirements-v1')).toBeInTheDocument()
    expect(screen.getByText('design-v2')).toBeInTheDocument()
    expect(screen.getByText('tasks-v3')).toBeInTheDocument()
    // 任务状态：taskId / status / revision
    expect(screen.getByText('T2')).toBeInTheDocument()
    expect(screen.getByText('修订 v2')).toBeInTheDocument()
    expect(screen.getByText('T3')).toBeInTheDocument()
    expect(screen.getByText('修订 v1')).toBeInTheDocument()

    // 审查轮次：区分需求/代码审查，含问题明细与处置结果
    const reqCard = document.querySelector<HTMLElement>('[data-review-id="R-req"]')
    expect(reqCard).not.toBeNull()
    expect(within(reqCard!).getByText('需求审查')).toBeInTheDocument()
    expect(within(reqCard!).getByText(/受审版本 requirements-v1/)).toBeInTheDocument()
    expect(within(reqCard!).getByText('审批时限未定义')).toBeInTheDocument()
    expect(within(reqCard!).getByText(/docs\/requirements\.md:14/)).toBeInTheDocument()
    expect(within(reqCard!).getByText('管理员可能无限期搁置申请')).toBeInTheDocument()
    expect(within(reqCard!).getByText('需求条目仅写“及时审批”')).toBeInTheDocument()
    expect(within(reqCard!).getByText('明确 24 小时内审批')).toBeInTheDocument()
    expect(within(reqCard!).getByText('重要')).toBeInTheDocument()
    expect(within(reqCard!).getByText('审查者提出')).toBeInTheDocument()
    expect(within(reqCard!).getByText('用户补充')).toBeInTheDocument()
    expect(within(reqCard!).getByText(/纳入本次交付/)).toBeInTheDocument()
    expect(within(reqCard!).getByText(/IS-1 审批时限未定义/)).toBeInTheDocument()
    expect(within(reqCard!).getByText('补充节假日的审批时限')).toBeInTheDocument()

    const codeCard = document.querySelector<HTMLElement>('[data-review-id="R-code"]')
    expect(codeCard).not.toBeNull()
    expect(within(codeCard!).getByText('代码审查')).toBeInTheDocument()
    expect(within(codeCard!).getByText('并发批准缺少互斥保护')).toBeInTheDocument()
    expect(within(codeCard!).getByText('严重')).toBeInTheDocument()
    expect(within(codeCard!).getByText(/IS-3 并发批准缺少互斥保护/)).toBeInTheDocument()
    // 交付记录引用了不存在的审查
    expect(screen.getAllByText(/R-missing/).length).toBeGreaterThan(1)

    // 用户忽略项汇总：delivery.ignoredIssueIds 与 reviews.ignoredIssueIds 去重并带问题标题
    const ignoredSection = document.querySelector<HTMLElement>('[aria-label="用户忽略项汇总"]')
    expect(ignoredSection).not.toBeNull()
    expect(within(ignoredSection!).getByText(/未说明驳回原因展示/)).toBeInTheDocument()
    expect(within(ignoredSection!).getByText(/并发批准缺少互斥保护/)).toBeInTheDocument()
    expect(within(ignoredSection!).getAllByText(/IS-2|IS-3/).length).toBeGreaterThanOrEqual(2)

    // 命令记录：退出码/状态；长输出折叠并标“已截断”
    const cmd2 = document.querySelector<HTMLElement>('[data-command-id="CMD-2"]')
    expect(cmd2).not.toBeNull()
    expect(within(cmd2!).getByText('失败')).toBeInTheDocument()
    expect(within(cmd2!).getByText('退出码 1')).toBeInTheDocument()
    const outputSummary = within(cmd2!).getByText(/输出摘要/).closest('summary')
    expect(outputSummary).not.toBeNull()
    expect(outputSummary!.textContent).toContain('已截断')
    expect(outputSummary!.closest('details')).not.toHaveAttribute('open')
    expect(within(cmd2!).getByText(/输出较长已被截断/)).toBeInTheDocument()

    const cmd1 = document.querySelector<HTMLElement>('[data-command-id="CMD-1"]')
    expect(cmd1).not.toBeNull()
    expect(within(cmd1!).getByText('已退出')).toBeInTheDocument()
    expect(within(cmd1!).getByText('退出码 0')).toBeInTheDocument()
    // 只读交付清单不提供停止命令按钮
    expect(screen.queryByRole('button', { name: /停止命令/ })).toBeNull()

    // 折叠状态下输出预览仍在 DOM 中，但 details 未展开（可点击 summary 展开）
    expect(within(cmd2!).getByText(/FAIL src\/booking\.spec\.ts/)).toBeInTheDocument()
  })

  it('快照没有 commands 时用已结束审批兜底（不含输出摘要与退出码）', async () => {
    const snap = baseSnapshot({
      commands: [],
      reviews: [],
      deliveries: [],
      approvals: [
        makeApproval({
          approvalId: 'AP-9',
          commandId: 'CMD-9',
          state: 'consumed',
          decision: 'once',
          command: 'npm run build',
          purpose: '构建验证',
          resolvedAt: '2026-12-23T10:30:00.000Z',
        }),
        makeApproval({
          approvalId: 'AP-10',
          commandId: 'CMD-10',
          state: 'denied',
          command: 'rm -rf dist',
          resolvedAt: '2026-12-23T10:31:00.000Z',
        }),
        makeApproval({ approvalId: 'AP-11', state: 'pending', command: 'echo pending', commandId: 'CMD-pending' }),
      ],
    })
    renderWithApp(<DeliveryTab runId="W-1" snapshot={snap} readOnly />)
    const consumed = document.querySelector<HTMLElement>('[data-command-id="CMD-9"]')
    expect(consumed).not.toBeNull()
    expect(within(consumed!).getByText('npm run build')).toBeInTheDocument()
    expect(within(consumed!).getByText('已退出')).toBeInTheDocument()
    expect(within(consumed!).getByText(/来自审批记录兜底/)).toBeInTheDocument()
    const denied = document.querySelector<HTMLElement>('[data-command-id="CMD-10"]')
    expect(denied).not.toBeNull()
    expect(within(denied!).getByText('已取消')).toBeInTheDocument()
    expect(within(denied!).getByText(/审批被拒绝/)).toBeInTheDocument()
    // pending 审批不进入已结束命令兜底
    expect(document.querySelector('[data-command-id="CMD-pending"]')).toBeNull()
    // 没有交付记录时的空态
    expect(screen.getByText('尚未生成交付记录')).toBeInTheDocument()
  })
})
