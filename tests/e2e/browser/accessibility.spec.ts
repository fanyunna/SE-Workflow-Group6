import { join } from 'node:path'
import { expect, test } from 'playwright/test'
import { singleTaskShellSteps } from '../../integration/flows.js'
import { startBrowserApp, trackPageIssues, waitForRunStatus } from './harness.js'
import { bindWorkspaceViaUi, createRunViaUi } from './ui.js'

const SHOT_DIR = join(process.cwd(), 'test-results', 'e2e-artifacts', 'accessibility')

/**
 * N04/可访问性：键盘操作（Tab/Enter/Esc）、焦点可见与归还、弹窗与抽屉焦点陷阱；
 * 状态始终“图标 + 文字”；窄屏关键控件保留文字（不仅靠颜色）。
 */
test('键盘与焦点：弹窗焦点陷阱/Esc 关闭并归还；抽屉 Esc 关闭与焦点归还；Enter 完成澄清与审批', async ({ page }) => {
  test.setTimeout(150_000)
  const app = await startBrowserApp({
    steps: singleTaskShellSteps({
      command: 'mkdir -p src && echo run >> src/run.log',
      purpose: '键盘流程验证',
      afterWrite: { path: 'src/after.ts', content: 'export const after = 1\n' },
      reviewSubject: 'CS-2',
      writePaths: ['src/'],
    }),
  })
  const issues = trackPageIssues(page)
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await bindWorkspaceViaUi(page, app, { name: 'a11y-ws' })
    const runId = await createRunViaUi(page, app, '验证键盘与焦点')
    const form = page.locator('[aria-label="需求澄清表单"]')
    await form.waitFor({ timeout: 20_000 })

    // 键盘焦点可见：Tab 聚焦首个可交互控件时出现焦点环
    await page.keyboard.press('Tab')
    const focusInfo = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null
      if (!el) return null
      const cs = getComputedStyle(el)
      return { tag: el.tagName, label: el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 20), fv: el.matches(':focus-visible'), outline: cs.outlineStyle, outlineWidth: cs.outlineWidth }
    })
    expect(focusInfo).not.toBeNull()
    expect(focusInfo!.fv, '键盘聚焦应匹配 :focus-visible').toBe(true)
    expect(focusInfo!.outline, '焦点应有可见轮廓').not.toBe('none')
    expect(parseFloat(focusInfo!.outlineWidth)).toBeGreaterThan(0)

    // 状态标签始终含图标 + 文字
    const statusTag = page.locator('.run-status-tag')
    await expect(statusTag).toContainText('等待用户')
    await expect(statusTag.locator('svg.ico')).toHaveAttribute('aria-hidden', 'true')
    await expect(statusTag.getByText('等待用户', { exact: true })).toBeVisible()

    // 键盘完成澄清：聚焦输入框，输入文字，聚焦提交按钮后按 Enter
    const textarea = form.locator('textarea').first()
    await textarea.focus()
    await page.keyboard.type('键盘提交：单任务交付')
    const submit = page.getByRole('button', { name: '提交回答' })
    await expect(submit).toBeEnabled()
    await submit.focus()
    await page.keyboard.press('Enter')
    const proposalForm = page.locator('[aria-label="方案选择表单"]')
    await proposalForm.waitFor({ timeout: 20_000 })

    // 弹窗焦点陷阱与归还：打开“取消运行”确认框 → 焦点在弹窗内；Tab 循环不逃逸；Esc 关闭后归还触发按钮
    await form.waitFor({ state: 'detached' }).catch(() => {})
    const cancelButton = page.getByRole('button', { name: '取消运行' })
    const cancelIcon = cancelButton.locator('svg.ico')
    await expect(cancelIcon).toHaveAttribute('aria-hidden', 'true')
    await expect(cancelIcon).toHaveAttribute('focusable', 'false')
    await expect(cancelIcon).toHaveCSS('stroke-width', '1.7px')
    await cancelButton.focus()
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await page.waitForTimeout(150)
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))), '打开弹窗后焦点应进入弹窗').toBe(true)
    for (let i = 0; i < 8; i += 1) {
      await page.keyboard.press('Tab')
      expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))), 'Tab 不应逃出弹窗').toBe(true)
    }
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect
      .poll(async () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('aria-label') ?? ''))
      .toBe('取消运行')
    await expect(page.locator('.run-status-tag')).toContainText('等待用户')

    // 用 API 完成方案选择，等待 Shell 待批；键盘操作待办 → 批准一次 → 完成
    const snap = await app.api<any>('GET', `/api/v1/runs/${runId}`)
    const openProposal = snap.interactions.find((i: any) => i.kind === 'proposal' && i.state === 'open')
    await app.api('POST', `/api/v1/runs/${runId}/interactions/${openProposal.interactionId}/answers`, {
      kind: 'proposal',
      expectedVersion: openProposal.version,
      payload: { action: 'select', proposalId: 'A' },
    })
    const todo = page.locator('button.todo-pill')
    await expect
      .poll(async () => (await todo.getAttribute('aria-label')) ?? '', { timeout: 20_000 })
      .toMatch(/[1-9]\d* 个待批命令/)
    await todo.focus()
    await expect(todo).toBeFocused()
    await page.keyboard.press('Enter')
    const approve = page.locator('[data-approval-id]').first().getByRole('button', { name: /批准一次/ })
    await approve.waitFor({ timeout: 15_000 })
    await approve.focus()
    await expect(approve).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.locator('.run-status-tag')).toContainText('已交付', { timeout: 25_000 })
    await waitForRunStatus(app, runId, ['completed'], 20_000)
    await page.screenshot({ path: join(SHOT_DIR, '01-keyboard-completed.png') })

    expect(issues.pageErrors).toEqual([])
    expect(issues.consoleErrors).toEqual([])
    expect(issues.failedRequests).toEqual([])
  } finally {
    await app.close()
  }
})

test('窄屏（1040 抽屉）：打开后焦点进入抽屉并循环、Esc 关闭并归还焦点、点击当前导航项关闭；390 关键控件保留文字', async ({ page }) => {
  test.setTimeout(120_000)
  const app = await startBrowserApp({ steps: [] })
  const issues = trackPageIssues(page)
  try {
    // ── 1040 抽屉 ──
    await page.setViewportSize({ width: 1040, height: 800 })
    await page.goto(app.url, { waitUntil: 'networkidle' })
    await expect(page.getByRole('heading', { name: '开始一次新的工作流' })).toBeVisible()
    expect(await page.locator('aside.sidebar').isVisible()).toBe(false)
    const toggle = page.getByRole('button', { name: '展开导航侧栏' })
    await expect(toggle.locator('svg.ico')).toHaveAttribute('aria-hidden', 'true')
    await toggle.focus()
    await page.keyboard.press('Enter')
    await expect(page.locator('aside.sidebar')).toBeVisible()
    await page.waitForTimeout(150)
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('aside.sidebar'))), '抽屉打开后焦点应进入侧栏').toBe(true)
    for (let i = 0; i < 10; i += 1) {
      await page.keyboard.press('Tab')
      expect(await page.evaluate(() => Boolean(document.activeElement?.closest('aside.sidebar'))), 'Tab 不应逃出抽屉').toBe(true)
    }
    await page.screenshot({ path: join(SHOT_DIR, '02-drawer-focus.png') })
    await page.keyboard.press('Escape')
    await expect(page.locator('aside.sidebar')).toBeHidden()
    await expect
      .poll(async () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('aria-label') ?? ''))
      .toBe('展开导航侧栏')

    // 点击当前所在导航项（工作台）也应关闭抽屉
    await page.getByRole('button', { name: '展开导航侧栏' }).click()
    await expect(page.locator('aside.sidebar')).toBeVisible()
    await page.locator('aside.sidebar').getByRole('link', { name: '工作台' }).click()
    await expect(page.locator('aside.sidebar')).toBeHidden()

    // ── 390 顶栏：待办计数、审批模式、暂停/取消保留文字（不只靠图标/颜色）──
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(250)
    const ws = await app.bindRepo('narrow-ws')
    const res = await app.api<{ runId: string }>('POST', '/api/v1/runs', { workspaceId: ws, idea: '窄屏文字验证' })
    await page.goto(`${app.url}/runs/${res.runId}`, { waitUntil: 'networkidle' })
    await page.locator('.flow-canvas').waitFor()
    const narrowToggle = page.getByRole('button', { name: '展开导航侧栏' })
    await narrowToggle.focus()
    await page.keyboard.press('Space')
    await expect(page.getByRole('button', { name: '关闭导航', exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(narrowToggle).toBeFocused()
    const todo = page.locator('button.todo-pill')
    await expect(todo).toBeVisible()
    await expect(todo).toContainText('待办')
    await expect(page.locator('.topbar .approval-mode')).toContainText('逐条审批')
    await expect(page.locator('.topbar .pause-btn')).toContainText('暂停')
    await expect(page.locator('.topbar .cancel-btn')).toContainText('取消')
    await expect(page.locator('.topbar .run-title')).toBeVisible()
    await expect(page.locator('.topbar .crumb')).toBeVisible()
    // 顶栏无横向溢出（多行布局）且所有控件在视口内
    const overflow = await page.evaluate(() => {
      const bar = document.querySelector('.topbar') as HTMLElement
      const out = Array.from(bar.children).filter((el) => getComputedStyle(el).display !== 'none').filter((el) => {
        const r = el.getBoundingClientRect()
        return r.right > window.innerWidth + 1 || r.left < -1
      }).map((el) => (el as HTMLElement).innerText.trim().slice(0, 12) || (el as HTMLElement).className)
      return { sw: bar.scrollWidth, cw: bar.clientWidth, out }
    })
    expect(overflow.sw).toBeLessThanOrEqual(overflow.cw + 1)
    expect(overflow.out).toEqual([])
    await page.screenshot({ path: join(SHOT_DIR, '03-narrow-topbar-text.png') })

    expect(issues.pageErrors).toEqual([])
    expect(issues.consoleErrors).toEqual([])
    expect(issues.failedRequests).toEqual([])
  } finally {
    await app.close()
  }
})
