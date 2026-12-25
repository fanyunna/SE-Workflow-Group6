import { join } from 'node:path'
import { expect, test } from 'playwright/test'
import type { FakeStep } from '@se-workflow/test-support'
import { singleTaskShellSteps } from '../../integration/flows.js'
import { auditLayout } from './audit.js'
import { driveToPendingShellApproval, startBrowserApp, trackPageIssues, waitForRunStatus, waitSnapshot } from './harness.js'
import type { BrowserApp } from './harness.js'

const SHOT_DIR = join(process.cwd(), 'test-results', 'e2e-artifacts', 'history')

function steps(): FakeStep[] {
  return [
    ...singleTaskShellSteps({
      command: 'mkdir -p src && echo run >> src/run.log',
      purpose: '历史回放用例',
      afterWrite: { path: 'src/after.ts', content: 'export const after = 1\n' },
      reviewSubject: 'CS-2',
      writePaths: ['src/'],
    }),
    // 第二个运行（仅用于验证“活动运行等待时历史页保留返回入口”）停在澄清
    {
      when: { role: 'host', phase: 'clarify' },
      response: { text: '', toolCalls: [{ name: 'ask_user', arguments: { questions: [{ key: 'scope', prompt: '范围确认？', kind: 'text', required: true }] } }] },
    },
  ]
}

/** 直连 API 完成一次运行（历史/只读测试的前置布置）。 */
async function completedRun(app: BrowserApp, title = '实验室设备预约系统'): Promise<string> {
  const ws = await app.bindRepo('history-ws')
  const res = await app.api<{ runId: string }>('POST', '/api/v1/runs', { workspaceId: ws, idea: title })
  const runId = res.runId
  const { approvalId } = await driveToPendingShellApproval(app, runId)
  await app.api('POST', `/api/v1/approvals/${approvalId}/decisions`, { decision: 'once' })
  await waitForRunStatus(app, runId, ['completed'], 25_000)
  return runId
}

test('运行记录可取消删除、移入回收站和恢复', async ({ page }) => {
  const app = await startBrowserApp({ steps: steps() })
  try {
    const id = await completedRun(app)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.goto(`${app.url}/history`)
    const remove = page.getByRole('button', { name: /删除记录/ })
    await expect(page.locator('.history-results')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
    await remove.click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText(id)
    await expect(dialog).toHaveCSS('background-color', 'rgb(255, 255, 255)')
    await dialog.getByRole('button', { name: '取消' }).click()
    await expect(remove).toBeVisible()
    await remove.click()
    await dialog.getByRole('button', { name: '移入回收站' }).click()
    await expect(page.getByText('还没有运行记录')).toBeVisible()
    await expect(page).toHaveURL(/\/history$/)
    await page.reload()
    await page.getByRole('button', { name: '回收站' }).click()
    await expect(page.locator('.hitem')).toContainText(id)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await page.getByRole('button', { name: /恢复记录/ }).click()
    await expect(page.getByText('回收站为空')).toBeVisible()
    await page.getByRole('button', { name: '返回运行记录' }).click()
    await expect(remove).toBeVisible()
  } finally {
    await app.close()
  }
})

test('A25/R26：历史列表筛选/空态/清空；只读查询不占运行名额；历史详情只读回放、atSeq 深链与步进', async ({ page }) => {
  test.setTimeout(180_000)
  const app = await startBrowserApp({ steps: steps() })
  const issues = trackPageIssues(page)
  const requestedPaths: string[] = []
  page.on('request', (req) => {
    try {
      requestedPaths.push(new URL(req.url()).pathname)
    } catch {
      // ignore
    }
  })
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    const runId = await completedRun(app)

    // ── 历史列表 ──
    await page.goto(`${app.url}/history`, { waitUntil: 'networkidle' })
    await expect(page.getByRole('heading', { name: '查找运行' })).toBeVisible()
    const row = page.locator('.hitem').filter({ hasText: '实验室设备预约系统' })
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('history-ws')
    await expect(row).toContainText('已交付')
    // 成功交付不显示“等待/停止原因”
    await expect(row).not.toContainText('等待/停止原因')
    await page.screenshot({ path: join(SHOT_DIR, '01-history-list.png') })
    // 关键词筛选：唯一命中
    await page.locator('#hf-q').fill('实验室设备')
    await expect(page.locator('.hitem')).toHaveCount(1)
    // 无匹配 → 空态 + 清空筛选
    await page.locator('#hf-q').fill('绝不存在的关键词')
    await expect(page.getByText('没有匹配的运行记录')).toBeVisible({ timeout: 15_000 })
    await page.locator('.history-results').getByRole('button', { name: /清空筛选/ }).click()
    await expect(page.locator('.hitem')).toHaveCount(1, { timeout: 15_000 })
    // 状态筛选：勾选“已交付”仍有记录；勾选“失败”无记录
    await page.selectOption('#hf-status', 'failed')
    await expect(page.getByText('没有匹配的运行记录')).toBeVisible({ timeout: 15_000 })
    await page.selectOption('#hf-status', 'completed')
    await expect(page.locator('.hitem')).toHaveCount(1, { timeout: 15_000 })
    await page.locator('.hfilter-actions').getByRole('button', { name: /清空筛选/ }).click()

    // ── 历史详情 ──
    await row.click()
    await expect(page).toHaveURL(new RegExp(`/history/${runId}$`))
    await expect(page.locator('.history-topbar')).toContainText('只读回放')
    await expect(page.locator('.history-topbar')).toContainText('已交付')
    const meta = page.locator('.history-meta')
    await expect(meta).toContainText('history-ws')
    await expect(meta).toContainText(runId)
    await expect(meta).toContainText('耗时')
    // 默认最新视图：目标（最后一条事件）在首批窗口内并高亮；上一条可用；不再出现“未定位到当前事件”
    const targetEvent = page.locator('button.hevent.chosen')
    await expect(targetEvent).toHaveCount(1, { timeout: 20_000 })
    await expect(page.getByText('未定位到当前事件')).toHaveCount(0)
    const chosenSeq = Number(await targetEvent.getAttribute('data-seq'))
    expect(chosenSeq).toBeGreaterThan(0)
    await expect(page.getByRole('button', { name: new RegExp(`上一条事件 #\\d+`) })).toBeEnabled()
    await page.screenshot({ path: join(SHOT_DIR, '02-history-detail-latest.png') })

    // 步进“上一条”：URL 写入 atSeq，高亮与序号随动；刷新后仍定位同一事件
    const prevButton = page.getByRole('button', { name: /上一条事件 #\d+/ })
    await prevButton.click()
    await expect(page).toHaveURL(/[?&]atSeq=\d+/)
    const atSeq1 = Number(new URL(page.url()).searchParams.get('atSeq'))
    expect(atSeq1).toBeLessThan(chosenSeq)
    await expect(page.locator(`button.hevent[data-seq="${atSeq1}"]`)).toHaveClass(/chosen/)
    await page.reload({ waitUntil: 'networkidle' })
    await expect(page.locator(`button.hevent[data-seq="${atSeq1}"]`)).toHaveClass(/chosen/, { timeout: 20_000 })
    await expect(page).toHaveURL(new RegExp(`atSeq=${atSeq1}`))
    // 点击时间线事件：写入 atSeq 并选中对应节点；再“回到最新”清除 atSeq
    const someEvent = page.locator('button.hevent[data-seq]:not(.chosen)').first()
    const someSeq = Number(await someEvent.getAttribute('data-seq'))
    await someEvent.click()
    await expect(page).toHaveURL(new RegExp(`atSeq=${someSeq}`))
    const backLatest = page.getByRole('button', { name: /回到最新/ })
    await expect(backLatest).toBeVisible()
    await backLatest.click()
    await expect(page).not.toHaveURL(/atSeq=/)
    await expect(page.locator('button.hevent.chosen')).toHaveCount(1)

    // 事件族筛选：默认最新窗口之外的更早审批事件，按“审批”筛选应从最早事件检索并可见（不出现假空态）
    await page.selectOption('#tl-kind', 'approval')
    await expect(page.locator('.timeline-list button.hevent').first()).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText('没有符合筛选的事件')).toHaveCount(0)
    await expect(page.locator('.timeline-list')).toContainText('审批')
    await page.selectOption('#tl-kind', '')
    await expect(page.locator('button.hevent.chosen')).toHaveCount(1, { timeout: 15_000 })

    // 加载更早事件：首批只含最近窗口；点击后出现更早事件且目标仍保留
    const earlier = page.getByRole('button', { name: /加载更早事件/ })
    await expect(earlier).toBeVisible()
    const beforeCount = await page.locator('button.hevent[data-seq]').count()
    const minSeqBefore = await page.evaluate(() =>
      Math.min(...Array.from(document.querySelectorAll<HTMLElement>('button.hevent[data-seq]')).map((el) => Number(el.dataset.seq))),
    )
    await earlier.click()
    await expect
      .poll(async () => page.locator('button.hevent[data-seq]').count(), { timeout: 15_000 })
      .toBeGreaterThan(beforeCount)
    const minSeqAfter = await page.evaluate(() =>
      Math.min(...Array.from(document.querySelectorAll<HTMLElement>('button.hevent[data-seq]')).map((el) => Number(el.dataset.seq))),
    )
    expect(minSeqAfter).toBeLessThan(minSeqBefore)
    await expect(page.locator('button.hevent.chosen')).toHaveCount(1)

    // 只读：不提供批准/拒绝/恢复/取消/提交等动作；历史不请求当前工作区文件预览
    await expect(page.locator('.history-topbar').getByRole('button', { name: /恢复|取消运行|批准一次|拒绝/ })).toHaveCount(0)
    await expect(page.locator('.panels > .panel').getByRole('button', { name: /恢复|取消运行|批准一次|拒绝|提交回答|提交裁决/ })).toHaveCount(0)
    expect(requestedPaths.some((p) => p.includes('/files/preview')), '历史回放不应请求当前工作区文件预览').toBe(false)

    // 审批标签只读；交付标签无停止/发布动作
    await page.getByRole('tab', { name: /审批/ }).click()
    const approvalsTab = page.locator('.approvals-tab')
    await expect(approvalsTab).toContainText('只读回放 · 不提供批准、拒绝或复用命令。')
    await expect(approvalsTab.locator('.approval-card[data-approval-state="consumed"]')).toHaveCount(1)
    await expect(approvalsTab.getByRole('button', { name: /停止命令|批准一次|拒绝/ })).toHaveCount(0)
    await page.getByRole('tab', { name: /交付/ }).click()
    const delivery = page.locator('.delivery-tab')
    await expect(delivery).toContainText('交付记录')
    await expect(delivery).toContainText('未执行测试')
    await expect(delivery.getByRole('button', { name: /停止命令|发布|合并|提交/ })).toHaveCount(0)
    await page.screenshot({ path: join(SHOT_DIR, '03-history-delivery.png') })

    // 页面异常/控制台错误/失败请求为空
    expect(issues.pageErrors).toEqual([])
    expect(issues.consoleErrors).toEqual([])
    expect(issues.failedRequests).toEqual([])
  } finally {
    await app.close()
  }
})

test('A27/R27：历史详情窄屏（390）自动切详情；时间线列表可见；未知 runId 错误态与返回入口', async ({ page }) => {
  test.setTimeout(150_000)
  const app = await startBrowserApp({ steps: steps() })
  const issues = trackPageIssues(page)
  try {
    const runId = await completedRun(app)
    // ── 390 历史详情：默认 map（时间线 + 画布）；时间线列表必须有可浏览高度 ──
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${app.url}/history/${runId}`, { waitUntil: 'networkidle' })
    await expect(page.locator('.history-topbar')).toContainText('只读回放')
    const timelineList = page.locator('.timeline-list')
    await timelineList.waitFor()
    await expect
      .poll(async () => (await timelineList.boundingBox())?.height ?? 0, { timeout: 15_000 })
      .toBeGreaterThan(120)
    const eventButtons = page.locator('.timeline-list button.hevent')
    await expect(eventButtons.first()).toBeVisible()
    await page.screenshot({ path: join(SHOT_DIR, '04-history-390-map.png') })
    // 布局审计（390 历史 map）：无溢出/控件错位
    await page.waitForTimeout(300)
    const mapAudit = await auditLayout(page)
    expect(
      mapAudit.issues.filter((i) => i.kind !== 'small-target').map((i) => `[${i.kind}] ${i.detail}`),
      'history map 布局问题',
    ).toEqual([])
    // 点击带节点的事件（当前高亮事件）：切到详情面板（选中节点自动回详情），URL 写入 atSeq
    await page.locator('button.hevent.chosen').click()
    await expect(page).toHaveURL(/[?&]atSeq=\d+/)
    await expect(page.locator('.panels > .panel')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('.flow-canvas')).toBeHidden()
    await page.waitForTimeout(300)
    const detailAudit = await auditLayout(page)
    expect(
      detailAudit.issues.filter((i) => i.kind !== 'small-target').map((i) => `[${i.kind}] ${i.detail}`),
      'history detail 布局问题',
    ).toEqual([])
    await page.screenshot({ path: join(SHOT_DIR, '05-history-390-detail.png') })
    // 点击“流程”可回到时间线/画布
    await page.getByRole('button', { name: /切换到流程/ }).click()
    await expect(page.locator('.flow-canvas')).toBeVisible()
    await expect(page.locator('.timeline-list')).toBeVisible()

    // ── 未知 runId：错误态与返回入口；页面不崩溃 ──
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${app.url}/history/W-NOT-EXIST`, { waitUntil: 'networkidle' })
    await expect(page.getByText('只读回放不可用')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('.error-banner')).toContainText('历史回放加载失败')
    await expect(page.getByRole('link', { name: /运行历史/ }).first()).toBeVisible()
    await page.screenshot({ path: join(SHOT_DIR, '06-history-unknown.png') })
    expect(issues.pageErrors).toEqual([])
    // 未知运行的历史请求会产生预期 404（浏览器 console 记录）；不应有其他失败请求
    expect(issues.failedRequests.filter((r) => r.startsWith('HTTP 404 GET'))).not.toEqual([])
    expect(issues.failedRequests.filter((r) => !r.startsWith('HTTP 404 GET'))).toEqual([])
  } finally {
    await app.close()
  }
})

test('A25/R26：活动运行等待时，历史页保留“返回当前运行”入口且不占用第二个名额', async ({ page }) => {
  test.setTimeout(120_000)
  const app = await startBrowserApp({ steps: steps() })
  const issues = trackPageIssues(page)
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    const doneRunId = await completedRun(app, '已完成的运行')
    // 再起一个活动运行并停在澄清
    const ws = await app.bindRepo('history-ws')
    const active = await app.api<{ runId: string }>('POST', '/api/v1/runs', { workspaceId: ws, idea: '活动运行' })
    await waitSnapshot(app, active.runId, (s) => (s.interactions ?? []).some((i: any) => i.kind === 'clarification' && i.state === 'open'), 'clarify')

    await page.goto(`${app.url}/history`, { waitUntil: 'networkidle' })
    const back = page.getByRole('link', { name: /返回当前运行/ })
    await expect(back).toBeVisible({ timeout: 15_000 })
    await expect(back).toHaveAttribute('href', `/runs/${active.runId}`)
    // 列表包含已完成与进行中记录
    await expect(page.locator('.hitem')).toHaveCount(2)
    await expect(page.locator('.hitem').filter({ hasText: '已完成的运行' })).toContainText('已交付')
    await expect(page.locator('.hitem').filter({ hasText: '活动运行' })).toContainText('等待用户')
    // 历史详情顶栏同样保留返回当前运行入口（只读，无审批动作）
    await page.goto(`${app.url}/history/${doneRunId}`, { waitUntil: 'networkidle' })
    await expect(page.getByRole('link', { name: /返回当前运行/ })).toBeVisible()
    await expect(page.locator('.history-topbar').getByRole('button', { name: /批准|拒绝|取消运行/ })).toHaveCount(0)
    // 浏览历史不改变活动运行状态，也不挤占名额
    const still = await app.api<any>('GET', `/api/v1/runs/${active.runId}`)
    expect(still.status).toBe('waiting')
    expect((await app.api<any>('GET', '/api/v1/runs/active')).active?.runId).toBe(active.runId)
    expect(issues.pageErrors).toEqual([])
    expect(issues.consoleErrors).toEqual([])
    expect(issues.failedRequests).toEqual([])
  } finally {
    await app.close()
  }
})
