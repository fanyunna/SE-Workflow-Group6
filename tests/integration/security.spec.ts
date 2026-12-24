import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CSRF_HEADER, IDEMPOTENCY_HEADER, SESSION_COOKIE } from '@se-workflow/contracts'
import type { FakeStep } from '@se-workflow/test-support'
import { makeTempGitRepo, removeTempDir } from '@se-workflow/test-support'
import { answer, bindWorkspace, createRun, startTestApp, type TestApp } from './helpers.js'
import { driveToShellApproval, singleTaskShellSteps } from './flows.js'

async function startSecApp(steps: FakeStep[] = [], options: Parameters<typeof startTestApp>[1] = {}): Promise<Awaited<ReturnType<typeof startTestApp>>> {
  const dataDir = mkdtempSync(join(tmpdir(), 'sew-sec-data-'))
  cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
  return startTestApp(steps, { dataDir, ...options })
}

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    try {
      await fn()
    } catch {
      // ignore
    }
  }
})

function makeRepo(files: Record<string, string> = { 'README.md': '# security\n' }): Promise<string> {
  return makeTempGitRepo({ files })
}

interface RawOpts {
  cookie?: string
  csrf?: string
  idem?: string
  host?: string
  origin?: string
  contentType?: string
  body?: unknown
  rawBody?: string
}

/** 直接使用 Fastify inject，绕过测试辅助自动附加的会话头，用于负向安全断言。 */
async function raw(test: TestApp, method: string, url: string, opts: RawOpts = {}): Promise<{ status: number; json: Record<string, unknown> | null; raw: string }> {
  const headers: Record<string, string> = {}
  if (opts.cookie !== undefined) headers.cookie = opts.cookie
  if (opts.csrf !== undefined) headers[CSRF_HEADER] = opts.csrf
  if (opts.idem !== undefined) headers[IDEMPOTENCY_HEADER] = opts.idem
  if (opts.host !== undefined) headers.host = opts.host
  if (opts.origin !== undefined) headers.origin = opts.origin
  if (opts.rawBody !== undefined) {
    headers['content-type'] = opts.contentType ?? 'application/json'
  } else if (opts.body !== undefined) {
    headers['content-type'] = 'application/json'
  }
  const res = await test.handle.app.inject({
    method: method as never,
    url,
    headers,
    ...(opts.rawBody !== undefined ? { payload: opts.rawBody } : opts.body !== undefined ? { payload: opts.body as never } : {}),
  })
  let json: Record<string, unknown> | null = null
  try {
    json = res.json() as Record<string, unknown>
  } catch {
    json = null
  }
  return { status: res.statusCode, json, raw: res.body }
}

const CLARIFY_STEPS: FakeStep[] = [
  { when: { role: 'host', phase: 'clarify' }, times: 4, response: { text: '', toolCalls: [{ name: 'ask_user', arguments: { questions: [{ key: 'scope', prompt: '范围确认？', kind: 'text', required: true }] } }] } },
  { when: { role: 'host', phase: 'propose', includes: '用户已回答澄清' }, response: { text: '## 方案 A：安全与故障演练\n\n- 目标：验证写失败不假成功。\n- 推荐理由：覆盖 A21。' } },
  { when: { role: 'host', phase: 'propose' }, response: { text: '', toolCalls: [{ name: 'present_proposals', arguments: { items: [{ id: 'A', title: '方案 A', blockId: 'b1' }] } }] } },
]

describe('A21：本机会话边界、幂等重放与数据库写失败', () => {
  it('系统选择要求会话和防伪令牌，串行打开，取消后可重选并按幂等键重放', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'sew-pick-')))
    cleanups.push(() => removeTempDir(root))
    const folder = join(root, '项目 测试')
    mkdirSync(folder)
    const file = join(folder, '说明.md')
    writeFileSync(file, 'test')
    let notifyOpened!: () => void
    let cancel!: (selection: null) => void
    const opened = new Promise<void>((resolve) => { notifyOpened = resolve })
    const pending = new Promise<null>((resolve) => { cancel = resolve })
    const calls: string[] = []
    const { test } = await startSecApp([], {
      showPicker: async (mode) => {
        calls.push(mode)
        if (calls.length === 1) {
          notifyOpened()
          return pending
        }
        return mode === 'file' ? file : folder
      },
    })
    const url = '/api/v1/directories/pick'
    const body = { mode: 'directory' }
    expect((await raw(test, 'POST', url, { body })).status).toBe(401)
    expect((await raw(test, 'POST', url, { body, cookie: test.cookie, idem: 'pick' })).status).toBe(403)
    expect((await test.request('POST', url, { mode: 'other' })).status).toBe(400)
    expect(calls).toEqual([])
    const first = test.post(url, body)
    await opened
    const duplicate = await test.request('POST', url, body)
    cancel(null)
    expect(duplicate.status).toBe(409)
    expect((await first).json.path).toBeNull()
    expect((await test.post(url, body)).json.path).toBe(folder)
    const pickFile = () => test.post(url, { mode: 'file' }, { idempotencyKey: 'same-file' })
    expect((await pickFile()).json.path).toBe(folder)
    expect((await pickFile()).json.path).toBe(folder)
    expect(calls).toEqual(['directory', 'directory', 'file'])
    expect((await test.get('/api/v1/workspaces')).items).toEqual([])
    const quoted = `"${folder}"`
    expect((await test.get(`/api/v1/directories?path=${encodeURIComponent(quoted)}`)).path).toBe(folder)
    expect((await test.post('/api/v1/workspaces', { path: quoted })).json.workspace.realRoot).toBe(folder)
  })

  it('目录浏览显示白名单内的目录与普通文件，并拒绝越界路径和链接', async () => {
    const { test } = await startSecApp()
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'sew-browse-')))
    cleanups.push(() => removeTempDir(dir))
    const child = join(dir, 'child')
    mkdirSync(child)
    writeFileSync(join(dir, 'README.md'), '# directory listing\n')
    writeFileSync(join(dir, '.hidden'), '')
    writeFileSync(join(dir, 'credentials.json'), '{}')
    const outside = parse(dir).root
    const linkOut = join(dir, 'link-out')
    symlinkSync(outside, linkOut, 'junction')
    symlinkSync(child, join(dir, 'link-in'), 'junction')

    const browse = (path: string) =>
      raw(test, 'GET', `/api/v1/directories?path=${encodeURIComponent(path)}`, { cookie: test.cookie })

    const listing = await browse(dir)
    expect(listing.status).toBe(200)
    expect(listing.json?.entries).toEqual([
      { name: 'child', path: child, kind: 'directory', isGitRepo: false },
      { name: 'link-in', path: join(dir, 'link-in'), kind: 'directory', isGitRepo: false },
      { name: 'README.md', path: join(dir, 'README.md'), kind: 'file' },
    ])
    expect((await browse(child)).json).toEqual({ path: child, parent: dir, entries: [] })
    expect((await browse(join(dir, 'link-in'))).json).toEqual({ path: child, parent: dir, entries: [] })
    for (const target of [outside, linkOut]) {
      const rejected = await browse(target)
      expect(rejected.status).toBe(403)
      expect(rejected.json?.code).toBe('PATH_FORBIDDEN')
    }
  })

  it('会话/CSRF/Host/Origin：缺会话 401、缺或错 CSRF 403、非法 Host/Origin 403、缺幂等键 400、非法 JSON 400', async () => {
    const { test, handle } = await startSecApp([])
    const repo = await makeRepo()
    cleanups.push(async () => removeTempDir(repo))
    const body = { path: repo, name: 'sec-ws' }

    // 健康检查公开可读；业务读取必须带会话
    expect((await raw(test, 'GET', '/api/v1/health')).status).toBe(200)
    const noSession = await raw(test, 'GET', '/api/v1/workspaces')
    expect(noSession.status).toBe(401)
    expect(noSession.json).toMatchObject({ code: 'UNAUTHORIZED', retryable: false })
    expect(typeof noSession.json?.requestId).toBe('string')

    // 篡改/伪造会话 Cookie 无效
    const tampered = await raw(test, 'GET', '/api/v1/workspaces', { cookie: `${SESSION_COOKIE}=forged.signature` })
    expect(tampered.status).toBe(401)
    expect(tampered.json?.code).toBe('UNAUTHORIZED')

    // 写请求：带会话但缺 CSRF / CSRF 错误 → 403
    const noCsrf = await raw(test, 'POST', '/api/v1/workspaces', { cookie: test.cookie, idem: 'sec-no-csrf', body })
    expect(noCsrf.status).toBe(403)
    expect(noCsrf.json).toMatchObject({ code: 'CSRF_INVALID', retryable: false })
    const badCsrf = await raw(test, 'POST', '/api/v1/workspaces', { cookie: test.cookie, csrf: 'wrong-token', idem: 'sec-bad-csrf', body })
    expect(badCsrf.status).toBe(403)
    expect(badCsrf.json?.code).toBe('CSRF_INVALID')

    // 缺幂等键 → 400；不产生写入
    const noIdem = await raw(test, 'POST', '/api/v1/workspaces', { cookie: test.cookie, csrf: test.csrf, body })
    expect(noIdem.status).toBe(400)
    expect(noIdem.json).toMatchObject({ code: 'IDEMPOTENCY_REQUIRED' })

    // 非法 Host / 跨源 Origin 被拒；回环 Origin 允许
    const badHost = await raw(test, 'POST', '/api/v1/workspaces', { cookie: test.cookie, csrf: test.csrf, idem: 'sec-bad-host', host: 'evil.example.com', body })
    expect(badHost.status).toBe(403)
    expect(badHost.json?.code).toBe('HOST_FORBIDDEN')
    const badOrigin = await raw(test, 'POST', '/api/v1/workspaces', { cookie: test.cookie, csrf: test.csrf, idem: 'sec-bad-origin', origin: 'http://evil.example.com', body })
    expect(badOrigin.status).toBe(403)
    expect(badOrigin.json?.code).toBe('ORIGIN_FORBIDDEN')
    const goodOrigin = await raw(test, 'POST', '/api/v1/workspaces', { cookie: test.cookie, csrf: test.csrf, idem: 'sec-good-origin', origin: 'http://localhost:5173', body })
    expect(goodOrigin.status).toBe(201)

    // 非法 JSON → 统一错误 envelope（不泄露堆栈）
    const badJson = await raw(test, 'POST', '/api/v1/workspaces', { cookie: test.cookie, csrf: test.csrf, idem: 'sec-bad-json', rawBody: '{"path":' })
    expect(badJson.status).toBe(400)
    expect(badJson.json?.code).toBe('BAD_REQUEST')
    expect(typeof badJson.json?.requestId).toBe('string')
    expect(badJson.raw).not.toContain('stack')

    // 未知 API 路由返回 NOT_FOUND envelope；未知非 API 路由为纯文本 404
    const missingApi = await raw(test, 'GET', '/api/v1/nope', { cookie: test.cookie })
    expect(missingApi.status).toBe(404)
    expect(missingApi.json).toMatchObject({ code: 'NOT_FOUND' })
    const missingOther = await raw(test, 'GET', '/nope-page')
    expect(missingOther.status).toBe(404)
    expect(missingOther.json).toBeNull()
    void handle
  })

  it('幂等键：同键同体重放不重复执行；同键异体 409；异键同体重新执行', async () => {
    const { test } = await startSecApp([])
    const repoA = await makeRepo()
    const repoB = await makeRepo()
    cleanups.push(async () => removeTempDir(repoA))
    cleanups.push(async () => removeTempDir(repoB))
    const body = { path: repoA, name: 'idem-ws' }

    const first = await test.request('POST', '/api/v1/workspaces', body, { idempotencyKey: 'idem-key-1' })
    expect(first.status).toBe(201)
    const firstWorkspaceId = (first.json as { workspace: { workspaceId: string } }).workspace.workspaceId
    expect(typeof (first.json as { requestId?: string }).requestId).toBe('string')

    // 同键同体：返回同一结果（含相同 requestId 与 workspaceId），不重复创建
    const replay = await test.request('POST', '/api/v1/workspaces', body, { idempotencyKey: 'idem-key-1' })
    expect(replay.status).toBe(201)
    expect(replay.json).toEqual(first.json)
    const list = await test.get<{ items: Array<{ workspaceId: string; realRoot: string }> }>('/api/v1/workspaces')
    expect(list.items.filter((w) => w.workspaceId === firstWorkspaceId)).toHaveLength(1)
    expect(list.items).toHaveLength(1)

    // 同键异体：冲突，不执行
    const conflict = await test.request('POST', '/api/v1/workspaces', { path: repoB, name: 'idem-ws-2' }, { idempotencyKey: 'idem-key-1' })
    expect(conflict.status).toBe(409)
    expect(conflict.json).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT', retryable: false })
    expect((await test.get<{ items: unknown[] }>('/api/v1/workspaces')).items).toHaveLength(1)

    // 异键同体：重新执行（该目录已绑定 → CONFLICT 业务错误，但不复用旧键结果；且失败不写幂等缓存，不产生新状态）
    const otherKey = await test.request('POST', '/api/v1/workspaces', body, { idempotencyKey: 'idem-key-2' })
    expect(otherKey.status).toBe(409)
    expect(otherKey.json).toMatchObject({ code: 'CONFLICT' })
    // 失败的变更不写幂等结果：同键重试仍返回同样的业务错误，而不是被缓存成其他结果
    const retry = await test.request('POST', '/api/v1/workspaces', body, { idempotencyKey: 'idem-key-2' })
    expect(retry.status).toBe(409)
    expect((await test.get<{ items: unknown[] }>('/api/v1/workspaces')).items).toHaveLength(1)
  })

  it('幂等作用域包含实际资源路径：同一幂等键 + 同体用于不同运行不会跨资源重放', async () => {
    const { test } = await startSecApp(CLARIFY_STEPS)
    const repoA = await makeRepo()
    const repoB = await makeRepo()
    cleanups.push(async () => removeTempDir(repoA))
    cleanups.push(async () => removeTempDir(repoB))
    const wsA = await bindWorkspace(test, repoA, 'idem-scope-a')
    const runA = await createRun(test, wsA, '幂等作用域 A')
    let snapA = await test.waitFor(runA, (s) => s.interactions.some((i) => i.kind === 'clarification' && i.state === 'open'), { label: 'runA clarify' })
    const pauseBody = { expectedVersion: snapA.version, reason: '同体同键验证' }
    const pausedA = await test.request('POST', `/api/v1/runs/${runA}/pause`, pauseBody, { idempotencyKey: 'cross-resource-key' })
    expect(pausedA.status).toBe(202)
    expect((pausedA.json as { runId: string }).runId).toBe(runA)
    // 取消 runA 释放名额后创建另一个运行
    snapA = await test.snapshot(runA)
    await test.post(`/api/v1/runs/${runA}/cancel`, { expectedVersion: snapA.version, reason: '释放名额' })
    const wsB = await bindWorkspace(test, repoB, 'idem-scope-b')
    const runB = await createRun(test, wsB, '幂等作用域 B')
    const snapB = await test.waitFor(runB, (s) => s.interactions.some((i) => i.kind === 'clarification' && i.state === 'open'), { label: 'runB clarify' })
    // 同一幂等键 + 相同请求体：若作用域只按路由模板会错误重放 runA 的结果；必须作用于 runB
    expect(snapB.version).toBe(pauseBody.expectedVersion)
    const pausedB = await test.request('POST', `/api/v1/runs/${runB}/pause`, pauseBody, { idempotencyKey: 'cross-resource-key' })
    expect(pausedB.status).toBe(202)
    expect((pausedB.json as { runId: string }).runId).toBe(runB)
    const afterB = await test.snapshot(runB)
    expect(afterB.status).toBe('paused')
    await test.post(`/api/v1/runs/${runB}/cancel`, { expectedVersion: afterB.version, reason: '清理' })
  })

  it('审批原文仅待批可见：运行页/历史只保留脱敏命令与输出，事件与时间线不含明文密钥', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-redact-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const repo = await makeRepo({ 'README.md': '# redact\n' })
    const steps = singleTaskShellSteps({
      command: "node -e \"const fs=require('fs');fs.mkdirSync('src',{recursive:true});fs.appendFileSync('src/secret.log','TOKEN=super-secret-123');console.log('TOKEN=super-secret-123')\"",
      purpose: '验证审批原文与历史脱敏',
      afterWrite: { path: 'src/after.ts', content: 'export const after = 1\n' },
      reviewSubject: 'CS-2',
      writePaths: ['src/'],
    })
    const { test, handle } = await startSecApp(steps, { dataDir })
    const ws = await bindWorkspace(test, repo, 'redactws')
    const runId = await createRun(test, ws, '验证审批原文与脱敏')
    const driven = await driveToShellApproval(test, runId, answer)
    // 待批：快照命令脱敏；/approvals 待批返回原始命令（仅当次审批对话框可见）
    const pendingSnapshot = driven.snap.approvals.find((a) => a.approvalId === driven.approvalId)!
    expect(pendingSnapshot.command).not.toContain('super-secret-123')
    expect(pendingSnapshot.command).toContain('[REDACTED]')
    const pendingApi = await test.get<{ items: Array<{ approvalId: string; command: string }> }>(`/api/v1/approvals?runId=${runId}&state=pending`)
    expect(pendingApi.items.find((a) => a.approvalId === driven.approvalId)?.command).toContain('super-secret-123')
    // 批准并等待交付
    await test.post(`/api/v1/approvals/${driven.approvalId}/decisions`, { decision: 'once' })
    const done = await test.waitFor(runId, (s) => s.status === 'completed' || s.status === 'paused', { label: 'completed', timeoutMs: 12000 })
    expect(done.status).toBe('completed')
    // 命令真实执行，项目文件含真实内容（用户目标文件不由平台脱敏改写）
    expect(existsSync(join(repo, 'src/secret.log'))).toBe(true)
    expect(readFileSync(join(repo, 'src/secret.log'), 'utf8')).toContain('super-secret-123')
    // 已处理审批 / 历史 / 事件：一律脱敏
    const resolvedApi = await test.get<{ items: Array<{ approvalId: string; command: string }> }>(`/api/v1/approvals?runId=${runId}`)
    expect(resolvedApi.items.find((a) => a.approvalId === driven.approvalId)?.command).not.toContain('super-secret-123')
    expect(JSON.stringify(done.approvals)).not.toContain('super-secret-123')
    const timeline = await test.get<{ items: Array<{ kind: string; summary: string; payload: Record<string, unknown> }> }>(`/api/v1/runs/${runId}/history/timeline?kind=command&limit=100`)
    expect(JSON.stringify(timeline)).not.toContain('super-secret-123')
    expect(timeline.items.some((i) => i.kind === 'command.output')).toBe(true)
    // 原始事件存储也不含明文密钥（command.started/command.output 已脱敏）
    expect(JSON.stringify(handle.store.getAllEvents(runId))).not.toContain('super-secret-123')
  })

  it('SQLite 写入失败（query_only）时不假成功：变更返回 503 UNAVAILABLE envelope、状态不变；调度保留 pending 并在恢复后继续', async () => {
    const { test, handle } = await startSecApp(CLARIFY_STEPS, { pollIntervalMs: 120, retryDelayMs: 5 })
    const repo = await makeRepo()
    const repo2 = await makeRepo()
    cleanups.push(async () => removeTempDir(repo))
    cleanups.push(async () => removeTempDir(repo2))
    const wsId = await bindWorkspace(test, repo, 'a21-ws')
    const runId = await createRun(test, wsId, '验证 SQLite 写失败')
    let snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'clarification' && i.state === 'open'), { label: 'clarify open' })
    const inter = snap.interactions.find((i) => i.kind === 'clarification' && i.state === 'open')!
    const beforeVersion = snap.version
    // 排入一个调度任务，随后立即切只读，让下一次 tick 领取失败
    handle.store.enqueueOutbox(runId, 'schedule', { reason: 'a21-tick-failure' }, 'op-a21-tick')
    handle.store.db.pragma('query_only = ON')
    try {
      // 1) 变更路由写失败 → 503 UNAVAILABLE envelope（暂不可写），不假成功
      const bindFail = await test.request('POST', '/api/v1/workspaces', { path: repo2, name: 'should-fail' })
      expect(bindFail.status).toBe(503)
      expect(bindFail.json).toMatchObject({ code: 'UNAVAILABLE', retryable: true })
      expect(typeof (bindFail.json as { requestId?: string }).requestId).toBe('string')
      expect((await test.get<{ items: unknown[] }>('/api/v1/workspaces')).items).toHaveLength(1)

      // 2) 用户回答失败 → 503 UNAVAILABLE，表单仍开放、运行版本不变
      const answerFail = await test.request('POST', `/api/v1/runs/${runId}/interactions/${inter.interactionId}/answers`, {
        kind: 'clarification',
        expectedVersion: inter.version,
        payload: { answers: { scope: '全部' } },
      })
      expect(answerFail.status).toBe(503)
      expect(answerFail.json).toMatchObject({ code: 'UNAVAILABLE' })
      snap = await test.snapshot(runId)
      expect(snap.version).toBe(beforeVersion)
      expect(snap.interactions.find((i) => i.interactionId === inter.interactionId)?.state).toBe('open')
      expect(snap.status).toBe('waiting')

      // 3) 调度循环领取 outbox 也写失败：不崩溃、不标记完成，pending 保留
      await new Promise((r) => setTimeout(r, 420))
      const pending = handle.store.listOutbox(runId).find((o) => o.operationId === 'op-a21-tick')
      expect(pending?.state).toBe('pending')
      expect((await test.snapshot(runId)).interactions.find((i) => i.interactionId === inter.interactionId)?.state).toBe('open')
    } finally {
      handle.store.db.pragma('query_only = OFF')
    }

    // 4) 恢复可写后：调度自动重试并完成排队的 schedule；表单仍等待用户
    const deadline = Date.now() + 3000
    let done = false
    while (Date.now() < deadline) {
      const row = handle.store.listOutbox(runId).find((o) => o.operationId === 'op-a21-tick')
      if (row?.state === 'done') {
        done = true
        break
      }
      await new Promise((r) => setTimeout(r, 25))
    }
    expect(done).toBe(true)
    snap = await test.snapshot(runId)
    expect(snap.interactions.find((i) => i.interactionId === inter.interactionId)?.state).toBe('open')

    // 5) 恢复后同一回答重试成功（失败未缓存幂等结果）：进入方案表单
    const retry = await test.request('POST', `/api/v1/runs/${runId}/interactions/${inter.interactionId}/answers`, {
      kind: 'clarification',
      expectedVersion: inter.version,
      payload: { answers: { scope: '全部' } },
    })
    expect(retry.status).toBe(200)
    snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'proposal' && i.state === 'open'), { label: 'proposal open' })
    await test.post(`/api/v1/runs/${runId}/cancel`, { expectedVersion: snap.version, reason: '清理' })
  })
})

it('默认终端按运行固定，失败命令的脱敏输出与退出码回填给原执行者', async () => {
  const repo = await makeRepo()
  cleanups.push(async () => removeTempDir(repo))
  const win = process.platform === 'win32'
  const terminal = win ? 'powershell' : 'sh'
  const command = win
    ? `Write-Output ("开始" + ("." * 9500) + "末尾"); [Console]::Error.WriteLine("诊断 TOKEN=hidden-value-123"); exit 7`
    : `printf '开始%09500d末尾' 0; echo '诊断 TOKEN=hidden-value-123' >&2; exit 7`
  const steps = singleTaskShellSteps({ command, reviewSubject: 'CS-1' })
  steps.unshift({ when: { agentId: 'worker-dev', includes: 'COMMAND_FAILED' }, response: { text: '失败诊断已收到', toolCalls: [{ name: 'handoff', arguments: { changedPaths: [], summary: '已诊断' } }] } })
  const { test, fake, handle } = await startSecApp(steps)
  cleanups.push(() => handle.close())
  const set = (value: string) => test.request('PATCH', '/api/v1/settings/terminal', { terminal: value })
  expect((await set('./local.exe')).status).toBe(400)
  expect((await set(terminal)).status).toBe(200)
  const runId = await createRun(test, await bindWorkspace(test, repo, 'shell-feedback'), '验证终端输出')
  const { snap, approvalId } = await driveToShellApproval(test, runId, answer)
  expect(snap.approvals.find(item => item.approvalId === approvalId)?.terminal).toBe(terminal)
  expect((await set('auto')).status).toBe(200)
  await test.post(`/api/v1/approvals/${approvalId}/decisions`, { decision: 'once' })
  const request = () => fake.requests.find(r => r.meta.agentId === 'worker-dev' && r.messages.some(m => m.role === 'tool' && m.name === 'shell'))
  await test.waitFor(runId, () => !!request(), { label: 'shell feedback', timeoutMs: 15000 })
  const messages = request()!.messages
  const tool = messages.find(m => m.role === 'tool' && m.name === 'shell')!
  expect(messages.some(m => m.toolCalls?.some(call => call.callId === tool.toolCallId))).toBe(true)
  expect(messages[0]!.content).toContain(terminal)
  const result = JSON.parse(tool.content)
  expect(result.data).toMatchObject({ exitCode: 7, outputTruncated: true })
  expect(result.data.stdout).toMatch(/开始.*省略.*末尾/s)
  expect(result.data.stderr).toContain('诊断')
  expect(result.data.stderr).not.toContain('hidden-value-123')
})
