import { z } from 'zod'
import {
  INTERACTION_KINDS,
  RUN_STATUSES,
  SHELL_POLICIES,
  NODE_KINDS,
} from './status.js'
import { modelRefSchema, runLimitsSchema } from './common.js'

const nonEmpty = z.string().trim().min(1)

/**
 * 凭据只保存环境变量引用（env:VAR）；拒绝明文密钥或其他引用形式。
 * 服务端仅解析 env 引用，明文密钥不进入数据库/接口/界面。
 */
export const credentialRefSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^env:[A-Za-z_][A-Za-z0-9_]*$/, '凭据引用需为 env:变量名 形式（例如 env:DEEPSEEK_API_KEY）；不接受明文密钥')

export const API_PREFIX = '/api/v1'

// ── 工作区 ──
export const pickDirectoryRequestSchema = z.object({ mode: z.enum(['directory', 'file']) }).strict()
export type PickDirectoryRequest = z.infer<typeof pickDirectoryRequestSchema>
export interface PickDirectoryResult {
  path: string | null
}

/** 资源管理器“复制文件地址”会给整个路径加双引号。 */
export function normalizeWorkspaceInput(input: string): string {
  const path = input.trim()
  return path.length >= 2 && path.startsWith('"') && path.endsWith('"') ? path.slice(1, -1).trim() : path
}

export const bindWorkspaceRequestSchema = z.object({
  path: nonEmpty.max(1000),
  name: z.string().trim().min(1).max(120).optional(),
})
export type BindWorkspaceRequest = z.infer<typeof bindWorkspaceRequestSchema>

export const initWorkspaceRequestSchema = z.object({
  reason: z.string().max(500).optional(),
})

// ── 运行 ──
export const createRunRequestSchema = z.object({
  ...runLimitsSchema.partial().shape,
  workspaceId: nonEmpty,
  idea: nonEmpty.max(8000),
  maxRounds: z.number().int().min(1).max(10).optional(),
  modelRef: modelRefSchema.partial().optional(),
})
export type CreateRunRequest = z.infer<typeof createRunRequestSchema>

export const lifecycleRequestSchema = z.object({
  expectedVersion: z.number().int().min(1),
  reason: z.string().max(500).optional(),
})
export type LifecycleRequest = z.infer<typeof lifecycleRequestSchema>

// ── 表单回答 ──
export const clarificationAnswerPayloadSchema = z.object({
  answers: z.record(
    z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
    z.union([z.string().max(2000), z.array(z.string().max(2000)).max(20)]),
  ),
})
export type ClarificationAnswerPayload = z.infer<typeof clarificationAnswerPayloadSchema>

export const proposalAnswerPayloadSchema = z.union([
  z.object({ action: z.literal('select'), proposalId: nonEmpty.max(40) }),
  z.object({
    action: z.literal('feedback'),
    text: nonEmpty.max(4000),
    targetId: z.string().max(40).optional(),
  }),
])
export type ProposalAnswerPayload = z.infer<typeof proposalAnswerPayloadSchema>

export const topicDecisionAnswerPayloadSchema = z.union([
  z.object({ optionId: nonEmpty.max(40) }),
  z.object({ customText: nonEmpty.max(4000) }),
])
export type TopicDecisionAnswerPayload = z.infer<typeof topicDecisionAnswerPayloadSchema>

export const reviewAnswerPayloadSchema = z.union([
  z.object({
    action: z.literal('resolve'),
    selectedIssueIds: z.array(nonEmpty.max(40)).max(60).default([]),
    additions: z.array(nonEmpty.max(2000)).max(20).default([]),
  }),
  z.object({ action: z.literal('ignore_all') }),
])
export type ReviewAnswerPayload = z.infer<typeof reviewAnswerPayloadSchema>

export const answerRequestSchema = z.object({
  kind: z.enum(INTERACTION_KINDS),
  expectedVersion: z.number().int().min(1),
  payload: z.record(z.string(), z.unknown()),
})
export type AnswerRequest = z.infer<typeof answerRequestSchema>

// ── 审批与 Shell 策略 ──
export const approvalDecisionRequestSchema = z.object({
  decision: z.enum(['once', 'deny', 'all_for_run']),
  reason: z.string().max(500).optional(),
})
export type ApprovalDecisionRequest = z.infer<typeof approvalDecisionRequestSchema>

export const shellPolicyRequestSchema = z.object({
  policy: z.enum(SHELL_POLICIES),
})
export type ShellPolicyRequest = z.infer<typeof shellPolicyRequestSchema>

import { capabilityFields } from './capabilities.js'
export const roleCreateRequestSchema = z.object({
  ...capabilityFields,
  templateId: z.string().regex(/^[A-Za-z0-9_-]{2,40}$/).optional(),
  name: nonEmpty.max(60),
  responsibility: nonEmpty.max(500),
  focus: z.array(nonEmpty.max(120)).max(8).optional(),
  prompt: z.string().max(8000).optional(),
  modelRef: modelRefSchema.optional(),
})
export type RoleCreateRequest = z.infer<typeof roleCreateRequestSchema>

export const roleUpdateRequestSchema = z.object({
  ...capabilityFields,
  name: nonEmpty.max(60).optional(),
  responsibility: nonEmpty.max(500).optional(),
  focus: z.array(nonEmpty.max(120)).max(8).optional(),
  prompt: z.string().max(8000).optional(),
  /** null 表示清除角色模型覆盖，回到运行默认；缺省表示保持不变。 */
  modelRef: modelRefSchema.nullable().optional(),
})
export type RoleUpdateRequest = z.infer<typeof roleUpdateRequestSchema>

// ── 供应商与模型 ──
export const providerCreateRequestSchema = z.object({
  providerId: z.string().regex(/^[A-Za-z0-9_-]{2,40}$/).optional(),
  name: nonEmpty.max(80),
  baseUrl: nonEmpty.max(500).url(),
  protocol: z.enum(['chat_completions', 'responses']),
  credentialRef: credentialRefSchema,
  timeoutSec: z.number().int().min(1).max(600).optional(),
  enabled: z.boolean().optional(),
})
export type ProviderCreateRequest = z.infer<typeof providerCreateRequestSchema>

export const providerUpdateRequestSchema = z.object({
  name: nonEmpty.max(80).optional(),
  baseUrl: nonEmpty.max(500).url().optional(),
  protocol: z.enum(['chat_completions', 'responses']).optional(),
  credentialRef: credentialRefSchema.optional(),
  timeoutSec: z.number().int().min(1).max(600).optional(),
  enabled: z.boolean().optional(),
})
export type ProviderUpdateRequest = z.infer<typeof providerUpdateRequestSchema>

export const modelCreateRequestSchema = z.object({
  modelId: nonEmpty.max(80),
  providerId: nonEmpty.max(40),
  window: z.number().int().min(1000).max(10_000_000).optional(),
  maxOutput: z.number().int().min(100).max(1_000_000).optional(),
  thinking: z.boolean().optional(),
  effort: z.enum(['low', 'medium', 'high', 'max']).optional(),
  tools: z.boolean().optional(),
  images: z.boolean().optional(),
  cacheUsage: z.boolean().optional(),
})

export const modelDeleteRequestSchema = z.object({
  replacementModelId: nonEmpty.max(80).optional(),
}).strict()
export type ModelDeleteRequest = z.infer<typeof modelDeleteRequestSchema>

export const modelUpdateRequestSchema = z.object({
  window: z.number().int().min(1000).max(10_000_000).optional(),
  maxOutput: z.number().int().min(100).max(1_000_000).optional(),
  thinking: z.boolean().optional(),
  effort: z.enum(['low', 'medium', 'high', 'max']).optional(),
  tools: z.boolean().optional(),
  images: z.boolean().optional(),
  cacheUsage: z.boolean().optional(),
})

// ── 查询参数 ──
export const runListQuerySchema = z.object({
  trashed: z.enum(['true', 'false']).transform((value) => value === 'true').optional(),
  workspaceId: z.string().optional(),
  q: z.string().max(100).optional(),
  status: z.enum(RUN_STATUSES).optional(),
  startedFrom: z.string().optional(),
  startedBefore: z.string().optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
})
export type RunListQuery = z.infer<typeof runListQuerySchema>

export const timelineQuerySchema = z.object({
  throughSeq: z.coerce.number().int().min(0).optional(),
  afterSeq: z.coerce.number().int().min(0).optional(),
  /** 向前翻页（加载更早事件）：只返回 seq < beforeSeq 的最近 limit 条（与 afterSeq 可同时作为上下界）。 */
  beforeSeq: z.coerce.number().int().min(1).optional(),
  nodeId: z.string().optional(),
  agentId: z.string().optional(),
  kind: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
})
export type TimelineQuery = z.infer<typeof timelineQuerySchema>

export const atSeqQuerySchema = z.object({
  atSeq: z.coerce.number().int().min(0).optional(),
})

export const nodeQuerySchema = z.object({
  attemptId: z.string().optional(),
  atSeq: z.coerce.number().int().min(0).optional(),
  messageLimit: z.coerce.number().int().min(1).max(200).optional(),
})

export const filePreviewQuerySchema = z.object({
  path: z.string().min(1).max(500),
  startLine: z.coerce.number().int().min(1).optional(),
  endLine: z.coerce.number().int().min(1).optional(),
  maxBytes: z.coerce.number().int().min(1024).max(512 * 1024).optional(),
})
export type FilePreviewQuery = z.infer<typeof filePreviewQuerySchema>

export const artifactQuerySchema = z.object({
  atSeq: z.coerce.number().int().min(0).optional(),
  download: z.union([z.literal('1'), z.literal('true'), z.literal('0'), z.literal('false')]).optional(),
  section: z.string().optional(),
})

export const changesQuerySchema = z.object({
  atSeq: z.coerce.number().int().min(0).optional(),
  fileId: z.string().optional(),
})

export const eventsQuerySchema = z.object({
  after: z.coerce.number().int().min(0).optional(),
})

export const historyAtSeqQuerySchema = z.object({
  atSeq: z.coerce.number().int().min(0).optional(),
})

export const nodeKindsSchema = z.enum(NODE_KINDS)

export const SESSION_COOKIE = 'sew_session'
export const CSRF_HEADER = 'x-csrf-token'
export const IDEMPOTENCY_HEADER = 'idempotency-key'
export const REQUEST_ID_HEADER = 'x-request-id'
export const SESSION_HEADER = 'x-sew-csrf'
