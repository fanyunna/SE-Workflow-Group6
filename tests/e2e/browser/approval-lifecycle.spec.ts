import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'playwright/test'
import { singleTaskShellSteps } from '../../integration/flows.js'
import { auditLayout } from './audit.js'
import { startBrowserApp, trackPageIssues, waitForRunStatus, waitSnapshot } from './harness.js'
import {
  answerClarificationViaUi,
  bindWorkspaceViaUi,
  createRunViaUi,
  openPendingApprovalViaUi,
  selectProposalViaUi,
} from './ui.js'

const SHOT_DIR = join(process.cwd(), 'test-results', 'e2e-artifacts', 'approval')

test('A15/R19：拒绝命令不执行但可继续交接；命令记录与实际文件一致', async ({ page }) => {
  test.setTimeout(120_000)
  const app = await startBrowserApp({
    steps: singleTaskShellSteps({
      command: 'echo should-not-run >> src/run.log',
      purpose: '验证拒绝不执行',
      deniedWrite: { path: 'src/denied.ts', content: 'export const denied = true\n' },
      reviewSubject: 'CS-1',
      writePaths: ['src/'],
    }),
  })
  const issues = trackPageIssues(page)
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await bindWorkspaceViaUi(page, app, { name: 'deny-ws' })
    const runId = await createRunViaUi(page, app, '验证拒绝命令')
    await answerClarificationViaUi(page, '范围确认：单任务')
    await selectProposalViaUi(page)
    await openPendingApprovalViaUi(page)
    const card = page.locator('[data-approval-id]').first()
    await expect(card).toContainText('echo should-not-run >> src/run.log')
    await card.getByRole('button', { name: /拒绝/ }).click()

    // 拒绝后：命令未启动（无 run.log 改动），执行者按脚本完成其余部分并交付
    const done = await waitForRunStatus(app, runId, ['completed', 'paused'], 25_000)
    expect(done.status, '拒绝可选命令后应能继续完成').toBe('completed')
    expect(existsSync(join(app.repo, 'src/run.log')), '被拒绝的命令不应执行').toBe(false)
    expect(existsSync(join(app.repo, 'src/denied.ts')), '拒绝后执行者仍应完成无需命令的改动').toBe(true)

    // 审批标签：已处理记录展示拒绝；命令记录不提供停止按钮；拒绝说明可追溯
    await expect(page.locator('.run-status-tag')).toContainText('已交付')
    await page.getByRole('tab', { name: /审批/ }).click()
    const approvalsTab = page.locator('.approvals-tab')
    // 终态/历史视图的审批标签为只读：展示已拒绝记录，不提供批准/停止/复用
    await expect(approvalsTab).toContainText('只读回放 · 不提供批准、拒绝或复用命令。')
    await expect(approvalsTab.locator('.approval-card[data-approval-state="denied"]')).toHaveCount(1)
    await expect(approvalsTab.getByRole('button', { name: /停止命令|批准一次|拒绝/ })).toHaveCount(0)
    await page.screenshot({ path: join(SHOT_DIR, '01-denied-delivery.png') })

    // 交付清单：被拒绝的命令不执行但以“已取消/审批被拒绝”保留证据；不出现自动发布/合并/提交入口
    await page.getByRole('tab', { name: /交付/ }).click()
    const delivery = page.locator('.delivery-tab')
    await expect(delivery).toContainText('交付记录')
    await expect(delivery).toContainText('未执行测试')
    await expect(delivery).toContainText('echo should-not-run >> src/run.log')
    await expect(delivery).toContainText('审批被拒绝，命令未执行')
    await expect(delivery.getByRole('button', { name: /发布|合并|提交/ })).toHaveCount(0)

    expect(issues.pageErrors).toEqual([])
    expect(issues.consoleErrors).toEqual([])
    expect(issues.failedRequests).toEqual([])
  } finally {
    await app.close()
  }
})

test('R19：审批模式弹窗可切换“本次运行全部批准/逐条审批”；全部批准后待批命令自动执行并交付', async ({ page }) => {
  test.setTimeout(120_000)
  const app = await startBrowserApp({
    steps: singleTaskShellSteps({
      command: 'mkdir -p src && echo run >> src/run.log',
      purpose: '验证全部批准自动执行',
      afterWrite: { path: 'src/after.ts', content: 'export const after = 1\n' },
      reviewSubject: 'CS-2',
      writePaths: ['src/'],
    }),
  })
  const issues = trackPageIssues(page)
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await bindWorkspaceViaUi(page, app, { name: 'allow-ws' })
    const runId = await createRunViaUi(page, app, '验证全部批准')
    await answerClarificationViaUi(page, '范围确认：单任务')
    await selectProposalViaUi(page)
    await openPendingApprovalViaUi(page)

    // 打开审批方式弹窗：当前逐条审批
    const modeButton = page.getByRole('button', { name: /审批模式：/ })
    await modeButton.click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('Shell 审批方式')
    await expect(dialog).toContainText('全部批准仅限本次运行')
    await page.screenshot({ path: join(SHOT_DIR, '02-policy-modal.png') })
    // 先切到逐条审批（当前已是逐条，按钮 primary），关闭弹窗不改变状态
    await dialog.locator('.modal-actions').getByRole('button', { name: '关闭' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(modeButton).toContainText('逐条审批')

    // 再打开并选择“本次运行全部批准”：当前待批自动批准并执行，随后交付
    await modeButton.click()
    await dialog.getByRole('button', { name: '本次运行全部批准' }).click()
    await expect(modeButton).toContainText('本次全部批准', { timeout: 10_000 })
    await expect(page.locator('.run-status-tag')).toContainText('已交付', { timeout: 25_000 })
    const snap = await waitSnapshot(app, runId, (s) => s.status === 'completed', 'completed')
    expect(snap.config.shellPolicy).toBe('allow_all')
    expect(existsSync(join(app.repo, 'src/run.log')), '全部批准后命令应自动执行').toBe(true)
    expect(existsSync(join(app.repo, 'src/after.ts')), '命令后写入应完成').toBe(true)
    const approval = snap.approvals.find((a: any) => a.kind === 'shell')
    expect(approval).toBeTruthy()
    expect(approval.state).toBe('consumed')
    // 自动放行方式可在已处理审批中回看
    await page.getByRole('tab', { name: /审批/ }).click()
    const approvalsTab = page.locator('.approvals-tab')
    await expect(approvalsTab.locator('.approval-card[data-approval-state="consumed"]')).toHaveCount(1)
    await expect(approvalsTab).toContainText('按本次运行策略自动放行')
    expect(issues.pageErrors).toEqual([])
    expect(issues.consoleErrors).toEqual([])
    expect(issues.failedRequests).toEqual([])
  } finally {
    await app.close()
  }
})

test('R24：暂停→表单提交被拒并提示→恢复→刷新仍定位待办→取消确认→终态只读', async ({ page }) => {
  test.setTimeout(150_000)
  const app = await startBrowserApp({
    steps: singleTaskShellSteps({
      command: 'echo never-runs > src/never.log',
      purpose: '暂停取消流程',
      reviewSubject: 'CS-1',
      writePaths: ['src/'],
    }),
  })
  const issues = trackPageIssues(page)
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await bindWorkspaceViaUi(page, app, { name: 'lifecycle-ws' })
    const runId = await createRunViaUi(page, app, '验证暂停恢复取消')
    await page.locator('[aria-label="需求澄清表单"]').waitFor({ timeout: 20_000 })

    // 暂停：过渡后进入已暂停；待办 Dock 提示暂停期间提交会被拒绝
    await page.getByRole('button', { name: '暂停运行' }).click()
    await expect(page.locator('.run-status-tag')).toContainText('已暂停', { timeout: 15_000 })
    const form = page.locator('[aria-label="需求澄清表单"]')
    await expect(form).toBeVisible()
    await expect(page.locator('.dock')).toContainText('运行已暂停')
    await page.screenshot({ path: join(SHOT_DIR, '03-paused.png') })

    // 暂停期间：表单保留草稿但提交按钮禁用（UI 前置阻止）；服务端仍会拒绝绕过 UI 的提交（409）
    await form.locator('textarea').first().fill('暂停期间的草稿')
    await expect(page.getByRole('button', { name: '提交回答' })).toBeDisabled()
    const pausedSnap = await app.api<any>('GET', `/api/v1/runs/${runId}`)
    const openClar = pausedSnap.interactions.find((i: any) => i.kind === 'clarification' && i.state === 'open')
    await expect(
      app.api('POST', `/api/v1/runs/${runId}/interactions/${openClar.interactionId}/answers`, {
        kind: 'clarification',
        expectedVersion: openClar.version,
        payload: { answers: { scope: '绕过 UI 的提交' } },
      }),
    ).rejects.toThrow(/409/)
    await expect(form).toBeVisible()
    await expect(page.locator('.run-status-tag')).toContainText('已暂停')

    // 恢复：等待中 → 刷新页面后仍定位到待办表单
    await page.getByRole('button', { name: '恢复' }).click()
    await expect(page.locator('.run-status-tag')).toContainText('等待用户', { timeout: 15_000 })
    await page.reload({ waitUntil: 'networkidle' })
    await page.locator('[aria-label="需求澄清表单"]').waitFor({ timeout: 15_000 })
    await expect(page.locator('.run-status-tag')).toContainText('等待用户')

    // 取消：二次确认，先返回不取消，再确认取消；终态只读 + 历史入口
    await page.getByRole('button', { name: '取消运行' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('取消本次运行？')
    await expect(dialog).toContainText('不会自动撤销已写入的代码')
    await page.screenshot({ path: join(SHOT_DIR, '04-cancel-modal.png') })
    await dialog.getByRole('button', { name: '继续运行' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('.run-status-tag')).toContainText('等待用户')
    await page.getByRole('button', { name: '取消运行' }).click()
    await dialog.getByRole('button', { name: '确认取消运行' }).click()
    await expect(page.locator('.run-status-tag')).toContainText('已取消', { timeout: 15_000 })
    expect(await page.getByRole('button', { name: '暂停运行' }).count()).toBe(0)
    expect(await page.getByRole('button', { name: '取消运行' }).count()).toBe(0)
    await expect(page.getByRole('link', { name: /查看历史回放/ })).toBeVisible()
    await page.screenshot({ path: join(SHOT_DIR, '05-cancelled.png') })

    // 运行历史有记录；只读回放不提供恢复/取消等动作
    await page.goto(`${app.url}/history/${runId}`, { waitUntil: 'networkidle' })
    await expect(page.getByText('只读回放').first()).toBeVisible({ timeout: 15_000 })
    // 只读：顶栏、节点详情与历史待办 Dock 均不提供恢复/取消/批准/回答等动作
    // （时间线事件按钮的名称可能复述历史摘要如“用户恢复运行”，属于导航条目而非操作按钮）
    await expect(page.locator('.history-topbar').getByRole('button', { name: /恢复|取消运行|批准一次|拒绝/ })).toHaveCount(0)
    await expect(page.locator('.panels > .panel').getByRole('button', { name: /恢复|取消运行|批准一次|拒绝|提交回答|提交裁决/ })).toHaveCount(0)
    await expect(page.locator('#history-interaction-dock').getByRole('button')).toHaveCount(0)
    expect(issues.pageErrors).toEqual([])
    expect(issues.failedRequests).toEqual([])
    expect(issues.consoleErrors).toEqual([])
  } finally {
    await app.close()
  }
})

test('R24：运行中命令可在审批标签停止；停止后不再显示停止按钮', async ({ page }) => {
  test.setTimeout(120_000)
  const longCommand = 'node -e "setTimeout(() => console.log(123), 8000)"'
  const app = await startBrowserApp({
    steps: singleTaskShellSteps({
      command: longCommand,
      purpose: '长命令用于验证停止',
      afterWrite: { path: 'src/after.ts', content: 'export const after = 1\n' },
      reviewSubject: 'CS-2',
      writePaths: ['src/'],
    }),
  })
  const issues = trackPageIssues(page)
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await bindWorkspaceViaUi(page, app, { name: 'stop-ws' })
    const runId = await createRunViaUi(page, app, '验证停止运行中命令')
    await answerClarificationViaUi(page, '范围确认：单任务')
    await selectProposalViaUi(page)
    await openPendingApprovalViaUi(page)
    await page.locator('[data-approval-id]').first().getByRole('button', { name: /批准一次/ }).click()

    // 命令记录出现“运行中”与“停止命令”
    const stopButton = page.locator('.stop-command-btn')
    await stopButton.waitFor({ timeout: 15_000 })
    const commandItem = page.locator('.command-item[data-command-state="running"]').first()
    await expect(commandItem).toContainText('运行中')
    await page.screenshot({ path: join(SHOT_DIR, '06-command-running.png') })
    await stopButton.click()
    // 停止后命令不再是 running；停止按钮消失（可能进入已取消/失败或短暂 stopping）
    await expect
      .poll(async () => {
        const snap = await app.api<any>('GET', `/api/v1/runs/${runId}`)
        const command = (snap.commands ?? []).find((c: any) => c.command === longCommand)
        return command?.state ?? 'missing'
      }, { timeout: 20_000 })
      .toMatch(/cancelled|failed|exited/)
    await expect(page.locator('.stop-command-btn')).toHaveCount(0, { timeout: 15_000 })
    await expect(page.locator('.command-item').first()).toContainText(/已取消|失败|已退出/)
    await page.screenshot({ path: join(SHOT_DIR, '07-command-stopped.png') })
    expect(issues.pageErrors).toEqual([])
    expect(issues.consoleErrors).toEqual([])
  } finally {
    await app.close()
  }
})

test('R19：暂停中开启“本次全部批准”→ 恢复后待批自动放行并交付；快照审批不重复', async ({ page }) => {
  test.setTimeout(120_000)
  const app = await startBrowserApp({
    steps: singleTaskShellSteps({
      command: 'mkdir -p src && echo resume-run >> src/run.log',
      purpose: '验证暂停中开启全部批准后恢复自动放行',
      afterWrite: { path: 'src/after.ts', content: 'export const after = 1\n' },
      reviewSubject: 'CS-3',
      writePaths: ['src/'],
    }),
  })
  const issues = trackPageIssues(page)
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await bindWorkspaceViaUi(page, app, { name: 'resume-policy-ws' })
    const runId = await createRunViaUi(page, app, '暂停中开启全部批准')
    await answerClarificationViaUi(page, '范围确认：单任务')
    await selectProposalViaUi(page)
    await openPendingApprovalViaUi(page)

    // 先暂停（待批保留），再在暂停中开启“本次运行全部批准”
    await page.getByRole('button', { name: '暂停运行' }).click()
    await expect(page.locator('.run-status-tag')).toContainText('已暂停', { timeout: 15_000 })
    const modeButton = page.getByRole('button', { name: /审批模式：/ })
    await modeButton.click()
    await page.getByRole('dialog').getByRole('button', { name: '本次运行全部批准' }).click()
    await expect(modeButton).toContainText('本次全部批准', { timeout: 10_000 })
    await page.waitForTimeout(500)
    // 暂停中不会启动命令
    expect(existsSync(join(app.repo, 'src/run.log'))).toBe(false)
    let snap = await app.api<any>('GET', `/api/v1/runs/${runId}`)
    expect(snap.config.shellPolicy).toBe('allow_all')
    // 审批不重复（同一 approvalId 只出现一次；待办计数与审批卡一致）
    const ids = snap.approvals.map((a: any) => a.approvalId)
    expect(new Set(ids).size).toBe(ids.length)
    await expect(page.locator('button.todo-pill')).not.toContainText('待办 2')

    // 恢复：仍处于“本次全部批准”，被退回待审的 Shell 审批应自动放行并执行 → 交付
    await page.getByRole('button', { name: '恢复' }).click()
    await expect(page.locator('.run-status-tag')).toContainText('已交付', { timeout: 25_000 })
    snap = await waitSnapshot(app, runId, (s) => s.status === 'completed', 'completed')
    expect(existsSync(join(app.repo, 'src/run.log')), '恢复后命令应自动执行').toBe(true)
    expect(existsSync(join(app.repo, 'src/after.ts'))).toBe(true)
    const approval = snap.approvals.find((a: any) => a.kind === 'shell')
    expect(approval.state).toBe('consumed')
    expect(approval.auto === true || approval.decision === 'auto' || approval.decision === 'all_for_run').toBe(true)
    const finalIds = snap.approvals.map((a: any) => a.approvalId)
    expect(new Set(finalIds).size).toBe(finalIds.length)
    expect(issues.pageErrors).toEqual([])
    expect(issues.consoleErrors).toEqual([])
    expect(issues.failedRequests).toEqual([])
  } finally {
    await app.close()
  }
})

test('R19/390：窄屏长命令审批操作区吸底可见，批准后正常交付', async ({ page }) => {
  test.setTimeout(120_000)
  // 26 段 echo 写入拼成多行长命令：在 390 视口里把审批卡撑到远超一屏，验证操作区吸底仍首屏可达。
  const longCommandLines = Array.from({ length: 26 }, (_, i) => `echo line-${String(i + 1).padStart(2, '0')} >> src/run.log`)
  longCommandLines[0] = `mkdir -p src && ${longCommandLines[0]}`
  const longCommand = longCommandLines.join('\n')
  // 命令后扫描与执行后扫描通常产生 CS-1/CS-2 两个变更集；若命令扫描未生成变更集，则最新为 CS-1。
  // 给审查者补一条重试步骤：首次按 CS-2 提交若收到 STALE_REVIEW，下一次按 CS-1 提交。
  const steps = [
    ...singleTaskShellSteps({
      command: longCommand,
      purpose: '验证窄屏长命令审批操作区',
      afterWrite: { path: 'src/after.ts', content: 'export const after = 1\n' },
      reviewSubject: 'CS-2',
      writePaths: ['src/'],
    }),
    {
      when: { role: 'reviewer_code', phase: 'review_code', lastToolName: 'submit_review' },
      response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'CS-1', issues: [] } }] },
    },
  ] as ReturnType<typeof singleTaskShellSteps>
  const app = await startBrowserApp({ steps })
  const issues = trackPageIssues(page)
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await bindWorkspaceViaUi(page, app, { name: 'long-cmd-ws' })
    const runId = await createRunViaUi(page, app, '验证窄屏长命令审批')
    await answerClarificationViaUi(page, '范围确认：单任务')
    await selectProposalViaUi(page)
    // 切换到 390 窄屏后再打开待批：命令正文远高于一屏，操作按钮应吸底并留在首屏内
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(200)
    await openPendingApprovalViaUi(page)
    const card = page.locator('[data-approval-id]').first()
    await expect(card).toContainText('echo line-26 >> src/run.log')
    const buttons = [
      card.getByRole('button', { name: /拒绝/ }),
      card.getByRole('button', { name: /批准一次/ }),
      card.getByRole('button', { name: /本次全部批准/ }),
    ]
    for (const button of buttons) {
      await expect(button).toBeInViewport()
      await expect(button.locator('svg.ico')).toHaveAttribute('aria-hidden', 'true')
    }
    await page.waitForTimeout(200)
    const audit = await auditLayout(page)
    expect(audit.issues.filter((i) => i.kind !== 'small-target').map((i) => `[${i.kind}] ${i.detail}`)).toEqual([])
    await page.screenshot({ path: join(SHOT_DIR, '08-long-command-390.png') })
    const approveOnce = card.getByRole('button', { name: /批准一次/ })
    await approveOnce.focus()
    await expect(approveOnce).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.locator('.run-status-tag')).toContainText('已交付', { timeout: 25_000 })
    const done = await waitForRunStatus(app, runId, ['completed'], 20_000)
    expect(done.status).toBe('completed')
    expect(existsSync(join(app.repo, 'src/run.log')), '长命令批准后应执行').toBe(true)
    expect(issues.pageErrors).toEqual([])
    expect(issues.consoleErrors).toEqual([])
    expect(issues.failedRequests).toEqual([])
  } finally {
    await app.close()
  }
})
