import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import {
  artifactVersionLabel,
  redactSecrets,
  type ArtifactVersionRef,
  type ChangeFileSummary,
  type EventKind,
  type ModelRoute,
  type ReviewIssue,
  type RunRecord,
  type TaskMessageKind,
  type TaskSnapshot,
  type ToolName,
  type ToolResult,
} from '@se-workflow/contracts'
import { validateTaskPlan, validateMessageTransition } from '@se-workflow/team'
import {
  applyEdits,
  atomicWriteFile,
  createDirectory,
  createFile,
  deletePath,
  editFile,
  getFileInfo,
  globFiles,
  grepFiles,
  listDirectory,
  movePath,
  normalizeScopePath,
  overwriteFile,
  readTextFile,
  resolveWorkspacePath,
  verifyReadCredential,
  WorkspaceError,
  type ReadCredential,
} from '@se-workflow/workspace'
import {
  assignReviewIssueIds,
  renderTaskMarkdown,
  sliceSection,
  validateArtifactDocument,
  validateDesignDocument,
  validateOpenTopic,
  validatePresentProposals,
  validateRequirementsDocument,
  validateReviewResolution,
  validateReviewSubmission,
  validateSelectParticipants,
  evaluateFinishRound,
  type FinishRoundResult,
} from '@se-workflow/workflow'
import { checkToolPermission, parseToolArguments, summarizeToolArguments } from '@se-workflow/tools'
import { callBound } from './capabilities.js'
import { getBuiltinRoleTemplate, BUILTIN_ROLES } from '@se-workflow/agents'
import { ApiError, isApiError } from './errors.js'
import type { AgentRow, InboxRow, TaskRow } from '@se-workflow/storage'
import type { Runtime } from './runtime.js'
import { approvalRequestedPayload } from './runtime.js'
import { listSessionBlocks, resolveBlockRef, type TurnPayload } from './turn-context.js'

export interface ToolExecEnv {
  runId: string
  run: RunRecord
  agent: AgentRow
  role: 'host' | 'discussant' | 'design_author' | 'orchestrator' | 'executor' | 'reviewer_requirements' | 'reviewer_code'
  phase: RunRecord['phase']
  sessionId: string
  nodeId: string
  attemptId: string
  taskId?: string
  turn: TurnPayload
  callId: string
  toolCallId: string
  name: string
  signal?: AbortSignal
  rawArguments: string
  messageId?: string
}

export type ToolExecOutcome =
  | { status: 'result'; result: ToolResult; terminate?: boolean }
  | { status: 'pending'; reason: 'approval' | 'interaction' }

class ToolFailure extends Error {
  readonly result: ToolResult
  constructor(result: ToolResult) {
    super(result.errorMessage ?? result.errorCode ?? 'tool failure')
    this.name = 'ToolFailure'
    this.result = result
  }
}

function ok(summary: string, data?: Record<string, unknown>): ToolResult {
  return { ok: true, summary, ...(data ? { data } : {}) }
}

function err(errorCode: string, errorMessage: string, data?: Record<string, unknown>): ToolResult {
  return { ok: false, errorCode, errorMessage, ...(data ? { data } : {}) }
}

function fail(errorCode: string, errorMessage: string, data?: Record<string, unknown>): never {
  throw new ToolFailure(err(errorCode, errorMessage, data))
}

function sha256Hex(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

function rootOf(runtime: Runtime, env: ToolExecEnv): string {
  try {
    return runtime.workspaceRootForRun(env.run)
  } catch (e) {
    if (isApiError(e)) fail(e.code, e.message)
    fail('WORKSPACE_CHANGED', (e as Error).message)
  }
}

function optionalTask(runtime: Runtime, env: ToolExecEnv): TaskRow | null {
  const tasks = runtime.store.listTasks(env.runId)
  if (env.taskId) {
    const t = tasks.find((x) => x.taskId === env.taskId)
    // 只允许当前任务负责人操作；任务改派后旧 owner 的回合即使仍带 taskId 也不能继续写入/执行命令
    if (t && t.ownerAgentId === env.agent.agentId) return t
    return null
  }
  const mine = tasks.filter((t) => t.ownerAgentId === env.agent.agentId && !['done', 'failed', 'cancelled'].includes(t.status))
  if (mine.length === 0) return null
  return mine.sort((a, b) => (a.status === 'running' ? 0 : 1) - (b.status === 'running' ? 0 : 1) || a.taskId.localeCompare(b.taskId))[0]!
}

function requireTask(runtime: Runtime, env: ToolExecEnv): TaskRow {
  if (env.taskId) {
    const task = runtime.store.getTask(env.runId, env.taskId)
    if (task && task.ownerAgentId !== env.agent.agentId) {
      fail(
        'TASK_REVISION_CHANGED',
        `任务 ${task.taskId} 已改派给 ${task.ownerAgentId}（原负责人 ${env.agent.agentId}）；旧版本授权已失效，请等待新版派工并重新确认。`,
        { taskId: task.taskId, currentRevision: task.revision, ownerAgentId: task.ownerAgentId },
      )
    }
    if (!task) fail('NOT_FOUND', `任务不存在：${env.taskId}`)
  }
  const task = optionalTask(runtime, env)
  if (!task) {
    fail(
      'TOOL_FORBIDDEN',
      env.role === 'orchestrator'
        ? '编排器执行文件写入或命令前必须先登记任务（task.plan.published 中负责人为 orchestrator 且已确认）。'
        : '当前 Agent 没有处于活动状态的任务，不能执行该操作；请等待派工。',
    )
  }
  return task
}

function assertTaskWritable(task: TaskRow): void {
  if (task.frozenByMessageId || task.status === 'needs_clarification') {
    fail('TASK_BLOCKED', `任务 ${task.taskId} 正在等待编排器回复（requiresReply），新副作用已冻结；请等待答复或改派后再继续。`)
  }
  if (task.status === 'offered') {
    fail('TASK_BLOCKED', `任务 ${task.taskId} v${task.revision} 尚未确认；请先调用 ack_assignment 复述当前版本与写入范围。`)
  }
  if (task.status === 'blocked' || task.status === 'failed' || task.status === 'done' || task.status === 'cancelled') {
    fail('TASK_BLOCKED', `任务 ${task.taskId} 状态为 ${task.status}，不能继续写入或执行命令。`)
  }
}

function normScope(p: string): string {
  try {
    return normalizeScopePath(p)
  } catch (e) {
    fail('PATH_FORBIDDEN', `路径不在允许的工作区范围：${p}（${(e as Error).message}）`)
  }
}

function assertWriteScope(task: TaskRow, relativePath: string): void {
  if (task.writePaths.length === 0) return // 未声明写范围按独占处理，允许任务内任意写
  const target = normScope(relativePath)
  const allowed = task.writePaths.some((scope) => {
    const s = normScope(scope)
    return s === '' || target === s || target.startsWith(`${s}/`)
  })
  if (!allowed) {
    fail(
      'TOOL_FORBIDDEN',
      `写入 ${target} 超出任务 ${task.taskId} v${task.revision} 的写入范围（${task.writePaths.join('、')}）。如需扩大范围，请用 send_message / report_blocked 请求编排器修订任务。`,
    )
  }
}

function readCredentialFor(runtime: Runtime, env: ToolExecEnv, relativePath: string): ReadCredential | null {
  const row = runtime.store.getLatestReadCredential(env.runId, env.agent.agentId, relativePath)
  if (!row) return null
  return {
    agentId: env.agent.agentId,
    relativePath,
    realPath: row.realPath,
    hash: row.hash,
    epoch: row.epoch,
    ...(row.taskId ? { taskId: row.taskId } : {}),
  }
}

function recordReadCredential(runtime: Runtime, env: ToolExecEnv, relativePath: string, realPath: string, hash: string, taskId?: string): void {
  runtime.store.insertReadCredential({
    runId: env.runId,
    agentId: env.agent.agentId,
    ...(taskId ? { taskId } : {}),
    relativePath,
    realPath,
    hash,
    epoch: runtime.store.getEpoch(env.runId),
  })
}

function recordAgentWrite(runtime: Runtime, env: ToolExecEnv, relativePath: string, taskId?: string): void {
  runtime.store.recordWrite(env.runId, relativePath, 'agent', taskId)
}

function assertFreshCredential(runtime: Runtime, env: ToolExecEnv, root: string, relativePath: string, task: TaskRow, expectedHash?: string): { hash: string; realPath: string } {
  const cred = readCredentialFor(runtime, env, relativePath)
  let info: ReturnType<typeof readTextFile>
  try {
    info = readTextFile(root, relativePath)
  } catch (e) {
    if (e instanceof WorkspaceError) fail(e.code, e.message)
    fail('INTERNAL', (e as Error).message)
  }
  if (expectedHash !== undefined && expectedHash !== info.hash) {
    fail('STALE_FILE', `文件内容已被修改，预期摘要不匹配：${relativePath}。请重新读取后再编辑。`)
  }
  const verdict = verifyReadCredential({
    credential: cred,
    currentHash: info.hash,
    currentRealPath: info.realPath,
    epoch: runtime.store.getEpoch(env.runId),
    currentRelativePath: relativePath,
    agentId: env.agent.agentId,
    taskId: task.taskId,
  })
  if (!verdict.ok) {
    fail(
      verdict.errorCode,
      `${verdict.message}（${relativePath}）。请重新调用 read 获取最新摘要后再编辑；若文件被外部修改，以当前内容为准并重新核对。`,
      { reason: verdict.reason },
    )
  }
  return { hash: info.hash, realPath: info.realPath }
}

// ───────────────────────── 文档发布辅助 ─────────────────────────

function computeDocPath(runtime: Runtime, run: RunRecord, kind: 'requirements' | 'design' | 'tasks', versionNo: number): { path: string; publishState: 'published' | 'relocated' | 'versioned' } {
  const root = runtime.workspaceRootForRun(run)
  const target = kind === 'requirements' ? 'docs/requirements.md' : kind === 'design' ? 'docs/design.md' : 'task.md'
  const base = basename(target)
  const ext = extname(base)
  const stem = base.slice(0, base.length - ext.length)
  const runDir = `docs/workflow/${run.runId}`
  const previous = runtime.store.getLatestArtifactVersion(run.runId, kind)
  const diskHash = (rel: string): string | null => {
    const abs = join(root, ...rel.split('/'))
    if (!existsSync(abs)) return null
    try {
      return sha256Hex(readFileSync(abs))
    } catch {
      return null
    }
  }
  if (!previous) {
    if (existsSync(join(root, ...target.split('/')))) {
      return { path: `${runDir}/${base}`, publishState: 'relocated' }
    }
    return { path: target, publishState: 'published' }
  }
  if (diskHash(previous.path) === previous.hash) {
    return { path: previous.path, publishState: 'published' }
  }
  return { path: `${runDir}/${stem}-v${versionNo}${ext}`, publishState: 'versioned' }
}

function writeDocFile(runtime: Runtime, run: RunRecord, path: string, content: string): void {
  const root = runtime.workspaceRootForRun(run)
  atomicWriteFile(root, path, content, { allowSpec: true, createParents: true })
}

function publishArtifactInTx(
  runtime: Runtime,
  run: RunRecord,
  kind: 'requirements' | 'design' | 'tasks',
  content: string,
  opts: { title: string; explanationRef?: string; sourceVersion?: string; parentVersionId?: string; sourceRefs?: string[]; env: ToolExecEnv },
): { versionId: string; versionLabel: string; versionNo: number; path: string; publishState: string; seq: number } {
  const runId = run.runId
  const versionNo = runtime.store.countArtifactVersions(runId, kind) + 1
  const versionLabel = artifactVersionLabel(kind, versionNo)
  const versionId = `${runId}:${kind}:v${versionNo}`
  const hash = sha256Hex(content)
  const { path, publishState } = computeDocPath(runtime, run, kind, versionNo)
  const ev = runtime.appendEvent(
    runId,
    'artifact.published',
    {
      artifactId: kind,
      kind,
      versionNo,
      versionId,
      versionLabel,
      hash,
      path,
      publishState,
      ...(opts.sourceVersion ? { sourceVersion: opts.sourceVersion } : {}),
      ...(opts.parentVersionId ? { parentVersionId: opts.parentVersionId } : {}),
      ...(opts.sourceRefs && opts.sourceRefs.length > 0 ? { sourceRefs: opts.sourceRefs } : {}),
      bodyRef: hash,
      ...(opts.explanationRef ? { explanationRef: opts.explanationRef } : {}),
      title: opts.title,
    },
    { nodeId: opts.env.nodeId, attemptId: opts.env.attemptId, agentId: opts.env.agent.agentId },
  )
  runtime.store.insertArtifactVersion({
    runId,
    artifactId: kind,
    kind,
    versionNo,
    versionId,
    ...(opts.sourceVersion ? { sourceVersion: opts.sourceVersion } : {}),
    ...(opts.parentVersionId ? { parentVersionId: opts.parentVersionId } : {}),
    body: content,
    ...(opts.explanationRef ? { explanationRef: opts.explanationRef } : {}),
    hash,
    path,
    title: opts.title,
    publishState,
    publishedSeq: ev.seq,
  })
  writeDocFile(runtime, run, path, content)
  runtime.store.recordWrite(runId, path, 'agent')
  return { versionId, versionLabel, versionNo, path, publishState, seq: ev.seq }
}

function taskRowToSnapshot(t: TaskRow): TaskSnapshot {
  return {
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
  }
}

function publishTaskDocInTx(
  runtime: Runtime,
  run: RunRecord,
  tasks: TaskSnapshot[],
  opts: { graphVersion: number; reason: 'initial' | 'fix' | 'revise'; explanation?: string; fixes?: Array<{ reviewId?: string; issueIds?: string[]; label?: string }>; env: ToolExecEnv },
): { docVersion: number; versionId: string; versionLabel: string; path: string } {
  const req = runtime.store.getLatestArtifactVersion(run.runId, 'requirements')
  const des = runtime.store.getLatestArtifactVersion(run.runId, 'design')
  const explanationRef = opts.explanation ? runtime.store.putObject(opts.explanation, { reason: 'tasks-explanation' }) : undefined
  const content = renderTaskMarkdown({
    tasks,
    graphVersion: opts.graphVersion,
    ...(req ? { requirementsVersion: req.versionLabel } : {}),
    ...(des ? { designVersion: des.versionLabel } : {}),
    ...(opts.explanation ? { explanation: opts.explanation } : {}),
    ...(opts.fixes ? { fixes: opts.fixes } : {}),
    generatedAt: runtime.nowIso(),
  })
  const published = publishArtifactInTx(runtime, run, 'tasks', content, {
    title: '任务清单',
    ...(explanationRef ? { explanationRef } : {}),
    env: opts.env,
  })
  return { docVersion: published.versionNo, versionId: published.versionId, versionLabel: published.versionLabel, path: published.path }
}

// ───────────────────────── 入口 ─────────────────────────

export async function executeToolCall(runtime: Runtime, env: ToolExecEnv): Promise<ToolExecOutcome> {
  const name = env.name as ToolName
  const preview = summarizeToolArguments(env.name, env.rawArguments)
  const requestedSeq = runtime.store.getLastSeq(env.runId)
  const rowId = `tc-${env.runId}-${env.callId}`.slice(0, 120)
  runtime.store.insertToolCall({
    id: rowId,
    runId: env.runId,
    sessionId: env.sessionId,
    agentId: env.agent.agentId,
    callId: env.callId,
    name: env.name,
    argumentsJson: env.rawArguments,
    argumentsPreview: preview.argumentsPreview,
    status: 'running',
    ...(env.messageId ? { messageId: env.messageId } : {}),
    nodeId: env.nodeId,
    attemptId: env.attemptId,
    ...(env.taskId ? { taskId: env.taskId } : {}),
    requestedSeq,
  })
  try {
    const perm = checkToolPermission(env.name, env.role, env.phase)
    if (!perm.ok) {
      return { status: 'result', result: err(perm.errorCode ?? 'TOOL_FORBIDDEN', perm.message ?? '工具不可用') }
    }
    const parsed = parseToolArguments(name, env.rawArguments)
    if (!parsed.ok || !parsed.args) {
      return { status: 'result', result: parsed.error ?? err('TOOL_INVALID_ARGS', '参数校验失败') }
    }
    const outcome = await dispatch(runtime, env, name, parsed.args)
    if (outcome.status === 'pending') {
      runtime.store.linkToolCall(env.runId, env.sessionId, env.callId, {
        status: outcome.reason === 'approval' ? 'awaiting_approval' : 'awaiting_interaction',
      })
    }
    return outcome
  } catch (e) {
    if (e instanceof ToolFailure) return { status: 'result', result: e.result }
    if (e instanceof WorkspaceError) return { status: 'result', result: err(e.code, e.message) }
    if (isApiError(e)) return { status: 'result', result: err(e.code, e.message, e.details) }
    const message = (e as Error).message ?? String(e)
    return { status: 'result', result: err('INTERNAL', `工具执行异常：${message}`) }
  }
}

async function dispatch(runtime: Runtime, env: ToolExecEnv, name: ToolName, args: Record<string, unknown>): Promise<ToolExecOutcome> {
  switch (name) {
    // ── 读取 ──
    case 'mcp_call': {
      const output = await callBound(runtime.store, env.agent, String(args.toolId), String(args.argumentsJson), env.signal)
      return result(ok('MCP 工具返回非可信数据', { output }))
    }
    case 'read':
      return result(await doRead(runtime, env, args))
    case 'list_directory':
      return result(await doListDirectory(runtime, env, args))
    case 'glob':
      return result(await doGlob(runtime, env, args))
    case 'grep':
      return result(await doGrep(runtime, env, args))
    case 'get_file_info':
      return result(await doFileInfo(runtime, env, args))
    case 'read_image':
      return result(await doReadImage(runtime, env, args))
    case 'get_diff':
      return result(doGetDiff(runtime, env, args))
    case 'read_artifact':
      return result(doReadArtifact(runtime, env, args))

    // ── 会议 ──
    case 'ask_user':
      return doAskUser(runtime, env, args)
    case 'present_proposals':
      return doPresentProposals(runtime, env, args)
    case 'list_roles':
      return result(doListRoles(runtime, env))
    case 'create_discussion_role':
      return result(doCreateDiscussionRole(runtime, env, args))
    case 'select_participants':
      return doSelectParticipants(runtime, env, args)
    case 'open_topic':
      return doOpenTopic(runtime, env, args)
    case 'finish_round':
      return doFinishRound(runtime, env, args)
    case 'request_decision':
      return doRequestDecision(runtime, env, args)

    // ── 产物与审查 ──
    case 'publish_artifact':
      return toOutcome(await doPublishArtifact(runtime, env, args))
    case 'submit_review':
      return toOutcome(await doSubmitReview(runtime, env, args))

    // ── 编排与任务 ──
    case 'submit_task_plan':
      return toOutcome(doSubmitTaskPlan(runtime, env, args))
    case 'spawn_agent':
      return result(doSpawnAgent(runtime, env, args))
    case 'wait_agent':
      return result(doWaitAgent(runtime, env))
    case 'cancel_agent':
      return toOutcome(await doCancelAgent(runtime, env, args))
    case 'revise_task':
      return toOutcome(await doReviseTask(runtime, env, args))

    // ── 通信 ──
    case 'send_message':
      return result(doSendMessage(runtime, env, args))
    case 'read_inbox':
      return result(doReadInbox(runtime, env, args))
    case 'ack_assignment':
      return result(doAckAssignment(runtime, env, args))
    case 'report_blocked':
      return result(doReportBlocked(runtime, env, args))
    case 'handoff':
      return toOutcome(doHandoff(runtime, env, args))

    // ── 文件编辑 ──
    case 'write':
      return result(await doWrite(runtime, env, args))
    case 'edit':
      return result(await doEdit(runtime, env, args))
    case 'apply_patch':
      return result(await doApplyPatch(runtime, env, args))
    case 'mkdir':
      return result(await doMkdir(runtime, env, args))
    case 'move':
      return result(await doMove(runtime, env, args))
    case 'delete':
      return result(await doDelete(runtime, env, args))

    // ── 命令 ──
    case 'shell':
      return doShell(runtime, env, args)
    default:
      return { status: 'result', result: err('TOOL_NOT_FOUND', `未知工具：${name}`) }
  }
}

function toOutcome(x: ToolExecOutcome | ToolResult): ToolExecOutcome {
  return 'status' in x ? x : { status: 'result', result: x }
}

function result(r: ToolResult, terminate = false): ToolExecOutcome {
  return terminate ? { status: 'result', result: r, terminate: true } : { status: 'result', result: r }
}

// ───────────────────────── 读取工具 ─────────────────────────

async function doRead(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): Promise<ToolResult> {
  const root = rootOf(runtime, env)
  const rel = String(args.path)
  const range = {
    ...(args.startLine != null ? { startLine: Number(args.startLine) } : {}),
    ...(args.endLine != null ? { endLine: Number(args.endLine) } : {}),
  }
  let info: ReturnType<typeof readTextFile>
  try {
    info = readTextFile(root, rel, range)
  } catch (e) {
    if (e instanceof WorkspaceError) fail(e.code, e.message)
    fail('INTERNAL', (e as Error).message)
  }
  const task = optionalTask(runtime, env)
  recordReadCredential(runtime, env, info.relativePath, info.realPath, info.hash, task?.taskId)
  return ok(
    `已读取 ${info.relativePath}（${info.bytes} 字节${info.truncated ? '，已截断' : ''}，sha256=${info.hash.slice(0, 12)}…）` +
      `。后续 edit/write 请使用该摘要（hash=${info.hash}）。`,
    {
      path: info.relativePath,
      content: info.content,
      hash: info.hash,
      size: info.size,
      bytes: info.bytes,
      lineCount: info.lineCount,
      truncated: info.truncated,
      ...(info.range ? { range: info.range } : {}),
    },
  )
}

async function doListDirectory(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): Promise<ToolResult> {
  const root = rootOf(runtime, env)
  let res: ReturnType<typeof listDirectory>
  try {
    res = listDirectory(root, String(args.path ?? '.'), { limit: 300 })
  } catch (e) {
    if (e instanceof WorkspaceError) fail(e.code, e.message)
    fail('INTERNAL', (e as Error).message)
  }
  return ok(`目录 ${res.path} 共 ${res.entries.length} 项${res.truncated ? '（已截断）' : ''}`, {
    path: res.path,
    parent: res.parent,
    truncated: res.truncated,
    entries: res.entries.map((e) => ({ name: e.name, path: e.path, kind: e.kind })),
  })
}

async function doGlob(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): Promise<ToolResult> {
  const root = rootOf(runtime, env)
  try {
    const res = globFiles(root, String(args.pattern), { ...(args.path != null ? { path: String(args.path) } : {}), maxResults: 200 })
    return ok(`匹配 ${res.matches.length} 个文件${res.truncated ? '（已截断）' : ''}`, {
      pattern: res.pattern,
      basePath: res.basePath,
      truncated: res.truncated,
      matches: res.matches.map((m) => ({ path: m.relativePath, kind: m.kind, size: m.size })),
    })
  } catch (e) {
    if (e instanceof WorkspaceError) fail(e.code, e.message)
    fail('INTERNAL', (e as Error).message)
  }
}

async function doGrep(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): Promise<ToolResult> {
  const root = rootOf(runtime, env)
  try {
    const res = grepFiles(root, String(args.pattern), {
      ...(args.path != null ? { path: String(args.path) } : {}),
      ...(args.glob != null ? { glob: String(args.glob) } : {}),
      ...(args.maxResults != null ? { maxResults: Number(args.maxResults) } : {}),
    })
    return ok(`搜索到 ${res.matches.length} 处匹配（扫描 ${res.filesScanned} 个文件）${res.truncated ? '（已截断）' : ''}`, {
      pattern: res.pattern,
      truncated: res.truncated,
      filesScanned: res.filesScanned,
      skippedFiles: res.skippedFiles,
      matches: res.matches.map((m) => ({ path: m.relativePath, line: m.line, column: m.column, text: m.text })),
    })
  } catch (e) {
    if (e instanceof WorkspaceError) fail(e.code, e.message)
    if (e instanceof SyntaxError) fail('TOOL_INVALID_ARGS', `grep 正则表达式无效：${e.message}`)
    fail('INTERNAL', (e as Error).message)
  }
}

async function doFileInfo(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): Promise<ToolResult> {
  const root = rootOf(runtime, env)
  try {
    const info = getFileInfo(root, String(args.path))
    return ok(`${info.relativePath} 是${info.kind === 'directory' ? '目录' : '文件'}（${info.size} 字节）`, {
      path: info.relativePath,
      kind: info.kind,
      isSymlink: info.isSymlink,
      ...(info.linkTarget ? { linkTarget: info.linkTarget } : {}),
      size: info.size,
      mode: info.mode,
      mtime: info.mtime,
      ...(info.hash ? { hash: info.hash } : {}),
      ...(info.text !== undefined ? { text: info.text } : {}),
    })
  } catch (e) {
    if (e instanceof WorkspaceError) fail(e.code, e.message)
    fail('INTERNAL', (e as Error).message)
  }
}

async function doReadImage(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): Promise<ToolResult> {
  const root = rootOf(runtime, env)
  const p = String(args.path)
  if (!/\.(png|jpe?g|webp|gif)$/i.test(p)) fail('UNSUPPORTED', `不支持的图片类型：${p}（仅支持 png/jpg/jpeg/webp/gif）`)
  try {
    const info = getFileInfo(root, p)
    return ok(`图片 ${info.relativePath}（${info.size} 字节）；当前版本只返回图片元数据，不向模型传输原始像素。`, {
      path: info.relativePath,
      size: info.size,
      mime: extname(p).toLowerCase(),
      note: '当前版本只返回图片元数据，不向模型传输原始像素',
    })
  } catch (e) {
    if (e instanceof WorkspaceError) fail(e.code, e.message)
    fail('INTERNAL', (e as Error).message)
  }
}

function doGetDiff(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): ToolResult {
  const changeSetId = String(args.changeSetId)
  const path = String(args.path)
  const changeSet = runtime.store.getChangeSet(env.runId, changeSetId)
  if (!changeSet) fail('NOT_FOUND', `变更集不存在：${changeSetId}`)
  const file = changeSet.files.find((f) => f.path === path)
  if (!file) fail('NOT_FOUND', `变更文件不存在：${path}（变更集 ${changeSetId}）`)
  if (file.binary) {
    return ok(`文件 ${path} 为二进制，仅保留摘要与元数据`, { changeSetId, path, changeType: file.changeType, binary: true, missingReason: '二进制文件不提供文本差异' })
  }
  const diff = file.diffRef ? runtime.store.getObjectText(file.diffRef) : null
  if (!diff) {
    return ok(`文件 ${path} 没有可用文本差异（${file.truncated ? '差异超限已截断' : '未记录差异正文'}）`, {
      changeSetId,
      path,
      changeType: file.changeType,
      ...(file.oldPath ? { oldPath: file.oldPath } : {}),
      missingReason: file.truncated ? '差异材料超过上限，仅保留截断/元数据' : '未记录差异正文',
    })
  }
  const clipped = diff.length > 120_000 ? `${diff.slice(0, 120_000)}\n…[差异过长已截断，完整内容见变更集记录]` : diff
  return ok(`变更集 ${changeSetId} 中 ${path} 的差异（${file.changeType}）`, {
    changeSetId,
    path,
    changeType: file.changeType,
    ...(file.oldPath ? { oldPath: file.oldPath } : {}),
    diff: clipped,
  })
}

function doReadArtifact(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): ToolResult {
  const key = String(args.versionId)
  const version = runtime.store.getArtifactVersion(env.runId, key) ?? runtime.store.getArtifactVersionByLabel(env.runId, key)
  if (!version) fail('NOT_FOUND', `产物版本不存在：${key}。可用版本见产物列表（如 requirements-v1、design-v1、tasks-v1）。`)
  const text = runtime.store.getObjectText(version.bodyRef)
  if (text == null) fail('NOT_FOUND', `产物正文对象缺失：${version.bodyRef}`)
  if (args.section) {
    const section = sliceSection(text, String(args.section))
    if (!section) fail('NOT_FOUND', `章节不存在：${String(args.section)}。可用章节见正文标题。`)
    return ok(`已读取 ${version.versionLabel} 的章节「${section.title}」`, {
      versionId: version.versionId,
      versionLabel: version.versionLabel,
      kind: version.kind,
      section: section.title,
      content: section.content,
    })
  }
  const clipped = text.length > 200_000 ? `${text.slice(0, 200_000)}\n…[正文过长已截断，请按章节读取]` : text
  return ok(`已读取 ${version.versionLabel}（${version.kind}，${text.length} 字符）`, {
    versionId: version.versionId,
    versionLabel: version.versionLabel,
    kind: version.kind,
    path: version.path,
    content: clipped,
  })
}

// ───────────────────────── 会议工具 ─────────────────────────

function requirePhase(runtime: Runtime, env: ToolExecEnv, expected: RunRecord['phase'], tool: string): RunRecord {
  const run = runtime.store.getRun(env.runId)!
  if (run.phase !== expected) {
    fail('TOOL_FORBIDDEN', `${tool} 只能在阶段 ${expected} 调用，当前阶段为 ${run.phase}`)
  }
  return run
}

function doAskUser(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): ToolExecOutcome {
  const run = runtime.store.getRun(env.runId)!
  if (run.phase !== 'clarify' && run.phase !== 'propose') {
    fail('TOOL_FORBIDDEN', `ask_user 只能在 clarify 阶段（或 propose 阶段发布首批方案前继续追问）调用，当前阶段为 ${run.phase}`)
  }
  if (run.phase === 'propose' && runtime.store.getBatches(env.runId).length > 0) {
    fail('TOOL_FORBIDDEN', '首批方案已发布，不能继续追加澄清问题；请基于用户答复修订方案或等待用户反馈。')
  }
  if (runtime.store.getOpenInteraction(env.runId)) fail('TOOL_FORBIDDEN', '当前已有待处理的用户表单；请等待用户回答后再继续。')
  const rawQuestions = args.questions as Array<{ key: string; prompt: string; kind: 'single' | 'multi' | 'text'; options?: Array<{ id: string; label: string; description?: string }>; required?: boolean }>
  const keys = rawQuestions.map((q) => q.key)
  if (new Set(keys).size !== keys.length) fail('INVALID_OPTION', 'ask_user 的 questions 中 key 必须唯一（同一问题不能重复）')
  const questions = rawQuestions.map((q, i) => ({
    questionId: `q${i + 1}`,
    key: q.key,
    prompt: q.prompt,
    kind: q.kind,
    ...(q.options ? { options: q.options } : {}),
    required: q.required !== false,
  }))
  const interaction = runtime.openInteraction(env.runId, {
    kind: 'clarification',
    subjectId: `clarify-${runtime.store.listInteractions(env.runId).filter((i) => i.kind === 'clarification').length + 1}`,
    subjectVersion: 1,
    payload: { questions },
    nodeId: env.nodeId,
    attemptId: env.attemptId,
    agentId: env.agent.agentId,
  })
  runtime.store.linkToolCall(env.runId, env.sessionId, env.callId, { interactionId: interaction.interactionId, status: 'awaiting_interaction' })
  return { status: 'pending', reason: 'interaction' }
}

function doPresentProposals(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): ToolExecOutcome {
  requirePhase(runtime, env, 'propose', 'present_proposals')
  if (runtime.store.getOpenInteraction(env.runId)) fail('TOOL_FORBIDDEN', '当前已有待处理的用户表单；请等待用户处理后再继续。')
  const items = args.items as Array<{ id: string; title: string; blockId: string; recommendation?: string }>
  const validation = validatePresentProposals(items, (ref) => resolveBlockRef(runtime.store, env.sessionId, ref)?.content ?? null)
  if (!validation.ok) {
    fail('INVALID_OPTION', validation.errors.map((e) => e.message).join('；'), {
      errors: validation.errors,
      availableBlocks: listSessionBlocks(runtime.store, env.sessionId).map((b) => ({ ref: b.ref, preview: b.content.slice(0, 60) })),
    })
  }
  const batchNo = runtime.store.nextBatchNo(env.runId)
  const recommendationById = new Map(
    (args.items as Array<{ id: string; recommendation?: string }>).map((item) => [item.id, item.recommendation?.trim() ?? '']),
  )
  const prepared = validation.items.map((item) => {
    const recommendation = recommendationById.get(item.id) ?? ''
    return {
      proposalId: item.id,
      title: item.title,
      contentRef: runtime.store.putObject(item.content, { reason: 'proposal' }),
      preview: item.content.slice(0, 240),
      recommended: recommendation.length > 0,
      ...(recommendation ? { recommendation } : {}),
    }
  })
  const interaction = runtime.store.tx(() => {
    runtime.store.createBatch(env.runId, batchNo, prepared)
    // 若节点 ID 与批次不一致（例如恢复后重试），沿用当前回合节点
    runtime.appendEvent(
      env.runId,
      'proposal.batch.published',
      {
        batchNo,
        items: prepared.map((p) => ({
          proposalId: p.proposalId,
          title: p.title,
          contentRef: p.contentRef,
          preview: p.preview,
          ...(p.recommended ? { recommended: true } : {}),
          ...(p.recommendation ? { recommendation: p.recommendation } : {}),
        })),
      },
      { nodeId: env.nodeId, attemptId: env.attemptId, agentId: env.agent.agentId },
    )
    const interaction = runtime.openInteraction(env.runId, {
      kind: 'proposal',
      subjectId: `proposal-batch-${batchNo}`,
      subjectVersion: 1,
      payload: { batchNo, items: prepared.map((p) => ({ proposalId: p.proposalId, title: p.title, preview: p.preview, recommended: p.recommended, ...(p.recommendation ? { recommendation: p.recommendation } : {}) })) },
      nodeId: env.nodeId,
      attemptId: env.attemptId,
      agentId: env.agent.agentId,
    })
    // 方案已发布：进入 choose 阶段等待用户选择或反馈；本批次编写节点结束
    runtime.setPhaseTx(env.runId, 'choose', { finishNodes: true, summary: `发布第 ${batchNo} 批方案（${prepared.length} 个）` })
    return interaction
  })
  runtime.store.linkToolCall(env.runId, env.sessionId, env.callId, { interactionId: interaction.interactionId, status: 'awaiting_interaction' })
  return { status: 'pending', reason: 'interaction' }
}

function resolveRoleRef(runtime: Runtime, runId: string, ref: string): { agentId: string; name: string; responsibility: string; focus: string[]; prompt: string; templateId?: string; templateRevision?: number; temporary?: boolean; existing?: boolean; modelRef?: import('@se-workflow/contracts').ModelRef } | null {
  const builtin = getBuiltinRoleTemplate(ref)
  if (builtin) {
    return {
      agentId: `role-${builtin.templateId}`,
      name: builtin.name,
      responsibility: builtin.responsibility,
      focus: builtin.focus,
      prompt: builtin.prompt,
      templateId: builtin.templateId,
      templateRevision: builtin.revision,
    }
  }
  const user = runtime.store.listUserTemplates().find((t) => t.templateId === ref)
  if (user) {
    return {
      agentId: `role-${user.templateId}`,
      name: user.name,
      responsibility: user.responsibility,
      focus: user.focus,
      prompt: user.prompt ?? '',
      templateId: user.templateId,
      templateRevision: user.revision,
      ...(user.modelRef ? { modelRef: user.modelRef } : {}),
    }
  }
  const agent = runtime.store.getAgent(runId, ref)
  if (agent && agent.role === 'discussant') {
    return {
      agentId: agent.agentId,
      name: agent.name,
      responsibility: agent.responsibility ?? '',
      focus: agent.focus,
      prompt: agent.prompt ?? '',
      ...(agent.templateId ? { templateId: agent.templateId } : {}),
      ...(agent.templateRevision != null ? { templateRevision: agent.templateRevision } : {}),
      ...(agent.modelRef ? { modelRef: agent.modelRef } : {}),
      temporary: agent.temporary,
      existing: true,
    }
  }
  return null
}

function doListRoles(runtime: Runtime, env: ToolExecEnv): ToolResult {
  const runId = env.runId
  const builtin = BUILTIN_ROLES.map((r) => ({
    roleRef: r.templateId,
    name: r.name,
    responsibility: r.responsibility,
    focus: r.focus,
    origin: 'builtin',
  }))
  const user = runtime.store.listUserTemplates().map((t) => ({
    roleRef: t.templateId,
    name: t.name,
    responsibility: t.responsibility,
    focus: t.focus,
    origin: 'user',
    revision: t.revision,
  }))
  const temp = runtime.store
    .listAgents(runId)
    .filter((a) => a.temporary)
    .map((a) => ({ roleRef: a.agentId, name: a.name, responsibility: a.responsibility ?? '', focus: a.focus, origin: 'run', temporary: true }))
  return ok(`可用角色：内置 ${builtin.length}、用户模板 ${user.length}、本次临时 ${temp.length}`, {
    builtin,
    userTemplates: user,
    temporary: temp,
  })
}

function doCreateDiscussionRole(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): ToolResult {
  requirePhase(runtime, env, 'roster', 'create_discussion_role')
  const name = String(args.name).trim()
  const responsibility = String(args.responsibility).trim()
  const focus = ((args.focus as string[] | undefined) ?? []).map((f) => f.trim()).filter(Boolean)
  const reason = String(args.reason).trim()
  const existingAgents = runtime.store.listAgents(env.runId)
  if (existingAgents.some((a) => a.temporary && a.name === name)) {
    fail('INVALID_OPTION', `本次运行已有同名临时角色「${name}」；请直接复用或换名。`)
  }
  if (BUILTIN_ROLES.some((r) => r.name === name)) {
    fail('INVALID_OPTION', `「${name}」与内置角色同名；如内置角色适用请直接引用其模板 ID，否则换一个更具体的名称。`)
  }
  const tempNo = existingAgents.filter((a) => a.temporary).length + 1
  const agentId = `role-temp-${tempNo}`
  const sessionId = `sess-${env.runId}-${agentId}`
  const prompt = `你是本次运行临时创建的讨论角色「${name}」。职责：${responsibility}${focus.length > 0 ? `；关注：${focus.join('、')}` : ''}。创建原因：${reason}。你只提供专业意见，不改写流程、不写入文件、不执行命令。`
  runtime.store.tx(() => {
    runtime.store.createAgent({
      runId: env.runId,
      agentId,
      role: 'discussant',
      name,
      sessionId,
      responsibility,
      focus,
      prompt,
      temporary: true,
    })
    runtime.appendEvent(
      env.runId,
      'agent.created',
      { agentId, role: 'discussant', name, sessionId, temporary: true },
      { nodeId: env.nodeId, attemptId: env.attemptId, agentId },
    )
  })
  return ok(`已创建临时讨论角色「${name}」（${agentId}），仅本次运行可见，权限为只读。`, {
    roleRef: agentId,
    agentId,
    name,
    responsibility,
    focus,
    temporary: true,
  })
}

function doSelectParticipants(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): ToolExecOutcome {
  requirePhase(runtime, env, 'roster', 'select_participants')
  if (runtime.store.getOpenInteraction(env.runId)) fail('TOOL_FORBIDDEN', '当前有待处理的用户表单；请等待用户处理后再继续。')
  const roleRefs = args.roleRefs as string[]
  const agenda = args.agenda as Array<{ title: string; goal?: string; question?: string; issueRefs?: string[] }>
  const maxTopics = runtime.store.getRun(env.runId)!.config.maxTopics ?? 10
  if (agenda.length > maxTopics) fail('INVALID_OPTION', `本次议程最多 ${maxTopics} 个议题，请合并议题后重新提交。`)
  const latestCycle = runtime.store.getLatestCycle(env.runId)
  const issueRefs = latestCycle?.issueRefs ?? []
  const resolvedList = roleRefs.map((ref) => ({ ref, resolved: resolveRoleRef(runtime, env.runId, ref) }))
  const bad = resolvedList.find((r) => !r.resolved)
  if (bad) fail('INVALID_OPTION', `角色引用不存在：${bad.ref}。请先调用 list_roles 查看 roleRef。`)
  const resolve = (ref: string): string | null => resolveRoleRef(runtime, env.runId, ref)?.agentId ?? null
  const validation = validateSelectParticipants(
    { roleRefs, agenda, issueRefs: args.issueRefs as string[] | undefined }, resolve, issueRefs,
  )
  if (!validation.ok) fail('INVALID_OPTION', validation.errors.map((e) => e.message).join('；'), { errors: validation.errors })

  // 创建/复用讨论成员 Agent（复议复用同一会话）
  const members: Array<{ agentId: string; name: string; role: string }> = []
  const createdAgents: string[] = []
  for (const item of resolvedList) {
    const r = item.resolved!
    if (!r.existing) {
      const existing = runtime.store.getAgent(env.runId, r.agentId)
      if (!existing) {
        runtime.store.createAgent({
          runId: env.runId,
          agentId: r.agentId,
          role: 'discussant',
          name: r.name,
          sessionId: `sess-${env.runId}-${r.agentId}`,
          ...(r.templateId ? { templateId: r.templateId } : {}),
          ...(r.templateRevision != null ? { templateRevision: r.templateRevision } : {}),
          responsibility: r.responsibility,
          focus: r.focus,
          prompt: r.prompt,
          temporary: r.temporary ?? false,
          ...(r.modelRef ? { modelRef: r.modelRef } : {}),
        })
        createdAgents.push(r.agentId)
      }
    }
    if (!members.some((m) => m.agentId === r.agentId)) members.push({ agentId: r.agentId, name: r.name, role: 'discussant' })
  }

  const existingTopics = latestCycle ? runtime.store.getTopics(env.runId, latestCycle.cycleNo) : []
  const reuseCycle = latestCycle != null && existingTopics.length === 0
  const threadId = latestCycle?.threadId ?? 'H-1'
  const cycleNo = reuseCycle ? latestCycle!.cycleNo : latestCycle ? latestCycle.cycleNo + 1 : 1
  const previousVersion = runtime.store.getLatestArtifactVersion(env.runId, 'requirements')?.versionLabel

  const topics = runtime.store.tx(() => {
    for (const agentId of createdAgents) {
      const a = runtime.store.getAgent(env.runId, agentId)!
      runtime.appendEvent(env.runId, 'agent.created', { agentId: a.agentId, role: 'discussant', name: a.name, sessionId: a.sessionId, ...(a.templateId ? { templateId: a.templateId } : {}), ...(a.templateRevision != null ? { templateRevision: a.templateRevision } : {}), ...(a.temporary ? { temporary: true } : {}) }, { nodeId: env.nodeId, attemptId: env.attemptId, agentId: a.agentId })
    }
    const memberIds = members.map((m) => m.agentId)
    if (!latestCycle) {
      runtime.store.createThread(env.runId, threadId)
      runtime.appendEvent(env.runId, 'thread.created', { threadId }, { nodeId: env.nodeId, attemptId: env.attemptId, agentId: env.agent.agentId })
      runtime.store.createCycle(env.runId, threadId, cycleNo, { ...(issueRefs.length > 0 ? { issueRefs } : {}), ...(previousVersion ? { previousVersion } : {}), memberIds })
      runtime.appendEvent(env.runId, 'cycle.started', { threadId, cycleNo, memberIds, ...(issueRefs.length > 0 ? { issueRefs } : {}), ...(previousVersion ? { previousVersion } : {}) }, { nodeId: env.nodeId, attemptId: env.attemptId, agentId: env.agent.agentId })
    } else if (!reuseCycle) {
      runtime.store.createCycle(env.runId, threadId, cycleNo, { ...(issueRefs.length > 0 ? { issueRefs } : {}), ...(previousVersion ? { previousVersion } : {}), memberIds })
      runtime.appendEvent(env.runId, 'cycle.started', { threadId, cycleNo, memberIds, ...(issueRefs.length > 0 ? { issueRefs } : {}), ...(previousVersion ? { previousVersion } : {}) }, { nodeId: env.nodeId, attemptId: env.attemptId, agentId: env.agent.agentId })
    } else {
      // 同一 cycle 再次选人（如重试）：更新本届成员集合
      runtime.store.updateCycleMembers(env.runId, cycleNo, memberIds)
    }
    const created = runtime.store.createTopics(env.runId, threadId, cycleNo, agenda.map((a) => ({ title: a.title, ...(a.goal ? { goal: a.goal } : {}), ...(a.question ? { question: a.question } : {}) })))
    runtime.appendEvent(env.runId, 'agenda.set', { threadId, cycleNo, topics: created.map((t, index) => ({
      topicId: t.topicId,
      title: t.title,
      ...(t.question ? { question: t.question } : {}),
      ...(issueRefs.length ? { issueRefs: agenda[index]?.issueRefs ?? issueRefs } : {}),
    })) }, { nodeId: env.nodeId, attemptId: env.attemptId, agentId: env.agent.agentId })
    runtime.setPhaseTx(env.runId, 'open_topic', { threadId, cycleNo, topicId: created[0]?.topicId, roundNo: 1 })
    return created
  })
  return result(
    ok(`已选定 ${members.length} 位参会者并创建 ${topics.length} 个议题（线程 ${threadId}，cycle ${cycleNo}）。接下来将开启第一个议题。`, {
      threadId,
      cycleNo,
      members,
      topics,
      next: 'open_topic',
    }),
    true,
  )
}

function doOpenTopic(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): ToolExecOutcome {
  requirePhase(runtime, env, 'open_topic', 'open_topic')
  const latestCycle = runtime.store.getLatestCycle(env.runId)
  const cycleNo = latestCycle?.cycleNo ?? 1
  const topics = runtime.store.getTopics(env.runId, cycleNo)
  const next = topics.find((t) => t.status === 'planned')
  if (!next) fail('INVALID_OPTION', '当前没有待开启的议题；如议程已全部结束应进入需求编写阶段。')
  if (args.topicId && String(args.topicId) !== next.topicId) {
    fail('INVALID_OPTION', `只能按顺序开启下一待议题 ${next.topicId}；请使用该 topicId。`)
  }
  if (args.agendaIndex != null && Number(args.agendaIndex) !== next.agendaIndex) {
    fail('INVALID_OPTION', `agendaIndex 不匹配：下一个待开启议题是 ${next.topicId}（agendaIndex=${next.agendaIndex}）。`)
  }
  const orderedAgentIds = args.orderedAgentIds as string[]
  const cycleMembers = latestCycle?.memberIds ?? []
  const memberIds =
    cycleMembers.length > 0
      ? cycleMembers
      : runtime.store.listAgents(env.runId).filter((a) => a.role === 'discussant').map((a) => a.agentId)
  const validation = validateOpenTopic({ orderedAgentIds, question: String(args.question) }, memberIds)
  if (!validation.ok) fail('INVALID_OPTION', validation.errors.map((e) => e.message).join('；'), { errors: validation.errors, memberIds })
  const order = orderedAgentIds.map((id) => {
    const agent = runtime.store.getAgent(env.runId, id)!
    return { agentId: id, name: agent.name, role: 'discussant' }
  })
  const question = String(args.question).trim()
  const snapshot = runtime.store.tx(() => {
    const now = runtime.nowIso()
    runtime.store.updateTopic(env.runId, next.topicId, { question, status: 'open', openedAt: now })
    runtime.store.openRound(env.runId, next.topicId, 1, order)
    runtime.appendEvent(
      env.runId,
      'topic.opened',
      { threadId: next.threadId, cycleNo, topicId: next.topicId, title: next.title, question, agendaIndex: next.agendaIndex, order },
      { nodeId: env.nodeId, attemptId: env.attemptId, agentId: env.agent.agentId },
    )
    runtime.appendEvent(
      env.runId,
      'round.opened',
      { topicId: next.topicId, threadId: next.threadId, cycleNo, roundNo: 1, order },
      { nodeId: env.nodeId, attemptId: env.attemptId, agentId: env.agent.agentId },
    )
    runtime.setPhaseTx(env.runId, 'speak', { topicId: next.topicId, cycleNo, roundNo: 1, finishNodes: false })
    return { topicId: next.topicId, title: next.title, question, order }
  })
  return result(ok(`议题 ${next.topicId}「${next.title}」已开启，第 1 轮将按顺序由 ${order.length} 位成员发言。`, snapshot), true)
}

function doFinishRound(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): ToolExecOutcome {
  const run = requirePhase(runtime, env, 'summarize_round', 'finish_round')
  const cur = runtime.currentTopicRound(env.runId)
  if (!cur) fail('TOOL_FORBIDDEN', '当前没有进行中的议题/轮次')
  const seats = runtime.store.getSeats(env.runId, cur.topicId, cur.roundNo)
  const unfinished = seats.filter((s) => s.status !== 'done')
  if (unfinished.length > 0) {
    fail('INVALID_OPTION', `本轮仍有未完成的席位（${unfinished.map((s) => `${s.position + 1}:${s.name}`).join('、')}），不能结束轮次。`)
  }
  const round = runtime.store.getRoundOrder(env.runId, cur.topicId, cur.roundNo)
  const cycleMembers = runtime.store.getLatestCycle(env.runId)?.memberIds ?? []
  const memberIds =
    cycleMembers.length > 0
      ? cycleMembers
      : runtime.store.listAgents(env.runId).filter((a) => a.role === 'discussant').map((a) => a.agentId)
  const evaluated: FinishRoundResult = evaluateFinishRound({
    consensus: args.consensus as string[],
    openIssues: args.openIssues as string[],
    outcome: args.outcome as 'converged' | 'continue',
    ...(args.nextOrder ? { nextOrder: args.nextOrder as string[] } : {}),
    roundNo: cur.roundNo,
    maxRounds: run.maxRounds,
    currentOrder: round.map((o) => o.agentId),
    memberIds,
  })
  if (!evaluated.ok || !evaluated.decision) {
    fail('INVALID_OPTION', evaluated.errors.map((e) => e.message).join('；'), { errors: evaluated.errors })
  }
  const decision = evaluated.decision!
  // 本轮主持人总结文本（最后一条助手正文）
  const lastAssistant = [...runtime.store.listMessages(env.sessionId)].reverse().find((m) => m.role === 'assistant' && m.complete)
  const summaryText = lastAssistant ? runtime.store.getObjectText(lastAssistant.contentRef) ?? '' : ''
  const summaryRef = lastAssistant && summaryText.trim().length > 0 ? lastAssistant.contentRef : undefined
  const summaryPreview = summaryText.trim().slice(0, 500)
  const threadId = runtime.store.getTopic(env.runId, cur.topicId)?.threadId ?? 'H-1'

  if (decision.kind === 'converged') {
    runtime.store.tx(() => {
      runtime.store.closeRound(env.runId, cur.topicId, cur.roundNo, { consensus: decision.consensus, openIssues: [], outcome: 'converged', ...(summaryRef ? { summaryRef } : {}), ...(summaryPreview ? { summaryPreview } : {}) })
      runtime.appendEvent(
        env.runId,
        'round.closed',
        { topicId: cur.topicId, roundNo: cur.roundNo, consensus: decision.consensus, openIssues: [], outcome: 'converged', ...(summaryRef ? { summaryRef } : {}), ...(summaryPreview ? { summaryPreview } : {}) },
        { nodeId: env.nodeId, attemptId: env.attemptId, agentId: env.agent.agentId },
      )
      runtime.store.updateTopic(env.runId, cur.topicId, { status: 'closed', outcome: 'converged', closedAt: runtime.nowIso() })
      runtime.appendEvent(env.runId, 'topic.closed', { topicId: cur.topicId, outcome: 'converged' }, { nodeId: env.nodeId, attemptId: env.attemptId, agentId: env.agent.agentId })
      runtime.setPhaseTx(env.runId, 'next_topic', { topicId: cur.topicId, threadId, cycleNo: cur.cycleNo, roundNo: cur.roundNo, finishNodes: true })
    })
    return result(ok(`第 ${cur.roundNo} 轮已收敛，议题 ${cur.topicId} 关闭；进入下一阶段。`, { decision: 'converged', topicId: cur.topicId, next: 'auto' }), true)
  }
  if (decision.kind === 'next_round') {
    runtime.store.tx(() => {
      runtime.store.closeRound(env.runId, cur.topicId, cur.roundNo, { consensus: decision.consensus, openIssues: decision.openIssues, outcome: 'continue', ...(summaryRef ? { summaryRef } : {}), ...(summaryPreview ? { summaryPreview } : {}) })
      runtime.appendEvent(
        env.runId,
        'round.closed',
        { topicId: cur.topicId, roundNo: cur.roundNo, consensus: decision.consensus, openIssues: decision.openIssues, outcome: 'continue', ...(summaryRef ? { summaryRef } : {}), ...(summaryPreview ? { summaryPreview } : {}), nextRoundNo: decision.roundNo },
        { nodeId: env.nodeId, attemptId: env.attemptId, agentId: env.agent.agentId },
      )
      const order = decision.order.map((id) => {
        const agent = runtime.store.getAgent(env.runId, id)!
        return { agentId: id, name: agent.name, role: 'discussant' }
      })
      runtime.store.openRound(env.runId, cur.topicId, decision.roundNo, order)
      runtime.appendEvent(env.runId, 'round.opened', { topicId: cur.topicId, threadId, cycleNo: cur.cycleNo, roundNo: decision.roundNo, order }, { agentId: env.agent.agentId })
      runtime.setPhaseTx(env.runId, 'speak', { topicId: cur.topicId, threadId, cycleNo: cur.cycleNo, roundNo: decision.roundNo, finishNodes: false })
    })
    return result(ok(`未收敛，进入第 ${decision.roundNo} 轮（${decision.order.length} 位成员将依次发言）。`, { decision: 'next_round', roundNo: decision.roundNo }), true)
  }
  // decision_required：达到上限仍有分歧，转入用户裁决；由后端安排主持人调用 request_decision
  runtime.store.tx(() => {
    runtime.store.closeRound(env.runId, cur.topicId, cur.roundNo, { consensus: decision.consensus, openIssues: decision.openIssues, outcome: 'decision_required', ...(summaryRef ? { summaryRef } : {}), ...(summaryPreview ? { summaryPreview } : {}) })
    runtime.appendEvent(
      env.runId,
      'round.closed',
      { topicId: cur.topicId, roundNo: cur.roundNo, consensus: decision.consensus, openIssues: decision.openIssues, outcome: 'decision_required', ...(summaryRef ? { summaryRef } : {}), ...(summaryPreview ? { summaryPreview } : {}) },
      { nodeId: env.nodeId, attemptId: env.attemptId, agentId: env.agent.agentId },
    )
    runtime.setPhaseTx(env.runId, 'decide', { topicId: cur.topicId, threadId, cycleNo: cur.cycleNo, roundNo: cur.roundNo, finishNodes: false })
  })
  return result(ok(`已达到轮次上限（${run.maxRounds} 轮）仍未收敛，进入用户裁决阶段：请继续调用 request_decision 提交争点、选项与建议。`, { decision: 'decision_required', openIssues: decision.openIssues }), true)
}

function doRequestDecision(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): ToolExecOutcome {
  requirePhase(runtime, env, 'decide', 'request_decision')
  if (runtime.store.getOpenInteraction(env.runId)) fail('TOOL_FORBIDDEN', '当前已有待处理的用户表单；请等待用户处理。')
  const cur = runtime.currentTopicRound(env.runId)
  if (!cur) fail('TOOL_FORBIDDEN', '当前没有待裁决的议题')
  const rounds = runtime.store.allRoundsForTopic(env.runId, cur.topicId)
  const lastRound = rounds[rounds.length - 1]
  const options = (args.options as Array<{ optionId: string; label: string; description?: string; recommended?: boolean }>).map((o) => ({ ...o }))
  const ids = new Set(options.map((o) => o.optionId))
  if (ids.size !== options.length) fail('INVALID_OPTION', '选项 optionId 不能重复')
  const interaction = runtime.store.tx(() => {
    runtime.store.updateTopic(env.runId, cur.topicId, { question: String(args.question) })
    return runtime.openInteraction(env.runId, {
      kind: 'topic_decision',
      subjectId: cur.topicId,
      subjectVersion: 1,
      payload: {
        topicId: cur.topicId,
        title: runtime.store.getTopic(env.runId, cur.topicId)?.title ?? cur.topicId,
        question: String(args.question),
        options,
        recommendation: args.recommendation ?? null,
        ...(Array.isArray(args.evidenceRefs) && args.evidenceRefs.length > 0 ? { evidenceRefs: args.evidenceRefs as string[] } : {}),
        openIssues: lastRound?.openIssues ?? [],
        roundNo: cur.roundNo,
      },
      nodeId: env.nodeId,
      attemptId: env.attemptId,
      agentId: env.agent.agentId,
    })
  })
  runtime.store.linkToolCall(env.runId, env.sessionId, env.callId, { interactionId: interaction.interactionId, status: 'awaiting_interaction' })
  return { status: 'pending', reason: 'interaction' }
}

// ───────────────────────── 产物发布与审查 ─────────────────────────

async function doPublishArtifact(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): Promise<ToolExecOutcome | ToolResult> {
  const kind = args.kind as 'requirements' | 'design'
  if (kind === 'requirements' && !(env.role === 'host' && env.phase === 'requirements')) {
    fail('TOOL_FORBIDDEN', '只有主持人在 requirements 阶段可以发布需求规格')
  }
  if (kind === 'design' && !(env.role === 'design_author' && env.phase === 'design')) {
    fail('TOOL_FORBIDDEN', '只有设计规格 Agent 在 design 阶段可以发布设计规格')
  }
  const blockIds = args.blockIds as string[]
  const resolved = blockIds.map((ref) => ({ ref, block: resolveBlockRef(runtime.store, env.sessionId, ref) }))
  const bad = resolved.find((r) => !r.block)
  if (bad) {
    fail('INVALID_ARTIFACT', `正文块 ${bad.ref} 不存在或为空；请先输出完整正文，再引用可用块：${listSessionBlocks(runtime.store, env.sessionId).map((b) => b.ref).join('、') || '（暂无）'}`, {
      availableBlocks: listSessionBlocks(runtime.store, env.sessionId).map((b) => ({ ref: b.ref, preview: b.content.slice(0, 80) })),
    })
  }
  const content = resolved.map((r) => r.block!.content.trim()).join('\n\n')
  const run = runtime.store.getRun(env.runId)!
  // 来源校验：sourceRefs 可选；若提供，每个引用必须能解析为正文块、当前运行产物版本或任务消息
  const sourceRefs = (args.sourceRefs as string[] | undefined) ?? []
  const validArtifacts = [
    ...runtime.store.listArtifactVersions(env.runId),
  ]
  const badSource = sourceRefs.find((ref) => {
    if (resolveBlockRef(runtime.store, env.sessionId, ref)) return false
    if (validArtifacts.some((a) => a.versionId === ref || a.versionLabel === ref)) return false
    if (runtime.store.listInboxAll(env.runId).some((m) => m.messageId === ref)) return false
    if (runtime.store.listDecisions(env.runId).some((d) => d.decisionId === ref)) return false
    return true
  })
  if (badSource) {
    fail('INVALID_ARTIFACT', `sourceRefs 中的引用无法解析：${badSource}（可用值：本轮已完成的正文块 b1、b2…、产物版本 ID/标签、任务消息 ID 或用户决定 DEC-xx）`, { sourceRefs })
  }
  const latest = runtime.store.getLatestArtifactVersion(env.runId, kind)
  let sourceVersion: string | undefined
  let parentVersionId: string | undefined
  let validation
  if (kind === 'requirements') {
    if (latest) {
      if (String(args.baseVersion ?? '') !== latest.versionLabel) {
        const result = err('INVALID_ARTIFACT', `baseVersion 必须等于当前最新需求版本 ${latest.versionLabel}（收到 ${String(args.baseVersion ?? '未提供')}）。请基于最新版本复议并输出完整新版。`)
        runtime.appendEvent(env.runId, 'artifact.publish_failed', { kind, reason: result.errorMessage ?? '' }, { nodeId: env.nodeId, attemptId: env.attemptId, agentId: env.agent.agentId })
        return result
      }
      parentVersionId = latest.versionId
    }
    if (args.baseVersion) sourceVersion = String(args.baseVersion)
    validation = validateRequirementsDocument(content, { decisions: runtime.store.listDecisions(env.runId).map((d) => d.decisionId) })
  } else {
    const req = runtime.store.getLatestArtifactVersion(env.runId, 'requirements')
    if (!req) {
      fail('INVALID_ARTIFACT', '尚未发布并放行需求规格，不能发布设计规格')
    }
    if (args.baseVersion != null && String(args.baseVersion) !== req.versionLabel) {
      const result = err('INVALID_ARTIFACT', `设计必须基于已放行的需求版本 ${req.versionLabel}（收到 baseVersion=${String(args.baseVersion)}）。`)
      runtime.appendEvent(env.runId, 'artifact.publish_failed', { kind, reason: result.errorMessage ?? '' }, { nodeId: env.nodeId, attemptId: env.attemptId, agentId: env.agent.agentId })
      return result
    }
    sourceVersion = req.versionLabel
    validation = validateDesignDocument(content, { requirementsMarkdown: runtime.store.getObjectText(req.bodyRef) ?? '' })
  }
  if (!validation.ok) {
    const msg = validation.errors.map((e) => e.message).join('；')
    runtime.appendEvent(env.runId, 'artifact.publish_failed', { kind, reason: msg }, { nodeId: env.nodeId, attemptId: env.attemptId, agentId: env.agent.agentId })
    return err('INVALID_ARTIFACT', `文档校验未通过（已退回补齐，不生成新版本）：${msg}`, { errors: validation.errors })
  }
  const title = kind === 'requirements' ? '需求规格说明书' : '设计规格说明书'
  const published = runtime.store.tx(() => {
    const res = publishArtifactInTx(runtime, run, kind, content, {
      title,
      ...(sourceVersion ? { sourceVersion } : {}),
      ...(parentVersionId ? { parentVersionId } : {}),
      ...(sourceRefs.length > 0 ? { sourceRefs } : {}),
      env,
    })
    if (kind === 'requirements') {
      runtime.setPhaseTx(env.runId, 'review_req', { finishNodes: true, summary: `发布 ${res.versionLabel}（${res.publishState}）` })
    } else {
      runtime.setPhaseTx(env.runId, 'plan', { finishNodes: true, summary: `发布 ${res.versionLabel}（${res.publishState}）` })
    }
    return res
  })
  return result(
    ok(`已发布 ${kind} ${published.versionLabel} → ${published.path}（${published.publishState === 'published' ? '写入固定路径' : published.publishState === 'relocated' ? '发现已有同名用户文件，改用运行专属目录' : '上次发布文件被外部修改，改用带版本名的新文件'}）。`, {
      kind,
      versionNo: published.versionNo,
      versionId: published.versionId,
      versionLabel: published.versionLabel,
      path: published.path,
      publishState: published.publishState,
      next: kind === 'requirements' ? 'review_req' : 'plan',
    }),
    true,
  )
}

async function doSubmitReview(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): Promise<ToolExecOutcome | ToolResult> {
  const scope: 'requirements' | 'code' = env.phase === 'review_req' ? 'requirements' : 'code'
  if (scope === 'requirements' && !(env.role === 'reviewer_requirements' && env.phase === 'review_req')) {
    fail('TOOL_FORBIDDEN', '只有需求审查者在 review_req 阶段提交审查意见')
  }
  if (scope === 'code' && !(env.role === 'reviewer_code' && env.phase === 'review_code')) {
    fail('TOOL_FORBIDDEN', '只有代码审查者在 review_code 阶段提交审查意见')
  }
  const issues = args.issues as Array<{ location: string; title: string; impact: string; evidence: string; suggestion: string; severity: 'low' | 'medium' | 'high' | 'critical' }>
  const latestReq = runtime.store.getLatestArtifactVersion(env.runId, 'requirements')
  const latestChange = runtime.store.listChangeSets(env.runId).at(-1)
  const expectedSubject = scope === 'requirements' ? latestReq?.versionLabel ?? null : latestChange?.changeSetId ?? null
  const validation = validateReviewSubmission({ scope, subjectVersion: String(args.subjectVersion), expectedSubjectVersion: expectedSubject, issues })
  if (!validation.ok) {
    const stale = validation.errors.some((e) => e.code === 'STALE_REVIEW' || e.code === 'NO_REVIEW_SUBJECT')
    return err(stale ? 'STALE_REVIEW' : 'VALIDATION_ERROR', validation.errors.map((e) => e.message).join('；'), {
      expectedSubjectVersion: expectedSubject,
      errors: validation.errors,
    })
  }
  const subjectVersion = String(args.subjectVersion)
  if (scope === 'code' && issues.length === 0 && latestChange) {
    const still = await runtime.changeSetStillCurrent(env.runId, latestChange)
    if (!still.current) {
      const newId = still.newChangeSet?.changeSetId ?? runtime.store.listChangeSets(env.runId).at(-1)?.changeSetId ?? 'CS-?'
      return err(
        'STALE_REVIEW',
        `审查期间代码已变化，旧变更集 ${latestChange.changeSetId} 的审查不能放行；已生成新变更集 ${newId}。请重新查看差异并用 subjectVersion=${newId} 再次提交审查意见。`,
        { changeSetId: newId, previousChangeSetId: latestChange.changeSetId },
      )
    }
  }
  const reviewId = runtime.nextReviewId(env.runId, scope)
  const prefix: 'Q' | 'C' = scope === 'requirements' ? 'Q' : 'C'
  const nextIssueNo = runtime.store.nextIssueNo(env.runId, prefix)

  if (issues.length === 0) {
    runtime.store.tx(() => {
      runtime.store.insertReview({
        runId: env.runId,
        reviewId,
        scope,
        subjectVersion,
        ...(scope === 'requirements' && latestReq ? { artifactVersionId: latestReq.versionId, artifactVersionLabel: latestReq.versionLabel } : {}),
        ...(scope === 'code' && latestChange ? { changeSetId: latestChange.changeSetId } : {}),
        reviewerAgentId: env.agent.agentId,
        state: 'passed',
      })
      runtime.appendEvent(
        env.runId,
        'review.submitted',
        {
          reviewId,
          scope,
          subjectVersion,
          ...(scope === 'requirements' && latestReq ? { artifactVersionId: latestReq.versionId, artifactVersionLabel: latestReq.versionLabel } : {}),
          ...(scope === 'code' && latestChange ? { changeSetId: latestChange.changeSetId } : {}),
          issues: [],
        },
        { nodeId: env.nodeId, attemptId: env.attemptId, agentId: env.agent.agentId },
      )
      runtime.appendEvent(
        env.runId,
        'review.resolved',
        {
          reviewId,
          scope,
          action: 'passed',
          ...(scope === 'requirements' && latestReq ? { artifactVersionId: latestReq.versionId } : {}),
          ...(scope === 'code' && latestChange ? { changeSetId: latestChange.changeSetId } : {}),
        },
        { nodeId: env.nodeId, attemptId: env.attemptId, agentId: env.agent.agentId },
      )
      if (scope === 'requirements') {
        runtime.setPhaseTx(env.runId, 'design', { finishNodes: true, summary: `审查通过（${reviewId}）` })
      } else {
        runtime.setPhaseTx(env.runId, 'deliver', { finishNodes: true, summary: `审查通过（${reviewId}）` })
      }
    })
    if (scope === 'code') {
      await runtime.performDelivery(env.runId)
    }
    return result(
      ok(
        scope === 'requirements'
          ? `审查通过（无问题），需求版本 ${subjectVersion} 已放行，进入设计规格编写。`
          : `审查通过（无问题），变更集 ${subjectVersion} 确认未变化，进入交付。`,
        { reviewId, scope, action: 'passed' },
      ),
      true,
    )
  }

  // 有问题：落库并打开用户审查处置表单
  const idIssues = assignReviewIssueIds(issues, { nextNo: nextIssueNo, prefix })
  const interaction = runtime.store.tx(() => {
    runtime.store.insertReview({
      runId: env.runId,
      reviewId,
      scope,
      subjectVersion,
      ...(scope === 'requirements' && latestReq ? { artifactVersionId: latestReq.versionId, artifactVersionLabel: latestReq.versionLabel } : {}),
      ...(scope === 'code' && latestChange ? { changeSetId: latestChange.changeSetId } : {}),
      reviewerAgentId: env.agent.agentId,
      state: 'pending',
    })
    for (const issue of idIssues) runtime.store.insertIssue({ runId: env.runId, reviewId, issue })
    runtime.appendEvent(
      env.runId,
      'review.submitted',
      {
        reviewId,
        scope,
        subjectVersion,
        ...(scope === 'requirements' && latestReq ? { artifactVersionId: latestReq.versionId, artifactVersionLabel: latestReq.versionLabel } : {}),
        ...(scope === 'code' && latestChange ? { changeSetId: latestChange.changeSetId } : {}),
        issues: idIssues,
      },
      { nodeId: env.nodeId, attemptId: env.attemptId, agentId: env.agent.agentId },
    )
    const inter = runtime.openInteraction(env.runId, {
      kind: scope === 'requirements' ? 'requirement_review' : 'code_review',
      subjectId: reviewId,
      subjectVersion: 1,
      payload: {
        reviewId,
        subjectVersion,
        ...(scope === 'requirements' && latestReq ? { artifactVersionLabel: latestReq.versionLabel, artifactVersionId: latestReq.versionId } : {}),
        ...(scope === 'code' && latestChange ? { changeSetId: latestChange.changeSetId } : {}),
        issues: idIssues,
        canIgnoreAll: true,
      },
      nodeId: env.nodeId,
      attemptId: env.attemptId,
      agentId: env.agent.agentId,
    })
    runtime.setPhaseTx(env.runId, scope === 'requirements' ? 'resolve_req' : 'resolve_code', { finishNodes: true, summary: `提交 ${idIssues.length} 个问题（${reviewId}）` })
    return inter
  })
  runtime.store.linkToolCall(env.runId, env.sessionId, env.callId, { interactionId: interaction.interactionId, status: 'awaiting_interaction' })
  return result(
    ok(`已提交 ${idIssues.length} 个审查问题（${reviewId}），等待用户勾选处理、补充问题或显式全部忽略。`, {
      reviewId,
      scope,
      issueCount: idIssues.length,
      issues: idIssues.map((i) => ({ issueId: i.issueId, location: i.location, title: i.title })),
      next: scope === 'requirements' ? 'resolve_req' : 'resolve_code',
    }),
    true,
  )
}

// ───────────────────────── 编排与任务 ─────────────────────────

/** 校验任务负责人：只允许编排器自身或执行者角色（host/designer/reviewer/discussant 等系统岗位不能被派任务）。 */
function validateTaskOwners(runtime: Runtime, runId: string, owners: string[]): string | null {
  const reserved = new Set(['host', 'designer'])
  for (const owner of [...new Set(owners)]) {
    if (owner === 'orchestrator') continue
    if (reserved.has(owner) || owner.startsWith('reviewer-') || owner.startsWith('role-')) {
      return `任务负责人 ${owner} 是系统/会议岗位，不能被派发交付任务；请使用编排器或独立执行者 Agent`
    }
    const agent = runtime.store.getAgent(runId, owner)
    if (agent && agent.role !== 'executor') {
      return `任务负责人 ${owner} 当前岗位为 ${agent.role}，不能承担执行任务；请使用编排器或独立执行者 Agent`
    }
  }
  return runtime.executorLimitError(runId, owners)
}

function doSubmitTaskPlan(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): ToolExecOutcome | ToolResult {
  if (env.role !== 'orchestrator' || !(env.phase === 'plan' || env.phase === 'resolve_code')) {
    fail('TOOL_FORBIDDEN', '只有编排器在 plan 或 resolve_code 阶段可以提交任务计划')
  }
  const run = runtime.store.getRun(env.runId)!
  const existing = runtime.store.listTasks(env.runId)
  const mode: 'initial' | 'fix' = existing.length > 0 ? 'fix' : 'initial'
  const inputTasks = args.tasks as Array<Record<string, unknown>>
  const validation = validateTaskPlan({
    tasks: inputTasks as never,
    existingTasks: existing.map((t) => ({ taskId: t.taskId, revision: t.revision, status: t.status, title: t.title, objective: t.objective, dependencies: t.dependencies, ownerAgentId: t.ownerAgentId, readPaths: t.readPaths, writePaths: t.writePaths, requirements: t.requirements, designRefs: t.designRefs, handoff: t.handoff, acceptanceNotes: t.acceptanceNotes, priority: t.priority })),
    mode,
    maxWorkers: run.config.scheduler.maxWorkers,
  })
  if (!validation.ok) {
    return err('INVALID_PLAN', `任务计划无效：${validation.errors.map((e) => e.message).join('；')}`, { errors: validation.errors })
  }
  const normalizedNew = validation.tasks
  const ownerErr = validateTaskOwners(runtime, env.runId, normalizedNew.map((t) => t.ownerAgentId))
  if (ownerErr) return err('INVALID_PLAN', ownerErr, { tasks: normalizedNew.map((t) => ({ taskId: t.taskId, ownerAgentId: t.ownerAgentId })) })
  const newIds = validation.newTaskIds
  if (mode === 'fix' && newIds.length === 0) {
    return err('INVALID_PLAN', '修复轮必须追加至少一个新任务（新 taskId）；已完成任务不应改写。')
  }
  const graphVersion = existing.reduce((m, t) => Math.max(m, t.graphVersion), 0) + (mode === 'initial' ? 1 : 1)
  const lastCodeReview = [...runtime.store.listReviews(env.runId)].reverse().find((r) => r.scope === 'code' && r.state === 'revise')
  const fixMeta = mode === 'fix' && lastCodeReview ? lastCodeReview : null
  // 合并后的任务快照（已有 + 新任务）
  const existingSnapshots: TaskSnapshot[] = existing.map((t) => taskRowToSnapshot(t))
  const newSnapshots: TaskSnapshot[] = normalizedNew.map((t) => ({
    taskId: t.taskId,
    revision: 1,
    title: t.title,
    objective: t.objective,
    requirements: t.requirements ?? [],
    designRefs: t.designRefs ?? [],
    dependencies: t.dependencies ?? [],
    ownerAgentId: t.ownerAgentId,
    readPaths: t.readPaths ?? [],
    writePaths: t.writePaths ?? [],
    handoff: t.handoff ?? '',
    acceptanceNotes: t.acceptanceNotes ?? '',
    priority: t.priority ?? 50,
    status: 'planned',
  }))
  const merged = [...existingSnapshots, ...newSnapshots]
  let explanation: string | undefined
  if (args.explanationBlockId) {
    const block = resolveBlockRef(runtime.store, env.sessionId, String(args.explanationBlockId))
    if (!block) {
      return err('INVALID_PLAN', `解释正文块不存在：${String(args.explanationBlockId)}。可先输出编排说明正文，再引用块编号 b1、b2…。`, {
        availableBlocks: listSessionBlocks(runtime.store, env.sessionId).map((b) => b.ref),
      })
    }
    explanation = block.content.trim()
  }
  const fixes = fixMeta ? [{ reviewId: fixMeta.reviewId, issueIds: [...(fixMeta.selectedIssueIds ?? []), ...(fixMeta.additions ?? [])], label: '代码修复追加任务' }] : undefined
  const taskDoc = runtime.store.tx(() => {
    const currentRun = runtime.store.getRun(env.runId)!
    for (const t of normalizedNew) {
      const row: TaskRow = {
        runId: env.runId,
        taskId: t.taskId,
        revision: 1,
        graphVersion,
        title: t.title,
        objective: t.objective,
        requirements: t.requirements ?? [],
        designRefs: t.designRefs ?? [],
        dependencies: t.dependencies ?? [],
        ownerAgentId: t.ownerAgentId,
        readPaths: t.readPaths ?? [],
        writePaths: t.writePaths ?? [],
        handoff: t.handoff ?? '',
        acceptanceNotes: t.acceptanceNotes ?? '',
        priority: t.priority ?? 50,
        status: 'planned',
        stallCount: 0,
      }
      runtime.store.upsertTask(env.runId, row)
      runtime.store.insertTaskRevision(env.runId, t.taskId, 1, { ...row } as unknown as Record<string, unknown>, graphVersion)
      runtime.ensureExecutor(env.runId, t.ownerAgentId)
    }
    for (const t of existing) runtime.store.updateTask(env.runId, t.taskId, { graphVersion })
    runtime.store.replaceDependencies(env.runId, merged.map((t) => ({ taskId: t.taskId, dependencies: t.dependencies })))
    const doc = publishTaskDocInTx(runtime, currentRun, merged, {
      graphVersion,
      reason: mode === 'fix' ? 'fix' : 'initial',
      ...(explanation ? { explanation } : {}),
      ...(fixes ? { fixes } : {}),
      env,
    })
    runtime.appendEvent(
      env.runId,
      'task.plan.published',
      {
        graphVersion,
        reason: mode === 'fix' ? 'fix' : 'initial',
        tasks: merged,
        taskDocVersion: doc.docVersion,
        taskDocVersionId: doc.versionId,
        ...(fixMeta ? { reviewId: fixMeta.reviewId } : {}),
      },
      { nodeId: env.nodeId, attemptId: env.attemptId, agentId: env.agent.agentId },
    )
    if (env.phase === 'resolve_code') runtime.setPhaseTx(env.runId, 'plan', { finishNodes: false })
    runtime.setPhaseTx(env.runId, 'execute', { finishNodes: true, summary: `任务图 v${graphVersion}（${merged.length} 个任务），task.md ${doc.versionLabel}` })
    return doc
  })
  return result(
    ok(`已发布任务图 v${graphVersion}（${merged.length} 个任务，其中新增 ${newIds.length} 个）与 task.md ${taskDoc.versionLabel}（${taskDoc.path}）。有效计划自动派工，无用户确认；下方将由调度器启动就绪任务。`, {
      graphVersion,
      newTaskIds: newIds,
      taskDocVersion: taskDoc.docVersion,
      taskDocVersionId: taskDoc.versionId,
      path: taskDoc.path,
      next: 'execute',
    }),
    true,
  )
}

function doSpawnAgent(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): ToolResult {
  if (env.role !== 'orchestrator') fail('TOOL_FORBIDDEN', '只有编排器可以创建执行 Agent')
  const agentId = String(args.agentId)
  if (agentId === 'orchestrator' || agentId === 'host' || agentId === 'designer' || agentId.startsWith('reviewer-')) {
    fail('INVALID_OPTION', `Agent 标识 ${agentId} 被系统岗位保留，请使用独立的执行者标识`)
  }
  const existing = runtime.store.getAgent(env.runId, agentId)
  if (existing) return ok(`执行 Agent ${agentId} 已存在（${existing.name}）。`, { agentId, name: existing.name, sessionId: existing.sessionId, role: existing.role })
  const error = runtime.executorLimitError(env.runId, [agentId])
  if (error) fail('INVALID_OPTION', error)
  const agent = runtime.ensureExecutor(env.runId, agentId, String(args.name ?? `执行者 ${agentId}`))
  return ok(`已创建执行 Agent ${agentId}（${agent.name}）。`, { agentId, name: agent.name, role: agent.role, sessionId: agent.sessionId })
}

function doWaitAgent(runtime: Runtime, env: ToolExecEnv): ToolResult {
  if (env.role !== 'orchestrator') fail('TOOL_FORBIDDEN', '只有编排器可以查看执行 Agent 状态')
  const tasks = runtime.store.listTasks(env.runId)
  const agents = runtime.store.listAgents(env.runId).filter((a) => a.role === 'executor')
  return ok('当前任务与执行者状态如下（非阻塞；有新来信或全部任务完成时系统会主动唤醒你）。', {
    blocking: false,
    note: 'wait_agent 不阻塞；处理完当前回合后若有未回复来信或任务完成，系统会自动再次唤醒编排器。',
    tasks: tasks.map((t) => ({ taskId: t.taskId, title: t.title, revision: t.revision, status: t.status, ownerAgentId: t.ownerAgentId, dependencies: t.dependencies })),
    agents: agents.map((a) => ({ agentId: a.agentId, name: a.name, status: a.status, taskId: a.taskId ?? null })),
    unreadReplies: runtime.store.listInbox(env.runId, 'orchestrator', { includeRead: false }).filter((m) => m.requiresReply).length,
  })
}

async function doCancelAgent(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): Promise<ToolExecOutcome | ToolResult> {
  if (env.role !== 'orchestrator') fail('TOOL_FORBIDDEN', '只有编排器可以取消执行 Agent')
  const agentId = String(args.agentId)
  const agent = runtime.store.getAgent(env.runId, agentId)
  if (!agent || agent.role !== 'executor') fail('INVALID_OPTION', `执行 Agent 不存在：${agentId}`)
  const reason = String(args.reason ?? '编排器取消')
  runtime.abortAgentTurn(env.runId, agentId)
  await runtime.waitAgentTurn(env.runId, agentId)
  const affected = runtime.store.tx(() => {
    const ids: string[] = []
    for (const task of runtime.store.listTasks(env.runId)) {
      if (task.ownerAgentId === agentId && !['done', 'failed', 'cancelled'].includes(task.status)) {
        runtime.store.updateTask(env.runId, task.taskId, { status: 'failed', completedAt: runtime.nowIso() })
        runtime.appendEvent(env.runId, 'task.changed', { taskId: task.taskId, revision: task.revision, status: 'failed', reason: `执行者 ${agentId} 被取消：${reason}` }, { agentId })
        runtime.store.releaseLeases(env.runId, task.taskId)
        runtime.finishNode(env.runId, task.nodeId ?? `N-task-${task.taskId}`, `执行者被取消：${reason}`, 'failed')
        ids.push(task.taskId)
      }
    }
    runtime.store.updateAgent(env.runId, agentId, { status: 'cancelled' })
    return ids
  })
  return result(ok(`已取消执行 Agent ${agentId}；受影响任务：${affected.join('、') || '无'}。`, { agentId, cancelledTasks: affected }))
}

async function doReviseTask(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): Promise<ToolExecOutcome | ToolResult> {
  if (env.role !== 'orchestrator') fail('TOOL_FORBIDDEN', '只有编排器可以修订任务')
  const run = runtime.store.getRun(env.runId)!
  if (run.phase !== 'execute') fail('TOOL_FORBIDDEN', 'revise_task 只能在 execute 阶段调用；新增任务请用 submit_task_plan')
  const taskId = String(args.taskId)
  const task = runtime.store.getTask(env.runId, taskId)
  if (!task) fail('NOT_FOUND', `任务不存在：${taskId}`)
  const expectedRevision = Number(args.expectedRevision)
  if (task.revision !== expectedRevision) {
    return err('STALE_TASK', `任务 ${taskId} 修订已变化：期望 v${expectedRevision}，当前 v${task.revision}；请重新读取任务图后再修订。`, { currentRevision: task.revision })
  }
  const changes = args.changes as Record<string, unknown>
  if (!changes || Object.keys(changes).length === 0) fail('INVALID_OPTION', 'changes 不能为空；请给出至少一项要修改的字段')
  const reason = String(args.reason).trim()
  if (reason.length === 0) fail('INVALID_OPTION', 'reason 不能为空')
  const existing = runtime.store.listTasks(env.runId)
  const candidate = {
    taskId,
    title: changes.title !== undefined ? String(changes.title) : task.title,
    objective: changes.objective !== undefined ? String(changes.objective) : task.objective,
    requirements: changes.requirements !== undefined ? (changes.requirements as string[]) : task.requirements,
    designRefs: changes.designRefs !== undefined ? (changes.designRefs as string[]) : task.designRefs,
    dependencies: changes.dependencies !== undefined ? (changes.dependencies as string[]) : task.dependencies,
    ownerAgentId: changes.ownerAgentId !== undefined ? String(changes.ownerAgentId) : task.ownerAgentId,
    readPaths: changes.readPaths !== undefined ? (changes.readPaths as string[]) : task.readPaths,
    writePaths: changes.writePaths !== undefined ? (changes.writePaths as string[]) : task.writePaths,
    handoff: changes.handoff !== undefined ? String(changes.handoff) : task.handoff,
    acceptanceNotes: changes.acceptanceNotes !== undefined ? String(changes.acceptanceNotes) : task.acceptanceNotes,
    priority: changes.priority !== undefined ? Number(changes.priority) : task.priority,
  }
  const validation = validateTaskPlan({
    tasks: [candidate as never],
    existingTasks: existing.map((t) => ({ taskId: t.taskId, revision: t.revision, status: t.status, title: t.title, objective: t.objective, dependencies: t.dependencies, ownerAgentId: t.ownerAgentId, readPaths: t.readPaths, writePaths: t.writePaths, requirements: t.requirements, designRefs: t.designRefs, handoff: t.handoff, acceptanceNotes: t.acceptanceNotes, priority: t.priority })),
    mode: 'revise',
    maxWorkers: run.config.scheduler.maxWorkers,
  })
  if (!validation.ok) return err('INVALID_PLAN', `任务修订无效：${validation.errors.map((e) => e.message).join('；')}`, { errors: validation.errors })
  const revised = validation.tasks[0]!
  const newRevision = revised.revision
  const newOwner = revised.ownerAgentId
  const oldOwner = task.ownerAgentId
  const ownerError = validateTaskOwners(runtime, env.runId, [newOwner])
  if (ownerError) return err('INVALID_PLAN', ownerError, { ownerAgentId: newOwner })
  const graphVersion = Math.max(...existing.map((t) => t.graphVersion), 0) + 1
  // 先停止旧负责人的进行中回合（改派须等待已启动写操作结束；当前写操作是原子的，等待回合收尾即可）
  runtime.abortAgentTurn(env.runId, oldOwner)
  await runtime.waitAgentTurn(env.runId, oldOwner)
  const merged = runtime.store.tx(() => {
    const rows = runtime.store.listTasks(env.runId)
    runtime.store.updateTask(env.runId, taskId, {
      revision: newRevision,
      graphVersion,
      title: revised.title,
      objective: revised.objective,
      requirements: revised.requirements ?? [],
      designRefs: revised.designRefs ?? [],
      dependencies: revised.dependencies ?? [],
      ownerAgentId: newOwner,
      readPaths: revised.readPaths ?? [],
      writePaths: revised.writePaths ?? [],
      handoff: revised.handoff ?? '',
      acceptanceNotes: revised.acceptanceNotes ?? '',
      priority: revised.priority ?? 50,
      status: 'offered',
      acknowledgedAt: null,
      frozenByMessageId: null,
      nodeId: null,
    })
    runtime.store.releaseLeases(env.runId, taskId)
    // 修订/改派使该任务旧的待批/已批未消费命令授权全部失效（旧版本不得再执行）
    runtime.invalidateApprovalsForTask(env.runId, taskId, `任务 ${taskId} 修订为 v${newRevision}${oldOwner !== newOwner ? `并改派给 ${newOwner}` : ''}，原授权失效`)
    runtime.store.insertTaskRevision(env.runId, taskId, newRevision, { ...revised }, graphVersion)
    runtime.finishNode(env.runId, task.nodeId ?? `N-task-${taskId}`, `任务修订为 v${newRevision}`, 'interrupted')
    const updatedRow = runtime.store.getTask(env.runId, taskId)!
    const mergedTasks = rows.map((t) => (t.taskId === taskId ? taskRowToSnapshot(updatedRow) : taskRowToSnapshot(t)))
    runtime.store.replaceDependencies(env.runId, mergedTasks.map((t) => ({ taskId: t.taskId, dependencies: t.dependencies })))
    runtime.ensureExecutor(env.runId, newOwner)
    const doc = publishTaskDocInTx(runtime, run, mergedTasks, { graphVersion, reason: 'revise', env })
    runtime.appendEvent(
      env.runId,
      'task.plan.published',
      { graphVersion, reason: 'revise', tasks: mergedTasks, taskDocVersion: doc.docVersion, taskDocVersionId: doc.versionId },
      { nodeId: env.nodeId, attemptId: env.attemptId, agentId: env.agent.agentId },
    )
    // 向新负责人投递 revise 信件；负责人变更时通知旧负责人停止
    if (oldOwner !== newOwner) {
      runtime.deliverInboxMessage(env.runId, {
        sender: 'orchestrator',
        recipient: oldOwner,
        kind: 'stop',
        taskId,
        taskRevision: task.revision,
        body: `任务 ${taskId} 改派给 ${newOwner}（原因：${reason}）。请停止该任务的写入与命令；已生效的修改保留，不再写入。`,
        requiresReply: false,
      })
    }
    runtime.deliverInboxMessage(env.runId, {
      sender: 'orchestrator',
      recipient: newOwner,
      kind: 'revise',
      taskId,
      taskRevision: newRevision,
      body: `任务 ${taskId}「${revised.title}」修订为 v${newRevision}（原因：${reason}）。\n目标：${revised.objective}\n写入范围：${(revised.writePaths ?? []).length > 0 ? (revised.writePaths ?? []).join('、') : '（未声明，按独占处理）'}\n交接要求：${revised.handoff || '说明实际改动、限制与下游可用接口'}\n旧版本确认与写入已失效，请重新调用 ack_assignment 确认新版本后再工作。`,
      requiresReply: false,
      refs: [...(revised.readPaths ?? []), ...(revised.writePaths ?? [])].slice(0, 20),
    })
    return { mergedTasks, doc }
  })
  // 新版本已交付：为新负责人开启新节点尝试并派发回合（旧回合已停止）
  const node = runtime.ensureNode(env.runId, {
    nodeId: `N-task-${taskId}`,
    kind: 'task',
    title: `任务 ${taskId} · ${revised.title}`,
    parentId: 'N-plan',
    agentId: newOwner,
    role: newOwner === 'orchestrator' ? 'orchestrator' : 'executor',
    taskId,
  })
  runtime.store.tx(() => {
    runtime.store.updateTask(env.runId, taskId, { nodeId: node.nodeId })
    runtime.appendEvent(env.runId, 'task.changed', { taskId, revision: newRevision, status: 'offered', ownerAgentId: newOwner, nodeId: node.nodeId, reason: `修订：${reason}` }, { agentId: newOwner })
  })
  runtime.enqueueTurn(env.runId, { agentId: newOwner, nodeId: node.nodeId, attemptId: node.attemptId, taskId, turnKind: newOwner === 'orchestrator' ? 'orchestrator-msg' : 'worker', reason: 'revise' })
  return result(
    ok(`任务 ${taskId} 已修订为 v${newRevision}（负责人 ${newOwner}，${merged.mergedTasks.length} 个任务，task.md ${merged.doc.versionLabel}）；旧确认与旧写入授权失效，已通知相关执行者并重新派工。`, {
      taskId,
      revision: newRevision,
      ownerAgentId: newOwner,
      graphVersion,
      taskDocVersion: merged.doc.docVersion,
      next: 'execute',
    }),
  )
}

// ───────────────────────── 通信 ─────────────────────────

function actorAgents(runtime: Runtime, runId: string): Array<{ agentId: string; role: string }> {
  return runtime.store.listAgents(runId).map((a) => ({ agentId: a.agentId, role: a.role }))
}

function doSendMessage(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): ToolResult {
  if (env.role !== 'orchestrator' && env.role !== 'executor') fail('TOOL_FORBIDDEN', '只有编排器与执行者可以使用 send_message')
  const to = String(args.to)
  const kind = args.kind as TaskMessageKind
  const requiresReply = Boolean(args.requiresReply)
  const task = optionalTask(runtime, env)
  if (args.taskId) {
    const requested = runtime.store.getTask(env.runId, String(args.taskId))
    if (!requested) fail('NOT_FOUND', `任务不存在：${String(args.taskId)}`)
    // 执行者只能把消息挂到自己负责的任务上，不能借 taskId 冻结/干扰他人任务
    if (env.role === 'executor' && requested.ownerAgentId !== env.agent.agentId) {
      fail('TOOL_FORBIDDEN', `只能为当前负责的任务发送消息：任务 ${requested.taskId} 的负责人是 ${requested.ownerAgentId}`)
    }
  }
  const taskRef = args.taskId ? runtime.store.getTask(env.runId, String(args.taskId)) : task
  if (args.taskId && !taskRef) fail('NOT_FOUND', `任务不存在：${String(args.taskId)}`)
  const check = validateMessageTransition({
    sender: env.agent.agentId,
    recipient: to,
    kind,
    ...(taskRef ? { task: { taskId: taskRef.taskId, revision: taskRef.revision, ownerAgentId: taskRef.ownerAgentId, status: taskRef.status, frozen: Boolean(taskRef.frozenByMessageId) } } : { task: null }),
    agents: actorAgents(runtime, env.runId),
    ...(taskRef ? { currentTaskRevision: taskRef.revision } : {}),
    via: 'send_message',
  })
  if (!check.ok) {
    const errorCode = check.errorCode === 'STALE_TASK' ? 'STALE_TASK' : check.errorCode === 'FORBIDDEN_RECIPIENT' ? 'TOOL_FORBIDDEN' : 'INVALID_OPTION'
    return err(errorCode, check.message, { errorCode: check.errorCode })
  }
  const body = String(args.body).trim()
  if (body.length === 0) fail('INVALID_OPTION', '消息正文不能为空')
  const replyTo = args.replyTo ? String(args.replyTo) : undefined
  const refs = (args.refs as string[] | undefined) ?? []
  const result = runtime.store.tx(() => {
    // 回复/停止类消息可能解除冻结
    let freezeTask: TaskRow | null = null
    if (env.role === 'executor' && (kind === 'question' || kind === 'blocked') && requiresReply && taskRef) {
      freezeTask = taskRef
    }
    const msg = runtime.deliverInboxMessage(env.runId, {
      sender: env.agent.agentId,
      recipient: to,
      kind,
      body,
      ...(taskRef ? { taskId: taskRef.taskId, taskRevision: taskRef.revision } : {}),
      ...(replyTo ? { replyTo } : {}),
      requiresReply,
      refs,
    })
    if (freezeTask) {
      runtime.store.updateTask(env.runId, freezeTask.taskId, { status: 'needs_clarification', frozenByMessageId: msg.messageId })
      runtime.appendEvent(env.runId, 'task.changed', { taskId: freezeTask.taskId, revision: freezeTask.revision, status: 'needs_clarification', reason: `等待回复：${msg.messageId}` }, { agentId: env.agent.agentId })
    }
    if (kind === 'answer' && replyTo) {
      // 业务确认：标记被回复的问题消息已处理，并解除对应冻结
      runtime.store.markInboxAck(env.runId, replyTo, env.agent.agentId)
      const frozenTask = runtime.store.listTasks(env.runId).find((t) => t.frozenByMessageId === replyTo)
      if (frozenTask && frozenTask.status === 'needs_clarification') {
        runtime.store.updateTask(env.runId, frozenTask.taskId, { status: 'running', frozenByMessageId: null })
        runtime.appendEvent(env.runId, 'task.changed', { taskId: frozenTask.taskId, revision: frozenTask.revision, status: 'running', reason: `已回复 ${replyTo}，解除冻结` }, { agentId: env.agent.agentId })
      }
    }
    if (kind === 'stop' && taskRef) {
      runtime.store.updateTask(env.runId, taskRef.taskId, { status: 'blocked', frozenByMessageId: msg.messageId })
      runtime.appendEvent(env.runId, 'task.changed', { taskId: taskRef.taskId, revision: taskRef.revision, status: 'blocked', reason: `编排器要求停止：${msg.messageId}` }, { agentId: env.agent.agentId })
      runtime.abortAgentTurn(env.runId, to)
    }
    runtime.setRunActiveIfWaitingTx(env.runId)
    return msg
  })
  // 唤醒接收方编排器或执行者
  if (to === 'orchestrator' && (requiresReply || kind === 'question' || kind === 'blocked' || kind === 'stopped')) {
    runtime.wakeOrchestratorForUnread(env.runId)
  } else if (to !== 'orchestrator' && (kind === 'answer' || kind === 'revise' || kind === 'stop' || kind === 'question')) {
    const run = runtime.store.getRun(env.runId)!
    if (run.status === 'active' && taskRef) {
      const node = runtime.ensureNode(env.runId, {
        nodeId: taskRef.nodeId ?? `N-task-${taskRef.taskId}`,
        kind: 'task',
        title: `任务 ${taskRef.taskId} · ${taskRef.title}`,
        parentId: 'N-plan',
        agentId: taskRef.ownerAgentId,
        role: to === 'orchestrator' ? 'orchestrator' : 'executor',
        taskId: taskRef.taskId,
      })
      runtime.enqueueTurn(env.runId, { agentId: to, nodeId: node.nodeId, attemptId: node.attemptId, taskId: taskRef.taskId, turnKind: to === 'orchestrator' ? 'orchestrator-msg' : 'worker', reason: 'message' })
    }
  }
  return ok(`已向 ${to} 发送 ${kind} 消息 ${result.messageId}（收件序号 ${result.inboxSeq}）${requiresReply ? '，需要对方回复' : ''}。`, {
    messageId: result.messageId,
    inboxSeq: result.inboxSeq,
    to,
    kind,
    requiresReply,
    ...(taskRef ? { taskId: taskRef.taskId, taskRevision: taskRef.revision } : {}),
  })
}

function doReadInbox(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): ToolResult {
  if (env.role !== 'orchestrator' && env.role !== 'executor') fail('TOOL_FORBIDDEN', '只有编排器与执行者可以读取收件箱')
  const includeRead = Boolean(args.includeRead)
  const taskId = args.taskId ? String(args.taskId) : undefined
  const rows = runtime.store.listInbox(env.runId, env.agent.agentId, { includeRead, ...(taskId ? { taskId } : {}) })
  runtime.store.markInboxRead(env.runId, env.agent.agentId, rows.filter((m) => !m.readAt).map((m) => m.messageId))
  return ok(`读取到 ${rows.length} 条${includeRead ? '' : '未读'}信件`, {
    messages: rows.map((m) => ({
      messageId: m.messageId,
      from: m.sender,
      kind: m.kind,
      taskId: m.taskId ?? null,
      taskRevision: m.taskRevision ?? null,
      replyTo: m.replyTo ?? null,
      requiresReply: m.requiresReply,
      body: m.body,
      refs: m.refs,
      inboxSeq: m.inboxSeq,
      readAt: m.readAt ?? null,
      ackAt: m.ackAt ?? null,
      createdAt: m.createdAt,
    })),
  })
}

function doAckAssignment(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): ToolResult {
  if (env.role !== 'executor' && env.role !== 'orchestrator') fail('TOOL_FORBIDDEN', '只有任务负责人（执行者或编排器）可以调用 ack_assignment')
  const messageId = String(args.assignmentMessageId)
  const message = runtime.store.getInboxMessage(env.runId, messageId)
  if (!message || message.recipient !== env.agent.agentId) fail('NOT_FOUND', `派工消息不存在或不属于你：${messageId}`)
  if (message.kind !== 'assign' && message.kind !== 'revise') {
    fail('INVALID_OPTION', `消息 ${messageId} 的类型是 ${message.kind}，不是派工/改派（assign/revise），不能用于确认任务版本。`)
  }
  const task = message.taskId ? runtime.store.getTask(env.runId, message.taskId) : null
  if (!task) fail('NOT_FOUND', `派工消息关联的任务不存在：${message.taskId ?? '（无）'}`)
  if (task.ownerAgentId !== env.agent.agentId) fail('TOOL_FORBIDDEN', `任务 ${task.taskId} 当前负责人不是你（${task.ownerAgentId}），不能确认。`)
  if (message.taskRevision != null && message.taskRevision !== task.revision) {
    return err('TASK_REVISION_CHANGED', `任务 ${task.taskId} 已修订为 v${task.revision}，消息 ${messageId} 是旧版本 v${message.taskRevision}；请确认最新派工消息后再 ack。`, {
      currentRevision: task.revision,
      messageRevision: message.taskRevision,
    })
  }
  const understoodScope = (args.understoodScope as string[]).map((s) => s.trim()).filter(Boolean)
  if (understoodScope.length === 0) fail('INVALID_OPTION', 'understoodScope 至少需要复述一项写入范围')
  const result = runtime.store.tx(() => {
    runtime.store.markInboxAck(env.runId, messageId, env.agent.agentId)
    const current = runtime.store.getTask(env.runId, task.taskId)!
    const nextStatus = current.status === 'offered' || current.status === 'needs_clarification' ? 'running' : current.status
    runtime.store.updateTask(env.runId, task.taskId, { status: nextStatus, acknowledgedAt: runtime.nowIso(), frozenByMessageId: null })
    runtime.appendEvent(
      env.runId,
      'task.acknowledged',
      {
        messageId,
        taskId: task.taskId,
        taskRevision: task.revision,
        agentId: env.agent.agentId,
        understoodScope,
        ...(args.handoff ? { handoff: String(args.handoff) } : {}),
      },
      { nodeId: env.nodeId, attemptId: env.attemptId, agentId: env.agent.agentId },
    )
    runtime.appendEvent(env.runId, 'task.changed', { taskId: task.taskId, revision: task.revision, status: nextStatus, reason: '执行者已确认派工' }, { agentId: env.agent.agentId })
    return { status: nextStatus }
  })
  return ok(`已确认任务 ${task.taskId} v${task.revision}（${result.status}）；你可以按写入范围开始工作。`, {
    taskId: task.taskId,
    revision: task.revision,
    status: result.status,
    understoodScope,
    writePaths: task.writePaths,
  })
}

function doReportBlocked(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): ToolResult {
  if (env.role !== 'executor') fail('TOOL_FORBIDDEN', '只有执行者可以报告阻塞')
  const reason = String(args.reason).trim()
  if (reason.length === 0) fail('INVALID_OPTION', '阻塞原因不能为空')
  const task = optionalTask(runtime, env)
  if (!task) fail('TOOL_FORBIDDEN', '当前没有活动任务，无法报告阻塞')
  const requiresReply = args.requiresReply !== false
  const check = validateMessageTransition({
    sender: env.agent.agentId,
    recipient: 'orchestrator',
    kind: 'blocked',
    task: { taskId: task.taskId, revision: task.revision, ownerAgentId: task.ownerAgentId, status: task.status, frozen: Boolean(task.frozenByMessageId) },
    agents: actorAgents(runtime, env.runId),
    currentTaskRevision: task.revision,
    via: 'report_blocked',
  })
  if (!check.ok) return err('INVALID_OPTION', check.message, { errorCode: check.errorCode })
  const msg = runtime.store.tx(() => {
    const delivered = runtime.deliverInboxMessage(env.runId, {
      sender: env.agent.agentId,
      recipient: 'orchestrator',
      kind: 'blocked',
      taskId: task.taskId,
      taskRevision: task.revision,
      body: reason,
      requiresReply,
      refs: args.taskId ? [String(args.taskId)] : [],
    })
    if (requiresReply) {
      runtime.store.updateTask(env.runId, task.taskId, { status: 'needs_clarification', frozenByMessageId: delivered.messageId })
      runtime.appendEvent(env.runId, 'task.changed', { taskId: task.taskId, revision: task.revision, status: 'needs_clarification', reason: `等待编排器回复：${delivered.messageId}` }, { agentId: env.agent.agentId })
    }
    runtime.setRunActiveIfWaitingTx(env.runId)
    return delivered
  })
  runtime.wakeOrchestratorForUnread(env.runId)
  return ok(`已向编排器报告阻塞（消息 ${msg.messageId}${requiresReply ? '，等待回复；任务新副作用已冻结' : ''}）。在收到答复或改派前不要继续写入。`, {
    messageId: msg.messageId,
    taskId: task.taskId,
    requiresReply,
    frozen: requiresReply,
  })
}

function doHandoff(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): ToolExecOutcome | ToolResult {
  if (env.role !== 'executor' && env.role !== 'orchestrator') fail('TOOL_FORBIDDEN', '只有任务负责人（执行者或编排器）可以交接任务')
  const task = optionalTask(runtime, env)
  if (!task) fail('TOOL_FORBIDDEN', '当前没有可交接的活动任务')
  if (task.status === 'offered') fail('TASK_BLOCKED', `任务 ${task.taskId} v${task.revision} 尚未确认；不能跳过确认直接交接，请先 ack_assignment。`)
  if (task.status !== 'running' && task.status !== 'waiting_approval') {
    fail('TASK_BLOCKED', `任务 ${task.taskId} 状态为 ${task.status}，不能交接；请先完成确认/解除阻塞。`)
  }
  const pendingCommands = runtime.store.listCommands(env.runId).filter((c) => c.taskId === task.taskId && (c.state === 'pending' || c.state === 'running'))
  const pendingApprovals = runtime.store.listApprovals({ runId: env.runId, state: 'pending' }).filter((a) => a.taskId === task.taskId)
  if (pendingCommands.length > 0 || pendingApprovals.length > 0) {
    return err('COMMANDS_PENDING', `任务 ${task.taskId} 仍有未结束的命令或待批请求（${[...pendingCommands.map((c) => c.commandId), ...pendingApprovals.map((a) => a.approvalId)].join('、')}），不能成功交接。请等待命令结束/审批完成。`)
  }
  const summary = String(args.summary).trim()
  if (summary.length === 0) fail('INVALID_OPTION', '交接摘要不能为空')
  const changedPaths = (args.changedPaths as string[] | undefined) ?? []
  const refs = (args.refs as string[] | undefined) ?? []
  const remaining = args.remaining ? String(args.remaining) : undefined
  const changedSummary = changedPaths.length > 0 ? `\n实际改动路径（自述）：${changedPaths.join('、')}` : ''
  const handoffMsg = runtime.store.tx(() => {
    runtime.store.updateTask(env.runId, task.taskId, { status: 'done', completedAt: runtime.nowIso(), frozenByMessageId: null })
    runtime.appendEvent(env.runId, 'task.changed', { taskId: task.taskId, revision: task.revision, status: 'done', reason: '执行者交接完成' }, { agentId: env.agent.agentId })
    runtime.appendEvent(
      env.runId,
      'task.handoff',
      {
        taskId: task.taskId,
        taskRevision: task.revision,
        agentId: env.agent.agentId,
        changedPaths,
        summary,
        ...(remaining ? { remaining } : {}),
        ...(refs.length > 0 ? { refs } : {}),
      },
      { nodeId: env.nodeId, attemptId: env.attemptId, agentId: env.agent.agentId },
    )
    const msg = runtime.deliverInboxMessage(env.runId, {
      sender: env.agent.agentId,
      recipient: 'orchestrator',
      kind: 'handoff',
      taskId: task.taskId,
      taskRevision: task.revision,
      body: `任务 ${task.taskId} v${task.revision} 交接：${summary}${changedSummary}${remaining ? `\n遗留事项：${remaining}` : ''}`,
      requiresReply: false,
      refs,
    })
    runtime.store.releaseLeases(env.runId, task.taskId)
    runtime.finishNode(env.runId, task.nodeId ?? `N-task-${task.taskId}`, summary.slice(0, 500))
    runtime.setRunActiveIfWaitingTx(env.runId)
    return msg
  })
  return result(
    ok(`任务 ${task.taskId} v${task.revision} 已交接（消息 ${handoffMsg.messageId}）；服务端将按工作树实际内容采集变更，不以自述路径替代。`, {
      taskId: task.taskId,
      revision: task.revision,
      handoffMessageId: handoffMsg.messageId,
      changedPaths,
    }),
    true,
  )
}

// ───────────────────────── 文件编辑 ─────────────────────────

async function doWrite(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): Promise<ToolResult> {
  const task = requireTask(runtime, env)
  assertTaskWritable(task)
  const rel = normScope(String(args.path))
  assertWriteScope(task, rel)
  const root = rootOf(runtime, env)
  const content = String(args.content)
  return await runtime.locks.withFileLock(env.runId, () => {
    const resolved = resolveWorkspacePath(root, rel, { intent: 'write' })
    if (!resolved.ok) fail(resolved.errorCode, resolved.message)
    const exists = resolved.exists
    let written: ReturnType<typeof createFile>
    if (exists) {
      const fresh = assertFreshCredential(runtime, env, root, resolved.relativePath, task)
      written = overwriteFile(root, { path: resolved.relativePath, content, expectedHash: fresh.hash }, { allowSpec: false })
      recordAgentWrite(runtime, env, written.relativePath, task.taskId)
      recordReadCredential(runtime, env, written.relativePath, written.realPath, written.hash, task.taskId)
    } else {
      written = createFile(root, { path: resolved.relativePath, content }, { allowSpec: false })
      recordAgentWrite(runtime, env, written.relativePath, task.taskId)
      recordReadCredential(runtime, env, written.relativePath, written.realPath, written.hash, task.taskId)
    }
    return ok(`已${exists ? '覆盖写入' : '创建'} ${written.relativePath}（${written.bytes} 字节，sha256=${written.hash.slice(0, 12)}…）`, {
      path: written.relativePath,
      hash: written.hash,
      bytes: written.bytes,
      created: written.created,
      taskId: task.taskId,
      taskRevision: task.revision,
    })
  })
}

async function doEdit(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): Promise<ToolResult> {
  const task = requireTask(runtime, env)
  assertTaskWritable(task)
  const rel = normScope(String(args.path))
  assertWriteScope(task, rel)
  const root = rootOf(runtime, env)
  const expectedHash = args.expectedHash !== undefined ? String(args.expectedHash) : undefined
  return await runtime.locks.withFileLock(env.runId, () => {
    assertFreshCredential(runtime, env, root, rel, task, expectedHash)
    let res: ReturnType<typeof editFile>
    try {
      res = editFile(root, { path: rel, oldText: String(args.oldText), newText: String(args.newText), ...(expectedHash ? { expectedHash } : {}) })
    } catch (e) {
      if (e instanceof WorkspaceError) fail(e.code, e.message)
      fail('INTERNAL', (e as Error).message)
    }
    recordAgentWrite(runtime, env, res.relativePath, task.taskId)
    recordReadCredential(runtime, env, res.relativePath, res.realPath, res.hash, task.taskId)
    return ok(`已编辑 ${res.relativePath}（${res.bytes} 字节${res.changed ? '' : '，内容未变化'}，sha256=${res.hash.slice(0, 12)}…）`, {
      path: res.relativePath,
      hash: res.hash,
      bytes: res.bytes,
      changed: res.changed,
      taskId: task.taskId,
      taskRevision: task.revision,
    })
  })
}

async function doApplyPatch(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): Promise<ToolResult> {
  const edits = args.edits as Array<{ path: string; oldText: string; newText: string }>
  const task = requireTask(runtime, env)
  assertTaskWritable(task)
  const root = rootOf(runtime, env)
  const normalized = edits.map((e) => ({ ...e, rel: normScope(e.path) }))
  for (const e of normalized) assertWriteScope(task, e.rel)
  return await runtime.locks.withFileLock(env.runId, () => {
    const expectedHashes: Record<string, string> = {}
    for (const e of normalized) {
      if (expectedHashes[e.rel] !== undefined) continue
      const fresh = assertFreshCredential(runtime, env, root, e.rel, task)
      expectedHashes[e.rel] = fresh.hash
    }
    const applied = applyEdits(
      root,
      normalized.map((e) => ({ path: e.rel, oldText: e.oldText, newText: e.newText })),
      { expectedHashes },
    )
    for (const p of applied.completed) {
      recordAgentWrite(runtime, env, p, task.taskId)
      try {
        const info = readTextFile(root, p)
        recordReadCredential(runtime, env, info.relativePath, info.realPath, info.hash, task.taskId)
      } catch {
        // 回读失败不影响已完成路径记录
      }
    }
    if (!applied.ok) {
      return err(applied.errorCode ?? 'INTERNAL', `批量补丁未完全成功：已完成 ${applied.completed.join('、') || '无'}；失败于 ${applied.failed ?? '未知'}：${applied.message ?? ''}。已完成的路径已生效，不会静默回滚，请重新读取后核对并显式处置。`, {
        completed: applied.completed,
        failed: applied.failed,
        errors: applied.errors,
      })
    }
    return ok(`批量补丁已应用（${applied.completed.length} 个文件）：${applied.completed.join('、')}`, {
      completed: applied.completed,
      files: applied.files,
      taskId: task.taskId,
      taskRevision: task.revision,
    })
  })
}

async function doMkdir(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): Promise<ToolResult> {
  const task = requireTask(runtime, env)
  assertTaskWritable(task)
  const rel = normScope(String(args.path))
  assertWriteScope(task, rel)
  const root = rootOf(runtime, env)
  return await runtime.locks.withFileLock(env.runId, () => {
    let res: ReturnType<typeof createDirectory>
    try {
      res = createDirectory(root, rel)
    } catch (e) {
      if (e instanceof WorkspaceError) fail(e.code, e.message)
      fail('INTERNAL', (e as Error).message)
    }
    return ok(`目录已就绪：${res.relativePath}${res.created ? '（新建）' : '（已存在）'}`, { path: res.relativePath, created: res.created })
  })
}

async function doMove(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): Promise<ToolResult> {
  const task = requireTask(runtime, env)
  assertTaskWritable(task)
  const from = normScope(String(args.from))
  const to = normScope(String(args.to))
  assertWriteScope(task, from)
  assertWriteScope(task, to)
  const root = rootOf(runtime, env)
  return await runtime.locks.withFileLock(env.runId, () => {
    let res: ReturnType<typeof movePath>
    try {
      res = movePath(root, from, to)
    } catch (e) {
      if (e instanceof WorkspaceError) fail(e.code, e.message)
      fail('INTERNAL', (e as Error).message)
    }
    recordAgentWrite(runtime, env, res.relativePath, task.taskId)
    recordAgentWrite(runtime, env, res.fromRelativePath, task.taskId)
    return ok(`已移动 ${res.fromRelativePath} → ${res.relativePath}（${res.kind}）`, {
      from: res.fromRelativePath,
      to: res.relativePath,
      kind: res.kind,
      taskId: task.taskId,
    })
  })
}

async function doDelete(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): Promise<ToolResult> {
  const task = requireTask(runtime, env)
  assertTaskWritable(task)
  const rel = normScope(String(args.path))
  assertWriteScope(task, rel)
  const root = rootOf(runtime, env)
  const recursive = Boolean(args.recursive)
  return await runtime.locks.withFileLock(env.runId, () => {
    const resolved = resolveWorkspacePath(root, rel, { intent: 'write' })
    if (!resolved.ok) fail(resolved.errorCode, resolved.message)
    if (resolved.exists && resolved.stat?.isFile()) {
      assertFreshCredential(runtime, env, root, resolved.relativePath, task)
    }
    let res: ReturnType<typeof deletePath>
    try {
      res = deletePath(root, resolved.relativePath, { recursive })
    } catch (e) {
      if (e instanceof WorkspaceError) fail(e.code, e.message)
      fail('INTERNAL', (e as Error).message)
    }
    recordAgentWrite(runtime, env, res.relativePath, task.taskId)
    return ok(`已删除 ${res.relativePath}（${res.kind}）`, { path: res.relativePath, kind: res.kind, taskId: task.taskId })
  })
}

// ───────────────────────── Shell 审批 ─────────────────────────

function doShell(runtime: Runtime, env: ToolExecEnv, args: Record<string, unknown>): ToolExecOutcome {
  const task = requireTask(runtime, env)
  assertTaskWritable(task)
  const root = rootOf(runtime, env)
  const command = String(args.command)
  const purpose = String(args.purpose).trim()
  if (purpose.length === 0) fail('INVALID_OPTION', '必须提供 purpose 说明执行理由，供用户审批时查看')
  const cwdArg = String(args.cwd ?? '.')
  const resolved = resolveWorkspacePath(root, cwdArg, { intent: 'read' })
  if (!resolved.ok) fail(resolved.errorCode, resolved.message)
  if (!resolved.stat || !resolved.stat.isDirectory()) fail('TOOL_INVALID_ARGS', `cwd 不是工作区内的目录：${cwdArg}`)
  const run = runtime.store.getRun(env.runId)!
  const timeoutSec = args.timeoutSec != null ? Number(args.timeoutSec) : run.config.shell.timeoutSec
  const approvalId = `AP-${runtime.store.nextApprovalNo()}`
  const fingerprint = runtime.approvalFingerprint({
    command,
    cwd: resolved.relativePath,
    workspaceId: run.workspaceId,
    agentId: env.agent.agentId,
    taskRevision: task.revision,
    ...(run.config.shell.terminal ? { envDigest: run.config.shell.terminal } : {}),
    timeoutSec,
  })
  const policy = run.config.shellPolicy
  const approvalRow = runtime.store.tx(() => {
    const auto = policy === 'allow_all'
    const row = runtime.store.insertApproval({
      id: `ap-${env.runId}-${approvalId}`,
      runId: env.runId,
      workspaceId: run.workspaceId,
      approvalId,
      kind: 'shell',
      agentId: env.agent.agentId,
      taskId: task.taskId,
      taskRevision: task.revision,
      command,
      cwd: resolved.relativePath,
      purpose,
      timeoutSec,
      fingerprint,
      state: auto ? 'granted' : 'pending',
      ...(auto ? { decision: 'auto' as const, auto: true } : {}),
    })
    runtime.appendEvent(
      env.runId,
      'approval.requested',
      approvalRequestedPayload({
        approvalId,
        sessionId: env.sessionId,
        callId: env.callId,
        kind: 'shell',
        agentId: env.agent.agentId,
        taskId: task.taskId,
        taskRevision: task.revision,
        command: redactSecrets(command),
        cwd: resolved.relativePath,
        purpose,
        timeoutSec,
      }),
      { nodeId: env.nodeId, attemptId: env.attemptId, agentId: env.agent.agentId },
    )
    if (auto) {
      runtime.appendEvent(
        env.runId,
        'approval.resolved',
        { approvalId, state: 'granted', decision: 'auto', actor: 'system' },
        { nodeId: env.nodeId, attemptId: env.attemptId, agentId: env.agent.agentId },
      )
    }
    runtime.store.updateTask(env.runId, task.taskId, { status: 'waiting_approval' })
    runtime.appendEvent(env.runId, 'task.changed', { taskId: task.taskId, revision: task.revision, status: 'waiting_approval', reason: `等待命令审批 ${approvalId}` }, { agentId: env.agent.agentId })
    return row
  })
  runtime.store.linkToolCall(env.runId, env.sessionId, env.callId, { approvalId, status: 'awaiting_approval' })
  if (policy === 'allow_all') {
    runtime.enqueueApprovedCommand(runtime.store.getRun(env.runId)!, approvalRow)
  } else {
    runtime.logger.info('等待用户审批 Shell 命令', { approvalId, agentId: env.agent.agentId, taskId: task.taskId }, { runId: env.runId })
  }
  return { status: 'pending', reason: 'approval' }
}

export { apiRoutePlaceholder }

function apiRoutePlaceholder(): void {
  void (0 as unknown as ApiError | ModelRoute | ChangeFileSummary | ReviewIssue | ArtifactVersionRef | EventKind | TaskMessageKind | InboxRow)
}
