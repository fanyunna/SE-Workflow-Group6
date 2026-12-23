import type { TaskSnapshot, TaskStatus } from '@se-workflow/contracts'
import { computeTodoOrder } from './plan.js'
import { canGrantLeases, type ScopeLease } from './scopes.js'

/**
 * 并行调度（纯函数）：根据任务状态、依赖、确认版本、资源（范围租约 + 负责人独占 + 并发槽）选出可启动任务。
 *
 * 约定：
 * - 可启动状态：`acknowledged` / `ready`（当前 revision 已确认）；`offered`/`planned` 需先确认；
 * - `running` 占槽且持有资源；`waiting_approval` 不占工作区范围（审批排队时不独占），也不视为 running；
 * - `needs_clarification` / `blocked` 冻结等待回复，不启动；`done/failed/cancelled` 为终态；
 * - 就绪条件：前驱全部 done、当前 revision 已确认、同 owner 无其它 running/已选任务、与运行中及已选任务范围无冲突、
 *   运行未暂停且有空闲并发槽；
 * - 排序：priority 降序 → 拓扑顺序 → taskId 升序（稳定）；
 * - 同一 owner 在本次选择中最多选一个任务；资源按“全量一次性”判定（冲突的跳过，不持有部分锁）。
 */

/** 调度所需的任务视图（TaskSnapshot/TaskView/NormalizedTask 均可结构性传入）。 */
export type SchedulerTask = Pick<
  TaskSnapshot,
  'taskId' | 'revision' | 'status' | 'dependencies' | 'ownerAgentId' | 'readPaths' | 'writePaths' | 'priority'
> & {
  /** 可选：最近一次已确认的 revision；提供时必须等于当前 revision 才视为已确认（旧确认失效）。 */
  acknowledgedRevision?: number | null
  /** 可选：被 requiresReply 消息冻结中（needs_clarification）；冻结任务不启动。 */
  frozen?: boolean
  /** 可选：终止中（stop 已发出、stopped 未确认）。 */
  stopping?: boolean
}

export type WaitingReason = 'dependencies' | 'resources' | 'owner_busy' | 'not_acknowledged'

export interface WaitingTask {
  taskId: string
  reason: WaitingReason
  /** 细分原因（如 `status:blocked`、`status:waiting_approval`、`paused`、`capacity`、`scope_conflict`、`revision_mismatch`、`owner:<id>`、`未完成依赖: T-01`）。 */
  detail?: string
}

export interface ReadySelection {
  /** 本次可启动的任务 ID（按选择顺序：priority 降序 → 拓扑序 → taskId）。 */
  ready: string[]
  /** 暂不可启动的任务及原因（按候选顺序：priority 降序 → 拓扑序 → taskId）。 */
  waiting: WaitingTask[]
  /** 并发槽使用情况（used 含本次新选中的任务）。 */
  slots: { maxWorkers: number; used: number; available: number }
}

export interface SelectReadyTasksInput {
  tasks: readonly SchedulerTask[]
  /** 当前已持有范围的运行中任务租约；未提供时从 tasks 中 status='running' 推导。 */
  activeLeases?: readonly ScopeLease[]
  /** 并发上限，默认 3（1～8）。 */
  maxWorkers?: number
  /** 已占用并发槽数（由 server 提供，可包含等待审批等仍占用的槽）；取 running 任务数/租约数的较大者。 */
  runningCount?: number
  /** 运行是否暂停；暂停时 ready 恒为空，其余可运行任务以 resources/paused 等待。 */
  paused?: boolean
}

const DEFAULT_MAX_WORKERS = 3
const TERMINAL: ReadonlySet<TaskStatus> = new Set(['done', 'failed', 'cancelled'])

function validateMaxWorkers(value: number | undefined): number {
  const maxWorkers = value ?? DEFAULT_MAX_WORKERS
  if (!Number.isInteger(maxWorkers) || maxWorkers < 1 || maxWorkers > 8) {
    throw new Error('maxWorkers 必须是 1～8 的整数')
  }
  return maxWorkers
}

/**
 * 选出本次可启动的任务与等待原因。
 * 不修改输入；同一任务不会被重复选出；范围冲突的候选不会持有任何部分锁。
 */
export function selectReadyTasks(input: SelectReadyTasksInput): ReadySelection {
  const maxWorkers = validateMaxWorkers(input.maxWorkers)
  const paused = input.paused === true
  const tasks = Array.isArray(input.tasks) ? input.tasks : []
  const taskMap = new Map<string, SchedulerTask>()
  for (const task of tasks) {
    if (task && typeof task.taskId === 'string') taskMap.set(task.taskId, task)
  }
  const runningTasks = tasks.filter((task) => task.status === 'running')

  // 有效租约：显式 activeLeases + running 任务的 scopes（按 taskId 去重）
  const leaseMap = new Map<string, ScopeLease>()
  for (const lease of input.activeLeases ?? []) {
    if (lease && typeof lease.taskId === 'string') leaseMap.set(lease.taskId, lease)
  }
  for (const task of runningTasks) {
    if (leaseMap.has(task.taskId)) continue
    leaseMap.set(task.taskId, {
      taskId: task.taskId,
      ownerAgentId: task.ownerAgentId,
      readPaths: task.readPaths,
      writePaths: task.writePaths,
    })
  }
  const effectiveLeases = [...leaseMap.values()]
  const runningCount = input.runningCount ?? 0
  const usedSlots = Math.max(runningCount, runningTasks.length, effectiveLeases.length)
  let availableSlots = paused ? 0 : Math.max(0, maxWorkers - usedSlots)

  // 负责人独占：running 任务、持有租约的任务、本次已选任务
  const busyOwners = new Set<string>()
  for (const task of runningTasks) {
    if (task.ownerAgentId) busyOwners.add(task.ownerAgentId)
  }
  for (const lease of effectiveLeases) {
    if (lease.ownerAgentId) busyOwners.add(lease.ownerAgentId)
  }

  // 候选排序：priority 降序 → 拓扑序 → taskId
  const topo = computeTodoOrder(tasks)
  const topoIndex = new Map<string, number>()
  topo.forEach((id, idx) => topoIndex.set(id, idx))
  const candidates = tasks
    .filter((task) => !TERMINAL.has(task.status) && task.status !== 'running')
    .sort((a, b) => {
      if (a.priority !== b.priority) return b.priority - a.priority
      const ta = topoIndex.get(a.taskId) ?? Number.MAX_SAFE_INTEGER
      const tb = topoIndex.get(b.taskId) ?? Number.MAX_SAFE_INTEGER
      if (ta !== tb) return ta - tb
      return a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0
    })

  const ready: string[] = []
  const waiting: WaitingTask[] = []
  const selectedLeases: ScopeLease[] = []

  for (const task of candidates) {
    const dependencies: readonly string[] = task.dependencies ?? []
    const unfinishedDeps = dependencies.filter((dep: string) => taskMap.get(dep)?.status !== 'done')
    if (unfinishedDeps.length > 0) {
      waiting.push({ taskId: task.taskId, reason: 'dependencies', detail: `未完成依赖：${unfinishedDeps.join(', ')}` })
      continue
    }

    // 冻结/等待审批状态：不启动
    if (task.status === 'needs_clarification' || task.status === 'blocked') {
      waiting.push({ taskId: task.taskId, reason: 'dependencies', detail: `status:${task.status}` })
      continue
    }
    if (task.status === 'waiting_approval') {
      waiting.push({ taskId: task.taskId, reason: 'resources', detail: 'status:waiting_approval' })
      continue
    }

    // 当前 revision 已确认
    if (task.status !== 'acknowledged' && task.status !== 'ready') {
      waiting.push({ taskId: task.taskId, reason: 'not_acknowledged', detail: `status:${task.status}` })
      continue
    }
    if (task.acknowledgedRevision !== undefined && task.acknowledgedRevision !== null && task.acknowledgedRevision !== task.revision) {
      waiting.push({ taskId: task.taskId, reason: 'not_acknowledged', detail: 'revision_mismatch' })
      continue
    }

    if (paused) {
      waiting.push({ taskId: task.taskId, reason: 'resources', detail: 'paused' })
      continue
    }

    // 负责人独占（同 owner 同时只跑一个任务）
    if (task.ownerAgentId && busyOwners.has(task.ownerAgentId)) {
      waiting.push({ taskId: task.taskId, reason: 'owner_busy', detail: `owner:${task.ownerAgentId}` })
      continue
    }

    // 范围资源：与运行中/已选任务无冲突，且不持有部分锁
    if (!canGrantLeases([...effectiveLeases, ...selectedLeases], { taskId: task.taskId, readPaths: task.readPaths, writePaths: task.writePaths })) {
      waiting.push({ taskId: task.taskId, reason: 'resources', detail: 'scope_conflict' })
      continue
    }

    if (availableSlots <= 0) {
      waiting.push({ taskId: task.taskId, reason: 'resources', detail: 'capacity' })
      continue
    }

    ready.push(task.taskId)
    selectedLeases.push({ taskId: task.taskId, ownerAgentId: task.ownerAgentId, readPaths: task.readPaths, writePaths: task.writePaths })
    if (task.ownerAgentId) busyOwners.add(task.ownerAgentId)
    availableSlots--
  }

  const used = usedSlots + ready.length
  return {
    ready,
    waiting,
    slots: {
      maxWorkers,
      used,
      available: paused ? 0 : Math.max(0, maxWorkers - used),
    },
  }
}

/** `selectReadyTasks` 的别名（server 调度器可直接命名为 planReadyTasks）。 */
export function planReadyTasks(input: SelectReadyTasksInput): ReadySelection {
  return selectReadyTasks(input)
}

export interface BlockedTaskInfo {
  taskId: string
  reason: 'failed_dependency' | 'cancelled_dependency' | 'blocked_dependency'
  /** 直接阻塞该任务的依赖 ID（状态为 failed/cancelled 或自身被阻塞）。 */
  blockedBy: string[]
}

/**
 * 找出因依赖失败/取消（直接或传递）而永久不可就绪的任务。
 * 仅返回自身尚未终态（done/failed/cancelled）的任务；不修改输入。
 */
export function blockedTasks(tasks: readonly SchedulerTask[]): BlockedTaskInfo[] {
  const taskMap = new Map<string, SchedulerTask>()
  for (const task of tasks) if (task && typeof task.taskId === 'string') taskMap.set(task.taskId, task)
  const memo = new Map<string, BlockedTaskInfo | null>()
  const visiting = new Set<string>()

  const resolve = (id: string): BlockedTaskInfo | null => {
    if (memo.has(id)) return memo.get(id) ?? null
    if (visiting.has(id)) return null // 环：由 validateTaskPlan 处理，这里不重复报
    visiting.add(id)
    const task = taskMap.get(id)
    if (!task) {
      visiting.delete(id)
      memo.set(id, null)
      return null
    }
    const blockedBy: string[] = []
    let hasFailed = false
    let hasCancelled = false
    let hasBlocked = false
    for (const dep of task.dependencies ?? []) {
      const depTask = taskMap.get(dep)
      if (!depTask) continue
      if (depTask.status === 'failed') {
        blockedBy.push(dep)
        hasFailed = true
        continue
      }
      if (depTask.status === 'cancelled') {
        blockedBy.push(dep)
        hasCancelled = true
        continue
      }
      const depBlocked = resolve(dep)
      if (depBlocked) {
        blockedBy.push(dep)
        hasBlocked = true
      }
    }
    visiting.delete(id)
    let info: BlockedTaskInfo | null = null
    const ownTerminal = task.status === 'failed' || task.status === 'cancelled' || task.status === 'done'
    if (!ownTerminal && blockedBy.length > 0) {
      info = {
        taskId: id,
        reason: hasFailed ? 'failed_dependency' : hasCancelled ? 'cancelled_dependency' : hasBlocked ? 'blocked_dependency' : 'blocked_dependency',
        blockedBy: [...new Set(blockedBy)].sort(),
      }
    }
    memo.set(id, info)
    return info
  }

  const out: BlockedTaskInfo[] = []
  for (const task of tasks) {
    const info = resolve(task.taskId)
    if (info) out.push(info)
  }
  return out
}
