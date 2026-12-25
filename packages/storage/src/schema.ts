import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/**
 * Drizzle 表结构声明。实际建表 SQL 在 migrations.ts；单元测试会比对两者列集合，
 * 保证生成的持久化目录与运行时表结构一致。
 */

const id = (name = 'id') => text(name)
const json = (name: string) => text(name)

export const workspaces = sqliteTable('workspaces', {
  id: id(),
  name: text('name').notNull(),
  realRoot: text('real_root').notNull(),
  identity: text('identity').notNull(),
  gitState: text('git_state').notNull(),
  head: text('head'),
  dirty: integer('dirty').notNull().default(0),
  unboundAt: text('unbound_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const runs = sqliteTable('runs', {
  id: id(),
  workspaceId: text('workspace_id').notNull(),
  title: text('title').notNull(),
  workspaceLabel: text('workspace_label').notNull(),
  idea: text('idea').notNull(),
  status: text('status').notNull(),
  phase: text('phase').notNull(),
  configJson: text('config_json').notNull(),
  modelRefJson: text('model_ref_json').notNull(),
  maxRounds: integer('max_rounds').notNull(),
  lastSeq: integer('last_seq').notNull().default(0),
  slot: integer('slot').notNull().default(1),
  version: integer('version').notNull().default(1),
  startedAt: text('started_at').notNull(),
  endedAt: text('ended_at'),
  stopReason: text('stop_reason'),
  finalSeq: integer('final_seq'),
  lastChangeSetId: text('last_change_set_id'),
  activeMs: integer('active_ms').notNull().default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const runStatusIntervals = sqliteTable('run_status_intervals', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  status: text('status').notNull(),
  startSeq: integer('start_seq').notNull(),
  endSeq: integer('end_seq'),
  startAt: text('start_at').notNull(),
  endAt: text('end_at'),
})

export const nodes = sqliteTable(
  'nodes',
  {
    runId: text('run_id').notNull(),
    nodeId: text('node_id').notNull(),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    parentId: text('parent_id'),
    status: text('status').notNull().default('running'),
    currentAttemptId: text('current_attempt_id'),
    attemptCount: integer('attempt_count').notNull().default(0),
    agentId: text('agent_id'),
    role: text('role'),
    taskId: text('task_id'),
    topicId: text('topic_id'),
    threadId: text('thread_id'),
    cycleNo: integer('cycle_no'),
    roundNo: integer('round_no'),
    summary: text('summary'),
    startedAt: text('started_at'),
    finishedAt: text('finished_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.nodeId] })],
)

export const attempts = sqliteTable('attempts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  nodeId: text('node_id').notNull(),
  attemptId: text('attempt_id').notNull(),
  attemptNo: integer('attempt_no').notNull(),
  status: text('status').notNull().default('running'),
  agentId: text('agent_id'),
  role: text('role'),
  summary: text('summary'),
  startedAt: text('started_at').notNull(),
  finishedAt: text('finished_at'),
})

export const events = sqliteTable(
  'events',
  {
    runId: text('run_id').notNull(),
    seq: integer('seq').notNull(),
    kind: text('kind').notNull(),
    schemaVersion: integer('schema_version').notNull().default(1),
    payloadJson: text('payload_json').notNull(),
    occurredAt: text('occurred_at').notNull(),
    nodeId: text('node_id'),
    attemptId: text('attempt_id'),
    agentId: text('agent_id'),
    operationId: text('operation_id'),
    createdAt: text('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.seq] })],
)

export const outbox = sqliteTable('outbox', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  operationId: text('operation_id').notNull(),
  kind: text('kind').notNull(),
  payloadJson: text('payload_json').notNull(),
  state: text('state').notNull(),
  attempts: integer('attempts').notNull().default(0),
  availableAt: text('available_at').notNull(),
  claimedAt: text('claimed_at'),
  finishedAt: text('finished_at'),
  lastError: text('last_error'),
  createdAt: text('created_at').notNull(),
})

export const idempotency = sqliteTable(
  'idempotency',
  {
    scope: text('scope').notNull(),
    key: text('key').notNull(),
    bodyHash: text('body_hash').notNull(),
    status: integer('status').notNull(),
    resultJson: text('result_json').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.scope, t.key] })],
)

export const templates = sqliteTable('templates', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  templateId: text('template_id').notNull(),
  revision: integer('revision').notNull(),
  name: text('name').notNull(),
  responsibility: text('responsibility').notNull(),
  focusJson: text('focus_json').notNull().default('[]'),
  prompt: text('prompt'),
  modelRefJson: text('model_ref_json'),
  origin: text('origin').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const agents = sqliteTable('agents', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  agentId: text('agent_id').notNull(),
  role: text('role').notNull(),
  name: text('name').notNull(),
  sessionId: text('session_id').notNull(),
  templateId: text('template_id'),
  templateRevision: integer('template_revision'),
  responsibility: text('responsibility'),
  focusJson: json('focus_json'),
  prompt: text('prompt'),
  modelRefJson: text('model_ref_json'),
  temporary: integer('temporary').notNull().default(0),
  taskId: text('task_id'),
  status: text('status').notNull().default('active'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const sessions = sqliteTable('sessions', {
  id: id(),
  runId: text('run_id').notNull(),
  agentId: text('agent_id').notNull(),
  role: text('role').notNull(),
  threadId: text('thread_id'),
  status: text('status').notNull().default('active'),
  cursor: integer('cursor').notNull().default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const messages = sqliteTable('messages', {
  id: id(),
  runId: text('run_id').notNull(),
  sessionId: text('session_id').notNull(),
  agentId: text('agent_id').notNull(),
  ordinal: integer('ordinal').notNull(),
  role: text('role').notNull(),
  visibility: text('visibility').notNull(),
  type: text('type').notNull(),
  contentRef: text('content_ref').notNull(),
  contentPreview: text('content_preview').notNull().default(''),
  callId: text('call_id'),
  toolCallsJson: text('tool_calls_json'),
  privateJson: text('private_json'),
  complete: integer('complete').notNull().default(1),
  seq: integer('seq').notNull().default(0),
  nodeId: text('node_id'),
  attemptId: text('attempt_id'),
  threadId: text('thread_id'),
  topicId: text('topic_id'),
  roundNo: integer('round_no'),
  seatPosition: integer('seat_position'),
  taskId: text('task_id'),
  createdAt: text('created_at').notNull(),
})

export const checkpoints = sqliteTable('checkpoints', {
  id: id(),
  runId: text('run_id').notNull(),
  sessionId: text('session_id').notNull(),
  fromOrdinal: integer('from_ordinal').notNull(),
  toOrdinal: integer('to_ordinal').notNull(),
  summaryRef: text('summary_ref').notNull(),
  modelRefJson: text('model_ref_json'),
  budgetJson: text('budget_json'),
  beforeTokens: integer('before_tokens').notNull(),
  afterTokens: integer('after_tokens').notNull(),
  createdAt: text('created_at').notNull(),
})

export const usage = sqliteTable('usage', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  sessionId: text('session_id').notNull(),
  agentId: text('agent_id').notNull(),
  requestId: text('request_id').notNull(),
  modelRefJson: text('model_ref_json').notNull(),
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  cachedTokens: integer('cached_tokens'),
  createdAt: text('created_at').notNull(),
})

export const batches = sqliteTable('batches', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  batchNo: integer('batch_no').notNull(),
  state: text('state').notNull(),
  createdAt: text('created_at').notNull(),
  closedAt: text('closed_at'),
})

export const proposals = sqliteTable('proposals', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  batchNo: integer('batch_no').notNull(),
  proposalId: text('proposal_id').notNull(),
  title: text('title').notNull(),
  contentRef: text('content_ref').notNull(),
  preview: text('preview').notNull().default(''),
  recommended: integer('recommended').notNull().default(0),
  recommendation: text('recommendation'),
  createdAt: text('created_at').notNull(),
})

export const threads = sqliteTable('threads', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  threadId: text('thread_id').notNull(),
  createdAt: text('created_at').notNull(),
})

export const cycles = sqliteTable('cycles', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  threadId: text('thread_id').notNull(),
  cycleNo: integer('cycle_no').notNull(),
  status: text('status').notNull().default('open'),
  issueRefsJson: text('issue_refs_json'),
  previousVersion: text('previous_version'),
  memberIdsJson: text('member_ids_json'),
  createdAt: text('created_at').notNull(),
  closedAt: text('closed_at'),
})

export const topics = sqliteTable('topics', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  threadId: text('thread_id').notNull(),
  cycleNo: integer('cycle_no').notNull(),
  topicId: text('topic_id').notNull(),
  agendaIndex: integer('agenda_index').notNull(),
  title: text('title').notNull(),
  goal: text('goal'),
  question: text('question'),
  status: text('status').notNull().default('planned'),
  outcome: text('outcome'),
  decisionId: text('decision_id'),
  createdAt: text('created_at').notNull(),
  openedAt: text('opened_at'),
  closedAt: text('closed_at'),
})

export const rounds = sqliteTable('rounds', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  topicId: text('topic_id').notNull(),
  roundNo: integer('round_no').notNull(),
  status: text('status').notNull().default('open'),
  orderJson: text('order_json').notNull(),
  consensusJson: text('consensus_json'),
  openIssuesJson: text('open_issues_json'),
  outcome: text('outcome'),
  summaryRef: text('summary_ref'),
  summaryPreview: text('summary_preview'),
  createdAt: text('created_at').notNull(),
  closedAt: text('closed_at'),
})

export const seats = sqliteTable('seats', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  topicId: text('topic_id').notNull(),
  roundNo: integer('round_no').notNull(),
  position: integer('position').notNull(),
  agentId: text('agent_id').notNull(),
  publicSeq: integer('public_seq'),
  status: text('status').notNull().default('pending'),
  messageId: text('message_id'),
  createdAt: text('created_at').notNull(),
  finishedAt: text('finished_at'),
})

export const interactions = sqliteTable('interactions', {
  id: id(),
  runId: text('run_id').notNull(),
  interactionId: text('interaction_id').notNull(),
  kind: text('kind').notNull(),
  subjectId: text('subject_id').notNull(),
  subjectVersion: integer('subject_version').notNull(),
  state: text('state').notNull(),
  payloadJson: text('payload_json').notNull(),
  version: integer('version').notNull().default(1),
  openedSeq: integer('opened_seq').notNull().default(0),
  openedAt: text('opened_at').notNull(),
  resolvedAt: text('resolved_at'),
  answerJson: text('answer_json'),
  decisionId: text('decision_id'),
})

export const decisions = sqliteTable('decisions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  decisionId: text('decision_id').notNull(),
  interactionId: text('interaction_id').notNull(),
  topicId: text('topic_id').notNull(),
  kind: text('kind').notNull(),
  optionId: text('option_id'),
  text: text('text').notNull(),
  supersedesJson: text('supersedes_json'),
  atSeq: integer('at_seq').notNull(),
  createdAt: text('created_at').notNull(),
})

export const artifacts = sqliteTable('artifacts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  artifactId: text('artifact_id').notNull(),
  kind: text('kind').notNull(),
  latestVersion: integer('latest_version').notNull().default(0),
  path: text('path').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const artifactVersions = sqliteTable('artifact_versions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  artifactId: text('artifact_id').notNull(),
  kind: text('kind').notNull(),
  versionNo: integer('version_no').notNull(),
  versionId: text('version_id').notNull(),
  versionLabel: text('version_label').notNull(),
  sourceVersion: text('source_version'),
  parentVersionId: text('parent_version_id'),
  bodyRef: text('body_ref').notNull(),
  explanationRef: text('explanation_ref'),
  hash: text('hash').notNull(),
  path: text('path').notNull(),
  title: text('title').notNull(),
  publishState: text('publish_state').notNull(),
  publishedSeq: integer('published_seq').notNull(),
  createdAt: text('created_at').notNull(),
})

export const reviews = sqliteTable('reviews', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  reviewId: text('review_id').notNull(),
  scope: text('scope').notNull(),
  subjectVersion: text('subject_version').notNull(),
  artifactVersionId: text('artifact_version_id'),
  artifactVersionLabel: text('artifact_version_label'),
  changeSetId: text('change_set_id'),
  reviewerAgentId: text('reviewer_agent_id'),
  state: text('state').notNull().default('pending'),
  selectedIssueIdsJson: text('selected_issue_ids_json'),
  additionsJson: text('additions_json'),
  ignoredIssueIdsJson: text('ignored_issue_ids_json'),
  createdAt: text('created_at').notNull(),
  resolvedAt: text('resolved_at'),
})

export const issues = sqliteTable('issues', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  reviewId: text('review_id').notNull(),
  issueId: text('issue_id').notNull(),
  location: text('location').notNull(),
  title: text('title').notNull(),
  impact: text('impact').notNull(),
  evidence: text('evidence').notNull(),
  suggestion: text('suggestion').notNull(),
  severity: text('severity').notNull(),
  origin: text('origin').notNull().default('reviewer'),
  createdAt: text('created_at').notNull(),
})

export const resolutions = sqliteTable('resolutions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  reviewId: text('review_id').notNull(),
  interactionId: text('interaction_id'),
  action: text('action').notNull(),
  selectedIssueIdsJson: text('selected_issue_ids_json'),
  additionsJson: text('additions_json'),
  createdAt: text('created_at').notNull(),
})

export const tasks = sqliteTable('tasks', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  taskId: text('task_id').notNull(),
  revision: integer('revision').notNull().default(1),
  graphVersion: integer('graph_version').notNull().default(1),
  title: text('title').notNull(),
  objective: text('objective').notNull(),
  requirementsJson: text('requirements_json').notNull().default('[]'),
  designRefsJson: text('design_refs_json').notNull().default('[]'),
  dependenciesJson: text('dependencies_json').notNull().default('[]'),
  ownerAgentId: text('owner_agent_id').notNull(),
  readPathsJson: text('read_paths_json').notNull().default('[]'),
  writePathsJson: text('write_paths_json').notNull().default('[]'),
  handoff: text('handoff').notNull().default(''),
  acceptanceNotes: text('acceptance_notes').notNull().default(''),
  priority: integer('priority').notNull().default(50),
  status: text('status').notNull().default('planned'),
  nodeId: text('node_id'),
  frozenByMessageId: text('frozen_by_message_id'),
  acknowledgedAt: text('acknowledged_at'),
  completedAt: text('completed_at'),
  stallCount: integer('stall_count').notNull().default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const taskRevisions = sqliteTable('task_revisions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  taskId: text('task_id').notNull(),
  revision: integer('revision').notNull(),
  specJson: text('spec_json').notNull(),
  graphVersion: integer('graph_version').notNull(),
  createdAt: text('created_at').notNull(),
})

export const dependencies = sqliteTable(
  'dependencies',
  {
    runId: text('run_id').notNull(),
    taskId: text('task_id').notNull(),
    dependsOn: text('depends_on').notNull(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.taskId, t.dependsOn] })],
)

export const inbox = sqliteTable('inbox', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  messageId: text('message_id').notNull(),
  recipient: text('recipient').notNull(),
  sender: text('sender').notNull(),
  taskId: text('task_id'),
  taskRevision: integer('task_revision'),
  kind: text('kind').notNull(),
  body: text('body').notNull(),
  replyTo: text('reply_to'),
  requiresReply: integer('requires_reply').notNull().default(0),
  refsJson: text('refs_json').notNull().default('[]'),
  inboxSeq: integer('inbox_seq').notNull(),
  readAt: text('read_at'),
  ackAt: text('ack_at'),
  createdAt: text('created_at').notNull(),
})

export const receipts = sqliteTable('receipts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  messageId: text('message_id').notNull(),
  recipient: text('recipient').notNull(),
  readAt: text('read_at'),
  ackAt: text('ack_at'),
  createdAt: text('created_at').notNull(),
})

export const toolCalls = sqliteTable('tool_calls', {
  id: id(),
  runId: text('run_id').notNull(),
  sessionId: text('session_id').notNull(),
  agentId: text('agent_id').notNull(),
  callId: text('call_id').notNull(),
  name: text('name').notNull(),
  argumentsJson: text('arguments_json').notNull(),
  argumentsPreview: text('arguments_preview').notNull().default(''),
  status: text('status').notNull().default('running'),
  resultPreview: text('result_preview'),
  resultJson: text('result_json'),
  errorCode: text('error_code'),
  errorMessage: text('error_message'),
  messageId: text('message_id'),
  interactionId: text('interaction_id'),
  approvalId: text('approval_id'),
  commandId: text('command_id'),
  nodeId: text('node_id'),
  attemptId: text('attempt_id'),
  taskId: text('task_id'),
  requestedSeq: integer('requested_seq').notNull().default(0),
  finishedSeq: integer('finished_seq'),
  createdAt: text('created_at').notNull(),
  finishedAt: text('finished_at'),
})

export const approvals = sqliteTable('approvals', {
  id: id(),
  runId: text('run_id'),
  workspaceId: text('workspace_id'),
  approvalId: text('approval_id').notNull(),
  kind: text('kind').notNull(),
  agentId: text('agent_id'),
  taskId: text('task_id'),
  taskRevision: integer('task_revision'),
  command: text('command').notNull(),
  cwd: text('cwd').notNull(),
  purpose: text('purpose').notNull(),
  timeoutSec: integer('timeout_sec').notNull().default(120),
  fingerprint: text('fingerprint').notNull(),
  state: text('state').notNull(),
  decision: text('decision'),
  auto: integer('auto').notNull().default(0),
  reason: text('reason'),
  commandId: text('command_id'),
  createdAt: text('created_at').notNull(),
  resolvedAt: text('resolved_at'),
})

export const commands = sqliteTable('commands', {
  id: id(),
  runId: text('run_id'),
  commandId: text('command_id').notNull(),
  approvalId: text('approval_id').notNull(),
  agentId: text('agent_id'),
  taskId: text('task_id'),
  taskRevision: integer('task_revision'),
  command: text('command').notNull(),
  cwd: text('cwd').notNull(),
  state: text('state').notNull(),
  pid: integer('pid'),
  exitCode: integer('exit_code'),
  signal: text('signal'),
  outputRef: text('output_ref'),
  outputPreview: text('output_preview'),
  outputTruncated: integer('output_truncated').notNull().default(0),
  durationMs: integer('duration_ms'),
  startedAt: text('started_at'),
  endedAt: text('ended_at'),
  createdAt: text('created_at').notNull(),
})

export const baselines = sqliteTable('baselines', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  relativePath: text('relative_path').notNull(),
  kind: text('kind').notNull(),
  mode: text('mode'),
  size: integer('size').notNull().default(0),
  oldHash: text('old_hash').notNull(),
  oldRef: text('old_ref'),
  text: integer('text').notNull().default(1),
  source: text('source').notNull().default('baseline'),
  createdAt: text('created_at').notNull(),
})

export const baselineMeta = sqliteTable('baseline_meta', {
  runId: text('run_id').primaryKey(),
  head: text('head'),
  dirty: integer('dirty').notNull().default(0),
  worktreeHash: text('worktree_hash').notNull(),
  preexistingJson: text('preexisting_json').notNull().default('[]'),
  fileCount: integer('file_count').notNull().default(0),
  capturedAt: text('captured_at').notNull(),
})

export const changes = sqliteTable('changes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  changeSetId: text('change_set_id').notNull(),
  versionNo: integer('version_no').notNull(),
  label: text('label'),
  complete: integer('complete').notNull().default(1),
  scannedAt: text('scanned_at').notNull(),
  baselineHead: text('baseline_head'),
  countsJson: text('counts_json').notNull().default('{}'),
  createdAt: text('created_at').notNull(),
})

export const changeFiles = sqliteTable('change_files', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  changeSetId: text('change_set_id').notNull(),
  fileId: text('file_id').notNull(),
  relativePath: text('relative_path').notNull(),
  changeType: text('change_type').notNull(),
  oldPath: text('old_path'),
  oldHash: text('old_hash'),
  newHash: text('new_hash'),
  oldRef: text('old_ref'),
  newRef: text('new_ref'),
  oldSize: integer('old_size'),
  newSize: integer('new_size'),
  binary: integer('binary').notNull().default(0),
  truncated: integer('truncated').notNull().default(0),
  source: text('source').notNull().default('unconfirmed'),
  diffRef: text('diff_ref'),
  createdAt: text('created_at').notNull(),
})

export const readCredentials = sqliteTable('read_credentials', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  agentId: text('agent_id').notNull(),
  taskId: text('task_id'),
  relativePath: text('relative_path').notNull(),
  realPath: text('real_path').notNull(),
  hash: text('hash').notNull(),
  epoch: integer('epoch').notNull().default(0),
  createdAt: text('created_at').notNull(),
})

export const leases = sqliteTable('leases', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  taskId: text('task_id').notNull(),
  taskRevision: integer('task_revision').notNull(),
  kind: text('kind').notNull(),
  pathsJson: text('paths_json').notNull(),
  state: text('state').notNull().default('active'),
  epoch: integer('epoch').notNull().default(0),
  createdAt: text('created_at').notNull(),
  releasedAt: text('released_at'),
})

export const workspaceEpochs = sqliteTable('workspace_epochs', {
  runId: text('run_id').primaryKey(),
  epoch: integer('epoch').notNull().default(0),
  updatedAt: text('updated_at').notNull(),
})

export const writeLog = sqliteTable('write_log', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  relativePath: text('relative_path').notNull(),
  source: text('source').notNull(),
  taskId: text('task_id'),
  createdAt: text('created_at').notNull(),
})

export const providers = sqliteTable('providers', {
  providerId: text('provider_id').primaryKey(),
  name: text('name').notNull(),
  baseUrl: text('base_url').notNull(),
  protocol: text('protocol').notNull(),
  credentialRef: text('credential_ref').notNull(),
  timeoutSec: integer('timeout_sec').notNull().default(120),
  enabled: integer('enabled').notNull().default(1),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const models = sqliteTable('models', {
  modelId: text('model_id').primaryKey(),
  providerId: text('provider_id').notNull(),
  window: integer('window').notNull(),
  maxOutput: integer('max_output').notNull(),
  thinking: integer('thinking').notNull().default(1),
  effort: text('effort').notNull().default('high'),
  tools: integer('tools').notNull().default(1),
  images: integer('images').notNull().default(0),
  cacheUsage: integer('cache_usage').notNull().default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const historyCheckpoints = sqliteTable('history_checkpoints', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull(),
  throughSeq: integer('through_seq').notNull(),
  schemaVersion: integer('schema_version').notNull().default(1),
  projectionRef: text('projection_ref'),
  hash: text('hash').notNull(),
  createdAt: text('created_at').notNull(),
})

export const runTrash = sqliteTable('run_trash', {
  runId: text('run_id').primaryKey().references(() => runs.id),
  trashedAt: text('trashed_at').notNull(),
})

export const objects = sqliteTable('objects', {
  hash: text('hash').primaryKey(),
  length: integer('length').notNull(),
  contentType: text('content_type').notNull().default('text/plain; charset=utf-8'),
  reason: text('reason'),
  createdAt: text('created_at').notNull(),
})

export const DRIZZLE_TABLES = {
  workspaces,
  runs,
  runStatusIntervals,
  nodes,
  attempts,
  events,
  outbox,
  idempotency,
  templates,
  agents,
  sessions,
  messages,
  checkpoints,
  usage,
  batches,
  proposals,
  threads,
  cycles,
  topics,
  rounds,
  seats,
  interactions,
  decisions,
  artifacts,
  artifactVersions,
  reviews,
  issues,
  resolutions,
  tasks,
  taskRevisions,
  dependencies,
  inbox,
  receipts,
  toolCalls,
  approvals,
  commands,
  baselines,
  baselineMeta,
  changes,
  changeFiles,
  readCredentials,
  leases,
  workspaceEpochs,
  writeLog,
  providers,
  models,
  settings,
  runTrash,
  historyCheckpoints,
  objects,
}
