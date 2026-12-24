import type { TaskSnapshot, TaskStatus } from '@se-workflow/contracts'
import { ScopePathError, normalizeScopePath } from './scopes.js'

/**
 * 任务计划校验（纯逻辑，不做 I/O）：
 * - ID 唯一、显式 ID 合法（或自动生成 T-01…）、依赖存在（含已有任务）、无自环、无环（返回环路径）；
 * - owner 非空、scope 规范化（INVALID_SCOPE）、priority 0～100；
 * - 三种模式：
 *   - initial：新建整张图（新任务 revision=1、status=planned）；
 *   - fix：只追加修复任务；新 ID 不得与已有任务冲突，且至少一个新 ID；依赖可引用已有任务；
 *   - revise：提交的任务若 ID 已存在则视为新修订（revision=existing+1、status=offered，旧确认失效），
 *     新 ID 视为新增（revision=1、status=planned）；依赖可引用已有任务。
 */

export type TaskPlanMode = 'initial' | 'fix' | 'revise'

/** 计划输入中的单个任务（与 contracts taskInputSchema 对齐；taskId 可省略，由本包生成）。 */
export interface TaskPlanTaskInput {
  taskId?: string
  title: string
  objective: string
  requirements?: readonly string[]
  designRefs?: readonly string[]
  dependencies?: readonly string[]
  ownerAgentId: string
  readPaths?: readonly string[]
  writePaths?: readonly string[]
  handoff?: string
  acceptanceNotes?: string
  priority?: number
}

/** 已有任务：TaskSnapshot / TaskView 的最小结构（多余字段忽略）。 */
export type ExistingTaskInput = Pick<TaskSnapshot, 'taskId' | 'revision' | 'status'> & Partial<TaskSnapshot>

/** 规范化后的任务：可结构性赋给 contracts 的 TaskSnapshot（isNew 为扩展字段）。 */
export type NormalizedTask = TaskSnapshot & {
  /** 本次提交是否新增任务（fix 全部为 true；revise 中已有 ID 为 false）。 */
  isNew?: boolean
}

export type TaskPlanErrorCode =
  | 'DUPLICATE_TASK_ID'
  | 'UNKNOWN_DEPENDENCY'
  | 'SELF_DEPENDENCY'
  | 'DEPENDENCY_CYCLE'
  | 'INVALID_OWNER'
  | 'INVALID_SCOPE'
  | 'EMPTY_TASKS'
  | 'FIX_WITHOUT_NEW_TASK'
  | 'INVALID_TASK_ID'
  | 'INVALID_TASK_FIELD'
  | 'INVALID_PRIORITY'
  | 'INVALID_MAX_WORKERS'

export interface TaskPlanError {
  code: TaskPlanErrorCode
  message: string
  taskId?: string
  /** 未知/自依赖涉及的依赖任务 ID。 */
  dependency?: string
  /** 字段级错误（如 readPaths / writePaths / title）。 */
  field?: string
  /** 依赖环路径（首尾相同，如 `['T-01','T-02','T-01']`）。 */
  cycle?: string[]
}

export interface ValidateTaskPlanInput {
  tasks: readonly TaskPlanTaskInput[]
  existingTasks?: readonly ExistingTaskInput[]
  /** 默认 initial。 */
  mode?: TaskPlanMode
  /** 可选：并行上限（1～8）；提供时一并校验。 */
  maxWorkers?: number
}

export type ValidateTaskPlanResult =
  | { ok: true; tasks: NormalizedTask[]; newTaskIds: string[] }
  | { ok: false; errors: TaskPlanError[] }

const TASK_ID_RE = /^[A-Za-z0-9_-]{1,40}$/

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function addStringArray(
  value: unknown,
  field: string,
  taskId: string,
  errors: TaskPlanError[],
  opts: { allowEmptyItems?: boolean } = {},
): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) {
    errors.push({ code: 'INVALID_TASK_FIELD', taskId, field, message: `任务 ${taskId} 的 ${field} 必须是字符串数组` })
    return []
  }
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') {
      errors.push({ code: 'INVALID_TASK_FIELD', taskId, field, message: `任务 ${taskId} 的 ${field} 含非字符串项` })
      continue
    }
    const trimmed = item.trim()
    if (trimmed === '' && !opts.allowEmptyItems) {
      errors.push({ code: 'INVALID_TASK_FIELD', taskId, field, message: `任务 ${taskId} 的 ${field} 不能含空字符串` })
      continue
    }
    out.push(trimmed)
  }
  return out
}

function dedupe(list: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of list) {
    if (seen.has(item)) continue
    seen.add(item)
    out.push(item)
  }
  return out
}

function normalizeScopes(
  value: unknown,
  field: 'readPaths' | 'writePaths',
  taskId: string,
  errors: TaskPlanError[],
): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) {
    errors.push({ code: 'INVALID_SCOPE', taskId, field, message: `任务 ${taskId} 的 ${field} 必须是字符串数组` })
    return []
  }
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of value) {
    if (typeof raw !== 'string') {
      errors.push({ code: 'INVALID_SCOPE', taskId, field, message: `任务 ${taskId} 的 ${field} 含非字符串项` })
      continue
    }
    try {
      const norm = normalizeScopePath(raw)
      if (!seen.has(norm)) {
        seen.add(norm)
        out.push(norm)
      }
    } catch (error) {
      const message = error instanceof ScopePathError ? error.message : '范围路径非法'
      errors.push({ code: 'INVALID_SCOPE', taskId, field, message: `任务 ${taskId} 的 ${field} 非法（${raw}）：${message}` })
    }
  }
  return out
}

/**
 * 校验并规范化任务计划。返回规范化任务（initial 为全部；fix 仅新任务；revise 为提交的修订/新增任务）
 * 或错误列表（含环路径）。任何错误下 `ok:false`，调用方不得发布。
 */
export function validateTaskPlan(input: ValidateTaskPlanInput): ValidateTaskPlanResult {
  const mode: TaskPlanMode = input.mode === 'fix' || input.mode === 'revise' ? input.mode : 'initial'
  const rawTasks = Array.isArray(input.tasks) ? input.tasks : []
  const existingList = Array.isArray(input.existingTasks) ? input.existingTasks : []
  const errors: TaskPlanError[] = []

  if (input.maxWorkers !== undefined && (!Number.isInteger(input.maxWorkers) || input.maxWorkers < 1 || input.maxWorkers > 8)) {
    errors.push({ code: 'INVALID_MAX_WORKERS', message: 'maxWorkers 必须是 1～8 的整数' })
  }
  if (rawTasks.length === 0) {
    errors.push({ code: 'EMPTY_TASKS', message: '任务计划至少需要 1 个任务' })
    return { ok: false, errors }
  }

  const existingMap = new Map<string, ExistingTaskInput>()
  for (const task of existingList) {
    if (task && typeof task.taskId === 'string' && task.taskId !== '') existingMap.set(task.taskId, task)
  }

  // ── ID 分配与唯一性 ──
  const explicitIds = rawTasks.map((task) => (task && typeof task.taskId === 'string' ? task.taskId.trim() : ''))
  const reserved = new Set<string>()
  for (const id of explicitIds) if (id !== '') reserved.add(id)
  let autoCounter = 0
  const nextAutoId = (): string => {
    for (;;) {
      autoCounter++
      const candidate = `T-${String(autoCounter).padStart(2, '0')}`
      if (reserved.has(candidate) || existingMap.has(candidate)) continue
      reserved.add(candidate)
      return candidate
    }
  }

  const nonEmptyExplicit = explicitIds.filter((id) => id !== '')
  const allCollideExisting =
    mode === 'fix' && nonEmptyExplicit.length === rawTasks.length && nonEmptyExplicit.every((id) => existingMap.has(id))
  if (allCollideExisting) {
    errors.push({
      code: 'FIX_WITHOUT_NEW_TASK',
      message: '修复轮必须至少包含一个新任务 ID（只追加修复任务，不能全部复用已有任务 ID）',
    })
  }

  const ids: string[] = []
  const seenInPlan = new Set<string>()
  for (let i = 0; i < rawTasks.length; i++) {
    let id = explicitIds[i]!
    if (id === '') id = nextAutoId()
    const valid = TASK_ID_RE.test(id)
    if (!valid) {
      errors.push({ code: 'INVALID_TASK_ID', taskId: id, message: `任务 ID 非法（需匹配 ^[A-Za-z0-9_-]{1,40}$）：${id}` })
    }
    if (seenInPlan.has(id)) {
      errors.push({ code: 'DUPLICATE_TASK_ID', taskId: id, message: `任务 ID 重复：${id}` })
    } else if (existingMap.has(id) && mode !== 'revise') {
      if (!(mode === 'fix' && allCollideExisting)) {
        errors.push({ code: 'DUPLICATE_TASK_ID', taskId: id, message: `任务 ID 与已有任务重复：${id}` })
      }
    }
    seenInPlan.add(id)
    ids.push(id)
  }

  // ── 字段 / 依赖 / 范围校验 ──
  const knownIds = new Set<string>([...existingMap.keys(), ...ids])
  const normalized: NormalizedTask[] = []
  for (let i = 0; i < rawTasks.length; i++) {
    const raw = rawTasks[i]!
    const id = ids[i]!
    const title = isNonEmptyString(raw.title) ? raw.title.trim() : ''
    if (title === '') errors.push({ code: 'INVALID_TASK_FIELD', taskId: id, field: 'title', message: `任务 ${id} 缺少 title` })
    const objective = isNonEmptyString(raw.objective) ? raw.objective.trim() : ''
    if (objective === '') {
      errors.push({ code: 'INVALID_TASK_FIELD', taskId: id, field: 'objective', message: `任务 ${id} 缺少 objective` })
    }
    const ownerAgentId = isNonEmptyString(raw.ownerAgentId) ? raw.ownerAgentId.trim() : ''
    if (ownerAgentId === '') {
      errors.push({ code: 'INVALID_OWNER', taskId: id, field: 'ownerAgentId', message: `任务 ${id} 必须指定负责人 ownerAgentId` })
    }

    const requirements = dedupe(addStringArray(raw.requirements, 'requirements', id, errors))
    const designRefs = dedupe(addStringArray(raw.designRefs, 'designRefs', id, errors))
    const rawDependencies = dedupe(addStringArray(raw.dependencies, 'dependencies', id, errors))
    const readPaths = normalizeScopes(raw.readPaths, 'readPaths', id, errors)
    const writePaths = normalizeScopes(raw.writePaths, 'writePaths', id, errors)

    const handoff = typeof raw.handoff === 'string' ? raw.handoff : ''
    const acceptanceNotes = typeof raw.acceptanceNotes === 'string' ? raw.acceptanceNotes : ''
    if (raw.handoff !== undefined && typeof raw.handoff !== 'string') {
      errors.push({ code: 'INVALID_TASK_FIELD', taskId: id, field: 'handoff', message: `任务 ${id} 的 handoff 必须是字符串` })
    }
    if (raw.acceptanceNotes !== undefined && typeof raw.acceptanceNotes !== 'string') {
      errors.push({ code: 'INVALID_TASK_FIELD', taskId: id, field: 'acceptanceNotes', message: `任务 ${id} 的 acceptanceNotes 必须是字符串` })
    }

    const priority = raw.priority === undefined ? 50 : raw.priority
    if (typeof priority !== 'number' || !Number.isInteger(priority) || priority < 0 || priority > 100) {
      errors.push({ code: 'INVALID_PRIORITY', taskId: id, field: 'priority', message: `任务 ${id} 的 priority 必须是 0～100 的整数` })
    }

    const dependencies: string[] = []
    for (const dep of rawDependencies) {
      if (dep === id) {
        errors.push({ code: 'SELF_DEPENDENCY', taskId: id, dependency: dep, message: `任务 ${id} 不能依赖自身` })
        continue
      }
      if (!knownIds.has(dep)) {
        errors.push({ code: 'UNKNOWN_DEPENDENCY', taskId: id, dependency: dep, message: `任务 ${id} 依赖了不存在的任务：${dep}` })
        continue
      }
      dependencies.push(dep)
    }

    const existing = mode === 'revise' ? existingMap.get(id) : undefined
    const revision = existing ? existing.revision + 1 : 1
    const status: TaskStatus = existing ? 'offered' : 'planned'
    const task: NormalizedTask = {
      taskId: id,
      revision,
      title,
      objective,
      requirements,
      designRefs,
      dependencies,
      ownerAgentId,
      readPaths,
      writePaths,
      handoff,
      acceptanceNotes,
      priority: typeof priority === 'number' && Number.isInteger(priority) ? Math.min(100, Math.max(0, priority)) : 50,
      status,
      isNew: existing === undefined,
    }
    if (existing?.nodeId !== undefined) task.nodeId = existing.nodeId
    normalized.push(task)
  }

  // ── 环检测（合并已有任务与本次提交；本次提交同 ID 覆盖已有任务）──
  const graph = new Map<string, string[]>()
  for (const [id, task] of existingMap) {
    graph.set(id, (task.dependencies ?? []).filter((d): d is string => typeof d === 'string' && d !== id))
  }
  for (const task of normalized) {
    graph.set(task.taskId, task.dependencies.filter((d) => d !== task.taskId))
  }
  const color = new Map<string, 0 | 1 | 2>()
  const stack: string[] = []
  let cycle: string[] | null = null
  const visit = (id: string): boolean => {
    color.set(id, 1)
    stack.push(id)
    for (const dep of graph.get(id) ?? []) {
      if (!graph.has(dep)) continue
      const c = color.get(dep) ?? 0
      if (c === 1) {
        const idx = stack.indexOf(dep)
        cycle = [...stack.slice(idx), dep]
        return true
      }
      if (c === 0 && visit(dep)) return true
    }
    stack.pop()
    color.set(id, 2)
    return false
  }
  for (const id of graph.keys()) {
    if ((color.get(id) ?? 0) !== 0) continue
    if (visit(id)) break
  }
  if (cycle) {
    const cyclePath = cycle as string[]
    errors.push({
      code: 'DEPENDENCY_CYCLE',
      taskId: cyclePath[0],
      cycle: cyclePath,
      message: `任务依赖存在环：${cyclePath.join(' → ')}`,
    })
  }

  if (errors.length > 0) return { ok: false, errors }
  const newTaskIds = normalized.filter((t) => !existingMap.has(t.taskId)).map((t) => t.taskId)
  return { ok: true, tasks: normalized, newTaskIds }
}

// ── 拓扑排序 ──

export interface TodoOrderTask {
  taskId: string
  dependencies?: readonly string[]
  priority?: number
}

/**
 * 计算任务拓扑顺序（依赖先于被依赖者）：
 * 零入度任务按 priority 降序、taskId 升序选取（稳定）；
 * 图中存在环时，把剩余任务按 priority 降序、taskId 升序追加在末尾（不丢任务，便于展示异常图）。
 * 依赖不存在于任务集合时忽略该边（由 validateTaskPlan 负责报 UNKNOWN_DEPENDENCY）。
 */
export function computeTodoOrder(tasks: readonly TodoOrderTask[]): string[] {
  const map = new Map<string, TodoOrderTask>()
  for (const task of tasks) if (task && typeof task.taskId === 'string') map.set(task.taskId, task)
  const indegree = new Map<string, number>()
  const dependents = new Map<string, string[]>()
  for (const id of map.keys()) {
    indegree.set(id, 0)
    dependents.set(id, [])
  }
  for (const [id, task] of map) {
    const deps = new Set((task.dependencies ?? []).filter((d) => d !== id && map.has(d)))
    for (const dep of deps) {
      indegree.set(id, (indegree.get(id) ?? 0) + 1)
      dependents.get(dep)!.push(id)
    }
  }
  const cmp = (a: string, b: string): number => {
    const pa = map.get(a)?.priority ?? 50
    const pb = map.get(b)?.priority ?? 50
    if (pa !== pb) return pb - pa
    return a < b ? -1 : a > b ? 1 : 0
  }
  const available = [...map.keys()].filter((id) => (indegree.get(id) ?? 0) === 0)
  const out: string[] = []
  const emitted = new Set<string>()
  while (available.length > 0) {
    available.sort(cmp)
    const id = available.shift()!
    out.push(id)
    emitted.add(id)
    for (const dependent of dependents.get(id) ?? []) {
      const next = (indegree.get(dependent) ?? 0) - 1
      indegree.set(dependent, next)
      if (next === 0) available.push(dependent)
    }
  }
  if (out.length < map.size) {
    const remaining = [...map.keys()].filter((id) => !emitted.has(id))
    remaining.sort(cmp)
    out.push(...remaining)
  }
  return out
}
