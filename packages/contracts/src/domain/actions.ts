import { z } from 'zod'
import { ISSUE_SEVERITIES, TASK_MESSAGE_KINDS } from './status.js'

/**
 * 工作流工具的参数 Schema。模型协议的工具定义、服务端校验与文档目录都从这一份 Schema 导出。
 * 调用上下文（runId、sessionId、actorId、role、phase 等）由服务端补齐，模型不能提交。
 */

export const TOOL_NAMES = [
  // 读取
  'list_directory',
  'glob',
  'grep',
  'read',
  'mcp_call',
  'get_file_info',
  'read_image',
  'get_diff',
  'read_artifact',
  // 会议与需求探索
  'ask_user',
  'present_proposals',
  'list_roles',
  'create_discussion_role',
  'select_participants',
  'open_topic',
  'finish_round',
  'request_decision',
  // 产物与审查
  'publish_artifact',
  'submit_review',
  // 编排与任务
  'submit_task_plan',
  'spawn_agent',
  'wait_agent',
  'cancel_agent',
  'revise_task',
  // 通信
  'send_message',
  'read_inbox',
  'ack_assignment',
  'report_blocked',
  'handoff',
  // 文件编辑
  'write',
  'edit',
  'apply_patch',
  'mkdir',
  'move',
  'delete',
  // 命令
  'shell',
] as const

export type ToolName = (typeof TOOL_NAMES)[number]

const nonEmpty = z.string().trim().min(1)
const pathString = nonEmpty.max(500)

export const questionOptionSchema = z.object({
  id: nonEmpty.max(40),
  label: nonEmpty.max(200),
  description: z.string().max(500).optional(),
})

export const questionSchema = z
  .object({
    key: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
    prompt: nonEmpty.max(1000),
    kind: z.enum(['single', 'multi', 'text']),
    options: z.array(questionOptionSchema).max(12).optional(),
    required: z.boolean().optional().default(true),
  })
  .superRefine((q, ctx) => {
    if (q.kind === 'text') {
      if (q.options && q.options.length > 0) {
        ctx.addIssue({ code: 'custom', path: ['options'], message: 'text 题不能携带选项' })
      }
    } else if (!q.options || q.options.length < 2) {
      ctx.addIssue({ code: 'custom', path: ['options'], message: 'single/multi 题至少需要 2 个选项' })
    }
    if (q.options) {
      const ids = new Set(q.options.map((o) => o.id))
      if (ids.size !== q.options.length) {
        ctx.addIssue({ code: 'custom', path: ['options'], message: '选项 id 不能重复' })
      }
    }
  })

export const askUserInputSchema = z.object({
  questions: z.array(questionSchema).min(1).max(8),
})

export const proposalItemInputSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,16}$/),
  title: nonEmpty.max(120),
  blockId: nonEmpty.max(200),
  recommendation: z.string().max(1000).optional(),
})

export const presentProposalsInputSchema = z.object({
  items: z.array(proposalItemInputSchema).min(1).max(3),
})

export const listRolesInputSchema = z.object({}).strict()

export const createDiscussionRoleInputSchema = z.object({
  name: nonEmpty.max(60),
  responsibility: nonEmpty.max(500),
  focus: z.array(nonEmpty.max(120)).max(8).optional().default([]),
  reason: nonEmpty.max(500),
})

export const agendaItemInputSchema = z.object({
  title: nonEmpty.max(120),
  goal: z.string().max(500).optional(),
  question: z.string().max(1000).optional(),
  issueRefs: z.array(nonEmpty).min(1).optional(),
  suggestedRoleRefs: z.array(nonEmpty).max(12).optional(),
})

export const selectParticipantsInputSchema = z.object({
  roleRefs: z.array(nonEmpty).min(1).max(12),
  agenda: z.array(agendaItemInputSchema).min(1).max(10),
  issueRefs: z.array(nonEmpty).max(50).optional(),
})

export const openTopicInputSchema = z.object({
  agendaIndex: z.number().int().min(0).max(9).optional(),
  topicId: nonEmpty.optional(),
  question: nonEmpty.max(1000),
  orderedAgentIds: z.array(nonEmpty).min(1).max(12),
})

export const finishRoundInputSchema = z.object({
  consensus: z.array(nonEmpty.max(1000)).max(20),
  openIssues: z.array(nonEmpty.max(1000)).max(20),
  outcome: z.enum(['converged', 'continue']),
  nextOrder: z.array(nonEmpty).max(12).optional(),
})

export const decisionOptionSchema = z.object({
  optionId: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
  label: nonEmpty.max(200),
  description: z.string().max(1000).optional(),
  recommended: z.boolean().optional(),
})

export const requestDecisionInputSchema = z.object({
  question: nonEmpty.max(1000),
  options: z.array(decisionOptionSchema).min(2).max(4),
  recommendation: z.string().max(1000).optional(),
  evidenceRefs: z.array(nonEmpty).max(20).optional(),
})

export const publishArtifactInputSchema = z.object({
  kind: z.enum(['requirements', 'design']),
  blockIds: z.array(nonEmpty).min(1).max(40),
  baseVersion: z.string().max(120).optional(),
  sourceRefs: z.array(nonEmpty).max(40).optional(),
})

export const reviewIssueInputSchema = z.object({
  location: nonEmpty.max(200),
  title: nonEmpty.max(200),
  impact: nonEmpty.max(1000),
  evidence: nonEmpty.max(1000),
  suggestion: nonEmpty.max(1000),
  severity: z.enum(ISSUE_SEVERITIES),
})

export const submitReviewInputSchema = z.object({
  subjectVersion: nonEmpty.max(120),
  issues: z.array(reviewIssueInputSchema).max(50),
})

export const taskInputSchema = z.object({
  taskId: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/).optional(),
  title: nonEmpty.max(160),
  objective: nonEmpty.max(1000),
  requirements: z.array(nonEmpty.max(40)).max(40).optional().default([]),
  designRefs: z.array(nonEmpty.max(40)).max(40).optional().default([]),
  dependencies: z.array(nonEmpty.max(40)).max(20).optional().default([]),
  ownerAgentId: nonEmpty.max(60),
  readPaths: z.array(pathString).max(40).optional().default([]),
  writePaths: z.array(pathString).max(40).optional().default([]),
  handoff: z.string().max(1000).optional().default(''),
  acceptanceNotes: z.string().max(1000).optional().default(''),
  priority: z.number().int().min(0).max(100).optional().default(50),
})

export const submitTaskPlanInputSchema = z.object({
  tasks: z.array(taskInputSchema).min(1).max(40),
  explanationBlockId: nonEmpty.max(200).optional(),
})

export const taskChangesSchema = z.object({
  title: nonEmpty.max(160).optional(),
  objective: nonEmpty.max(1000).optional(),
  requirements: z.array(nonEmpty.max(40)).max(40).optional(),
  designRefs: z.array(nonEmpty.max(40)).max(40).optional(),
  dependencies: z.array(nonEmpty.max(40)).max(20).optional(),
  ownerAgentId: nonEmpty.max(60).optional(),
  readPaths: z.array(pathString).max(40).optional(),
  writePaths: z.array(pathString).max(40).optional(),
  handoff: z.string().max(1000).optional(),
  acceptanceNotes: z.string().max(1000).optional(),
  priority: z.number().int().min(0).max(100).optional(),
})

export const reviseTaskInputSchema = z.object({
  taskId: nonEmpty.max(40),
  expectedRevision: z.number().int().min(1),
  changes: taskChangesSchema,
  reason: nonEmpty.max(500),
})

export const sendMessageInputSchema = z.object({
  to: nonEmpty.max(60),
  kind: z.enum(TASK_MESSAGE_KINDS),
  body: nonEmpty.max(4000),
  replyTo: nonEmpty.max(60).optional(),
  requiresReply: z.boolean().optional().default(false),
  refs: z.array(pathString).max(20).optional().default([]),
  taskId: nonEmpty.max(40).optional(),
  taskRevision: z.number().int().min(1).optional(),
})

export const readInboxInputSchema = z.object({
  taskId: nonEmpty.max(40).optional(),
  includeRead: z.boolean().optional().default(false),
})

export const ackAssignmentInputSchema = z.object({
  assignmentMessageId: nonEmpty.max(60),
  understoodScope: z.array(nonEmpty.max(300)).min(1).max(40),
  handoff: z.string().max(1000).optional(),
})

export const reportBlockedInputSchema = z.object({
  reason: nonEmpty.max(2000),
  taskId: nonEmpty.max(40).optional(),
  requiresReply: z.boolean().optional().default(true),
})

export const handoffInputSchema = z.object({
  changedPaths: z.array(pathString).max(80).optional().default([]),
  summary: nonEmpty.max(2000),
  remaining: z.string().max(1000).optional(),
  refs: z.array(pathString).max(40).optional().default([]),
})

export const spawnAgentInputSchema = z.object({
  agentId: z.string().regex(/^[A-Za-z0-9_-]{2,40}$/),
  name: nonEmpty.max(60),
  responsibility: z.string().max(500).optional(),
})

export const waitAgentInputSchema = z.object({
  agentIds: z.array(nonEmpty.max(40)).max(20).optional(),
})

export const cancelAgentInputSchema = z.object({
  agentId: nonEmpty.max(40),
  reason: z.string().max(500).optional(),
})

export const listDirectoryInputSchema = z.object({
  path: z.string().max(500).optional().default('.'),
})

export const globInputSchema = z.object({
  pattern: nonEmpty.max(300),
  path: z.string().max(500).optional().default('.'),
})

export const grepInputSchema = z.object({
  pattern: nonEmpty.max(500),
  path: z.string().max(500).optional().default('.'),
  glob: z.string().max(300).optional(),
  maxResults: z.number().int().min(1).max(200).optional().default(80),
})

export const readInputSchema = z.object({
  path: pathString,
  startLine: z.number().int().min(1).optional(),
  endLine: z.number().int().min(1).optional(),
})

export const getFileInfoInputSchema = z.object({
  path: pathString,
})

export const readImageInputSchema = z.object({
  path: pathString,
})

export const getDiffInputSchema = z.object({
  changeSetId: nonEmpty.max(60),
  path: pathString,
})

export const readArtifactInputSchema = z.object({
  versionId: nonEmpty.max(120),
  section: z.string().max(120).optional(),
})

export const writeFileInputSchema = z.object({
  path: pathString,
  content: z.string().max(1_000_000),
})

export const editInputSchema = z.object({
  path: pathString,
  oldText: nonEmpty.max(100_000),
  newText: z.string().max(100_000),
  expectedHash: z.string().max(100).optional(),
})

export const applyPatchInputSchema = z.object({
  edits: z
    .array(
      z.object({
        path: pathString,
        oldText: nonEmpty.max(100_000),
        newText: z.string().max(100_000),
      }),
    )
    .min(1)
    .max(40),
})

export const mkdirInputSchema = z.object({
  path: pathString,
})

export const moveInputSchema = z.object({
  from: pathString,
  to: pathString,
})

export const deleteInputSchema = z.object({
  path: pathString,
  recursive: z.boolean().optional().default(false),
})

export const shellInputSchema = z.object({
  command: nonEmpty.max(8000),
  cwd: z.string().max(500).optional().default('.'),
  purpose: nonEmpty.max(500),
  timeoutSec: z.number().int().min(1).max(3600).optional(),
})

export const TOOL_INPUT_SCHEMAS: Record<ToolName, z.ZodType> = {
  list_directory: listDirectoryInputSchema,
  glob: globInputSchema,
  grep: grepInputSchema,
  read: readInputSchema,
  mcp_call: z.object({ toolId: z.string().min(1).max(180), argumentsJson: z.string().max(8192) }).strict(),
  get_file_info: getFileInfoInputSchema,
  read_image: readImageInputSchema,
  get_diff: getDiffInputSchema,
  read_artifact: readArtifactInputSchema,
  ask_user: askUserInputSchema,
  present_proposals: presentProposalsInputSchema,
  list_roles: listRolesInputSchema,
  create_discussion_role: createDiscussionRoleInputSchema,
  select_participants: selectParticipantsInputSchema,
  open_topic: openTopicInputSchema,
  finish_round: finishRoundInputSchema,
  request_decision: requestDecisionInputSchema,
  publish_artifact: publishArtifactInputSchema,
  submit_review: submitReviewInputSchema,
  submit_task_plan: submitTaskPlanInputSchema,
  spawn_agent: spawnAgentInputSchema,
  wait_agent: waitAgentInputSchema,
  cancel_agent: cancelAgentInputSchema,
  revise_task: reviseTaskInputSchema,
  send_message: sendMessageInputSchema,
  read_inbox: readInboxInputSchema,
  ack_assignment: ackAssignmentInputSchema,
  report_blocked: reportBlockedInputSchema,
  handoff: handoffInputSchema,
  write: writeFileInputSchema,
  edit: editInputSchema,
  apply_patch: applyPatchInputSchema,
  mkdir: mkdirInputSchema,
  move: moveInputSchema,
  delete: deleteInputSchema,
  shell: shellInputSchema,
}

/** 工具输出的统一结构。 */
export const toolResultSchema = z.object({
  ok: z.boolean(),
  summary: z.string().optional(),
  data: z.record(z.string(), z.unknown()).optional(),
  errorCode: z.string().optional(),
  errorMessage: z.string().optional(),
  retryable: z.boolean().optional(),
})

export type ToolResult = z.infer<typeof toolResultSchema>

export function makeToolError(errorCode: string, errorMessage: string, data?: Record<string, unknown>): ToolResult {
  return { ok: false, errorCode, errorMessage, data }
}

export function makeToolOk(summary: string, data?: Record<string, unknown>): ToolResult {
  return { ok: true, summary, data }
}

export const TOOL_TITLES: Record<ToolName, string> = {
  list_directory: '列目录',
  glob: '查找文件',
  grep: '搜索内容',
  read: '读取文件',
  mcp_call: '调用只读 MCP 工具',
  get_file_info: '文件信息',
  read_image: '读取图片',
  get_diff: '查看差异',
  read_artifact: '读取产物',
  ask_user: '向用户提问',
  present_proposals: '提交方案',
  list_roles: '列出角色',
  create_discussion_role: '创建临时角色',
  select_participants: '选择参会者与议程',
  open_topic: '开启议题',
  finish_round: '结束轮次',
  request_decision: '请求用户裁决',
  publish_artifact: '发布文档',
  submit_review: '提交审查意见',
  submit_task_plan: '提交任务计划',
  spawn_agent: '创建执行 Agent',
  wait_agent: '查看执行 Agent',
  cancel_agent: '取消执行 Agent',
  revise_task: '修订任务',
  send_message: '发送消息',
  read_inbox: '读取收件箱',
  ack_assignment: '确认派工',
  report_blocked: '报告阻塞',
  handoff: '交接任务',
  write: '写入文件',
  edit: '编辑文件',
  apply_patch: '批量补丁',
  mkdir: '创建目录',
  move: '移动文件',
  delete: '删除文件',
  shell: '执行命令',
}
