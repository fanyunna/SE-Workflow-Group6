import type { ApprovalView, RunSnapshot } from '@se-workflow/contracts'
import type { Tone } from '../../app/format.js'

/**
 * Shell 命令记录（U 层展示模型）。
 *
 * 后端契约可能尚未包含 `RunSnapshot.commands`（或字段仍为可选），因此这里对快照做防御式读取：
 * 只接受结构正确的数组项，缺字段时降级，不因字段暂未合并而报错。若契约后续补齐同名字段，
 * 读取逻辑保持兼容。
 */

export type CommandState = 'running' | 'exited' | 'failed' | 'timed_out' | 'cancelled' | 'unknown'

export const COMMAND_STATES: readonly CommandState[] = [
  'running',
  'exited',
  'failed',
  'timed_out',
  'cancelled',
  'unknown',
]

export interface CommandRecord {
  commandId: string
  approvalId?: string
  agentId?: string
  taskId?: string
  command: string
  cwd: string
  state: CommandState
  exitCode?: number | null
  signal?: string | null
  outputPreview?: string
  outputTruncated?: boolean
  durationMs?: number
  startedAt?: string
  endedAt?: string
  reason?: string
}

/** 命令记录来源：快照 `commands` 优先；缺失时以已结束审批兜底。 */
export type CommandSource = 'snapshot' | 'approval'

export interface CommandEntry extends CommandRecord {
  source: CommandSource
}

export const COMMAND_STATE_TITLES: Record<CommandState, string> = {
  running: '运行中',
  exited: '已退出',
  failed: '失败',
  timed_out: '已超时',
  cancelled: '已取消',
  unknown: '状态未知',
}

export function commandStateTitle(state: string): string {
  return (COMMAND_STATE_TITLES as Record<string, string>)[state] ?? state
}

export function commandStateTone(state: string): Tone {
  switch (state) {
    case 'running':
      return 'info'
    case 'exited':
      return 'ok'
    case 'failed':
    case 'timed_out':
      return 'err'
    case 'cancelled':
      return 'muted'
    default:
      return 'wait'
  }
}

export function isCommandTerminal(state: string): boolean {
  return state !== 'running' && state !== 'unknown'
}

/** 命令退出信息：优先退出码，其次信号；缺失时明确说“未记录”。 */
export function commandExitLabel(command: Pick<CommandRecord, 'exitCode' | 'signal' | 'state'>): string {
  if (typeof command.exitCode === 'number' && Number.isFinite(command.exitCode)) return `退出码 ${command.exitCode}`
  if (command.signal) return `信号 ${command.signal}`
  return '退出码未记录'
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function asState(value: unknown): CommandState {
  return typeof value === 'string' && (COMMAND_STATES as readonly string[]).includes(value) ? (value as CommandState) : 'unknown'
}

function readCommandEntry(raw: unknown): CommandRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const commandId = asString(rec.commandId)
  if (!commandId) return null
  return {
    commandId,
    approvalId: asString(rec.approvalId),
    agentId: asString(rec.agentId),
    taskId: asString(rec.taskId),
    command: typeof rec.command === 'string' ? rec.command : '',
    cwd: typeof rec.cwd === 'string' ? rec.cwd : '',
    state: asState(rec.state),
    exitCode: asNumber(rec.exitCode),
    signal: asString(rec.signal),
    outputPreview: asString(rec.outputPreview),
    outputTruncated: rec.outputTruncated === true ? true : undefined,
    durationMs: asNumber(rec.durationMs),
    startedAt: asString(rec.startedAt),
    endedAt: asString(rec.endedAt),
    reason: asString(rec.reason),
  }
}

/** 防御式读取 `snapshot.commands`（字段可能尚未出现在契约类型中）。 */
export function readSnapshotCommands(snapshot: RunSnapshot | null | undefined): CommandRecord[] {
  if (!snapshot) return []
  const raw = (snapshot as unknown as { commands?: unknown }).commands
  if (!Array.isArray(raw)) return []
  const out: CommandRecord[] = []
  for (const entry of raw) {
    const parsed = readCommandEntry(entry)
    if (parsed) out.push(parsed)
  }
  return out
}

/**
 * 已结束审批（consumed/denied/stale）作为命令记录兜底：不含输出摘要与退出码。
 * 被拒绝/失效的审批通常从未创建命令行（没有 commandId），也应以“未执行命令”记录保留证据；
 * consumed 必须关联真实命令（无 commandId 视为数据不完整，跳过）。
 */
export function commandsFromApprovals(approvals: ApprovalView[] | null | undefined): CommandRecord[] {
  if (!approvals || approvals.length === 0) return []
  const out: CommandRecord[] = []
  for (const approval of approvals) {
    if (approval.state !== 'consumed' && approval.state !== 'denied' && approval.state !== 'stale') continue
    if (approval.state === 'consumed' && !approval.commandId) continue
    const commandId = approval.commandId ?? `${approval.approvalId}-unstarted`
    const state: CommandState = approval.state === 'consumed' ? 'exited' : 'cancelled'
    const fallbackReason =
      approval.state === 'denied'
        ? '审批被拒绝，命令未执行'
        : approval.state === 'stale'
          ? '审批已过期，命令未执行'
          : undefined
    out.push({
      commandId,
      approvalId: approval.approvalId,
      agentId: approval.agentId,
      taskId: approval.taskId,
      command: approval.command,
      cwd: approval.cwd,
      state,
      startedAt: approval.resolvedAt ?? approval.createdAt,
      endedAt: approval.state === 'consumed' ? approval.resolvedAt : undefined,
      reason: approval.reason ?? fallbackReason,
    })
  }
  return out
}

/**
 * 命令记录选择：优先使用快照 `commands`；仅当快照未提供任何命令时，退化到已结束审批兜底。
 * 这样不会把同一命令在快照与审批中各显示一次。
 */
export function selectCommandRecords(
  snapshot: RunSnapshot | null | undefined,
  approvals?: ApprovalView[] | null,
): CommandEntry[] {
  const fromSnapshot = readSnapshotCommands(snapshot)
  if (fromSnapshot.length > 0) return fromSnapshot.map((command) => ({ ...command, source: 'snapshot' as const }))
  return commandsFromApprovals(approvals ?? snapshot?.approvals ?? []).map((command) => ({
    ...command,
    source: 'approval' as const,
  }))
}

/** 输出摘要是否按“被截断”标注：优先使用后端 outputTruncated；明确为 false 时不标。 */
export function isOutputTruncated(command: Pick<CommandRecord, 'outputTruncated'>): boolean {
  return command.outputTruncated === true
}
