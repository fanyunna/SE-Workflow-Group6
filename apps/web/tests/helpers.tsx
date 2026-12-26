import { afterEach, beforeEach, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import type {
  AgentView,
  ApprovalView,
  CommandView,
  InteractionView,
  NodeView,
  ReviewView,
  RunSnapshot,
} from '@se-workflow/contracts'
import { RouterProvider } from '../src/app/router.js'
import { createQueryClient } from '../src/transport/queries.js'
import { resetSession } from '../src/transport/api.js'
import { useAppStore } from '../src/transport/store.js'

/** jsdom 下 React Flow 所需的浏览器 API 补齐。 */
export function installDomPolyfills(): void {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    class ResizeObserverPolyfill {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = ResizeObserverPolyfill
  }
  if (typeof window === 'undefined') return
  if (typeof window.matchMedia !== 'function') {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
  }
  if (typeof Element !== 'undefined') {
    if (typeof Element.prototype.scrollIntoView !== 'function') {
      Element.prototype.scrollIntoView = () => {}
    }
    if (typeof Element.prototype.hasPointerCapture !== 'function') {
      Element.prototype.hasPointerCapture = () => false
    }
    if (typeof Element.prototype.setPointerCapture !== 'function') {
      Element.prototype.setPointerCapture = () => {}
    }
    if (typeof Element.prototype.releasePointerCapture !== 'function') {
      Element.prototype.releasePointerCapture = () => {}
    }
  }
  if (typeof globalThis.DOMMatrixReadOnly === 'undefined') {
    class DOMMatrixReadOnlyPolyfill {
      m22 = 1
      constructor(_transform?: string | number[]) {}
    }
    ;(globalThis as { DOMMatrixReadOnly?: unknown }).DOMMatrixReadOnly = DOMMatrixReadOnlyPolyfill
  }
}

installDomPolyfills()

const INITIAL_STORE = {
  sidebarCollapsed: false,
  sidebarOpen: false,
  sidebarWidth: null,
  theme: 'light' as const,
  resolvedTheme: 'light' as const,
  mobilePane: 'map' as const,
  flowView: 'graph' as const,
  selections: {},
  attempts: {},
  drafts: {},
  deltas: {},
  viewports: {},
  detailScroll: {},
  toast: null,
}

beforeEach(() => {
  resetSession()
  useAppStore.setState({ ...INITIAL_STORE })
  if (typeof window !== 'undefined') {
    window.history.replaceState(null, '', '/')
    window.localStorage.removeItem('sew.theme')
    document.documentElement.removeAttribute('data-theme')
  }
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

export interface RenderWithAppOptions {
  path?: string
  flowView?: 'graph' | 'list'
}

/** 渲染页面组件：独立 QueryClient + 内存 history 路由（同真实路由行为）。 */
export function renderWithApp(ui: ReactNode, options: RenderWithAppOptions = {}) {
  if (options.flowView) useAppStore.setState({ flowView: options.flowView })
  const client = createQueryClient()
  const utils = render(
    <QueryClientProvider client={client}>
      <RouterProvider initialPath={options.path ?? '/'}>{ui}</RouterProvider>
    </QueryClientProvider>,
  )
  return { client, ...utils }
}

export interface MockResponse {
  ok: boolean
  status: number
  headers: { get(name: string): string | null }
  json(): Promise<unknown>
  text(): Promise<string>
  __body: unknown
}

/** 构造 fetch 可用的最小 JSON 响应对象（不依赖 undici 的 Response 全局）。 */
export function jsonResponse(body: unknown, status = 200): MockResponse {
  const text = JSON.stringify(body)
  const headers = new Map<string, string>([
    ['content-type', 'application/json'],
    ['x-request-id', `req-test-${status}`],
  ])
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => headers.get(name.toLowerCase()) ?? null },
    json: async () => JSON.parse(text) as unknown,
    text: async () => text,
    __body: body,
  }
}

export interface FetchCall {
  method: string
  path: string
  url: URL
  headers: Record<string, string>
  body: unknown
}

export interface MockRoute {
  method?: string
  path: string | RegExp
  handler: (ctx: { url: URL; method: string; headers: Record<string, string>; body: unknown; calls: FetchCall[] }) => unknown
}

function normalizeHeaders(init?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {}
  if (!init) return out
  if (typeof Headers !== 'undefined' && init instanceof Headers) {
    init.forEach((value, key) => {
      out[key.toLowerCase()] = value
    })
    return out
  }
  if (Array.isArray(init)) {
    for (const [key, value] of init) out[key.toLowerCase()] = value
    return out
  }
  for (const [key, value] of Object.entries(init)) out[key.toLowerCase()] = String(value)
  return out
}

function matchPath(pattern: string | RegExp, pathname: string): boolean {
  if (typeof pattern === 'string') return pattern === pathname
  return pattern.test(pathname)
}

/**
 * 安装 fetch mock：按路由顺序匹配 pathname（字符串精确 / 正则），记录每次调用（含 headers 与 body）。
 * 未匹配的请求返回 404 envelope，便于定位缺失的 mock。
 */
export function installFetchMock(routes: MockRoute[]): {
  calls: FetchCall[]
  fetchMock: ReturnType<typeof vi.fn>
} {
  const calls: FetchCall[] = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<MockResponse> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const url = new URL(rawUrl, 'http://localhost')
    const method = (init?.method ?? 'GET').toUpperCase()
    const headers = normalizeHeaders(init?.headers)
    let body: unknown = undefined
    if (typeof init?.body === 'string' && init.body) {
      try {
        body = JSON.parse(init.body) as unknown
      } catch {
        body = init.body
      }
    }
    const call: FetchCall = { method, path: `${url.pathname}${url.search}`, url, headers, body }
    calls.push(call)
    for (const route of routes) {
      if (route.method && route.method.toUpperCase() !== method) continue
      if (!matchPath(route.path, url.pathname)) continue
      const result = await route.handler({ url, method, headers, body, calls })
      if (result && typeof result === 'object' && 'ok' in result && 'status' in result) {
        return result as MockResponse
      }
      return jsonResponse(result)
    }
    return jsonResponse(
      {
        code: 'NOT_FOUND',
        message: `测试未 mock 的请求：${method} ${url.pathname}${url.search}`,
        requestId: 'req-unmocked',
        retryable: false,
      },
      404,
    )
  })
  vi.stubGlobal('fetch', fetchMock)
  return { calls, fetchMock }
}

export const CSRF_TOKEN = 'csrf-test-token'

/** 常用会话路由：页面启动或写操作前自动获取 CSRF。 */
export const sessionRoute: MockRoute = {
  method: 'GET',
  path: '/api/v1/session',
  handler: () => jsonResponse({ csrfToken: CSRF_TOKEN, authenticated: true }),
}

export function findCalls(calls: FetchCall[], method: string, pathPrefix: string): FetchCall[] {
  return calls.filter((call) => call.method === method && call.path.startsWith(pathPrefix))
}

// ── 测试夹具 ──

export function makeAgent(overrides: Partial<AgentView> = {}): AgentView {
  return {
    agentId: 'A-host',
    role: 'host',
    name: '主持人',
    sessionId: 'S-1',
    ...overrides,
  }
}

export function makeNode(overrides: Partial<NodeView> = {}): NodeView {
  return {
    nodeId: 'N-1',
    kind: 'clarify',
    title: '需求澄清',
    status: 'done',
    attemptId: 'A-1',
    attemptNo: 1,
    startedAt: '2026-12-23T10:00:00.000Z',
    ...overrides,
  }
}

export function makeInteraction(overrides: Partial<InteractionView> = {}): InteractionView {
  return {
    interactionId: 'I-1',
    kind: 'proposal',
    subjectId: 'B-1',
    subjectVersion: 1,
    state: 'open',
    payload: {
      batchNo: 1,
      items: [
        { proposalId: 'P1', title: '按设备预约', preview: '学生查看每台设备的可用日历并提交申请。' },
        { proposalId: 'P2', title: '课程优先排期', preview: '先由老师锁定教学时段。' },
      ],
    },
    version: 2,
    openedAt: '2026-12-23T10:05:00.000Z',
    openedSeq: 3,
    canAnswer: true,
    ...overrides,
  }
}

export function makeApproval(overrides: Partial<ApprovalView> = {}): ApprovalView {
  return {
    approvalId: 'AP-1',
    kind: 'shell',
    runId: 'W-1',
    workspaceId: 'ws-1',
    agentId: 'A-exec',
    taskId: 'T2',
    taskRevision: 1,
    command: 'npm run typecheck',
    cwd: '/home/you/projects/lab-booking',
    purpose: '检查最新修改的 TypeScript 类型',
    timeoutSec: 120,
    state: 'pending',
    createdAt: '2026-12-23T10:20:00.000Z',
    ...overrides,
  }
}

export function makeCommand(overrides: Partial<CommandView> = {}): CommandView {
  return {
    commandId: 'CMD-1',
    approvalId: 'AP-1',
    agentId: 'A-exec',
    taskId: 'T2',
    command: 'npm run test',
    cwd: '/home/you/projects/lab-booking',
    state: 'exited',
    exitCode: 0,
    outputPreview: 'Tests 12 passed',
    outputTruncated: false,
    durationMs: 4_200,
    startedAt: '2026-12-23T10:20:10.000Z',
    endedAt: '2026-12-23T10:20:14.000Z',
    ...overrides,
  }
}

export function makeReview(overrides: Partial<ReviewView> = {}): ReviewView {
  return {
    reviewId: 'R-1',
    scope: 'requirements',
    subjectVersion: 'requirements-v1',
    issues: [
      {
        issueId: 'IS-1',
        location: 'docs/requirements.md:14',
        title: '审批时限未定义',
        impact: '管理员可能无限期搁置申请',
        evidence: '需求条目仅写“及时审批”',
        suggestion: '明确 24 小时内审批',
        severity: 'high',
        origin: 'reviewer',
      },
    ],
    state: 'revise',
    selectedIssueIds: ['IS-1'],
    additions: ['补充节假日的审批时限'],
    ignoredIssueIds: [],
    createdAt: '2026-12-23T10:10:00.000Z',
    resolvedAt: '2026-12-23T10:12:00.000Z',
    ...overrides,
  }
}

export function makeSnapshot(overrides: Partial<RunSnapshot> = {}): RunSnapshot {
  const modelRef = { providerId: 'deepseek', modelId: 'deepseek-chat', effort: 'high' as const }
  return {
    runId: 'W-1',
    title: '实验室预约系统',
    idea: '做一个实验室预约系统，学生按设备预约并提交审批。',
    workspaceId: 'ws-1',
    workspaceLabel: 'lab-booking',
    status: 'waiting',
    phase: 'propose',
    version: 2,
    readOnly: false,
    startedAt: '2026-12-23T10:00:00.000Z',
    endedAt: null,
    elapsedMs: 2_760_000,
    activeMs: 1_800_000,
    stopReason: null,
    lastSeq: 8,
    asOfSeq: 8,
    integrity: 'complete',
    missingRanges: [],
    maxRounds: 3,
    modelRef,
    config: {
      maxRounds: 3,
      modelRef,
      shellPolicy: 'ask',
      workspaceMode: 'shared',
      scheduler: { maxWorkers: 3, replyReminderSec: 90 },
      shell: { timeoutSec: 120 },
      context: { window: 64000, maxOutput: 8192, triggerRatio: 0.8, retainRatio: 0.2 },
    },
    selectedProposal: null,
    agents: [],
    proposals: { batches: [], selected: null },
    thread: null,
    interactions: [],
    approvals: [],
    commands: [],
    nodes: [],
    artifacts: { requirements: [], design: [], tasks: [] },
    reviews: [],
    tasks: [],
    changes: [],
    decisions: [],
    deliveries: [],
    usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0, requests: 0 },
    ...overrides,
  }
}

export interface FakeEventSourceInstance {
  url: string
  onopen: ((event: Event) => void) | null
  onerror: ((event: Event) => void) | null
  closed: boolean
  listeners: Map<string, Set<(event: MessageEvent) => void>>
  addEventListener(type: string, listener: (event: MessageEvent) => void): void
  close(): void
  emit(type: string, data: unknown): void
  triggerOpen(): void
  triggerError(): void
}

/** 可注入的 EventSource 替身：记录建连 URL，可手动触发事件/错误，用于验证重连与 after 续读。 */
export function createFakeEventSource(): {
  instances: FakeEventSourceInstance[]
  Impl: typeof EventSource
} {
  const instances: FakeEventSourceInstance[] = []
  class FakeEventSource {
    static instances = instances
    url: string
    onopen: ((event: Event) => void) | null = null
    onerror: ((event: Event) => void) | null = null
    closed = false
    listeners = new Map<string, Set<(event: MessageEvent) => void>>()

    constructor(url: string) {
      this.url = url
      instances.push(this as unknown as FakeEventSourceInstance)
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
      const text = typeof data === 'string' ? data : JSON.stringify(data)
      const event = { data: text, type, lastEventId: '' } as MessageEvent
      for (const listener of this.listeners.get(type) ?? []) listener(event)
    }

    triggerOpen(): void {
      this.onopen?.(new Event('open'))
    }

    triggerError(): void {
      this.onerror?.(new Event('error'))
    }
  }
  return { instances, Impl: FakeEventSource as unknown as typeof EventSource }
}
