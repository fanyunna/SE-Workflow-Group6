import { z } from 'zod'
import {
  CHANGE_SOURCES,
  CHANGE_TYPES,
  ISSUE_ORIGINS,
  ISSUE_SEVERITIES,
  TASK_STATUSES,
  type ArtifactKind,
} from './status.js'

export const modelRefSchema = z.object({
  providerId: z.string().min(1),
  modelId: z.string().min(1),
  effort: z.enum(['low', 'medium', 'high', 'max']).optional(),
})
export type ModelRef = z.infer<typeof modelRefSchema>

/** 自定义名称的官方端点与内置供应商使用相同的思考参数。 */
export function isDeepSeek(provider: { providerId: string; baseUrl?: string }): boolean {
  return provider.providerId === 'deepseek' || /^https?:\/\/api\.deepseek\.com(?::\d+)?(?:\/|$)/i.test(provider.baseUrl ?? '')
}

export function effectiveEffort(provider: { providerId: string; baseUrl?: string }, effort: ModelRef['effort']) {
  return effort === 'medium' && isDeepSeek(provider) ? 'high' : effort ?? 'high'
}

export const routeSnapshotSchema = z.object({
  providerId: z.string().min(1),
  modelId: z.string().min(1),
  protocol: z.enum(['chat_completions', 'responses']),
  baseUrl: z.string().min(1),
  credentialRef: z.string().min(1),
  timeoutSec: z.number().int().min(1),
  thinking: z.boolean().optional(),
  effort: z.enum(['low', 'medium', 'high', 'max']).optional(),
  tools: z.boolean().optional(),
  images: z.boolean().optional(),
  cacheUsage: z.boolean().optional(),
})
export type RouteSnapshot = z.infer<typeof routeSnapshotSchema>

export const runLimitsSchema = z.object({
  maxTopics: z.number().int().min(1).max(10),
  maxSubAgents: z.number().int().min(1).max(40),
}).strict()
export type RunLimits = z.infer<typeof runLimitsSchema>
export const DEFAULT_MAX_ROUNDS = 1
export const DEFAULT_RUN_LIMITS: RunLimits = { maxTopics: 10, maxSubAgents: 3 }

export const runConfigSchema = z.object({
  ...runLimitsSchema.partial().shape,
  maxRounds: z.number().int().min(1),
  modelRef: modelRefSchema,
  /** 运行开始时冻结的模型路由与能力快照；运行期间供应商/模型配置变化不影响本运行。 */
  routeSnapshot: routeSnapshotSchema.optional(),
  shellPolicy: z.enum(['ask', 'allow_all']),
  workspaceMode: z.literal('shared'),
  scheduler: z.object({
    maxWorkers: z.number().int().min(1).max(8),
    replyReminderSec: z.number().int().min(1),
  }),
  shell: z.object({ terminal: z.string().optional(), timeoutSec: z.number().int().min(1) }),
  context: z.object({
    window: z.number().int().min(1000),
    maxOutput: z.number().int().min(100),
    triggerRatio: z.number().min(0.1).max(0.95),
    retainRatio: z.number().min(0.01).max(0.9),
  }),
})
export type RunConfig = z.infer<typeof runConfigSchema>

export const taskSnapshotSchema = z.object({
  taskId: z.string().min(1),
  revision: z.number().int().min(1),
  title: z.string().min(1),
  objective: z.string().min(1),
  requirements: z.array(z.string()).default([]),
  designRefs: z.array(z.string()).default([]),
  dependencies: z.array(z.string()).default([]),
  ownerAgentId: z.string().min(1),
  readPaths: z.array(z.string()).default([]),
  writePaths: z.array(z.string()).default([]),
  handoff: z.string().default(''),
  acceptanceNotes: z.string().default(''),
  priority: z.number().int().min(0).max(100).default(50),
  status: z.enum(TASK_STATUSES),
  nodeId: z.string().optional(),
})
export type TaskSnapshot = z.infer<typeof taskSnapshotSchema>

export const reviewIssueSchema = z.object({
  issueId: z.string().min(1),
  location: z.string().min(1),
  title: z.string().min(1),
  impact: z.string().min(1),
  evidence: z.string().min(1),
  suggestion: z.string().min(1),
  severity: z.enum(ISSUE_SEVERITIES),
  origin: z.enum(ISSUE_ORIGINS).default('reviewer'),
})
export type ReviewIssue = z.infer<typeof reviewIssueSchema>

export const changeFileSummarySchema = z.object({
  fileId: z.string().min(1),
  path: z.string().min(1),
  changeType: z.enum(CHANGE_TYPES),
  oldPath: z.string().optional(),
  oldHash: z.string().nullable().optional(),
  newHash: z.string().nullable().optional(),
  oldSize: z.number().int().optional(),
  newSize: z.number().int().optional(),
  binary: z.boolean().default(false),
  truncated: z.boolean().default(false),
  source: z.enum(CHANGE_SOURCES),
  diffRef: z.string().optional(),
})
export type ChangeFileSummary = z.infer<typeof changeFileSummarySchema>

export const artifactVersionRefSchema = z.object({
  kind: z.enum(['requirements', 'design', 'tasks']),
  versionNo: z.number().int().min(1),
  versionId: z.string().min(1),
  versionLabel: z.string().min(1),
})
export type ArtifactVersionRef = z.infer<typeof artifactVersionRefSchema>

/** 交付时冻结的清单引用。 */
export const deliveryRecordSchema = z.object({
  deliveryId: z.string(),
  changeSetId: z.string().optional(),
  artifactVersions: z.array(artifactVersionRefSchema).default([]),
  taskStatuses: z
    .array(z.object({ taskId: z.string(), status: z.enum(TASK_STATUSES), revision: z.number().int() }))
    .default([]),
  reviewIds: z.array(z.string()).default([]),
  ignoredIssueIds: z.array(z.string()).default([]),
  verification: z
    .object({ testsRun: z.boolean(), notes: z.string().optional() })
    .default({ testsRun: false }),
  recordedAt: z.string(),
})
export type DeliveryRecord = z.infer<typeof deliveryRecordSchema>

export function versionLabel(kind: ArtifactKind, versionNo: number): string {
  return `${kind}-v${versionNo}`
}

export const usageSchema = z.object({
  inputTokens: z.number().int().min(0).default(0),
  outputTokens: z.number().int().min(0).default(0),
  cachedTokens: z.number().int().min(0).default(0),
  requests: z.number().int().min(0).default(0),
})
export type UsageSummary = z.infer<typeof usageSchema>

export const actorRefSchema = z.object({
  agentId: z.string().min(1),
  name: z.string().min(1),
  role: z.string().min(1),
})
export type ActorRef = z.infer<typeof actorRefSchema>

export const orderEntrySchema = actorRefSchema
