import {
  EVENT_SCHEMA_VERSION,
  redactSecrets,
  type AgentView,
  type ApprovalView,
  type ArtifactVersionView,
  type ChangeSetView,
  type CommandView,
  type DecisionView,
  type DeliveryView,
  type EventEnvelope,
  type InteractionView,
  type MessageView,
  type NodeView,
  type ProposalBatchView,
  type ReviewIssue,
  type ReviewView,
  type RoundView,
  type RunConfig,
  type RunRecord,
  type RunSnapshot,
  type SeatView,
  type TaskMessageView,
  type TaskView,
  type ThreadView,
  type TimelineEntry,
  type ToolCallView,
  type TopicView,
  type UsageView,
  type RunStatus,
} from '@se-workflow/contracts'
import { eventFamilyOf, PHASES } from '@se-workflow/contracts'

export interface ProjectionInput {
  run: RunRecord
  /** 已按序号升序排列的事件；可以是全量或截至目标序号。 */
  events: EventEnvelope[]
  getObjectText: (ref: string) => string | null
  now?: Date
  /** 历史读取固定只读；实时快照由调用方按运行状态决定是否只读。 */
  readOnly?: boolean
}

export interface ProjectedRun {
  snapshot: RunSnapshot
  messages: MessageView[]
  tools: ToolCallView[]
  attempts: Record<string, Array<{ attemptId: string; attemptNo: number; status: NodeView['status']; startedAt: string; finishedAt?: string; agentId?: string; role?: string }>>
  /** 缺失序号区间（事件断档或协议版本不支持）；完整性为 partial 时非空。 */
  missingRanges: Array<{ from: number; to: number }>
  /** 投影实际到达的序号（最后可信位置）。 */
  asOfSeq: number
}

interface InternalNode {
  view: NodeView
  attempts: NonNullable<ProjectedRun['attempts'][string]>
  order: number
}

function toolKey(sessionId: unknown, callId: unknown): string {
  return JSON.stringify([sessionId, callId])
}

// 只公开文件目标或搜索模式。参数预览可能已截断，不能直接回显整个参数对象。
function toolTarget(name: string, preview: unknown): string | undefined {
  if (typeof preview !== 'string') return
  const search = name === 'glob' || name === 'grep'
  if (!search && !['read', 'read_image', 'get_file_info', 'list_directory', 'edit', 'write', 'mkdir', 'delete'].includes(name)) return
  try {
    const args = JSON.parse(preview)
    const value = search ? args?.pattern : args?.path
    if (typeof value === 'string') return redactSecrets(value)
  } catch {
    return undefined
  }
}

/** 仅回放截至目标序号的已提交事件与不可变内容对象，不读当前工作区。 */
export function projectRun(input: ProjectionInput): ProjectedRun {
  const now = input.now ?? new Date()
  const run = input.run
  const readonly = input.readOnly === true

  // 1. 校验连续性：只投影从 1 开始连续的、协议版本受支持的前缀；遇到缺号/不支持版本即停止。
  const sorted = [...input.events].sort((a, b) => a.seq - b.seq)
  const contiguous: EventEnvelope[] = []
  const missingRanges: Array<{ from: number; to: number }> = []
  let expected = 1
  let stoppedAt: number | null = null
  for (const ev of sorted) {
    if (ev.seq < expected) continue
    if (ev.seq !== expected) {
      missingRanges.push({ from: expected, to: ev.seq - 1 })
      stoppedAt = expected - 1
      break
    }
    if ((ev.schema ?? EVENT_SCHEMA_VERSION) !== EVENT_SCHEMA_VERSION || eventFamilyOf(ev.kind) === 'unknown') {
      missingRanges.push({ from: ev.seq, to: ev.seq })
      stoppedAt = ev.seq - 1
      break
    }
    contiguous.push(ev)
    expected = ev.seq + 1
  }
  const asOfSeq = contiguous.length > 0 ? contiguous[contiguous.length - 1]!.seq : 0
  const targetSeq = sorted.length > 0 ? Math.min(sorted[sorted.length - 1]!.seq, run.lastSeq) : 0
  if (stoppedAt == null && asOfSeq < targetSeq) {
    missingRanges.push({ from: asOfSeq + 1, to: targetSeq })
  }
  const integrity: RunSnapshot['integrity'] = missingRanges.length > 0 ? 'partial' : 'complete'

  // 2. 运行级状态
  let status: RunStatus = run.status
  let phase = run.phase
  let title = run.title
  let idea = run.idea
  let startedAt = run.startedAt
  let endedAt: string | null = run.endedAt
  let stopReason: string | null = run.stopReason
  let maxRounds = run.maxRounds
  let modelRef = run.modelRef
  let config = run.config
  let workspaceId = run.workspaceId
  let workspaceLabel = run.workspaceLabel
  // 3. 投影容器
  const nodes = new Map<string, InternalNode>()
  const agents = new Map<string, AgentView>()
  const batches = new Map<number, ProposalBatchView>()
  let selectedProposal: { batchNo: number; proposalId: string; title: string } | null = null
  let thread: ThreadView | null = null
  const decisions: DecisionView[] = []
  const interactions = new Map<string, InteractionView>()
  const interactionOrder: string[] = []
  const approvals = new Map<string, ApprovalView>()
  const approvalOrder: string[] = []
  const commands = new Map<string, CommandView>()
  const commandOrder: string[] = []
  const artifacts: RunSnapshot['artifacts'] = { requirements: [], design: [], tasks: [] }
  const reviews: ReviewView[] = []
  const tasks = new Map<string, TaskView>()
  const taskOrder: string[] = []
  const changes: ChangeSetView[] = []
  const deliveries: DeliveryView[] = []
  const messages: MessageView[] = []
  const tools = new Map<string, ToolCallView>()
  const toolOrder: string[] = []
  const turnBoundary = new Map<string, number>()
  const usage: UsageView = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, requests: 0, byAgent: {} }
  const activeIntervals: Array<{ start: number; end?: number; status: RunStatus }> = []
  let activeSince: number | null = null
  let activeAccum = 0
  const atMs = (iso: string): number => {
    const t = Date.parse(iso)
    return Number.isFinite(t) ? t : 0
  }
  // 若 run 记录来自终态且有 endedAt，先在投影里按事件重建状态；初始状态由事件决定
  status = run.status
  phase = run.phase
  if (contiguous.length > 0) {
    // 事件从 run.created 开始：初始状态以事件为准，避免把未来状态带入较早序号
    const created = contiguous.find((e) => e.kind === 'run.created')
    if (created) {
      const p = created.payload as { title?: string; idea?: string; maxRounds?: number; modelRef?: RunRecord['modelRef']; config?: RunRecord['config']; workspaceId?: string; workspaceLabel?: string }
      if (p.title) title = p.title
      if (p.idea) idea = p.idea
      if (p.maxRounds) maxRounds = p.maxRounds
      if (p.modelRef) modelRef = p.modelRef
      if (p.config) config = p.config
      if (p.workspaceId) workspaceId = p.workspaceId
      if (p.workspaceLabel) workspaceLabel = p.workspaceLabel
      startedAt = created.at
    }
    status = 'active'
    phase = 'preflight'
    endedAt = null
    stopReason = null
    if (atMs(startedAt) > 0) {
      activeSince = atMs(startedAt)
    }
  }

  const closeActive = (atIso: string): void => {
    if (activeSince != null) {
      activeAccum += Math.max(0, atMs(atIso) - activeSince)
      activeSince = null
    }
  }
  const openActive = (atIso: string): void => {
    if (activeSince == null) activeSince = atMs(atIso)
  }

  const findCycle = (cycleNo: number) => thread?.cycles.find((c) => c.cycleNo === cycleNo)
  const ensureTopic = (topicId: string, threadId: string, cycleNo: number): TopicView | null => {
    const cycle = findCycle(cycleNo)
    if (!cycle) return null
    let topic = cycle.topics.find((t) => t.topicId === topicId)
    if (!topic) {
      topic = {
        topicId,
        threadId,
        cycleNo,
        agendaIndex: cycle.topics.length,
        title: topicId,
        question: '',
        status: 'planned',
        rounds: [],
      }
      cycle.topics.push(topic)
    }
    return topic
  }

  // 4. 逐事件折叠
  for (const ev of contiguous) {
    const p = ev.payload as Record<string, unknown>
    switch (ev.kind) {
      case 'run.created': {
        status = 'active'
        phase = 'preflight'
        break
      }
      case 'run.status': {
        const to = p.to as RunStatus
        const from = p.from as RunStatus
        if (from === 'active') closeActive(ev.at)
        if (to === 'active') openActive(ev.at)
        status = to
        if (to === 'paused' || to === 'pausing') {
          if (typeof p.reason === 'string') stopReason = p.reason
        } else if (to === 'active' || to === 'waiting' || to === 'recovering') {
          stopReason = null
        }
        break
      }
      case 'run.phase': {
        phase = p.to as RunSnapshot['phase']
        break
      }
      case 'run.completed':
      case 'run.cancelled':
      case 'run.failed': {
        closeActive(ev.at)
        status = ev.kind === 'run.completed' ? 'completed' : ev.kind === 'run.cancelled' ? 'cancelled' : 'failed'
        endedAt = ev.at
        if (typeof p.reason === 'string') stopReason = p.reason
        break
      }
      case 'baseline.captured':
      case 'baseline.failed':
        break
      case 'node.started': {
        const nodeId = p.nodeId as string
        const attemptId = p.attemptId as string
        const attemptNo = (p.attemptNo as number) ?? 1
        const existing = nodes.get(nodeId)
        const attempt = {
          attemptId,
          attemptNo,
          status: 'running' as const,
          startedAt: ev.at,
          ...(p.agentId ? { agentId: p.agentId as string } : {}),
          ...(p.role ? { role: p.role as string } : {}),
        }
        const view: NodeView = {
          nodeId,
          kind: p.kind as NodeView['kind'],
          title: p.title as string,
          ...(p.parentId ? { parentId: p.parentId as string } : {}),
          status: 'running',
          attemptId,
          attemptNo,
          ...(p.agentId ? { agentId: p.agentId as string } : {}),
          ...(p.role ? { role: p.role as string } : {}),
          ...(p.taskId ? { taskId: p.taskId as string } : {}),
          ...(p.topicId ? { topicId: p.topicId as string } : {}),
          ...(p.threadId ? { threadId: p.threadId as string } : {}),
          ...(p.cycleNo != null ? { cycleNo: p.cycleNo as number } : {}),
          ...(p.roundNo != null ? { roundNo: p.roundNo as number } : {}),
          startedAt: ev.at,
        }
        if (existing) {
          existing.view = view
          existing.attempts.push(attempt)
        } else {
          nodes.set(nodeId, { view, attempts: [attempt], order: nodes.size })
        }
        break
      }
      case 'node.finished': {
        const nodeId = p.nodeId as string
        const node = nodes.get(nodeId)
        if (node) {
          node.view.status = p.status as NodeView['status']
          node.view.finishedAt = ev.at
          if (typeof p.summary === 'string') node.view.summary = p.summary
          const att = node.attempts.find((a) => a.attemptId === p.attemptId)
          if (att) {
            att.status = p.status as NodeView['status']
            att.finishedAt = ev.at
          }
        }
        break
      }
      case 'agent.created': {
        agents.set(p.agentId as string, {
          agentId: p.agentId as string,
          role: p.role as AgentView['role'],
          name: p.name as string,
          sessionId: p.sessionId as string,
          ...(p.templateId ? { templateId: p.templateId as string } : {}),
          ...(p.templateRevision != null ? { templateRevision: p.templateRevision as number } : {}),
          ...(p.temporary !== undefined ? { temporary: Boolean(p.temporary) } : {}),
          ...(p.taskId ? { taskId: p.taskId as string } : {}),
          createdAt: ev.at,
        })
        break
      }
      case 'usage.updated': {
        const input = Number(p.inputTokens ?? 0)
        const output = Number(p.outputTokens ?? 0)
        const cached = Number(p.cachedTokens ?? 0)
        usage.inputTokens += input
        usage.outputTokens += output
        usage.cachedTokens += cached
        usage.requests += 1
        const agentId = p.agentId as string
        const by = usage.byAgent ?? (usage.byAgent = {})
        const cur = by[agentId] ?? { inputTokens: 0, outputTokens: 0, cachedTokens: 0, requests: 0 }
        cur.inputTokens += input
        cur.outputTokens += output
        cur.cachedTokens += cached
        cur.requests += 1
        by[agentId] = cur
        break
      }
      case 'message.completed': {
        const content = input.getObjectText(p.contentRef as string)
        const view: MessageView = {
          messageId: p.messageId as string,
          sessionId: p.sessionId as string,
          agentId: p.agentId as string,
          role: p.role as string,
          ...(p.speakerName ? { speakerName: p.speakerName as string } : {}),
          kind: p.kind as string,
          visibility: p.visibility as 'public' | 'private',
          ordinal: p.ordinal as number,
          complete: p.complete as boolean,
          content: content ?? `（内容对象缺失：${String(p.contentRef)}）`,
          seq: ev.seq,
          at: ev.at,
          ...(p.threadId ? { threadId: p.threadId as string } : {}),
          ...(p.topicId ? { topicId: p.topicId as string } : {}),
          ...(p.roundNo != null ? { roundNo: p.roundNo as number } : {}),
          ...(p.seatPosition != null ? { seatPosition: p.seatPosition as number } : {}),
          ...(p.taskId ? { taskId: p.taskId as string } : {}),
          ...(ev.nodeId ? { nodeId: ev.nodeId } : {}),
        }
        if (ev.attemptId) view.attemptId = ev.attemptId
        if (p.thinkingSummary === true && view.kind === 'analysis' && view.visibility === 'public') {
          view.thinkingSummary = true
          const boundary = turnBoundary.get(view.sessionId)
          if (boundary != null) view.turnSeq = boundary
        }
        messages.push(view)
        // 席位推进只认完整公开发言
        if (p.kind === 'speech' && p.topicId != null && p.roundNo != null && p.seatPosition != null) {
          const cycleNo = p.cycleNo as number | undefined
          const cycles = thread?.cycles ?? []
          const topic = cycles.flatMap((c) => c.topics).find((t) => t.topicId === p.topicId)
          const round = topic?.rounds.find((r) => r.roundNo === p.roundNo)
          const seat = round?.seats.find((s) => s.position === p.seatPosition)
          if (seat) {
            if (p.complete === false) {
              seat.status = 'incomplete'
              seat.messageId = p.messageId as string
            } else {
              seat.status = 'done'
              seat.messageId = p.messageId as string
            }
          }
          void cycleNo
        }
        break
      }
      case 'agent.thinking': {
        const agent = agents.get(p.agentId as string)
        if (agent) agent.thinkingAttemptId = p.active ? ev.attemptId : undefined
        break
      }
      case 'agent.turn.started': {
        const agent = agents.get(p.agentId as string)
        if (agent) delete agent.thinkingAttemptId
        if (agent && p.modelRef) agent.modelRef = p.modelRef as AgentView['modelRef']
        if (agent && typeof p.thinking === 'boolean') agent.thinking = p.thinking
        turnBoundary.set(p.sessionId as string, ev.seq)
        break
      }
      case 'agent.turn.finished': {
        const agent = agents.get(p.agentId as string)
        if (agent) delete agent.thinkingAttemptId
        turnBoundary.set(p.sessionId as string, ev.seq)
        break
      }
      case 'tool.requested': {
        const id = p.toolCallId as string
        const view: ToolCallView = {
          toolCallId: id,
          callId: (p.callId as string) ?? id,
          agentId: p.agentId as string,
          sessionId: p.sessionId as string,
          name: p.name as string,
          status: 'running',
          argumentsSummary: redactSecrets(String(p.summary ?? '')),
          requestedSeq: ev.seq,
          finishedSeq: null,
          createdAt: ev.at,
          ...(p.taskId ? { taskId: p.taskId as string } : {}),
          ...(ev.nodeId ? { nodeId: ev.nodeId } : {}),
          ...(ev.attemptId ? { attemptId: ev.attemptId } : {}),
        }
        const key = toolKey(view.sessionId, view.callId)
        const boundary = turnBoundary.get(view.sessionId)
        if (boundary != null) view.turnSeq = boundary
        const target = toolTarget(view.name, p.argumentsPreview)
        if (target) view.target = target
        if (!tools.has(key)) toolOrder.push(key)
        tools.set(key, view)
        break
      }
      case 'tool.finished': {
        const id = (p.toolCallId as string) ?? (p.callId as string)
        const key = toolKey(p.sessionId, p.callId ?? id)
        let view = tools.get(key)
        if (!view) {
          view = {
            toolCallId: id,
            callId: (p.callId as string) ?? id,
            agentId: p.agentId as string,
            sessionId: p.sessionId as string,
            name: p.name as string,
            status: 'running',
            argumentsSummary: '',
            requestedSeq: ev.seq,
            finishedSeq: null,
            createdAt: ev.at,
            ...(p.taskId ? { taskId: p.taskId as string } : {}),
            ...(ev.nodeId ? { nodeId: ev.nodeId } : {}),
            ...(ev.attemptId ? { attemptId: ev.attemptId } : {}),
          }
          tools.set(key, view)
          toolOrder.push(key)
        }
        view.status = p.status as string
        if (p.resultPreview) view.resultPreview = redactSecrets(String(p.resultPreview))
        if (p.errorCode) view.errorCode = p.errorCode as string
        if (p.errorMessage) view.errorMessage = redactSecrets(String(p.errorMessage))
        view.finishedSeq = ev.seq
        if (ev.nodeId) view.nodeId = ev.nodeId
        if (ev.attemptId) view.attemptId = ev.attemptId
        break
      }
      case 'proposal.batch.published': {
        const batchNo = p.batchNo as number
        const items = (p.items as Array<{ proposalId: string; title: string; contentRef: string; preview: string; recommended?: boolean; recommendation?: string }>).map((i) => ({
          proposalId: i.proposalId,
          title: i.title,
          contentRef: i.contentRef,
          preview: i.preview,
          ...(i.recommended ? { recommended: true } : {}),
          ...(i.recommendation ? { recommendation: i.recommendation } : {}),
        }))
        batches.set(batchNo, { batchNo, state: 'open', items })
        break
      }
      case 'proposal.batch.closed': {
        const batch = batches.get(p.batchNo as number)
        if (batch && batch.state === 'open') batch.state = 'closed'
        break
      }
      case 'proposal.selected': {
        const batch = batches.get(p.batchNo as number)
        if (batch) {
          batch.state = 'selected'
          batch.selectedProposalId = p.proposalId as string
        }
        selectedProposal = { batchNo: p.batchNo as number, proposalId: p.proposalId as string, title: p.title as string }
        break
      }
      case 'thread.created': {
        thread = { threadId: p.threadId as string, cycles: [] }
        break
      }
      case 'cycle.started': {
        if (!thread) thread = { threadId: p.threadId as string, cycles: [] }
        if (!thread.cycles.some((c) => c.cycleNo === p.cycleNo)) {
          thread.cycles.push({
            cycleNo: p.cycleNo as number,
            status: 'open',
            ...(p.issueRefs ? { issueRefs: p.issueRefs as string[] } : {}),
            ...(p.previousVersion ? { previousVersion: p.previousVersion as string } : {}),
            topics: [],
          })
        }
        break
      }
      case 'agenda.set': {
        const cycle = findCycle(p.cycleNo as number)
        if (cycle) {
          for (const t of p.topics as Array<{ topicId: string; title: string; question?: string }>) {
            if (!cycle.topics.some((x) => x.topicId === t.topicId)) {
              cycle.topics.push({
                topicId: t.topicId,
                threadId: (p.threadId as string) ?? thread?.threadId ?? '',
                cycleNo: cycle.cycleNo,
                agendaIndex: cycle.topics.length,
                title: t.title,
                question: t.question ?? '',
                status: 'planned',
                rounds: [],
              })
            }
          }
        }
        break
      }
      case 'topic.opened': {
        const cycle = findCycle(p.cycleNo as number)
        const topic = ensureTopic(p.topicId as string, p.threadId as string, p.cycleNo as number)
        if (topic) {
          topic.title = p.title as string
          topic.question = p.question as string
          topic.agendaIndex = p.agendaIndex as number
          topic.status = 'open'
        }
        void cycle
        break
      }
      case 'round.opened': {
        const allTopics = thread?.cycles.flatMap((c) => c.topics) ?? []
        const topic = allTopics.find((t) => t.topicId === p.topicId)
        if (topic) {
          const order = p.order as Array<{ agentId: string; name: string; role: string }>
          const round: RoundView = {
            roundNo: p.roundNo as number,
            status: 'open',
            order: order.map((o) => ({ ...o })),
            seats: order.map((o, position): SeatView => ({ position, agentId: o.agentId, name: o.name, role: o.role, status: 'pending' })),
          }
          const existing = topic.rounds.find((r) => r.roundNo === p.roundNo)
          if (existing) Object.assign(existing, round)
          else topic.rounds.push(round)
        }
        break
      }
      case 'round.closed': {
        const allTopics = thread?.cycles.flatMap((c) => c.topics) ?? []
        const topic = allTopics.find((t) => t.topicId === p.topicId)
        const round = topic?.rounds.find((r) => r.roundNo === p.roundNo)
        if (round) {
          round.status = 'closed'
          round.consensus = p.consensus as string[]
          round.openIssues = p.openIssues as string[]
          round.outcome = p.outcome as RoundView['outcome']
          if (p.summaryRef) round.summaryRef = p.summaryRef as string
          if (p.summaryPreview) round.summaryPreview = p.summaryPreview as string
          if (p.nextRoundNo != null) round.nextRoundNo = p.nextRoundNo as number
        }
        break
      }
      case 'topic.closed': {
        const allTopics = thread?.cycles.flatMap((c) => c.topics) ?? []
        const topic = allTopics.find((t) => t.topicId === p.topicId)
        if (topic) {
          topic.status = 'closed'
          if (p.decisionId) topic.decision = decisions.find((d) => d.decisionId === p.decisionId)
        }
        break
      }
      case 'interaction.opened': {
        const view: InteractionView = {
          interactionId: p.interactionId as string,
          kind: p.kind as InteractionView['kind'],
          subjectId: p.subjectId as string,
          subjectVersion: p.subjectVersion as number,
          state: 'open',
          payload: (p.payload as Record<string, unknown>) ?? {},
          version: 1,
          openedAt: ev.at,
          openedSeq: ev.seq,
          canAnswer: !readonly,
        }
        interactions.set(view.interactionId, view)
        interactionOrder.push(view.interactionId)
        break
      }
      case 'interaction.resolved': {
        const view = interactions.get(p.interactionId as string)
        if (view) {
          view.state = p.state as InteractionView['state']
          view.resolvedAt = ev.at
          if (p.answer) view.answer = p.answer as Record<string, unknown>
          if (p.decisionId) view.decisionId = p.decisionId as string
          view.canAnswer = false
        }
        break
      }
      case 'decision.made': {
        const decision: DecisionView = {
          decisionId: p.decisionId as string,
          interactionId: p.interactionId as string,
          topicId: p.topicId as string,
          ...(p.optionId ? { optionId: p.optionId as string } : {}),
          text: p.text as string,
          ...(p.supersedes ? { supersedes: p.supersedes as string[] } : {}),
          atSeq: ev.seq,
          createdAt: ev.at,
        }
        decisions.push(decision)
        const tol = thread?.cycles.flatMap((c) => c.topics) ?? []
        const topic = tol.find((t) => t.topicId === decision.topicId)
        if (topic) topic.decision = decision
        break
      }
      case 'review.resolved': {
        const review = reviews.find((r) => r.reviewId === p.reviewId)
        if (review) {
          review.state = p.action === 'passed' ? 'passed' : p.action === 'ignored' ? 'ignored' : 'revise'
          if (p.selectedIssueIds) review.selectedIssueIds = p.selectedIssueIds as string[]
          if (p.additions) review.additions = p.additions as string[]
          if (p.ignoredIssueIds) review.ignoredIssueIds = p.ignoredIssueIds as string[]
          review.resolvedAt = ev.at
        }
        break
      }
      case 'artifact.published': {
        const kind = p.kind as ArtifactVersionView['kind']
        const view: ArtifactVersionView = {
          artifactId: p.artifactId as string,
          kind,
          versionNo: p.versionNo as number,
          versionId: p.versionId as string,
          versionLabel: p.versionLabel as string,
          hash: p.hash as string,
          path: p.path as string,
          publishState: p.publishState as ArtifactVersionView['publishState'],
          ...(p.sourceVersion ? { sourceVersion: p.sourceVersion as string } : {}),
          ...(p.parentVersionId ? { parentVersionId: p.parentVersionId as string } : {}),
          bodyRef: p.bodyRef as string,
          ...(p.explanationRef ? { explanationRef: p.explanationRef as string } : {}),
          title: p.title as string,
          publishedSeq: ev.seq,
          createdAt: ev.at,
        }
        const list = artifacts[kind]
        const idx = list.findIndex((v) => v.versionNo === view.versionNo)
        if (idx >= 0) list[idx] = view
        else list.push(view)
        break
      }
      case 'review.submitted': {
        const view: ReviewView = {
          reviewId: p.reviewId as string,
          scope: p.scope as ReviewView['scope'],
          subjectVersion: p.subjectVersion as string,
          ...(p.artifactVersionId ? { artifactVersionId: p.artifactVersionId as string } : {}),
          ...(p.artifactVersionLabel ? { artifactVersionLabel: p.artifactVersionLabel as string } : {}),
          ...(p.changeSetId ? { changeSetId: p.changeSetId as string } : {}),
          issues: (p.issues as ReviewIssue[]).map((i) => ({ ...i })),
          state: 'pending',
          createdAt: ev.at,
        }
        const idx = reviews.findIndex((r) => r.reviewId === view.reviewId)
        if (idx >= 0) reviews[idx] = view
        else reviews.push(view)
        break
      }
      case 'task.plan.published': {
        const list = p.tasks as Array<Record<string, unknown>>
        const incomingIds = new Set(list.map((t) => t.taskId as string))
        for (const t of list) {
          const taskId = t.taskId as string
          const existing = tasks.get(taskId)
          const view: TaskView = {
            taskId,
            revision: t.revision as number,
            title: t.title as string,
            objective: t.objective as string,
            requirements: (t.requirements as string[]) ?? [],
            designRefs: (t.designRefs as string[]) ?? [],
            dependencies: (t.dependencies as string[]) ?? [],
            ownerAgentId: t.ownerAgentId as string,
            readPaths: (t.readPaths as string[]) ?? [],
            writePaths: (t.writePaths as string[]) ?? [],
            handoff: (t.handoff as string) ?? '',
            acceptanceNotes: (t.acceptanceNotes as string) ?? '',
            priority: (t.priority as number) ?? 50,
            status: (t.status as TaskView['status']) ?? 'planned',
            ...(t.nodeId ? { nodeId: t.nodeId as string } : {}),
            ...(existing?.acknowledgedAt ? { acknowledgedAt: existing.acknowledgedAt } : {}),
            ...(existing?.completedAt ? { completedAt: existing.completedAt } : {}),
          }
          if (!existing) taskOrder.push(taskId)
          tasks.set(taskId, view)
        }
        void incomingIds
        break
      }
      case 'task.changed': {
        const taskId = p.taskId as string
        const task = tasks.get(taskId)
        if (task) {
          task.status = p.status as TaskView['status']
          task.revision = p.revision as number
          if (p.ownerAgentId) task.ownerAgentId = p.ownerAgentId as string
          if (p.nodeId) task.nodeId = p.nodeId as string
        } else {
          // 理论上 task.plan.published 先到；缺失时以最小信息占位
          taskOrder.push(taskId)
          tasks.set(taskId, {
            taskId,
            revision: p.revision as number,
            title: taskId,
            objective: '',
            requirements: [],
            designRefs: [],
            dependencies: [],
            ownerAgentId: (p.ownerAgentId as string) ?? '',
            readPaths: [],
            writePaths: [],
            handoff: '',
            acceptanceNotes: '',
            priority: 50,
            status: p.status as TaskView['status'],
            ...(p.nodeId ? { nodeId: p.nodeId as string } : {}),
          })
        }
        break
      }
      case 'task.acknowledged': {
        const task = tasks.get(p.taskId as string)
        if (task) task.acknowledgedAt = ev.at
        break
      }
      case 'task.handoff': {
        const task = tasks.get(p.taskId as string)
        if (task) task.completedAt = ev.at
        break
      }
      case 'task.message': {
        break
      }
      case 'command.started': {
        const commandId = p.commandId as string
        if (!commandId) break
        const view: CommandView = {
          commandId,
          approvalId: (p.approvalId as string) ?? '',
          ...(p.agentId ? { agentId: p.agentId as string } : {}),
          ...(p.taskId ? { taskId: p.taskId as string } : {}),
          ...(p.taskRevision != null ? { taskRevision: p.taskRevision as number } : {}),
          command: redactSecrets(String(p.command ?? '')),
          cwd: String(p.cwd ?? ''),
          state: 'running',
          startedAt: ev.at,
        }
        commands.set(commandId, view)
        if (!commandOrder.includes(commandId)) commandOrder.push(commandId)
        break
      }
      case 'command.output': {
        const view = commands.get(p.commandId as string)
        if (!view || view.state !== 'running' || typeof p.chunk !== 'string') break
        const text = (view.outputPreview ?? '') + redactSecrets(p.chunk)
        view.outputPreview = text.slice(0, 600)
        if (p.truncated || text.length > 600) view.outputTruncated = true
        break
      }
      case 'command.exited': {
        const commandId = p.commandId as string
        if (!commandId) break
        const existing = commands.get(commandId)
        const view: CommandView = existing ?? {
          commandId,
          approvalId: '',
          command: '',
          cwd: '',
          state: 'exited',
        }
        view.state = (p.state as CommandView['state']) ?? 'exited'
        if (p.exitCode !== undefined) view.exitCode = p.exitCode as number | null
        if (p.signal !== undefined) view.signal = p.signal as string | null
        if (typeof p.outputPreview === 'string') view.outputPreview = redactSecrets(p.outputPreview)
        if (typeof p.outputTruncated === 'boolean') view.outputTruncated = p.outputTruncated
        if (typeof p.durationMs === 'number') view.durationMs = p.durationMs
        view.endedAt = ev.at
        if (!existing) {
          commands.set(commandId, view)
          if (!commandOrder.includes(commandId)) commandOrder.push(commandId)
        }
        break
      }
      case 'command.unknown': {
        const commandId = p.commandId as string
        if (!commandId) break
        const existing = commands.get(commandId)
        if (existing) {
          existing.state = 'unknown'
          existing.reason = redactSecrets(String(p.reason ?? '命令结果未知'))
          existing.endedAt = ev.at
        } else {
          const view: CommandView = {
            commandId,
            approvalId: '',
            command: '',
            cwd: '',
            state: 'unknown',
            reason: redactSecrets(String(p.reason ?? '命令结果未知')),
            endedAt: ev.at,
          }
          commands.set(commandId, view)
          if (!commandOrder.includes(commandId)) commandOrder.push(commandId)
        }
        break
      }
      case 'approval.requested': {
        if (p.sessionId && p.callId) {
          const tool = tools.get(toolKey(p.sessionId, p.callId))
          if (tool?.name === 'shell') tool.approvalId = p.approvalId as string
        }
        const view: ApprovalView = {
          approvalId: p.approvalId as string,
          kind: p.kind as ApprovalView['kind'],
          ...(p.kind === 'shell' && config.shell.terminal ? { terminal: config.shell.terminal } : {}),
          ...(p.workspaceId ? { workspaceId: p.workspaceId as string } : {}),
          ...(ev.runId ? { runId: ev.runId } : {}),
          ...(p.agentId ? { agentId: p.agentId as string } : {}),
          ...(p.taskId ? { taskId: p.taskId as string } : {}),
          ...(p.taskRevision != null ? { taskRevision: p.taskRevision as number } : {}),
          command: redactSecrets(p.command as string),
          cwd: p.cwd as string,
          purpose: p.purpose as string,
          timeoutSec: p.timeoutSec as number,
          state: 'pending',
          createdAt: ev.at,
        }
        // 同一审批可能被重新发出（如暂停中“全部批准”被退回待审后恢复/重发 requested）：
        // 覆盖视图但不要重复登记顺序，避免快照/待办计数出现重复 approvalId。
        approvals.set(view.approvalId, view)
        if (!approvalOrder.includes(view.approvalId)) approvalOrder.push(view.approvalId)
        break
      }
      case 'approval.resolved': {
        const view = approvals.get(p.approvalId as string)
        if (view) {
          view.state = p.state as ApprovalView['state']
          if (p.decision) view.decision = p.decision as ApprovalView['decision']
          else if (p.state === 'stale') {
            // 失效审批不保留旧处置（重启/关闭全部批准退回待审时尤其如此）
            delete view.decision
          }
          if (p.decision === 'auto' || p.decision === 'all_for_run' || (p.actor === 'system' && p.state === 'granted')) view.auto = true
          if (p.reason) view.reason = redactSecrets(p.reason as string)
          view.resolvedAt = ev.at
        }
        break
      }
      case 'command.started': {
        const ap = approvals.get(p.approvalId as string)
        if (ap && ap.state === 'granted') ap.state = 'consumed'
        break
      }
      case 'changes.updated': {
        const view: ChangeSetView = {
          changeSetId: p.changeSetId as string,
          versionNo: p.versionNo as number,
          files: (p.files as ChangeSetView['files']).map((f) => ({
            ...f,
            ...(f.diffRef ? {} : {}),
          })),
          counts: p.counts as ChangeSetView['counts'],
          complete: p.complete as boolean,
          ...(p.label ? { label: p.label as string } : {}),
          scannedAt: p.scannedAt as string,
          ...(p.baselineHead !== undefined ? { baselineHead: p.baselineHead as string | null } : {}),
        }
        const idx = changes.findIndex((c) => c.changeSetId === view.changeSetId)
        if (idx >= 0) changes[idx] = view
        else changes.push(view)
        break
      }
      case 'shell.policy.changed': {
        config = { ...config, shellPolicy: (p.policy as RunConfig['shellPolicy']) ?? config.shellPolicy }
        break
      }
      case 'delivery.recorded': {
        deliveries.push({
          runId: ev.runId,
          deliveryId: p.deliveryId as string,
          ...(p.changeSetId ? { changeSetId: p.changeSetId as string } : {}),
          artifactVersions: (p.artifactVersions as DeliveryView['artifactVersions']) ?? [],
          taskStatuses: (p.taskStatuses as DeliveryView['taskStatuses']) ?? [],
          reviewIds: (p.reviewIds as string[]) ?? [],
          ignoredIssueIds: (p.ignoredIssueIds as string[]) ?? [],
          verification: (p.verification as DeliveryView['verification']) ?? { testsRun: false },
          recordedAt: (p.recordedAt as string) ?? ev.at,
        })
        break
      }
      default:
        break
    }
  }

  // 5. 收尾：活动时长、readOnly、canAnswer、节点顺序
  const asOfMs = asOfSeq > 0 ? atMs(contiguous[contiguous.length - 1]!.at) : atMs(startedAt)
  const nowMs = readonly || asOfSeq < run.lastSeq ? asOfMs : now.getTime()
  const activeMs = Math.round(activeAccum + (activeSince != null ? Math.max(0, nowMs - activeSince) : 0))
  const effectiveEnd = endedAt
  const endMs = effectiveEnd ? atMs(effectiveEnd) : nowMs
  const elapsedMs = Math.max(0, Math.round(endMs - atMs(startedAt)))
  const isTerminal = status === 'completed' || status === 'cancelled' || status === 'failed'
  const readOnly = readonly || isTerminal || asOfSeq < run.lastSeq

  for (const view of interactions.values()) {
    view.canAnswer = view.state === 'open' && !readOnly
  }

  const nodeList = [...nodes.values()].sort((a, b) => a.order - b.order).map((n) => n.view)
  const attempts: ProjectedRun['attempts'] = {}
  for (const [nodeId, n] of nodes) attempts[nodeId] = n.attempts.map((a) => ({ ...a }))

  const taskList = taskOrder.map((id) => {
    const task = tasks.get(id)!
    const owner = agents.get(task.ownerAgentId)
    return { ...task, ...(owner ? { ownerName: owner.name } : {}) }
  })

  const snapshot: RunSnapshot = {
    runId: run.runId,
    title,
    idea,
    workspaceId,
    workspaceLabel,
    status,
    phase,
    version: run.version,
    readOnly,
    startedAt,
    endedAt: effectiveEnd,
    elapsedMs,
    activeMs,
    stopReason,
    lastSeq: run.lastSeq,
    asOfSeq,
    integrity,
    missingRanges: integrity === 'partial' ? missingRanges : [],
    maxRounds,
    modelRef,
    config,
    selectedProposal,
    agents: [...agents.values()],
    proposals: {
      batches: [...batches.values()].sort((a, b) => a.batchNo - b.batchNo),
      selected: selectedProposal,
    },
    thread,
    interactions: interactionOrder.map((id) => interactions.get(id)!).filter(Boolean),
    approvals: approvalOrder.map((id) => approvals.get(id)!).filter(Boolean),
    commands: commandOrder.map((id) => commands.get(id)!).filter(Boolean),
    nodes: nodeList,
    artifacts,
    reviews,
    tasks: taskList,
    changes,
    decisions,
    deliveries,
    usage,
  }

  return {
    snapshot,
    messages,
    tools: toolOrder.map((id) => tools.get(id)!).filter(Boolean),
    attempts,
    missingRanges,
    asOfSeq,
  }
}

export { PHASES }
