import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import {
  API_PREFIX,
  APPROVAL_STATES,
  artifactVersionLabel,
  type ActiveRunResponse,
  type ApprovalView,
  type ArtifactVersionView,
  type DirectoryListing,
  type FilePreview,
  type ModelRoute,
  type NodeDetailView,
  type ProviderCheckResult,
  type RoleTemplateView,
  type RunListItem,
  type RunSnapshot,
  type TaskMessageView,
  type TaskView,
  type ToolResult,
  type WorkspaceView,
} from '@se-workflow/contracts'
import {
  answerRequestSchema,
  approvalDecisionRequestSchema,
  artifactQuerySchema,
  atSeqQuerySchema,
  bindWorkspaceRequestSchema,
  normalizeWorkspaceInput,
  pickDirectoryRequestSchema,
  changesQuerySchema,
  createRunRequestSchema,
  eventsQuerySchema,
  filePreviewQuerySchema,
  historyAtSeqQuerySchema,
  isTerminalRunStatus,
  initWorkspaceRequestSchema,
  lifecycleRequestSchema,
  modelCreateRequestSchema,
  modelDeleteRequestSchema,
  modelUpdateRequestSchema,
  terminalUpdateRequestSchema,
  runLimitsSchema,
  nodeQuerySchema,
  providerCreateRequestSchema,
  providerUpdateRequestSchema,
  roleCreateRequestSchema,
  roleUpdateRequestSchema,
  runListQuerySchema,
  shellPolicyRequestSchema,
  timelineQuerySchema,
} from '@se-workflow/contracts'
import { BUILTIN_ROLES, ROLE_CATEGORY_TITLES } from '@se-workflow/agents'
import { HistoryError } from '@se-workflow/history'
import { createLlmAdapter, resolveCredential } from '@se-workflow/llm'
import { sliceSection } from '@se-workflow/workflow'
import { availableTerminals, defaultTerminal, WorkspaceError, inspectGit, isSensitivePath, readTextFile } from '@se-workflow/workspace'
import type { EventHub } from './sse.js'
import type { SecurityManager } from './security.js'
import { libraryAction } from '@se-workflow/contracts'
import { library, changeLibrary, binding, saveBinding } from './capabilities.js'
import { ApiError } from './errors.js'
import { selectedDirectory, type showWindowsPicker } from './directory-picker.js'
import type { Runtime } from './runtime.js'
import { applyInteractionAnswer } from './answers.js'
import type { AppLogger } from '@se-workflow/observability'
import type { ApprovalRow, Store, WorkspaceRow } from '@se-workflow/storage'

export interface RouteContext {
  showPicker: typeof showWindowsPicker
  store: Store
  runtime: Runtime
  reader: Runtime['reader']
  security: SecurityManager
  hub: EventHub
  logger: AppLogger
  dataDir: string
  webDist: string | null
}

function params<T>(req: FastifyRequest): T {
  return req.params as T
}

function failValidation(result: { success: false; error: { issues: Array<{ path: PropertyKey[]; message: string }> } }): never {
  const msg = result.error.issues
    .slice(0, 8)
    .map((i) => `${i.path.map(String).join('.') || '(root)'}: ${i.message}`)
    .join('; ')
  throw new ApiError('VALIDATION_ERROR', `请求参数不合法：${msg}`, { issues: result.error.issues.map((i) => ({ path: i.path.map(String), message: i.message })) }, 400)
}

function parseOrThrow<T>(schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: { issues: Array<{ path: PropertyKey[]; message: string }> } } }, value: unknown): T {
  const res = schema.safeParse(value)
  if (!res.success) failValidation(res as never)
  return (res as { success: true; data: T }).data
}

function mapHistoryError(e: unknown): ApiError | null {
  if (!(e instanceof HistoryError)) return null
  if (e.status === 404) return new ApiError('NOT_FOUND', e.message, { historyCode: e.code }, 404)
  if (e.code === 'INVALID_CURSOR') return new ApiError('VALIDATION_ERROR', e.message, { historyCode: e.code }, 400)
  return new ApiError('INVALID_OPTION', e.message, { historyCode: e.code }, 422)
}

function workspaceView(ws: WorkspaceRow): WorkspaceView {
  return {
    workspaceId: ws.workspaceId,
    name: ws.name,
    realRoot: ws.realRoot,
    gitState: ws.gitState,
    gitReady: ws.gitState === 'ready',
    head: ws.head,
    dirty: ws.dirty,
    ...(ws.unboundAt ? { unboundAt: ws.unboundAt } : {}),
    createdAt: ws.createdAt,
    updatedAt: ws.updatedAt,
  }
}

function providerConfigured(ref: string): boolean {
  return resolveCredential(ref) !== undefined
}

export function registerRoutes(app: FastifyInstance, ctx: RouteContext): void {
  const { store, runtime, reader, security, hub, logger } = ctx

  const requireRead = (req: FastifyRequest): void => {
    security.assertRequestSource(req)
    security.requireSession(req)
  }

  /** 写请求统一封装：Host/Origin/会话/CSRF/幂等键 → 幂等重放 → 执行 → 保存幂等结果。 */
  const mutation = async (
    req: FastifyRequest,
    reply: FastifyReply,
    handler: (requestId: string, body: Record<string, unknown>) => Promise<{ status?: number; body: object }> | { status?: number; body: object },
  ): Promise<FastifyReply> => {
    security.assertMutation(req)
    const requestId = (req as FastifyRequest & { requestId?: string }).requestId ?? `req_${randomUUID().slice(0, 12)}`
    const idemHeader = req.headers['idempotency-key']
    const key = Array.isArray(idemHeader) ? idemHeader[0]! : (idemHeader as string)
    // 幂等作用域必须包含实际资源路径（如 /runs/W-1/pause），不能只按路由模板，否则同键同体会跨资源重放
    const scope = `${req.method} ${req.url.split('?')[0]}`
    const body = ((req.body as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>
    const bodyHash = createHash('sha256').update(JSON.stringify(body)).digest('hex')
    const existing = store.getIdempotency(scope, key)
    if (existing) {
      if (existing.bodyHash !== bodyHash) {
        throw new ApiError('IDEMPOTENCY_CONFLICT', '同一 Idempotency-Key 被用于不同的请求内容；请更换幂等键', { key })
      }
      return reply.code(existing.status).send(existing.result)
    }
    const out = await handler(requestId, body)
    const status = out.status ?? 200
    const responseBody = { requestId, ...(out.body as Record<string, unknown>) }
    store.saveIdempotency(scope, key, bodyHash, status, responseBody)
    return reply.code(status).send(responseBody)
  }

  const createRunListItem = (run: NonNullable<ReturnType<Store['getRun']>>): RunListItem => {
    const now = new Date().getTime()
    const start = Date.parse(run.startedAt)
    const end = run.endedAt ? Date.parse(run.endedAt) : now
    return {
      runId: run.runId,
      title: run.title,
      workspaceId: run.workspaceId,
      workspaceLabel: run.workspaceLabel,
      status: run.status,
      phase: run.phase,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      elapsedMs: Math.max(0, Math.round(end - start)),
      activeMs: run.activeMs,
      stopReason: run.stopReason,
      lastSeq: run.lastSeq,
    }
  }

  // ───────────────────────── 会话与健康检查 ─────────────────────────

  app.get(`${API_PREFIX}/health`, async () => ({ ok: true, service: 'se-workflow', version: '1.0.0', time: new Date().toISOString() }))

  app.get(`${API_PREFIX}/session`, async (req, reply) => {
    security.assertRequestSource(req)
    const { session, cookie } = security.issueSession()
    reply.header('set-cookie', cookie)
    return { authenticated: true, sessionId: session.sessionId, csrfToken: session.csrfToken }
  })

  // ───────────────────────── 工作区 ─────────────────────────

  app.get(`${API_PREFIX}/workspaces`, async (req) => {
    requireRead(req)
    return { items: store.listWorkspaces(false).map(workspaceView) }
  })

  app.post(`${API_PREFIX}/workspaces`, async (req, reply) =>
    mutation(req, reply, async (requestId, body) => {
      const input = parseOrThrow(bindWorkspaceRequestSchema, body)
      let rawPath = normalizeWorkspaceInput(input.path)
      if (!rawPath) throw new ApiError('VALIDATION_ERROR', '请填写工作区路径。')
      if (rawPath === '~' || rawPath.startsWith('~/')) rawPath = join(homedir(), rawPath.slice(1))
      let realRoot: string
      try {
        realRoot = realpathSync(rawPath)
      } catch {
        throw new ApiError('NOT_FOUND', `目录不存在或不可访问：${input.path}`)
      }
      let st
      try {
        st = statSync(realRoot)
      } catch {
        throw new ApiError('NOT_FOUND', `目录不可访问：${input.path}`)
      }
      if (!st.isDirectory()) throw new ApiError('VALIDATION_ERROR', `所选路径不是目录：${realRoot}`)
      // 若选择的是仓库子目录，绑定真实 Git 工作树根并明确返回 realRoot
      let inspection = await inspectGit(realRoot)
      let bindRoot = realRoot
      if (inspection.gitState === 'ready' && inspection.root && inspection.root !== realRoot) {
        bindRoot = inspection.root
        inspection = await inspectGit(bindRoot)
      }
      const gitState = inspection.gitState === 'ready' && inspection.gitReady ? 'ready' : inspection.gitState === 'ready' ? 'not_repo' : inspection.gitState
      const head = inspection.head
      const dirty = inspection.dirty
      const name = input.name?.trim() || basename(bindRoot)
      const existing = store.getWorkspaceByRoot(bindRoot)
      if (existing) {
        if (!existing.unboundAt) {
          throw new ApiError('CONFLICT', `该目录已绑定为工作区 ${existing.workspaceId}`, { workspace: workspaceView(existing) })
        }
        const updated = store.updateWorkspace(existing.workspaceId, { name, gitState: gitState as WorkspaceRow['gitState'], head, dirty, unboundAt: null })
        return { status: 200, body: { workspace: workspaceView(updated!) } }
      }
      const id = runtime.nextWorkspaceId()
      const identity = createHash('sha256').update(bindRoot).digest('hex').slice(0, 24)
      const ws = store.createWorkspace({ id, name, realRoot: bindRoot, identity, gitState: gitState as WorkspaceRow['gitState'], head, dirty })
      logger.info('绑定工作区', { workspaceId: ws.workspaceId, realRoot: ws.realRoot, gitState: ws.gitState, requestedPath: input.path }, { requestId })
      return { status: 201, body: { workspace: workspaceView(ws) } }
    }),
  )

  app.post(`${API_PREFIX}/workspaces/:id/unbind`, async (req, reply) =>
    mutation(req, reply, async () => {
      const { id } = params<{ id: string }>(req)
      const ws = store.getWorkspace(id)
      if (!ws || ws.unboundAt) throw new ApiError('NOT_FOUND', `工作区不存在或已解绑：${id}`)
      const active = store.getActiveRun()
      if (active && active.workspaceId === id) {
        throw new ApiError('RUN_BUSY', `工作区 ${id} 仍有活动运行 ${active.runId}，结束后才能解绑`, { runId: active.runId, status: active.status })
      }
      const updated = store.updateWorkspace(id, { unboundAt: runtime.nowIso() })
      return { body: { workspace: workspaceView(updated!) } }
    }),
  )

  app.post(`${API_PREFIX}/workspaces/:id/init-requests`, async (req, reply) =>
    mutation(req, reply, async () => {
      const { id } = params<{ id: string }>(req)
      const result = await runtime.createInitApproval(id)
      return { status: 201, body: result }
    }),
  )

  let activePicker: AbortController | undefined
  app.addHook('preClose', async () => activePicker?.abort())
  app.post(`${API_PREFIX}/directories/pick`, async (req, reply) =>
    mutation(req, reply, async (_requestId, body) => {
      const { mode } = parseOrThrow(pickDirectoryRequestSchema, body)
      if (activePicker) throw new ApiError('CONFLICT', '已有选择窗口打开，请先完成或取消选择。')
      const controller = new AbortController()
      activePicker = controller
      const cancel = () => controller.abort()
      reply.raw.once('close', cancel)
      try {
        const selection = await ctx.showPicker(mode, controller.signal)
        const path = selection === null ? null : await selectedDirectory(mode, selection)
        return { body: { path } }
      } finally {
        reply.raw.off('close', cancel)
        activePicker = undefined
      }
    }),
  )

  const allowedBrowseRoots = (): string[] => {
    const roots = new Set<string>()
    for (const p of [homedir(), tmpdir(), process.cwd(), ...store.listWorkspaces(true).map((w) => w.realRoot)]) {
      try {
        roots.add(realpathSync(p))
      } catch {
        // ignore
      }
    }
    return [...roots]
  }
  const insideAny = (target: string, roots: string[]): boolean =>
    roots.some((root) => {
      const fromRoot = relative(root, target)
      return fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot)
    })

  app.get(`${API_PREFIX}/directories`, async (req) => {
    requireRead(req)
    const query = (req.query as { path?: string }) ?? {}
    const roots = allowedBrowseRoots()
    const requested = normalizeWorkspaceInput(query.path ?? '') || roots[0]!
    let real: string
    try {
      real = realpathSync(requested)
    } catch {
      throw new ApiError('NOT_FOUND', `目录不存在：${requested}`)
    }
    if (!insideAny(real, roots)) throw new ApiError('PATH_FORBIDDEN', '目录浏览仅限本机用户主目录、临时目录、当前工作目录与已绑定工作区')
    let st
    try {
      st = statSync(real)
    } catch {
      throw new ApiError('NOT_FOUND', `目录不可访问：${requested}`)
    }
    if (!st.isDirectory()) throw new ApiError('VALIDATION_ERROR', `不是目录：${real}`)
    const directories: DirectoryListing['entries'] = []
    const files: DirectoryListing['entries'] = []
    let children
    try {
      children = readdirSync(real, { withFileTypes: true })
    } catch {
      throw new ApiError('PATH_FORBIDDEN', `目录不可读取：${real}`)
    }
    const maxEntries = 300
    children.sort((a, b) => a.name.localeCompare(b.name))
    for (const child of children) {
      const { name } = child
      if (name.startsWith('.')) continue
      const full = join(real, name)
      let directory = full
      if (child.isSymbolicLink()) {
        try {
          directory = realpathSync(full)
          if (!insideAny(directory, roots) || !statSync(directory).isDirectory()) continue
        } catch {
          continue
        }
      } else if (!child.isDirectory()) {
        if (child.isFile() && files.length < maxEntries && !isSensitivePath(full) &&
          !roots.some((root) => isSensitivePath(relative(root, full)))) {
          files.push({ name, path: full, kind: 'file' })
        }
        continue
      }
      directories.push({ name, path: full, kind: 'directory', isGitRepo: existsSync(join(directory, '.git')) })
      if (directories.length >= maxEntries) break
    }
    const parentReal = dirname(real)
    const parent = real === parentReal || !insideAny(parentReal, roots) ? null : parentReal
    const entries = directories.concat(files.slice(0, maxEntries - directories.length))
    return { path: real, parent, entries } satisfies DirectoryListing
  })

  // ───────────────────────── 运行 ─────────────────────────

  app.get(`${API_PREFIX}/runs`, async (req) => {
    requireRead(req)
    const query = parseOrThrow(runListQuerySchema, req.query ?? {})
    try {
      return reader.listRuns(query)
    } catch (e) {
      const mapped = mapHistoryError(e)
      if (mapped) throw mapped
      throw e
    }
  })

  app.get(`${API_PREFIX}/runs/active`, async (req) => {
    requireRead(req)
    const active = store.getActiveRun()
    const response: ActiveRunResponse = { active: active ? createRunListItem(active) : null }
    return response
  })

  app.post(`${API_PREFIX}/runs`, async (req, reply) =>
    mutation(req, reply, async (requestId, body) => {
      const input = parseOrThrow(createRunRequestSchema, body)
      const result = await runtime.createRun(input)
      logger.info('创建运行', { runId: result.runId, workspaceId: input.workspaceId, maxRounds: input.maxRounds }, { requestId, runId: result.runId })
      return { status: 201, body: result }
    }),
  )

  app.get(`${API_PREFIX}/runs/:r`, async (req) => {
    requireRead(req)
    const { r } = params<{ r: string }>(req)
    try {
      return reader.getLiveSnapshot(r)
    } catch (e) {
      const mapped = mapHistoryError(e)
      if (mapped) throw mapped
      throw e
    }
  })

  const setRunTrashed = (req: FastifyRequest, reply: FastifyReply, trashed: boolean) =>
    mutation(req, reply, () => {
      const { r } = params<{ r: string }>(req)
      return store.tx(() => {
        const run = store.getRun(r)
        if (!run) throw new ApiError('NOT_FOUND', `运行不存在：${r}`)
        if (!isTerminalRunStatus(run.status)) throw new ApiError('CONFLICT', '只能删除或恢复已结束的运行记录')
        store.setRunTrashed(r, trashed)
        return { body: { runId: r, trashed } }
      })
    })

  app.delete(`${API_PREFIX}/runs/:r`, (req, reply) => setRunTrashed(req, reply, true))
  app.post(`${API_PREFIX}/runs/:r/restore`, (req, reply) => setRunTrashed(req, reply, false))

  app.post(`${API_PREFIX}/runs/:r/pause`, async (req, reply) =>
    mutation(req, reply, async (requestId, body) => {
      const { r } = params<{ r: string }>(req)
      const input = parseOrThrow(lifecycleRequestSchema, body)
      const result = await runtime.pauseRun(r, input)
      logger.info('暂停运行', { status: result.status, reason: input.reason }, { requestId, runId: r })
      return { status: 202, body: result }
    }),
  )

  app.post(`${API_PREFIX}/runs/:r/resume`, async (req, reply) =>
    mutation(req, reply, async (requestId, body) => {
      const { r } = params<{ r: string }>(req)
      const input = parseOrThrow(lifecycleRequestSchema, body)
      const result = await runtime.resumeRun(r, input)
      logger.info('恢复运行', { status: result.status }, { requestId, runId: r })
      return { status: 202, body: result }
    }),
  )

  app.post(`${API_PREFIX}/runs/:r/cancel`, async (req, reply) =>
    mutation(req, reply, async (requestId, body) => {
      const { r } = params<{ r: string }>(req)
      const input = parseOrThrow(lifecycleRequestSchema, body)
      const result = await runtime.cancelRun(r, input)
      logger.info('取消运行', { status: result.status, reason: input.reason }, { requestId, runId: r })
      return { status: 202, body: result }
    }),
  )

  // SSE 事件流
  app.get(`${API_PREFIX}/runs/:r/events`, async (req, reply) => {
    requireRead(req)
    const { r } = params<{ r: string }>(req)
    const run = store.getRun(r)
    if (!run) throw new ApiError('NOT_FOUND', `运行不存在：${r}`)
    const query = parseOrThrow(eventsQuerySchema, req.query ?? {})
    const headerAfter = req.headers['last-event-id']
    // 重连优先采用合法的 Last-Event-ID；无有效头时再回退 query.after
    const headerNum = typeof headerAfter === 'string' && headerAfter.trim() !== '' ? Number(headerAfter) : NaN
    const headerValid = Number.isFinite(headerNum) && headerNum > 0
    const afterRaw = headerValid ? headerNum : (query.after ?? 0)
    const after = Number.isFinite(afterRaw) && afterRaw > 0 ? Math.floor(afterRaw) : 0
    const raw = reply.raw
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    reply.hijack()
    raw.write(': connected\n\n')
    let closed = false
    const client = {
      write: (chunk: string) => {
        if (!closed) raw.write(chunk)
      },
      close: () => {
        if (closed) return
        closed = true
        try {
          raw.end()
        } catch {
          // ignore
        }
      },
    }
    const lastSeq = store.getLastSeq(r)
    const unsubscribe = hub.subscribe(r, client)
    if (after > lastSeq) {
      hub.sendControl(r, 'snapshot.required', { reason: 'after_ahead_of_history', afterSeq: after, lastSeq })
      hub.setLastSent(r, client, lastSeq)
    } else {
      const events = store.listEvents(r, { afterSeq: after, throughSeq: lastSeq })
      const result = hub.replay(r, events, after, lastSeq, client)
      hub.setLastSent(r, client, result.lastSentSeq)
      if (result.gap) hub.sendControl(r, 'snapshot.required', { reason: 'gap_in_history', afterSeq: after, lastSeq, lastSentSeq: result.lastSentSeq })
    }
    raw.on('close', () => {
      unsubscribe()
    })
    void reply
  })

  // 表单
  app.get(`${API_PREFIX}/runs/:r/interactions`, async (req) => {
    requireRead(req)
    const { r } = params<{ r: string }>(req)
    try {
      const snap = reader.getLiveSnapshot(r)
      return { items: snap.interactions }
    } catch (e) {
      const mapped = mapHistoryError(e)
      if (mapped) throw mapped
      throw e
    }
  })

  app.post(`${API_PREFIX}/runs/:r/interactions/:i/answers`, async (req, reply) =>
    mutation(req, reply, async (requestId, body) => {
      const { r, i } = params<{ r: string; i: string }>(req)
      const input = parseOrThrow(answerRequestSchema, body)
      const result = await applyInteractionAnswer(runtime, r, i, input)
      logger.info('用户提交表单', { interactionId: i, kind: input.kind, decisionId: result.decisionId }, { requestId, runId: r })
      return { body: result }
    }),
  )

  // 节点详情
  app.get(`${API_PREFIX}/runs/:r/nodes/:n`, async (req) => {
    requireRead(req)
    const { r, n } = params<{ r: string; n: string }>(req)
    const query = parseOrThrow(nodeQuerySchema, req.query ?? {})
    try {
      const snap = reader.getLiveSnapshot(r)
      const detail = reader.getNodeDetail(r, n, {
        ...(query.attemptId ? { attemptId: query.attemptId } : {}),
        ...(query.atSeq != null ? { atSeq: query.atSeq } : {}),
        ...(query.messageLimit != null ? { messageLimit: query.messageLimit } : {}),
        readOnly: snap.readOnly,
      })
      return detail
    } catch (e) {
      const mapped = mapHistoryError(e)
      if (mapped) throw mapped
      throw e
    }
  })

  // 任务与消息
  app.get(`${API_PREFIX}/runs/:r/tasks`, async (req) => {
    requireRead(req)
    const { r } = params<{ r: string }>(req)
    const run = store.getRun(r)
    if (!run) throw new ApiError('NOT_FOUND', `运行不存在：${r}`)
    const agents = new Map(store.listAgents(r).map((a) => [a.agentId, a.name]))
    const items: TaskView[] = store.listTasks(r).map((t) => ({
      taskId: t.taskId,
      revision: t.revision,
      title: t.title,
      objective: t.objective,
      requirements: t.requirements,
      designRefs: t.designRefs,
      dependencies: t.dependencies,
      ownerAgentId: t.ownerAgentId,
      readPaths: t.readPaths,
      writePaths: t.writePaths,
      handoff: t.handoff,
      acceptanceNotes: t.acceptanceNotes,
      priority: t.priority,
      status: t.status,
      ...(t.nodeId ? { nodeId: t.nodeId } : {}),
      ...(agents.get(t.ownerAgentId) ? { ownerName: agents.get(t.ownerAgentId) } : {}),
      ...(t.acknowledgedAt ? { acknowledgedAt: t.acknowledgedAt } : {}),
      ...(t.completedAt ? { completedAt: t.completedAt } : {}),
      frozen: Boolean(t.frozenByMessageId),
    }))
    return { items }
  })

  app.get(`${API_PREFIX}/runs/:r/tasks/:t/messages`, async (req) => {
    requireRead(req)
    const { r, t } = params<{ r: string; t: string }>(req)
    const run = store.getRun(r)
    if (!run) throw new ApiError('NOT_FOUND', `运行不存在：${r}`)
    if (!store.getTask(r, t)) throw new ApiError('NOT_FOUND', `任务不存在：${t}`)
    const q = (req.query as { atSeq?: string }) ?? {}
    let allowedMessageIds: Set<string> | null = null
    if (q.atSeq != null && q.atSeq !== '') {
      const atSeq = Number(q.atSeq)
      if (!Number.isInteger(atSeq) || atSeq < 0 || atSeq > run.lastSeq) throw new ApiError('INVALID_OPTION', `目标序号越界：${q.atSeq}（有效范围 0～${run.lastSeq}）`, undefined, 422)
      allowedMessageIds = new Set<string>()
      for (const ev of store.listEvents(r, { throughSeq: atSeq })) {
        if (ev.kind === 'task.message' && typeof ev.payload.messageId === 'string') allowedMessageIds.add(ev.payload.messageId)
      }
    }
    const items: TaskMessageView[] = store
      .listInboxAll(r, { taskId: t })
      .filter((m) => (allowedMessageIds ? allowedMessageIds.has(m.messageId) : true))
      .map((m) => ({
      messageId: m.messageId,
      runId: r,
      ...(m.taskId ? { taskId: m.taskId } : {}),
      ...(m.taskRevision != null ? { taskRevision: m.taskRevision } : {}),
      from: m.sender,
      to: m.recipient,
      kind: m.kind,
      ...(m.replyTo ? { replyTo: m.replyTo } : {}),
      requiresReply: m.requiresReply,
      body: m.body,
      refs: m.refs,
      inboxSeq: m.inboxSeq,
      ...(m.readAt ? { readAt: m.readAt } : {}),
      ...(m.ackAt ? { ackAt: m.ackAt } : {}),
      createdAt: m.createdAt,
    }))
    return { items }
  })

  // 方案正文
  app.get(`${API_PREFIX}/runs/:r/proposals`, async (req) => {
    requireRead(req)
    const { r } = params<{ r: string }>(req)
    const run = store.getRun(r)
    if (!run) throw new ApiError('NOT_FOUND', `运行不存在：${r}`)
    const query = parseOrThrow(atSeqQuerySchema, req.query ?? {})
    try {
      // 支持 atSeq：按该序号投影方案批次状态与正文（历史只读）
      const { projected } = reader.project(r, query.atSeq, { readOnly: query.atSeq != null })
      const batches = projected.snapshot.proposals.batches.map((b) => ({
        batchNo: b.batchNo,
        state: b.state,
        items: b.items.map((p) => ({
          proposalId: p.proposalId,
          title: p.title,
          content: store.getObjectText(p.contentRef) ?? `（内容对象缺失：${p.contentRef}）`,
          recommended: Boolean(p.recommended),
        })),
      }))
      return { batches }
    } catch (e) {
      const mapped = mapHistoryError(e)
      if (mapped) throw mapped
      throw e
    }
  })

  // 产物
  app.get(`${API_PREFIX}/runs/:r/artifacts`, async (req) => {
    requireRead(req)
    const { r } = params<{ r: string }>(req)
    const query = parseOrThrow(atSeqQuerySchema, req.query ?? {})
    try {
      const { projected } = reader.project(r, query.atSeq, { readOnly: true })
      const items = [...projected.snapshot.artifacts.requirements, ...projected.snapshot.artifacts.design, ...projected.snapshot.artifacts.tasks]
      return { items }
    } catch (e) {
      const mapped = mapHistoryError(e)
      if (mapped) throw mapped
      throw e
    }
  })

  app.get(`${API_PREFIX}/runs/:r/artifacts/:a/versions/:v`, async (req, reply) => {
    requireRead(req)
    const { r, a, v } = params<{ r: string; a: string; v: string }>(req)
    const query = parseOrThrow(artifactQuerySchema, req.query ?? {})
    try {
      const { projected } = reader.project(r, query.atSeq, { readOnly: true })
      const snap = projected.snapshot
      const all: ArtifactVersionView[] = [...snap.artifacts.requirements, ...snap.artifacts.design, ...snap.artifacts.tasks]
      const kindMatch = ['requirements', 'design', 'tasks'].includes(a) ? all.filter((x) => x.kind === a || x.artifactId === a) : all.filter((x) => x.artifactId === a)
      const version = kindMatch.find((x) => x.versionId === v || x.versionLabel === v || x.versionNo === Number(v))
      if (!version) throw new ApiError('NOT_FOUND', `产物版本不存在或截至该序号尚未发布：${a}/${v}`)
      let content = store.getObjectText(version.bodyRef)
      if (content == null) throw new ApiError('NOT_FOUND', `产物正文对象缺失：${version.bodyRef}`)
      if (query.section) {
        const section = sliceSection(content, query.section)
        if (!section) throw new ApiError('NOT_FOUND', `章节不存在：${query.section}`)
        content = section.content
      }
      if (query.download === '1' || query.download === 'true') {
        return reply
          .header('content-type', 'text/markdown; charset=utf-8')
          .header('content-disposition', `attachment; filename="${version.versionLabel}.md"`)
          .send(content)
      }
      return { version, content }
    } catch (e) {
      const mapped = mapHistoryError(e)
      if (mapped) throw mapped
      throw e
    }
  })

  // 只读文件预览（工作区路径引用；仅活动/未终态运行可用，历史回放不读取当前工作区文件）
  app.get(`${API_PREFIX}/runs/:r/files/preview`, async (req) => {
    requireRead(req)
    const { r } = params<{ r: string }>(req)
    const query = parseOrThrow(filePreviewQuerySchema, req.query ?? {})
    const run = store.getRun(r)
    if (!run) throw new ApiError('NOT_FOUND', `运行不存在：${r}`)
    if (run.status === 'completed' || run.status === 'cancelled' || run.status === 'failed') {
      throw new ApiError('CONFLICT', '历史回放不读取当前工作区文件；请查看已记录的产物或差异', undefined, 409)
    }
    let root: string
    try {
      root = runtime.workspaceRootForRun(run)
    } catch (e) {
      throw new ApiError('WORKSPACE_CHANGED', `工作区不可用：${(e as Error).message}`)
    }
    try {
      const info = readTextFile(root, query.path, {
        ...(query.startLine != null ? { startLine: query.startLine } : {}),
        ...(query.endLine != null ? { endLine: query.endLine } : {}),
        maxBytes: query.maxBytes ?? 128 * 1024,
      })
      const preview: FilePreview = {
        path: info.relativePath,
        content: info.content,
        lineCount: info.lineCount,
        startLine: info.range?.startLine ?? 1,
        endLine: info.range?.endLine ?? info.lineCount,
        truncated: info.truncated,
        hash: info.hash,
      }
      return preview
    } catch (e) {
      if (e instanceof WorkspaceError) {
        const code = e.code === 'PATH_FORBIDDEN' || e.code === 'READ_REQUIRED' ? e.code : e.code === 'NOT_FOUND' ? 'NOT_FOUND' : e.code === 'UNSUPPORTED' ? 'UNSUPPORTED' : 'TOOL_INVALID_ARGS'
        throw new ApiError(code, e.message)
      }
      throw e
    }
  })

  // 命令读模型（与快照 commands 一致，供运行页/审批页查看输出与停止命令）
  app.get(`${API_PREFIX}/runs/:r/commands`, async (req) => {
    requireRead(req)
    const { r } = params<{ r: string }>(req)
    try {
      const snap = reader.getLiveSnapshot(r)
      return { items: snap.commands ?? [] }
    } catch (e) {
      const mapped = mapHistoryError(e)
      if (mapped) throw mapped
      throw e
    }
  })

  // 变更集
  app.get(`${API_PREFIX}/runs/:r/changes`, async (req) => {
    requireRead(req)
    const { r } = params<{ r: string }>(req)
    const query = parseOrThrow(changesQuerySchema, req.query ?? {})
    try {
      const { projected } = reader.project(r, query.atSeq, { readOnly: true })
      return { items: projected.snapshot.changes }
    } catch (e) {
      const mapped = mapHistoryError(e)
      if (mapped) throw mapped
      throw e
    }
  })

  app.get(`${API_PREFIX}/runs/:r/changes/:c`, async (req) => {
    requireRead(req)
    const { r, c } = params<{ r: string; c: string }>(req)
    const query = parseOrThrow(changesQuerySchema, req.query ?? {})
    try {
      return reader.getChanges(r, c, { ...(query.atSeq != null ? { atSeq: query.atSeq } : {}), ...(query.fileId ? { fileId: query.fileId } : {}) })
    } catch (e) {
      const mapped = mapHistoryError(e)
      if (mapped) throw mapped
      throw e
    }
  })

  // 历史（只读）
  app.get(`${API_PREFIX}/runs/:r/history`, async (req) => {
    requireRead(req)
    const { r } = params<{ r: string }>(req)
    const query = parseOrThrow(historyAtSeqQuerySchema, req.query ?? {})
    try {
      return reader.getHistorySnapshot(r, query.atSeq)
    } catch (e) {
      const mapped = mapHistoryError(e)
      if (mapped) throw mapped
      throw e
    }
  })

  app.get(`${API_PREFIX}/runs/:r/history/timeline`, async (req) => {
    requireRead(req)
    const { r } = params<{ r: string }>(req)
    const query = parseOrThrow(timelineQuerySchema, req.query ?? {})
    try {
      return reader.getTimeline(r, query)
    } catch (e) {
      const mapped = mapHistoryError(e)
      if (mapped) throw mapped
      throw e
    }
  })

  // ───────────────────────── 审批与命令 ─────────────────────────

  app.get(`${API_PREFIX}/approvals`, async (req) => {
    requireRead(req)
    const q = (req.query as { runId?: string; state?: string; workspaceId?: string }) ?? {}
    if (q.state && !(APPROVAL_STATES as readonly string[]).includes(q.state)) {
      throw new ApiError('VALIDATION_ERROR', `state 必须是 ${APPROVAL_STATES.join('/')} 之一`)
    }
    const rows = store.listApprovals({
      ...(q.runId ? { runId: q.runId } : {}),
      ...(q.state ? { state: q.state as ApprovalRow['state'] } : {}),
      ...(q.workspaceId ? { workspaceId: q.workspaceId } : {}),
    })
    // 待批请求向当次审批展示原始命令（用户必须核对真实命令）；已处理/历史记录一律脱敏
    return { items: rows.map((row) => runtime.approvalViewOf(row, { redact: row.state !== 'pending' })) }
  })

  app.post(`${API_PREFIX}/approvals/:a/decisions`, async (req, reply) =>
    mutation(req, reply, async (requestId, body) => {
      const { a } = params<{ a: string }>(req)
      const input = parseOrThrow(approvalDecisionRequestSchema, body)
      const result = await runtime.decideApproval(a, input)
      logger.info('审批决定', { approvalId: a, decision: input.decision, affected: result.affectedApprovalIds.length }, { requestId })
      return { body: result }
    }),
  )

  app.put(`${API_PREFIX}/runs/:r/shell-policy`, async (req, reply) =>
    mutation(req, reply, async (requestId, body) => {
      const { r } = params<{ r: string }>(req)
      const input = parseOrThrow(shellPolicyRequestSchema, body)
      const result = await runtime.setShellPolicy(r, input.policy)
      logger.info('切换 Shell 审批策略', { policy: result.policy, affected: result.affectedApprovalIds.length }, { requestId, runId: r })
      return { body: result }
    }),
  )

  app.post(`${API_PREFIX}/runs/:r/commands/:c/stop`, async (req, reply) =>
    mutation(req, reply, async () => {
      const { r, c } = params<{ r: string; c: string }>(req)
      const result = await runtime.stopCommand(r, c)
      return { status: 202, body: result }
    }),
  )

  // ───────────────────────── 角色模板 ─────────────────────────

  const builtinRoleViews = (): RoleTemplateView[] =>
    BUILTIN_ROLES.map((r) => ({
      templateId: r.templateId,
      revision: r.revision,
      name: r.name,
      responsibility: r.responsibility,
      focus: [...r.focus],
      prompt: r.prompt,
      origin: 'builtin' as const,
      description: `${ROLE_CATEGORY_TITLES[r.category]} · ${r.description}`,
    }))
  app.get(`${API_PREFIX}/capabilities`, async req => {
    requireRead(req)
    return library(store)
  })
  app.post(`${API_PREFIX}/capabilities`, async (req, reply) =>
    mutation(req, reply, async (_, body) => ({ body: await changeLibrary(store, parseOrThrow(libraryAction, body)) })))

  const userRoleViews = (): RoleTemplateView[] =>
    store.listUserTemplates().map((t) => ({
      templateId: t.templateId,
      revision: t.revision,
      ...binding(store, t.templateId, t.revision),
      name: t.name,
      responsibility: t.responsibility,
      focus: t.focus,
      ...(t.prompt ? { prompt: t.prompt } : {}),
      ...(t.modelRef ? { modelRef: t.modelRef } : {}),
      origin: 'user' as const,
    }))

  app.get(`${API_PREFIX}/roles`, async (req) => {
    requireRead(req)
    return { items: [...builtinRoleViews(), ...userRoleViews()] }
  })

  app.post(`${API_PREFIX}/roles`, async (req, reply) =>
    mutation(req, reply, async (_requestId, body) => {
      const input = parseOrThrow(roleCreateRequestSchema, body)
      const builtinIds = new Set(BUILTIN_ROLES.map((r) => r.templateId))
      const userTemplates = store.listUserTemplates()
      let templateId = input.templateId
      if (templateId) {
        if (builtinIds.has(templateId)) throw new ApiError('CONFLICT', `模板 ID 与内置角色冲突：${templateId}`)
        if (userTemplates.some((t) => t.templateId === templateId)) throw new ApiError('CONFLICT', `用户模板 ID 已存在：${templateId}`)
      } else {
        let n = 1
        while (builtinIds.has(`user-role-${n}`) || userTemplates.some((t) => t.templateId === `user-role-${n}`)) n += 1
        templateId = `user-role-${n}`
      }
      const roleId = templateId
      store.tx(() => {
        saveBinding(store, roleId, 1, input)
        store.createUserTemplate({
          templateId: roleId,
          revision: 1,
          name: input.name,
          responsibility: input.responsibility,
          focus: input.focus ?? [],
          ...(input.prompt ? { prompt: input.prompt } : {}),
          ...(input.modelRef ? { modelRef: input.modelRef } : {}),
        })
      })
      const created = userRoleViews().find((t) => t.templateId === templateId)!
      return { status: 201, body: { role: created } }
    }),
  )

  app.patch(`${API_PREFIX}/roles/:id`, async (req, reply) =>
    mutation(req, reply, async (_requestId, body) => {
      const { id } = params<{ id: string }>(req)
      const input = parseOrThrow(roleUpdateRequestSchema, body)
      if (BUILTIN_ROLES.some((r) => r.templateId === id)) throw new ApiError('FORBIDDEN', '内置角色模板不可修改；可另存为用户模板')
      const latest = store.listUserTemplates().find((t) => t.templateId === id)
      if (!latest) throw new ApiError('NOT_FOUND', `角色模板不存在：${id}`)
      const next = {
        templateId: id,
        revision: latest.revision + 1,
        name: input.name ?? latest.name,
        responsibility: input.responsibility ?? latest.responsibility,
        focus: input.focus ?? latest.focus,
        ...(input.prompt !== undefined ? { prompt: input.prompt } : latest.prompt !== undefined ? { prompt: latest.prompt } : {}),
        ...(input.modelRef !== undefined
          ? input.modelRef != null
            ? { modelRef: input.modelRef }
            : {}
          : latest.modelRef !== undefined
            ? { modelRef: latest.modelRef }
            : {}),
      }
      store.tx(() => {
        saveBinding(store, id, next.revision, input)
        store.createUserTemplate(next)
      })
      const updated = userRoleViews().find((t) => t.templateId === id)!
      return { body: { role: updated } }
    }),
  )

  // ───────────────────────── 供应商与模型 ─────────────────────────

  // 只回显受支持的 env:VAR 引用；历史数据若混入其他形式（如误粘贴明文）在视图中隐藏，避免经接口/界面泄露。
  const displayCredentialRef = (ref: string): string =>
    /^env:[A-Za-z_][A-Za-z0-9_]*$/.test(ref) ? ref : '（已隐藏：仅支持 env: 引用）'
  const providerViews = () => {
    const defaults = String(store.getSetting('model.provider') ?? 'deepseek')
    return store.listProviders().map((p) => ({
      providerId: p.providerId,
      name: p.name,
      baseUrl: p.baseUrl,
      protocol: p.protocol,
      credentialRef: displayCredentialRef(p.credentialRef),
      credentialConfigured: providerConfigured(p.credentialRef),
      timeoutSec: p.timeoutSec,
      enabled: p.enabled,
      isDefault: p.providerId === defaults,
    }))
  }
  const modelViews = () => {
    const defaultModel = String(store.getSetting('model.id') ?? 'deepseek-flash')
    return store.listModels().map((m) => ({ ...m, isDefault: m.modelId === defaultModel }))
  }

  app.get(`${API_PREFIX}/providers`, async (req) => {
    requireRead(req)
    return { items: providerViews() }
  })

  app.post(`${API_PREFIX}/providers`, async (req, reply) =>
    mutation(req, reply, async (_requestId, body) => {
      const input = parseOrThrow(providerCreateRequestSchema, body)
      let providerId = input.providerId
      if (providerId) {
        if (store.getProvider(providerId)) throw new ApiError('CONFLICT', `供应商 ID 已存在：${providerId}`)
      } else {
        let n = 1
        while (store.getProvider(`provider-${n}`)) n += 1
        providerId = `provider-${n}`
      }
      store.upsertProvider({
        providerId,
        name: input.name,
        baseUrl: input.baseUrl,
        protocol: input.protocol,
        credentialRef: input.credentialRef,
        ...(input.timeoutSec != null ? { timeoutSec: input.timeoutSec } : {}),
        ...(input.enabled != null ? { enabled: input.enabled } : {}),
      })
      return { status: 201, body: { provider: providerViews().find((p) => p.providerId === providerId)! } }
    }),
  )

  app.patch(`${API_PREFIX}/providers/:id`, async (req, reply) =>
    mutation(req, reply, async (_requestId, body) => {
      const { id } = params<{ id: string }>(req)
      const existing = store.getProvider(id)
      if (!existing) throw new ApiError('NOT_FOUND', `供应商不存在：${id}`)
      const input = parseOrThrow(providerUpdateRequestSchema, body)
      store.upsertProvider({
        providerId: id,
        name: input.name ?? existing.name,
        baseUrl: input.baseUrl ?? existing.baseUrl,
        protocol: input.protocol ?? existing.protocol,
        credentialRef: input.credentialRef ?? existing.credentialRef,
        timeoutSec: input.timeoutSec ?? existing.timeoutSec,
        enabled: input.enabled ?? existing.enabled,
      })
      return { body: { provider: providerViews().find((p) => p.providerId === id)! } }
    }),
  )

  app.post(`${API_PREFIX}/providers/:id/check`, async (req, reply) =>
    mutation(req, reply, async () => {
      const { id } = params<{ id: string }>(req)
      const provider = store.getProvider(id)
      if (!provider) throw new ApiError('NOT_FOUND', `供应商不存在：${id}`)
      const model = store.listModels().find((m) => m.providerId === id)
      const result: ProviderCheckResult = { ok: false, providerId: id, ...(model ? { modelId: model.modelId } : {}) }
      if (resolveCredential(provider.credentialRef) === undefined) {
        result.errorCode = 'MODEL_AUTH'
        result.message = `凭据未配置：${provider.credentialRef} 对应的环境变量为空；请先设置环境变量后重启服务。`
        return { body: { result } }
      }
      if (!model) {
        result.errorCode = 'INVALID_OPTION'
        result.message = '该供应商下还没有配置模型，无法执行连接检查。'
        return { body: { result } }
      }
      const route: ModelRoute = {
        providerId: provider.providerId,
        modelId: model.modelId,
        protocol: provider.protocol,
        baseUrl: provider.baseUrl,
        credentialRef: provider.credentialRef,
        timeoutSec: provider.timeoutSec,
        thinking: model.thinking,
        effort: model.effort,
      }
      const started = Date.now()
      try {
        const adapter = runtime.llmFactory
          ? runtime.llmFactory(route, { runId: 'provider-check', agentId: 'system', role: 'host', phase: 'preflight' })
          : createLlmAdapter(route)
        let text = ''
        let errorCode: string | undefined
        let message: string | undefined
        for await (const ev of adapter.stream(
          {
            meta: { runId: 'provider-check', agentId: 'system', sessionId: 'provider-check', role: 'host', phase: 'preflight', requestId: `check-${randomUUID().slice(0, 8)}` },
            route,
            messages: [
              { role: 'system', content: 'You are a connection check. Reply with OK only.' },
              { role: 'user', content: 'ping' },
            ],
            tools: [],
            maxOutputTokens: 32,
            stream: true,
          },
          AbortSignal.timeout(Math.min(20_000, (provider.timeoutSec || 30) * 1000)),
        )) {
          if (ev.type === 'text.delta') text += ev.text
          else if (ev.type === 'error') {
            errorCode = ev.error.code
            message = ev.error.message
            break
          } else if (ev.type === 'done') break
        }
        // 工具回合检查：验证模型能在工具定义下返回调用；不执行任何工具、不产生副作用
        if (!errorCode && model.tools) {
          let calledName = ''
          let toolError: { code: string; message: string } | null = null
          for await (const ev of adapter.stream(
            {
              meta: { runId: 'provider-check', agentId: 'system', sessionId: 'provider-check-tool', role: 'host', phase: 'preflight', requestId: `check-tool-${randomUUID().slice(0, 8)}` },
              route,
              messages: [
                { role: 'system', content: 'You are a tool-call connectivity check. Call the provided noop_ping tool exactly once and do not write any other content.' },
                { role: 'user', content: 'Call noop_ping now.' },
              ],
              tools: [
                {
                  name: 'noop_ping',
                  description: '无副作用的连通性检查工具；仅用于验证模型能否返回工具调用，服务端不会执行任何操作。',
                  parameters: { type: 'object', properties: {}, additionalProperties: false },
                },
              ],
              maxOutputTokens: 64,
              stream: true,
            },
            AbortSignal.timeout(Math.min(20_000, (provider.timeoutSec || 30) * 1000)),
          )) {
            if (ev.type === 'tool_call.done') calledName = ev.name
            else if (ev.type === 'error') {
              toolError = { code: ev.error.code, message: ev.error.message }
              break
            } else if (ev.type === 'done') break
          }
          if (toolError) {
            result.toolRound = { ok: false, message: `工具回合失败：${toolError.code}：${toolError.message}` }
          } else if (calledName === 'noop_ping') {
            result.toolRound = { ok: true, message: '工具回合成功：模型返回 noop_ping 调用（未执行任何副作用）' }
          } else {
            result.toolRound = { ok: false, message: `工具回合未返回 noop_ping 调用${calledName ? `（收到 ${calledName}）` : '（模型只返回文本或空）'}` }
          }
        }
        result.latencyMs = Date.now() - started
        if (errorCode) {
          result.ok = false
          result.errorCode = errorCode
          result.message = message
        } else if (model.tools && result.toolRound && !result.toolRound.ok) {
          result.ok = false
          result.errorCode = 'MODEL_UNAVAILABLE'
          result.message = `连接成功但工具调用检查未通过：${result.toolRound.message}。该模型可能不支持工具调用，无法承担依赖工具的工作流角色。`
        } else {
          result.ok = true
          result.message = `连接成功（模型 ${model.modelId}，返回文本 ${text.trim().slice(0, 40) || '（空）'}）${result.toolRound?.ok ? '；' + result.toolRound.message : ''}`
        }
      } catch (e) {
        result.latencyMs = Date.now() - started
        result.ok = false
        result.errorCode = 'MODEL_UNAVAILABLE'
        result.message = (e as Error).message
      }
      return { body: { result } }
    }),
  )

  app.get(`${API_PREFIX}/models`, async (req) => {
    requireRead(req)
    return { items: modelViews() }
  })

  app.post(`${API_PREFIX}/models`, async (req, reply) =>
    mutation(req, reply, async (_requestId, body) => {
      const input = parseOrThrow(modelCreateRequestSchema, body)
      if (!store.getProvider(input.providerId)) throw new ApiError('INVALID_OPTION', `供应商不存在：${input.providerId}`)
      if (store.getModel(input.modelId)) throw new ApiError('CONFLICT', `模型 ID 已存在：${input.modelId}`)
      store.upsertModel({
        modelId: input.modelId,
        providerId: input.providerId,
        window: input.window ?? 128000,
        maxOutput: input.maxOutput ?? 8192,
        thinking: input.thinking ?? true,
        effort: input.effort ?? 'high',
        tools: input.tools ?? true,
        images: input.images ?? false,
        cacheUsage: input.cacheUsage ?? false,
      })
      return { status: 201, body: { model: modelViews().find((m) => m.modelId === input.modelId)! } }
    }),
  )

  app.delete(`${API_PREFIX}/models/:id`, async (req, reply) =>
    mutation(req, reply, (_requestId, body) => {
      const { id } = params<{ id: string }>(req)
      const { replacementModelId } = parseOrThrow(modelDeleteRequestSchema, body)
      return store.tx(() => {
        if (!store.getModel(id)) throw new ApiError('NOT_FOUND', `模型不存在：${id}`)
        const active = store.getActiveRun()
        if (active && (active.modelRef.modelId === id || store.listAgents(active.runId).some(a => a.modelRef?.modelId === id))) {
          throw new ApiError('CONFLICT', '当前工作流正在使用此模型，请在运行结束后再删除。')
        }
        const roles = store.listUserTemplates().filter(t => t.modelRef?.modelId === id)
        if (roles.length) {
          throw new ApiError('CONFLICT', `请先更改或清除以下角色模板的模型设置：${roles.map(t => t.name).join('、')}`)
        }
        if (id === (store.getSetting('model.id') ?? 'deepseek-flash')) {
          const next = replacementModelId && store.getModel(replacementModelId)
          if (!next || next.modelId === id || !next.tools || !store.getProvider(next.providerId)?.enabled) {
            throw new ApiError('INVALID_OPTION', '请选择另一个供应商已启用且支持工具调用的模型作为默认模型。')
          }
          store.setSetting('model.provider', next.providerId)
          store.setSetting('model.id', next.modelId)
        } else if (replacementModelId) {
          throw new ApiError('CONFLICT', '默认模型已变更，请刷新后重试。')
        }
        store.deleteModel(id)
        return { body: { deletedModelId: id } }
      })
    }),
  )

  app.patch(`${API_PREFIX}/models/:id`, async (req, reply) =>
    mutation(req, reply, async (_requestId, body) => {
      const { id } = params<{ id: string }>(req)
      const existing = store.getModel(id)
      if (!existing) throw new ApiError('NOT_FOUND', `模型不存在：${id}`)
      const input = parseOrThrow(modelUpdateRequestSchema, body)
      store.upsertModel({
        modelId: id,
        providerId: existing.providerId,
        window: input.window ?? existing.window,
        maxOutput: input.maxOutput ?? existing.maxOutput,
        thinking: input.thinking ?? existing.thinking,
        effort: input.effort ?? existing.effort,
        tools: input.tools ?? existing.tools,
        images: input.images ?? existing.images,
        cacheUsage: input.cacheUsage ?? existing.cacheUsage,
      })
      return { body: { model: modelViews().find((m) => m.modelId === id)! } }
    }),
  )

  const settings = () => ({
    values: store.listSettings(),
    terminals: [
      { id: 'auto', label: `系统默认（${defaultTerminal}）` },
      ...availableTerminals().map(({ id, label }) => ({ id, label })),
    ],
  })
  app.patch(`${API_PREFIX}/settings/run-limits`, async (req, reply) =>
    mutation(req, reply, async (_requestId, body) => {
      store.setSetting('run.limits', parseOrThrow(runLimitsSchema, body))
      return { body: settings() }
    }),
  )
  app.patch(`${API_PREFIX}/settings/terminal`, async (req, reply) =>
    mutation(req, reply, async (_requestId, body) => {
      const { terminal } = parseOrThrow(terminalUpdateRequestSchema, body)
      if (!settings().terminals.some(item => item.id === terminal)) {
        throw new ApiError('VALIDATION_ERROR', '请选择本机可用的终端', {}, 400)
      }
      store.setSetting('shell.terminal', terminal)
      return { body: settings() }
    }),
  )

  app.get(`${API_PREFIX}/settings`, async (req) => {
    requireRead(req)
    return settings()
  })

  app.get(`${API_PREFIX}/openapi`, async () => ({
    service: 'se-workflow',
    prefix: API_PREFIX,
    docs: 'docs/reference/api.md',
  }))

  void [atSeqQuerySchema, artifactVersionLabel]
}
