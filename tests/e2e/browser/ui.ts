import { expect, type Page } from 'playwright/test'
import type { BrowserApp } from './harness.js'

/** 通过首页表单绑定工作区（真实 UI 操作）。 */
export async function bindWorkspaceViaUi(
  page: Page,
  app: BrowserApp,
  options: { path?: string; name?: string } = {},
): Promise<void> {
  await page.goto(app.url, { waitUntil: 'networkidle' })
  await page.getByRole('heading', { name: '开始一次新的工作流' }).waitFor()
  await page.locator('#ws-path').fill(options.path ?? app.repo)
  if (options.name) await page.locator('#ws-name').fill(options.name)
  await page.getByRole('button', { name: '绑定工作区', exact: true }).click()
  await page.locator('ul[aria-label="已绑定工作区"]').waitFor({ timeout: 15_000 })
}

/** 通过首页表单创建运行并进入运行页，返回从地址栏解析的 runId。 */
export async function createRunViaUi(page: Page, app: BrowserApp, idea: string, options: { rounds?: string } = {}): Promise<string> {
  await page.goto(app.url, { waitUntil: 'networkidle' })
  await page.getByRole('heading', { name: '开始一次新的工作流' }).waitFor()
  await page.locator('#run-idea').fill(idea)
  if (options.rounds) await page.locator('#run-max-rounds').fill(options.rounds)
  await page.getByRole('button', { name: '创建并开始运行' }).click()
  await page.waitForURL(/\/runs\/[^/]+$/, { timeout: 15_000 })
  const runId = decodeURIComponent(new URL(page.url()).pathname.split('/').pop() ?? '')
  expect(runId).not.toBe('')
  return runId
}

/** 在运行页提交澄清回答（真实 UI 操作）。 */
export async function answerClarificationViaUi(page: Page, answer: string): Promise<void> {
  const form = page.locator('[aria-label="需求澄清表单"]')
  await form.waitFor({ timeout: 15_000 })
  const textarea = form.locator('textarea').first()
  await textarea.fill(answer)
  await page.getByRole('button', { name: '提交回答' }).click()
}

/** 在运行页选择当前方案并确认（真实 UI 操作）。 */
export async function selectProposalViaUi(page: Page): Promise<void> {
  const form = page.locator('[aria-label="方案选择表单"]')
  await form.waitFor({ timeout: 15_000 })
  await form.getByRole('button', { name: /选择此方案/ }).first().click()
  await page.getByRole('button', { name: '确认选择', exact: true }).click()
}

/** 在运行页打开待办（若在窄屏先在详情面板）并等待待批审批卡出现。 */
export async function openPendingApprovalViaUi(page: Page): Promise<void> {
  const todo = page.locator('button.todo-pill')
  await todo.waitFor({ timeout: 20_000 })
  await expect
    .poll(async () => (await todo.getAttribute('aria-label')) ?? '', { timeout: 20_000 })
    .toMatch(/[1-9]\d* 个待批命令/)
  await todo.click()
  await page.locator('[data-approval-id]').first().waitFor({ timeout: 15_000 })
}
