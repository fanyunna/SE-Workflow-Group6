import { describe, expect, it, vi } from 'vitest'
import {
  applyDelta,
  applyDeltaBatch,
  createRunEventStream,
  markDeltaCompleted,
  removeDelta,
  StreamCursor,
} from '../src/transport/sse.js'
import type { DeltaMap, StreamEvent } from '../src/transport/sse.js'

describe('SSE 去重、缺号与 message.delta 拼接（纯函数）', () => {
  it('分批合并一万片，跨批乱序、重放和并行发言不改变已发布内容', () => {
    const chunks = Array.from({ length: 10000 }, (_, offset) => ({
      payload: { messageId: 'M', offset, delta: String(offset % 10) },
    }))
    let state: DeltaMap = {}
    for (let i = 0; i < chunks.length; i += 100) {
      state = applyDeltaBatch(state, 'W', chunks.slice(i, i + 100))
    }
    expect(state['W:M']?.content).toBe('0123456789'.repeat(1000))
    expect(applyDeltaBatch(state, 'W', chunks)).toBe(state)
    const first = applyDeltaBatch(state, 'W', [
      { payload: { messageId: 'B', delta: '后', offset: 1 }, meta: { nodeId: 'N' } },
    ])
    const next = applyDeltaBatch(first, 'W', [
      { payload: { messageId: 'B', delta: '前', offset: 0 } },
      { payload: { messageId: 'M', delta: '末' } },
      { payload: { messageId: 'B', delta: '重', offset: 1 } },
      { payload: { messageId: 'B', delta: '尾' } },
    ])
    expect(first['W:B']?.parts).toEqual({ 1: '后' })
    expect(next['W:B']).toMatchObject({ content: '前后尾', nodeId: 'N' })
    expect(next['W:M']?.content).toBe('0123456789'.repeat(1000) + '末')
  })

  it('StreamCursor：忽略重复/倒序 seq，检测缺号，快照追平后继续接续', () => {
    const cursor = new StreamCursor(0)
    expect(cursor.accept(1)).toBe('apply')
    expect(cursor.accept(1)).toBe('ignore')
    expect(cursor.accept(2)).toBe('apply')
    // 缺号：不前进，交由上层回补/重连
    expect(cursor.accept(4)).toBe('gap')
    expect(cursor.seenSeq).toBe(2)
    // 回补/重放后可按序接续
    expect(cursor.accept(3)).toBe('apply')
    expect(cursor.accept(4)).toBe('apply')
    expect(cursor.accept(2)).toBe('ignore')
    // 快照追平只增不减
    cursor.catchUp(10)
    expect(cursor.accept(10)).toBe('ignore')
    expect(cursor.accept(11)).toBe('apply')
    cursor.catchUp(5)
    expect(cursor.seenSeq).toBe(11)
    cursor.reset(20)
    expect(cursor.accept(21)).toBe('apply')
    // 非法序号忽略
    expect(cursor.accept(0)).toBe('ignore')
    expect(cursor.accept(-1)).toBe('ignore')
  })

  it('message.delta：按 messageId + offset 拼接，重复 offset 不重复，乱序/无 offset 追加均安全', () => {
    let state: DeltaMap = {}
    // 先到 offset 6，再到 offset 0（乱序）
    state = applyDelta(state, 'W-1', { messageId: 'M-1', agentId: 'A-1', role: 'host', offset: 6, delta: 'world' }, { nodeId: 'N-1' }, 1000)
    state = applyDelta(state, 'W-1', { messageId: 'M-1', offset: 0, delta: 'hello ' }, undefined, 1001)
    const key = 'W-1:M-1'
    expect(state[key]?.content).toBe('hello world')
    expect(state[key]?.nodeId).toBe('N-1')
    expect(state[key]?.agentId).toBe('A-1')

    // 重复投递同一 offset：不重复拼接，返回原状态对象
    const before = state
    state = applyDelta(state, 'W-1', { messageId: 'M-1', offset: 0, delta: 'hello ' }, undefined, 1002)
    expect(state).toBe(before)
    expect(state[key]?.content).toBe('hello world')

    // 无 offset：追加到末尾
    state = applyDelta(state, 'W-1', { messageId: 'M-1', delta: '!' }, undefined, 1003)
    expect(state[key]?.content).toBe('hello world!')

    // 不同运行的同名 messageId 不串线
    state = applyDelta(state, 'W-2', { messageId: 'M-1', offset: 0, delta: 'other run' }, undefined, 1004)
    expect(state['W-1:M-1']?.content).toBe('hello world!')
    expect(state['W-2:M-1']?.content).toBe('other run')

    // 完成标记与清理
    state = markDeltaCompleted(state, 'W-1', 'M-1', 1005)
    expect(state[key]?.completed).toBe(true)
    state = removeDelta(state, 'W-1', 'M-1')
    expect(state[key]).toBeUndefined()
    expect(state['W-2:M-1']).toBeDefined()
  })
})

class FakeEventSource {
  static instances: FakeEventSource[] = []
  url: string
  onopen: ((event: Event) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  closed = false
  listeners = new Map<string, Set<(event: MessageEvent) => void>>()

  constructor(url: string) {
    this.url = url
    FakeEventSource.instances.push(this)
  }
  addEventListener(type: string, listener: (event: MessageEvent) => void): void {
    const set = this.listeners.get(type) ?? new Set()
    set.add(listener)
    this.listeners.set(type, set)
  }
  close(): void {
    this.closed = true
  }
  emit(type: string, data: unknown): void {
    const event = { data: JSON.stringify(data), type, lastEventId: '' } as MessageEvent
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }
  triggerOpen(): void {
    this.onopen?.(new Event('open'))
  }
  triggerError(): void {
    this.onerror?.(new Event('error'))
  }
}

describe('SSE 连接：事件解析、after 续读、指数退避重连与 snapshot.required', () => {
  it('断线后按 after=已见最大 seq 重连并指数退避；事件去重由游标层完成；控制事件触发快照重建', async () => {
    vi.useFakeTimers()
    try {
      FakeEventSource.instances = []
      let seen = 5
      const events: StreamEvent[] = []
      const snapshotRequired = vi.fn()
      const reconnects: Array<{ attempt: number; delay: number }> = []
      const stream = createRunEventStream({
        runId: 'W-1',
        getAfter: () => seen,
        EventSourceImpl: FakeEventSource as unknown as typeof EventSource,
        baseDelayMs: 100,
        maxDelayMs: 400,
        handlers: {
          onEvent: (event) => events.push(event),
          onSnapshotRequired: snapshotRequired,
          onReconnect: (attempt, delay) => reconnects.push({ attempt, delay }),
        },
      })
      const current = (): FakeEventSource => {
        const instance = FakeEventSource.instances[FakeEventSource.instances.length - 1]
        if (!instance) throw new Error('没有 EventSource 实例')
        return instance
      }

      stream.start()
      expect(FakeEventSource.instances).toHaveLength(1)
      expect(current().url).toBe('/api/v1/runs/W-1/events?after=5')

      current().triggerOpen()
      expect(stream.isActive()).toBe(true)

      // 解析命名事件：event: message.delta + data JSON
      current().emit('message.delta', {
        schema: 1,
        runId: 'W-1',
        seq: 6,
        kind: 'message.delta',
        nodeId: 'N-1',
        agentId: 'A-1',
        at: '2026-12-23T10:00:00.000Z',
        payload: { messageId: 'M-1', agentId: 'A-1', role: 'host', offset: 0, delta: 'hi' },
      })
      expect(events).toHaveLength(1)
      expect(events[0]?.kind).toBe('message.delta')
      expect(events[0]?.seq).toBe(6)
      expect(events[0]?.nodeId).toBe('N-1')
      expect(events[0]?.payload).toMatchObject({ messageId: 'M-1', offset: 0, delta: 'hi' })

      // 测试层游标应用了 seq=6；断线后按 after=6 重连，首次退避 100ms
      seen = 6
      current().triggerError()
      expect(current().closed).toBe(true)
      await vi.advanceTimersByTimeAsync(99)
      expect(FakeEventSource.instances).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(FakeEventSource.instances).toHaveLength(2)
      expect(current().url).toBe('/api/v1/runs/W-1/events?after=6')
      expect(reconnects[0]).toEqual({ attempt: 1, delay: 100 })

      // 重连后仍未收到事件再次失败：退避加倍为 200ms（期间没有事件重置退避）
      current().triggerOpen()
      current().triggerError()
      await vi.advanceTimersByTimeAsync(150)
      expect(FakeEventSource.instances).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(60)
      expect(FakeEventSource.instances).toHaveLength(3)
      expect(current().url).toBe('/api/v1/runs/W-1/events?after=6')
      expect(reconnects[1]).toEqual({ attempt: 2, delay: 200 })

      // 收到事件后重置退避；snapshot.required 控制事件触发重建快照（不当作普通事件）
      current().triggerOpen()
      current().emit('snapshot.required', { reason: 'gap', expectedSeq: 9, nextSeq: 10 })
      expect(snapshotRequired).toHaveBeenCalledTimes(1)
      expect(events).toHaveLength(1)

      // stop 后关闭连接且不再重连
      stream.stop()
      expect(current().closed).toBe(true)
      expect(stream.isActive()).toBe(false)
      current().triggerError()
      await vi.advanceTimersByTimeAsync(1000)
      expect(FakeEventSource.instances).toHaveLength(3)
    } finally {
      vi.useRealTimers()
    }
  })
})
