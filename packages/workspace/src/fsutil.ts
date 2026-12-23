import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { isIgnoredPath, DEFAULT_IGNORE_DIRS } from './path.js'

/**
 * 内部文件系统工具：hash、文本探测、工作树遍历。不属于对外业务 API（但 hash 函数一并导出）。
 */

/** sha256 十六进制摘要（字符串按 UTF-8）。 */
export function sha256Hex(data: string | Uint8Array): string {
  return crypto.createHash('sha256').update(data).digest('hex')
}

/** 流式计算文件 sha256，避免把大二进制整个读入内存。 */
export async function sha256File(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha256')
  await new Promise<void>((resolve, reject) => {
    const stream = fs.createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve())
  })
  return hash.digest('hex')
}

/** 判断 buffer 是否为可审查文本（无 NUL 且 UTF-8 可解码）。 */
export function probeTextBuffer(buf: Uint8Array): { isText: boolean; content: string | null; reason?: 'binary' } {
  if (buf.length === 0) return { isText: true, content: '' }
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0) return { isText: false, content: null, reason: 'binary' }
  }
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true })
    const content = decoder.decode(buf)
    return { isText: true, content }
  } catch {
    return { isText: false, content: null, reason: 'binary' }
  }
}

/** 工作树中的一条文件/符号链接记录（相对 realRoot 的 POSIX 路径）。 */
export interface WalkedFile {
  relativePath: string
  absolutePath: string
  kind: 'file' | 'symlink'
  size: number
  /** 权限位（lstat.mode & 0o7777）。 */
  mode: number
  mtimeMs: number
}

export interface WalkResult {
  files: WalkedFile[]
  /** 不可读目录等错误（不会中断遍历，供 scan complete 判定）。 */
  errors: Array<{ path: string; message: string }>
}

export interface WalkWorktreeOptions {
  /** 覆盖默认忽略目录；未提供时用 DEFAULT_IGNORE_DIRS。 */
  ignoreDirs?: readonly string[]
  /** 追加忽略目录。 */
  extraIgnoreDirs?: readonly string[]
  /** 起始目录的真实绝对路径（默认 realRoot）。 */
  startAbs?: string
  /** 起始目录相对 realRoot 的 POSIX 路径（默认 `.`）。 */
  startRel?: string
}

function joinRel(prefix: string, rel: string): string {
  if (prefix === '' || prefix === '.') return rel
  return `${prefix}/${rel}`
}

/**
 * 递归遍历工作树文件（不跟随符号链接、跳过特殊文件、跳过被忽略目录/缓存文件、跳过 `.git`）。
 * 敏感文件由调用方决定是否过滤（基线记录元数据，glob/grep 跳过）。
 */
export function walkWorktreeFiles(realRoot: string, opts: WalkWorktreeOptions = {}): WalkResult {
  const ignoreDirs = [...(opts.ignoreDirs ?? DEFAULT_IGNORE_DIRS), ...(opts.extraIgnoreDirs ?? [])]
  const files: WalkedFile[] = []
  const errors: Array<{ path: string; message: string }> = []
  const startAbs = opts.startAbs ?? realRoot
  const startRel = opts.startRel && opts.startRel !== '.' ? opts.startRel : ''

  const walk = (dirAbs: string, relPrefix: string): void => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true })
    } catch (error) {
      const rel = relPrefix === '' ? '.' : relPrefix
      errors.push({ path: rel, message: error instanceof Error ? error.message : String(error) })
      return
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const rel = joinRel(relPrefix, entry.name)
      if (isIgnoredPath(rel, ignoreDirs)) continue
      const abs = path.join(dirAbs, entry.name)
      if (entry.isDirectory()) {
        walk(abs, rel)
        continue
      }
      if (entry.isSymbolicLink()) {
        try {
          const st = fs.lstatSync(abs)
          files.push({
            relativePath: rel,
            absolutePath: abs,
            kind: 'symlink',
            size: st.size,
            mode: st.mode & 0o7777,
            mtimeMs: st.mtimeMs,
          })
        } catch (error) {
          errors.push({ path: rel, message: error instanceof Error ? error.message : String(error) })
        }
        continue
      }
      if (entry.isFile()) {
        try {
          const st = fs.lstatSync(abs)
          files.push({
            relativePath: rel,
            absolutePath: abs,
            kind: 'file',
            size: st.size,
            mode: st.mode & 0o7777,
            mtimeMs: st.mtimeMs,
          })
        } catch (error) {
          errors.push({ path: rel, message: error instanceof Error ? error.message : String(error) })
        }
      }
      // 其它类型（socket/FIFO/设备）直接跳过
    }
  }

  walk(startAbs, startRel)
  files.sort((a, b) => (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0))
  return { files, errors }
}

/** 把字节数切成 JSON 友好的文本（不导出业务含义）。 */
export function byteLengthOf(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}
