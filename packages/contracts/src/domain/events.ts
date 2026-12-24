import { z } from 'zod'
import {
  AGENT_ROLES,
  APPROVAL_DECISIONS,
  APPROVAL_KINDS,
  APPROVAL_STATES,
  ARTIFACT_KINDS,
  CHANGE_TYPES,
  COMMAND_STATES,
  INTERACTION_KINDS,
  INTERACTION_STATES,
  NODE_KINDS,
  NODE_STATUSES,
  PHASES,
  REVIEW_SCOPES,
  RUN_STATUSES,
  SHELL_POLICIES,
  TASK_MESSAGE_KINDS,
  TASK_STATUSES,
} from './status.js'
import {
  actorRefSchema,
  artifactVersionRefSchema,
  changeFileSummarySchema,
  deliveryRecordSchema,
  modelRefSchema,
  orderEntrySchema,
  reviewIssueSchema,
  runConfigSchema,
  taskSnapshotSchema,
  usageSchema,
} from './common.js'

/** 事件协议版本。出现不兼容字段时递增，历史投影按版本处理。 */
export const EVENT_SCHEMA_VERSION = 1

export const EVENT_FAMILIES = [
  'run',
  'baseline',
  'node',
  'agent',
  'message',
  'tool',
  'meeting',
  'interaction',
  'artifact',
  'review',
  'task',
  'approval',
  'command',
  'changes',
  'delivery',
  'context',
  'usage',
] as const

export type EventFamily = (typeof EVENT_FAMILIES)[number]

export interface EventDef<S extends z.ZodType = z.ZodType> {
  kind: string
  family: EventFamily
  description: string
  payload: S
}

function def<S extends z.ZodType>(kind: string, family: EventFamily, description: string, payload: S): EventDef<S> {
  return { kind, family, description, payload }
}

const id = z.string().min(1)
const isoTime = z.string().min(1)
const preview = z.string().max(600)

export const agendaSetSchema = z.object({
  threadId: id,
  cycleNo: z.number().int().min(1),
  topics: z.array(z.object({ topicId: id, title: id, question: z.string().optional(), issueRefs: z.array(id).optional() })),
})

const issueInput = z.object({
  issueId: id,
  location: id,
  title: id,
  impact: id,
  evidence: id,
  suggestion: id,
  severity: reviewIssueSchema.shape.severity,
  origin: reviewIssueSchema.shape.origin,
})

const issueWithoutId = z.object({
  location: id,
  title: id,
  impact: id,
  evidence: id,
  suggestion: id,
  severity: reviewIssueSchema.shape.severity,
  origin: reviewIssueSchema.shape.origin,
})

export const EVENT_DEFS = [
  // ── run ──
  def('run.created', 'run', '创建运行：保存原始意图与冻结配置', z.object({
    title: id,
    workspaceId: id,
    workspaceLabel: id,
    idea: id,
    maxRounds: z.number().int().min(1),
    modelRef: modelRefSchema,
    config: runConfigSchema,
  })),
  def('run.status', 'run', '非终态生命周期状态变化', z.object({
    from: z.enum(RUN_STATUSES),
    to: z.enum(RUN_STATUSES),
    reason: z.string().optional(),
  })),
  def('run.phase', 'run', '业务阶段转换', z.object({
    from: z.enum(PHASES),
    to: z.enum(PHASES),
    topicId: z.string().optional(),
    threadId: z.string().optional(),
    cycleNo: z.number().int().optional(),
    roundNo: z.number().int().optional(),
  })),
  def('run.completed', 'run', '运行交付完成', z.object({ reason: z.string().optional() })),
  def('run.cancelled', 'run', '运行已取消', z.object({ reason: z.string().optional() })),
  def('run.failed', 'run', '运行不可恢复失败', z.object({ reason: z.string(), errorCode: z.string().optional() })),
  def('baseline.captured', 'baseline', '运行开始基线已记录', z.object({
    fileCount: z.number().int().min(0),
    head: z.string().nullable(),
    dirty: z.boolean(),
    worktreeHash: z.string(),
  })),
  def('baseline.failed', 'baseline', '基线采集失败', z.object({ reason: z.string() })),

  // ── node ──
  def('node.started', 'node', '节点实例开始', z.object({
    nodeId: id,
    kind: z.enum(NODE_KINDS),
    title: id,
    parentId: z.string().optional(),
    attemptId: id,
    attemptNo: z.number().int().min(1),
    agentId: z.string().optional(),
    role: z.string().optional(),
    taskId: z.string().optional(),
    topicId: z.string().optional(),
    threadId: z.string().optional(),
    cycleNo: z.number().int().optional(),
    roundNo: z.number().int().optional(),
  })),
  def('node.finished', 'node', '节点实例完成', z.object({
    nodeId: id,
    attemptId: id,
    status: z.enum(NODE_STATUSES),
    summary: z.string().optional(),
  })),

  // ── agent / context / usage ──
  def('agent.created', 'agent', '创建 Agent 与会话', z.object({
    agentId: id,
    role: z.enum(AGENT_ROLES),
    name: id,
    sessionId: id,
    templateId: z.string().optional(),
    templateRevision: z.number().int().optional(),
    temporary: z.boolean().optional(),
    taskId: z.string().optional(),
  })),
  def('agent.turn.started', 'agent', '一次模型回合开始', z.object({
    agentId: id,
    sessionId: id,
    role: z.enum(AGENT_ROLES),
    phase: z.enum(PHASES),
    turnId: z.string().optional(),
    modelRef: modelRefSchema.optional(),
    thinking: z.boolean().optional(),
  })),
  def('agent.thinking', 'agent', '模型思考状态变化（仅状态，不含推理正文）', z.object({
    agentId: id,
    active: z.boolean(),
  })),
  def('agent.turn.finished', 'agent', '一次模型回合结束', z.object({
    agentId: id,
    sessionId: id,
    role: z.enum(AGENT_ROLES),
    phase: z.enum(PHASES),
    status: z.enum(['completed', 'suspended', 'failed', 'cancelled', 'waiting']),
    reason: z.string().optional(),
  })),
  def('context.compacted', 'context', '会话上下文压缩检查点', z.object({
    sessionId: id,
    agentId: id,
    checkpointId: id,
    fromOrdinal: z.number().int().min(0),
    toOrdinal: z.number().int().min(0),
    beforeTokens: z.number().int().min(0),
    afterTokens: z.number().int().min(0),
  })),
  def('usage.updated', 'usage', '模型用量结算', z.object({
    sessionId: id,
    agentId: id,
    requestId: id,
    modelRef: modelRefSchema,
    inputTokens: z.number().int().min(0),
    outputTokens: z.number().int().min(0),
    cachedTokens: z.number().int().min(0).nullable().optional(),
  })),

  // ── message / tool ──
  def('message.delta', 'message', '助手正文流增量', z.object({
    messageId: id,
    sessionId: id,
    agentId: id,
    role: z.enum(AGENT_ROLES),
    offset: z.number().int().min(0),
    delta: z.string(),
  })),
  def('message.completed', 'message', '消息完成（公开发言、总结、交接等）', z.object({
    messageId: id,
    sessionId: id,
    agentId: id,
    role: z.enum(AGENT_ROLES),
    kind: z.enum(['speech', 'round_summary', 'execution_summary', 'handoff', 'analysis']),
    thinkingSummary: z.boolean().optional(),
    visibility: z.enum(['public', 'private']),
    complete: z.boolean(),
    ordinal: z.number().int().min(0),
    contentRef: id,
    preview,
    speakerName: z.string().optional(),
    threadId: z.string().optional(),
    topicId: z.string().optional(),
    roundNo: z.number().int().optional(),
    seatPosition: z.number().int().optional(),
    taskId: z.string().optional(),
  })),
  def('tool.requested', 'tool', '工具调用请求', z.object({
    toolCallId: id,
    callId: id,
    agentId: id,
    sessionId: id,
    name: id,
    summary: preview,
    argumentsPreview: preview,
    taskId: z.string().optional(),
  })),
  def('tool.finished', 'tool', '工具调用结束', z.object({
    toolCallId: id,
    callId: id,
    agentId: id,
    sessionId: id,
    name: id,
    status: z.enum(['ok', 'error', 'denied', 'pending', 'unknown']),
    resultPreview: preview.optional(),
    errorCode: z.string().optional(),
    errorMessage: z.string().optional(),
    taskId: z.string().optional(),
  })),

  // ── meeting ──
  def('proposal.batch.published', 'meeting', '发布一批 1～3 个备选方案', z.object({
    batchNo: z.number().int().min(1),
    items: z.array(z.object({
      proposalId: id,
      title: id,
      contentRef: id,
      preview,
      recommended: z.boolean().optional(),
    })).min(1).max(3),
  })),
  def('proposal.batch.closed', 'meeting', '关闭方案批次', z.object({
    batchNo: z.number().int().min(1),
    reason: z.enum(['feedback', 'selected']),
  })),
  def('proposal.selected', 'meeting', '用户确认方案', z.object({
    batchNo: z.number().int().min(1),
    proposalId: id,
    title: id,
  })),
  def('thread.created', 'meeting', '创建会议线程', z.object({ threadId: id })),
  def('cycle.started', 'meeting', '开始会议批次（复议共享 thread）', z.object({
    threadId: id,
    cycleNo: z.number().int().min(1),
    issueRefs: z.array(z.string()).optional(),
    previousVersion: z.string().optional(),
  })),
  def('agenda.set', 'meeting', '设置本轮议程', agendaSetSchema),
  def('topic.opened', 'meeting', '开启议题', z.object({
    threadId: id,
    cycleNo: z.number().int().min(1),
    topicId: id,
    title: id,
    question: id,
    agendaIndex: z.number().int().min(0),
    order: z.array(orderEntrySchema).min(1),
  })),
  def('round.opened', 'meeting', '开始一轮讨论', z.object({
    topicId: id,
    threadId: z.string().optional(),
    cycleNo: z.number().int().optional(),
    roundNo: z.number().int().min(1),
    order: z.array(orderEntrySchema).min(1),
  })),
  def('round.closed', 'meeting', '一轮讨论总结', z.object({
    topicId: id,
    roundNo: z.number().int().min(1),
    consensus: z.array(z.string()),
    openIssues: z.array(z.string()),
    outcome: z.enum(['converged', 'continue', 'decision_required']),
    summaryRef: z.string().optional(),
    summaryPreview: preview.optional(),
    nextRoundNo: z.number().int().optional(),
  })),
  def('topic.closed', 'meeting', '议题结束', z.object({
    topicId: id,
    outcome: z.enum(['converged', 'decided']),
    decisionId: z.string().optional(),
  })),

  // ── interaction ──
  def('interaction.opened', 'interaction', '打开需用户处理的一次性表单', z.object({
    interactionId: id,
    kind: z.enum(INTERACTION_KINDS),
    subjectId: id,
    subjectVersion: z.number().int().min(1),
    payload: z.record(z.string(), z.unknown()),
  })),
  def('interaction.resolved', 'interaction', '表单被消费或关闭', z.object({
    interactionId: id,
    kind: z.enum(INTERACTION_KINDS),
    state: z.enum(INTERACTION_STATES),
    answer: z.record(z.string(), z.unknown()).optional(),
    decisionId: z.string().optional(),
    resolvedBy: z.enum(['user', 'system']),
    reason: z.string().optional(),
  })),
  def('decision.made', 'interaction', '用户对议题作出不可变决定', z.object({
    decisionId: id,
    interactionId: id,
    topicId: id,
    optionId: z.string().optional(),
    text: id,
    supersedes: z.array(z.string()).optional(),
  })),
  def('review.resolved', 'interaction', '用户对审查意见的处置', z.object({
    reviewId: id,
    scope: z.enum(REVIEW_SCOPES),
    action: z.enum(['passed', 'ignored', 'revise']),
    selectedIssueIds: z.array(z.string()).optional(),
    additions: z.array(z.string()).optional(),
    ignoredIssueIds: z.array(z.string()).optional(),
    artifactVersionId: z.string().optional(),
    changeSetId: z.string().optional(),
    cycleNo: z.number().int().optional(),
  })),

  // ── artifact / review ──
  def('artifact.published', 'artifact', '发布不可变文档版本并同步公开文件', z.object({
    artifactId: id,
    kind: z.enum(ARTIFACT_KINDS),
    versionNo: z.number().int().min(1),
    versionId: id,
    versionLabel: id,
    hash: id,
    path: id,
    publishState: z.enum(['published', 'relocated', 'versioned']),
    sourceVersion: z.string().optional(),
    parentVersionId: z.string().optional(),
    bodyRef: id,
    title: id,
    explanationRef: z.string().optional(),
  })),
  def('artifact.publish_failed', 'artifact', '文档发布校验或写入失败', z.object({
    kind: z.enum(['requirements', 'design', 'tasks']),
    reason: z.string(),
  })),
  def('review.submitted', 'review', '审查者提交问题清单', z.object({
    reviewId: id,
    scope: z.enum(REVIEW_SCOPES),
    subjectVersion: id,
    artifactVersionId: z.string().optional(),
    artifactVersionLabel: z.string().optional(),
    changeSetId: z.string().optional(),
    issues: z.array(issueInput),
  })),

  // ── task / approval / command / changes / delivery ──
  def('task.plan.published', 'task', '发布任务图与 task.md', z.object({
    graphVersion: z.number().int().min(1),
    reason: z.enum(['initial', 'fix', 'revise']),
    tasks: z.array(taskSnapshotSchema),
    taskDocVersion: z.number().int().min(1).optional(),
    taskDocVersionId: z.string().optional(),
    reviewId: z.string().optional(),
  })),
  def('task.changed', 'task', '任务状态或版本变化', z.object({
    taskId: id,
    revision: z.number().int().min(1),
    status: z.enum(TASK_STATUSES),
    ownerAgentId: z.string().optional(),
    nodeId: z.string().optional(),
    reason: z.string().optional(),
  })),
  def('task.message', 'task', '父子定向信件投递', z.object({
    messageId: id,
    taskId: z.string().optional(),
    taskRevision: z.number().int().optional(),
    from: id,
    to: id,
    kind: z.enum(TASK_MESSAGE_KINDS),
    replyTo: z.string().optional(),
    requiresReply: z.boolean(),
    bodyRef: id,
    bodyPreview: preview,
    refs: z.array(z.string()).optional(),
    inboxSeq: z.number().int().min(1),
  })),
  def('task.acknowledged', 'task', '执行者确认当前任务版本', z.object({
    messageId: id,
    taskId: id,
    taskRevision: z.number().int().min(1),
    agentId: id,
    understoodScope: z.array(z.string()),
    handoff: z.string().optional(),
  })),
  def('task.handoff', 'task', '执行者交接任务', z.object({
    taskId: id,
    taskRevision: z.number().int().min(1),
    agentId: id,
    changedPaths: z.array(z.string()),
    summary: z.string(),
    remaining: z.string().optional(),
    refs: z.array(z.string()).optional(),
    handoffMessageId: z.string().optional(),
  })),
  def('approval.requested', 'approval', '请求 Shell 或初始化审批', z.object({
    approvalId: id,
    kind: z.enum(APPROVAL_KINDS),
    sessionId: id.optional(),
    callId: id.optional(),
    workspaceId: z.string().optional(),
    agentId: z.string().optional(),
    taskId: z.string().optional(),
    taskRevision: z.number().int().optional(),
    command: id,
    cwd: id,
    purpose: z.string(),
    timeoutSec: z.number().int().min(1),
  })),
  def('approval.resolved', 'approval', '审批处置', z.object({
    approvalId: id,
    state: z.enum(APPROVAL_STATES),
    decision: z.enum([...APPROVAL_DECISIONS, 'auto'] as const).optional(),
    actor: z.enum(['user', 'system']),
    reason: z.string().optional(),
  })),
  def('shell.policy.changed', 'approval', '运行级 Shell 审批策略变化', z.object({
    policy: z.enum(SHELL_POLICIES),
    affectedApprovalIds: z.array(z.string()).optional(),
  })),
  def('command.started', 'command', '命令开始执行', z.object({
    commandId: id,
    approvalId: id,
    agentId: z.string().optional(),
    taskId: z.string().optional(),
    command: id,
    cwd: id,
    pid: z.number().int().optional(),
  })),
  def('command.output', 'command', '命令输出片段', z.object({
    commandId: id,
    stream: z.enum(['stdout', 'stderr']),
    chunk: z.string(),
    truncated: z.boolean().optional(),
  })),
  def('command.exited', 'command', '命令结束并记录结果', z.object({
    commandId: id,
    exitCode: z.number().int().nullable(),
    signal: z.string().nullable(),
    state: z.enum(COMMAND_STATES),
    outputRef: z.string().optional(),
    outputPreview: preview.optional(),
    durationMs: z.number().int().min(0).optional(),
  })),
  def('command.unknown', 'command', '命令结果无法确认', z.object({
    commandId: id,
    reason: z.string(),
  })),
  def('changes.updated', 'changes', '记录一个文件变更集版本', z.object({
    changeSetId: id,
    versionNo: z.number().int().min(1),
    files: z.array(changeFileSummarySchema),
    counts: z.object({
      added: z.number().int().min(0),
      modified: z.number().int().min(0),
      deleted: z.number().int().min(0),
      renamed: z.number().int().min(0),
      binary: z.number().int().min(0),
      unconfirmed: z.number().int().min(0),
    }),
    complete: z.boolean(),
    label: z.string().optional(),
    scannedAt: z.string(),
    baselineHead: z.string().nullable().optional(),
  })),
  def('delivery.recorded', 'delivery', '冻结交付记录并释放运行名额', deliveryRecordSchema.extend({
    artifactVersions: z.array(artifactVersionRefSchema),
  })),
] as const

export type EventDefs = typeof EVENT_DEFS

export type EventKind = EventDefs[number]['kind']

type DefOf<K extends EventKind> = Extract<EventDefs[number], { kind: K }>

export type EventPayload<K extends EventKind> = z.infer<DefOf<K>['payload']>

export const EVENT_DEF_MAP: Record<EventKind, EventDef> = Object.fromEntries(
  EVENT_DEFS.map((d) => [d.kind, d as EventDef]),
) as Record<EventKind, EventDef>

export const EVENT_KINDS = EVENT_DEFS.map((d) => d.kind) as EventKind[]

export function eventFamilyOf(kind: string): EventFamily | 'unknown' {
  const d = EVENT_DEF_MAP[kind as EventKind]
  return d ? d.family : 'unknown'
}

/** 事件信封，SSE data 与历史时间线共用。 */
export const eventEnvelopeSchema = z.object({
  schema: z.number().int().min(1),
  runId: z.string().min(1),
  seq: z.number().int().min(1),
  kind: z.string().min(1),
  nodeId: z.string().optional(),
  attemptId: z.string().optional(),
  agentId: z.string().optional(),
  at: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
})
export type EventEnvelope = z.infer<typeof eventEnvelopeSchema>

export function parseEventPayload<K extends EventKind>(kind: K, payload: unknown): EventPayload<K> {
  const def = EVENT_DEF_MAP[kind]
  const result = def.payload.safeParse(payload)
  if (!result.success) {
    throw new Error(`事件 ${kind} 的负载不符合 Schema：${result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
  }
  return result.data as EventPayload<K>
}

export { issueWithoutId }
