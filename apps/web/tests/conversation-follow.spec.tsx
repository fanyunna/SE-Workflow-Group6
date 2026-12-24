// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { NodeDetailView, NodeView, RunSnapshot } from '@se-workflow/contracts'
import { ConversationTab } from '../src/features/timeline/ConversationTab.js'
import {
  FOLLOW_THRESHOLD_PX,
  bottomScrollTop,
  distanceFromBottom,
  followStateAfterScroll,
  isNearBottom,
} from '../src/features/timeline/conversationFollow.js'
import { useAppStore } from '../src/transport/store.js'
import { makeAgent, makeNode, makeSnapshot, renderWithApp } from './helpers.js'

describe('会话自动跟随纯函数（B）', () => {
  it('距离底部 / 接近底部 / 滚动后跟随状态 / 底部位置', () => {
    expect(distanceFromBottom({ scrollTop: 0, clientHeight: 300, scrollHeight: 1000 })).toBe(700)
    expect(distanceFromBottom({ scrollTop: 900, clientHeight: 300, scrollHeight: 1000 })).toBe(0)
    expect(isNearBottom({ scrollTop: 690, clientHeight: 300, scrollHeight: 1000 })).toBe(true)
    expect(isNearBottom({ scrollTop: 500, clientHeight: 300, scrollHeight: 1000 })).toBe(false)
    expect(isNearBottom({ scrollTop: 500, clientHeight: 300, scrollHeight: 1000 }, 200)).toBe(true)
    expect(FOLLOW_THRESHOLD_PX).toBeGreaterThan(0)
    // 用户上滚离开底部 → 停止跟随；滚回底部 → 恢复跟随
    expect(followStateAfterScroll({ scrollTop: 200, clientHeight: 300, scrollHeight: 1000 })).toBe(false)
    expect(followStateAfterScroll({ scrollTop: 880, clientHeight: 300, scrollHeight: 1000 })).toBe(true)
    expect(bottomScrollTop({ scrollHeight: 1234 })).toBe(1234)
    expect(bottomScrollTop({ scrollHeight: 0 })).toBe(0)
  })
})

const host = makeAgent({ agentId: 'A-host', role: 'host', name: '主持人' })
const node: NodeView = makeNode({ nodeId: 'N-1', kind: 'clarify', title: '需求澄清', status: 'running', agentId: 'A-host', role: 'host' })
const hostSnapshot: RunSnapshot = makeSnapshot({ runId: 'W-1', agents: [host], nodes: [node] })
const detail: NodeDetailView = {
  runId: 'W-1',
  asOfSeq: 8,
  readOnly: false,
  node,
  attempts: [{ attemptId: 'A-1', attemptNo: 1, status: 'running', startedAt: '2026-12-23T10:00:00.000Z', agentId: 'A-host', role: 'host' }],
  attemptId: 'A-1',
  messages: [
    {
      messageId: 'M-1',
      sessionId: 'S-host',
      agentId: 'A-host',
      role: 'host',
      speakerName: '主持人',
      kind: 'speech',
      visibility: 'public',
      ordinal: 1,
      complete: true,
      content: '第一条公开消息',
      seq: 1,
      at: '2026-12-23T10:00:00.000Z',
      nodeId: 'N-1',
    },
  ],
  tools: [],
  interactions: [],
  approvals: [],
  artifacts: [],
  reviews: [],
}

function renderFollow() {
  return renderWithApp(
    <div className="scroll" data-testid="scroll">
      <ConversationTab runId="W-1" snapshot={hostSnapshot} node={node} detail={detail} readOnly={false} />
    </div>,
  )
}

function pushLive(delta: string, messageId = 'M-live') {
  act(() => {
    useAppStore.getState().pushDelta(
      'W-1',
      { messageId, agentId: 'A-host', role: 'host', delta },
      { nodeId: 'N-1' },
    )
  })
}

describe('会话自动跟随与“返回最新”（B）', () => {
  it('接近底部时跟随新内容/流式增量；用户上滚后停止并出现“返回最新”，点击回到底部后继续跟随', async () => {
    const user = userEvent.setup()
    let scrollHeight = 1000
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => scrollHeight)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => 300)

    renderFollow()
    const scrollEl = screen.getByTestId('scroll')
    // 初始在底部：跟随并把视图滚到底部
    await waitFor(() => {
      expect(scrollEl.scrollTop).toBe(1000)
    })
    expect(screen.queryByRole('button', { name: '返回最新内容' })).toBeNull()

    // 用户上滚离开底部（距底 600px）→ 停止跟随，出现“返回最新”
    scrollEl.scrollTop = 100
    fireEvent.scroll(scrollEl)
    const followBtn = await screen.findByRole('button', { name: '返回最新内容' })
    expect(followBtn).toBeInTheDocument()

    // 流式增量到达：不再自动滚动（scrollTop 保持不变）
    scrollHeight = 1200
    pushLive('流式增量 A')
    expect(await screen.findByText('流式增量 A')).toBeInTheDocument()
    expect(scrollEl.scrollTop).toBe(100)
    expect(screen.getByRole('button', { name: '返回最新内容' })).toBeInTheDocument()

    // 点击“返回最新”：回到底部并恢复跟随，按钮消失
    await user.click(followBtn)
    await waitFor(() => {
      expect(scrollEl.scrollTop).toBe(1200)
    })
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: '返回最新内容' })).toBeNull()
    })

    // 恢复跟随后，后续流式增量会自动滚动到底部
    scrollHeight = 1500
    pushLive(' 流式增量 B')
    await waitFor(() => {
      expect(scrollEl.scrollTop).toBe(1500)
    })
    expect(screen.queryByRole('button', { name: '返回最新内容' })).toBeNull()
  })

  it('用户手动滚回接近底部时恢复跟随，不显示“返回最新”', async () => {
    let scrollHeight = 1000
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => scrollHeight)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => 300)
    renderFollow()
    const scrollEl = screen.getByTestId('scroll')
    await waitFor(() => {
      expect(scrollEl.scrollTop).toBe(1000)
    })
    // 上滚停止
    scrollEl.scrollTop = 100
    fireEvent.scroll(scrollEl)
    await screen.findByRole('button', { name: '返回最新内容' })
    // 滚回底部附近（距底 20px）→ 恢复跟随并隐藏按钮
    scrollEl.scrollTop = 680
    fireEvent.scroll(scrollEl)
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: '返回最新内容' })).toBeNull()
    })
    scrollHeight = 1300
    pushLive('继续流式')
    await waitFor(() => {
      expect(scrollEl.scrollTop).toBe(1300)
    })
  })
})
