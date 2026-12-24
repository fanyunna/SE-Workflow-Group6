import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page } from 'playwright/test'
import { createApp, type AppHandle } from '../../../apps/server/src/app.js'
import {
  FakeLlmAdapter,
  makeTempGitRepo,
  removeTempDir,
  type FakeFallback,
  type FakeStep,
} from '@se-workflow/test-support'

const WEB_DIST = fileURLToPath(new URL('../../../apps/web/dist', import.meta.url))

export interface BrowserApp {
  url: string
  handle: AppHandle
  fake: FakeLlmAdapter
  repo: string
  dataDir: string
  /** 服务端直连 API（与浏览器会话相互独立，用于布置/断言数据，不干扰浏览器 CSRF）。 */
  api: <T = any>(method: string, path: string, body?: unknown) => Promise<T>
  /** 创建运行并返回 runId（API 直连）。 */
  createRun: (title?: string) => Promise<string>
  /** 绑定临时仓库工作区（API 直连）。 */
  bindRepo: (name?: string) => Promise<string>
  close: () => Promise<void>
}

export interface StartBrowserAppOptions {
  steps?: FakeStep[]
  fallback?: FakeFallback
  repoFiles?: Record<string, string>
  /** 是否创建初始提交；默认 true。 */
  commit?: boolean
  /** 是否通过 API 预先绑定工作区并创建运行；默认不预置。 */
  preseed?: boolean
  idea?: string
}

/**
 * 启动真实的本机服务（Fastify + SQLite + 构建后的前端静态资源）并挂载确定性假模型。
 * 浏览器通过真实 HTTP/SSE 访问；测试布置数据走 `handle.app.inject`，两条会话互不影响。
 */
export async function startBrowserApp(options: StartBrowserAppOptions = {}): Promise<BrowserApp> {
  const dataDir = mkdtempSync(join(tmpdir(), 'sew-browser-data-'))
  const repo = await makeTempGitRepo({
    files: options.repoFiles ?? { 'README.md': '# browser e2e\n' },
    ...(options.commit === false ? { commit: false } : {}),
  })
  const fake = new FakeLlmAdapter({
    steps: options.steps ?? [],
    ...(options.fallback ? { fallback: options.fallback } : {}),
  })
  const handle = await createApp({
    dataDir,
    webDist: WEB_DIST,
    silent: true,
    acquireLock: false,
    pollIntervalMs: 8,
    retryDelayMs: 2,
    llmFactory: () => fake,
  })
  let url = ''
  try {
    const listening = await handle.listen(0, '127.0.0.1')
    url = listening.url
  } catch (err) {
    await handle.close().catch(() => {})
    await removeTempDir(repo).catch(() => {})
    rmSync(dataDir, { recursive: true, force: true })
    throw err
  }

  // 与 tests/integration/helpers.ts 相同的直连会话；浏览器使用独立会话，互不覆盖 Cookie。
  const sessionRes = await handle.app.inject({ method: 'GET', url: '/api/v1/session' })
  if (sessionRes.statusCode !== 200) throw new Error(`session failed: ${sessionRes.statusCode} ${sessionRes.body}`)
  const session = sessionRes.json() as { csrfToken: string }
  const setCookie = sessionRes.headers['set-cookie']
  const cookie = (Array.isArray(setCookie) ? setCookie[0]! : String(setCookie ?? '')).split(';')[0]!
  const csrf = session.csrfToken

  const api = async <T = any>(method: string, path: string, body?: unknown): Promise<T> => {
    const headers: Record<string, string> = { cookie }
    if (method !== 'GET' && method !== 'HEAD') {
      headers['x-csrf-token'] = csrf
      headers['idempotency-key'] = randomUUID()
      if (body !== undefined) headers['content-type'] = 'application/json'
    }
    const res = await handle.app.inject({
      method: method as never,
      url: path,
      headers,
      ...(body !== undefined ? { payload: body as never } : {}),
    })
    if (res.statusCode >= 400) {
      throw new Error(`${method} ${path} -> ${res.statusCode}: ${res.body}`)
    }
    try {
      return res.json() as T
    } catch {
      return res.body as unknown as T
    }
  }

  const app: BrowserApp = {
    url,
    handle,
    fake,
    repo,
    dataDir,
    api,
    async bindRepo(name = '浏览器测试工作区'): Promise<string> {
      // 幂等：同一临时仓库重复绑定返回已有工作区（与页面/测试重复调用兼容）。
      const existing = await api<{ items: Array<{ workspaceId: string; realRoot: string }> }>('GET', '/api/v1/workspaces')
      const found = existing.items.find((w) => w.realRoot === repo)
      if (found) return found.workspaceId
      const res = await api<{ workspace: { workspaceId: string; gitReady: boolean } }>('POST', '/api/v1/workspaces', {
        path: repo,
        name,
      })
      if (!res.workspace.gitReady) throw new Error('temp repo is not git ready')
      return res.workspace.workspaceId
    },
    async createRun(title = '浏览器 E2E 运行'): Promise<string> {
      const ws = await app.bindRepo()
      const res = await api<{ runId: string }>('POST', '/api/v1/runs', {
        workspaceId: ws,
        idea: options.idea ?? title,
        title,
      })
      return res.runId
    },
    async close(): Promise<void> {
      await handle.close().catch(() => {})
      await removeTempDir(repo).catch(() => {})
      rmSync(dataDir, { recursive: true, force: true })
    },
  }
  return app
}

/** 在浏览器上下文内等待某个条件（轮询 DOM 文本/属性）。 */
export async function waitForRunStatus(app: BrowserApp, runId: string, statuses: string[], timeoutMs = 20_000): Promise<any> {
  const start = Date.now()
  for (;;) {
    const snap = await app.api<any>('GET', `/api/v1/runs/${runId}`)
    if (statuses.includes(snap.status)) return snap
    if (Date.now() - start > timeoutMs) {
      throw new Error(`等待运行状态 ${statuses.join('/')} 超时；当前 status=${snap.status} phase=${snap.phase}`)
    }
    await new Promise((r) => setTimeout(r, 60))
  }
}

export const WEB_DIST_PATH = resolve(WEB_DIST)

/** 收集页面错误、控制台错误与失败网络请求，供断言页面“干净”。 */
export interface PageIssues {
  pageErrors: string[]
  consoleErrors: string[]
  failedRequests: string[]
}
export function trackPageIssues(page: Page): PageIssues {
  const issues: PageIssues = { pageErrors: [], consoleErrors: [], failedRequests: [] }
  page.on('pageerror', (err) => issues.pageErrors.push(String(err)))
  page.on('console', (msg) => {
    if (msg.type() === 'error') issues.consoleErrors.push(msg.text())
  })
  page.on('requestfailed', (req) => {
    // 导航/关闭时的主动取消不算失败
    const failure = req.failure()?.errorText ?? ''
    if (failure.includes('net::ERR_ABORTED') || failure.includes('NS_BINDING_ABORTED')) return
    issues.failedRequests.push(`${req.method()} ${req.url()} ${failure}`)
  })
  page.on('response', (res) => {
    // 记录 HTTP 4xx/5xx 资源响应（用于发现意外 404/500；测试主动触发的校验错误需按路径过滤）
    if (res.status() >= 400) issues.failedRequests.push(`HTTP ${res.status()} ${res.request().method()} ${res.url()}`)
  })
  return issues
}

/** 轮询运行快照直到满足条件（直连 API，不依赖浏览器）。 */
export async function waitSnapshot(
  app: BrowserApp,
  runId: string,
  predicate: (snap: any) => boolean,
  label = 'condition',
  timeoutMs = 20_000,
): Promise<any> {
  const start = Date.now()
  let last: any = null
  for (;;) {
    last = await app.api<any>('GET', `/api/v1/runs/${runId}`)
    if (predicate(last)) return last
    if (Date.now() - start > timeoutMs) {
      throw new Error(
        `等待快照超时（${label}）：status=${last?.status} phase=${last?.phase} stopReason=${last?.stopReason} open=${(last?.interactions ?? [])
          .filter((i: any) => i.state === 'open')
          .map((i: any) => i.kind)
          .join(',')} approvals=${(last?.approvals ?? []).map((a: any) => `${a.approvalId}:${a.state}`).join(',')}`,
      )
    }
    await new Promise((r) => setTimeout(r, 40))
  }
}

/** 回答当前 open 的某类表单（通过 API 直连；用于布置状态而非 UI 功能断言）。 */
export async function answerOpenInteraction(
  app: BrowserApp,
  runId: string,
  kind: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const snap = await waitSnapshot(app, runId, (s) => (s.interactions ?? []).some((i: any) => i.kind === kind && i.state === 'open'), `${kind} open`)
  const interaction = snap.interactions.find((i: any) => i.kind === kind && i.state === 'open')
  await app.api('POST', `/api/v1/runs/${runId}/interactions/${interaction.interactionId}/answers`, {
    kind,
    expectedVersion: interaction.version,
    payload,
  })
}

/** 把标准单任务流程推进到“Shell 待批”状态（澄清→方案→群聊→需求→审查→设计→编排→发起 shell）。 */
export async function driveToPendingShellApproval(app: BrowserApp, runId: string): Promise<{ approvalId: string; snap: any }> {
  const clarify = await waitSnapshot(app, runId, (s) => (s.interactions ?? []).some((i: any) => i.kind === 'clarification' && i.state === 'open'), 'clarification open')
  const c = clarify.interactions.find((i: any) => i.kind === 'clarification' && i.state === 'open')
  await app.api('POST', `/api/v1/runs/${runId}/interactions/${c.interactionId}/answers`, {
    kind: 'clarification',
    expectedVersion: c.version,
    payload: { answers: { scope: '单任务' } },
  })
  const proposal = await waitSnapshot(app, runId, (s) => (s.interactions ?? []).some((i: any) => i.kind === 'proposal' && i.state === 'open'), 'proposal open')
  const p = proposal.interactions.find((i: any) => i.kind === 'proposal' && i.state === 'open')
  await app.api('POST', `/api/v1/runs/${runId}/interactions/${p.interactionId}/answers`, {
    kind: 'proposal',
    expectedVersion: p.version,
    payload: { action: 'select', proposalId: 'A' },
  })
  const pending = await waitSnapshot(app, runId, (s) => (s.approvals ?? []).some((a: any) => a.kind === 'shell' && a.state === 'pending'), 'shell approval pending')
  const approvalId = pending.approvals.find((a: any) => a.kind === 'shell' && a.state === 'pending').approvalId
  return { approvalId, snap: pending }
}
