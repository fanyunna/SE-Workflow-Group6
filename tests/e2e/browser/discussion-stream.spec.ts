import { expect, test } from 'playwright/test'
import { startBrowserApp } from './harness.js'

declare global {
  interface Window {
    discussionTestStream: EventTarget
  }
}

test('群聊长发言期间保留 Markdown，切换标签后仍能跟随并接收完整正文', async ({ page }) => {
  const app = await startBrowserApp()
  try {
    const runId = 'W-stream'
    const node = { nodeId: 'N-disc', title: '议题 长发言', kind: 'discussion', status: 'running', attemptId: 'A1', attemptNo: 1 }
    const previous = { ...node, nodeId: 'N-prev', title: '上一议题', status: 'done' }
    const modelRef = { providerId: 'fake', modelId: 'fake', effort: 'high' }
    const snapshot = {
      runId, title: '长发言', workspaceId: 'ws', workspaceLabel: 'test', status: 'active', phase: 'speak',
      version: 1, lastSeq: 1, asOfSeq: 1, nodes: [previous, node], agents: [], modelRef, config: { modelRef },
      interactions: [], approvals: [], commands: [], tasks: [], reviews: [], deliveries: [], changes: [],
      artifacts: { requirements: [], design: [], tasks: [] }, proposals: { batches: [] },
      usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0, requests: 0 },
    }
    const table = '|现象|依据|\n|---|---|\n|启动异常|日志|\n\n'
    const message = {
      messageId: 'old', role: 'host', agentId: 'host', kind: 'speech', visibility: 'public',
      content: table.repeat(30), at: '2026-12-23T10:00:00Z', complete: true, seq: 1,
    }
    const body = (table + '**结论** ' + '讨论内容'.repeat(40) + '\n\n').repeat(60).slice(0, 9999) + '末'
    let done = false
    await page.route('**/api/v1/runs/W-stream', (route) => route.fulfill({ json: snapshot }))
    await page.route('**/api/v1/runs/W-stream/nodes/**', (route) => route.fulfill({ json: {
      runId, node, attempts: [{ attemptId: 'A1', attemptNo: 1, status: 'running' }], attemptId: 'A1',
      messages: done ? [message, { ...message, messageId: 'live', seq: 10002, content: body }] : [message],
      tools: [], approvals: [],
    } }))
    await page.route('**/api/v1/runs/W-stream/nodes/N-prev*', (route) => route.fulfill({ json: {
      runId, node: previous, attempts: [], messages: [{ ...message, messageId: 'prev', content: '此前发言' }],
      tools: [], approvals: [],
    } }))
    // 用命名事件经过生产 SSE 解码、游标和状态层，固定片段节奏，避免模型和磁盘耗时影响结果。
    await page.addInitScript(() => {
      class Stream extends EventTarget {
        constructor() {
          super()
          window.discussionTestStream = this
        }
        close() {}
      }
      Object.assign(window, { EventSource: Stream })
    })
    await page.goto(app.url + '/runs/' + runId)
    await expect(page.locator('[data-message-id="old"] table')).toHaveCount(30)
    const result = await page.evaluate(async (content) => {
      const stream = window.discussionTestStream
      const samples: number[] = []
      const tasks: number[] = []
      const observer = new PerformanceObserver((list) => tasks.push(...list.getEntries().map((e) => e.duration)))
      observer.observe({ type: 'longtask' })
      let updates = 0
      const mutations = new MutationObserver((records) => {
        if (records.some((r) => r.target.parentElement?.closest('[data-live-message-id]'))) updates++
      })
      mutations.observe(document.body, { subtree: true, childList: true, characterData: true })
      const started = performance.now()
      let sawTable = false
      for (let i = 0; i < content.length; i += 10) {
        for (let j = i; j < i + 10; j++) {
          stream.dispatchEvent(new MessageEvent('message.delta', { data: JSON.stringify({
            seq: j + 2, nodeId: 'N-disc', payload: { messageId: 'live', agentId: 'host', offset: j, delta: content[j] },
          }) }))
        }
        await new Promise((resolve) => setTimeout(resolve, 4))
        sawTable ||= Boolean(document.querySelector('[data-live-message-id] table'))
        if (i % 500 === 0) {
          const label = i % 1000 === 0 ? '轨迹' : '对话'
          const tab = Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]')).find((t) => t.textContent?.includes(label))!
          const start = performance.now()
          tab.click()
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          if (tab.getAttribute('aria-selected') !== 'true') throw Error('标签未切换')
          samples.push(performance.now() - start)
        }
      }
      observer.disconnect()
      mutations.disconnect()
      return { updates, elapsed: performance.now() - started, sawTable, p95: samples.sort((a, b) => a - b)[18], longTasks: tasks.length, longest: Math.max(0, ...tasks) }
    }, body)
    console.log('群聊交互统计 (ms)', result)
    expect(result.sawTable).toBe(true)
    const live = page.locator('[data-live-message-id="live"]')
    await expect(live).toContainText('末')
    await page.locator('.conversation-tab').evaluate((element) => { element.closest('.scroll')!.scrollTop = 0 })
    await page.getByRole('button', { name: '返回最新内容' }).click()
    await expect.poll(() => live.evaluate((element) => {
      const scroller = element.closest('.scroll')!
      return scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop
    })).toBeLessThan(2)
    const expand = page.getByRole('button', { name: /展开全部议题/ })
    await expect(expand).toHaveAttribute('aria-expanded', 'false')
    await expect(page.locator('.flow-node[data-node-id="N-disc"]')).toContainText('2 个议题')
    await expect(page.locator('[data-node-id="N-prev"]')).toHaveCount(0)
    await expand.click()
    await page.locator('[data-node-id="N-prev"]').first().click()
    await expect(page.locator('[data-message-id="prev"]')).toContainText('此前发言')
    await expect(live).toHaveCount(0)
    await page.getByRole('button', { name: /收起议题/ }).click()
    await expect(page.locator('[data-message-id="prev"]')).toContainText('此前发言')
    await page.getByRole('button', { name: '切换为节点列表视图' }).click()
    await expect(page.locator('.node-list [data-node-id="N-prev"]')).toContainText('2 个议题')
    await expand.click()
    await expect(page.locator('.node-list [data-node-id]')).toHaveCount(2)
    await page.getByRole('button', { name: '切换为流程图视图' }).click()
    await page.locator('[data-node-id="N-disc"]').first().click()
    await expect(live).toContainText('末')
    done = true
    await page.evaluate(() => {
      const stream = window.discussionTestStream
      stream.dispatchEvent(new MessageEvent('message.completed', { data: JSON.stringify({ seq: 10002, payload: { messageId: 'live' } }) }))
    })
    await expect(page.locator('[data-message-id="live"]')).toContainText('末')
    await expect(live).toHaveCount(0)
    // 第二条发言的辅助文字位于长正文之后，不能撑高整页或让顶栏随页面滚走。
    for (const [width, height] of [[2048, 1024], [1280, 720]] as const) {
      await page.setViewportSize({ width, height })
      const layout = await page.locator('.tab-scroll').evaluate((panel) => {
        panel.scrollTop = panel.scrollHeight
        return {
          panelScroll: panel.scrollTop,
          pageHeight: document.documentElement.scrollHeight,
          pageTop: window.scrollY,
          footerBottom: document.querySelector('.stats')!.getBoundingClientRect().bottom,
        }
      })
      expect(layout.panelScroll).toBeGreaterThan(0)
      expect(layout.pageHeight).toBe(height)
      expect(layout.pageTop).toBe(0)
      expect(layout.footerBottom).toBeCloseTo(height, 0)
    }
    expect(result.updates).toBeLessThan(100)
    expect(result.p95).toBeLessThan(200)
  } finally {
    await app.close()
  }
})
