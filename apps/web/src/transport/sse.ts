import { EVENT_KINDS } from '@se-workflow/contracts'
import { buildUrl } from './api.js'

/**
 * SSE 续读、去重、缺号检测与 message.delta 拼接。
 * 不依赖 EventSource 自带重连：断开后按 after=已见最大 seq 与指数退避重建；
 * 收到 snapshot.required 控制事件或缺号时由上层重拉快照后重新连接。
 */

export interface StreamEvent {
  schema?: number
  runId?: string
  seq: number
  kind: string
  nodeId?: string
  attemptId?: string
  agentId?: string
  at?: string
  payload: Record<string, unknown>
}

export type SeqVerdict = 'apply' | 'ignore' | 'gap'

/** 运行事件游标：严格递增、忽略重复、检测缺号，并可在快照补齐后追平。 */
export class StreamCursor {
  private seq: number

  constructor(initialSeq = 0) {
    this.seq = Number.isFinite(initialSeq) && initialSeq > 0 ? Math.floor(initialSeq) : 0
  }

  get seenSeq(): number {
    return this.seq
  }

  /** 判定一个事件序号：重复/非法忽略，刚好接续则应用，跳跃则视为缺号。 */
  accept(seq: number): SeqVerdict {
    if (!Number.isFinite(seq) || seq < 1) return 'ignore'
    if (seq <= this.seq) return 'ignore'
    if (seq > this.seq + 1) return 'gap'
    this.seq = seq
    return 'apply'
  }

  /** 用快照的 lastSeq 追平游标（只增不减）。 */
  catchUp(snapshotSeq: number): void {
    if (Number.isFinite(snapshotSeq) && snapshotSeq > this.seq) {
      this.seq = Math.floor(snapshotSeq)
    }
  }

  /** 重置到指定序号（重建连接、快照重建时使用）。 */
  reset(seq: number): void {
    this.seq = Number.isFinite(seq) && seq > 0 ? Math.floor(seq) : 0
  }
}

// ── message.delta 实时拼接 ──

export interface DeltaPayload {
  messageId: string
  agentId?: string
  role?: string
  offset?: number
  delta?: string
}

export interface LiveDelta {
  runId: string
  messageId: string
  agentId?: string
  role?: string
  nodeId?: string
  attemptId?: string
  taskId?: string
  /** 按 offset 分片保存；相同 offset 只保留首个片段，重复投递不会重复显示。 */
  parts: Record<number, string>
  lastOffset?: number
  content: string
  completed: boolean
  startedAt: number
  updatedAt: number
}

export type DeltaMap = Record<string, LiveDelta>

export function deltaKey(runId: string, messageId: string): string {
  return `${runId}:${messageId}`
}

function joinParts(parts: Record<number, string>): string {
  return Object.keys(parts)
    .map(Number)
    .sort((a, b) => a - b)
    .map((k) => parts[k] ?? '')
    .join('')
}

/** 按 messageId + offset 拼接流式增量；重复/乱序增量均可安全合并。 */
export function applyDelta(
  state: DeltaMap,
  runId: string,
  payload: DeltaPayload,
  meta?: { nodeId?: string; attemptId?: string; taskId?: string },
  now: number = Date.now(),
): DeltaMap {
  return applyDeltaBatch(state, runId, [{ payload, meta }], now)
}

export interface DeltaUpdate {
  payload: DeltaPayload
  meta?: { nodeId?: string; attemptId?: string; taskId?: string }
}

/** 每批只复制一次分片表。顺序到达直接追加，乱序时在批末统一重排。 */
export function applyDeltaBatch(state: DeltaMap, runId: string, updates: DeltaUpdate[], now = Date.now()): DeltaMap {
  const pending = new Map<string, LiveDelta>()
  const unordered = new Set<string>()
  for (const { payload, meta } of updates) {
    if (!payload || typeof payload.messageId !== 'string' || !payload.messageId) continue
    const key = deltaKey(runId, payload.messageId)
    let draft = pending.get(key)
    if (!draft) {
      const prev = state[key]
      draft = prev
        ? { ...prev, parts: { ...prev.parts }, updatedAt: now }
        : { runId, messageId: payload.messageId, parts: {}, content: '', completed: false, startedAt: now, updatedAt: now }
      pending.set(key, draft)
    }
    draft.agentId = payload.agentId ?? draft.agentId
    draft.role = payload.role ?? draft.role
    draft.attemptId = meta?.attemptId ?? draft.attemptId
    draft.nodeId = meta?.nodeId ?? draft.nodeId
    draft.taskId = meta?.taskId ?? draft.taskId
    const text = payload.delta
    if (typeof text !== 'string' || !text) continue
    const explicit = typeof payload.offset === 'number' && Number.isFinite(payload.offset) && payload.offset >= 0
    const offset = explicit ? Math.floor(payload.offset!) : draft.content.length
    if (explicit && draft.parts[offset] !== undefined) continue
    draft.parts[offset] = (draft.parts[offset] ?? '') + text
    if (offset < (draft.lastOffset ?? -1)) unordered.add(key)
    draft.lastOffset = Math.max(draft.lastOffset ?? -1, offset)
    // 即使乱序也维护总长度，供同一批中没有 offset 的片段使用。
    draft.content += text
  }
  let result = state
  for (const [key, draft] of pending) {
    if (unordered.has(key)) draft.content = joinParts(draft.parts)
    const prev = state[key]
    if (prev && prev.content === draft.content && prev.agentId === draft.agentId && prev.role === draft.role &&
        prev.nodeId === draft.nodeId && prev.attemptId === draft.attemptId && prev.taskId === draft.taskId) continue
    if (result === state) result = { ...state }
    result[key] = draft
  }
  return result
}

export function markDeltaCompleted(state: DeltaMap, runId: string, messageId: string, now: number = Date.now()): DeltaMap {
  const key = deltaKey(runId, messageId)
  const prev = state[key]
  if (!prev || prev.completed) return state
  return { ...state, [key]: { ...prev, completed: true, updatedAt: now } }
}

export function removeDelta(state: DeltaMap, runId: string, messageId: string): DeltaMap {
  const key = deltaKey(runId, messageId)
  if (!(key in state)) return state
  const next = { ...state }
  delete next[key]
  return next
}

export function deltasForRun(state: DeltaMap, runId: string): LiveDelta[] {
  return Object.values(state)
    .filter((d) => d.runId === runId)
    .sort((a, b) => a.startedAt - b.startedAt)
}

function parseEventData(raw: unknown, fallbackKind: string): StreamEvent | null {
  if (typeof raw !== 'string' || !raw) return null
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return null
  }
  if (!data || typeof data !== 'object') return null
  const obj = data as Record<string, unknown>
  const kind = typeof obj.kind === 'string' && obj.kind ? obj.kind : fallbackKind
  const seq = typeof obj.seq === 'number' ? obj.seq : Number(obj.seq)
  if (!Number.isFinite(seq) || seq < 1) return null
  const payload = obj.payload && typeof obj.payload === 'object' ? (obj.payload as Record<string, unknown>) : {}
  return {
    schema: typeof obj.schema === 'number' ? obj.schema : undefined,
    runId: typeof obj.runId === 'string' ? obj.runId : undefined,
    seq: Math.floor(seq),
    kind,
    nodeId: typeof obj.nodeId === 'string' ? obj.nodeId : undefined,
    attemptId: typeof obj.attemptId === 'string' ? obj.attemptId : undefined,
    agentId: typeof obj.agentId === 'string' ? obj.agentId : undefined,
    at: typeof obj.at === 'string' ? obj.at : undefined,
    payload,
  }
}

export interface RunEventStreamHandlers {
  /** 收到可应用事件（seq 判定由调用方完成）。 */
  onEvent(event: StreamEvent): void
  /** 服务端要求重建快照（event: snapshot.required）。 */
  onSnapshotRequired?(info: { reason?: string; expectedSeq?: number; nextSeq?: number }): void
  onOpen?(): void
  onError?(error: unknown): void
  /** 第 attempt 次退避重连（从 1 开始）；delayMs 为等待时长。 */
  onReconnect?(attempt: number, delayMs: number): void
}

export interface RunEventStreamOptions {
  runId: string
  /** 每次建连时读取当前已见最大 seq，作为 after 参数。 */
  getAfter: () => number
  handlers: RunEventStreamHandlers
  /** 可注入的 EventSource 实现（测试用）；默认取 globalThis.EventSource。 */
  EventSourceImpl?: typeof EventSource
  /** 额外监听的事件类型，默认使用 contracts 的 EVENT_KINDS 加控制事件。 */
  eventKinds?: readonly string[]
  baseDelayMs?: number
  maxDelayMs?: number
  /** 测试可注入定时器。 */
  setTimeoutImpl?: (fn: () => void, ms: number) => unknown
  clearTimeoutImpl?: (handle: unknown) => void
}

export interface RunEventStream {
  start(): void
  stop(): void
  /** 立即以当前 after 重新建连（用于缺号回补）。 */
  restart(): void
  isActive(): boolean
  /** 当前已安排的退避重连次数（测试与诊断用）。 */
  reconnectAttempt(): number
}

const CONTROL_EVENT = 'snapshot.required'
const DEFAULT_EVENT_KINDS: string[] = Array.from(new Set<string>([...EVENT_KINDS, CONTROL_EVENT, 'message']))

export function runEventsUrl(runId: string, after: number): string {
  return buildUrl(`/runs/${encodeURIComponent(runId)}/events`, { after: after > 0 ? after : undefined })
}

export function createRunEventStream(options: RunEventStreamOptions): RunEventStream {
  const {
    runId,
    getAfter,
    handlers,
    baseDelayMs = 500,
    maxDelayMs = 10_000,
    setTimeoutImpl = (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeoutImpl = (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  } = options
  const kinds = options.eventKinds ?? DEFAULT_EVENT_KINDS
  let es: EventSource | null = null
  let stopped = true
  let attempt = 0
  let timer: unknown = null
  let opened = false

  function clearTimer(): void {
    if (timer !== null) {
      clearTimeoutImpl(timer)
      timer = null
    }
  }

  function closeSource(): void {
    if (es) {
      const old = es
      es = null
      try {
        old.onopen = null
        old.onerror = null
        old.close()
      } catch {
        // 忽略关闭阶段错误
      }
    }
  }

  function scheduleReconnect(): void {
    if (stopped) return
    const delay = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.min(attempt, 8))
    attempt += 1
    handlers.onReconnect?.(attempt, delay)
    clearTimer()
    timer = setTimeoutImpl(() => {
      timer = null
      open()
    }, delay)
  }

  function handleNamed(kind: string, source: EventSource, ev: MessageEvent): void {
    if (stopped || es !== source) return
    const fallbackKind = kind === 'message' ? 'message' : kind
    if (kind === CONTROL_EVENT || kind === 'message') {
      // 控制事件 data 可能是 {reason, expectedSeq, nextSeq}，也可能带 kind。
      if (typeof ev.data === 'string') {
        try {
          const parsed = JSON.parse(ev.data) as Record<string, unknown>
          if (kind === CONTROL_EVENT || parsed.kind === CONTROL_EVENT) {
            handlers.onSnapshotRequired?.({
              reason: typeof parsed.reason === 'string' ? parsed.reason : undefined,
              expectedSeq: typeof parsed.expectedSeq === 'number' ? parsed.expectedSeq : undefined,
              nextSeq: typeof parsed.nextSeq === 'number' ? parsed.nextSeq : undefined,
            })
            return
          }
        } catch {
          if (kind === CONTROL_EVENT) {
            handlers.onSnapshotRequired?.({})
            return
          }
        }
      } else if (kind === CONTROL_EVENT) {
        handlers.onSnapshotRequired?.({})
        return
      }
    }
    const event = parseEventData(ev.data, fallbackKind)
    if (!event) return
    if (event.kind === CONTROL_EVENT) {
      handlers.onSnapshotRequired?.({})
      return
    }
    // 收到真实事件即视为链路健康，重置退避计数。
    attempt = 0
    handlers.onEvent(event)
  }

  function open(): void {
    if (stopped) return
    const Impl = options.EventSourceImpl ?? (globalThis as { EventSource?: typeof EventSource }).EventSource
    if (!Impl) {
      handlers.onError?.(new Error('当前环境不支持 EventSource，无法连接实时事件流。'))
      return
    }
    const url = runEventsUrl(runId, getAfter())
    let source: EventSource
    try {
      source = new Impl(url)
    } catch (error) {
      handlers.onError?.(error)
      scheduleReconnect()
      return
    }
    es = source
    source.onopen = () => {
      if (stopped || es !== source) return
      opened = true
      handlers.onOpen?.()
    }
    source.onerror = () => {
      if (stopped || es !== source) return
      closeSource()
      handlers.onError?.(new Error('实时事件流连接中断，正在重连…'))
      scheduleReconnect()
    }
    for (const kind of kinds) {
      source.addEventListener(kind, (ev) => handleNamed(kind, source, ev as MessageEvent))
    }
  }

  return {
    start(): void {
      if (!stopped && es) return
      stopped = false
      clearTimer()
      open()
    },
    stop(): void {
      stopped = true
      clearTimer()
      closeSource()
    },
    restart(): void {
      stopped = false
      clearTimer()
      closeSource()
      attempt = 0
      open()
    },
    isActive(): boolean {
      return opened && !stopped && es !== null
    },
    reconnectAttempt(): number {
      return attempt
    },
  }
}
