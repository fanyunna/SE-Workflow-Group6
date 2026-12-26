import { randomUUID } from 'node:crypto'
import type { AppHandle, CreateAppOptions } from '../../apps/server/src/app.js'
import { createApp } from '../../apps/server/src/app.js'
import { FakeLlmAdapter, type FakeStep } from '@se-workflow/test-support'
import type { RunSnapshot } from '@se-workflow/contracts'

export interface TestApp {
  handle: AppHandle
  cookie: string
  csrf: string
  request<T = any>(method: string, url: string, body?: unknown, opts?: { headers?: Record<string, string>; idempotencyKey?: string; noIdempotency?: boolean }): Promise<{ status: number; json: T; headers: Record<string, unknown>; raw: string }>
  get<T = any>(url: string): Promise<T>
  post<T = any>(url: string, body?: unknown, opts?: { idempotencyKey?: string }): Promise<{ status: number; json: T }>
  snapshot(runId: string): Promise<RunSnapshot>
  waitFor(runId: string, predicate: (snap: RunSnapshot) => boolean, opts?: { timeoutMs?: number; label?: string }): Promise<RunSnapshot>
}

export async function startTestApp(steps: FakeStep[], options: CreateAppOptions = {}): Promise<{ test: TestApp; fake: FakeLlmAdapter; handle: AppHandle }> {
  const fake = new FakeLlmAdapter({ steps })
  const handle = await createApp({
    silent: true,
    webDist: null,
    acquireLock: false,
    pollIntervalMs: 8,
    retryDelayMs: 2,
    llmFactory: () => fake,
    ...options,
  })
  const sessionRes = await handle.app.inject({ method: 'GET', url: '/api/v1/session' })
  if (sessionRes.statusCode !== 200) throw new Error(`session failed: ${sessionRes.statusCode} ${sessionRes.body}`)
  const session = sessionRes.json() as { csrfToken: string }
  const setCookie = sessionRes.headers['set-cookie']
  const cookie = (Array.isArray(setCookie) ? setCookie[0]! : String(setCookie ?? '')).split(';')[0]!
  const csrf = session.csrfToken

  const request: TestApp['request'] = async (method, url, body, opts = {}) => {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) }
    if (method !== 'GET' && method !== 'HEAD') {
      headers.cookie = cookie
      headers['x-csrf-token'] = csrf
      if (!opts.noIdempotency) headers['idempotency-key'] = opts.idempotencyKey ?? randomUUID()
      if (body !== undefined) headers['content-type'] = 'application/json'
    } else {
      headers.cookie = cookie
    }
    const res = await handle.app.inject({ method: method as never, url, headers, ...(body !== undefined ? { payload: body as never } : {}) })
    let json: unknown = null
    try {
      json = res.json()
    } catch {
      json = null
    }
    return { status: res.statusCode, json: json as never, headers: res.headers as Record<string, unknown>, raw: res.body }
  }
  const test: TestApp = {
    handle,
    cookie,
    csrf,
    request,
    async get<T = any>(url: string): Promise<T> {
      const res = await request('GET', url)
      if (res.status >= 400) throw new Error(`GET ${url} → ${res.status}: ${res.raw}`)
      return res.json as T
    },
    async post<T = any>(url: string, body?: unknown, opts?: { idempotencyKey?: string }): Promise<{ status: number; json: T }> {
      const res = await request('POST', url, body ?? {}, opts)
      if (res.status >= 400) throw new Error(`POST ${url} → ${res.status}: ${res.raw}`)
      return { status: res.status, json: res.json as T }
    },
    async snapshot(runId: string): Promise<RunSnapshot> {
      return test.get<RunSnapshot>(`/api/v1/runs/${runId}`)
    },
    async waitFor(runId, predicate, opts = {}) {
      const timeoutMs = opts.timeoutMs ?? 8000
      const started = Date.now()
      let last: RunSnapshot | null = null
      for (;;) {
        try {
          last = await test.snapshot(runId)
          if (predicate(last)) return last
        } catch (err) {
          if (Date.now() - started > timeoutMs) throw err
        }
        if (Date.now() - started > timeoutMs) {
          throw new Error(`waitFor 超时（${opts.label ?? 'condition'}）：status=${last?.status} phase=${last?.phase} stopReason=${last?.stopReason} pending=${last?.interactions.filter((i) => i.state === 'open').map((i) => i.kind).join(',')} tasks=${last?.tasks.map((t) => `${t.taskId}:${t.status}`).join(',')}`)
        }
        await new Promise((r) => setTimeout(r, 25))
      }
    },
  }
  return { test, fake, handle }
}

export async function bindWorkspace(test: TestApp, path: string, name?: string): Promise<string> {
  const res = await test.post<{ workspace: { workspaceId: string; gitReady: boolean } }>('/api/v1/workspaces', { path, ...(name ? { name } : {}) })
  if (!res.json.workspace.gitReady) throw new Error('workspace not git ready')
  return res.json.workspace.workspaceId
}

export async function createRun(test: TestApp, workspaceId: string, idea = '做个实验室设备预约系统', options: { maxRounds?: number } = {}): Promise<string> {
  const res = await test.post<{ runId: string }>('/api/v1/runs', { workspaceId, idea, ...options })
  return res.json.runId
}

export async function answer(test: TestApp, runId: string, interactionId: string, kind: string, payload: Record<string, unknown>): Promise<{ status: number; json: any }> {
  const snap = await test.snapshot(runId)
  const inter = snap.interactions.find((i) => i.interactionId === interactionId)
  if (!inter) throw new Error(`interaction not found: ${interactionId}`)
  return test.post(`/api/v1/runs/${runId}/interactions/${interactionId}/answers`, { kind, expectedVersion: inter.version, payload })
}
