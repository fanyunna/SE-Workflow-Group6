import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import git from 'isomorphic-git'
import {
  CHANGE_SOURCES,
  type ChangeFileSummary,
  type ChangeSource,
  type ChangeType,
} from '@se-workflow/contracts'
import { WorkspaceError } from './errors.js'
import { createUnifiedDiff } from './diff.js'
import { probeTextBuffer, sha256File, sha256Hex, walkWorktreeFiles } from './fsutil.js'
import { readGitStatus, type GitStatusSnapshot } from './git.js'
import {
  DEFAULT_IGNORE_DIRS,
  isIgnoredPath,
  isSensitivePath,
  resolveRealRoot,
} from './path.js'

/**
 * 基线采集、变更扫描与 HEAD→B（运行前已有改动）标注。
 *
 * 规则（与 NOTES-workspace 一致）：
 * - 忽略（完全跳过，不读内容）：`.git`、`node_modules`、`dist`、`coverage`、各类缓存目录、平台数据目录、
 *   `.tsbuildinfo`/`.eslintcache`/`.DS_Store`，以及（Git 仓库内）`.gitignore` 忽略的文件；
 * - 敏感文件（`.env*`、`*.pem`、`*.key`、`id_rsa*`、`.ssh/**`、`.npmrc` 等）：记录路径、类型、模式、大小与摘要，
 *   不读取/不存内容对象（contentRef=null）、不生成 diff，`sensitive:true`、`truncated:true`；
 * - 其余文件全部进入基线（包括未跟踪文件）；文本（≤ maxTextBytes 且 UTF-8 可解码、无 NUL）内容存对象，
 *   二进制/超限仅保存摘要与元数据；
 * - 变更 = 基线 B → 当前 C：新增/修改/删除/重命名（删除+新增同摘要视为 renamed）；文本生成 unified diff 存对象；
 *   每个文本文件差异材料上限默认 2 MiB（2097152），超限 truncated:true 且不存 diffRef；
 * - 来源 source 由调用方传入映射/函数；无法归因 → 'unconfirmed'；HEAD→B 用 preexistingChanges 单独提供，
 *   B→C 的 source 字段不区分运行前已有改动。
 */

/** 基线文本内容上限（默认 2 MiB，与差异上限一致）。 */
export const DEFAULT_MAX_TEXT_BYTES = 2 * 1024 * 1024
/** 单个文件差异材料上限（2 MiB，对齐 docs/reference/persistence.md 的 2 MiB 约定）。 */
export const DEFAULT_MAX_DIFF_BYTES = 2 * 1024 * 1024

/** 内容对象写入回调：把文本存入受控对象存储并返回引用（如 `obj_<sha256>`）。 */
export type PutObject = (
  content: string,
  info?: {
    kind: 'baseline' | 'diff'
    relativePath?: string
    hash?: string
    fileId?: string
    changeType?: ChangeType
  },
) => Promise<string> | string

export type BaselineReason = 'binary' | 'sensitive' | 'symlink' | 'file_too_large'
export type ChangeReason = BaselineReason | 'diff_too_large' | 'baseline_text_unavailable'

/** 基线中的单个文件/符号链接记录。 */
export interface BaselineFile {
  relativePath: string
  kind: 'file' | 'symlink'
  /** 权限位（0o7777）。 */
  mode: number
  size: number
  /** 内容 sha256 十六进制；符号链接为 `sha256("symlink:" + linkTarget)`。 */
  hash: string
  /** 文本内容对象引用；二进制/超限/敏感/符号链接为 null。 */
  contentRef?: string | null
  /** 是否为可审查文本。 */
  text: boolean
  /** 文本内容未完整入库（敏感/超限/符号链接）时为 true。 */
  truncated?: boolean
  /** 扩展：敏感文件（不作为模型输入）。 */
  sensitive?: boolean
  /** 扩展：符号链接目标（仅元数据，不读取目标内容）。 */
  linkTarget?: string
  /** 扩展：不可审查原因。 */
  reason?: BaselineReason
}

/** HEAD→B（运行开始前）已有改动。B→C 的变更扫描不包含这些路径的“原有”部分，只对比 B 与 C。 */
export interface PreexistingChange {
  relativePath: string
  changeType: ChangeType
  oldPath?: string
  oldHash?: string | null
  newHash?: string | null
}

export interface BaselineSnapshot {
  head: string | null
  dirty: boolean
  files: BaselineFile[]
  worktreeHash: string
  /** HEAD→B 已有改动（非 Git 仓库为空数组；空仓库无提交时 B 中所有文件记为 added）。 */
  preexisting: PreexistingChange[]
  capturedAt: string
  /** 真实工作区根。 */
  root?: string
  /** 可审查文本内容（按相对路径）；includeText:false 或 server 只持久化对象时不返回。 */
  textContents?: Record<string, string>
  /** 遍历期间的不可读项/告警。 */
  warnings?: Array<{ path: string; message: string }>
}

export interface CaptureBaselineOptions {
  /** 文本内容入库回调；不提供时 contentRef=null（textContents 仍可包含内容）。 */
  putObject?: PutObject
  /** 文本内容上限，默认 2 MiB；超过按二进制/超限只记摘要。 */
  maxTextBytes?: number
  /** 是否在快照中附带 textContents（供同进程 scanChanges 生成 diff），默认 true。 */
  includeText?: boolean
  ignoreDirs?: readonly string[]
  extraIgnoreDirs?: readonly string[]
  /** 时间注入（测试/确定性）。 */
  now?: () => Date
}

/** 当前工作树中一个文件/符号链接的完整探测结果。 */
interface CurrentFileInfo {
  relativePath: string
  absolutePath: string
  kind: 'file' | 'symlink'
  mode: number
  size: number
  hash: string
  text: boolean
  /** 可审查文本内容；非文本/敏感/超限为 null。 */
  content: string | null
  sensitive: boolean
  truncated: boolean
  reason?: BaselineReason
}

interface WorkEntry {
  relativePath: string
  absolutePath: string
  kind: 'file' | 'symlink'
  mode: number
  size: number
}

interface CollectOptions {
  ignoreDirs?: readonly string[]
  extraIgnoreDirs?: readonly string[]
}

interface CollectResult {
  entries: WorkEntry[]
  gitStatus: GitStatusSnapshot | null
  warnings: Array<{ path: string; message: string }>
}

function effectiveIgnoreDirs(opts: CollectOptions): { ignoreDirs: readonly string[]; extraIgnoreDirs: readonly string[] } {
  return {
    ignoreDirs: opts.ignoreDirs ?? DEFAULT_IGNORE_DIRS,
    extraIgnoreDirs: opts.extraIgnoreDirs ?? [],
  }
}

/**
 * 收集当前工作树中应纳入基线的文件：
 * - Git 仓库（工作区根 = Git 根）用 statusMatrix 行（workdir≠0，尊重 .gitignore），再套用平台忽略规则；
 * - 非仓库或绑定子目录时降级为文件系统遍历（无法识别 .gitignore，其余忽略规则一致）。
 */
async function collectWorkEntries(realRoot: string, opts: CollectOptions, gitStatus: GitStatusSnapshot | null): Promise<CollectResult> {
  const { ignoreDirs, extraIgnoreDirs } = effectiveIgnoreDirs(opts)
  const warnings: Array<{ path: string; message: string }> = []
  const entries: WorkEntry[] = []

  if (gitStatus && gitStatus.gitRoot === realRoot) {
    for (const row of gitStatus.rows) {
      if (row.workdir === 0) continue // 已从工作树删除
      if (isIgnoredPath(row.path, ignoreDirs)) continue
      const abs = path.join(realRoot, ...row.path.split('/'))
      let st: fs.Stats
      try {
        st = fs.lstatSync(abs)
      } catch {
        warnings.push({ path: row.path, message: '工作树文件在采集期间消失' })
        continue
      }
      if (st.isSymbolicLink()) {
        entries.push({ relativePath: row.path, absolutePath: abs, kind: 'symlink', mode: st.mode & 0o7777, size: st.size })
      } else if (st.isFile()) {
        entries.push({ relativePath: row.path, absolutePath: abs, kind: 'file', mode: st.mode & 0o7777, size: st.size })
      }
      // 目录/特殊文件跳过
    }
  } else {
    const walk = walkWorktreeFiles(realRoot, { ignoreDirs, extraIgnoreDirs })
    warnings.push(...walk.errors)
    for (const f of walk.files) {
      entries.push({ relativePath: f.relativePath, absolutePath: f.absolutePath, kind: f.kind, mode: f.mode, size: f.size })
    }
  }
  entries.sort((a, b) => (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0))
  return { entries, gitStatus, warnings }
}

/** 探测一个工作树条目：摘要、是否文本、内容（仅可审查文本）与敏感/超限标记。 */
async function probeEntry(entry: WorkEntry, maxTextBytes: number): Promise<CurrentFileInfo> {
  const relativePath = entry.relativePath
  const sensitive = isSensitivePath(relativePath)
  const base = {
    relativePath,
    absolutePath: entry.absolutePath,
    kind: entry.kind,
    mode: entry.mode,
    size: entry.size,
    sensitive,
  }
  if (entry.kind === 'symlink') {
    let target = ''
    try {
      target = fs.readlinkSync(entry.absolutePath)
    } catch {
      target = ''
    }
    return {
      ...base,
      hash: sha256Hex(`symlink:${target}`),
      text: false,
      content: null,
      truncated: sensitive,
      reason: sensitive ? 'sensitive' : 'symlink',
    }
  }
  if (sensitive) {
    // 敏感文件：只为基线/变更检测计算摘要，不保留内容、不生成差异
    let hash: string
    if (entry.size > maxTextBytes) {
      hash = await sha256File(entry.absolutePath)
    } else {
      hash = sha256Hex(fs.readFileSync(entry.absolutePath))
    }
    return { ...base, hash, text: false, content: null, truncated: true, reason: 'sensitive' }
  }
  if (entry.size > maxTextBytes) {
    const hash = await sha256File(entry.absolutePath)
    return { ...base, hash, text: false, content: null, truncated: true, reason: 'file_too_large' }
  }
  const buf = fs.readFileSync(entry.absolutePath)
  const hash = sha256Hex(buf)
  const probe = probeTextBuffer(buf)
  if (probe.isText && probe.content !== null) {
    return { ...base, hash, text: true, content: probe.content, truncated: false }
  }
  return { ...base, hash, text: false, content: null, truncated: false, reason: 'binary' }
}

/** 符号链接目标（仅元数据，不读目标内容）。 */
function readLinkTarget(absolutePath: string): string | undefined {
  try {
    return fs.readlinkSync(absolutePath)
  } catch {
    return undefined
  }
}

/**
 * 计算工作树摘要：按 relativePath 排序后对 `(path, kind, mode, hash)` 做 sha256。
 * 只依赖路径/类型/模式/摘要，不依赖内容对象；基线与扫描用同一函数。
 */
export function computeWorktreeHash(
  files: ReadonlyArray<Pick<BaselineFile, 'relativePath' | 'hash' | 'mode' | 'kind'>>,
): string {
  const sorted = [...files].sort((a, b) => (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0))
  const hash = crypto.createHash('sha256')
  for (const f of sorted) {
    hash.update(`${f.relativePath}\0${f.kind}\0${(f.mode & 0o7777).toString(8)}\0${f.hash}\n`)
  }
  return hash.digest('hex')
}

/** 读取 HEAD 中某路径的 blob 摘要（sha256）；失败返回 null。 */
async function readHeadBlobHash(gitRoot: string, head: string, filePath: string, cache: Map<string, string | null>): Promise<string | null> {
  if (cache.has(filePath)) return cache.get(filePath) ?? null
  let result: string | null = null
  try {
    const blob = await git.readBlob({ fs, dir: gitRoot, oid: head, filepath: filePath })
    result = sha256Hex(blob.blob)
  } catch {
    result = null
  }
  cache.set(filePath, result)
  return result
}

/**
 * 计算 HEAD→B 已有改动：基于采集时的 Git 状态行（HEAD vs 工作树）+ 基线摘要。
 * 仅用于“运行前已有改动”的单独标注；B→C 的变更扫描不使用它。
 */
async function computePreexisting(
  gitStatus: GitStatusSnapshot | null,
  baseline: BaselineSnapshot,
  ignoreDirs: readonly string[],
): Promise<PreexistingChange[]> {
  if (!gitStatus || gitStatus.gitRoot !== baseline.root) return []
  const baselineHash = new Map<string, string>()
  for (const f of baseline.files) baselineHash.set(f.relativePath, f.hash)

  const cache = new Map<string, string | null>()
  const added: PreexistingChange[] = []
  const deleted: PreexistingChange[] = []
  const modified: PreexistingChange[] = []

  for (const row of gitStatus.rows) {
    if (isIgnoredPath(row.path, ignoreDirs)) continue
    const h = row.head
    const w = row.workdir
    const s = row.stage
    if (h === 1 && w === 1 && s === 1) continue
    if (h === 0 && w === 0) continue
    if (h === 0) {
      added.push({ relativePath: row.path, changeType: 'added', oldHash: null, newHash: baselineHash.get(row.path) ?? null })
    } else if (w === 0) {
      deleted.push({
        relativePath: row.path,
        changeType: 'deleted',
        oldHash: gitStatus.head ? await readHeadBlobHash(gitStatus.gitRoot, gitStatus.head, row.path, cache) : null,
        newHash: null,
      })
    } else {
      modified.push({
        relativePath: row.path,
        changeType: 'modified',
        oldHash: gitStatus.head ? await readHeadBlobHash(gitStatus.gitRoot, gitStatus.head, row.path, cache) : null,
        newHash: baselineHash.get(row.path) ?? null,
      })
    }
  }

  // 删除 + 新增摘要相同 → 识别为重命名
  const usedDeleted = new Set<number>()
  const renamed: PreexistingChange[] = []
  for (const add of added) {
    if (add.newHash === null) continue
    let matchIdx = -1
    // 优先同名 basename
    for (let i = 0; i < deleted.length; i++) {
      if (usedDeleted.has(i)) continue
      const del = deleted[i]!
      if (del.oldHash !== add.newHash) continue
      if (path.posix.basename(del.relativePath) === path.posix.basename(add.relativePath)) {
        matchIdx = i
        break
      }
      if (matchIdx === -1) matchIdx = i
    }
    if (matchIdx >= 0) {
      usedDeleted.add(matchIdx)
      const del = deleted[matchIdx]!
      renamed.push({
        relativePath: add.relativePath,
        changeType: 'renamed',
        oldPath: del.relativePath,
        oldHash: del.oldHash,
        newHash: add.newHash,
      })
    }
  }
  const renamedOldPaths = new Set(renamed.map((r) => r.oldPath))
  const renamedNewPaths = new Set(renamed.map((r) => r.relativePath))
  const out: PreexistingChange[] = [
    ...modified,
    ...deleted.filter((d) => !renamedOldPaths.has(d.relativePath)),
    ...added.filter((a) => !renamedNewPaths.has(a.relativePath)),
    ...renamed,
  ]
  out.sort((a, b) => (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0))
  return out
}

/**
 * 采集运行开始基线（工作树 B）：
 * - 记录 HEAD、dirty、全部非忽略文件（含未跟踪）的类型/模式/大小/摘要；
 * - 可审查文本通过 putObject 入库（contentRef），敏感/二进制/超限不存内容；
 * - 计算 worktreeHash（含全部非忽略文件，含敏感文件摘要）；
 * - 计算 HEAD→B 的 preexisting 列表。
 *
 * 根目录缺失抛 WorkspaceError(NOT_FOUND)；putObject 失败会抛错（基线不得半成品）。
 */
export async function captureBaseline(root: string, opts: CaptureBaselineOptions = {}): Promise<BaselineSnapshot> {
  const rootRes = resolveRealRoot(root)
  if (!rootRes.ok) throw new WorkspaceError(rootRes.errorCode, rootRes.message)
  const realRoot = rootRes.realRoot
  const { ignoreDirs, extraIgnoreDirs } = effectiveIgnoreDirs(opts)
  const maxTextBytes = opts.maxTextBytes ?? DEFAULT_MAX_TEXT_BYTES
  const includeText = opts.includeText ?? true
  const now = opts.now ?? (() => new Date())

  let gitStatus: GitStatusSnapshot | null = null
  try {
    gitStatus = await readGitStatus(realRoot)
  } catch {
    gitStatus = null
  }
  const collected = await collectWorkEntries(realRoot, { ignoreDirs, extraIgnoreDirs }, gitStatus)

  const files: BaselineFile[] = []
  const textContents: Record<string, string> = {}
  for (const entry of collected.entries) {
    let info: CurrentFileInfo
    try {
      info = await probeEntry(entry, maxTextBytes)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new WorkspaceError('WORKSPACE_CHANGED', `基线采集失败（读取 ${entry.relativePath}）：${message}`)
    }
    const bf: BaselineFile = {
      relativePath: info.relativePath,
      kind: info.kind,
      mode: info.mode,
      size: info.size,
      hash: info.hash,
      contentRef: null,
      text: info.text,
      sensitive: info.sensitive,
      truncated: info.truncated,
    }
    if (info.reason !== undefined) bf.reason = info.reason
    if (info.kind === 'symlink') {
      const target = readLinkTarget(entry.absolutePath)
      if (target !== undefined) bf.linkTarget = target
    }
    if (info.text && info.content !== null) {
      if (opts.putObject) {
        try {
          bf.contentRef = await opts.putObject(info.content, { kind: 'baseline', relativePath: info.relativePath, hash: info.hash })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          throw new WorkspaceError('INTERNAL', `基线内容对象写入失败（${info.relativePath}）：${message}`)
        }
      }
      if (includeText) textContents[info.relativePath] = info.content
    }
    files.push(bf)
  }

  const head = gitStatus?.gitRoot === realRoot ? gitStatus.head : null
  const dirty = gitStatus?.gitRoot === realRoot ? gitStatus.dirty : false

  const snapshot: BaselineSnapshot = {
    head,
    dirty,
    files,
    worktreeHash: computeWorktreeHash(files),
    preexisting: [],
    capturedAt: now().toISOString(),
    root: realRoot,
  }
  if (collected.warnings.length > 0) snapshot.warnings = collected.warnings
  snapshot.preexisting = await computePreexisting(gitStatus?.gitRoot === realRoot ? gitStatus : null, snapshot, ignoreDirs)
  if (includeText) snapshot.textContents = textContents
  return snapshot
}

/**
 * 返回基线相对 HEAD 的已有改动（HEAD→B）。
 * 传入的 head 必须与基线记录时的 HEAD 一致；不一致时返回空数组（无法据此标注）。
 */
export function preexistingChanges(head: string | null, baseline: BaselineSnapshot): PreexistingChange[] {
  if (baseline.head !== head) return []
  return baseline.preexisting ?? []
}

// ── 变更扫描 ──

export interface ChangeFileSummaryWithMeta extends ChangeFileSummary {
  /** 扩展：敏感文件（清单仅告知存在变化，不含内容/差异）。 */
  sensitive?: boolean
  /** 扩展：不可审查/截断原因。 */
  reason?: ChangeReason
}

export interface ChangeCounts {
  added: number
  modified: number
  deleted: number
  renamed: number
  binary: number
  unconfirmed: number
}

/** 变更来源归因：单值、按路径映射（支持 `*` 默认值）或函数。 */
export type ChangeSourceResolver =
  | ChangeSource
  | Record<string, ChangeSource>
  | ((info: { path: string; oldPath?: string; changeType: ChangeType }) => ChangeSource)

export interface ScanChangesOptions {
  root: string
  baseline: BaselineSnapshot
  /** 差异文本入库回调；不提供时仍计算差异但不落 diffRef。 */
  putObject?: PutObject
  /** 单个文件差异上限，默认 2 MiB。 */
  maxDiffBytes?: number
  /** 文本内容上限，默认 2 MiB（应与基线一致）。 */
  maxTextBytes?: number
  /** 来源归因；无法归因 → unconfirmed。 */
  sources?: ChangeSourceResolver
  /** 读取基线文本（server 从对象存储按 contentRef 取回）；缺省用 baseline.textContents。 */
  readBaselineText?: (file: BaselineFile) => Promise<string | null | undefined> | string | null | undefined
  /** 变更集标签（如“交付差异（含运行前已有改动）”）；原样回传。 */
  label?: string
  ignoreDirs?: readonly string[]
  extraIgnoreDirs?: readonly string[]
  now?: () => Date
}

export interface ScanChangesResult {
  files: ChangeFileSummaryWithMeta[]
  counts: ChangeCounts
  /** 扫描完整：无遍历错误，且所有“本应生成文本差异”的文件都成功生成（未超限/未缺基线文本）。 */
  complete: boolean
  scannedAt: string
  worktreeHash: string
  baselineHead: string | null
  label?: string
  /** 遍历期间的不可读项/告警。 */
  errors: Array<{ path: string; message: string }>
}

/** 解析单个变更的来源；非法值回退为 unconfirmed。 */
export function resolveChangeSource(
  sources: ChangeSourceResolver | undefined,
  info: { path: string; oldPath?: string; changeType: ChangeType },
): ChangeSource {
  let value: unknown
  if (sources === undefined) value = undefined
  else if (typeof sources === 'string') value = sources
  else if (typeof sources === 'function') value = sources(info)
  else {
    value = sources[info.path] ?? (info.oldPath !== undefined ? sources[info.oldPath] : undefined) ?? sources['*']
  }
  return typeof value === 'string' && (CHANGE_SOURCES as readonly string[]).includes(value) ? (value as ChangeSource) : 'unconfirmed'
}

/** 变更文件稳定 ID：`file_` + sha256(路径) 前 16 位；同一路径跨扫描稳定。 */
export function changeFileId(filePath: string): string {
  return `file_${sha256Hex(filePath).slice(0, 16)}`
}

const INCOMPLETE_REASONS: ReadonlySet<ChangeReason> = new Set(['diff_too_large', 'file_too_large', 'baseline_text_unavailable'])

/**
 * 扫描当前工作树相对基线的变更（B→C）。
 *
 * - 新增/修改/删除/重命名（同摘要的删除+新增识别为重命名并带 oldPath）；修改按内容摘要/类型判定，
 *   仅权限位变化不单独列为变更（权限位记录在 baseline.mode 与 worktreeHash 中）；
 * - 文本 diff 为 unified diff，写入内容对象得 diffRef；超过 maxDiffBytes 时 truncated:true、不存 diffRef；
 * - 二进制/符号链接仅元数据（binary:true 或 truncated:true + reason）；敏感文件仅元数据（sensitive:true、truncated:true）；
 *   若基线快照缺少 sensitive 标记（如由 service 从数据库重建），按相对路径重新判定为敏感；
 * - 来源由 sources 归因，缺省 unconfirmed；运行前已有改动不在此区分（见 preexistingChanges / label）。
 */
export async function scanChanges(opts: ScanChangesOptions): Promise<ScanChangesResult> {
  const rootRes = resolveRealRoot(opts.root)
  if (!rootRes.ok) throw new WorkspaceError(rootRes.errorCode, rootRes.message)
  const realRoot = rootRes.realRoot
  const baseline = opts.baseline
  const ignoreDirs = opts.ignoreDirs ?? DEFAULT_IGNORE_DIRS
  const extraIgnoreDirs = opts.extraIgnoreDirs ?? []
  const maxTextBytes = opts.maxTextBytes ?? DEFAULT_MAX_TEXT_BYTES
  const maxDiffBytes = opts.maxDiffBytes ?? DEFAULT_MAX_DIFF_BYTES
  const now = opts.now ?? (() => new Date())

  let gitStatus: GitStatusSnapshot | null = null
  try {
    gitStatus = await readGitStatus(realRoot)
  } catch {
    gitStatus = null
  }
  const collected = await collectWorkEntries(realRoot, { ignoreDirs, extraIgnoreDirs }, gitStatus)
  const errors: Array<{ path: string; message: string }> = [...collected.warnings]

  // 探测当前工作树
  const current = new Map<string, CurrentFileInfo>()
  for (const entry of collected.entries) {
    try {
      current.set(entry.relativePath, await probeEntry(entry, maxTextBytes))
    } catch (error) {
      errors.push({ path: entry.relativePath, message: error instanceof Error ? error.message : String(error) })
    }
  }
  const baselineMap = new Map<string, BaselineFile>()
  for (const f of baseline.files) baselineMap.set(f.relativePath, f)

  const commonPaths: string[] = []
  const addedPaths: string[] = []
  const deletedPaths: string[] = []
  for (const p of baselineMap.keys()) {
    if (current.has(p)) commonPaths.push(p)
    else deletedPaths.push(p)
  }
  for (const p of current.keys()) {
    if (!baselineMap.has(p)) addedPaths.push(p)
  }
  commonPaths.sort()
  addedPaths.sort()
  deletedPaths.sort()

  // 重命名识别：新增与删除摘要相同（优先同名 basename）
  const deletedByHash = new Map<string, string[]>()
  for (const p of deletedPaths) {
    const h = baselineMap.get(p)!.hash
    const list = deletedByHash.get(h) ?? []
    list.push(p)
    deletedByHash.set(h, list)
  }
  const renameOf = new Map<string, string>() // new path -> old path
  const usedOld = new Set<string>()
  for (const addPath of addedPaths) {
    const h = current.get(addPath)!.hash
    const candidates = deletedByHash.get(h)
    if (!candidates) continue
    let pick: string | undefined
    for (const oldPath of candidates) {
      if (usedOld.has(oldPath)) continue
      if (path.posix.basename(oldPath) === path.posix.basename(addPath)) {
        pick = oldPath
        break
      }
      if (pick === undefined) pick = oldPath
    }
    if (pick !== undefined) {
      usedOld.add(pick)
      renameOf.set(addPath, pick)
    }
  }

  interface RawChange {
    changeType: ChangeType
    path: string
    oldPath?: string
    oldFile?: BaselineFile
    newFile?: CurrentFileInfo
  }
  const rawChanges: RawChange[] = []

  for (const p of commonPaths) {
    const oldFile = baselineMap.get(p)!
    const newFile = current.get(p)!
    // 变更按内容摘要（与类型）判定；权限位仅记录在基线/worktreeHash 中，不单独作为文件变更展示
    // （service 从基线表重建的 mode 可能不是权限位数值，按 mode 判定会造成全量误报）。
    if (oldFile.hash !== newFile.hash || oldFile.kind !== newFile.kind) {
      rawChanges.push({ changeType: 'modified', path: p, oldFile, newFile })
    }
  }
  for (const p of deletedPaths) {
    if (usedOld.has(p)) continue
    rawChanges.push({ changeType: 'deleted', path: p, oldFile: baselineMap.get(p)! })
  }
  for (const p of addedPaths) {
    const oldPath = renameOf.get(p)
    if (oldPath !== undefined) {
      rawChanges.push({ changeType: 'renamed', path: p, oldPath, oldFile: baselineMap.get(oldPath)!, newFile: current.get(p)! })
    } else {
      rawChanges.push({ changeType: 'added', path: p, newFile: current.get(p)! })
    }
  }
  rawChanges.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))

  /** 读取基线旧文本；不可得返回 null。 */
  const loadOldText = async (oldFile: BaselineFile): Promise<string | null> => {
    if (!oldFile.text) return null
    if (opts.readBaselineText) {
      try {
        const text = await opts.readBaselineText(oldFile)
        if (typeof text === 'string') return text
      } catch {
        return null
      }
    }
    const cached = baseline.textContents?.[oldFile.relativePath]
    return typeof cached === 'string' ? cached : null
  }

  const files: ChangeFileSummaryWithMeta[] = []
  for (const rc of rawChanges) {
    const oldFile = rc.oldFile
    const newFile = rc.newFile
    const fileId = changeFileId(rc.path)
    const summary: ChangeFileSummaryWithMeta = {
      fileId,
      path: rc.path,
      changeType: rc.changeType,
      oldHash: oldFile ? oldFile.hash : null,
      newHash: newFile ? newFile.hash : null,
      binary: false,
      truncated: false,
      source: resolveChangeSource(opts.sources, { path: rc.path, oldPath: rc.oldPath, changeType: rc.changeType }),
    }
    if (rc.oldPath !== undefined) summary.oldPath = rc.oldPath
    if (oldFile) summary.oldSize = oldFile.size
    if (newFile) summary.newSize = newFile.size

    // 1) 敏感文件：仅元数据，不含内容/差异。
    //    基线元数据若由 service 从数据库重建可能丢失 sensitive 标记，这里按路径再次兜底判定。
    const oldSensitive = oldFile?.sensitive === true || (oldFile !== undefined && isSensitivePath(oldFile.relativePath))
    if (oldSensitive || newFile?.sensitive) {
      summary.sensitive = true
      summary.binary = false
      summary.truncated = true
      summary.reason = 'sensitive'
      files.push(summary)
      continue
    }

    // 2) 符号链接（不读目标内容）
    if (oldFile?.kind === 'symlink' || newFile?.kind === 'symlink') {
      if (newFile?.kind === 'symlink' || (oldFile?.kind === 'symlink' && newFile === undefined)) {
        summary.binary = true
        summary.reason = 'symlink'
      } else {
        // 旧路径是符号链接、新路径是普通文件：旧内容不可作为文本，无法生成 diff
        summary.binary = false
        summary.truncated = true
        summary.reason = 'symlink'
      }
      files.push(summary)
      continue
    }

    // 4) 新增/删除/修改/重命名内容对比
    if (oldFile && !oldFile.text) {
      // 旧内容不可审查（二进制/超限）
      if (newFile && !newFile.text) {
        summary.binary = newFile.reason === 'binary' || oldFile.reason === 'binary'
        summary.truncated = newFile.truncated || Boolean(oldFile.truncated)
        summary.reason = newFile.reason ?? oldFile.reason
      } else if (newFile) {
        // 旧二进制/超限 → 新文本：无旧文本可比，不生成 diff
        summary.binary = false
        summary.truncated = true
        summary.reason = 'baseline_text_unavailable'
      } else {
        // 删除二进制/超限文件
        summary.binary = oldFile.reason === 'binary' || oldFile.reason === undefined
        summary.truncated = Boolean(oldFile.truncated)
        summary.reason = oldFile.reason
      }
      files.push(summary)
      continue
    }
    if (newFile && !newFile.text) {
      // 新内容不可审查（二进制或超限）
      summary.binary = newFile.reason === 'binary'
      summary.truncated = newFile.truncated
      if (newFile.reason !== undefined) summary.reason = newFile.reason
      files.push(summary)
      continue
    }
    const oldText = oldFile ? await loadOldText(oldFile) : ''
    // 删除文件时新内容视为空文本；新增文件时旧内容视为空文本
    const newText = newFile ? (newFile.content ?? '') : ''
    if (oldText === null || newText === null) {
      summary.truncated = true
      summary.reason = 'baseline_text_unavailable'
      files.push(summary)
      continue
    }

    // 重命名且摘要相同（内容未变）：无需 diff
    if (oldFile && newFile && oldFile.hash === newFile.hash) {
      summary.truncated = false
      files.push(summary)
      continue
    }

    const diffText = createUnifiedDiff({
      oldText,
      newText,
      oldPath: oldFile ? oldFile.relativePath : undefined,
      newPath: newFile ? newFile.relativePath : undefined,
    })
    if (diffText === '') {
      files.push(summary)
      continue
    }
    const diffBytes = Buffer.byteLength(diffText, 'utf8')
    if (diffBytes > maxDiffBytes) {
      summary.truncated = true
      summary.reason = 'diff_too_large'
      files.push(summary)
      continue
    }
    if (opts.putObject) {
      try {
        summary.diffRef = await opts.putObject(diffText, {
          kind: 'diff',
          relativePath: rc.path,
          hash: sha256Hex(diffText),
          fileId,
          changeType: rc.changeType,
        })
      } catch (error) {
        errors.push({ path: rc.path, message: `差异内容对象写入失败：${error instanceof Error ? error.message : String(error)}` })
      }
    }
    files.push(summary)
  }

  const counts: ChangeCounts = { added: 0, modified: 0, deleted: 0, renamed: 0, binary: 0, unconfirmed: 0 }
  for (const f of files) {
    counts[f.changeType]++
    if (f.binary) counts.binary++
    if (f.source === 'unconfirmed') counts.unconfirmed++
  }

  // 当前工作树摘要（与基线同一算法/同一集合：全部非忽略文件，含敏感与符号链接）
  const hashEntries: Array<Pick<BaselineFile, 'relativePath' | 'hash' | 'mode' | 'kind'>> = []
  for (const info of current.values()) {
    hashEntries.push({ relativePath: info.relativePath, hash: info.hash, mode: info.mode, kind: info.kind })
  }
  const worktreeHash = computeWorktreeHash(hashEntries)

  let complete = errors.length === 0
  if (complete) {
    for (const f of files) {
      if (f.truncated && f.reason !== undefined && INCOMPLETE_REASONS.has(f.reason)) {
        complete = false
        break
      }
    }
  }

  const result: ScanChangesResult = {
    files,
    counts,
    complete,
    scannedAt: now().toISOString(),
    worktreeHash,
    baselineHead: baseline.head,
    errors,
  }
  if (opts.label !== undefined) result.label = opts.label
  return result
}

