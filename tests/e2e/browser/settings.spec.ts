import { createServer } from 'node:http'
import { join } from 'node:path'
import { expect, test } from 'playwright/test'
import { startBrowserApp, trackPageIssues } from './harness.js'

test('设置：发现本机 MCP、绑定只读工具、刷新回填和撤销', async ({ page }) => {
  const app = await startBrowserApp({ steps: [] })
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    const { method, id } = JSON.parse(body)
    if (!id) { res.writeHead(202).end(); return }
    const result = method === 'initialize'
      ? { protocolVersion: '2025-06-18', capabilities: { tools: {} } }
      : { tools: [{ name: 'lookup', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] }
    res.setHeader('content-type', 'text/event-stream')
    res.end('data: ' + JSON.stringify({ id, jsonrpc: '2.0', result }) + '\n\n')
  })
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw Error()
    await page.goto(app.url + '/settings')
    const library = page.locator('.cap-library')
    await library.getByText(/管理技能与 MCP 服务/).click()
    await library.getByLabel('服务名称').fill('本机测试')
    await library.getByLabel('服务地址').fill('http://127.0.0.1:' + address.port + '/mcp')
    await library.getByText('测试连接并发现工具').click()
    await expect(library.getByRole('status')).toContainText('发现 1 个只读工具')
    await library.getByLabel(/我已核实/).check()
    await library.getByText('保存服务').click()
    await expect(library.getByRole('status')).toContainText('已保存')
    await page.getByRole('button', { name: /新建用户模板/ }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('角色名称').fill('资料员')
    await dialog.getByLabel('职责').fill('查阅资料')
    const tool = dialog.getByRole('checkbox', { name: /本机测试.*lookup/ })
    await tool.check()
    await dialog.getByRole('button', { name: '创建模板' }).click()
    await expect(dialog).toHaveCount(0)
    await page.reload()
    await page.getByRole('button', { name: /编辑角色模板 资料员/ }).click()
    await expect(tool).toBeChecked()
    await page.keyboard.press('Escape')
    await library.getByText(/管理技能与 MCP 服务/).click()
    await library.getByText(/本机测试 · 1 个工具/).click()
    page.once('dialog', d => d.accept())
    await library.getByText('移除服务').click()
    await expect(library.getByRole('status')).toContainText('已移除')
  } finally {
    server.close()
    await app.close()
  }
})

const SHOT_DIR = join(process.cwd(), 'test-results', 'e2e-artifacts', 'settings')

/**
 * R20/R05 设置页：角色模板/供应商/模型的新建、校验、编辑与刷新持久化；
 * 凭据只显示引用不显示明文；未开放的“设为默认”不再占用界面。
 */
test('设置：角色模板新建/校验/编辑（生成新修订）；供应商与模型新增、校验与刷新持久化；凭据仅引用', async ({ page }) => {
  test.setTimeout(150_000)
  const app = await startBrowserApp({ steps: [] })
  const issues = trackPageIssues(page)
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${app.url}/settings`, { waitUntil: 'networkidle' })
    await expect(page.locator('.settings-note')).toContainText('不显示明文')
    // 默认角色模板列表
    const roles = page.locator('.role-card')
    await expect(roles.first()).toBeVisible({ timeout: 15_000 })
    const roleCount = await roles.count()
    expect(roleCount).toBeGreaterThanOrEqual(8)
    // 角色模板页不再显示模板原始 ID 与重复“内置只读”
    await expect(page.locator('.role-card').first()).not.toContainText('内置只读')
    await page.screenshot({ path: join(SHOT_DIR, '01-settings-roles.png') })

    await page.getByText(/管理技能与 MCP 服务/).click()
    await page.getByLabel('导入 SKILL.md').setInputFiles({
      name: 'SKILL.md', mimeType: 'text/markdown', buffer: Buffer.from('---\nname: 性能基线\n---\n记录 P95 延迟'),
    })
    await expect(page.getByLabel('技能名称')).toHaveValue('性能基线')
    await page.getByRole('button', { name: '保存技能' }).click()
    await expect(page.locator('.cap-library summary').filter({ hasText: '性能基线' })).toBeVisible()
    await page.getByText(/管理技能与 MCP 服务/).click()

    // ── 新建用户角色模板：空提交校验 → 修正输入错误即时消失 ──
    await page.getByRole('button', { name: /新建用户模板/ }).click()
    let dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('新建用户角色模板')
    await dialog.locator('.modal-actions').getByRole('button', { name: '创建模板' }).click()
    await expect(dialog.locator('.form-error')).toContainText('请填写角色名称')
    await dialog.getByRole('checkbox', { name: '性能基线' }).check()
    await dialog.getByRole('checkbox', { name: /测试用例设计/ }).check()
    await dialog.getByLabel('角色名称').fill('性能审查员')
    await expect(dialog.locator('.form-error')).toHaveCount(0)
    await dialog.getByLabel('职责').fill('关注响应时间与资源占用')
    await dialog.getByLabel(/关注点/).fill('时延、吞吐')
    await dialog.getByLabel(/提示词/).fill('审查性能风险')
    await page.screenshot({ path: join(SHOT_DIR, '02-role-form.png') })
    await dialog.locator('.modal-actions').getByRole('button', { name: '创建模板' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 15_000 })
    const newRole = page.locator('.role-card').filter({ hasText: '性能审查员' })
    await expect(newRole).toHaveCount(1)
    await expect(newRole).toContainText('用户模板')
    await expect(newRole).toContainText('关注响应时间与资源占用')
    await expect(newRole).toContainText('时延、吞吐')
    await expect(page.locator('.role-card').filter({ hasText: '主持人' }).getByRole('button', { name: /编辑角色模板/ })).toHaveCount(0)

    // 编辑用户模板 → 保存新修订（v2）；刷新后仍在
    await newRole.getByRole('button', { name: /编辑角色模板/ }).click()
    dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('checkbox', { name: '性能基线' })).toBeChecked()
    await expect(dialog.getByRole('checkbox', { name: /测试用例设计/ })).toBeChecked()
    await dialog.getByLabel('职责').fill('关注响应时间、资源占用与长尾延迟')
    await dialog.locator('.modal-actions').getByRole('button', { name: '保存新修订' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 15_000 })
    await expect(newRole).toContainText('关注响应时间、资源占用与长尾延迟')
    await expect(newRole).toContainText('v2')
    // 角色模型覆盖：为模板指定 provider/model/effort；卡片展示覆盖；再次编辑清空可移除覆盖
    await newRole.getByRole('button', { name: /编辑角色模板/ }).click()
    dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('模型覆盖（可选）')
    await dialog.locator('#role-provider').selectOption('deepseek')
    await dialog.locator('#role-model').selectOption('deepseek-chat')
    await expect(dialog.locator('#role-effort option[value=medium]')).toHaveCount(0)
    await dialog.locator('#role-effort').selectOption('max')
    await dialog.locator('.modal-actions').getByRole('button', { name: '保存新修订' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 15_000 })
    await expect(newRole).toContainText('模型：deepseek/deepseek-chat')
    await expect(newRole).toContainText('思考强度 最高')
    let roleAfter = (await app.api<any>('GET', '/api/v1/roles')).items.find((r: any) => r.name === '性能审查员')
    expect(roleAfter.modelRef).toMatchObject({ providerId: 'deepseek', modelId: 'deepseek-chat', effort: 'max' })
    // 清空供应商 → 移除覆盖
    await newRole.getByRole('button', { name: /编辑角色模板/ }).click()
    dialog = page.getByRole('dialog')
    await dialog.locator('#role-provider').selectOption('')
    await dialog.locator('.modal-actions').getByRole('button', { name: '保存新修订' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 15_000 })
    await expect(newRole).not.toContainText('模型：')
    roleAfter = (await app.api<any>('GET', '/api/v1/roles')).items.find((r: any) => r.name === '性能审查员')
    expect(roleAfter.modelRef).toBeUndefined()
    await page.reload({ waitUntil: 'networkidle' })
    await expect(page.locator('.role-card').filter({ hasText: '性能审查员' })).toContainText('v4')
    const rolesApi = await app.api<any>('GET', '/api/v1/roles')
    const createdRole = rolesApi.items.find((r: any) => r.name === '性能审查员')
    expect(createdRole).toBeTruthy()
    expect(createdRole.revision).toBe(4)

    // ── 供应商：凭据只显示引用；非法 URL 校验；新增后持久化 ──
    await page.getByRole('tab', { name: /供应商/ }).click()
    const providerTab = page.locator('.settings-panel')
    await expect(providerTab).toContainText('DeepSeek')
    await expect(providerTab).toContainText('env:DEEPSEEK_API_KEY')
    await expect(providerTab).toContainText('可能产生费用')
    expect(await page.locator('body').innerText()).not.toMatch(/sk-[A-Za-z0-9]{8,}/)
    await page.screenshot({ path: join(SHOT_DIR, '03-settings-providers.png') })

    await providerTab.getByRole('button', { name: '添加供应商' }).click()
    dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('添加供应商')
    await dialog.getByLabel('供应商名称').fill('LocalLLM')
    await dialog.getByLabel(/基础地址/).fill('ftp://bad-url')
    await dialog.getByLabel(/凭据引用/).fill('env:LOCAL_LLM_KEY')
    await dialog.locator('.modal-actions').getByRole('button', { name: '添加供应商' }).click()
    await expect(dialog.locator('.form-error')).toContainText('合法的 http(s) URL')
    // 修正地址后错误即时消失；但明文密钥引用被拒绝（只允许 env:变量名）
    await dialog.getByLabel(/基础地址/).fill('http://127.0.0.1:9999/v1')
    await expect(dialog.locator('.form-error')).toHaveCount(0)
    await dialog.getByLabel(/凭据引用/).fill('sk-live-abcdef123456')
    await dialog.locator('.modal-actions').getByRole('button', { name: '添加供应商' }).click()
    await expect(dialog.locator('.form-error')).toContainText('env:变量名')
    // 被拒绝的明文密钥不回显到页面（含表单与供应商列表）
    expect(await page.locator('body').innerText()).not.toContain('sk-live-abcdef123456')
    // 服务端同样拒绝明文引用（不依赖 UI）
    await expect(
      app.api('POST', '/api/v1/providers', {
        name: 'PlainSecret',
        baseUrl: 'http://127.0.0.1:9999/v1',
        protocol: 'chat_completions',
        credentialRef: 'sk-live-abcdef123456',
      }),
    ).rejects.toThrow(/凭据引用/)
    await dialog.getByLabel(/凭据引用/).fill('env:LOCAL_LLM_KEY')
    await expect(dialog.locator('.form-error')).toHaveCount(0)
    await dialog.locator('.modal-actions').getByRole('button', { name: '添加供应商' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 15_000 })
    const localProvider = page.locator('.provider-card').filter({ hasText: 'LocalLLM' })
    await expect(localProvider).toHaveCount(1)
    await expect(localProvider).toContainText('env:LOCAL_LLM_KEY')
    await expect(localProvider).toContainText('凭据未配置')
    // 明文密钥不出现；接口返回也不含被拒绝的明文
    expect(await page.locator('body').innerText()).not.toContain('sk-live-abcdef123456')
    expect(await page.locator('body').innerText()).not.toMatch(/sk-[A-Za-z0-9]{8,}/)
    expect(await page.locator('body').innerText()).not.toContain('sk-LOCAL')
    const storedProviders = await app.api<any>('GET', '/api/v1/providers')
    expect(JSON.stringify(storedProviders)).not.toContain('sk-live-abcdef123456')

    // ── 模型：校验 → 新增到新供应商 → 刷新持久化 ──
    await page.getByRole('tab', { name: /模型/ }).click()
    const modelTab = page.locator('.settings-panel')
    await expect(modelTab).toContainText('deepseek-chat')
    await expect(modelTab).toContainText('当前默认')
    // 未开放的“设为默认”不占用界面
    await expect(modelTab.getByRole('button', { name: /设为默认/ })).toHaveCount(0)
    await page.screenshot({ path: join(SHOT_DIR, '04-settings-models.png') })

    await modelTab.getByRole('button', { name: '添加模型' }).click()
    dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('添加模型')
    await dialog.locator('.modal-actions').getByRole('button', { name: '添加模型' }).click()
    await expect(dialog.locator('.form-error')).toContainText('请填写模型 ID')
    await dialog.getByLabel('模型 ID').fill('local-model')
    await expect(dialog.locator('.form-error')).toHaveCount(0)
    await dialog.getByLabel('所属供应商').selectOption({ label: 'LocalLLM（' + (await app.api<any>('GET', '/api/v1/providers')).items.find((p: any) => p.name === 'LocalLLM').providerId + '）' })
    await expect(dialog.locator('#model-effort option[value=max]')).toHaveCount(0)
    await expect(dialog.locator('#model-effort option[value=medium]')).toHaveCount(1)
    await dialog.getByLabel(/上下文窗口/).fill('32000')
    await dialog.getByLabel(/最大输出/).fill('4096')
    await dialog.locator('.modal-actions').getByRole('button', { name: '添加模型' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 15_000 })
    const localModel = page.locator('.model-card[data-model-id="local-model"]')
    await expect(localModel).toHaveCount(1)
    await expect(localModel).toContainText('LocalLLM')
    await expect(localModel).toContainText('上下文窗口 32000')
    await expect(localModel).toContainText('最大输出 4096')

    // 刷新后角色/供应商/模型均保留
    await page.reload({ waitUntil: 'networkidle' })
    await page.getByRole('tab', { name: /模型/ }).click()
    await expect(page.locator('.model-card[data-model-id="local-model"]')).toHaveCount(1, { timeout: 15_000 })
    await expect(page.getByRole('button', { name: /^删除模型 / })).toHaveCount(3)
    await localModel.getByRole('button', { name: /编辑模型/ }).click()
    await dialog.getByLabel(/最大输出/).fill('5000')
    await dialog.getByRole('button', { name: '保存修改' }).click()
    await expect(localModel).toContainText('最大输出 5000')
    const removeLocal = localModel.getByRole('button', { name: /删除模型/ })
    await removeLocal.click()
    await expect(dialog).toContainText('local-model')
    await dialog.getByRole('button', { name: '取消' }).click()
    await expect(localModel).toBeVisible()
    await removeLocal.click()
    const confirm = dialog.getByRole('button', { name: '确认删除' })
    await confirm.click()
    await expect(localModel).toHaveCount(0)
    await page.getByRole('button', { name: '删除模型 deepseek-flash' }).click()
    await expect(confirm).toBeDisabled()
    await dialog.getByLabel('新默认模型').selectOption('deepseek-chat')
    await confirm.click()
    await expect(page.locator('[data-model-id="deepseek-chat"]')).toContainText('当前默认')
    await page.reload({ waitUntil: 'networkidle' })
    await page.getByRole('tab', { name: /模型/ }).click()
    await expect(page.locator('.model-card')).toHaveCount(1)
    await page.getByRole('button', { name: '删除模型 deepseek-chat' }).click()
    await expect(dialog).toContainText('没有可替代的默认模型')
    await expect(confirm).toBeDisabled()
    await dialog.getByRole('button', { name: '取消' }).click()
    await page.getByRole('tab', { name: /供应商/ }).click()
    await expect(page.locator('.provider-card').filter({ hasText: 'LocalLLM' })).toHaveCount(1)
    await page.getByRole('tab', { name: /角色模板/ }).click()
    await expect(page.locator('.role-card').filter({ hasText: '性能审查员' })).toContainText('v4')

    expect(issues.pageErrors).toEqual([])
    expect(issues.consoleErrors).toEqual([])
    expect(issues.failedRequests).toEqual([])
  } finally {
    await app.close()
  }
})

test('默认终端保存后刷新仍生效', async ({ page }) => {
  const app = await startBrowserApp({ steps: [] })
  try {
    await page.goto(`${app.url}/settings`)
    const tab = page.getByRole('tab', { name: '终端' })
    await tab.click()
    const terminal = page.getByLabel('默认终端', { exact: true })
    await expect(terminal).toHaveValue('auto')
    const id = process.platform === 'win32' ? 'powershell' : 'sh'
    await terminal.selectOption(id)
    await page.getByRole('button', { name: '保存默认终端' }).click()
    await expect(page.getByText('默认终端已保存')).toBeVisible()
    await page.reload()
    await tab.click()
    await expect(terminal).toHaveValue(id)
  } finally {
    await app.close()
  }
})

test('运行限制保存后刷新，工作台只覆盖本次运行', async ({ page }) => {
  const app = await startBrowserApp({ steps: [] })
  try {
    await app.bindRepo()
    await page.goto(`${app.url}/settings`)
    await page.getByRole('tab', { name: '运行限制' }).click()
    const topics = page.getByLabel('最大议题数', { exact: true })
    const agents = page.getByLabel('最大子 Agent 数', { exact: true })
    await expect(topics).toHaveValue('10')
    await expect(agents).toHaveValue('3')
    await topics.fill('11')
    const save = page.getByRole('button', { name: '保存运行限制' })
    await expect(save).toBeDisabled()
    await topics.fill('4')
    await agents.fill('2')
    await save.click()
    await expect(page.getByText('运行限制已保存')).toBeVisible()
    await page.goto(app.url)
    await page.reload()
    await expect(topics).toHaveValue('4')
    await expect(agents).toHaveValue('2')
    await agents.fill('1')
    await page.getByLabel('需求想法', { exact: true }).fill('运行限制测试')
    await page.getByRole('button', { name: '创建并开始运行' }).click()
    await page.waitForURL('**/runs/*')
    const id = page.url().split('/').pop()!
    expect(app.handle.store.getRun(id)?.config).toMatchObject({ maxTopics: 4, maxSubAgents: 1 })
    expect(app.handle.store.getSetting('run.limits')).toEqual({ maxTopics: 4, maxSubAgents: 2 })
  } finally {
    await app.close()
  }
})

test('外观：浅色 / 深色 / 跟随系统切换、刷新持久化与系统联动', async ({ page }) => {
  const app = await startBrowserApp({ steps: [] })
  const issues = trackPageIssues(page)
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.emulateMedia({ colorScheme: 'light' })
    await page.goto(`${app.url}/settings`, { waitUntil: 'networkidle' })
    await page.getByRole('tab', { name: '外观' }).click()
    const radio = (name: RegExp) => page.getByRole('radio', { name })
    await expect(radio(/浅色/)).toBeChecked()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    const selected = page.locator('.appearance-card.chosen')
    const lightBlue = 'rgb(29, 95, 209)'
    const darkBlue = 'rgb(110, 168, 248)'
    await expect(selected).toHaveCSS('border-top-color', lightBlue)
    await expect(page.locator('[data-preview="system"] .short')).toHaveCSS('background-image', /rgb\(29, 95, 209\).*rgb\(110, 168, 248\)/)

    // 深色：立即生效并写入本机偏好
    await radio(/深色/).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.getByText(/当前生效：深色/)).toBeVisible()
    await expect(selected).toHaveCSS('border-top-color', darkBlue)
    await expect(page.locator('[data-preview="light"] .short')).toHaveCSS('background-color', lightBlue)
    const stored = await page.evaluate(() => localStorage.getItem('sew.theme'))
    expect(stored).toBe('dark')
    await page.screenshot({ path: join(SHOT_DIR, '05-appearance-dark.png') })
    await page.goto(app.url, { waitUntil: 'networkidle' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await page.screenshot({ path: join(SHOT_DIR, '06-home-dark.png') })

    await page.goto(`${app.url}/settings`, { waitUntil: 'networkidle' })
    await page.getByRole('tab', { name: '外观' }).click()
    await expect(radio(/深色/)).toBeChecked()

    // 跟随系统：随系统深浅色变化自动切换
    await radio(/跟随系统/).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect(selected).toHaveCSS('border-top-color', lightBlue)
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.getByText(/当前生效：深色（跟随系统）/)).toBeVisible()
    await expect(selected).toHaveCSS('border-top-color', darkBlue)
    await page.emulateMedia({ colorScheme: 'light' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

    await radio(/浅色/).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await page.reload({ waitUntil: 'networkidle' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    expect(await page.evaluate(() => localStorage.getItem('sew.theme'))).toBe('light')
    await page.getByRole('tab', { name: '外观' }).click()
    await expect(selected).toHaveCSS('border-top-color', lightBlue)

    expect(issues.pageErrors).toEqual([])
    expect(issues.consoleErrors).toEqual([])
    expect(issues.failedRequests).toEqual([])
  } finally {
    await app.close()
  }
})
