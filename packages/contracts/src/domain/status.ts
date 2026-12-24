/**
 * 领域枚举与状态值对象。状态枚举只在 contracts 与 workflow 内定义，其他页面引用而非复制。
 */

export const RUN_STATUSES = [
  'active',
  'waiting',
  'pausing',
  'paused',
  'recovering',
  'cancelling',
  'completed',
  'cancelled',
  'failed',
] as const

export type RunStatus = (typeof RUN_STATUSES)[number]

/** 占用全局唯一运行名额的状态（含等待、暂停与恢复中）。 */
export const ACTIVE_RUN_STATUSES = [
  'active',
  'waiting',
  'pausing',
  'paused',
  'recovering',
  'cancelling',
] as const

export type ActiveRunStatus = (typeof ACTIVE_RUN_STATUSES)[number]

export const TERMINAL_RUN_STATUSES = ['completed', 'cancelled', 'failed'] as const

export type TerminalRunStatus = (typeof TERMINAL_RUN_STATUSES)[number]

export function isActiveRunStatus(status: RunStatus): status is ActiveRunStatus {
  return (ACTIVE_RUN_STATUSES as readonly string[]).includes(status)
}

export function isTerminalRunStatus(status: RunStatus): status is TerminalRunStatus {
  return (TERMINAL_RUN_STATUSES as readonly string[]).includes(status)
}

export const PHASES = [
  'preflight',
  'clarify',
  'propose',
  'choose',
  'roster',
  'open_topic',
  'speak',
  'summarize_round',
  'decide',
  'next_topic',
  'requirements',
  'review_req',
  'resolve_req',
  'design',
  'plan',
  'execute',
  'summarize_execution',
  'review_code',
  'resolve_code',
  'deliver',
] as const

export type Phase = (typeof PHASES)[number]

/** 主画布节点类型。 */
export const NODE_KINDS = [
  'clarify',
  'proposal',
  'discussion',
  'requirements',
  'requirement_review',
  'design',
  'plan',
  'task',
  'execution_summary',
  'code_review',
  'delivery',
] as const

export type NodeKind = (typeof NODE_KINDS)[number]

export const NODE_STATUSES = ['running', 'done', 'failed', 'cancelled', 'interrupted'] as const

export type NodeStatus = (typeof NODE_STATUSES)[number]

export const TASK_STATUSES = [
  'planned',
  'offered',
  'acknowledged',
  'ready',
  'running',
  'waiting_approval',
  'needs_clarification',
  'blocked',
  'done',
  'failed',
  'cancelled',
] as const

export type TaskStatus = (typeof TASK_STATUSES)[number]

export const TASK_TERMINAL_STATUSES: readonly TaskStatus[] = ['done', 'failed', 'cancelled']

export function isTaskTerminal(status: TaskStatus): boolean {
  return TASK_TERMINAL_STATUSES.includes(status)
}

/** 发起工具的 Agent 岗位。模板文本不包含权限，权限由 tools 注册表按岗位与阶段计算。 */
export const AGENT_ROLES = [
  'host',
  'discussant',
  'design_author',
  'orchestrator',
  'executor',
  'reviewer_requirements',
  'reviewer_code',
] as const

export type AgentRole = (typeof AGENT_ROLES)[number]

export const INTERACTION_KINDS = [
  'clarification',
  'proposal',
  'topic_decision',
  'requirement_review',
  'code_review',
] as const

export type InteractionKind = (typeof INTERACTION_KINDS)[number]

export const INTERACTION_STATES = ['open', 'resolved', 'stale', 'cancelled'] as const

export type InteractionState = (typeof INTERACTION_STATES)[number]

export const APPROVAL_KINDS = ['shell', 'init'] as const

export type ApprovalKind = (typeof APPROVAL_KINDS)[number]

export const APPROVAL_STATES = ['pending', 'granted', 'denied', 'stale', 'consumed'] as const

export type ApprovalState = (typeof APPROVAL_STATES)[number]

export const APPROVAL_DECISIONS = ['once', 'deny', 'all_for_run'] as const

export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number]

export const SHELL_POLICIES = ['ask', 'allow_all'] as const

export type ShellPolicy = (typeof SHELL_POLICIES)[number]

export const COMMAND_STATES = [
  'pending',
  'running',
  'exited',
  'failed',
  'timed_out',
  'cancelled',
  'unknown',
] as const

export type CommandState = (typeof COMMAND_STATES)[number]

export const ARTIFACT_KINDS = ['requirements', 'design', 'tasks'] as const

export type ArtifactKind = (typeof ARTIFACT_KINDS)[number]

export const ARTIFACT_LABELS: Record<ArtifactKind, string> = {
  requirements: '需求规格',
  design: '设计规格',
  tasks: '任务清单',
}

export function artifactVersionLabel(kind: ArtifactKind, versionNo: number): string {
  return `${kind}-v${versionNo}`
}

export const REVIEW_SCOPES = ['requirements', 'code'] as const

export type ReviewScope = (typeof REVIEW_SCOPES)[number]

export const ISSUE_SEVERITIES = ['low', 'medium', 'high', 'critical'] as const

export type IssueSeverity = (typeof ISSUE_SEVERITIES)[number]

export const ISSUE_ORIGINS = ['reviewer', 'user'] as const

export type IssueOrigin = (typeof ISSUE_ORIGINS)[number]

export const CHANGE_TYPES = ['added', 'modified', 'deleted', 'renamed'] as const

export type ChangeType = (typeof CHANGE_TYPES)[number]

export const CHANGE_SOURCES = ['agent', 'command', 'external', 'unconfirmed'] as const

export type ChangeSource = (typeof CHANGE_SOURCES)[number]

export const TASK_MESSAGE_KINDS = [
  'assign',
  'revise',
  'ack',
  'question',
  'answer',
  'blocked',
  'progress',
  'handoff',
  'stop',
  'stopped',
] as const

export type TaskMessageKind = (typeof TASK_MESSAGE_KINDS)[number]

export const RUN_PHASE_TITLES: Record<Phase, string> = {
  preflight: '绑定与基线',
  clarify: '需求澄清',
  propose: '备选方案',
  choose: '方案确认',
  roster: '角色与议程',
  open_topic: '议题开场',
  speak: '群聊讨论',
  summarize_round: '轮次总结',
  decide: '用户裁决',
  next_topic: '下一议题',
  requirements: '编写需求',
  review_req: '需求审查',
  resolve_req: '需求复议处理',
  design: '设计规格',
  plan: '任务编排',
  execute: '并行执行',
  summarize_execution: '执行总结',
  review_code: '代码审查',
  resolve_code: '代码修复处理',
  deliver: '交付',
}

export const RUN_STATUS_TITLES: Record<RunStatus, string> = {
  active: '执行中',
  waiting: '等待用户',
  pausing: '暂停中',
  paused: '已暂停',
  recovering: '恢复核对',
  cancelling: '取消中',
  completed: '已交付',
  cancelled: '已取消',
  failed: '失败',
}

export const TASK_STATUS_TITLES: Record<TaskStatus, string> = {
  planned: '已计划',
  offered: '已派工',
  acknowledged: '已确认',
  ready: '就绪',
  running: '执行中',
  waiting_approval: '等待审批',
  needs_clarification: '待澄清',
  blocked: '受阻',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消',
}
