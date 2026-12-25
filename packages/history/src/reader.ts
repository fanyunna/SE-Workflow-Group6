import {
  redactSecrets,
  type ArtifactVersionView,
  type ChangeSetView,
  type EventEnvelope,
  type HistorySource,
  type NodeDetailView,
  type NodeView,
  type RunListQuery,
  type RunListItem,
  type RunListResponse,
  type RunRecord,
  type RunSnapshot,
  type TimelineEntry,
  type TimelineQuery,
  type TimelineResponse,
} from '@se-workflow/contracts'
import { eventFamilyOf } from '@se-workflow/contracts'
import { projectRun, type ProjectedRun } from './project.js'

export type HistoryErrorCode =
  | 'RUN_NOT_FOUND'
  | 'NODE_NOT_FOUND'
  | 'AT_SEQ_OUT_OF_RANGE'
  | 'INVALID_CURSOR'
  | 'ARTIFACT_NOT_FOUND'
  | 'CHANGE_SET_NOT_FOUND'
  | 'CHANGE_FILE_NOT_FOUND'
  | 'NODE_ATTEMPT_NOT_FOUND'

export class HistoryError extends Error {
  readonly code: HistoryErrorCode
  readonly status: number
  constructor(code: HistoryErrorCode, message: string) {
    super(message)
    this.name = 'HistoryError'
    this.code = code
    this.status =
      code === 'RUN_NOT_FOUND' || code === 'NODE_NOT_FOUND' || code === 'ARTIFACT_NOT_FOUND' || code === 'CHANGE_SET_NOT_FOUND' || code === 'CHANGE_FILE_NOT_FOUND'
        ? 404
        : code === 'NODE_ATTEMPT_NOT_FOUND'
          ? 404
          : 422
  }
}

export interface HistoryReaderOptions {
  now?: () => Date
}

function encodeCursor(startedAt: string, runId: string, filterKey: string): string {
  return Buffer.from(JSON.stringify({ s: startedAt, r: runId, f: filterKey }), 'utf8').toString('base64url')
}

function decodeCursor(cursor: string): { s: string; r: string; f: string } {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { s?: unknown; r?: unknown; f?: unknown }
    if (typeof parsed.s !== 'string' || typeof parsed.r !== 'string' || typeof parsed.f !== 'string') throw new Error('bad cursor')
    return { s: parsed.s, r: parsed.r, f: parsed.f }
  } catch {
    throw new HistoryError('INVALID_CURSOR', '分页游标无效；请清除游标后重新筛选')
  }
}

function filterKey(q: RunListQuery): string {
  return JSON.stringify({
    ...(q.trashed ? { trashed: true } : {}),
    workspaceId: q.workspaceId ?? null,
    q: (q.q ?? '').trim().toLowerCase(),
    status: q.status ?? null,
    startedFrom: q.startedFrom ?? null,
    startedBefore: q.startedBefore ?? null,
  })
}

function elapsedOf(run: RunRecord, now: Date): number {
  const start = Date.parse(run.startedAt)
  const end = run.endedAt ? Date.parse(run.endedAt) : now.getTime()
  return Math.max(0, Math.round(end - start))
}

function runToListItem(run: RunRecord, now: Date): RunListItem {
  return {
    runId: run.runId,
    title: run.title,
    workspaceId: run.workspaceId,
    workspaceLabel: run.workspaceLabel,
    status: run.status,
    phase: run.phase,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    elapsedMs: elapsedOf(run, now),
    activeMs: run.activeMs,
    stopReason: run.stopReason,
    lastSeq: run.lastSeq,
  }
}

/** 时间线摘要（脱敏、单行、≤240 字符）。 */
export function summarizeEvent(env: EventEnvelope): string {
  const p = env.payload as Record<string, unknown>
  const s = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : v == null ? fallback : String(v))
  let text: string
  switch (env.kind) {
    case 'run.created':
      text = `创建运行「${s(p.title)}」（最大轮次 ${s(p.maxRounds)}）`
      break
    case 'run.status':
      text = `运行状态 ${s(p.from)} → ${s(p.to)}${p.reason ? `：${s(p.reason)}` : ''}`
      break
    case 'run.phase':
      text = `阶段 ${s(p.from)} → ${s(p.to)}`
      break
    case 'run.completed':
      text = `交付完成${p.reason ? `：${s(p.reason)}` : ''}`
      break
    case 'run.cancelled':
      text = `运行已取消${p.reason ? `：${s(p.reason)}` : ''}`
      break
    case 'run.failed':
      text = `运行失败：${s(p.reason)}`
      break
    case 'baseline.captured':
      text = `记录基线（${s(p.fileCount)} 个文件，HEAD ${p.head ? s(p.head).slice(0, 8) : '无提交'}）`
      break
    case 'baseline.failed':
      text = `基线采集失败：${s(p.reason)}`
      break
    case 'node.started':
      text = `节点开始：${s(p.title)}（第 ${s(p.attemptNo)} 次）`
      break
    case 'node.finished':
      text = `节点结束：${s(p.nodeId)} → ${s(p.status)}${p.summary ? `：${s(p.summary)}` : ''}`
      break
    case 'agent.created':
      text = `创建 Agent ${s(p.name)}（${s(p.role)}）`
      break
    case 'agent.thinking':
      text = s(p.agentId) + (p.active ? ' 开始思考' : ' 结束思考')
      break
    case 'agent.turn.started':
      text = `模型回合开始：${s(p.agentId)} @ ${s(p.phase)}`
      break
    case 'agent.turn.finished':
      text = `模型回合结束：${s(p.agentId)} → ${s(p.status)}${p.reason ? `（${s(p.reason)}）` : ''}`
      break
    case 'message.delta':
      text = `正文流增量：${s(p.messageId)}（+${s(p.delta).length} 字符）`
      break
    case 'message.completed':
      text = `消息完成：${p.thinkingSummary ? '思考摘要' : p.kind === 'speech' ? '发言' : p.kind === 'round_summary' ? '轮次总结' : p.kind === 'execution_summary' ? '执行总结' : p.kind === 'handoff' ? '交接' : '说明'}${p.complete === false ? '（未完成）' : ''}：${s(p.preview)}`
      break
    case 'tool.requested':
      text = `调用工具：${s(p.summary) || s(p.name)}`
      break
    case 'tool.finished':
      text = `工具结束：${s(p.name)} → ${s(p.status)}${p.errorCode ? `（${s(p.errorCode)}）` : ''}`
      break
    case 'proposal.batch.published':
      text = `发布方案批次 #${s(p.batchNo)}（${Array.isArray(p.items) ? p.items.length : 0} 个方案）`
      break
    case 'proposal.batch.closed':
      text = `关闭方案批次 #${s(p.batchNo)}（${p.reason === 'feedback' ? '用户反馈' : '已选择'}）`
      break
    case 'proposal.selected':
      text = `用户确认方案 ${s(p.proposalId)}「${s(p.title)}」`
      break
    case 'thread.created':
      text = `创建会议线程 ${s(p.threadId)}`
      break
    case 'cycle.started':
      text = `开始会议批次 ${s(p.threadId)} / cycle ${s(p.cycleNo)}`
      break
    case 'agenda.set':
      text = `设置议程（${Array.isArray(p.topics) ? p.topics.length : 0} 项）`
      break
    case 'topic.opened':
      text = `开启议题：${s(p.title)}`
      break
    case 'round.opened':
      text = `第 ${s(p.roundNo)} 轮开始（${Array.isArray(p.order) ? p.order.length : 0} 位发言）`
      break
    case 'round.closed':
      text = `第 ${s(p.roundNo)} 轮总结：${s(p.outcome)}（共识 ${Array.isArray(p.consensus) ? p.consensus.length : 0} 项，未决 ${Array.isArray(p.openIssues) ? p.openIssues.length : 0} 项）`
      break
    case 'topic.closed':
      text = `议题结束：${s(p.topicId)}（${s(p.outcome)}）`
      break
    case 'interaction.opened':
      text = `打开表单：${s(p.kind)}（${s(p.interactionId)}）`
      break
    case 'interaction.resolved':
      text = `表单处置：${s(p.kind)} → ${s(p.state)}`
      break
    case 'decision.made':
      text = `用户决定 ${s(p.decisionId)}：${s(p.text)}`
      break
    case 'review.resolved':
      text = `审查处置 ${s(p.reviewId)}：${s(p.action)}`
      break
    case 'artifact.published':
      text = `发布 ${s(p.versionLabel)} → ${s(p.path)}${p.publishState !== 'published' ? `（${s(p.publishState)}）` : ''}`
      break
    case 'artifact.publish_failed':
      text = `文档发布失败：${s(p.kind)} ${s(p.reason)}`
      break
    case 'review.submitted':
      text = `提交审查 ${s(p.reviewId)}（${s(p.scope)}，${Array.isArray(p.issues) ? p.issues.length : 0} 个问题）`
      break
    case 'task.plan.published':
      text = `发布任务图 v${s(p.graphVersion)}（${Array.isArray(p.tasks) ? p.tasks.length : 0} 个任务，${s(p.reason)}）`
      break
    case 'task.changed':
      text = `任务 ${s(p.taskId)} → ${s(p.status)}（修订 v${s(p.revision)}）${p.reason ? `：${s(p.reason)}` : ''}`
      break
    case 'task.message':
      text = `信件 ${s(p.messageId)}：${s(p.from)} → ${s(p.to)}（${s(p.kind)}）${s(p.bodyPreview)}`
      break
    case 'task.acknowledged':
      text = `确认派工 ${s(p.taskId)} v${s(p.taskRevision)}`
      break
    case 'task.handoff':
      text = `任务交接 ${s(p.taskId)}：${s(p.summary)}`
      break
    case 'approval.requested':
      text = `请求审批 ${s(p.approvalId)}（${s(p.kind)}）：${s(p.command)}`
      break
    case 'approval.resolved':
      text = `审批处置 ${s(p.approvalId)} → ${s(p.state)}${p.decision ? `（${s(p.decision)}）` : ''}`
      break
    case 'shell.policy.changed':
      text = `Shell 审批策略切换为 ${s(p.policy)}`
      break
    case 'command.started':
      text = `命令开始 ${s(p.commandId)}：${s(p.command)}`
      break
    case 'command.output':
      text = `命令输出 ${s(p.commandId)}（${s(p.stream)}，${s(p.chunk).length} 字符）`
      break
    case 'command.exited':
      text = `命令结束 ${s(p.commandId)}：${s(p.state)}，退出码 ${s(p.exitCode)}`
      break
    case 'command.unknown':
      text = `命令结果未知 ${s(p.commandId)}：${s(p.reason)}`
      break
    case 'changes.updated':
      text = `记录变更集 ${s(p.changeSetId)}（${Array.isArray(p.files) ? p.files.length : 0} 个文件）`
      break
    case 'delivery.recorded':
      text = `冻结交付记录${p.changeSetId ? `（变更集 ${s(p.changeSetId)}）` : ''}`
      break
    case 'usage.updated':
      text = `模型用量：输入 ${s(p.inputTokens)} / 输出 ${s(p.outputTokens)}`
      break
    case 'context.compacted':
      text = `压缩上下文：序号 ${s(p.fromOrdinal)}–${s(p.toOrdinal)}（${s(p.beforeTokens)} → ${s(p.afterTokens)} tokens）`
      break
    default:
      text = `${env.kind}`
  }
  const redacted = redactSecrets(text).replace(/\s+/g, ' ').trim()
  return redacted.length > 240 ? `${redacted.slice(0, 239)}…` : redacted
}

export class HistoryReader {
  private readonly now: () => Date

  constructor(
    private readonly source: HistorySource,
    options: HistoryReaderOptions = {},
  ) {
    this.now = options.now ?? (() => new Date())
  }

  listRuns(query: RunListQuery = {}): RunListResponse {
    const now = this.now()
    const limit = Math.min(100, Math.max(1, query.limit ?? 20))
    const q = (query.q ?? '').trim()
    if (q.length > 100) throw new HistoryError('INVALID_CURSOR', '搜索词最多 100 个字符')
    const key = filterKey(query)
    let cursor: { s: string; r: string; f: string } | null = null
    if (query.cursor) {
      cursor = decodeCursor(query.cursor)
      if (cursor.f !== key) throw new HistoryError('INVALID_CURSOR', '分页游标与当前筛选条件不一致；筛选变化后应重置游标')
    }
    let rows = this.source.listRuns(query.trashed).filter((run) => {
      if (query.workspaceId && run.workspaceId !== query.workspaceId) return false
      if (query.status && run.status !== query.status) return false
      if (query.startedFrom && run.startedAt < query.startedFrom) return false
      if (query.startedBefore && run.startedAt >= query.startedBefore) return false
      if (q.length > 0) {
        const needle = q.toLowerCase()
        if (!run.title.toLowerCase().includes(needle) && !run.runId.toLowerCase().includes(needle)) return false
      }
      return true
    })
    rows = rows.sort((a, b) => (a.startedAt === b.startedAt ? (a.runId < b.runId ? 1 : -1) : a.startedAt < b.startedAt ? 1 : -1))
    if (cursor) {
      rows = rows.filter((run) => run.startedAt < cursor!.s || (run.startedAt === cursor!.s && run.runId < cursor!.r))
    }
    const page = rows.slice(0, limit)
    const hasMore = rows.length > limit
    const last = page[page.length - 1]
    const nextCursor = hasMore && last ? encodeCursor(last.startedAt, last.runId, key) : null
    return { items: page.map((r) => runToListItem(r, now)), nextCursor }
  }

  private requireRun(runId: string): RunRecord {
    const run = this.source.getRun(runId)
    if (!run) throw new HistoryError('RUN_NOT_FOUND', `运行不存在：${runId}`)
    return run
  }

  private validateAtSeq(run: RunRecord, atSeq?: number): number {
    if (atSeq == null) return run.lastSeq
    if (!Number.isInteger(atSeq) || atSeq < 0 || atSeq > run.lastSeq) {
      throw new HistoryError('AT_SEQ_OUT_OF_RANGE', `目标序号越界：${atSeq}（有效范围 0～${run.lastSeq}）`)
    }
    return atSeq
  }

  /** 按目标序号投影（事件 + 不可变对象），不触发副作用。 */
  project(runId: string, atSeq?: number, opts: { readOnly?: boolean } = {}): { projected: ProjectedRun; run: RunRecord } {
    const run = this.requireRun(runId)
    const target = this.validateAtSeq(run, atSeq)
    const events = this.source.listEvents(runId).filter((e) => e.seq <= target)
    const projected = projectRun({
      run,
      events,
      getObjectText: (ref) => this.source.getObjectText(ref),
      now: this.now(),
      readOnly: opts.readOnly,
    })
    return { projected, run }
  }

  /** 只读历史快照（固定 readOnly、截至 asOfSeq）。 */
  getHistorySnapshot(runId: string, atSeq?: number): RunSnapshot {
    const { projected } = this.project(runId, atSeq, { readOnly: true })
    return projected.snapshot
  }

  /** 实时快照：截至已提交最大序号；终态记录自动只读。 */
  getLiveSnapshot(runId: string): RunSnapshot {
    const { projected } = this.project(runId, undefined, { readOnly: false })
    return projected.snapshot
  }

  getTimeline(runId: string, query: TimelineQuery = {}): TimelineResponse {
    const run = this.requireRun(runId)
    const throughSeq = query.throughSeq ?? run.lastSeq
    if (!Number.isInteger(throughSeq) || throughSeq < 0 || throughSeq > run.lastSeq) {
      throw new HistoryError('AT_SEQ_OUT_OF_RANGE', `目标序号越界：${throughSeq}（有效范围 0～${run.lastSeq}）`)
    }
    const afterSeq = query.afterSeq ?? 0
    if (!Number.isInteger(afterSeq) || afterSeq < 0) throw new HistoryError('AT_SEQ_OUT_OF_RANGE', 'afterSeq 必须是非负整数')
    const beforeSeq = query.beforeSeq
    if (beforeSeq != null && (!Number.isInteger(beforeSeq) || beforeSeq < 1)) {
      throw new HistoryError('AT_SEQ_OUT_OF_RANGE', 'beforeSeq 必须是正整数')
    }
    const limit = Math.min(100, Math.max(1, query.limit ?? 50))
    const kind = query.kind?.trim()
    const all = this.source
      .listEvents(runId)
      // 时间线是给用户回看的业务事件序列：默认排除逐块流式增量（message.delta）与零值用量占位
      // （usage.updated 且 input/output/cached 均为 0），避免刷屏；显式按 kind 查询时仍可读取。
      .filter((e) => {
        if (e.kind === 'message.delta' && kind !== 'message.delta') return false
        if (e.kind === 'usage.updated' && kind !== 'usage.updated') {
          const p = e.payload as { inputTokens?: unknown; outputTokens?: unknown; cachedTokens?: unknown }
          const total = Number(p.inputTokens ?? 0) + Number(p.outputTokens ?? 0) + Number(p.cachedTokens ?? 0)
          if (total === 0) return false
        }
        return true
      })
      .filter((e) => e.seq > afterSeq && e.seq <= throughSeq && (beforeSeq == null || e.seq < beforeSeq))
      .filter((e) => !query.nodeId || e.nodeId === query.nodeId)
      .filter((e) => !query.agentId || e.agentId === query.agentId)
      .filter((e) => {
        if (!kind) return true
        return e.kind === kind || eventFamilyOf(e.kind) === kind || e.kind.startsWith(`${kind}.`)
      })
      .sort((a, b) => a.seq - b.seq)
    // beforeSeq：向前翻页，取窗口内“最近”的 limit 条（尾部），并报告是否还有更早事件；
    // afterSeq：向后翻页，取窗口内最早的 limit 条（头部）。
    const backward = beforeSeq != null
    const page = backward ? all.slice(-limit) : all.slice(0, limit)
    const hasMore = backward ? false : all.length > limit
    const items: TimelineEntry[] = page.map((e) => ({
      seq: e.seq,
      kind: e.kind,
      family: eventFamilyOf(e.kind),
      at: e.at,
      ...(e.nodeId ? { nodeId: e.nodeId } : {}),
      ...(e.attemptId ? { attemptId: e.attemptId } : {}),
      ...(e.agentId ? { agentId: e.agentId } : {}),
      summary: summarizeEvent(e),
      payload: e.payload,
    }))
    const last = page[page.length - 1]
    const first = page[0]
    return {
      items,
      nextAfterSeq: last ? last.seq : afterSeq,
      hasMore,
      asOfSeq: throughSeq,
      ...(backward
        ? {
            hasMoreBefore: all.length > limit,
            ...(first && all.length > limit ? { nextBeforeSeq: first.seq } : {}),
          }
        : {}),
    }
  }

  getNodeDetail(
    runId: string,
    nodeId: string,
    opts: { attemptId?: string; atSeq?: number; readOnly?: boolean; messageLimit?: number } = {},
  ): NodeDetailView {
    const { projected } = this.project(runId, opts.atSeq, { readOnly: opts.readOnly ?? true })
    const snapshot = projected.snapshot
    const node = snapshot.nodes.find((n) => n.nodeId === nodeId)
    if (!node) throw new HistoryError('NODE_NOT_FOUND', `节点不存在：${nodeId}`)
    const attempts = projected.attempts[nodeId] ?? []
    const attemptId = opts.attemptId ?? node.attemptId
    const attempt = attempts.find((a) => a.attemptId === attemptId)
    if (!attempt) throw new HistoryError('NODE_ATTEMPT_NOT_FOUND', `节点尝试不存在：${nodeId}/${attemptId}`)
    const inAttempt = (iso: string | undefined): boolean => {
      if (!iso) return true
      const t = Date.parse(iso)
      const start = Date.parse(attempt.startedAt)
      const end = attempt.finishedAt ? Date.parse(attempt.finishedAt) : Number.POSITIVE_INFINITY
      // 结束时同毫秒的完成事件归入该尝试
      return t >= start && t <= end
    }
    const asOfSeq = snapshot.asOfSeq
    const allMessages = projected.messages
      .filter((m) => m.nodeId === nodeId && m.visibility === 'public')
      .filter((m) => m.attemptId ? m.attemptId === attemptId : inAttempt(m.at))
      .sort((a, b) => a.seq - b.seq || a.ordinal - b.ordinal)
    // 消息分页：messageLimit 取最近 N 条（默认返回全部，保持既有调用兼容）
    const messages = opts.messageLimit != null && opts.messageLimit > 0 ? allMessages.slice(-opts.messageLimit) : allMessages
    const tools = projected.tools
      .filter((t) => {
        if (t.nodeId) return t.nodeId === nodeId
        if (t.taskId) return t.taskId === node.taskId
        if (!node.agentId || t.agentId !== node.agentId) return false
        return !!t.attemptId || snapshot.nodes.filter((n) => n.agentId === node.agentId).length === 1
      })
      .filter((t) => (t.attemptId && attemptId ? t.attemptId === attemptId : inAttempt(t.createdAt)))
      .sort((a, b) => a.requestedSeq - b.requestedSeq)
    // 仅保留与节点类型匹配的交互/审批/产物/审查，避免跨节点泄漏；历史只读
    const kindMap: Record<string, string[]> = {
      clarify: ['clarification'],
      proposal: ['proposal'],
      discussion: ['topic_decision'],
      requirement_review: ['requirement_review'],
      code_review: ['code_review'],
    }
    const interactions = snapshot.interactions
      .filter((i) => i.openedSeq <= asOfSeq)
      .filter((i) => (kindMap[node.kind] ?? []).includes(i.kind))
      .map((i) => ({ ...i, canAnswer: false }))
    const approvals = snapshot.approvals.filter((a) => {
      if (a.state === 'pending' && a.createdAt > (attempt.finishedAt ?? new Date(8640000000000000).toISOString())) return false
      if (node.kind === 'task' && node.taskId) return a.taskId === node.taskId || (a.agentId != null && a.agentId === node.agentId)
      if (node.agentId) return a.agentId === node.agentId || (node.taskId != null && a.taskId === node.taskId)
      return false
    })
    const artifactKinds: Record<string, Array<'requirements' | 'design' | 'tasks'>> = {
      requirements: ['requirements'],
      design: ['design'],
      plan: ['tasks'],
      delivery: ['requirements', 'design', 'tasks'],
    }
    const artifacts: ArtifactVersionView[] = (artifactKinds[node.kind] ?? []).flatMap((k) => snapshot.artifacts[k]).filter((v) => v.publishedSeq <= asOfSeq)
    const reviewScopes: Record<string, Array<'requirements' | 'code'>> = {
      requirement_review: ['requirements'],
      code_review: ['code'],
    }
    const reviews = snapshot.reviews.filter((r) => (reviewScopes[node.kind] ?? []).includes(r.scope))
    return {
      runId,
      asOfSeq,
      readOnly: snapshot.readOnly,
      node,
      attempts,
      attemptId,
      messages,
      tools,
      interactions,
      approvals,
      artifacts,
      reviews,
    }
  }

  getArtifact(runId: string, versionId: string, atSeq?: number): { version: ArtifactVersionView; content: string } {
    const { projected } = this.project(runId, atSeq, { readOnly: true })
    const snapshot = projected.snapshot
    const all = [...snapshot.artifacts.requirements, ...snapshot.artifacts.design, ...snapshot.artifacts.tasks]
    const version = all.find((v) => v.versionId === versionId)
    if (!version) throw new HistoryError('ARTIFACT_NOT_FOUND', `产物版本不存在或截至该序号尚未发布：${versionId}`)
    const content = this.source.getObjectText(version.bodyRef)
    if (content == null) throw new HistoryError('ARTIFACT_NOT_FOUND', `产物正文对象缺失：${version.bodyRef}`)
    return { version, content }
  }

  getChanges(
    runId: string,
    changeSetId: string,
    opts: { atSeq?: number; fileId?: string } = {},
  ): { changeSet: ChangeSetView; file?: { fileId: string; path: string; changeType: string; oldPath?: string; binary: boolean; truncated: boolean; source: string; diff?: string; missingReason?: string } } {
    const { projected } = this.project(runId, opts.atSeq, { readOnly: true })
    const changeSet = projected.snapshot.changes.find((c) => c.changeSetId === changeSetId)
    if (!changeSet) throw new HistoryError('CHANGE_SET_NOT_FOUND', `变更集不存在：${changeSetId}`)
    if (!opts.fileId) return { changeSet }
    const file = changeSet.files.find((f) => f.fileId === opts.fileId)
    if (!file) throw new HistoryError('CHANGE_FILE_NOT_FOUND', `变更文件不存在：${opts.fileId}`)
    let diff: string | undefined
    let missingReason: string | undefined
    if (file.binary) {
      missingReason = '二进制文件仅保存摘要与元数据，不提供文本差异'
    } else if (file.truncated) {
      missingReason = '差异材料超过单文件上限，仅保留截断内容与摘要'
    }
    if (file.diffRef) {
      const text = this.source.getObjectText(file.diffRef)
      if (text != null) diff = redactSecrets(text)
      else missingReason = missingReason ?? '差异对象缺失，无法还原该版本差异'
    } else if (!missingReason) {
      missingReason = '该变更仅记录元数据，未保存差异正文'
    }
    return {
      changeSet,
      file: {
        fileId: file.fileId,
        path: file.path,
        changeType: file.changeType,
        ...(file.oldPath ? { oldPath: file.oldPath } : {}),
        binary: file.binary,
        truncated: file.truncated,
        source: file.source,
        ...(diff !== undefined ? { diff } : {}),
        ...(missingReason ? { missingReason } : {}),
      },
    }
  }
}
