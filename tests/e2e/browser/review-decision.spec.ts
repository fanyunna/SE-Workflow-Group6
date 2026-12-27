import { join } from 'node:path'
import { expect, test } from 'playwright/test'
import type { FakeStep } from '@se-workflow/test-support'
import { FLOW_DESIGN_MD, FLOW_REQ_MD } from '../../integration/flows.js'
import { auditLayout } from './audit.js'
import { startBrowserApp, trackPageIssues, waitForRunStatus, waitSnapshot } from './harness.js'
import { answerClarificationViaUi, bindWorkspaceViaUi, createRunViaUi, openPendingApprovalViaUi } from './ui.js'

const SHOT_DIR = join(process.cwd(), 'test-results', 'e2e-artifacts', 'review-decision')

/**
 * 议题裁决 + 需求审查（带 issues）+ 全部忽略二次确认 + 交付回看。
 * 讨论三轮不收敛触发用户裁决；审查两条问题；确认忽略后自动生成设计、排程、执行并交付。
 */
function decisionReviewSteps(): FakeStep[] {
  const option = (optionId: string, label: string, description: string, recommended = false) => ({ optionId, label, description, recommended })
  return [
    { when: { role: 'host', phase: 'clarify' }, response: { text: '', toolCalls: [{ name: 'ask_user', arguments: { questions: [{ key: 'scope', prompt: '范围确认？', kind: 'text', required: true }] } }] } },
    { when: { role: 'host', phase: 'propose', includes: '用户已回答澄清' }, response: { text: '## 方案 A：按设备预约\n\n- 目标：按设备预约并审批。\n- 代价：需要审批后台。\n- 推荐理由：范围最小。' } },
    { when: { role: 'host', phase: 'propose' }, response: { text: '', toolCalls: [{ name: 'present_proposals', arguments: { items: [{ id: 'A', title: '方案 A：按设备预约', blockId: 'b1' }] } }] } },
    { when: { role: 'host', phase: 'roster' }, response: { text: '', toolCalls: [{ name: 'select_participants', arguments: { roleRefs: ['architect'], agenda: [{ title: '审批并发与排队', question: '同一时段是否允许排队待批？' }] } }] } },
    { when: { role: 'host', phase: 'open_topic' }, response: { text: '', toolCalls: [{ name: 'open_topic', arguments: { topicId: 'TP-1-1', question: '同一设备同一时段是否允许多个待批申请排队？', orderedAgentIds: ['role-architect'] } }] } },
    { when: { role: 'discussant', agentId: 'role-architect', phase: 'speak' }, response: { text: '架构师：建议允许排队，但批准必须互斥。' } },
    { when: { role: 'host', phase: 'summarize_round' }, response: { text: '第 1 轮总结：是否允许排队仍有分歧。', toolCalls: [{ name: 'finish_round', arguments: { consensus: [], openIssues: ['待审批是否允许排队'], outcome: 'continue' } }] } },
    { when: { role: 'discussant', agentId: 'role-architect', phase: 'speak' }, response: { text: '架构师：仍主张允许排队，并说明顺序。' } },
    { when: { role: 'host', phase: 'summarize_round' }, response: { text: '第 2 轮总结：分歧依旧。', toolCalls: [{ name: 'finish_round', arguments: { consensus: [], openIssues: ['待审批是否允许排队', '超时后通知谁'], outcome: 'continue' } }] } },
    { when: { role: 'discussant', agentId: 'role-architect', phase: 'speak' }, response: { text: '架构师：坚持允许排队，请用户裁决。' } },
    { when: { role: 'host', phase: 'summarize_round' }, response: { text: '第 3 轮总结：达到上限仍未收敛，提交用户裁决。', toolCalls: [{ name: 'finish_round', arguments: { consensus: [], openIssues: ['待审批是否允许排队', '审批超时后通知申请人与管理员还是只提醒管理员'], outcome: 'continue' } }] } },
    {
      when: { role: 'host', phase: 'decide' },
      response: {
        text: '',
        toolCalls: [
          {
            name: 'request_decision',
            arguments: {
              question: '同一设备同一时段是否允许多个待批申请排队？若允许，超过 24 小时未处理时通知哪些人？',
              options: [
                option('allow', '允许排队，按提交顺序处理，并同时通知申请人与设备管理员', '候补队列按提交顺序审批；超时后双方都收到通知。', true),
                option('lock', '锁定该时段，拒绝新的待批申请，只提醒管理员', '实现最简单，但高峰期用户可能反复被拒。'),
                option('owner', '允许排队，但只提醒设备管理员', '减少学生侧打扰，但申请进度不透明。'),
              ],
              recommendation: '建议允许排队并按提交顺序处理，超时同时通知双方。',
            },
          },
        ],
      },
    },
    // 需求 v1（host 会话：b1 方案 + b2/b3/b4 三轮总结；需求正文为 b5）
    { when: { role: 'host', phase: 'requirements' }, response: { text: FLOW_REQ_MD, toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'requirements', blockIds: ['b5'] } }] } },
    {
      when: { role: 'reviewer_requirements', phase: 'review_req' },
      response: {
        text: '',
        toolCalls: [
          {
            name: 'submit_review',
            arguments: {
              subjectVersion: 'requirements-v1',
              issues: [
                {
                  location: 'REQ-02 · 审批规则 · 第 3 节“审批超时与通知”',
                  title: '未说明审批超时后通知对象与通知渠道，且未定义节假日时限是否顺延',
                  impact: '申请可能长期悬空，学生与设备管理员都无法预期处理时间。',
                  evidence: 'REQ-02 只描述“超过 24 小时未处理”，没有写明通知谁、通过什么渠道以及节假日如何计算。',
                  suggestion: '补充超时通知对象、通知渠道与节假日顺延规则，并在 AC-02 增加验收步骤。',
                  severity: 'high',
                },
                {
                  location: 'REQ-03 · 冲突提示与恢复',
                  title: '冲突提示出现后未说明是否保留原申请与已选时段',
                  impact: '用户不知道失败后是否需要重新填写，可能重复提交。',
                  evidence: 'REQ-03 只写“提示冲突”，未说明表单状态与数据保留策略。',
                  suggestion: '明确冲突后保留表单与已选时段，并说明重新提交是否复用原申请编号。',
                  severity: 'medium',
                },
              ],
            },
          },
        ],
      },
    },
    // 忽略全部后：设计 → 排程 → 执行（单任务 shell）→ 总结 → 代码审查
    { when: { role: 'design_author', phase: 'design' }, response: { text: FLOW_DESIGN_MD, toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'design', blockIds: ['b1'], baseVersion: 'requirements-v1' } }] } },
    { when: { role: 'orchestrator', phase: 'plan' }, response: { text: '', toolCalls: [{ name: 'submit_task_plan', arguments: { tasks: [{ taskId: 'T-01', title: '实现可执行任务', objective: '在写入范围内执行受控命令并产出文件', requirements: ['REQ-01'], designRefs: ['DES-01'], dependencies: [], ownerAgentId: 'worker-dev', readPaths: [], writePaths: ['src/'], handoff: '提供受控命令执行记录与产出文件' }] } }] } },
    { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute' }, response: { text: '开始 T-01。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-1', understoodScope: ['src/'] } }] } },
    { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'shell', arguments: { command: 'mkdir -p src && echo run >> src/run.log', purpose: '执行任务所需的受控命令', cwd: '.' } }] } },
    { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', includes: '命令执行成功' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'src/after.ts', content: 'export const after = 1\n' } }] } },
    { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'write' }, response: { text: '命令已执行，产出文件已写入。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: ['src/after.ts'], summary: '执行受控命令并写入产出文件' } }] } },
    { when: { role: 'orchestrator', phase: 'summarize_execution' }, response: { text: '执行总结：T-01 已完成；命令在审批后执行；未执行测试。' } },
    { when: { role: 'reviewer_code', phase: 'review_code' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'CS-2', issues: [] } }] } },
  ]
}

test('A06/A08：群聊三轮未收敛 → 用户裁决（选项/自定义互斥）→ 需求审查（勾选/补充/全部忽略二次确认）→ 交付', async ({ page }) => {
  test.setTimeout(180_000)
  const app = await startBrowserApp({ steps: decisionReviewSteps() })
  const issues = trackPageIssues(page)
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await bindWorkspaceViaUi(page, app, { name: 'decision-ws' })
    const runId = await createRunViaUi(page, app, '裁决与审查表单交互验证', { rounds: '3' })
    await answerClarificationViaUi(page, '范围确认：允许排队需要裁决')
    // 方案选择：直接 API 提交以简化本用例对裁决/审查的关注（方案 UI 已在主流程覆盖）
    const propSnap = await waitSnapshot(app, runId, (s) => (s.interactions ?? []).some((i: any) => i.kind === 'proposal' && i.state === 'open'), 'proposal')
    const proposal = propSnap.interactions.find((i: any) => i.kind === 'proposal' && i.state === 'open')
    await app.api('POST', `/api/v1/runs/${runId}/interactions/${proposal.interactionId}/answers`, {
      kind: 'proposal',
      expectedVersion: proposal.version,
      payload: { action: 'select', proposalId: 'A' },
    })

    // ── 裁决表单 ──
    const decisionForm = page.locator('[aria-label="议题裁决表单"]')
    await decisionForm.waitFor({ timeout: 25_000 })
    await expect(decisionForm).toContainText('同一设备同一时段是否允许多个待批申请排队')
    await expect(decisionForm).toContainText('仍待明确的问题')
    await expect(decisionForm.locator('.choice')).toHaveCount(3)
    await expect(decisionForm.locator('.choice .tag', { hasText: '建议' })).toHaveCount(1)
    // 常规讨论阶段无通用聊天输入框（只有待办 Dock 表单）
    expect(await page.locator('[id$="-panel-chat"] textarea, [id$="-panel-chat"] input[type="text"]').count()).toBe(0)
    const submitDecision = decisionForm.getByRole('button', { name: '提交裁决' })
    await expect(submitDecision).toBeDisabled()
    // 选项与自定义互斥：先选选项 → 再填自定义（选项清空）；再选选项（自定义清空）
    await decisionForm.locator('input[type="radio"]').first().check()
    await expect(submitDecision).toBeEnabled()
    await expect(decisionForm).toContainText('将提交：允许排队')
    await decisionForm.locator('textarea').fill('允许排队，但必须当日处理完毕。')
    await expect(decisionForm.locator('input[type="radio"]:checked')).toHaveCount(0)
    await expect(decisionForm).toContainText('将提交自定义裁决')
    await decisionForm.locator('input[type="radio"]').first().check()
    await expect(decisionForm.locator('textarea')).toHaveValue('')
    await expect(decisionForm).toContainText('将提交：允许排队')
    // 布局审计（裁决表单，1440）
    await page.waitForTimeout(250)
    const decAudit = await auditLayout(page)
    expect(decAudit.issues.filter((i) => i.kind !== 'small-target').map((i) => `[${i.kind}] ${i.detail}`)).toEqual([])
    await page.screenshot({ path: join(SHOT_DIR, '01-decision-form.png') })
    // 390 窄屏裁决表单：操作按钮在视口内、无横向溢出/遮挡
    await page.setViewportSize({ width: 390, height: 844 })
    const showDetail = page.getByRole('button', { name: '切换到详情' })
    if (await showDetail.isVisible()) await showDetail.click()
    await decisionForm.waitFor()
    await page.waitForTimeout(250)
    const decAudit390 = await auditLayout(page)
    expect(decAudit390.issues.filter((i) => i.kind !== 'small-target').map((i) => `[${i.kind}] ${i.detail}`)).toEqual([])
    await expect(submitDecision).toBeInViewport()
    await page.screenshot({ path: join(SHOT_DIR, '01b-decision-form-390.png') })
    // 提交推荐选项 → 进入需求审查
    await submitDecision.click()

    // ── 需求审查表单 ──
    const reviewForm = page.locator('[aria-label="需求审查表单"]')
    await reviewForm.waitFor({ timeout: 25_000 })
    // 390 窄屏时序：提交裁决后的 toast 仍在显示时，不得覆盖审查表单吸底操作栏（否则 2.8s 内点击被吞）
    await expect(page.locator('#toast')).toContainText('议题裁决已提交')
    await expect(reviewForm.getByRole('button', { name: '提交并返回群聊复议' })).toBeInViewport()
    await expect(reviewForm.getByRole('button', { name: '全部忽略并继续' })).toBeInViewport()
    await page.waitForTimeout(120)
    const revAudit390 = await auditLayout(page)
    expect(revAudit390.issues.filter((i) => i.kind !== 'small-target').map((i) => `[${i.kind}] ${i.detail}`)).toEqual([])
    await page.screenshot({ path: join(SHOT_DIR, '02a-review-issues-390-with-toast.png') })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.waitForTimeout(300)
    await expect(reviewForm).toContainText('需求审查')
    await expect(reviewForm).toContainText('受审版本 requirements-v1')
    await expect(reviewForm.locator('.issue-card')).toHaveCount(2)
    await expect(reviewForm).toContainText('未说明审批超时后通知对象与通知渠道')
    await expect(reviewForm).toContainText('重要')
    const resolveButton = reviewForm.getByRole('button', { name: '提交并返回群聊复议' })
    const ignoreButton = reviewForm.getByRole('button', { name: '全部忽略并继续' })
    await expect(resolveButton).toBeDisabled()
    // 勾选问题 + 补充问题后提交按钮可用
    await reviewForm.locator('.issue-check').first().check()
    await expect(resolveButton).toBeEnabled()
    await expect(reviewForm).toContainText('已勾选 1 项')
    await reviewForm.locator('textarea').fill('补充：节假日审批时限需明确是否顺延')
    await expect(reviewForm).toContainText('已识别 1 条补充')
    await page.screenshot({ path: join(SHOT_DIR, '02-review-issues.png') })
    // 布局审计（审查表单，1440）
    await page.waitForTimeout(250)
    const revAudit = await auditLayout(page)
    expect(revAudit.issues.filter((i) => i.kind !== 'small-target').map((i) => `[${i.kind}] ${i.detail}`)).toEqual([])

    // 全部忽略：二次确认弹窗；先取消，再确认
    await ignoreButton.click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('忽略全部审查意见？')
    await expect(dialog).toContainText('被忽略的问题会保留在交付记录中')
    await expect(dialog).toContainText('确认后系统将自动生成设计规格和任务清单')
    await page.screenshot({ path: join(SHOT_DIR, '03-ignore-confirm.png') })
    // 弹窗布局审计（1440）
    await page.waitForTimeout(200)
    const modalAudit = await auditLayout(page)
    expect(modalAudit.issues.filter((i) => i.kind !== 'small-target').map((i) => `[${i.kind}] ${i.detail}`)).toEqual([])
    await dialog.getByRole('button', { name: '返回', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(reviewForm).toBeVisible()
    // 390 窄屏弹窗：在视口内、操作按钮可见/可点、无遮挡
    await page.setViewportSize({ width: 390, height: 844 })
    const showDetailForModal = page.getByRole('button', { name: '切换到详情' })
    if (await showDetailForModal.isVisible()) await showDetailForModal.click()
    await expect(reviewForm).toBeVisible()
    await ignoreButton.click()
    const narrowDialog = page.getByRole('dialog')
    await expect(narrowDialog).toContainText('忽略全部审查意见？')
    await page.waitForTimeout(200)
    const modalAudit390 = await auditLayout(page)
    expect(modalAudit390.issues.filter((i) => i.kind !== 'small-target').map((i) => `[${i.kind}] ${i.detail}`)).toEqual([])
    await expect(narrowDialog.getByRole('button', { name: '确认全部忽略' })).toBeInViewport()
    await page.screenshot({ path: join(SHOT_DIR, '03b-ignore-confirm-390.png') })
    await narrowDialog.getByRole('button', { name: '返回', exact: true }).click()
    await expect(narrowDialog).toHaveCount(0)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.waitForTimeout(200)
    await expect(reviewForm).toBeVisible()
    // 再次打开并确认忽略 → 自动进入设计/排程/执行
    await ignoreButton.click()
    await page.getByRole('dialog').getByRole('button', { name: '确认全部忽略' }).click()
    await expect(reviewForm).toHaveCount(0, { timeout: 20_000 })

    // 等待 shell 待批并批准 → 交付
    await openPendingApprovalViaUi(page)
    await page.locator('[data-approval-id]').first().getByRole('button', { name: /批准一次/ }).click()
    await expect(page.locator('.run-status-tag')).toContainText('已交付', { timeout: 25_000 })
    const done = await waitForRunStatus(app, runId, ['completed'], 20_000)
    expect(done.reviews.some((r: any) => r.scope === 'requirements' && r.state === 'ignored')).toBe(true)
    expect(done.deliveries).toHaveLength(1)

    // 交付页：审查轮次含被忽略问题与“已忽略”标记；忽略项汇总可见
    await page.getByRole('tab', { name: /交付/ }).click()
    const delivery = page.locator('.delivery-tab')
    await expect(delivery).toContainText('交付记录')
    await expect(delivery).toContainText('未执行测试')
    await expect(delivery).toContainText('已忽略')
    await expect(delivery).toContainText('未说明审批超时后通知对象与通知渠道')
    await expect(delivery).toContainText('用户忽略项汇总')
    await page.screenshot({ path: join(SHOT_DIR, '04-delivery-ignored.png') })

    expect(issues.pageErrors).toEqual([])
    expect(issues.consoleErrors).toEqual([])
    expect(issues.failedRequests).toEqual([])
  } finally {
    await app.close()
  }
})
