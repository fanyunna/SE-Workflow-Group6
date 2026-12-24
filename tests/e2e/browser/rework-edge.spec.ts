import type { NodeView } from '@se-workflow/contracts'
import { expect, test } from 'playwright/test'
import { startBrowserApp } from './harness.js'

test('复议虚线绕开节点卡片，并从下方指回讨论', async ({ page }) => {
  const app = await startBrowserApp()
  try {
    const runId = 'W-rework'
    const modelRef = { providerId: 'fake', modelId: 'fake' }
    const nodeSpecs = [
      { nodeId: 'D1', kind: 'discussion', title: '原议题', topicId: 'TP-1-1' },
      { nodeId: 'R1', kind: 'requirements', title: '需求规格' },
      { nodeId: 'RV1', kind: 'requirement_review', title: '需求审查' },
      { nodeId: 'D2', kind: 'discussion', title: '超时规则', topicId: 'TP-2-1' },
    ] satisfies Array<Pick<NodeView, 'nodeId' | 'kind' | 'title' | 'topicId'>>
    const nodes = nodeSpecs.map<NodeView>((node) => ({
      ...node,
      status: 'done', attemptId: `A-${node.nodeId}`, attemptNo: 1, startedAt: '2026-12-24T10:00:00Z',
    }))
    await page.route(`**/api/v1/runs/${runId}`, (route) => route.fulfill({ json: {
      runId, title: '复议箭头布局', workspaceId: 'ws', workspaceLabel: '测试工作区', status: 'completed',
      phase: 'deliver', version: 1, lastSeq: 1, nodes, modelRef, config: { modelRef },
      agents: [], interactions: [], approvals: [], tasks: [], reviews: [], deliveries: [], changes: [],
      artifacts: { requirements: [], design: [], tasks: [] }, proposals: { batches: [] },
      usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0, requests: 0 },
    } }))
    const target = nodes[3]!
    await page.route(`**/api/v1/runs/${runId}/nodes/${target.nodeId}**`, (route) => route.fulfill({ json: {
      runId, node: target, attempts: [target], attemptId: target.attemptId, tools: [], approvals: [], messages: [],
    } }))
    await page.goto(`${app.url}/runs/${runId}`)

    const edge = page.locator('.edge-rework')
    await expect(edge.getByText('复议', { exact: true })).toBeVisible()
    await expect(edge.locator('.react-flow__edge-path')).toHaveAttribute('marker-end', /url\(['"]?#.+\)/)
    await expect.poll(() => edge.evaluate((group) => {
      const graph = group.closest('.react-flow')!
      const path = group.querySelector<SVGPathElement>('.react-flow__edge-path')!
      const matrix = path.getScreenCTM()!
      const length = path.getTotalLength()
      const pointAt = (distance: number) => path.getPointAtLength(distance).matrixTransform(matrix)
      const cards = Array.from(graph.querySelectorAll('.flow-node'), (card) => card.getBoundingClientRect())
      const review = graph.querySelector('[data-node-id="RV1"]')!.getBoundingClientRect()
      const discussion = graph.querySelector('[data-node-id="D2"]')!.getBoundingClientRect()
      const label = group.querySelector('.react-flow__edge-text')!.getBoundingClientRect()
      const start = pointAt(0)
      const end = pointAt(length)
      const steps = Math.ceil(length)
      const points = Array.from({ length: steps + 1 }, (_, i) => pointAt(length * i / steps))
      return {
        crossesCard: points.some(({ x, y }) => cards.some((card) =>
          x > card.left + 1 && x < card.right - 1 && y > card.top + 1 && y < card.bottom - 1,
        )),
        labelBesideCards: label.left > Math.max(...cards.map((card) => card.right)),
        leavesReview: start.x > review.left && start.x < review.right && Math.abs(start.y - review.top) < 12,
        pointsToDiscussion: end.x > discussion.left && end.x < discussion.right
          && Math.abs(end.y - discussion.bottom) < 12 && end.y < pointAt(length - 4).y,
      }
    })).toEqual({ crossesCard: false, labelBesideCards: true, leavesReview: true, pointsToDiscussion: true })
  } finally {
    await app.close()
  }
})
