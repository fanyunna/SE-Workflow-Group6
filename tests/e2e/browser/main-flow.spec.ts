import { join } from 'node:path'
import { expect, test } from 'playwright/test'
import { singleTaskShellSteps } from '../../integration/flows.js'
import { answerOpenInteraction, startBrowserApp, trackPageIssues } from './harness.js'
import {
  answerClarificationViaUi,
  bindWorkspaceViaUi,
  createRunViaUi,
  openPendingApprovalViaUi,
  selectProposalViaUi,
} from './ui.js'

const SHOT_DIR = join(process.cwd(), 'test-results', 'e2e-artifacts', 'main-flow')

/**
 * 浏览器端到端主线（真实 UI 交互，非 API 布置）：
 * R01 绑定 → R02 创建运行 → R03 澄清必答 → R04 方案选择/反馈互斥 → 群聊/需求/设计/编排/执行（Fake 脚本）
 * → R19 Shell 审批（原文/目录/发起者/理由）→ R17 交付 → R22 输出阅读（折叠工具行/只读产物）→ R27 历史入口。
 */
test('主流程：UI 绑定 → 澄清 → 方案 → 群聊 → 需求/设计 → 审批 → 交付 → 历史', async ({ page }) => {
  test.setTimeout(180_000)
  const app = await startBrowserApp({
    steps: singleTaskShellSteps({
      command: 'mkdir -p src && echo run >> src/run.log',
      purpose: '重放端到端流程',
      afterWrite: { path: 'src/after.ts', content: 'export const after = 1\n' },
      reviewSubject: 'CS-2',
      writePaths: ['src/'],
    }),
  })
  const issues = trackPageIssues(page)
  try {
    await page.setViewportSize({ width: 1440, height: 900 })

    // ── R01：通过 UI 绑定工作区 ──
    await bindWorkspaceViaUi(page, app, { name: 'lab-booking' })
    await expect(page.locator('ul[aria-label="已绑定工作区"]')).toContainText('lab-booking')
    await expect(page.locator('aside.sidebar')).toContainText('lab-booking')
    await page.screenshot({ path: join(SHOT_DIR, '01-home-bound.png') })

    // ── R02/R03：通过 UI 创建运行，主持人先提问 ──
    const runId = await createRunViaUi(page, app, '做一个实验室设备预约系统，支持审批与冲突提示。')
    const clarifyForm = page.locator('[aria-label="需求澄清表单"]')
    await clarifyForm.waitFor({ timeout: 20_000 })
    const submit = page.getByRole('button', { name: '提交回答' })
    // 必答项未填：提交禁用 + 状态提示
    await expect(submit).toBeDisabled()
    await expect(clarifyForm).toContainText('必答项未填写')
    await expect(page.locator('.run-status-tag')).toContainText('等待用户')
    await page.screenshot({ path: join(SHOT_DIR, '02-clarify-required.png') })
    // 对话面板无通用聊天输入框（只有待办 Dock 的表单控件）
    expect(await page.locator('[id$="-panel-chat"] textarea, [id$="-panel-chat"] input[type="text"]').count()).toBe(0)
    await clarifyForm.locator('textarea').first().fill('范围确认：单任务交付，先保证审批与冲突提示。')
    await expect(submit).toBeEnabled()
    await submit.click()

    // ── R04：方案 1～3 卡、选择与反馈互斥、显式确认选择 ──
    const proposalForm = page.locator('[aria-label="方案选择表单"]')
    await proposalForm.waitFor({ timeout: 20_000 })
    // 待确认期间：方案正文只在待办卡片完整展示；对话流只保留提示与工具行，不重复整段正文
    await expect(page.getByText('方案正文见下方待办卡片；请选择方案或填写意见。')).toBeVisible()
    const proposalChat = page.locator('[aria-label="公开对话"]')
    await expect(proposalChat).toContainText('提交方案')
    await expect(proposalChat).not.toContainText('适合作为端到端演示')
    await expect(proposalForm.getByRole('heading', { name: /方案 A：单任务交付/ })).toBeVisible()
    // 正文里的重复标题已被去掉：正文区仍含要点、但不重复方案标题
    await expect(proposalForm.locator('.proposal-body')).toContainText('适合作为端到端演示')
    await expect(proposalForm.locator('.proposal-body')).not.toContainText('方案 A：单任务交付')
    // 首批方案没有反馈来源说明行（不显示无信息量灰字）
    await expect(proposalForm.locator('.proposal-feedback-source')).toHaveCount(0)
    // 选择与反馈互斥：填写意见后“确认选择”禁用且“提交意见”可用
    const confirm = page.getByRole('button', { name: '确认选择', exact: true })
    const feedback = page.getByRole('button', { name: /提交意见/ })
    await expect(confirm).toBeDisabled()
    await expect(feedback).toBeDisabled()
    await proposalForm.locator('textarea').first().fill('希望更聚焦审批并发。')
    await expect(feedback).toBeEnabled()
    await expect(confirm).toBeDisabled()
    // 选择方案会清空意见并让确认可选
    await proposalForm.getByRole('button', { name: /选择此方案/ }).first().click()
    await expect(proposalForm.locator('textarea').first()).toHaveValue('')
    await expect(feedback).toBeDisabled()
    await expect(confirm).toBeEnabled()
    await page.screenshot({ path: join(SHOT_DIR, '03-proposal-selected.png') })
    await confirm.click()

    // ── 等待 Shell 待批（Fake 脚本自动推进群聊→需求→设计→编排→执行）──
    await openPendingApprovalViaUi(page)
    const approvalCard = page.locator('[data-approval-id]').first()
    await expect(approvalCard).toContainText('mkdir -p src && echo run >> src/run.log')
    await expect(approvalCard).toContainText('重放端到端流程')
    await expect(approvalCard).toContainText('worker-dev')
    await expect(approvalCard).toContainText('工作目录')
    await expect(approvalCard.getByRole('button', { name: /批准一次/ })).toBeVisible()
    await expect(approvalCard.getByRole('button', { name: /拒绝/ })).toBeVisible()
    await expect(approvalCard.getByRole('button', { name: /本次全部批准/ })).toBeVisible()
    await page.screenshot({ path: join(SHOT_DIR, '04-approval-pending.png') })
    await approvalCard.getByRole('button', { name: /批准一次/ }).click()

    // ── R17/R22：交付与只读产物（SSE 实时更新，无需刷新）──
    await expect(page.locator('.run-status-tag')).toContainText('已交付', { timeout: 25_000 })
    // 成功交付不再显示黄色“运行结束原因”横幅
    await expect(page.locator('.topbar-error')).toHaveCount(0)
    await page.getByRole('tab', { name: /交付/ }).click()
    await expect(page.getByText('交付记录').first()).toBeVisible()
    await expect(page.getByText('未执行测试').first()).toBeVisible()
    await expect(page.getByText('requirements-v1').first()).toBeVisible()
    await expect(page.getByText('design-v1').first()).toBeVisible()
    await expect(page.getByText('tasks-v1').first()).toBeVisible()
    const delivery = page.locator('.delivery-tab')
    await expect(delivery).toContainText('mkdir -p src && echo run >> src/run.log')
    await expect(delivery).toContainText('退出码 0')
    // 交付是只读清单：不提供审批/停止/发布动作
    await expect(delivery.getByRole('button', { name: /批准|拒绝|停止命令|发布|提交/ })).toHaveCount(0)
    // 没有忽略项时不渲染空的“用户忽略项汇总”分区
    await expect(page.locator('[aria-label="用户忽略项汇总"]')).toHaveCount(0)
    await page.screenshot({ path: join(SHOT_DIR, '05-delivery.png') })

    // 产物只读：无编辑/保存/重写入口，有下载；正文完整
    await page.getByRole('tab', { name: /产物/ }).click()
    await expect(page.locator('.artifacts-tab')).toContainText('任务清单')
    await expect(page.locator('.artifacts-tab')).toContainText('T-01')
    await expect(page.locator('.artifacts-tab').getByRole('button', { name: /编辑|保存|重写/ })).toHaveCount(0)
    await expect(page.locator('.artifacts-tab').getByRole('link', { name: /下载/ })).toBeVisible()
    await page.screenshot({ path: join(SHOT_DIR, '06-artifacts.png') })

    // 回到方案节点：工具行默认折叠；通过列表视图选中方案节点（等价于画布点击，且不依赖画布当前平移位置）
    await page.getByRole('tab', { name: /对话/ }).click()
    await page.getByRole('button', { name: '切换为节点列表视图' }).click()
    const proposalNode = page.locator('.node-list-item').filter({ hasText: '备选方案' }).first()
    await proposalNode.waitFor()
    await proposalNode.click()
    await expect(page.locator('.phead-title h2')).toContainText('备选方案')
    const log = page.locator('.process-log').first()
    await expect(log).toBeVisible()
    if (!(await log.evaluate((el) => el.hasAttribute('open')))) await log.locator(':scope > summary').click()
    const toolRow = page.locator('details.tool-row').first()
    await toolRow.waitFor({ timeout: 15_000 })
    await expect(toolRow).not.toHaveAttribute('open', '')
    await expect(toolRow.locator('summary')).toContainText('提交方案')
    // 折叠态不显示原始工具名（移到展开详情）
    await expect(toolRow.locator('summary')).not.toContainText('present_proposals')
    await toolRow.locator('summary').click()
    await expect(toolRow).toHaveAttribute('open', '')
    await expect(toolRow.locator('.tool-body')).toContainText('present_proposals')
    // 方案已确认后：对话流恢复完整展示当时的方案正文（待确认期间的提示与隐藏不再生效）
    await expect(page.locator('[aria-label="公开对话"]')).toContainText('适合作为端到端演示')
    await expect(page.getByText('方案正文见下方待办卡片；请选择方案或填写意见。')).toHaveCount(0)
    await page.screenshot({ path: join(SHOT_DIR, '07-proposal-node-trace.png') })

    // ── R27：终态运行页只读，提供“查看历史回放”入口 ──
    await expect(page.getByRole('button', { name: '暂停运行' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: '取消运行' })).toHaveCount(0)
    await page.getByRole('link', { name: /查看历史回放/ }).click()
    await expect(page).toHaveURL(new RegExp(`/history/${runId}`))
    await expect(page.getByText('只读回放').first()).toBeVisible()

    // 回放复用实际审批、工具和命令记录，不提供执行入口。
    const listToggle = page.getByRole('button', { name: '切换为节点列表视图' })
    if (await listToggle.isVisible()) await listToggle.click()
    await page.locator('.node-list-item').filter({ hasText: 'T-01' }).first().click()
    await page.getByRole('tab', { name: /对话/ }).click()
    const agents = page.getByRole('group', { name: '切换执行 Agent' })
    await agents.getByRole('button', { name: '编排器' }).first().click()
    await agents.getByRole('button', { name: 'T-01' }).click()
    const shellGroup = page.locator('.process-log').filter({ hasText: '执行命令' }).first()
    await expect(shellGroup).toBeVisible()
    if (!(await shellGroup.evaluate((el) => el.hasAttribute('open')))) await shellGroup.locator(':scope > summary').click()
    const shell = shellGroup.locator('.tool-row').filter({ hasText: '执行命令' }).first()
    await shell.locator('summary').click()
    await expect(shell.locator('.tool-body')).toContainText('退出码 0')
    await expect(shell.locator('.tool-body')).toContainText('src/run.log')
    await expect(page.locator('.stop-command-btn')).toHaveCount(0)

    // 页面异常/控制台错误/失败请求为空
    expect(issues.pageErrors, '未捕获页面异常').toEqual([])
    expect(issues.consoleErrors, '控制台错误').toEqual([])
    expect(issues.failedRequests, '失败的网络请求').toEqual([])
  } finally {
    await app.close()
  }
})

test('主流程变体：方案反馈生成新批次，此前批次折叠可读、显式选择新批次后才进入讨论', async ({ page }) => {
  test.setTimeout(120_000)
  const app = await startBrowserApp({
    steps: [
      { when: { role: 'host', phase: 'clarify' }, response: { text: '', toolCalls: [{ name: 'ask_user', arguments: { questions: [{ key: 'scope', prompt: '范围？', kind: 'text', required: true }] } }] } },
      // 两个方案必须分别输出正文（b1、b2），再一起提交
      { when: { role: 'host', phase: 'propose', includes: '用户已回答澄清' }, response: { text: '## 方案 A：基础版\n\n- 目标：只做预约提交。\n- 推荐理由：最小可用。' } },
      { when: { role: 'host', phase: 'propose' }, response: { text: '## 方案 B：审批版\n\n- 目标：预约 + 审批。\n- 推荐理由：覆盖完整流程。' } },
      { when: { role: 'host', phase: 'propose' }, response: { text: '', toolCalls: [{ name: 'present_proposals', arguments: { items: [{ id: 'A', title: '方案 A：基础版', blockId: 'b1' }, { id: 'B', title: '方案 B：审批版', blockId: 'b2' }] } }] } },
      // 反馈后的第二批：先写正文（形成新正文块 b3：b1 首批方案、b2 用户反馈），再单独提交方案
      { when: { role: 'host', phase: 'propose' }, response: { text: '## 方案 A：精简版\n\n- 目标：预约 + 冲突提示。\n- 代价：暂不含审批。\n- 推荐理由：回应“请精简”。' } },
      { when: { role: 'host', phase: 'propose' }, response: { text: '', toolCalls: [{ name: 'present_proposals', arguments: { items: [{ id: 'A', title: '方案 A：精简版', blockId: 'b3' }] } }] } },
    ],
  })
  const issues = trackPageIssues(page)
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await bindWorkspaceViaUi(page, app, { name: 'batch-ws' })
    const runId = await createRunViaUi(page, app, '验证方案反馈与新批次')
    await answerOpenInteraction(app, runId, 'clarification', { answers: { scope: '全部' } })
    const proposalForm = page.locator('[aria-label="方案选择表单"]')
    await proposalForm.waitFor({ timeout: 20_000 })
    // 第 1 批 2 个方案：A/B
    await expect(proposalForm.locator('.proposal-card')).toHaveCount(2)
    await expect(proposalForm).toContainText('方案 B：审批版')
    // 先把待办 Dock 滚到底（较低视口确保可滚动），再提交反馈：新批次打开时必须滚回顶部，
    // 否则会停留在旧批次滚动位置，错过新批次标题与正文开头。
    await page.setViewportSize({ width: 1440, height: 620 })
    const dock = page.locator('#interaction-dock')
    const scaled = await dock.evaluate((el) => {
      el.scrollTop = el.scrollHeight
      return { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }
    })
    expect(scaled.scrollHeight, '待办 Dock 在较低视口下应可滚动').toBeGreaterThan(scaled.clientHeight)
    expect(scaled.scrollTop, '提交反馈前 Dock 应位于底部').toBeGreaterThan(0)
    // 提交反馈 → 生成第 2 批
    await proposalForm.locator('textarea').first().fill('请精简，先不要审批。')
    await page.getByRole('button', { name: /提交意见/ }).click()
    await expect(proposalForm.locator('.proposal-card')).toHaveCount(1, { timeout: 20_000 })
    await expect(proposalForm).toContainText('方案 A：精简版')
    await expect.poll(async () => dock.evaluate((el) => el.scrollTop), { message: '新批次打开后 Dock 应滚回顶部' }).toBe(0)
    await expect(proposalForm.locator('.form-meta')).toContainText('方案批次 第 2 批')
    await expect(proposalForm.locator('.form-meta')).toBeInViewport()
    await page.setViewportSize({ width: 1440, height: 900 })
    // 当前版本来源显示 feedback 文本；此前批次折叠在 details 中可展开
    await expect(proposalForm.locator('.proposal-feedback-source')).toContainText('据最近一次反馈重新提案')
    await expect(proposalForm.locator('.proposal-feedback-source')).toContainText('请精简，先不要审批。')
    const past = proposalForm.locator('details.proposal-past')
    await expect(past).toHaveCount(1)
    await expect(past).not.toHaveAttribute('open', '')
    await past.locator('summary').click()
    await expect(past).toContainText('方案 A：基础版')
    await expect(past).toContainText('方案 B：审批版')
    await page.screenshot({ path: join(SHOT_DIR, '08-proposal-batch2.png') })
    // 未显式选择前：确认按钮仍禁用（不会自动进入讨论）
    await expect(page.getByRole('button', { name: '确认选择', exact: true })).toBeDisabled()
    expect(issues.pageErrors).toEqual([])
    expect(issues.consoleErrors).toEqual([])
  } finally {
    await app.close()
  }
})
