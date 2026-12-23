import fs from 'node:fs'
import path from 'node:path'
import { WorkspaceError } from './errors.js'

/**
 * 路径安全、受保护/敏感路径规则，以及任务范围（scope）与锁冲突判定。
 *
 * 设计要点：
 * - 所有路径按“真实路径”解析：目标已存在时 realpath 目标；目标不存在时 realpath 最近存在的父目录再拼接剩余段。
 * - 越界一律拒绝：绝对路径、`..` 段、指向 root 外的符号链接（含最终目标与祖先目录）、设备/特殊文件。
 * - 受保护路径（`.git`、依赖、缓存、平台数据目录、敏感文件）默认不允许读取或写入；
 *   规格文档路径由 `isSpecPath` 单独识别，写操作默认拒绝，仅专用发布路径可显式放行。
 */

// ── 常量 ──

/** 平台数据目录名（任何层级出现都视为受保护）。 */
export const PLATFORM_DATA_DIR_NAMES = ['.se-workflow', '.se-workflow-data', '.se-workflow-tmp'] as const

/**
 * 基线/扫描默认忽略的目录名（任何层级出现都忽略）。
 * 只忽略明确的依赖、构建产物、缓存、Git 内部与平台数据目录；`.log` 等用户文件不忽略。
 */
export const DEFAULT_IGNORE_DIRS = [
  '.git',
  'node_modules',
  'dist',
  'coverage',
  '.pnpm-store',
  '.pnpm-cache',
  '.npmcache',
  '.turbo',
  '.next',
  '.nuxt',
  '.vite',
  '.cache',
  '.parcel-cache',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  ...PLATFORM_DATA_DIR_NAMES,
] as const

/** 基线/扫描默认忽略的缓存类文件名模式。 */
export const DEFAULT_IGNORE_FILE_PATTERNS = ['*.tsbuildinfo', '.eslintcache', '.DS_Store'] as const

/** 敏感文件：不作为模型输入；基线只记录 hash/元数据，不存内容、不生成差异。 */
export const SENSITIVE_BASENAME_PATTERNS = [
  '.env',
  '.env.*',
  '*.env',
  '*.pem',
  '*.key',
  '*.p12',
  '*.pfx',
  '*.jks',
  '*.keystore',
  '*.kdbx',
  'id_rsa*',
  'id_dsa*',
  'id_ecdsa*',
  'id_ed25519*',
  '.npmrc',
  '.yarnrc',
  '.yarnrc.yml',
  '.pypirc',
  '.netrc',
  '_netrc',
  '.git-credentials',
  '.gitconfig',
  '.htpasswd',
  '.pgpass',
  'credentials.json',
] as const

/** 敏感目录：目录下任意内容都视为敏感（路径段匹配）。 */
export const SENSITIVE_DIR_NAMES = ['.ssh', '.aws', '.gnupg', '.kube', '.azure'] as const

/** 需要整体保护的敏感前缀（POSIX 相对路径，小写比较）。 */
const SENSITIVE_PREFIXES = ['.config/gcloud', '.docker/config.json'] as const

/** 规格文档路径：普通写工具不得覆盖，只能由文档发布服务写入。 */
export const SPEC_PATHS = ['docs/requirements.md', 'docs/design.md', 'task.md'] as const

/** 规格文档目录前缀。 */
export const SPEC_DIR_PREFIXES = ['docs/workflow'] as const

const MAX_SCOPE_PATH_LENGTH = 500

// ── 基础规范化 ──

/** 将路径统一为 POSIX `/` 分隔、去掉 `./` 前缀与重复斜杠；不解析 `..`。 */
export function normalizePathSeparators(input: string): string {
  return input.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '')
}

function stripForMatch(relativePath: string): string {
  let p = normalizePathSeparators(relativePath)
  if (p === '.' || p === '') return ''
  return p
}

// ── 忽略 / 敏感 / 受保护 / 规格路径 ──

/** 是否属于基线/扫描应整体跳过的目录或缓存文件（Git 内部、依赖、构建产物、缓存、平台数据）。 */
export function isIgnoredPath(relativePath: string, ignoreDirs: readonly string[] = DEFAULT_IGNORE_DIRS): boolean {
  const p = stripForMatch(relativePath)
  if (!p) return false
  const lower = p.toLowerCase()
  const segments = lower.split('/')
  const ignoreSet = new Set(ignoreDirs.map((d) => d.toLowerCase()))
  // 目录段（除最后一段外）与最后一段都检查；被忽略目录下的所有内容都忽略
  for (let i = 0; i < segments.length; i++) {
    if (ignoreSet.has(segments[i]!)) return true
  }
  const base = segments[segments.length - 1]!
  for (const pat of DEFAULT_IGNORE_FILE_PATTERNS) {
    if (globBaseMatch(pat.toLowerCase(), base)) return true
  }
  return false
}

/** 是否属于敏感文件（凭据、密钥、环境文件、私有目录）。命中时内容不得作为模型输入。 */
export function isSensitivePath(relativePath: string): boolean {
  const p = stripForMatch(relativePath)
  if (!p) return false
  const lower = p.toLowerCase()
  const segments = lower.split('/')
  const base = segments[segments.length - 1]!
  for (const dir of SENSITIVE_DIR_NAMES) {
    if (segments.includes(dir)) return true
  }
  if (segments.includes('.secrets')) return true
  for (const prefix of SENSITIVE_PREFIXES) {
    if (lower === prefix || lower.startsWith(prefix + '/')) return true
  }
  for (const pat of SENSITIVE_BASENAME_PATTERNS) {
    if (globBaseMatch(pat, base)) return true
  }
  return false
}

/** 受保护路径 = 忽略目录/缓存 + 敏感文件。读取工具、写工具与模型输入都不得触碰。 */
export function isProtectedPath(relativePath: string): boolean {
  return isIgnoredPath(relativePath) || isSensitivePath(relativePath)
}

/** 规格文档路径：`docs/requirements.md`、`docs/design.md`、`task.md`、`docs/workflow/**`。 */
export function isSpecPath(relativePath: string): boolean {
  const p = stripForMatch(relativePath).toLowerCase()
  if (!p) return false
  if ((SPEC_PATHS as readonly string[]).includes(p)) return true
  for (const prefix of SPEC_DIR_PREFIXES) {
    if (p === prefix || p.startsWith(prefix + '/')) return true
  }
  return false
}

/** 仅按 basename 做 `*`/`?` 通配（用于敏感/忽略文件名模式，不跨目录）。 */
function globBaseMatch(pattern: string, base: string): boolean {
  const source = pattern
    .split('')
    .map((ch) => {
      if (ch === '*') return '[^/]*'
      if (ch === '?') return '[^/]'
      return /[.*+?^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch
    })
    .join('')
  return new RegExp(`^${source}$`).test(base)
}

// ── 真实路径解析 ──

export interface ResolveWorkspacePathOptions {
  /**
   * 访问意图：
   * - read/stat：目标必须存在（缺失返回 NOT_FOUND）
   * - write/create：目标可以不存在；允许创建尚不存在的中间目录（仍校验最近存在的父目录在 root 内）
   */
  intent?: 'read' | 'write' | 'create' | 'stat'
  /** 是否检查受保护路径，默认 true。 */
  checkProtected?: boolean
}

export type ResolveErrorCode = 'PATH_FORBIDDEN' | 'NOT_FOUND'

export type ResolveWorkspacePathResult =
  | {
      ok: true
      /** 解析后的真实绝对路径（符号链接已展开）。 */
      realPath: string
      /** 规范化后的工作区相对路径（POSIX `/`，根目录为 `.`）。 */
      relativePath: string
      /** 目标当前是否存在。 */
      exists: boolean
      /** 目标存在时的 stat（已跟随符号链接）。 */
      stat?: fs.Stats
    }
  | { ok: false; errorCode: ResolveErrorCode; message: string; relativePath?: string }

function failResolve(errorCode: ResolveErrorCode, message: string, relativePath?: string): ResolveWorkspacePathResult {
  return { ok: false, errorCode, message, ...(relativePath !== undefined ? { relativePath } : {}) }
}

/** 判断 candidate 是否位于 root 内（按真实路径组件比较）。 */
function isWithinRoot(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate)
  if (rel === '') return true
  if (rel === '..' || rel.startsWith('..' + path.sep)) return false
  return !path.isAbsolute(rel)
}

/** 解析并缓存 root 的真实路径。 */
export function resolveRealRoot(root: string): { ok: true; realRoot: string } | { ok: false; errorCode: ResolveErrorCode; message: string } {
  if (typeof root !== 'string' || root.trim() === '') {
    return { ok: false, errorCode: 'NOT_FOUND', message: '工作区根目录为空' }
  }
  try {
    const realRoot = fs.realpathSync(path.resolve(root))
    const st = fs.statSync(realRoot)
    if (!st.isDirectory()) return { ok: false, errorCode: 'PATH_FORBIDDEN', message: '工作区根不是目录' }
    return { ok: true, realRoot }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return { ok: false, errorCode: 'NOT_FOUND', message: '工作区根目录不存在' }
    return { ok: false, errorCode: 'PATH_FORBIDDEN', message: '工作区根目录不可访问' }
  }
}

interface NormalizedRelative {
  ok: true
  relativePath: string
  segments: string[]
}

function normalizeRelativeInput(relativePath: string): NormalizedRelative | { ok: false; message: string; relativePath?: string } {
  if (typeof relativePath !== 'string') return { ok: false, message: '路径必须是字符串' }
  if (relativePath.includes('\0')) return { ok: false, message: '路径包含非法空字符' }
  let raw = relativePath === '' ? '.' : relativePath
  raw = raw.replace(/\\/g, '/')
  if (raw.startsWith('/')) return { ok: false, message: '拒绝绝对路径' }
  if (/^[A-Za-z]:/.test(raw)) return { ok: false, message: '拒绝带盘符的绝对路径' }
  const segments: string[] = []
  for (const seg of raw.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') return { ok: false, message: '路径不允许包含 .. 段' }
    if (seg.length > 255) return { ok: false, message: '路径段过长' }
    segments.push(seg)
  }
  const rel = segments.length === 0 ? '.' : segments.join('/')
  if (rel.length > 4096) return { ok: false, message: '路径过长' }
  return { ok: true, relativePath: rel, segments }
}

/**
 * 按真实路径解析工作区内的相对路径。
 * 返回结果对象而不是抛异常，便于工具层直接映射错误码；只有 PATH_FORBIDDEN / NOT_FOUND 两种失败。
 */
export function resolveWorkspacePath(
  root: string,
  relativePath: string,
  opts: ResolveWorkspacePathOptions = {},
): ResolveWorkspacePathResult {
  const intent = opts.intent ?? 'read'
  const checkProtected = opts.checkProtected ?? true

  const rootRes = resolveRealRoot(root)
  if (!rootRes.ok) return failResolve(rootRes.errorCode, rootRes.message)
  const realRoot = rootRes.realRoot

  const norm = normalizeRelativeInput(relativePath)
  if (!norm.ok) return failResolve('PATH_FORBIDDEN', norm.message, norm.relativePath)
  const rel = norm.relativePath

  if (checkProtected && isProtectedPath(rel)) {
    return failResolve('PATH_FORBIDDEN', `拒绝访问受保护路径：${rel}`, rel)
  }

  const candidate = rel === '.' ? realRoot : path.join(realRoot, ...norm.segments)

  // 目标存在（含符号链接、悬空符号链接、中间组件为文件等情况）
  let targetExists = false
  let realTarget: string | null = null
  try {
    const lst = fs.lstatSync(candidate)
    targetExists = true
    try {
      realTarget = fs.realpathSync(candidate)
    } catch {
      // 悬空符号链接或中间组件异常
      return failResolve('PATH_FORBIDDEN', `路径包含失效符号链接：${rel}`, rel)
    }
    void lst
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOTDIR') {
      return failResolve('PATH_FORBIDDEN', `路径的父级不是目录：${rel}`, rel)
    }
    if (code !== 'ENOENT') {
      return failResolve('PATH_FORBIDDEN', `无法访问路径：${rel}`, rel)
    }
    targetExists = false
  }

  if (targetExists && realTarget !== null) {
    if (!isWithinRoot(realRoot, realTarget)) {
      return failResolve('PATH_FORBIDDEN', `路径越出工作区（符号链接指向外部）：${rel}`, rel)
    }
    let st: fs.Stats
    try {
      st = fs.statSync(realTarget)
    } catch {
      return failResolve('PATH_FORBIDDEN', `路径目标不可访问：${rel}`, rel)
    }
    if (!st.isFile() && !st.isDirectory()) {
      return failResolve('PATH_FORBIDDEN', `拒绝设备文件或特殊文件：${rel}`, rel)
    }
    // 注意：write/create 意图也允许解析到已存在的目录（由调用方决定是幂等创建、拒绝还是覆盖），
    // 文件写入层（atomicWriteFile 等）会拒绝把目录当作文件写入。
    return { ok: true, realPath: realTarget, relativePath: rel, exists: true, stat: st }
  }

  // 目标不存在
  if (intent === 'read' || intent === 'stat') {
    return failResolve('NOT_FOUND', `文件或目录不存在：${rel}`, rel)
  }

  // write/create：向上找最近存在的祖先，realpath 后校验在 root 内
  let cur = candidate
  const rest: string[] = []
  for (;;) {
    try {
      const lst = fs.lstatSync(cur)
      let realAncestor: string
      if (lst.isSymbolicLink()) {
        try {
          realAncestor = fs.realpathSync(cur)
        } catch {
          return failResolve('PATH_FORBIDDEN', `路径包含失效符号链接：${rel}`, rel)
        }
      } else {
        try {
          realAncestor = fs.realpathSync(cur)
        } catch {
          return failResolve('PATH_FORBIDDEN', `无法解析父目录真实路径：${rel}`, rel)
        }
      }
      if (!isWithinRoot(realRoot, realAncestor)) {
        return failResolve('PATH_FORBIDDEN', `路径的父目录越出工作区（符号链接指向外部）：${rel}`, rel)
      }
      let ast: fs.Stats
      try {
        ast = fs.statSync(realAncestor)
      } catch {
        return failResolve('PATH_FORBIDDEN', `父目录不可访问：${rel}`, rel)
      }
      if (!ast.isDirectory()) {
        return failResolve('PATH_FORBIDDEN', `路径的父级不是目录：${rel}`, rel)
      }
      if (!ast.isFile() && !ast.isDirectory()) {
        return failResolve('PATH_FORBIDDEN', `拒绝设备文件或特殊文件：${rel}`, rel)
      }
      const finalReal = rest.length === 0 ? realAncestor : path.join(realAncestor, ...rest)
      if (!isWithinRoot(realRoot, finalReal)) {
        return failResolve('PATH_FORBIDDEN', `路径越出工作区：${rel}`, rel)
      }
      return { ok: true, realPath: finalReal, relativePath: rel, exists: false }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        return failResolve('PATH_FORBIDDEN', `无法访问路径：${rel}`, rel)
      }
      const parent = path.dirname(cur)
      if (parent === cur) return failResolve('NOT_FOUND', `工作区根目录不存在：${rel}`, rel)
      rest.unshift(path.basename(cur))
      cur = parent
    }
  }
}

/** 便捷函数：解析成功则返回结果，失败抛出 WorkspaceError（含 PATH_FORBIDDEN / NOT_FOUND）。 */
export function requireWorkspacePath(
  root: string,
  relativePath: string,
  opts: ResolveWorkspacePathOptions = {},
): Extract<ResolveWorkspacePathResult, { ok: true }> {
  const res = resolveWorkspacePath(root, relativePath, opts)
  if (!res.ok) {
    // 延迟导入避免循环依赖：errors.ts 不依赖本文件
    throw new WorkspacePathError(res.errorCode, res.message, res.relativePath)
  }
  return res
}

// 轻量路径错误：code 仅 PATH_FORBIDDEN / NOT_FOUND。
class WorkspacePathError extends WorkspaceError {
  constructor(code: 'PATH_FORBIDDEN' | 'NOT_FOUND', message: string, relativePath?: string) {
    super(code, message, relativePath !== undefined ? { relativePath } : undefined)
    this.name = 'WorkspacePathError'
  }
}

// ── 任务范围（scope）与锁冲突 ──

/**
 * scope 规范化错误。code 固定为 INVALID_SCOPE，供 team/server 映射。
 */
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
 * 规范化任务读写范围路径：
 * - `\` → `/`；去掉 `./` 前缀、末尾 `/`、重复 `/`；`. ` 表示工作区根（规范为 `.`）
 * - 拒绝绝对路径、盘符路径、`..` 段、空字符串/纯空白、NUL
 * - 保留路径组件原样（不做大小写折叠）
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
  if (segments.length === 0) return '.'
  return segments.join('/')
}

/** 规范化并去重一组范围路径；非法时抛 ScopePathError。 */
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

/**
 * 两个范围路径是否重叠（按路径组件前缀比较，`.` 代表整个工作区，与任意路径重叠）。
 * - `src/server` 与 `src/server/a.ts` 重叠（前者视为目录前缀）
 * - `src/server` 与 `src/server2/x` 不重叠
 * - `src/a.ts` 与 `src/b.ts` 不重叠
 * 注意：由于无法仅从字符串判断 `src/server` 是文件还是目录，统一按“目录前缀”保守处理。
 */
export function pathsOverlap(a: string, b: string): boolean {
  const na = normalizeScopePath(a)
  const nb = normalizeScopePath(b)
  if (na === '.' || nb === '.') return true
  if (na === nb) return true
  return nb.startsWith(na + '/') || na.startsWith(nb + '/')
}

/** 任务读写范围（允许省略，省略视为空数组）。 */
export interface TaskScopes {
  readPaths?: readonly string[]
  writePaths?: readonly string[]
}

/**
 * 两个任务范围是否冲突：
 * - 读读不冲突；
 * - 写写、写读、读写相交冲突（按组件前缀重叠）；
 * - 任一方 writePaths 为空视为独占，与任何任务（无论读写）冲突；
 * - readPaths 为空表示不读任何范围，不产生读冲突。
 */
export function scopesConflict(a: TaskScopes, b: TaskScopes): boolean {
  const aRead = normalizeScopePaths(a.readPaths ?? [])
  const aWrite = normalizeScopePaths(a.writePaths ?? [])
  const bRead = normalizeScopePaths(b.readPaths ?? [])
  const bWrite = normalizeScopePaths(b.writePaths ?? [])
  // 空 writePaths = 范围不可判定/未声明，按独占处理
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

/** 拆出任务范围并规范化（去重、保序）；非法范围抛 ScopePathError。 */
export function splitTaskScopes(task: TaskScopes): { readPaths: string[]; writePaths: string[] } {
  return {
    readPaths: normalizeScopePaths(task.readPaths ?? []),
    writePaths: normalizeScopePaths(task.writePaths ?? []),
  }
}

/** 范围租约：server 调度器为运行中任务登记的读写范围。 */
export interface ScopeLease {
  taskId: string
  ownerAgentId?: string
  readPaths?: readonly string[]
  writePaths?: readonly string[]
}

/**
 * 一次性判定一批候选租约能否全部授予。
 * - activeLeases 为当前已持有租约；candidate 可以是单个任务或一批任务；
 * - 任一候选与已持有租约冲突、或候选之间互相冲突，则整体拒绝（不持有部分锁）；
 * - 同一 taskId 视为续租，不与自身冲突；
 * - 只判定范围冲突；同 owner 并发限制由调度器（team.selectReadyTasks）或调用方处理。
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

/** 返回第一个冲突的 scope 对，供调度器给出诊断信息；无冲突返回 null。 */
export function firstScopeConflict(
  a: TaskScopes,
  b: TaskScopes,
): { readPaths: string[]; writePaths: string[] } | null {
  const na = splitTaskScopes(a)
  const nb = splitTaskScopes(b)
  if (na.writePaths.length === 0 || nb.writePaths.length === 0) {
    return { readPaths: [...na.readPaths, ...nb.readPaths], writePaths: [...na.writePaths, ...nb.writePaths] }
  }
  for (const wa of na.writePaths) {
    for (const wb of nb.writePaths) if (pathsOverlap(wa, wb)) return { readPaths: [wa, wb], writePaths: [wa, wb] }
    for (const rb of nb.readPaths) if (pathsOverlap(wa, rb)) return { readPaths: [rb], writePaths: [wa] }
  }
  for (const ra of na.readPaths) {
    for (const wb of nb.writePaths) if (pathsOverlap(ra, wb)) return { readPaths: [ra], writePaths: [wb] }
  }
  return null
}
