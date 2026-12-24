import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { isTerminalRunStatus } from '@se-workflow/contracts'
import type { RunSnapshot } from '@se-workflow/contracts'
import { apiGet } from '../../transport/api.js'
import { createRunEventStream, StreamCursor } from '../../transport/sse.js'
import type { DeltaPayload, DeltaUpdate, RunEventStream, StreamEvent } from '../../transport/sse.js'
import { qk } from '../../transport/queries.js'
import { useAppStore } from '../../transport/store.js'

export const RUN_EVENT_REFRESH_DEBOUNCE_MS = 120
const DELTA_CLEANUP_MS = 2000

/**
 * 运行页实时事件编排（SSE）：
 * - 只监听当前 runId；快照提供初始 lastSeq 作为 after；本地游标忽略重复 seq。
 * - 逐条递增本地游标，收到非增量事件后防抖（约 120ms）重新拉取快照与当前节点详情（以及活动中的其他运行查询）。
 * - message.delta 每 100ms 按 messageId + offset 拼接到实时草稿；message.completed 后用节点详情校正并清理草稿。
 * - 缺号（seq > seen+1）时以当前 after 重连回补并重拉快照；收到 snapshot.required 时停止旧流、拉新快照后以新 lastSeq 重连。
 * - 断线重连、指数退避由 createRunEventStream 负责；运行终态或只读快照时关闭事件流。
 */
export function useRunEvents(runId: string, snapshot: RunSnapshot | null): void {
  const queryClient = useQueryClient()
  const pushDeltas = useAppStore((s) => s.pushDeltas)
  const completeDelta = useAppStore((s) => s.completeDelta)
  const dropDelta = useAppStore((s) => s.dropDelta)
  const clearRunDeltas = useAppStore((s) => s.clearRunDeltas)

  const cursorRef = useRef<StreamCursor>(new StreamCursor(0))
  const streamRef = useRef<RunEventStream | null>(null)
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cleanupTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const openedOnceRef = useRef(false)

  const enabled = Boolean(snapshot && !snapshot.readOnly && !isTerminalRunStatus(snapshot.status))

  // 切换运行：重置游标并停止旧流，避免跨运行复用序号或事件。
  useEffect(() => {
    cursorRef.current = new StreamCursor(0)
    openedOnceRef.current = false
    streamRef.current?.stop()
    streamRef.current = null
    return () => {
      streamRef.current?.stop()
      streamRef.current = null
    }
  }, [runId])

  // 仅初次接入时从快照开始。刷新快照不含未完成正文，不能跳过仍在路上的其他节点增量。
  useEffect(() => {
    if (snapshot && !streamRef.current) cursorRef.current.catchUp(snapshot.lastSeq)
  }, [snapshot, snapshot?.lastSeq])

  // 终态清理实时草稿（避免“生成中”残留）。
  useEffect(() => {
    if (snapshot && isTerminalRunStatus(snapshot.status)) {
      clearRunDeltas(runId)
    }
  }, [snapshot?.status, runId, clearRunDeltas])

  useEffect(() => {
    if (!enabled) {
      streamRef.current?.stop()
      streamRef.current = null
      return
    }
    const state = { disposed: false }
    const qc = queryClient

    let pending: DeltaUpdate[] = []
    let batchTimer: ReturnType<typeof setTimeout> | undefined
    const flush = () => {
      clearTimeout(batchTimer)
      batchTimer = undefined
      if (pending.length) pushDeltas(runId, pending)
      pending = []
    }

    const scheduleRefresh = () => {
      if (state.disposed) return
      // 持续有并行工具事件时也要按期刷新，避免反复重置计时器。
      if (refreshTimerRef.current) return
      refreshTimerRef.current = setTimeout(() => {
        refreshTimerRef.current = null
        if (state.disposed) return
        // ['run', runId, ...] 覆盖快照、当前节点详情及产物/文件/任务/方案等活动查询。
        void qc.invalidateQueries({ queryKey: qk.run(runId) })
        void qc.invalidateQueries({ queryKey: qk.activeRun })
        void qc.invalidateQueries({ queryKey: ['approvals'] })
      }, RUN_EVENT_REFRESH_DEBOUNCE_MS)
    }

    const fetchFreshSnapshot = async (): Promise<RunSnapshot | null> => {
      try {
        const fresh = await apiGet<RunSnapshot>(`/runs/${encodeURIComponent(runId)}`)
        qc.setQueryData<RunSnapshot>(qk.snapshot(runId), fresh)
        return fresh
      } catch {
        return null
      }
    }

    // 服务端要求重建快照（历史不足、缺号、版本不兼容等）：旧流不可信，拉新快照后从新 lastSeq 重连。
    const handleSnapshotRequired = () => {
      flush()
      streamRef.current?.stop()
      void fetchFreshSnapshot().then((fresh) => {
        if (state.disposed) return
        if (fresh) {
          cursorRef.current.reset(fresh.lastSeq)
          openedOnceRef.current = true
          streamRef.current?.start()
          // 快照已写入缓存；刷新节点详情等从属查询。
          void qc.invalidateQueries({
            queryKey: qk.run(runId),
            predicate: (query) => query.queryKey[2] !== 'snapshot',
          })
        } else {
          // 快照暂时失败：退避后重连；服务端会再次发送快照指令或用 after 回补。
          window.setTimeout(() => {
            if (state.disposed) return
            streamRef.current?.restart()
          }, 1500)
        }
      })
    }

    // 检测到缺号：以当前已见最大 seq 重连让服务端回补，同时刷新快照兜底。
    const handleGap = () => {
      void qc.invalidateQueries({ queryKey: qk.snapshot(runId) })
      streamRef.current?.restart()
    }

    const onEvent = (event: StreamEvent) => {
      if (state.disposed) return
      if (event.runId && event.runId !== runId) return
      const verdict = cursorRef.current.accept(event.seq)
      if (verdict === 'ignore') return
      if (verdict === 'gap') {
        handleGap()
        return
      }
      if (event.kind === 'message.delta') {
        const payload = event.payload as Record<string, unknown>
        const messageId = typeof payload.messageId === 'string' ? payload.messageId : ''
        if (messageId) {
          const delta: DeltaPayload = {
            messageId,
            agentId: typeof payload.agentId === 'string' ? payload.agentId : event.agentId,
            role: typeof payload.role === 'string' ? payload.role : undefined,
            offset: typeof payload.offset === 'number' ? payload.offset : undefined,
            delta: typeof payload.delta === 'string' ? payload.delta : undefined,
          }
          pending.push({
            payload: delta,
            meta: {
              nodeId: event.nodeId,
              attemptId: event.attemptId,
              taskId: typeof payload.taskId === 'string' ? payload.taskId : undefined,
            },
          })
          batchTimer ??= setTimeout(flush, 100)
        }
        return
      }
      if (event.kind === 'message.completed') {
        flush()
        const messageId = typeof event.payload.messageId === 'string' ? event.payload.messageId : ''
        if (messageId) {
          completeDelta(runId, messageId)
          const existing = cleanupTimersRef.current.get(messageId)
          if (existing) clearTimeout(existing)
          const timer = setTimeout(() => {
            cleanupTimersRef.current.delete(messageId)
            dropDelta(runId, messageId)
          }, DELTA_CLEANUP_MS)
          cleanupTimersRef.current.set(messageId, timer)
        }
      }
      // 非增量事件：防抖刷新快照与当前节点详情。
      scheduleRefresh()
    }

    const onOpen = () => {
      if (!openedOnceRef.current) {
        openedOnceRef.current = true
        return
      }
      // 断线重连成功：对齐快照，避免离线期间漏事件。
      scheduleRefresh()
    }

    const stream = createRunEventStream({
      runId,
      getAfter: () => cursorRef.current.seenSeq,
      handlers: {
        onEvent,
        onOpen,
        onSnapshotRequired: handleSnapshotRequired,
        // 断线重连由内部指数退避处理；20s 轮询作为兜底，不在界面上反复打扰用户。
        onError: () => {},
      },
    })
    streamRef.current = stream
    stream.start()

    return () => {
      state.disposed = true
      clearTimeout(batchTimer)
      pending = []
      stream.stop()
      if (streamRef.current === stream) streamRef.current = null
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current)
        refreshTimerRef.current = null
      }
      for (const timer of cleanupTimersRef.current.values()) clearTimeout(timer)
      cleanupTimersRef.current.clear()
    }
  }, [runId, enabled, queryClient, pushDeltas, completeDelta, dropDelta])
}
