import { z } from 'zod'
import {
  AGENT_ROLES,
  APPROVAL_KINDS,
  APPROVAL_STATES,
  ARTIFACT_KINDS,
  INTERACTION_KINDS,
  INTERACTION_STATES,
  NODE_KINDS,
  NODE_STATUSES,
  PHASES,
  RUN_STATUSES,
  SHELL_POLICIES,
  TASK_MESSAGE_KINDS,
  TASK_STATUSES,
  type ApprovalDecision,
  type ArtifactKind,
  type InteractionKind,
} from './status.js'
import {
  actorRefSchema,
  artifactVersionRefSchema,
  changeFileSummarySchema,
  deliveryRecordSchema,
  modelRefSchema,
  reviewIssueSchema,
  runConfigSchema,
  taskSnapshotSchema,
  usageSchema,
  type ModelRef,
  type UsageSummary,
} from './common.js'

export const nodeViewSchema = z.object({
  nodeId: z.string(),
  kind: z.enum(NODE_KINDS),
  title: z.string(),
  parentId: z.string().optional(),
  status: z.enum(NODE_STATUSES),
  attemptId: z.string(),
  attemptNo: z.number().int().min(1),
  agentId: z.string().optional(),
  role: z.string().optional(),
  taskId: z.string().optional(),
  topicId: z.string().optional(),
  threadId: z.string().optional(),
  cycleNo: z.number().int().optional(),
  roundNo: z.number().int().optional(),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  summary: z.string().optional(),
})
export type NodeView = z.infer<typeof nodeViewSchema>

export const attemptViewSchema = z.object({
  attemptId: z.string(),
  attemptNo: z.number().int().min(1),
  status: z.enum(NODE_STATUSES),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  agentId: z.string().optional(),
  role: z.string().optional(),
})
export type AttemptView = z.infer<typeof attemptViewSchema>

export const proposalItemViewSchema = z.object({
  proposalId: z.string(),
  title: z.string(),
  contentRef: z.string(),
  preview: z.string(),
  recommended: z.boolean().optional(),
  recommendation: z.string().optional(),
})
export type ProposalItemView = z.infer<typeof proposalItemViewSchema>

export const proposalBatchViewSchema = z.object({
  batchNo: z.number().int().min(1),
  state: z.enum(['open', 'closed', 'selected']),
  items: z.array(proposalItemViewSchema),
  selectedProposalId: z.string().optional(),
})
export type ProposalBatchView = z.infer<typeof proposalBatchViewSchema>

export const seatViewSchema = z.object({
  position: z.number().int().min(0),
  agentId: z.string(),
  name: z.string(),
  role: z.string(),
  status: z.enum(['pending', 'done', 'failed', 'incomplete']),
  messageId: z.string().optional(),
})
export type SeatView = z.infer<typeof seatViewSchema>

export const roundViewSchema = z.object({
  roundNo: z.number().int().min(1),
  status: z.enum(['open', 'closed']),
  order: z.array(actorRefSchema),
  seats: z.array(seatViewSchema).default([]),
  consensus: z.array(z.string()).optional(),
  openIssues: z.array(z.string()).optional(),
  outcome: z.enum(['converged', 'continue', 'decision_required']).optional(),
  summaryRef: z.string().optional(),
  summaryPreview: z.string().optional(),
  nextRoundNo: z.number().int().optional(),
})
export type RoundView = z.infer<typeof roundViewSchema>

export const decisionViewSchema = z.object({
  decisionId: z.string(),
  interactionId: z.string(),
  topicId: z.string(),
  optionId: z.string().optional(),
  text: z.string(),
  supersedes: z.array(z.string()).optional(),
  atSeq: z.number().int().min(1),
  createdAt: z.string(),
})
export type DecisionView = z.infer<typeof decisionViewSchema>

export const topicViewSchema = z.object({
  topicId: z.string(),
  threadId: z.string(),
  cycleNo: z.number().int().min(1),
  agendaIndex: z.number().int().min(0),
  title: z.string(),
  question: z.string(),
  status: z.enum(['planned', 'open', 'closed']),
  rounds: z.array(roundViewSchema).default([]),
  decision: decisionViewSchema.optional(),
})
export type TopicView = z.infer<typeof topicViewSchema>

export const cycleViewSchema = z.object({
  cycleNo: z.number().int().min(1),
  status: z.enum(['open', 'closed']),
  issueRefs: z.array(z.string()).optional(),
  previousVersion: z.string().optional(),
  topics: z.array(topicViewSchema).default([]),
})
export type CycleView = z.infer<typeof cycleViewSchema>

export const threadViewSchema = z.object({
  threadId: z.string(),
  cycles: z.array(cycleViewSchema).default([]),
})
export type ThreadView = z.infer<typeof threadViewSchema>

export const interactionViewSchema = z.object({
  interactionId: z.string(),
  kind: z.enum(INTERACTION_KINDS),
  subjectId: z.string(),
  subjectVersion: z.number().int().min(1),
  state: z.enum(INTERACTION_STATES),
  payload: z.record(z.string(), z.unknown()),
  version: z.number().int().min(1),
  openedAt: z.string(),
  openedSeq: z.number().int().min(1),
  resolvedAt: z.string().optional(),
  answer: z.record(z.string(), z.unknown()).optional(),
  decisionId: z.string().optional(),
  canAnswer: z.boolean(),
})
export type InteractionView = z.infer<typeof interactionViewSchema>

export const approvalViewSchema = z.object({
  terminal: z.string().optional(),
  approvalId: z.string(),
  kind: z.enum(APPROVAL_KINDS),
  runId: z.string().optional(),
  workspaceId: z.string().optional(),
  agentId: z.string().optional(),
  taskId: z.string().optional(),
  taskRevision: z.number().int().optional(),
  command: z.string(),
  cwd: z.string(),
  purpose: z.string(),
  timeoutSec: z.number().int().min(1),
  state: z.enum(APPROVAL_STATES),
  decision: z.enum(['once', 'deny', 'all_for_run', 'auto']).optional(),
  auto: z.boolean().optional(),
  commandId: z.string().optional(),
  createdAt: z.string(),
  resolvedAt: z.string().optional(),
  reason: z.string().optional(),
})
export type ApprovalView = z.infer<typeof approvalViewSchema>

export const artifactVersionViewSchema = z.object({
  artifactId: z.string(),
  kind: z.enum(ARTIFACT_KINDS),
  versionNo: z.number().int().min(1),
  versionId: z.string(),
  versionLabel: z.string(),
  hash: z.string(),
  path: z.string(),
  publishState: z.enum(['published', 'relocated', 'versioned']),
  sourceVersion: z.string().optional(),
  parentVersionId: z.string().optional(),
  bodyRef: z.string(),
  explanationRef: z.string().optional(),
  title: z.string(),
  publishedSeq: z.number().int().min(1),
  createdAt: z.string(),
})
export type ArtifactVersionView = z.infer<typeof artifactVersionViewSchema>

export const reviewViewSchema = z.object({
  reviewId: z.string(),
  scope: z.enum(['requirements', 'code']),
  subjectVersion: z.string(),
  artifactVersionId: z.string().optional(),
  artifactVersionLabel: z.string().optional(),
  changeSetId: z.string().optional(),
  issues: z.array(reviewIssueSchema),
  state: z.enum(['pending', 'passed', 'ignored', 'revise']),
  selectedIssueIds: z.array(z.string()).optional(),
  additions: z.array(z.string()).optional(),
  ignoredIssueIds: z.array(z.string()).optional(),
  createdAt: z.string(),
  resolvedAt: z.string().optional(),
})
export type ReviewView = z.infer<typeof reviewViewSchema>

export const taskMessageViewSchema = z.object({
  messageId: z.string(),
  runId: z.string(),
  taskId: z.string().optional(),
  taskRevision: z.number().int().optional(),
  from: z.string(),
  to: z.string(),
  kind: z.enum(TASK_MESSAGE_KINDS),
  replyTo: z.string().optional(),
  requiresReply: z.boolean(),
  body: z.string(),
  refs: z.array(z.string()).default([]),
  inboxSeq: z.number().int().min(1),
  readAt: z.string().optional(),
  ackAt: z.string().optional(),
  createdAt: z.string(),
})
export type TaskMessageView = z.infer<typeof taskMessageViewSchema>

export const taskViewSchema = taskSnapshotSchema.extend({
  ownerName: z.string().optional(),
  acknowledgedAt: z.string().optional(),
  completedAt: z.string().optional(),
  frozen: z.boolean().optional(),
})
export type TaskView = z.infer<typeof taskViewSchema>

export const changeSetViewSchema = z.object({
  changeSetId: z.string(),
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
})
export type ChangeSetView = z.infer<typeof changeSetViewSchema>

export const deliveryViewSchema = deliveryRecordSchema.extend({
  runId: z.string(),
})
export type DeliveryView = z.infer<typeof deliveryViewSchema>

export const agentViewSchema = z.object({
  thinkingAttemptId: z.string().optional(),
  modelRef: modelRefSchema.optional(),
  thinking: z.boolean().optional(),
  agentId: z.string(),
  role: z.enum(AGENT_ROLES),
  name: z.string(),
  sessionId: z.string(),
  templateId: z.string().optional(),
  templateRevision: z.number().int().optional(),
  temporary: z.boolean().optional(),
  taskId: z.string().optional(),
  createdAt: z.string().optional(),
})
export type AgentView = z.infer<typeof agentViewSchema>

export const usageViewSchema = usageSchema.extend({
  byAgent: z
    .record(
      z.string(),
      z.object({
        inputTokens: z.number().int().min(0).default(0),
        outputTokens: z.number().int().min(0).default(0),
        cachedTokens: z.number().int().min(0).default(0),
        requests: z.number().int().min(0).default(0),
      }),
    )
    .optional(),
})
export type UsageView = z.infer<typeof usageViewSchema>

export const commandViewSchema = z.object({
  commandId: z.string(),
  approvalId: z.string(),
  agentId: z.string().optional(),
  taskId: z.string().optional(),
  taskRevision: z.number().int().optional(),
  command: z.string(),
  cwd: z.string(),
  state: z.enum(['running', 'exited', 'failed', 'timed_out', 'cancelled', 'unknown']),
  exitCode: z.number().int().nullable().optional(),
  signal: z.string().nullable().optional(),
  outputPreview: z.string().optional(),
  outputTruncated: z.boolean().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  startedAt: z.string().optional(),
  endedAt: z.string().optional(),
  reason: z.string().optional(),
})
export type CommandView = z.infer<typeof commandViewSchema>

export const filePreviewSchema = z.object({
  path: z.string(),
  content: z.string(),
  lineCount: z.number().int().nonnegative(),
  startLine: z.number().int().min(1),
  endLine: z.number().int().min(0),
  truncated: z.boolean(),
  hash: z.string(),
})
export type FilePreview = z.infer<typeof filePreviewSchema>

export const runSnapshotSchema = z.object({
  runId: z.string(),
  title: z.string(),
  idea: z.string(),
  workspaceId: z.string(),
  workspaceLabel: z.string(),
  status: z.enum(RUN_STATUSES),
  phase: z.enum(PHASES),
  version: z.number().int().min(1).default(1),
  readOnly: z.boolean(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  elapsedMs: z.number().int().min(0),
  activeMs: z.number().int().min(0).default(0),
  stopReason: z.string().nullable(),
  lastSeq: z.number().int().min(0),
  asOfSeq: z.number().int().min(0),
  integrity: z.enum(['complete', 'partial']),
  missingRanges: z.array(z.object({ from: z.number().int(), to: z.number().int() })).default([]),
  maxRounds: z.number().int().min(1),
  modelRef: modelRefSchema,
  config: runConfigSchema,
  selectedProposal: z.object({ batchNo: z.number().int(), proposalId: z.string(), title: z.string() }).nullable().default(null),
  agents: z.array(agentViewSchema).default([]),
  proposals: z.object({
    batches: z.array(proposalBatchViewSchema).default([]),
    selected: z.object({ batchNo: z.number().int(), proposalId: z.string(), title: z.string() }).nullable().default(null),
  }),
  thread: threadViewSchema.nullable().default(null),
  interactions: z.array(interactionViewSchema).default([]),
  approvals: z.array(approvalViewSchema).default([]),
  commands: z.array(commandViewSchema).default([]),
  nodes: z.array(nodeViewSchema).default([]),
  artifacts: z.object({
    requirements: z.array(artifactVersionViewSchema).default([]),
    design: z.array(artifactVersionViewSchema).default([]),
    tasks: z.array(artifactVersionViewSchema).default([]),
  }),
  reviews: z.array(reviewViewSchema).default([]),
  tasks: z.array(taskViewSchema).default([]),
  changes: z.array(changeSetViewSchema).default([]),
  decisions: z.array(decisionViewSchema).default([]),
  deliveries: z.array(deliveryViewSchema).default([]),
  usage: usageViewSchema.default({ inputTokens: 0, outputTokens: 0, cachedTokens: 0, requests: 0 }),
})
export type RunSnapshot = z.infer<typeof runSnapshotSchema>

export const messageViewSchema = z.object({
  thinkingSummary: z.boolean().optional(),
  turnSeq: z.number().int().optional(),
  messageId: z.string(),
  sessionId: z.string(),
  agentId: z.string(),
  role: z.string(),
  speakerName: z.string().optional(),
  kind: z.string(),
  visibility: z.enum(['public', 'private']),
  ordinal: z.number().int().min(0),
  complete: z.boolean(),
  content: z.string(),
  seq: z.number().int().min(1),
  at: z.string(),
  threadId: z.string().optional(),
  topicId: z.string().optional(),
  roundNo: z.number().int().optional(),
  seatPosition: z.number().int().optional(),
  taskId: z.string().optional(),
  nodeId: z.string().optional(),
  attemptId: z.string().optional(),
})
export type MessageView = z.infer<typeof messageViewSchema>

export const toolCallViewSchema = z.object({
  toolCallId: z.string(),
  callId: z.string(),
  agentId: z.string(),
  sessionId: z.string(),
  name: z.string(),
  status: z.string(),
  argumentsSummary: z.string(),
  turnSeq: z.number().int().optional(),
  approvalId: z.string().optional(),
  target: z.string().optional(),
  resultPreview: z.string().optional(),
  errorCode: z.string().optional(),
  errorMessage: z.string().optional(),
  requestedSeq: z.number().int().min(0),
  finishedSeq: z.number().int().min(0).nullable(),
  createdAt: z.string(),
  taskId: z.string().optional(),
  nodeId: z.string().optional(),
  attemptId: z.string().optional(),
})
export type ToolCallView = z.infer<typeof toolCallViewSchema>

export const nodeDetailViewSchema = z.object({
  runId: z.string(),
  asOfSeq: z.number().int().min(0),
  readOnly: z.boolean(),
  node: nodeViewSchema,
  attempts: z.array(attemptViewSchema),
  attemptId: z.string(),
  messages: z.array(messageViewSchema),
  tools: z.array(toolCallViewSchema),
  interactions: z.array(interactionViewSchema),
  approvals: z.array(approvalViewSchema),
  artifacts: z.array(artifactVersionViewSchema).default([]),
  reviews: z.array(reviewViewSchema).default([]),
})
export type NodeDetailView = z.infer<typeof nodeDetailViewSchema>

export const runListItemSchema = z.object({
  runId: z.string(),
  title: z.string(),
  workspaceId: z.string(),
  workspaceLabel: z.string(),
  status: z.enum(RUN_STATUSES),
  phase: z.enum(PHASES),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  elapsedMs: z.number().int().min(0),
  activeMs: z.number().int().min(0),
  stopReason: z.string().nullable(),
  lastSeq: z.number().int().min(0),
})
export type RunListItem = z.infer<typeof runListItemSchema>

export const runListResponseSchema = z.object({
  items: z.array(runListItemSchema),
  nextCursor: z.string().nullable(),
})
export type RunListResponse = z.infer<typeof runListResponseSchema>

export const activeRunResponseSchema = z.object({
  active: runListItemSchema.nullable(),
})
export type ActiveRunResponse = z.infer<typeof activeRunResponseSchema>

export const timelineEntrySchema = z.object({
  seq: z.number().int().min(1),
  kind: z.string(),
  family: z.string(),
  at: z.string(),
  nodeId: z.string().optional(),
  attemptId: z.string().optional(),
  agentId: z.string().optional(),
  summary: z.string(),
  payload: z.record(z.string(), z.unknown()),
})
export type TimelineEntry = z.infer<typeof timelineEntrySchema>

export const timelineResponseSchema = z.object({
  items: z.array(timelineEntrySchema),
  nextAfterSeq: z.number().int().min(0),
  /** 向后（更新事件）是否还有更多；beforeSeq 向前翻页时恒为 false。 */
  hasMore: z.boolean(),
  asOfSeq: z.number().int().min(0),
  /** 向前（更早事件）是否还有更多；仅在 beforeSeq 窗口返回。 */
  hasMoreBefore: z.boolean().optional(),
  /** 下一次向前翻页应传入的 beforeSeq（本页最早事件的序号）。 */
  nextBeforeSeq: z.number().int().min(1).optional(),
})
export type TimelineResponse = z.infer<typeof timelineResponseSchema>

export const workspaceViewSchema = z.object({
  workspaceId: z.string(),
  name: z.string(),
  realRoot: z.string(),
  gitState: z.enum(['ready', 'not_repo', 'missing']),
  gitReady: z.boolean(),
  head: z.string().nullable(),
  dirty: z.boolean(),
  unboundAt: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type WorkspaceView = z.infer<typeof workspaceViewSchema>

export const directoryEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  kind: z.enum(['directory', 'file']),
  isGitRepo: z.boolean().optional(),
})
export type DirectoryEntry = z.infer<typeof directoryEntrySchema>

export const directoryListingSchema = z.object({
  path: z.string(),
  parent: z.string().nullable(),
  entries: z.array(directoryEntrySchema),
  restricted: z.boolean().optional(),
})
export type DirectoryListing = z.infer<typeof directoryListingSchema>

import { capabilityFields } from './capabilities.js'
export const roleTemplateViewSchema = z.object({
  ...capabilityFields,
  templateId: z.string(),
  revision: z.number().int().min(1),
  name: z.string(),
  responsibility: z.string(),
  focus: z.array(z.string()).default([]),
  prompt: z.string().optional(),
  modelRef: modelRefSchema.optional(),
  origin: z.enum(['builtin', 'user', 'run']),
  description: z.string().optional(),
})
export type RoleTemplateView = z.infer<typeof roleTemplateViewSchema>

export const providerViewSchema = z.object({
  providerId: z.string(),
  name: z.string(),
  baseUrl: z.string(),
  protocol: z.enum(['chat_completions', 'responses']),
  credentialRef: z.string(),
  credentialConfigured: z.boolean(),
  timeoutSec: z.number().int().min(1),
  enabled: z.boolean(),
  isDefault: z.boolean().optional(),
})
export type ProviderView = z.infer<typeof providerViewSchema>

export const providerCheckResultSchema = z.object({
  ok: z.boolean(),
  providerId: z.string(),
  modelId: z.string().optional(),
  latencyMs: z.number().int().min(0).optional(),
  message: z.string().optional(),
  errorCode: z.string().optional(),
  /** 是否完成一次无副作用的工具回合检查（仅 model.tools=true 时执行）。 */
  toolRound: z.object({ ok: z.boolean(), message: z.string().optional() }).optional(),
})
export type ProviderCheckResult = z.infer<typeof providerCheckResultSchema>

export const modelViewSchema = z.object({
  modelId: z.string(),
  providerId: z.string(),
  window: z.number().int().min(1),
  maxOutput: z.number().int().min(1),
  thinking: z.boolean(),
  effort: z.enum(['low', 'medium', 'high', 'max']),
  tools: z.boolean(),
  images: z.boolean(),
  cacheUsage: z.boolean(),
  isDefault: z.boolean().optional(),
})
export type ModelView = z.infer<typeof modelViewSchema>

export const terminalUpdateRequestSchema = z.object({ terminal: z.string().min(1) }).strict()
export const settingsViewSchema = z.object({
  terminals: z.array(z.object({ id: z.string(), label: z.string() })).optional(),
  values: z.record(z.string(), z.unknown()),
})
export type SettingsView = z.infer<typeof settingsViewSchema>

export const approvalDecisionViewSchema = z.object({
  approval: approvalViewSchema,
  affectedApprovalIds: z.array(z.string()).default([]),
})
export type ApprovalDecisionView = z.infer<typeof approvalDecisionViewSchema>

export const shellPolicyViewSchema = z.object({
  runId: z.string(),
  policy: z.enum(SHELL_POLICIES),
  affectedApprovalIds: z.array(z.string()).default([]),
})
export type ShellPolicyView = z.infer<typeof shellPolicyViewSchema>

export interface ModelRouteView {
  providerId: string
  modelId: string
  protocol: 'chat_completions' | 'responses'
  baseUrl: string
  credentialRef: string
  effort?: 'low' | 'medium' | 'high' | 'max'
  modelRef?: ModelRef
  timeoutSec?: number
}

export type { ArtifactKind, InteractionKind, ApprovalDecision, UsageSummary }
export { artifactVersionRefSchema, deliveryRecordSchema }
