import { expect, test } from 'playwright/test'
import { startBrowserApp } from './harness.js'

test('三个并行执行者的输出与画布同步，旧尝试和其他节点的草稿互不混入', async ({ page }, testInfo) => {
  const app = await startBrowserApp()
  try {
    const runId = 'W-parallel'
    const modelRef = { providerId: 'fake', modelId: 'fake', effort: 'high' }
    const startedAt = new Date(Date.now() - 7000).toISOString()
    const tasks = [1, 2, 3].map((i) => ({
      taskId: 'T' + i, nodeId: 'N' + i, ownerAgentId: 'worker' + i, title: '任务 ' + i, revision: 1,
      status: 'running', dependencies: [], readPaths: [], writePaths: [], requirements: [],
    }))
    const nodes = [
      { nodeId: 'N0', agentId: 'orchestrator', role: 'orchestrator', title: '编排器协调' },
      ...tasks.map(({ nodeId, ownerAgentId, taskId, title }) => ({ nodeId, agentId: ownerAgentId, role: 'executor', taskId, title })),
    ].map((n) => ({ ...n, startedAt, kind: 'task', attemptId: n.nodeId + '-2', attemptNo: 2, status: 'running' }))
    const snapshot = {
      runId, title: '并行输出', workspaceId: 'ws', workspaceLabel: 'test', status: 'active', phase: 'execute',
      version: 1, lastSeq: 1, asOfSeq: 1, nodes, modelRef, config: { modelRef },
      agents: [{
        agentId: 'worker2', name: '执行者二', role: 'executor', sessionId: 's2',
        thinkingAttemptId: 'N2-2', thinking: true, modelRef: { ...modelRef, effort: 'max' },
      }],
      interactions: [], approvals: [], tasks, reviews: [], deliveries: [], changes: [],
      commands: [{ approvalId: 'ap', command: 'pnpm typecheck', state: 'exited', exitCode: 0, outputPreview: '类型检查成功' }],
      artifacts: { requirements: [], design: [], tasks: [] }, proposals: { batches: [] },
      usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0, requests: 0 },
    }
    await page.route('**/api/v1/runs/W-parallel', (route) => route.fulfill({ json: snapshot }))
    await page.route('**/api/v1/runs/W-parallel/tasks**', (route) => route.fulfill({ json: { items: tasks } }))
    await page.route('**/api/v1/runs/W-parallel/tasks/*/messages*', (route) => route.fulfill({ json: { items: [] } }))
    await page.route('**/api/v1/runs/W-parallel/nodes/**', (route) => {
      const url = new URL(route.request().url())
      const node = nodes.find((n) => url.pathname.endsWith('/' + n.nodeId))!
      const old = { ...node, attemptId: node.nodeId + '-1', attemptNo: 1, status: 'done' }
      const attemptId = url.searchParams.get('attemptId') ?? node.attemptId
      const tools = ['read', 'grep', 'shell'].map((name, i) => ({
        name, requestedSeq: i + 3, toolCallId: String(i), status: 'ok', sessionId: node.agentId,
        agentId: node.agentId, target: ['src/App.tsx', 'useRunEvents'][i], approvalId: i === 2 ? 'ap' : undefined,
      }))
      return route.fulfill({ json: { runId, node, attempts: [old, node], attemptId, tools, approvals: [],
        messages: [{ messageId: 'thought', role: node.role, agentId: node.agentId, sessionId: node.agentId,
          kind: 'analysis', visibility: 'public', complete: true, thinkingSummary: true, seq: 2, at: startedAt,
          content: '核对 ' + attemptId + ' 的事件归属，确认切换任务后只展示当前任务的输出。' },
          { messageId: 'msg', role: 'user', agentId: 'user', visibility: 'public', complete: true,
          at: startedAt, seq: 1, content: '检查任务 ' + attemptId }] } })
    })
    await page.addInitScript(() => {
      class Stream extends EventTarget {
        constructor() {
          super()
          Object.assign(window, { parallelTestStream: this })
        }
        close() {}
      }
      Object.assign(window, { EventSource: Stream })
    })
    await page.goto(app.url + '/runs/' + runId)
    const bar = page.getByRole('group', { name: '切换执行 Agent' })
    await expect(bar.getByRole('button')).toHaveCount(4)
    await page.evaluate(() => {
      const stream = (window as Window & { parallelTestStream?: EventTarget }).parallelTestStream!
      for (const [i, attemptId] of ['N1-1', 'N1-2', 'N2-2', 'N3-2'].entries()) {
        stream.dispatchEvent(new MessageEvent('message.delta', { data: JSON.stringify({
          seq: i + 2, nodeId: attemptId.slice(0, 2), attemptId,
          payload: { messageId: 'm' + i, delta: '执行输出 ' + attemptId, offset: 0 },
        }) }))
      }
    })
    for (const i of [2, 3, 1]) {
      await bar.getByRole('button', { name: 'T' + i }).click()
      await expect(page.locator('[data-node-id="N' + i + '"]').first()).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('[data-live-message-id]')).toHaveCount(1)
      await expect(page.getByText('执行者二 · 思考中…')).toHaveCount(i === 2 ? 1 : 0)
      if (i === 2) await expect(page.locator('.stats')).toContainText('最高')
      await expect(page.locator('.live-stream')).toContainText('执行输出 N' + i + '-2')
    }
    const thought = page.locator('.thinking-row')
    await expect(page.locator('.process-rows > details').first()).toHaveClass(/thinking-row/)
    await expect(thought.locator('summary')).toContainText('思考')
    await expect(thought.locator('summary')).toContainText('核对 N1-2')
    await thought.locator('summary').click()
    await expect(thought.locator('.tool-body')).toBeVisible()
    await thought.locator('summary').click()
    await expect(page.locator('.file-target')).toHaveText('src/App.tsx')
    await page.screenshot({ path: testInfo.outputPath('parallel.png') })
    await page.locator('[data-tool-call-id="2"] summary').click()
    await expect(page.locator('.tool-body:visible')).toContainText('类型检查成功')
    await page.getByLabel('选择尝试版本').selectOption('N1-1')
    await expect(page.locator('.bubble')).toContainText('N1-1')
    await expect(page.locator('.live-stream')).not.toBeAttached()
    await expect(page.locator('.process-log')).not.toHaveAttribute('open', '')
    await page.setViewportSize({ width: 390, height: 844 })
    await bar.getByRole('button', { name: 'T3' }).click()
    await expect(page.locator('.live-stream')).toContainText('执行输出 N3-2')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  } finally {
    await app.close()
  }
})
