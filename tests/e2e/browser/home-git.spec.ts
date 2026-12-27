import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { expect, test } from 'playwright/test'
import { makeTempDir } from '@se-workflow/test-support'
import { startBrowserApp, trackPageIssues } from './harness.js'

test('空路径只打开文件夹窗口，取消保留输入，选中项目本层后手动确认绑定', async ({ page }) => {
  const app = await startBrowserApp()
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sew-picker-')))
  try {
    const project = join(root, '测试2')
    mkdirSync(join(project, 'docs'), { recursive: true })
    const empty = join(root, '空 文件夹')
    mkdirSync(empty)
    const selections = ['D:\\项目\\测试2', empty, project]
    const calls: string[] = []
    let cancel!: () => void
    const pending = new Promise<void>((resolve) => { cancel = resolve })
    await page.route('**/api/v1/directories/pick', async (route) => {
      calls.push(route.request().postDataJSON().mode)
      if (calls.length === 1) {
        await pending
        await route.fulfill({ json: { path: null } })
      } else if (calls.length === 2) {
        await route.fulfill({ status: 503, json: { code: 'UNAVAILABLE', message: '窗口启动失败' } })
      } else {
        await route.fulfill({ json: { path: selections.shift() } })
      }
    })
    await page.goto(app.url)
    const browse = page.getByRole('button', { name: '浏览本机目录' })
    const open = page.getByRole('button', { name: '打开目录' })
    const path = page.locator('#ws-path')
    await browse.click()
    await expect(page.getByRole('button', { name: '选择文件' })).toHaveCount(0)
    await expect(page.getByText('选择文件会填入它所在的文件夹。')).toHaveCount(0)
    await path.fill('原路径')
    await page.locator('#ws-name').fill('选择测试')
    await open.click()
    await expect(open).toBeDisabled()
    cancel()
    await expect(open).toBeEnabled()
    await expect(path).toHaveValue('原路径')
    await expect(page.locator('#ws-name')).toHaveValue('选择测试')
    await open.click()
    await expect(page.getByText('窗口启动失败')).toBeVisible()
    await open.click()
    await expect(path).toHaveValue('D:\\项目\\测试2')
    for (const folder of [empty, project]) {
      await path.clear()
      await browse.click()
      await open.click()
      await expect(path).toHaveValue(folder)
    }
    expect(calls).toEqual(Array(5).fill('directory'))
    expect((await app.api('GET', '/api/v1/workspaces')).items).toEqual([])
    await page.getByRole('button', { name: '绑定工作区', exact: true }).click()
    await expect(page.locator('.ws-card')).toContainText('选择测试')
    await expect(page.locator('.ws-card')).toContainText(project)
    expect((await app.api('GET', '/api/v1/workspaces')).items[0].realRoot).toBe(project)
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('目录浏览打开带末尾分隔符的路径，展示文件名并回填所选目录', async ({ page }) => {
  const app = await startBrowserApp({
    repoFiles: { 'README.md': '# repo\n', 'docs/guide.md': '# guide\n' },
  })
  try {
    await page.goto(app.url)
    await page.getByRole('button', { name: '浏览本机目录' }).click()
    await page.getByRole('textbox', { name: '目录绝对路径' }).fill(`"${app.repo}${sep}"`)
    await page.getByRole('button', { name: '打开目录' }).click()

    const listing = page.getByRole('list', { name: '目录内容' })
    await expect(listing.getByText('README.md', { exact: true })).toBeVisible()
    await listing.getByRole('button', { name: 'docs' }).click()
    await expect(listing.getByRole('listitem')).toHaveCount(1)
    await expect(listing.getByText('guide.md', { exact: true })).toBeVisible()
    await expect(listing.getByRole('button')).toHaveCount(0)
    await page.getByRole('button', { name: '上一级' }).click()
    await expect(listing.getByRole('button', { name: 'docs' })).toBeVisible()

    await page.getByRole('button', { name: '选择当前目录' }).click()
    await expect(page.getByRole('textbox', { name: '工作区路径' })).toHaveValue(app.repo)
    await expect(page.getByRole('button', { name: '浏览本机目录' })).toBeVisible()
    expect((await app.api('GET', '/api/v1/workspaces')).items).toEqual([])
  } finally {
    await app.close()
  }
})

/**
 * A01/R01/R02/R20 工作台与 Git 初始化：
 * 非法路径错误、空路径校验、非 Git 目录绑定→提示→初始化审批→批准一次→Git 就绪→解绑；
 * UI 新建运行可选工作区/轮次/模型并冻结进运行；活动运行全局互斥。
 */
test('A01/R01：非法路径、非 Git 初始化审批、批准/拒绝与解绑；UI 新建运行与全局互斥', async ({ page }) => {
  test.setTimeout(180_000)
  const app = await startBrowserApp({
    steps: [
      {
        when: { role: 'host', phase: 'clarify' },
        response: { text: '', toolCalls: [{ name: 'ask_user', arguments: { questions: [{ key: 'scope', prompt: '范围确认？', kind: 'text', required: true }] } }] },
      },
    ],
    repoFiles: { 'README.md': '# repo\n' },
  })
  const issues = trackPageIssues(page)
  const plainDir = mkdtempSync(join(tmpdir(), 'sew-e2e-plain-'))
  const denyDir = await makeTempDir('sew-e2e-deny-')
  const cleanupDirs = [plainDir, denyDir]
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(app.url, { waitUntil: 'networkidle' })
    await expect(page.getByRole('heading', { name: '工作台' })).toBeVisible()
    await expect(page.locator('[aria-label="当前没有活动运行"]')).toBeVisible()

    // 空路径：前端校验，不请求绑定
    const bindButton = page.getByRole('button', { name: '绑定工作区', exact: true })
    await expect(page.locator('.sidebar .sidebtn.active')).toHaveCSS('background-color', 'rgb(229, 239, 255)')
    await expect(bindButton).toHaveCSS('background-color', 'rgb(29, 95, 209)')
    await bindButton.hover()
    await expect(bindButton).toHaveCSS('background-color', 'rgb(23, 77, 176)')
    await bindButton.click()
    await expect(page.locator('.form-error[role="alert"]')).toContainText('请填写工作区路径')

    // 不存在的路径：明确错误，不产生工作区
    const missing = `/tmp/sew-e2e-missing-${Date.now()}`
    await page.locator('#ws-path').fill(missing)
    await page.getByRole('button', { name: '绑定工作区', exact: true }).click()
    const bindErr = page.locator('.error-banner')
    await expect(bindErr).toBeVisible()
    await expect(bindErr).toContainText('绑定工作区失败')
    await expect(bindErr).toContainText(missing)
    expect((await app.api<any>('GET', '/api/v1/workspaces')).items).toHaveLength(0)

    // 非 Git 目录：可绑定，但标记未初始化、阻止创建运行
    await page.locator('#ws-path').fill(plainDir)
    await page.locator('#ws-name').fill('plain-ws')
    await page.getByRole('button', { name: '绑定工作区', exact: true }).click()
    const plainCard = page.locator('.ws-card', { hasText: 'plain-ws' })
    await expect(plainCard).toBeVisible()
    await expect(plainCard.locator('.tag', { hasText: 'Git 未初始化' })).toBeVisible()
    await expect(page.locator('.side-workspaces')).toContainText('plain-ws')
    await expect(page.locator('.warn-box', { hasText: 'Git 未初始化，暂不能创建运行' })).toBeVisible()
    await expect(page.getByRole('button', { name: '创建并开始运行' })).toBeDisabled()
    await page.screenshot({ path: 'test-results/e2e-artifacts/main-flow/10-non-git-bound.png' })

    // 请求 Git 初始化审批：全局待办卡展示 git init；只支持批准一次/拒绝，无“本次全部批准”
    await page.getByRole('button', { name: '为工作区 plain-ws 请求 Git 初始化审批' }).click()
    const globalTodo = page.locator('section[aria-label="全局待办审批"]')
    await expect(globalTodo).toBeVisible()
    const initCard = globalTodo.locator('.approval-card')
    await expect(initCard).toContainText('git init')
    await expect(initCard.getByRole('button', { name: /本次全部批准/ })).toHaveCount(0)
    await page.screenshot({ path: 'test-results/e2e-artifacts/main-flow/11-init-approval.png' })
    await initCard.getByRole('button', { name: /批准一次/ }).click()
    await expect(plainCard.locator('.tag', { hasText: 'Git 已就绪' })).toBeVisible({ timeout: 15_000 })
    expect(existsSync(join(plainDir, '.git')), '批准一次后应执行 git init').toBe(true)
    await expect(globalTodo).toHaveCount(0)
    await expect(page.getByRole('button', { name: '创建并开始运行' })).toBeEnabled()

    // 拒绝初始化：保持原状，仍不能启动（新目录 deny-ws）
    await page.locator('#ws-path').fill(denyDir)
    await page.locator('#ws-name').fill('deny-ws')
    await page.getByRole('button', { name: '绑定工作区', exact: true }).click()
    const denyCard = page.locator('.ws-card', { hasText: 'deny-ws' })
    await expect(denyCard).toBeVisible()
    await page.getByRole('button', { name: '为工作区 deny-ws 请求 Git 初始化审批' }).click()
    const denyInitCard = page.locator('section[aria-label="全局待办审批"] .approval-card')
    await expect(denyInitCard).toBeVisible()
    await denyInitCard.getByRole('button', { name: /拒绝/ }).click()
    await expect(page.locator('section[aria-label="全局待办审批"]')).toHaveCount(0, { timeout: 15_000 })
    expect(existsSync(join(denyDir, '.git')), '拒绝后不应执行 git init').toBe(false)
    await expect(denyCard.locator('.tag', { hasText: 'Git 未初始化' })).toBeVisible()

    // 绑定真实 Git 目录；选择该工作区、填写想法/轮次/模型后创建运行
    await page.locator('#ws-path').fill(app.repo)
    await page.locator('#ws-name').fill('real-ws')
    await page.getByRole('button', { name: '绑定工作区', exact: true }).click()
    const realCard = page.locator('.ws-card', { hasText: 'real-ws' })
    await expect(realCard).toBeVisible()
    await expect(realCard.locator('.tag', { hasText: 'Git 已就绪' })).toBeVisible()
    const wsList = (await app.api<any>('GET', '/api/v1/workspaces')).items as Array<{ workspaceId: string; realRoot: string }>
    const realWs = wsList.find((w) => w.realRoot === app.repo)!
    await page.selectOption('#run-workspace', realWs.workspaceId)
    await page.locator('#run-idea').fill('做一个实验室设备预约系统')
    await expect(page.locator('#run-max-rounds')).toHaveValue('1')
    await page.locator('#run-max-rounds').fill('2')
    await page.selectOption('#run-provider', 'deepseek')
    await app.api('PATCH', '/api/v1/models/deepseek-chat', { effort: 'low', thinking: true })
    await page.selectOption('#run-model', 'deepseek-chat')
    await page.getByRole('button', { name: '创建并开始运行' }).click()
    await page.waitForURL(/\/runs\/[^/]+$/, { timeout: 15_000 })
    const runId = decodeURIComponent(new URL(page.url()).pathname.split('/').pop() ?? '')
    await page.locator('[aria-label="需求澄清表单"]').waitFor({ timeout: 15_000 })
    const snap = await app.api<any>('GET', `/api/v1/runs/${runId}`)
    expect(snap.maxRounds, '最大讨论轮次选择应冻结进运行').toBe(2)
    expect(snap.modelRef, '新建运行时选择的模型应冻结进运行').toMatchObject({ providerId: 'deepseek', modelId: 'deepseek-chat', effort: 'low' })
    expect(snap.agents.some((a: any) => a.thinking && a.modelRef?.effort === 'low')).toBe(true)
    await expect(page.locator('.stats')).toContainText('deepseek/deepseek-chat')
    await expect(page.locator('.stats')).toContainText('低')

    // 已有活动运行：首页显示活动卡片、禁用新建并解释全局互斥、提供继续运行入口
    await page.locator('.side-nav a', { hasText: '工作台' }).click()
    await page.waitForURL((url) => new URL(url).pathname === '/')
    await expect(page.locator('section[aria-label="当前活动运行"]')).toBeVisible()
    await expect(page.locator('.disabled-panel')).toContainText('已有一个活动运行')
    await expect(page.locator('.disabled-panel')).toContainText('浏览历史不占用名额')
    await expect(page.locator('[aria-label="新建运行表单"]')).toHaveCount(0)
    await expect(page.getByRole('link', { name: /继续运行/ })).toHaveAttribute('href', `/runs/${runId}`)
    await expect(page.locator('.side-nav a', { hasText: '当前运行' })).toBeVisible()
    await page.screenshot({ path: 'test-results/e2e-artifacts/main-flow/12-home-active.png' })

    // 解绑非活动工作区（plain-ws）：二次确认 → 列表移除；历史仍可查（无运行，仅验证侧栏与列表）
    await page.getByRole('button', { name: '解绑工作区 plain-ws' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('解绑工作区「plain-ws」？')
    await dialog.getByRole('button', { name: '确认解绑' }).click()
    await expect(page.locator('.ws-card', { hasText: 'plain-ws' })).toHaveCount(0, { timeout: 15_000 })
    await expect(page.locator('.side-workspaces')).not.toContainText('plain-ws')

    expect(issues.pageErrors).toEqual([])
    // 非法路径绑定会得到一次预期内的 404（工作区未创建）；除此之外不应有失败请求或控制台错误
    const expectedBindFailure = `HTTP 404 POST ${app.url}/api/v1/workspaces`
    expect(issues.failedRequests.filter((item) => item !== expectedBindFailure)).toEqual([])
    expect(issues.consoleErrors.filter((message) => !message.includes('404'))).toEqual([])
  } finally {
    await app.close()
    for (const dir of cleanupDirs) rmSync(dir, { recursive: true, force: true })
  }
})
