/**
 * 任务范围（scope）规范化与冲突判定（纯逻辑）。
 *
 * 与 `@se-workflow/workspace` 的路径范围规则保持一致（两包互不依赖，故各自实现一份并由单测锁定同一组用例）：
 * - scope 为规范化文件或目录前缀，按路径组件比较；`.` 代表整个工作区；
 * - 读读不冲突；写写/写读相交冲突；空 writePaths 视为独占，与任何任务冲突；
 * - `src/server` 与 `src/server/a.ts` 重叠；`src/server` 与 `src/server2/x` 不重叠。
 */

export const MAX_SCOPE_PATH_LENGTH = 500

/** scope 规范化失败。code 固定 INVALID_SCOPE，供 validateTaskPlan 映射。 */
export class ScopePathError extends Error {
  readonly code = 'INVALID_SCOPE' as const
  readonly raw: string

  constructor(raw: string, message: string) {
    super(message)
    this.name = 'ScopePathError'
    this.raw = raw
  }
}

/**
 * 规范化范围路径：
 * - `\` → `/`；去掉 `./` 前缀、末尾 `/`、重复 `/`；`.`（或 `./`）规范为 `.`；
 * - 拒绝绝对路径、盘符、`..` 段、空字符串、NUL；
 * - 不做大小写折叠与符号链接解析（纯字符串规则）。
 */
export function normalizeScopePath(input: string): string {
  if (typeof input !== 'string') throw new ScopePathError(String(input), '范围路径必须是字符串')
  const raw = input.trim()
  if (raw === '') throw new ScopePathError(input, '范围路径不能为空')
  if (raw.includes('\0')) throw new ScopePathError(input, '范围路径包含非法空字符')
  if (raw.length > MAX_SCOPE_PATH_LENGTH) throw new ScopePathError(input, `范围路径过长（上限 ${MAX_SCOPE_PATH_LENGTH}）`)
  const unified = raw.replace(/\\/g, '/')
  if (unified.startsWith('/')) throw new ScopePathError(input, '范围路径不能是绝对路径')
  if (/^[A-Za-z]:/.test(unified)) throw new ScopePathError(input, '范围路径不能带盘符')
  const segments: string[] = []
  for (const seg of unified.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') throw new ScopePathError(input, '范围路径不允许包含 .. 段')
    segments.push(seg)
  }
  return segments.length === 0 ? '.' : segments.join('/')
}

/** 规范化一组范围路径并去重（保序）。 */
export function normalizeScopePaths(inputs: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of inputs) {
    const norm = normalizeScopePath(raw)
    if (!seen.has(norm)) {
      seen.add(norm)
      out.push(norm)
    }
  }
  return out
}

/** 两个范围路径是否重叠（按路径组件前缀；`.` 与任意路径重叠）。 */
export function pathsOverlap(a: string, b: string): boolean {
  const na = normalizeScopePath(a)
  const nb = normalizeScopePath(b)
  if (na === '.' || nb === '.') return true
  if (na === nb) return true
  return nb.startsWith(na + '/') || na.startsWith(nb + '/')
}

export interface TaskScopes {
  readPaths?: readonly string[]
  writePaths?: readonly string[]
}

/**
 * 两个任务范围是否冲突：
 * - 读读不冲突；
 * - 写写、写读、读写相交冲突；
 * - 任一方 writePaths 为空视为独占，与任何任务冲突；
 * - readPaths 为空表示不读任何范围。
 */
export function scopesConflict(a: TaskScopes, b: TaskScopes): boolean {
  const aRead = normalizeScopePaths(a.readPaths ?? [])
  const aWrite = normalizeScopePaths(a.writePaths ?? [])
  const bRead = normalizeScopePaths(b.readPaths ?? [])
  const bWrite = normalizeScopePaths(b.writePaths ?? [])
  if (aWrite.length === 0 || bWrite.length === 0) return true
  for (const wa of aWrite) {
    for (const wb of bWrite) if (pathsOverlap(wa, wb)) return true
    for (const rb of bRead) if (pathsOverlap(wa, rb)) return true
  }
  for (const ra of aRead) {
    for (const wb of bWrite) if (pathsOverlap(ra, wb)) return true
  }
  return false
}

/** 拆出并规范化任务范围（去重、保序）；非法抛 ScopePathError。 */
export function splitTaskScopes(task: TaskScopes): { readPaths: string[]; writePaths: string[] } {
  return {
    readPaths: normalizeScopePaths(task.readPaths ?? []),
    writePaths: normalizeScopePaths(task.writePaths ?? []),
  }
}

/** 范围租约：运行中任务持有的读写范围。 */
export interface ScopeLease {
  taskId: string
  ownerAgentId?: string
  readPaths?: readonly string[]
  writePaths?: readonly string[]
}

/**
 * 一次性判定一批候选租约能否全部授予：
 * 任一候选与已持有租约冲突、或候选之间互相冲突即整体拒绝（不持有部分锁）。
 * 同一 taskId 视为续租不与自身冲突；只判定范围，不判定 owner 并发（由调度器处理）。
 */
export function canGrantLeases(activeLeases: readonly ScopeLease[], candidate: ScopeLease | readonly ScopeLease[]): boolean {
  const candidates = Array.isArray(candidate) ? (candidate as readonly ScopeLease[]) : [candidate as ScopeLease]
  if (candidates.length === 0) return true
  const normActive = activeLeases.map((lease) => ({ taskId: lease.taskId, scopes: splitTaskScopes(lease) }))
  const normCandidates = candidates.map((lease) => ({ taskId: lease.taskId, scopes: splitTaskScopes(lease) }))
  for (const cand of normCandidates) {
    for (const active of normActive) {
      if (active.taskId === cand.taskId) continue
      if (scopesConflict(cand.scopes, active.scopes)) return false
    }
  }
  for (let i = 0; i < normCandidates.length; i++) {
    for (let j = i + 1; j < normCandidates.length; j++) {
      if (normCandidates[i]!.taskId === normCandidates[j]!.taskId) continue
      if (scopesConflict(normCandidates[i]!.scopes, normCandidates[j]!.scopes)) return false
    }
  }
  return true
}
