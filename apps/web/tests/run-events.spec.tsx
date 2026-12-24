// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { expect, it, vi } from 'vitest'
import { useRunEvents } from '../src/features/runs/useRunEvents.js'
import { createQueryClient } from '../src/transport/queries.js'
import { useAppStore } from '../src/transport/store.js'
import { makeSnapshot } from './helpers.js'

it('运行页分批发布草稿，完成前补齐末片，切换运行取消未发布片段', () => {
  vi.useFakeTimers()
  const client = createQueryClient()
  const refresh = vi.spyOn(client, 'invalidateQueries')
  const streams: EventTarget[] = []
  class Source extends EventTarget {
    constructor() {
      super()
      streams.push(this)
    }
    close() {}
  }
  vi.stubGlobal('EventSource', Source)
  let lastSeq = 0
  const send = (seq: number, delta?: string) => {
    const payload = { messageId: 'm', delta }
    const kind = delta === undefined ? 'message.completed' : 'message.delta'
    streams.at(-1)!.dispatchEvent(new MessageEvent(kind, { data: JSON.stringify({ seq, payload, nodeId: 'task', attemptId: 'attempt-2' }) }))
  }
  const { rerender, unmount } = renderHook(
    (runId) => useRunEvents(runId, makeSnapshot({ runId, status: 'active', lastSeq })),
    {
      initialProps: 'first',
      wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    },
  )
  try {
    const drafts = () => useAppStore.getState().deltas
    act(() => {
      send(1, '开')
      send(2, '头')
      send(2, '重复')
      vi.advanceTimersByTime(99)
    })
    expect(drafts()['first:m']).toBeUndefined()
    act(() => { vi.advanceTimersByTime(101) })
    expect(drafts()['first:m']?.content).toBe('开头')
    expect(refresh).not.toHaveBeenCalled()
    lastSeq = 4
    rerender('first') // 快照先到，仍需接受在途的最后一片正文及完成事件。
    act(() => {
      send(3, '末')
      send(4)
    })
    expect(drafts()['first:m']).toMatchObject({ content: '开头末', completed: true, nodeId: 'task', attemptId: 'attempt-2' })
    act(() => { vi.advanceTimersByTime(2100) })
    expect(refresh).toHaveBeenCalled()
    expect(drafts()['first:m']).toBeUndefined()
    act(() => send(5, '旧'))
    lastSeq = 0
    rerender('second')
    act(() => {
      send(1, '新')
      vi.advanceTimersByTime(100)
    })
    expect(drafts()['first:m']).toBeUndefined()
    expect(drafts()['second:m']?.content).toBe('新')
  } finally {
    unmount()
    client.clear()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})
