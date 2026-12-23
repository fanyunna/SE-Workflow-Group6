import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { ErrorCode } from '@se-workflow/contracts'
import { WorkspaceError, isWorkspaceError } from './errors.js'
import { matchGlob } from './glob.js'
import {
  isIgnoredPath,
  isProtectedPath,
  isSensitivePath,
  isSpecPath,
  normalizePathSeparators,
  requireWorkspacePath,
  resolveRealRoot,
} from './path.js'
import { probeTextBuffer, sha256Hex, walkWorktreeFiles } from './fsutil.js'

/**
 * 文件读取与受控写入。
 *
 * 约定：
 * - 与路径相关的失败抛 WorkspaceError（code 取自 contracts 的 ErrorCode，如 PATH_FORBIDDEN / NOT_FOUND / STALE_FILE / TOOL_INVALID_ARGS / UNSUPPORTED）；
 * - 受保护路径（Git 内部、依赖、缓存、平台数据目录、敏感文件）不可读写；
 * - 规格文档路径（isSpecPath）默认拒绝写入，仅 allowSpec:true 的专用发布流程可写；
 * - 所有写入均为同目录临时文件 + rename 的原子替换，写后读回校验摘要；失败清理临时文件。
 */

/** 读取文本的默认字节上限（1 MiB）；超出截断并标记。 */
export const DEFAULT_READ_MAX_BYTES = 1024 * 1024
/** grep 默认最大读取文件大小（1 MiB）；超过跳过。 */
export const DEFAULT_GREP_MAX_FILE_BYTES = 1024 * 1024

// ── 读取 ──

export interface ReadTextRange {
  /** 起始行（1 基，含）。 */
  startLine?: number
  /** 结束行（1 基，含）。 */
  endLine?: number
  /** 读取结果的最大字节数，默认 1 MiB。 */
  maxBytes?: number
}

export interface ReadTextFileResult {
  relativePath: string
  realPath: string
  /** 行范围（或发生字节截断）时的定位信息。 */
  range?: { startLine: number; endLine: number; totalLines: number }
  /** 返回的文本（整文件或行区间；换行统一为 `\n`）。 */
  content: string
  /** 整个文件的 sha256（不是切片内容的摘要），用于读取凭据与编辑冲突检测。 */
  hash: string
  /** 文件总字节数。 */
  size: number
  /** 返回内容的字节数。 */
  bytes: number
  /** 是否只返回了部分内容（行区间或字节上限）。 */
  truncated: boolean
  /** 文件总行数。 */
  lineCount: number
}

function sliceTextByBytes(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, 'utf8')
  if (buf.length <= maxBytes) return { text, truncated: false }
  if (maxBytes <= 0) return { text: '', truncated: true }
  // 截断到字节上限，并避免留下半个 UTF-8 字符
  let end = maxBytes
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end--
  return { text: buf.subarray(0, end).toString('utf8'), truncated: true }
}

function validateLineRange(range: ReadTextRange | undefined): void {
  for (const key of ['startLine', 'endLine'] as const) {
    const value = range?.[key]
    if (value !== undefined && (!Number.isInteger(value) || value < 1)) {
      throw new WorkspaceError('TOOL_INVALID_ARGS', `${key} 必须是大于等于 1 的整数`)
    }
  }
  if (range?.maxBytes !== undefined && (!Number.isFinite(range.maxBytes) || range.maxBytes < 0)) {
    throw new WorkspaceError('TOOL_INVALID_ARGS', 'maxBytes 必须是非负数字')
  }
  if (range?.startLine !== undefined && range.endLine !== undefined && range.endLine < range.startLine) {
    throw new WorkspaceError('TOOL_INVALID_ARGS', 'endLine 不能小于 startLine')
  }
}

/**
 * 读取文本文件。受保护路径、二进制文件、目录都会抛 WorkspaceError。
 * 返回整个文件摘要与定位信息，供 read 工具与读取凭据使用。
 */
export function readTextFile(root: string, relativePath: string, range?: ReadTextRange): ReadTextFileResult {
  validateLineRange(range)
  const resolved = requireWorkspacePath(root, relativePath, { intent: 'read' })
  if (!resolved.stat || !resolved.stat.isFile()) {
    throw new WorkspaceError('TOOL_INVALID_ARGS', `路径不是普通文件：${resolved.relativePath}`)
  }
  let buf: Buffer
  try {
    buf = fs.readFileSync(resolved.realPath)
  } catch {
    throw new WorkspaceError('NOT_FOUND', `文件不可读取：${resolved.relativePath}`)
  }
  const hash = sha256Hex(buf)
  const size = buf.length
  const probe = probeTextBuffer(buf)
  if (!probe.isText || probe.content === null) {
    throw new WorkspaceError('UNSUPPORTED', `文件不是可读文本（二进制或编码无效）：${resolved.relativePath}`)
  }
  const rawText = probe.content
  const endsWithNewline = rawText.endsWith('\n')
  const lines = rawText === '' ? [] : rawText.split(/\r?\n/)
  if (endsWithNewline) lines.pop()
  const totalLines = lines.length
  const maxBytes = range?.maxBytes ?? DEFAULT_READ_MAX_BYTES
  const hasLineRange = range?.startLine !== undefined || range?.endLine !== undefined

  let content: string
  let startLine = 1
  let endLine = totalLines
  let truncated = false

  if (hasLineRange) {
    startLine = range?.startLine ?? 1
    endLine = Math.min(range?.endLine ?? totalLines, totalLines)
    if (totalLines === 0) {
      content = ''
      endLine = 0
      truncated = hasLineRange
    } else if (startLine > totalLines) {
      content = ''
      endLine = totalLines
      truncated = true
    } else {
      const selected = lines.slice(startLine - 1, endLine)
      content = selected.join('\n')
      if (endLine < totalLines || startLine > 1) truncated = true
      if (endsWithNewline && endLine === totalLines) content += '\n'
    }
  } else {
    content = rawText
  }

  const sliced = sliceTextByBytes(content, maxBytes)
  if (sliced.truncated) {
    truncated = true
    content = sliced.text
  }

  const result: ReadTextFileResult = {
    relativePath: resolved.relativePath,
    realPath: resolved.realPath,
    content,
    hash,
    size,
    bytes: Buffer.byteLength(content, 'utf8'),
    truncated,
    lineCount: totalLines,
  }
  if (hasLineRange || truncated) {
    result.range = { startLine, endLine, totalLines }
  }
  return result
}

export interface FileInfoResult {
  relativePath: string
  realPath: string
  /** 目标类型（已跟随符号链接）。 */
  kind: 'file' | 'directory'
  /** 请求路径本身是否为符号链接。 */
  isSymlink: boolean
  /** 符号链接指向的原始目标字符串（仅 isSymlink 时）。 */
  linkTarget?: string
  size: number
  /** 权限位（0o777 部分）。 */
  mode: number
  mtimeMs: number
  mtime: string
  /** 普通文件的 sha256。 */
  hash?: string
  hashAlgorithm?: 'sha256'
  /** 是否为可审查文本（仅普通文件有意义）。 */
  text?: boolean
}

/** 读取文件/目录元信息（不返回内容）。受保护路径抛 PATH_FORBIDDEN。 */
export function getFileInfo(root: string, relativePath: string): FileInfoResult {
  const resolved = requireWorkspacePath(root, relativePath, { intent: 'read' })
  const st = resolved.stat
  if (!st) throw new WorkspaceError('NOT_FOUND', `路径不存在：${resolved.relativePath}`)
  const rootRes = resolveRealRoot(root)
  if (!rootRes.ok) throw new WorkspaceError(rootRes.errorCode, rootRes.message)
  const requestedAbs = resolved.relativePath === '.' ? rootRes.realRoot : path.join(rootRes.realRoot, ...resolved.relativePath.split('/'))
  let isSymlink = false
  let linkTarget: string | undefined
  try {
    const lst = fs.lstatSync(requestedAbs)
    isSymlink = lst.isSymbolicLink()
    if (isSymlink) linkTarget = fs.readlinkSync(requestedAbs)
  } catch {
    // 忽略 lstat 失败（按非符号链接处理）
  }
  const kind: 'file' | 'directory' = st.isDirectory() ? 'directory' : 'file'
  const info: FileInfoResult = {
    relativePath: resolved.relativePath,
    realPath: resolved.realPath,
    kind,
    isSymlink,
    size: st.size,
    mode: st.mode & 0o7777,
    mtimeMs: st.mtimeMs,
    mtime: st.mtime.toISOString(),
  }
  if (isSymlink && linkTarget !== undefined) info.linkTarget = linkTarget
  if (kind === 'file') {
    try {
      const buf = fs.readFileSync(resolved.realPath)
      info.hash = sha256Hex(buf)
      info.hashAlgorithm = 'sha256'
      info.text = probeTextBuffer(buf).isText
    } catch {
      // 不可读文件仍返回元信息
    }
  }
  return info
}

// ── 目录列举 ──

export interface ListDirectoryOptions {
  /** 包含被忽略/受保护目录（如 `.git`、`node_modules`、敏感文件），默认 false。 */
  includeProtected?: boolean
  /** 仅包含敏感文件（仍隐藏 `.git` 等忽略目录），默认 false。 */
  includeSensitive?: boolean
  /** 返回条目上限，默认 500。 */
  limit?: number
}

export interface DirectoryEntryInfo {
  name: string
  /** 相对工作区根的 POSIX 路径。 */
  path: string
  kind: 'directory' | 'file' | 'symlink'
  size?: number
  /** 是否命中忽略规则（仅 includeProtected 时可能出现）。 */
  ignored?: boolean
  /** 是否命中敏感规则（仅 includeProtected/includeSensitive 时可能出现）。 */
  sensitive?: boolean
  /** 符号链接目标是否指向工作区外或已失效。 */
  external?: boolean
}

export interface ListDirectoryResult {
  path: string
  parent: string | null
  entries: DirectoryEntryInfo[]
  truncated: boolean
}

/** 列出目录内容（默认隐藏忽略目录与敏感文件；不跟随符号链接）。 */
export function listDirectory(root: string, relativePath = '.', opts: ListDirectoryOptions = {}): ListDirectoryResult {
  const resolved = requireWorkspacePath(root, relativePath, { intent: 'read' })
  if (!resolved.stat || !resolved.stat.isDirectory()) {
    throw new WorkspaceError('TOOL_INVALID_ARGS', `路径不是目录：${resolved.relativePath}`)
  }
  const rootRes = resolveRealRoot(root)
  if (!rootRes.ok) throw new WorkspaceError(rootRes.errorCode, rootRes.message)
  const realRoot = rootRes.realRoot
  const baseRel = resolved.relativePath === '.' ? '' : resolved.relativePath
  const limit = opts.limit ?? 500
  let names: string[]
  try {
    names = fs.readdirSync(resolved.realPath)
  } catch {
    throw new WorkspaceError('PATH_FORBIDDEN', `目录不可读取：${resolved.relativePath}`)
  }
  names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const entries: DirectoryEntryInfo[] = []
  let truncated = false
  for (const name of names) {
    const rel = baseRel === '' ? name : `${baseRel}/${name}`
    const ignored = isIgnoredPath(rel)
    const sensitive = isSensitivePath(rel)
    if (ignored && !opts.includeProtected) continue
    if (sensitive && !(opts.includeProtected || opts.includeSensitive)) continue
    const abs = path.join(resolved.realPath, name)
    let lst: fs.Stats
    try {
      lst = fs.lstatSync(abs)
    } catch {
      continue
    }
    const entry: DirectoryEntryInfo = { name, path: rel, kind: 'file' }
    if (ignored) entry.ignored = true
    if (sensitive) entry.sensitive = true
    if (lst.isDirectory()) {
      entry.kind = 'directory'
    } else if (lst.isSymbolicLink()) {
      entry.kind = 'symlink'
      entry.size = lst.size
      try {
        const target = fs.realpathSync(abs)
        const relToRoot = path.relative(realRoot, target)
        entry.external = relToRoot === '..' || relToRoot.startsWith('..' + path.sep) || path.isAbsolute(relToRoot)
      } catch {
        entry.external = true
      }
    } else if (lst.isFile()) {
      entry.kind = 'file'
      entry.size = lst.size
    } else {
      continue
    }
    entries.push(entry)
  }
  // 目录在前，符号链接其次，普通文件最后；同类按名称。
  const order: Record<DirectoryEntryInfo['kind'], number> = { directory: 0, symlink: 1, file: 2 }
  entries.sort((a, b) => order[a.kind] - order[b.kind] || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  if (entries.length > limit) {
    entries.length = limit
    truncated = true
  }
  const parent = resolved.relativePath === '.' ? null : path.posix.dirname(resolved.relativePath) === '.' ? '.' : path.posix.dirname(resolved.relativePath)
  return {
    path: resolved.relativePath,
    parent,
    entries,
    truncated,
  }
}

// ── glob / grep ──

export interface GlobOptions {
  /** 匹配基准目录（相对工作区，默认 `.`）；pattern 相对该目录匹配。 */
  path?: string
  /** 结果上限，默认 1000。 */
  maxResults?: number
  /** 包含敏感文件，默认 false。 */
  includeSensitive?: boolean
  /** 覆盖默认忽略目录。 */
  ignoreDirs?: readonly string[]
  /** 追加忽略目录。 */
  extraIgnoreDirs?: readonly string[]
}

export interface GlobMatch {
  /** 相对工作区根的 POSIX 路径。 */
  relativePath: string
  realPath: string
  kind: 'file' | 'symlink'
  size: number
}

export interface GlobResult {
  pattern: string
  basePath: string
  matches: GlobMatch[]
  truncated: boolean
}

/**
 * 按 glob 查找文件（`**`、`*`、`?`、`{a,b}`）。pattern 锚定到 `opts.path` 基准目录；
 * 返回相对工作区根的路径。跳过忽略目录与敏感文件。
 */
export function globFiles(root: string, pattern: string, opts: GlobOptions = {}): GlobResult {
  if (typeof pattern !== 'string' || pattern.trim() === '') {
    throw new WorkspaceError('TOOL_INVALID_ARGS', 'glob 模式不能为空')
  }
  const base = requireWorkspacePath(root, opts.path ?? '.', { intent: 'read' })
  if (!base.stat || !base.stat.isDirectory()) {
    throw new WorkspaceError('TOOL_INVALID_ARGS', `glob 的基准路径不是目录：${base.relativePath}`)
  }
  const rootRes = resolveRealRoot(root)
  if (!rootRes.ok) throw new WorkspaceError(rootRes.errorCode, rootRes.message)
  const realRoot = rootRes.realRoot
  const baseRel = base.relativePath === '.' ? '' : base.relativePath
  const { files } = walkWorktreeFiles(realRoot, {
    startAbs: base.realPath,
    startRel: baseRel,
    ignoreDirs: opts.ignoreDirs,
    extraIgnoreDirs: opts.extraIgnoreDirs,
  })
  const limit = opts.maxResults ?? 1000
  const matches: GlobMatch[] = []
  for (const file of files) {
    const relToBase = baseRel === '' ? file.relativePath : file.relativePath.slice(baseRel.length + 1)
    if (!matchGlob(pattern, relToBase)) continue
    if (!opts.includeSensitive && isSensitivePath(file.relativePath)) continue
    matches.push({ relativePath: file.relativePath, realPath: file.absolutePath, kind: file.kind, size: file.size })
  }
  matches.sort((a, b) => (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0))
  const truncated = matches.length > limit
  if (truncated) matches.length = limit
  return { pattern, basePath: base.relativePath, matches, truncated }
}

export interface GrepOptions {
  /** 搜索基准目录（相对工作区，默认 `.`）。 */
  path?: string
  /** 仅搜索匹配该 glob 的文件（相对 `path` 基准目录）。 */
  glob?: string
  /** 结果上限，默认 80。 */
  maxResults?: number
  /** pattern 解析方式：正则（默认）或字面量。 */
  mode?: 'regex' | 'literal'
  /** 是否区分大小写，默认 true。 */
  caseSensitive?: boolean
  /** 单文件大小上限，超过则跳过，默认 1 MiB。 */
  maxFileBytes?: number
  /** 包含敏感文件（默认 false；仍跳过忽略目录）。 */
  includeSensitive?: boolean
  ignoreDirs?: readonly string[]
  extraIgnoreDirs?: readonly string[]
}

export interface GrepMatch {
  relativePath: string
  /** 1 基行号。 */
  line: number
  /** 1 基列号。 */
  column: number
  /** 命中行文本（过长截断到 500 字符）。 */
  text: string
}

export interface GrepResult {
  pattern: string
  matches: GrepMatch[]
  truncated: boolean
  /** 实际读取并搜索的文本文件数。 */
  filesScanned: number
  /** 因二进制、过大或符号链接而跳过的文件数。 */
  skippedFiles: number
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 在目录中按正则/字面量搜索文本；跳过二进制、超限、符号链接、受保护与敏感文件。 */
export function grepFiles(root: string, pattern: string, opts: GrepOptions = {}): GrepResult {
  if (typeof pattern !== 'string' || pattern === '') {
    throw new WorkspaceError('TOOL_INVALID_ARGS', 'grep 模式不能为空')
  }
  const flags = opts.caseSensitive === false ? 'i' : ''
  let regex: RegExp
  try {
    regex = new RegExp(opts.mode === 'literal' ? escapeRegExp(pattern) : pattern, flags)
  } catch {
    throw new WorkspaceError('TOOL_INVALID_ARGS', 'grep 正则表达式无效')
  }
  const base = requireWorkspacePath(root, opts.path ?? '.', { intent: 'read' })
  if (!base.stat || !base.stat.isDirectory()) {
    throw new WorkspaceError('TOOL_INVALID_ARGS', `grep 的基准路径不是目录：${base.relativePath}`)
  }
  const rootRes = resolveRealRoot(root)
  if (!rootRes.ok) throw new WorkspaceError(rootRes.errorCode, rootRes.message)
  const realRoot = rootRes.realRoot
  const baseRel = base.relativePath === '.' ? '' : base.relativePath
  const { files } = walkWorktreeFiles(realRoot, {
    startAbs: base.realPath,
    startRel: baseRel,
    ignoreDirs: opts.ignoreDirs,
    extraIgnoreDirs: opts.extraIgnoreDirs,
  })
  const limit = opts.maxResults ?? 80
  const maxFileBytes = opts.maxFileBytes ?? DEFAULT_GREP_MAX_FILE_BYTES
  const matches: GrepMatch[] = []
  let truncated = false
  let filesScanned = 0
  let skippedFiles = 0
  for (const file of files) {
    if (matches.length >= limit) {
      truncated = true
      break
    }
    const relToBase = baseRel === '' ? file.relativePath : file.relativePath.slice(baseRel.length + 1)
    if (opts.glob) {
      // glob 过滤：含 `/` 时按相对基准目录的路径匹配；不含 `/` 时也按 basename 匹配任意层级（类似 gitignore/ripgrep 习惯）
      const glob = opts.glob.replace(/\\/g, '/').replace(/^\.\/+/, '')
      const matched = matchGlob(glob, relToBase) || (!glob.includes('/') && matchGlob(glob, path.posix.basename(relToBase)))
      if (!matched) continue
    }
    if (!opts.includeSensitive && isSensitivePath(file.relativePath)) continue
    if (file.kind !== 'file') {
      skippedFiles++
      continue
    }
    if (file.size > maxFileBytes) {
      skippedFiles++
      continue
    }
    let buf: Buffer
    try {
      buf = fs.readFileSync(file.absolutePath)
    } catch {
      skippedFiles++
      continue
    }
    const probe = probeTextBuffer(buf)
    if (!probe.isText || probe.content === null) {
      skippedFiles++
      continue
    }
    filesScanned++
    const lines = probe.content.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const lineText = lines[i]!
      const m = regex.exec(lineText)
      if (!m) continue
      matches.push({
        relativePath: file.relativePath,
        line: i + 1,
        column: m.index + 1,
        text: lineText.length > 500 ? lineText.slice(0, 500) + '…' : lineText,
      })
      if (matches.length >= limit) {
        truncated = true
        break
      }
    }
  }
  return { pattern, matches, truncated, filesScanned, skippedFiles }
}

// ── 原子写 ──

export interface AtomicWriteOptions {
  /**
   * 并发保护：
   * - `undefined`：不校验当前内容（覆盖写/新建）；
   * - `string`：要求目标当前 sha256 等于该值，否则 STALE_FILE；
   * - `null`：要求目标当前不存在（创建），否则 STALE_FILE。
   */
  expectedHash?: string | null
  /** 允许写规格文档路径（仅文档发布服务使用），默认 false。 */
  allowSpec?: boolean
  /** 自动创建尚不存在的父目录，默认 true。 */
  createParents?: boolean
  /** 新文件权限（默认 0o644；覆盖时保留原权限）。 */
  mode?: number
}

export interface AtomicWriteResult {
  realPath: string
  relativePath: string
  /** 写入内容的 sha256。 */
  hash: string
  bytes: number
  /** 写入前目标是否不存在。 */
  created: boolean
}

function tmpNameFor(target: string): string {
  return `.${path.basename(target)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
}

function assertInsideRoot(root: string, candidate: string | undefined, label: string): void {
  if (!candidate) return
  const rel = path.relative(root, candidate)
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    throw new WorkspaceError('PATH_FORBIDDEN', `${label}越出工作区`)
  }
}

/** 读取当前文件摘要（不存在返回 null；目录/特殊文件抛错）。 */
function currentHashOrNull(realPath: string): { exists: boolean; hash: string | null } {
  let st: fs.Stats
  try {
    st = fs.lstatSync(realPath)
  } catch {
    return { exists: false, hash: null }
  }
  if (st.isSymbolicLink()) {
    // 调用方通常传入 realpath；此处保守处理为不可哈希
    try {
      const target = fs.realpathSync(realPath)
      return { exists: true, hash: sha256Hex(fs.readFileSync(target)) }
    } catch {
      return { exists: true, hash: null }
    }
  }
  if (!st.isFile()) return { exists: true, hash: null }
  return { exists: true, hash: sha256Hex(fs.readFileSync(realPath)) }
}

/**
 * 原子写文件：同目录临时文件 → fsync → rename，写后读回校验摘要。
 * 可校验当前内容（expectedHash）以防覆盖外部修改；受保护路径与规格路径默认拒绝。
 */
export function atomicWriteFile(
  root: string,
  relativePath: string,
  content: string | Uint8Array,
  opts: AtomicWriteOptions = {},
): AtomicWriteResult {
  if (typeof content !== 'string' && !(content instanceof Uint8Array)) {
    throw new WorkspaceError('TOOL_INVALID_ARGS', '写入内容必须是字符串或字节数组')
  }
  const buffer = typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content)
  const hash = sha256Hex(buffer)

  const resolved = requireWorkspacePath(root, relativePath, { intent: 'write' })
  const rel = resolved.relativePath
  if (rel === '.') throw new WorkspaceError('PATH_FORBIDDEN', '不能把工作区根目录当作文件写入')
  if (isSpecPath(rel) && !opts.allowSpec) {
    throw new WorkspaceError('PATH_FORBIDDEN', `规格文档路径只能由文档发布服务写入：${rel}`)
  }
  const rootRes = resolveRealRoot(root)
  if (!rootRes.ok) throw new WorkspaceError(rootRes.errorCode, rootRes.message)
  const realRoot = rootRes.realRoot
  const target = resolved.realPath
  assertInsideRoot(realRoot, target, '写入目标')

  const expectedHash = opts.expectedHash
  const existedBefore = resolved.exists

  // 期望校验（写前）
  if (expectedHash === null) {
    if (existedBefore) throw new WorkspaceError('STALE_FILE', `目标已存在，预期为新建：${rel}`)
  } else if (typeof expectedHash === 'string') {
    if (!existedBefore) throw new WorkspaceError('STALE_FILE', `目标不存在，无法匹配预期摘要：${rel}`)
    if (!resolved.stat || !resolved.stat.isFile()) {
      throw new WorkspaceError('STALE_FILE', `目标不是普通文件，无法匹配预期摘要：${rel}`)
    }
    let cur: string
    try {
      cur = sha256Hex(fs.readFileSync(target))
    } catch {
      throw new WorkspaceError('STALE_FILE', `目标不可读取，无法匹配预期摘要：${rel}`)
    }
    if (cur !== expectedHash) throw new WorkspaceError('STALE_FILE', `文件内容已被修改，预期摘要不匹配：${rel}`)
  } else if (existedBefore && resolved.stat && !resolved.stat.isFile()) {
    throw new WorkspaceError('PATH_FORBIDDEN', `目标不是普通文件：${rel}`)
  }

  const dir = path.dirname(target)
  const createParents = opts.createParents ?? true
  if (!fs.existsSync(dir)) {
    if (!createParents) throw new WorkspaceError('NOT_FOUND', `父目录不存在：${rel}`)
    try {
      fs.mkdirSync(dir, { recursive: true })
    } catch {
      throw new WorkspaceError('PATH_FORBIDDEN', `无法创建父目录：${rel}`)
    }
  }
  // 防止解析后父目录被替换为越界符号链接
  let realDir: string
  try {
    realDir = fs.realpathSync(dir)
  } catch {
    throw new WorkspaceError('PATH_FORBIDDEN', `父目录不可访问：${rel}`)
  }
  assertInsideRoot(realRoot, realDir, '写入目录')
  try {
    if (!fs.statSync(realDir).isDirectory()) throw new Error('not dir')
  } catch {
    throw new WorkspaceError('PATH_FORBIDDEN', `父路径不是目录：${rel}`)
  }
  const finalTarget = path.join(realDir, path.basename(target))
  assertInsideRoot(realRoot, finalTarget, '写入目标')

  // 覆盖时保留原权限；新文件按 umask 取默认值（简化：0o644）
  let mode = opts.mode
  if (mode === undefined) {
    if (existedBefore && resolved.stat) mode = resolved.stat.mode & 0o777
    else mode = 0o644
  }

  // rename 前再次复核预期（缩小竞态窗口）
  if (expectedHash === null) {
    if (fs.existsSync(finalTarget)) throw new WorkspaceError('STALE_FILE', `目标已被并发创建：${rel}`)
  } else if (typeof expectedHash === 'string') {
    let cur: string | null = null
    try {
      cur = sha256Hex(fs.readFileSync(finalTarget))
    } catch {
      cur = null
    }
    if (cur !== expectedHash) throw new WorkspaceError('STALE_FILE', `文件在写入前被外部修改：${rel}`)
  }

  const tmp = path.join(realDir, tmpNameFor(finalTarget))
  let fd: number | null = null
  try {
    fd = fs.openSync(tmp, 'wx', mode)
    fs.writeFileSync(fd, buffer)
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fd = null
    // 使用 rename 原子替换；目标若为符号链接，这里写的是其真实目标路径（符号链接本身保持不变）
    fs.renameSync(tmp, finalTarget)
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        /* ignore */
      }
    }
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
    } catch {
      /* ignore */
    }
    if (isWorkspaceError(error)) throw error
    throw new WorkspaceError('INTERNAL', `写入文件失败：${rel}（${error instanceof Error ? error.message : String(error)}）`)
  }

  // 读回校验摘要
  let readBack: string
  try {
    readBack = sha256Hex(fs.readFileSync(finalTarget))
  } catch {
    throw new WorkspaceError('INTERNAL', `写入后无法读回校验：${rel}`)
  }
  if (readBack !== hash) {
    throw new WorkspaceError('INTERNAL', `写入后摘要不一致，文件可能被并发修改：${rel}`)
  }
  return { realPath: finalTarget, relativePath: rel, hash, bytes: buffer.length, created: !existedBefore }
}

// ── 编辑 / 创建 / 覆盖 ──

export interface EditFileInput {
  path: string
  oldText: string
  newText: string
  expectedHash?: string
}

export interface EditFileOptions {
  allowSpec?: boolean
}

export interface EditFileResult extends AtomicWriteResult {
  oldHash: string
  changed: boolean
}

function countOccurrences(haystack: string, needle: string): number {
  if (needle === '') return 0
  let count = 0
  let idx = 0
  for (;;) {
    const found = haystack.indexOf(needle, idx)
    if (found === -1) break
    count++
    idx = found + needle.length
  }
  return count
}

/**
 * 编辑文本文件：要求 `oldText` 在文件中恰好出现一次（0 次 → STALE_FILE；多次 → TOOL_INVALID_ARGS）。
 * 写回时携带当前摘要作为 expectedHash，防止与外部修改竞争。
 */
export function editFile(root: string, input: EditFileInput, opts: EditFileOptions = {}): EditFileResult {
  if (typeof input.oldText !== 'string' || input.oldText === '') {
    throw new WorkspaceError('TOOL_INVALID_ARGS', 'oldText 不能为空')
  }
  if (typeof input.newText !== 'string') throw new WorkspaceError('TOOL_INVALID_ARGS', 'newText 必须是字符串')
  const resolved = requireWorkspacePath(root, input.path, { intent: 'write' })
  if (!resolved.exists) throw new WorkspaceError('NOT_FOUND', `要编辑的文件不存在：${resolved.relativePath}`)
  if (!resolved.stat || !resolved.stat.isFile()) {
    throw new WorkspaceError('TOOL_INVALID_ARGS', `要编辑的路径不是普通文件：${resolved.relativePath}`)
  }
  let buf: Buffer
  try {
    buf = fs.readFileSync(resolved.realPath)
  } catch {
    throw new WorkspaceError('NOT_FOUND', `文件不可读取：${resolved.relativePath}`)
  }
  const oldHash = sha256Hex(buf)
  if (input.expectedHash !== undefined && input.expectedHash !== oldHash) {
    throw new WorkspaceError('STALE_FILE', `文件内容已被修改，预期摘要不匹配：${resolved.relativePath}`)
  }
  const probe = probeTextBuffer(buf)
  if (!probe.isText || probe.content === null) {
    throw new WorkspaceError('TOOL_INVALID_ARGS', `要编辑的文件不是文本：${resolved.relativePath}`)
  }
  const content = probe.content
  const occurrences = countOccurrences(content, input.oldText)
  if (occurrences === 0) {
    throw new WorkspaceError('STALE_FILE', `oldText 未在文件中找到，可能已被外部修改：${resolved.relativePath}`)
  }
  if (occurrences > 1) {
    throw new WorkspaceError(
      'TOOL_INVALID_ARGS',
      `oldText 在文件中出现 ${occurrences} 次，请提供足够长的唯一上下文：${resolved.relativePath}`,
    )
  }
  if (input.oldText === input.newText) {
    return {
      realPath: resolved.realPath,
      relativePath: resolved.relativePath,
      hash: oldHash,
      bytes: buf.length,
      created: false,
      oldHash,
      changed: false,
    }
  }
  const idx = content.indexOf(input.oldText)
  const newContent = content.slice(0, idx) + input.newText + content.slice(idx + input.oldText.length)
  const written = atomicWriteFile(root, resolved.relativePath, newContent, {
    expectedHash: oldHash,
    allowSpec: opts.allowSpec,
  })
  return { ...written, oldHash, changed: true }
}

export interface WriteFileInput {
  path: string
  content: string
  expectedHash?: string
}

export interface WriteFileOptions {
  allowSpec?: boolean
}

/** 新建文件：目标必须不存在（已存在 → STALE_FILE）；父目录自动创建。 */
export function createFile(root: string, input: WriteFileInput, opts: WriteFileOptions = {}): AtomicWriteResult {
  return atomicWriteFile(root, input.path, input.content, {
    expectedHash: null,
    allowSpec: opts.allowSpec,
    createParents: true,
  })
}

/**
 * 覆盖写（write 工具语义）：
 * - 目标已存在：若提供 expectedHash 则必须匹配；否则直接覆盖；
 * - 目标不存在：新建（提供 expectedHash 时因无法匹配而 STALE_FILE）。
 */
export function overwriteFile(root: string, input: WriteFileInput, opts: WriteFileOptions = {}): AtomicWriteResult {
  return atomicWriteFile(root, input.path, input.content, {
    expectedHash: input.expectedHash,
    allowSpec: opts.allowSpec,
    createParents: true,
  })
}

// ── 目录 / 移动 / 删除 ──

/** 创建目录（递归）。目标已存在且为目录时幂等成功；同名文件存在时 STALE_FILE。 */
export function createDirectory(
  root: string,
  relativePath: string,
  opts: { allowSpec?: boolean } = {},
): { realPath: string; relativePath: string; created: boolean } {
  const resolved = requireWorkspacePath(root, relativePath, { intent: 'create' })
  const rel = resolved.relativePath
  if (rel !== '.' && isSpecPath(rel) && !opts.allowSpec) {
    throw new WorkspaceError('PATH_FORBIDDEN', `规格文档目录只能由文档发布服务创建：${rel}`)
  }
  if (resolved.exists) {
    if (resolved.stat?.isDirectory()) return { realPath: resolved.realPath, relativePath: rel, created: false }
    throw new WorkspaceError('STALE_FILE', `同名文件已存在，无法创建目录：${rel}`)
  }
  const rootRes = resolveRealRoot(root)
  if (!rootRes.ok) throw new WorkspaceError(rootRes.errorCode, rootRes.message)
  try {
    fs.mkdirSync(resolved.realPath, { recursive: true })
  } catch (error) {
    throw new WorkspaceError('PATH_FORBIDDEN', `创建目录失败：${rel}（${error instanceof Error ? error.message : String(error)}）`)
  }
  let real: string
  try {
    real = fs.realpathSync(resolved.realPath)
  } catch {
    throw new WorkspaceError('PATH_FORBIDDEN', `创建后无法解析目录：${rel}`)
  }
  assertInsideRoot(rootRes.realRoot, real, '创建目录')
  return { realPath: real, relativePath: rel, created: true }
}

/** 请求路径本身的 lstat 信息（用于判断是否为符号链接；不跟随最终组件）。 */
function lstatRequested(root: string, relativePath: string): fs.Stats | null {
  const rootRes = resolveRealRoot(root)
  if (!rootRes.ok) return null
  const rel = normalizePathSeparators(relativePath)
  if (rel === '.' || rel === '') return null
  try {
    return fs.lstatSync(path.join(rootRes.realRoot, ...rel.split('/')))
  } catch {
    return null
  }
}

export interface MovePathOptions {
  /** 目标已存在时是否覆盖（仅普通文件；目录不允许覆盖），默认 false。 */
  overwrite?: boolean
  /** 移动前校验源文件摘要（仅普通文件）。 */
  expectedHash?: string
  allowSpec?: boolean
}

export interface MovePathResult {
  fromRelativePath: string
  relativePath: string
  realPath: string
  kind: 'file' | 'directory' | 'symlink'
}

/** 移动/重命名文件或目录（同一工作区内）。受保护与规格路径默认拒绝。 */
export function movePath(root: string, from: string, to: string, opts: MovePathOptions = {}): MovePathResult {
  const src = requireWorkspacePath(root, from, { intent: 'read' })
  const dst = requireWorkspacePath(root, to, { intent: 'write' })
  if (src.relativePath === '.' || dst.relativePath === '.') {
    throw new WorkspaceError('PATH_FORBIDDEN', '不能移动工作区根目录')
  }
  if (src.relativePath === dst.relativePath) {
    return { fromRelativePath: src.relativePath, relativePath: dst.relativePath, realPath: dst.realPath, kind: src.stat?.isDirectory() ? 'directory' : 'file' }
  }
  if ((isSpecPath(src.relativePath) || isSpecPath(dst.relativePath)) && !opts.allowSpec) {
    throw new WorkspaceError('PATH_FORBIDDEN', `规格文档路径只能由文档发布服务处理：${src.relativePath} → ${dst.relativePath}`)
  }
  const rootRes = resolveRealRoot(root)
  if (!rootRes.ok) throw new WorkspaceError(rootRes.errorCode, rootRes.message)
  const realRoot = rootRes.realRoot
  const srcLstat = lstatRequested(root, src.relativePath)
  const srcIsLink = srcLstat?.isSymbolicLink() ?? false
  const srcAbs = srcIsLink ? path.join(realRoot, ...src.relativePath.split('/')) : src.realPath
  const isDir = !srcIsLink && !!src.stat?.isDirectory()

  if (isDir && (dst.realPath === src.realPath || dst.realPath.startsWith(src.realPath + path.sep))) {
    throw new WorkspaceError('PATH_FORBIDDEN', '不能把目录移动到其自身内部')
  }

  if (!srcIsLink && src.stat?.isFile() && opts.expectedHash !== undefined) {
    const cur = sha256Hex(fs.readFileSync(src.realPath))
    if (cur !== opts.expectedHash) throw new WorkspaceError('STALE_FILE', `源文件内容已被修改，预期摘要不匹配：${src.relativePath}`)
  }

  const dstAbs = dst.relativePath === '.' ? realRoot : path.join(realRoot, ...dst.relativePath.split('/'))
  let dstExists = false
  try {
    fs.lstatSync(dstAbs)
    dstExists = true
  } catch {
    dstExists = false
  }
  if (dstExists) {
    if (isDir) throw new WorkspaceError('STALE_FILE', `目标已存在，不能覆盖目录：${dst.relativePath}`)
    if (!opts.overwrite) throw new WorkspaceError('STALE_FILE', `目标已存在：${dst.relativePath}`)
    const dstStat = fs.lstatSync(dstAbs)
    if (dstStat.isDirectory()) throw new WorkspaceError('STALE_FILE', `目标是目录，不能覆盖：${dst.relativePath}`)
    if (dstStat.isSymbolicLink()) {
      // 覆盖符号链接：删除链接本身，不触碰其目标
      fs.unlinkSync(dstAbs)
    } else {
      fs.unlinkSync(dstAbs)
    }
  }
  const parent = path.dirname(dstAbs)
  fs.mkdirSync(parent, { recursive: true })
  let realParent: string
  try {
    realParent = fs.realpathSync(parent)
  } catch {
    throw new WorkspaceError('PATH_FORBIDDEN', `目标父目录不可访问：${dst.relativePath}`)
  }
  assertInsideRoot(realRoot, realParent, '移动目标')
  const finalDst = path.join(realParent, path.basename(dstAbs))
  assertInsideRoot(realRoot, finalDst, '移动目标')
  try {
    fs.renameSync(srcAbs, finalDst)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EXDEV') {
      // 跨设备降级：复制后删除源（非原子，仅兜底）
      fs.cpSync(srcAbs, finalDst, { recursive: true, dereference: false })
      fs.rmSync(srcAbs, { recursive: true, force: true })
    } else {
      throw new WorkspaceError('INTERNAL', `移动失败：${src.relativePath} → ${dst.relativePath}（${error instanceof Error ? error.message : String(error)}）`)
    }
  }
  return {
    fromRelativePath: src.relativePath,
    relativePath: dst.relativePath,
    realPath: finalDst,
    kind: srcIsLink ? 'symlink' : isDir ? 'directory' : 'file',
  }
}

export interface DeletePathOptions {
  /** 删除目录时必须显式传 true。 */
  recursive?: boolean
  /** 删除前校验文件摘要（仅普通文件）。 */
  expectedHash?: string
  allowSpec?: boolean
}

export interface DeletePathResult {
  relativePath: string
  realPath: string
  kind: 'file' | 'directory' | 'symlink'
}

/**
 * 删除单个明确目标（文件/符号链接）或显式递归删除目录。
 * 目录内若含受保护/敏感/规格路径则拒绝递归删除（`.git`、`.env` 等不会被连带删除）。
 */
export function deletePath(root: string, relativePath: string, opts: DeletePathOptions = {}): DeletePathResult {
  const resolved = requireWorkspacePath(root, relativePath, { intent: 'read' })
  const rel = resolved.relativePath
  if (rel === '.') throw new WorkspaceError('PATH_FORBIDDEN', '不能删除工作区根目录')
  if (isSpecPath(rel) && !opts.allowSpec) {
    throw new WorkspaceError('PATH_FORBIDDEN', `规格文档路径只能由文档发布服务处理：${rel}`)
  }
  const rootRes = resolveRealRoot(root)
  if (!rootRes.ok) throw new WorkspaceError(rootRes.errorCode, rootRes.message)
  const realRoot = rootRes.realRoot
  const lst = lstatRequested(root, rel)
  const isLink = lst?.isSymbolicLink() ?? false
  const abs = isLink ? path.join(realRoot, ...rel.split('/')) : resolved.realPath

  if (isLink) {
    fs.unlinkSync(abs)
    return { relativePath: rel, realPath: abs, kind: 'symlink' }
  }
  if (resolved.stat?.isDirectory()) {
    if (!opts.recursive) {
      throw new WorkspaceError('TOOL_INVALID_ARGS', `删除目录需要显式 recursive=true：${rel}`)
    }
    // 递归删除前检查目录内是否混有受保护/规格路径；此处不过滤忽略目录（node_modules/.git/.se-workflow 等也要检查），
    // 避免 rm -rf 连带删除依赖、Git 内部或平台数据。
    const walk = walkWorktreeFiles(realRoot, { startAbs: resolved.realPath, startRel: rel, ignoreDirs: [] })
    for (const f of walk.files) {
      if (isProtectedPath(f.relativePath)) {
        throw new WorkspaceError('PATH_FORBIDDEN', `目录内含受保护文件（敏感文件/依赖/缓存），拒绝递归删除：${f.relativePath}`)
      }
      if (isSpecPath(f.relativePath) && !opts.allowSpec) {
        throw new WorkspaceError('PATH_FORBIDDEN', `目录内含规格文档，拒绝递归删除：${f.relativePath}`)
      }
    }
    // 目录内若含 .git 直接拒绝（.git 内文件可能为空目录，walk 未必列出）
    if (fs.existsSync(path.join(resolved.realPath, '.git'))) {
      throw new WorkspaceError('PATH_FORBIDDEN', `目录内含 .git，拒绝递归删除：${rel}`)
    }
    fs.rmSync(resolved.realPath, { recursive: true, force: false })
    return { relativePath: rel, realPath: resolved.realPath, kind: 'directory' }
  }
  if (!resolved.stat?.isFile()) {
    throw new WorkspaceError('PATH_FORBIDDEN', `拒绝删除特殊文件：${rel}`)
  }
  if (opts.expectedHash !== undefined) {
    const cur = sha256Hex(fs.readFileSync(resolved.realPath))
    if (cur !== opts.expectedHash) throw new WorkspaceError('STALE_FILE', `文件内容已被修改，预期摘要不匹配：${rel}`)
  }
  fs.unlinkSync(abs)
  return { relativePath: rel, realPath: abs, kind: 'file' }
}

// ── 多文件编辑：预检 + 提交 ──

export interface PatchEditInput {
  path: string
  oldText: string
  newText: string
  expectedHash?: string
}

export interface WriteEditInput {
  path: string
  content: string
  expectedHash?: string
  /** 仅允许新建（目标已存在则 STALE_FILE）。 */
  create?: boolean
}

export type FileEditInput = PatchEditInput | WriteEditInput

export interface EditPreviewOptions {
  allowSpec?: boolean
  /** 按路径覆盖/追加期望摘要（键为工作区相对路径）。 */
  expectedHashes?: Record<string, string>
}

export interface PlannedEdit {
  /** 原始请求路径。 */
  path: string
  relativePath: string
  realPath: string
  action: 'create' | 'update' | 'unchanged'
  /** 写入前摘要；新建为 null。 */
  beforeHash: string | null
  /** 写入后摘要（内容未变时等于 beforeHash）。 */
  afterHash: string
  content: string
  bytes: number
  isNew: boolean
}

export interface EditPreviewError {
  path?: string
  errorCode: ErrorCode
  message: string
}

export type EditPreviewResult = { ok: true; files: PlannedEdit[] } | { ok: false; errors: EditPreviewError[] }

export interface CommitEditsOptions {
  allowSpec?: boolean
}

export interface CommitEditsResult {
  ok: boolean
  completed: string[]
  files: Array<{ path: string; action: PlannedEdit['action']; hash: string; bytes: number }>
  failed?: string
  errorCode?: ErrorCode
  message?: string
}

interface VirtualFile {
  path: string
  relativePath: string
  realPath: string
  originalHash: string | null
  originalContent: string | null
  content: string
  exists: boolean
}

function isPatchEdit(edit: FileEditInput): edit is PatchEditInput {
  return typeof (edit as PatchEditInput).oldText === 'string' && typeof (edit as PatchEditInput).newText === 'string'
}

function toWorkspaceError(error: unknown, pathHint?: string): EditPreviewError {
  if (isWorkspaceError(error)) return { path: pathHint, errorCode: error.code, message: error.message }
  return {
    path: pathHint,
    errorCode: 'INTERNAL',
    message: error instanceof Error ? error.message : String(error),
  }
}

/**
 * 全量预检多文件编辑（不写盘）：
 * - 逐条按顺序在内存中模拟生效（同一文件可多次编辑）；
 * - 校验路径安全、受保护/规格路径、文件存在性、expectedHash、oldText 唯一匹配、create 目标不存在；
 * - 任一失败返回 `{ok:false, errors}`；全部通过返回每个文件的最终内容与前后摘要。
 */
export function previewEdits(root: string, edits: readonly FileEditInput[], opts: EditPreviewOptions = {}): EditPreviewResult {
  const errors: EditPreviewError[] = []
  const virtual = new Map<string, VirtualFile>()
  const order: string[] = []
  const failedPaths = new Set<string>()
  const expectedMap = new Map<string, string>()
  for (const [k, v] of Object.entries(opts.expectedHashes ?? {})) expectedMap.set(normalizePathSeparators(k), v)

  for (const edit of edits) {
    const rawPath = typeof edit.path === 'string' ? edit.path : ''
    let key: string
    try {
      key = normalizePathSeparators(rawPath)
    } catch {
      key = rawPath
    }
    if (failedPaths.has(key)) continue
    try {
      const patch = isPatchEdit(edit)
      // 解析路径（无论读写都先做安全/受保护校验；写入意图允许目标不存在）
      const resolved = requireWorkspacePath(root, rawPath, { intent: patch ? 'write' : edit.create ? 'create' : 'write' })
      const rel = resolved.relativePath
      if (rel === '.') throw new WorkspaceError('PATH_FORBIDDEN', '不能把工作区根目录当作文件编辑')
      if (isSpecPath(rel) && !opts.allowSpec) {
        throw new WorkspaceError('PATH_FORBIDDEN', `规格文档路径只能由文档发布服务写入：${rel}`)
      }
      const expected = expectedMap.get(rel) ?? expectedMap.get(key) ?? edit.expectedHash

      let vf = virtual.get(rel)
      if (!vf) {
        // 首次触碰：读真实文件（若存在）
        let originalContent: string | null = null
        let originalHash: string | null = null
        if (resolved.exists) {
          if (!resolved.stat || !resolved.stat.isFile()) {
            throw new WorkspaceError('TOOL_INVALID_ARGS', `目标不是普通文件：${rel}`)
          }
          const buf = fs.readFileSync(resolved.realPath)
          originalHash = sha256Hex(buf)
          const probe = probeTextBuffer(buf)
          if (!probe.isText || probe.content === null) {
            throw new WorkspaceError('TOOL_INVALID_ARGS', `文件不是可读文本，无法编辑：${rel}`)
          }
          originalContent = probe.content
        }
        vf = {
          path: rawPath,
          relativePath: rel,
          realPath: resolved.realPath,
          originalHash,
          originalContent,
          content: originalContent ?? '',
          exists: resolved.exists,
        }
        virtual.set(rel, vf)
        order.push(rel)
      }

      if (patch) {
        if (edit.oldText === '') throw new WorkspaceError('TOOL_INVALID_ARGS', 'oldText 不能为空')
        if (!vf.exists) throw new WorkspaceError('NOT_FOUND', `要编辑的文件不存在：${rel}`)
        if (expected !== undefined && vf.originalHash !== null && expected !== vf.originalHash) {
          throw new WorkspaceError('STALE_FILE', `文件内容已被修改，预期摘要不匹配：${rel}`)
        }
        const occ = countOccurrences(vf.content, edit.oldText)
        if (occ === 0) throw new WorkspaceError('STALE_FILE', `oldText 未在文件中找到，可能已被外部修改：${rel}`)
        if (occ > 1) throw new WorkspaceError('TOOL_INVALID_ARGS', `oldText 在文件中出现 ${occ} 次，请提供唯一上下文：${rel}`)
        const idx = vf.content.indexOf(edit.oldText)
        vf.content = vf.content.slice(0, idx) + edit.newText + vf.content.slice(idx + edit.oldText.length)
      } else {
        if (typeof edit.content !== 'string') throw new WorkspaceError('TOOL_INVALID_ARGS', 'write 编辑必须提供字符串 content')
        if (edit.create === true && vf.exists) {
          throw new WorkspaceError('STALE_FILE', `目标已存在，预期为新建：${rel}`)
        }
        if (expected !== undefined) {
          if (!vf.exists) throw new WorkspaceError('STALE_FILE', `目标不存在，无法匹配预期摘要：${rel}`)
          if (expected !== vf.originalHash) throw new WorkspaceError('STALE_FILE', `文件内容已被修改，预期摘要不匹配：${rel}`)
        }
        vf.content = edit.content
        vf.exists = true
      }
      vf.path = rawPath
    } catch (error) {
      const err = toWorkspaceError(error, rawPath)
      errors.push(err)
      failedPaths.add(key)
    }
  }

  if (errors.length > 0) return { ok: false, errors }

  const files: PlannedEdit[] = []
  for (const rel of order) {
    const vf = virtual.get(rel)!
    const afterHash = sha256Hex(vf.content)
    let action: PlannedEdit['action']
    if (!vf.exists && vf.originalHash === null && vf.originalContent === null) {
      // 理论上只会出现在 write 新建（exists 置 true）；不会走到这里
      action = 'create'
    } else if (vf.originalHash === null && vf.originalContent === null) {
      action = 'create'
    } else if (vf.originalContent === vf.content) {
      action = 'unchanged'
    } else {
      action = 'update'
    }
    files.push({
      path: vf.path,
      relativePath: vf.relativePath,
      realPath: vf.realPath,
      action,
      beforeHash: vf.originalHash,
      afterHash,
      content: vf.content,
      bytes: Buffer.byteLength(vf.content, 'utf8'),
      isNew: vf.originalHash === null,
    })
  }
  return { ok: true, files }
}

/**
 * 提交预检结果：逐文件原子写，写前再次校验摘要/不存在，防并发修改。
 * 中途失败不回滚已完成文件，返回 `{completed, failed, errorCode}` 供 server 显式处置部分成功。
 */
export function commitEdits(root: string, preview: Extract<EditPreviewResult, { ok: true }>, opts: CommitEditsOptions = {}): CommitEditsResult {
  const completed: string[] = []
  const files: CommitEditsResult['files'] = []
  for (const planned of preview.files) {
    try {
      if (planned.action === 'unchanged') {
        // 净效果未变化时不重写文件，但仍复核当前摘要，避免外部修改被静默吞掉
        if (!planned.isNew && planned.beforeHash !== null) {
          const resolved = requireWorkspacePath(root, planned.relativePath, { intent: 'read' })
          let cur: string | null = null
          try {
            cur = resolved.stat && resolved.stat.isFile() ? sha256Hex(fs.readFileSync(resolved.realPath)) : null
          } catch {
            cur = null
          }
          if (cur !== planned.beforeHash) {
            throw new WorkspaceError('STALE_FILE', `文件在提交前被外部修改：${planned.relativePath}`)
          }
        }
        completed.push(planned.relativePath)
        files.push({ path: planned.relativePath, action: 'unchanged', hash: planned.afterHash, bytes: planned.bytes })
        continue
      }
      const written = atomicWriteFile(root, planned.relativePath, planned.content, {
        expectedHash: planned.isNew ? null : planned.beforeHash,
        allowSpec: opts.allowSpec,
        createParents: true,
      })
      completed.push(written.relativePath)
      files.push({ path: written.relativePath, action: planned.action, hash: written.hash, bytes: written.bytes })
    } catch (error) {
      const err = toWorkspaceError(error, planned.path)
      return {
        ok: false,
        completed,
        files,
        failed: planned.path,
        errorCode: err.errorCode,
        message: err.message,
      }
    }
  }
  return { ok: true, completed, files }
}

/**
 * 多文件编辑总入口：全量预检 → 逐文件原子写。
 * 预检失败不写任何文件；提交中途失败保留已完成路径并返回 failed/errorCode，不静默回滚。
 */
export function applyEdits(
  root: string,
  edits: readonly FileEditInput[],
  opts: EditPreviewOptions = {},
): CommitEditsResult & { errors?: EditPreviewError[] } {
  if (!Array.isArray(edits) || edits.length === 0) {
    return { ok: false, completed: [], files: [], errorCode: 'TOOL_INVALID_ARGS', message: 'edits 不能为空' }
  }
  const preview = previewEdits(root, edits, opts)
  if (!preview.ok) {
    const first = preview.errors[0]
    return {
      ok: false,
      completed: [],
      files: [],
      failed: first?.path,
      errorCode: first?.errorCode ?? 'TOOL_INVALID_ARGS',
      message: first?.message ?? '补丁预检失败',
      errors: preview.errors,
    }
  }
  return commitEdits(root, preview, { allowSpec: opts.allowSpec })
}
