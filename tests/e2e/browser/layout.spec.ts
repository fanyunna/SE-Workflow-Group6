import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'playwright/test'
import { singleTaskShellSteps } from '../../integration/flows.js'
import { auditLayout, formatAudit } from './audit.js'
import type { LayoutAuditResult } from './audit.js'
import {
  answerOpenInteraction,
  startBrowserApp,
  trackPageIssues,
  waitForRunStatus,
  waitSnapshot,
} from './harness.js'
import type { BrowserApp } from './harness.js'

const SHOT_DIR = join(process.cwd(), 'test-results', 'e2e-artifacts', 'layout')
mkdirSync(SHOT_DIR, { recursive: true })

const VIEWPORTS = [
  { name: '1440x900', width: 1440, height: 900, sidebarVisible: true, ratio: 0.45 },
  { name: '1280x800', width: 1280, height: 800, sidebarVisible: true, ratio: 0.45 },
  { name: '1040x800', width: 1040, height: 800, sidebarVisible: false, ratio: 0.44 },
  { name: '760x900', width: 760, height: 900, sidebarVisible: false, ratio: null },
  { name: '390x844', width: 390, height: 844, sidebarVisible: false, ratio: null },
] as const

function makeSteps(): ReturnType<typeof singleTaskShellSteps> {
  return singleTaskShellSteps({
    command: 'mkdir -p src && echo run >> src/run.log',
    purpose: '布局审计：执行受控命令',
    afterWrite: { path: 'src/after.ts', content: 'export const after = 1\n' },
    reviewSubject: 'CS-2',
    writePaths: ['src/'],
  })
}

interface AuditRecord {
  state: string
  result: LayoutAuditResult
}

/**
 * 布局/视觉审计：五档视口 × 首页（空/已绑定/活动运行）、运行页（澄清/方案/待批/交付）、
 * 历史（列表/详情）与设置（角色/供应商/模型）均无横向溢出、交互控件无越界/裁切/遮挡、
 * 非可滚动容器文本无横向裁切、无 <12px 文本；另断言侧栏、分栏比例、历史列宽与窄屏排布。
 * 审计不做对齐/错位与纵向越界（交互控件被纵向裁切除外）检查，相关人工项见文档。
 * 视觉截图写入 `test-results/e2e-artifacts/layout/` 供人工复核。
 */
for (const vp of VIEWPORTS) {
  test(`布局 ${vp.name}：各页面无横向溢出、控件不越界/不遮挡、状态与分栏符合规范`, async ({ page }) => {
    test.setTimeout(150_000)
    const app: BrowserApp = await startBrowserApp({ steps: makeSteps() })
    const issues = trackPageIssues(page)
    const records: AuditRecord[] = []
    const failures: string[] = []
    const narrow = vp.width <= 760
    try {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      const audit = async (state: string): Promise<void> => {
        await page.waitForTimeout(220)
        const result = await auditLayout(page)
        records.push({ state, result })
        await page.screenshot({ path: join(SHOT_DIR, `${vp.name}-${state}.png`) })
        const meaningful = result.issues.filter((i) => i.kind !== 'small-target')
        if (meaningful.length > 0) {
          failures.push(`【${state}】\n${formatAudit({ ...result, issues: meaningful })}`)
        }
      }

      // 1) 空首页
      await page.goto(app.url, { waitUntil: 'networkidle' })
      await page.getByRole('heading', { name: '开始一次新的工作流' }).waitFor()
      await audit('home-empty')

      // 2) 绑定工作区后首页
      await app.bindRepo('lab-booking')
      await page.reload({ waitUntil: 'networkidle' })
      await page.locator('ul[aria-label="已绑定工作区"]').waitFor()
      await audit('home-bound')

      // 3) 创建运行 → 首页活动运行卡片
      const runId = await app.createRun('实验室设备预约系统')
      await waitSnapshot(
        app,
        runId,
        (s) => (s.interactions ?? []).some((i: any) => i.kind === 'clarification' && i.state === 'open'),
        'clarify',
      )
      await page.reload({ waitUntil: 'networkidle' })
      await page.getByRole('link', { name: /继续运行/ }).waitFor()
      await audit('home-active')

      // 4) 运行页：澄清
      await page.goto(`${app.url}/runs/${runId}`, { waitUntil: 'networkidle' })
      await page.locator('.flow-canvas').waitFor()
      await page.reload({ waitUntil: 'networkidle' })
      await page.locator('.flow-canvas').waitFor()
      const clarifyNode = page.locator('.flow-node[data-node-kind="clarify"]').first()
      const nodeIcon = clarifyNode.locator('.fn-icon svg.ico')
      await expect(nodeIcon).toHaveAttribute('aria-hidden', 'true')
      await expect(clarifyNode.locator('.fn-status')).toHaveText(/\S/)
      const iconFits = await clarifyNode.evaluate((node) => {
        const icon = node.querySelector('.fn-icon svg')!.getBoundingClientRect()
        const title = node.querySelector('.fn-title')!.getBoundingClientRect()
        const bounds = node.getBoundingClientRect()
        return icon.width > 0 && icon.height > 0 && icon.left >= bounds.left
          && icon.right <= title.left && icon.top >= bounds.top && icon.bottom <= bounds.bottom
      })
      expect(iconFits, '节点图标应留在卡片内并与标题分开').toBe(true)
      if (narrow) {
        await audit('run-clarify-map')
        await page.getByRole('button', { name: '切换到详情' }).click()
      }
      await page.locator('[aria-label="需求澄清表单"]').waitFor()
      await audit('run-clarify')

      // 5) 方案
      await answerOpenInteraction(app, runId, 'clarification', { answers: { scope: '单任务' } })
      await waitSnapshot(
        app,
        runId,
        (s) => (s.interactions ?? []).some((i: any) => i.kind === 'proposal' && i.state === 'open'),
        'proposal',
      )
      await page.locator('[aria-label="方案选择表单"]').waitFor({ timeout: 15_000 })
      await audit('run-proposal')

      // 6) 选择方案 → 等 Shell 待批
      await answerOpenInteraction(app, runId, 'proposal', { action: 'select', proposalId: 'A' })
      const pending = await waitSnapshot(
        app,
        runId,
        (s) => (s.approvals ?? []).some((a: any) => a.kind === 'shell' && a.state === 'pending'),
        'shell pending',
      )
      const approvalId = pending.approvals.find((a: any) => a.kind === 'shell' && a.state === 'pending').approvalId
      await page.waitForTimeout(350)
      const todoPill = page.locator('button.todo-pill')
      if (await todoPill.isVisible()) await todoPill.click()
      const approval = page.locator(`[data-approval-id="${approvalId}"]`)
      const approveOnce = approval.getByRole('button', { name: `批准一次 ${approvalId}` })
      await expect(approveOnce).toBeVisible()
      await expect(approveOnce.locator('svg.ico')).toHaveAttribute('aria-hidden', 'true')
      await expect(approveOnce).toBeInViewport()
      await audit('run-approval')

      // 7) 批准 → 交付
      await app.api('POST', `/api/v1/approvals/${approvalId}/decisions`, { decision: 'once' })
      await waitForRunStatus(app, runId, ['completed'], 20_000)
      await page.reload({ waitUntil: 'networkidle' })
      if (narrow) {
        const detailBtn = page.getByRole('button', { name: '切换到详情' })
        if (await detailBtn.isVisible()) await detailBtn.click()
      }
      await page.getByRole('tab', { name: /交付/ }).click()
      await page.getByText('交付记录').first().waitFor()
      await audit('run-delivery')

      // 8) 历史列表、详情
      await page.goto(`${app.url}/history`, { waitUntil: 'networkidle' })
      await page.getByRole('heading', { name: '查找运行' }).waitFor()
      await audit('history-list')
      // 窄屏历史列表：状态/阶段/耗时移到标题下方一行，标题区不再被右侧固定列挤压
      const hlist = await page.evaluate(() => {
        const item = document.querySelector('.hitem')
        const main = item?.querySelector('.hitem-main')?.getBoundingClientRect()
        const side = item?.querySelector('.hitem-side')?.getBoundingClientRect()
        return {
          itemWidth: item?.getBoundingClientRect().width ?? 0,
          mainWidth: main?.width ?? 0,
          mainBottom: main?.bottom ?? 0,
          sideTop: side?.top ?? 0,
        }
      })
      if (vp.width <= 760) {
        expect(hlist.sideTop, '≤760 历史列表状态/阶段/耗时应在标题下方').toBeGreaterThanOrEqual(hlist.mainBottom - 1)
        expect(hlist.mainWidth, '窄屏标题区应占满主要内容宽').toBeGreaterThan(hlist.itemWidth * 0.75)
      }
      await page.goto(`${app.url}/history/${runId}`, { waitUntil: 'networkidle' })
      await page.waitForTimeout(900)
      await audit('history-detail')
      // 时间线列表必须有可浏览高度（修复 ≤1270 被筛选头挤到 25px/12px 的问题）
      const timelineListHeight = (await page.locator('.timeline-list').boundingBox())?.height ?? 0
      expect(timelineListHeight, '历史详情时间线列表高度').toBeGreaterThan(110)
      await expect(page.locator('button.hevent.chosen')).toHaveCount(1)
      // 历史页优先给画布 60%，详情保留至少 400px。
      const hdetail = await page.evaluate(() => {
        const timeline = document.querySelector('.timeline-panel')?.getBoundingClientRect()
        const canvas = document.querySelector('.history-panels > .canvas')?.getBoundingClientRect()
        const detail = document.querySelector('.history-panels > .panel')?.getBoundingClientRect()
        return {
          timelineWidth: timeline?.width ?? 0,
          timelineTop: timeline?.top ?? 0,
          canvasTop: canvas?.top ?? 0,
          canvasWidth: canvas?.width ?? 0,
          detailWidth: detail?.width ?? 0,
        }
      })
      if (vp.width >= 1280) {
        expect(hdetail.timelineWidth).toBeCloseTo(240, 0)
        expect(hdetail.detailWidth).toBeCloseTo(Math.max(400, (hdetail.canvasWidth + hdetail.detailWidth) * 0.4), 0)
        expect(hdetail.canvasWidth).toBeGreaterThanOrEqual(320)
      } else if (vp.width === 1040) {
        expect(hdetail.timelineTop, '≤1270 时间线应移到画布/详情上方').toBeLessThan(hdetail.canvasTop)
      }

      // 9) 设置：角色模板 / 供应商 / 模型
      await page.goto(`${app.url}/settings`, { waitUntil: 'networkidle' })
      await page.getByRole('tab', { name: /角色模板/ }).waitFor()
      await audit('settings')
      await page.getByRole('tab', { name: /供应商/ }).click()
      await page.waitForTimeout(300)
      await audit('settings-providers')
      await page.getByRole('tab', { name: /模型/ }).click()
      await page.waitForTimeout(300)
      await audit('settings-models')

      // ── 几何断言 ──
      for (const { state, result } of records) {
        expect(result.metrics.doc.scrollWidth, `${state} 文档横向溢出`).toBeLessThanOrEqual(vp.width + 1)
        expect(result.metrics.doc.bodyScrollWidth, `${state} body 横向溢出`).toBeLessThanOrEqual(vp.width + 1)
      }
      // 侧栏：桌面 218px 可见；≤1050 隐藏为抽屉并把整宽留给主区域
      const home = records.find((r) => r.state === 'home-empty')!.result
      if (vp.sidebarVisible) {
        expect(home.metrics.sidebar, '桌面侧栏应可见').not.toBeNull()
        expect(home.metrics.sidebar!.visible).toBe(true)
        expect(home.metrics.sidebar!.width).toBe(218)
      } else {
        expect(home.metrics.sidebar?.visible ?? false, '≤1050 时侧栏应收起为抽屉').toBe(false)
      }
      // 运行页分栏比例：桌面 45/55（≤1050 为 44/56）；≤760 单面板整宽
      const runClarify = records.find((r) => r.state === 'run-clarify')!.result
      if (vp.ratio != null) {
        expect(runClarify.metrics.panels.length, '桌面应为画布+详情两栏').toBe(2)
        const total = runClarify.metrics.panels[0]!.width + runClarify.metrics.panels[1]!.width
        expect(runClarify.metrics.panels[0]!.width / total, '画布/详情分栏比例').toBeCloseTo(vp.ratio, 1)
        expect(runClarify.metrics.panels[0]!.left, '主区域从侧栏右侧开始').toBe(vp.sidebarVisible ? 218 : 0)
      } else {
        expect(runClarify.metrics.panels.length, '窄屏单面板').toBe(1)
        expect(runClarify.metrics.panels[0]!.width, '窄屏面板应占满视口').toBe(vp.width)
      }

      // 页面错误/控制台错误/失败请求应为空
      expect(issues.pageErrors, '未捕获页面异常').toEqual([])
      expect(issues.consoleErrors, '控制台错误').toEqual([])
      expect(issues.failedRequests, '失败的网络请求').toEqual([])

      expect(failures, `布局审计失败：\n${failures.join('\n')}`).toEqual([])
    } finally {
      await app.close()
    }
  })
}

test('侧栏收起/展开与 ≤1050 抽屉：主区域不被压成 0 宽，导航后抽屉自动关闭', async ({ page }) => {
  test.setTimeout(120_000)
  const app = await startBrowserApp({ steps: makeSteps() })
  const issues = trackPageIssues(page)
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(app.url, { waitUntil: 'networkidle' })
    await page.getByRole('heading', { name: '开始一次新的工作流' }).waitFor()
    const mainBox = async (): Promise<{ x: number; width: number }> =>
      (await page.locator('main.main').boundingBox()) as { x: number; width: number }

    // 桌面：收起侧栏后主区域占满整宽、内容仍可见
    expect(await mainBox()).toMatchObject({ x: 218, width: 1222 })
    const desktopToggle = page.getByRole('button', { name: '收起导航侧栏' })
    await expect(desktopToggle.locator('svg.ico')).toHaveAttribute('aria-hidden', 'true')
    await desktopToggle.focus()
    await page.keyboard.press('Enter')
    await page.waitForTimeout(300)
    expect(await page.locator('aside.sidebar').isVisible()).toBe(false)
    expect(await mainBox()).toMatchObject({ x: 0, width: 1440 })
    await expect(page.getByRole('heading', { name: '开始一次新的工作流' })).toBeVisible()
    // 展开恢复
    await page.getByRole('button', { name: '展开导航侧栏' }).click()
    await page.waitForTimeout(300)
    expect(await mainBox()).toMatchObject({ x: 218, width: 1222 })

    // 1040：侧栏为抽屉；打开后导航跳转并自动关闭
    await page.setViewportSize({ width: 1040, height: 800 })
    await page.waitForTimeout(250)
    expect(await page.locator('aside.sidebar').isVisible()).toBe(false)
    expect(await mainBox()).toMatchObject({ x: 0, width: 1040 })
    await page.getByRole('button', { name: '展开导航侧栏' }).click()
    await page.waitForTimeout(300)
    const drawer = await page.locator('aside.sidebar').boundingBox()
    expect(drawer).not.toBeNull()
    expect(drawer!.x).toBe(0)
    expect(drawer!.width).toBeGreaterThanOrEqual(220)
    await expect(page.getByRole('link', { name: /运行历史/ }).first()).toBeVisible()
    // 点侧栏内导航：跳到 /history 且抽屉关闭
    await page.locator('aside.sidebar').getByRole('link', { name: /运行历史/ }).click()
    await expect(page).toHaveURL(/\/history$/)
    await page.waitForTimeout(350)
    expect(await page.locator('aside.sidebar').isVisible()).toBe(false)
    await expect(page.getByRole('heading', { name: '运行历史' })).toBeVisible()

    // 390：抽屉打开后可通过关闭按钮关闭
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(250)
    await page.getByRole('button', { name: '展开导航侧栏' }).click()
    await page.waitForTimeout(300)
    const closeNav = page.locator('aside.sidebar').getByRole('button', { name: '关闭导航', exact: true })
    await expect(closeNav).toBeVisible()
    await closeNav.click()
    await page.waitForTimeout(350)
    expect(await page.locator('aside.sidebar').isVisible()).toBe(false)

    expect(issues.pageErrors).toEqual([])
    expect(issues.consoleErrors).toEqual([])
  } finally {
    await app.close()
  }
})

test('≤760 画布/详情切换：默认图，选中节点自动进详情，流程/详情按钮可往返，列表视图可键盘操作', async ({ page }) => {
  test.setTimeout(120_000)
  const app = await startBrowserApp({ steps: makeSteps() })
  const issues = trackPageIssues(page)
  try {
    const runId = await app.createRun('窄屏切换测试')
    await waitSnapshot(
      app,
      runId,
      (s) => (s.interactions ?? []).some((i: any) => i.kind === 'clarification' && i.state === 'open'),
      'clarify',
    )
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${app.url}/runs/${runId}`, { waitUntil: 'networkidle' })
    await page.locator('.flow-canvas').waitFor()
    // 默认显示画布、隐藏详情
    expect(await page.locator('.flow-canvas').isVisible()).toBe(true)
    expect(await page.locator('.panels > .panel').isVisible()).toBe(false)
    await expect(page.getByRole('button', { name: '切换到详情' })).toBeVisible()

    // 点击画布节点 → 自动切到详情，显示该节点内容与待办表单
    await page.locator('.flow-canvas [data-node-id]').first().click()
    await page.locator('[aria-label="需求澄清表单"]').waitFor()
    expect(await page.locator('.flow-canvas').isVisible()).toBe(false)
    expect(await page.locator('.panels > .panel').isVisible()).toBe(true)
    await page.screenshot({ path: join(SHOT_DIR, '390-narrow-node-to-detail.png') })

    // 顶部“流程”切回画布；再“详情”切回
    await page.getByRole('button', { name: '切换到流程' }).click()
    await page.waitForTimeout(250)
    expect(await page.locator('.flow-canvas').isVisible()).toBe(true)
    await page.getByRole('button', { name: '切换到详情' }).click()
    await page.waitForTimeout(250)
    expect(await page.locator('.panels > .panel').isVisible()).toBe(true)

    // 列表视图（键盘可达）：跳转到 760 宽，切换列表、聚焦节点按钮并以 Enter 选择
    await page.setViewportSize({ width: 760, height: 900 })
    await page.getByRole('button', { name: '切换到流程' }).click()
    await page.waitForTimeout(250)
    await page.getByRole('button', { name: '切换为节点列表视图' }).click()
    const nodeButton = page.locator('.node-list-item[data-node-id]').first()
    await nodeButton.waitFor()
    await nodeButton.focus()
    await page.keyboard.press('Enter')
    await page.waitForTimeout(300)
    // 窄屏选中节点自动进入详情
    await expect(page.locator('.panels > .panel')).toBeVisible()
    await expect(page.locator('[aria-label="需求澄清表单"]')).toBeVisible()
    // 切回画布：列表视图下切换回流程图
    await page.getByRole('button', { name: '切换到流程' }).click()
    await page.waitForTimeout(250)
    await page.getByRole('button', { name: '切换为流程图视图' }).click()
    await page.locator('.flow-wrap').waitFor()
    await expect(page.locator('.flow-canvas [data-node-id]').first()).toBeVisible()

    expect(issues.pageErrors).toEqual([])
    expect(issues.consoleErrors).toEqual([])
  } finally {
    await app.close()
  }
})


test('系统深浅模式切换时，运行和回放画布始终为浅色', async ({ page }) => {
  const app = await startBrowserApp({ steps: makeSteps() })
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await app.bindRepo('light-ws')
    const runId = await app.createRun('画布背景')
    await waitSnapshot(app, runId, (s) => (s.interactions ?? []).some((item: { state: string }) => item.state === 'open'), 'clarify')
    for (const route of ['runs', 'history']) {
      await page.emulateMedia({ colorScheme: 'dark' })
      await page.goto(`${app.url}/${route}/${runId}`)
      for (const colorScheme of ['dark', 'light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme })
        await expect(page.locator('.react-flow')).toHaveCSS('color-scheme', 'light')
        await expect(page.locator('.react-flow__background')).toHaveCSS('background-color', 'rgb(248, 250, 254)')
      }
    }
  } finally {
    await app.close()
  }
})

test('顶栏多宽度不溢出：360～1440 下运行/首页/历史/设置顶栏控件不越界，窄屏保留文字', async ({ page }) => {
  test.setTimeout(150_000)
  const app = await startBrowserApp({ steps: makeSteps() })
  const issues = trackPageIssues(page)
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(app.url, { waitUntil: 'networkidle' })
    await app.bindRepo('sweep-ws')
    const runId = await app.createRun('顶栏宽度扫描')
    await waitSnapshot(app, runId, (s) => (s.interactions ?? []).some((i: any) => i.kind === 'clarification' && i.state === 'open'), 'clarify')
    const widths = [360, 390, 420, 480, 540, 600, 601, 640, 700, 760, 761, 820, 900, 1040, 1280, 1440]
    const pages: Array<{ label: string; path: string; wait: string }> = [
      { label: 'run', path: `/runs/${runId}`, wait: '.flow-canvas' },
      { label: 'home', path: '/', wait: '[aria-label="当前活动运行"]' },
      { label: 'history-list', path: '/history', wait: 'h1' },
      { label: 'history-detail', path: `/history/${runId}`, wait: '.history-topbar' },
      { label: 'settings', path: '/settings', wait: '.settings-note' },
    ]
    for (const target of pages) {
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto(`${app.url}${target.path}`, { waitUntil: 'networkidle' })
      await page.locator(target.wait).first().waitFor({ timeout: 15_000 })
      for (const w of widths) {
        await page.setViewportSize({ width: w, height: 844 })
        await page.waitForTimeout(90)
        const info = await page.evaluate(() => {
          const bar = document.querySelector('.topbar') as HTMLElement | null
          if (!bar) return null
          const bad = Array.from(bar.children)
            .filter((el) => getComputedStyle(el).display !== 'none')
            .filter((el) => {
              const r = el.getBoundingClientRect()
              return r.width > 0 && (r.right > window.innerWidth + 1 || r.left < -1)
            })
            .map((el) => (el as HTMLElement).innerText.replace(/\s+/g, ' ').trim().slice(0, 14) || (el as HTMLElement).className)
          return { cw: bar.clientWidth, sw: bar.scrollWidth, bad, docSw: document.documentElement.scrollWidth }
        })
        expect(info, `${target.label} @${w} 顶栏缺失`).not.toBeNull()
        expect(info!.sw, `${target.label} @${w} 顶栏横向溢出`).toBeLessThanOrEqual(info!.cw + 1)
        expect(info!.bad, `${target.label} @${w} 控件越出视口`).toEqual([])
        expect(info!.docSw, `${target.label} @${w} 文档横向溢出`).toBeLessThanOrEqual(w + 1)
      }
    }
    expect(issues.pageErrors).toEqual([])
    expect(issues.consoleErrors).toEqual([])
    expect(issues.failedRequests).toEqual([])
  } finally {
    await app.close()
  }
})

test('画布随窗口缩放重新定位：390↔1440 往返后当前节点仍在画布视口内', async ({ page }) => {
  test.setTimeout(120_000)
  const app = await startBrowserApp({ steps: makeSteps() })
  try {
    const runId = await app.createRun('画布缩放定位')
    await waitSnapshot(app, runId, (s) => (s.interactions ?? []).some((i: any) => i.kind === 'clarification' && i.state === 'open'), 'clarify')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${app.url}/runs/${runId}`, { waitUntil: 'networkidle' })
    await page.locator('.flow-canvas').waitFor()
    const withinCanvas = async (): Promise<{ ok: boolean; node?: number[]; canvas?: number[] }> => {
      await page.waitForTimeout(450)
      return await page.evaluate(() => {
        const node = document.querySelector('.flow-node.selected') as HTMLElement | null
        const canvas = document.querySelector('.flow-wrap') as HTMLElement | null
        if (!node || !canvas) return { ok: false }
        const n = node.getBoundingClientRect()
        const c = canvas.getBoundingClientRect()
        const ok = n.left >= c.left - 2 && n.right <= c.right + 2 && n.top >= c.top - 2 && n.bottom <= c.bottom + 2
        return { ok, node: [Math.round(n.left), Math.round(n.top), Math.round(n.right), Math.round(n.bottom)], canvas: [Math.round(c.left), Math.round(c.top), Math.round(c.right), Math.round(c.bottom)] }
      })
    }
    expect((await withinCanvas()).ok, '390 初始当前节点应在画布内').toBe(true)
    await page.setViewportSize({ width: 1440, height: 900 })
    expect((await withinCanvas()).ok, '放大到 1440 后当前节点应在画布内').toBe(true)
    await page.setViewportSize({ width: 390, height: 844 })
    expect((await withinCanvas()).ok, '缩回 390 后当前节点应在画布内').toBe(true)
  } finally {
    await app.close()
  }
})

test('历史回放双侧拖动、收起、刷新、键盘与窄屏恢复', async ({ page }) => {
  const app = await startBrowserApp({ steps: makeSteps() })
  try {
    await page.setViewportSize({ width: 1920, height: 1080 })
    await app.bindRepo('history-resize')
    const id = await app.createRun('历史分栏')
    await page.goto(`${app.url}/history/${id}`)
    const left = page.getByRole('separator', { name: '调整事件时间线宽度' })
    const right = page.getByRole('separator', { name: '调整节点详情宽度' })
    const width = (selector: string) => page.locator(selector).evaluate(el => Math.round(el.getBoundingClientRect().width))
    const timeline = () => width('.timeline-panel')
    const detail = () => width('.history-panels > .panel')
    const toggle = (name: string) => page.getByRole('button', { name, exact: true }).click()
    await left.waitFor()
    expect(await timeline()).toBe(240)
    expect(await detail()).toBe(Math.round((await width('.history-panels')) * 0.4))
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1920)
    async function drag(divider: typeof left, delta: number) {
      const box = (await divider.boundingBox())!
      const x = box.x + box.width / 2
      await page.mouse.move(x, box.y + 140)
      await page.mouse.down()
      await page.mouse.move(x + delta, box.y + 140, { steps: 8 })
      await page.mouse.up()
    }
    await drag(left, 80)
    expect(await timeline()).toBe(320)
    const initial = await detail()
    await drag(right, -100)
    expect(await detail()).toBe(initial + 100)
    await toggle('收起事件时间线')
    expect(await timeline()).toBe(0)
    expect(await detail()).toBe(initial + 100)
    await toggle('收起节点详情')
    expect(await width('.history-panels > .canvas')).toBe(await width('.history-detail'))
    await page.reload()
    await expect(page.getByRole('button', { name: '展开节点详情' })).toBeVisible()
    await expect(left).toHaveCount(0)
    await expect(right).toHaveCount(0)
    const sidebarHandle = page.getByRole('separator', { name: '拖动调节侧栏宽度' })
    await expect(sidebarHandle).toBeVisible()
    await expect(page.getByRole('separator')).toHaveCount(1)
    const handleBox = (await sidebarHandle.boundingBox())!
    expect(handleBox.x + handleBox.width).toBe((await page.locator('main').boundingBox())!.x)
    await page.setViewportSize({ width: 760, height: 900 })
    await expect(page.locator('.history-toggles')).toBeHidden()
    await page.setViewportSize({ width: 1920, height: 1080 })
    await toggle('展开事件时间线')
    expect(await timeline()).toBe(320)
    expect(await detail()).toBe(0)
    await toggle('展开节点详情')
    expect(await detail()).toBe(initial + 100)
    await left.press('ArrowLeft')
    await right.press('ArrowRight')
    expect(await timeline()).toBe(304)
    expect(await detail()).toBe(initial + 84)
    await left.press('Enter')
    await right.dblclick()
    expect(await timeline()).toBe(240)
    expect(await detail()).toBe(Math.round((await width('.history-panels')) * 0.4))
    await page.setViewportSize({ width: 1040, height: 800 })
    await expect(left).toBeHidden()
    await expect(right).toBeVisible()
    await toggle('收起事件时间线')
    await expect(page.locator('.timeline-panel')).toBeHidden()
    await expect(page.locator('.history-panels > .canvas')).toBeVisible()
  } finally {
    await app.close()
  }
})

test('运行页拖动分栏、刷新记忆、键盘微调和恢复默认', async ({ page }) => {
  const app = await startBrowserApp({ steps: makeSteps() })
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await app.bindRepo('resize')
    const id = await app.createRun('分栏宽度')
    await page.goto(`${app.url}/runs/${id}`)
    const divider = page.getByRole('separator', { name: '调整工作流画布宽度' })
    const width = () => page.locator('.panels > .panel').evaluate(el => el.clientWidth)
    await divider.waitFor()
    const initial = await width()
    const box = (await divider.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + 140)
    await page.mouse.down()
    await page.mouse.move(box.x - 114, box.y + 140, { steps: 8 })
    await page.mouse.up()
    await expect.poll(width).toBe(initial + 120)
    await page.reload()
    await expect.poll(width).toBe(initial + 120)
    await divider.press('ArrowRight')
    await expect.poll(width).toBe(initial + 104)
    await divider.dblclick()
    await expect.poll(width).toBe(initial)
    await page.setViewportSize({ width: 760, height: 900 })
    await expect(divider).toHaveCount(0)
  } finally {
    await app.close()
  }
})

test('节点详情上下拖动、独立记忆、缩放与复位', async ({ page }) => {
  const app = await startBrowserApp({ steps: makeSteps() })
  try {
    await page.setViewportSize({ width: 1600, height: 960 })
    await app.bindRepo('dock-height')
    const id = await app.createRun('上下调节')
    await waitSnapshot(app, id, s => s.interactions?.some((i: any) => i.kind === 'clarification' && i.state === 'open'), 'clarify')
    await answerOpenInteraction(app, id, 'clarification', { answers: { scope: '单任务' } })
    await waitSnapshot(app, id, s => s.interactions?.some((i: any) => i.kind === 'proposal' && i.state === 'open'), 'proposal')
    const divider = page.getByRole('separator', { name: '调整底部操作区高度' })
    const height = (selector = '.dock') => page.locator(selector).evaluate(el => Math.round(el.getBoundingClientRect().height))
    const ratio = async () => {
      const bottom = await height()
      return Math.round(100 * bottom / (bottom + await height('.tab-scroll')))
    }
    async function drag(dy: number) {
      const box = (await divider.boundingBox())!
      const x = box.x + box.width / 2
      const y = box.y + box.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x, y + dy, { steps: 6 })
      await page.mouse.up()
    }
    await page.goto(`${app.url}/runs/${id}`)
    await page.locator('[aria-label="方案选择表单"]').waitFor()
    const initial = await height()
    await drag(-64)
    await expect.poll(height).toBe(initial + 64)
    await divider.press('ArrowDown')
    await expect.poll(height).toBe(initial + 48)
    const saved = await ratio()
    await page.reload()
    await expect.poll(ratio).toBe(saved)
    await page.setViewportSize({ width: 1600, height: 740 })
    await expect.poll(ratio).toBe(saved)
    await page.goto(`${app.url}/history/${id}`)
    await page.locator('#history-interaction-dock .interaction-panel').first().waitFor()
    await expect(divider).toHaveAttribute('aria-orientation', 'horizontal')
    await drag(450)
    await expect.poll(height).toBe(120)
    await page.reload()
    await expect.poll(height).toBe(120)
    await divider.press('ArrowUp')
    await expect.poll(height).toBe(136)
    await divider.dblclick()
    await expect.poll(height).toBeGreaterThan(136)
    await page.goto(`${app.url}/runs/${id}`)
    await expect.poll(ratio).toBe(saved)
    await page.setViewportSize({ width: 1600, height: 960 })
    await expect.poll(height).toBe(initial + 48)
    await divider.press('Enter')
    await expect.poll(height).toBe(initial)
  } finally {
    await app.close()
  }
})
