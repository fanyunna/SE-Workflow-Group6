import {
  ARTIFACT_LABELS,
  EVENT_DEF_MAP,
  RUN_PHASE_TITLES,
  RUN_STATUS_TITLES,
  TASK_STATUS_TITLES,
  TOOL_TITLES,
  eventFamilyOf,
} from '@se-workflow/contracts'
import type {
  AgentRole,
  ApprovalKind,
  ApprovalState,
  ArtifactKind,
  ChangeSource,
  ChangeType,
  InteractionKind,
  InteractionState,
  IssueSeverity,
  NodeKind,
  NodeStatus,
  Phase,
  ReviewScope,
  RoleTemplateView,
  RunStatus,
  ShellPolicy,
  TaskStatus,
} from '@se-workflow/contracts'

/** 语义色：颜色永远与图标 + 文字一起出现，不单独用颜色表达状态。 */
export type Tone = 'ok' | 'wait' | 'err' | 'info' | 'muted'

export const NODE_KIND_ORDER: NodeKind[] = [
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
]

export const NODE_KIND_TITLES: Record<NodeKind, string> = {
  clarify: '需求澄清',
  proposal: '方案选择',
  discussion: '群聊讨论',
  requirements: '需求规格',
  requirement_review: '需求审查',
  design: '设计规格',
  plan: '任务编排',
  task: '并行执行',
  execution_summary: '执行总结',
  code_review: '代码审查',
  delivery: '代码交付',
}

export const NODE_STATUS_TITLES: Record<NodeStatus, string> = {
  running: '进行中',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消',
  interrupted: '已中断',
}

export const APPROVAL_STATE_TITLES: Record<ApprovalState, string> = {
  pending: '待审批',
  granted: '已批准一次',
  denied: '已拒绝',
  stale: '已过期',
  consumed: '已执行',
}

export const APPROVAL_KIND_TITLES: Record<ApprovalKind, string> = {
  shell: 'Shell 命令',
  init: 'Git 初始化',
}

export const INTERACTION_STATE_TITLES: Record<InteractionState, string> = {
  open: '待处理',
  resolved: '已处理',
  stale: '已过期',
  cancelled: '已取消',
}

export const INTERACTION_KIND_TITLES: Record<InteractionKind, string> = {
  clarification: '需求澄清',
  proposal: '方案选择',
  topic_decision: '议题裁决',
  requirement_review: '需求审查',
  code_review: '代码审查',
}

/** 思考强度中文展示（配置/接口仍使用 low/medium/high/max）。 */
export const EFFORT_TITLES: Record<string, string> = { low: '低', medium: '中', high: '高', max: '最高' }
export function effortTitle(effort?: string | null): string {
  return effort ? (EFFORT_TITLES[effort] ?? effort) : '默认'
}

export const AGENT_ROLE_TITLES: Record<string, string> = {
  user: '用户',
  host: '主持人',
  discussant: '讨论成员',
  design_author: '设计作者',
  orchestrator: '编排器',
  executor: '执行者',
  reviewer_requirements: '需求审查',
  reviewer_code: '代码审查',
}

export const ARTIFACT_KIND_TITLES: Record<ArtifactKind, string> = { ...ARTIFACT_LABELS }

/** 产物尚未生成时展示的来源阶段。 */
export const ARTIFACT_SOURCE_PHASE: Record<ArtifactKind, { phase: string; title: string }> = {
  requirements: { phase: 'requirements', title: '需求编写' },
  design: { phase: 'design', title: '设计规格' },
  tasks: { phase: 'plan', title: '任务编排' },
}

export const CHANGE_TYPE_TITLES: Record<ChangeType, string> = {
  added: '新增',
  modified: '修改',
  deleted: '删除',
  renamed: '重命名',
}

export const CHANGE_SOURCE_TITLES: Record<ChangeSource, string> = {
  agent: 'Agent 写入',
  command: '命令产生',
  external: '外部编辑',
  unconfirmed: '来源待确认',
}

export const CHANGE_TYPE_TONES: Record<ChangeType, Tone> = {
  added: 'ok',
  modified: 'info',
  deleted: 'err',
  renamed: 'info',
}

export const SEVERITY_TITLES: Record<IssueSeverity, string> = {
  low: '低',
  medium: '一般',
  high: '重要',
  critical: '严重',
}

export const SEVERITY_TONES: Record<IssueSeverity, Tone> = {
  low: 'muted',
  medium: 'info',
  high: 'wait',
  critical: 'err',
}

export const REVIEW_SCOPE_TITLES: Record<ReviewScope, string> = {
  requirements: '需求审查',
  code: '代码审查',
}

export const REVIEW_STATE_TITLES: Record<string, string> = {
  pending: '待处置',
  passed: '已通过',
  ignored: '已忽略',
  revise: '需修订',
}

export const SHELL_POLICY_TITLES: Record<ShellPolicy, string> = {
  ask: '逐条审批',
  allow_all: '本次全部批准',
}

export const TOOL_STATUS_TITLES: Record<string, string> = {
  ok: '已完成',
  error: '失败',
  denied: '已拒绝',
  pending: '等待中',
  unknown: '结果未知',
}

export const TOOL_STATUS_TONES: Record<string, Tone> = {
  ok: 'ok',
  error: 'err',
  denied: 'err',
  pending: 'wait',
  unknown: 'wait',
}

export const ROLE_ORIGIN_TITLES: Record<RoleTemplateView['origin'], string> = {
  builtin: '内置模板',
  user: '用户模板',
  run: '运行内临时角色',
}

export const TASK_MESSAGE_KIND_TITLES: Record<string, string> = {
  assign: '派工',
  revise: '修订任务',
  ack: '确认',
  question: '提问',
  answer: '答复',
  blocked: '阻塞',
  progress: '进度',
  handoff: '交接',
  stop: '停止',
  stopped: '已停止',
}

export const EVENT_FAMILY_TITLES: Record<string, string> = {
  run: '运行',
  baseline: '基线',
  node: '节点',
  agent: '智能体',
  message: '消息',
  tool: '工具',
  meeting: '会议',
  interaction: '交互',
  artifact: '产物',
  review: '审查',
  task: '任务',
  approval: '审批',
  command: '命令',
  changes: '变更',
  delivery: '交付',
  context: '上下文',
  usage: '用量',
  unknown: '其他',
}

export const EVENT_FAMILY_ORDER: string[] = [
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
]

export function eventFamilyLabel(kind: string): string {
  return EVENT_FAMILY_TITLES[eventFamilyOf(kind)] ?? '其他'
}

export function eventKindDescription(kind: string): string {
  const def = (EVENT_DEF_MAP as Record<string, { description?: string } | undefined>)[kind]
  return def?.description ?? kind
}

export function eventKindLabel(kind: string): string {
  const family = eventFamilyLabel(kind)
  const desc = (EVENT_DEF_MAP as Record<string, { description?: string } | undefined>)[kind]?.description
  return desc ? `${family} · ${desc}` : `${family} · ${kind}`
}

export function phaseTitle(phase: Phase | string): string {
  return (RUN_PHASE_TITLES as Record<string, string>)[phase] ?? phase
}

export function runStatusTitle(status: RunStatus | string): string {
  return (RUN_STATUS_TITLES as Record<string, string>)[status] ?? status
}

export function taskStatusTitle(status: TaskStatus | string): string {
  return (TASK_STATUS_TITLES as Record<string, string>)[status] ?? status
}

export function agentRoleTitle(role: string | undefined | null): string {
  if (!role) return ''
  return AGENT_ROLE_TITLES[role] ?? role
}

export function agentRoleName(role: AgentRole | string): string {
  return AGENT_ROLE_TITLES[role] ?? role
}

export function runStatusTone(status: RunStatus | string): Tone {
  switch (status) {
    case 'active':
    case 'recovering':
      return 'info'
    case 'waiting':
    case 'pausing':
    case 'paused':
    case 'cancelling':
      return 'wait'
    case 'completed':
      return 'ok'
    case 'failed':
      return 'err'
    case 'cancelled':
      return 'muted'
    default:
      return 'muted'
  }
}

export function nodeStatusTone(status: NodeStatus | string): Tone {
  switch (status) {
    case 'running':
      return 'info'
    case 'done':
      return 'ok'
    case 'failed':
      return 'err'
    case 'interrupted':
      return 'wait'
    case 'cancelled':
      return 'muted'
    default:
      return 'muted'
  }
}

export function taskStatusTone(status: TaskStatus | string): Tone {
  switch (status) {
    case 'done':
      return 'ok'
    case 'failed':
    case 'blocked':
      return 'err'
    case 'waiting_approval':
    case 'needs_clarification':
      return 'wait'
    case 'running':
    case 'ready':
    case 'offered':
    case 'acknowledged':
      return 'info'
    default:
      return 'muted'
  }
}

export function approvalStateTone(state: ApprovalState | string): Tone {
  switch (state) {
    case 'pending':
      return 'wait'
    case 'granted':
      return 'ok'
    case 'denied':
      return 'err'
    case 'stale':
      return 'muted'
    case 'consumed':
      return 'info'
    default:
      return 'muted'
  }
}

export function interactionStateTone(state: InteractionState | string): Tone {
  switch (state) {
    case 'open':
      return 'wait'
    case 'resolved':
      return 'ok'
    case 'stale':
    case 'cancelled':
      return 'muted'
    default:
      return 'muted'
  }
}

export function reviewStateTone(state: string): Tone {
  switch (state) {
    case 'pending':
      return 'wait'
    case 'passed':
      return 'ok'
    case 'ignored':
      return 'muted'
    case 'revise':
      return 'info'
    default:
      return 'muted'
  }
}

export function toolStatusTone(status: string): Tone {
  return TOOL_STATUS_TONES[status] ?? 'muted'
}

export function severityTone(severity: IssueSeverity | string): Tone {
  return (SEVERITY_TONES as Record<string, Tone>)[severity] ?? 'muted'
}

export function changeTypeTone(type: ChangeType | string): Tone {
  return (CHANGE_TYPE_TONES as Record<string, Tone>)[type] ?? 'muted'
}

export function changeTypeTitle(type: ChangeType | string): string {
  return (CHANGE_TYPE_TITLES as Record<string, string>)[type] ?? type
}

export function changeSourceTitle(source: ChangeSource | string): string {
  return (CHANGE_SOURCE_TITLES as Record<string, string>)[source] ?? source
}

export function severityTitle(severity: IssueSeverity | string): string {
  return (SEVERITY_TITLES as Record<string, string>)[severity] ?? severity
}

export function toolTitle(name: string): string {
  return (TOOL_TITLES as Record<string, string>)[name] ?? name
}

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** 本地时区可读时间：YYYY-MM-DD HH:mm。无法解析时原样返回。 */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

export function formatDateTimeSeconds(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

export function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

/** 将毫秒格式化为 HH:MM:SS（含暂停与人工等待的 elapsed）。 */
export function formatElapsed(ms: number | null | undefined): string {
  const safe = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? Math.floor(ms) : 0
  const totalSec = Math.floor(safe / 1000)
  const hours = Math.floor(totalSec / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  const seconds = totalSec % 60
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`
}

/** 历史列表与同名标题区分用的短运行 ID。 */
export function shortRunId(runId: string): string {
  if (!runId) return '—'
  if (runId.length <= 8) return runId
  return `…${runId.slice(-6)}`
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(0, max - 1))}…`
}

export function formatBytes(n: number | null | undefined): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

export function pluralCount(n: number, unit: string): string {
  return `${n} ${unit}`
}
