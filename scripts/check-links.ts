#!/usr/bin/env tsx
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 活动文档相对链接与锚点检查（`pnpm docs:links`；`docs:check` 复用同一逻辑）。
 *
 * 扫描范围（相对仓库根，`--root <dir>` 可换根）：
 * - 根 `README.md`、`CONTRIBUTING.md`、`SECURITY.md`、`task.md`、`AGENTS.md`
 * - `docs/**`（**排除 `docs/archive/**`**；`docs/reference/generated/**` 的生成文件一并检查）
 * - `.agents/notes/{proposed,implemented,rejected}/**`（Agent Notes 活跃笔记；**排除 `archived/`** 冻结归档）
 * - `.agents/skills/**`（随仓库交付的技能说明与 `PROVENANCE.md`；行内代码/代码块中的示例链接不检查）
 * - `apps/<app>/README.md`、`packages/<pkg>/README.md`（任意层级 README，排除 node_modules/dist）
 * - `examples/<dir>/*.md`、`legacy/README.md`（若存在）
 * 不扫描 `legacy/**` 其他旧文档、`docs/archive/**`、`.agents/notes/archived/**`、`CHANGELOG.md`
 * （历史长文，见文档系统说明）。
 *
 * 解析：
 * - 行内链接 `[text](target)`、图片 `![alt](target)`；引用式链接定义 `[label]: target`（按定义行校验目标）。
 * - 忽略 fenced code block（``` / ~~~）与行内代码；忽略 `http(s)://`、`mailto:`、`tel:`、`data:`、`//` 与纯锚点 `#...`。
 * - 相对目标相对“当前文件所在目录”解析；目标可带 `?query` 与 `#anchor`；百分号编码会解码。
 * - 锚点仅对 `.md` 目标校验：目标文件的标题 slug 或显式 `{#id}` / HTML `id`/`name` 属性。
 *
 * slug 规则（与 GitHub 风格对齐，中文保留）：
 *   1. 取标题文本，去掉行内代码/强调标记/链接语法/HTML 标签与 `{#id}`；
 *   2. 转小写；
 *   3. 仅保留 Unicode 字母、数字、组合标记、下划线、连字符与空白（标点、emoji、符号删除）；
 *   4. 连续空白替换为 `-`；
 *   5. 同名标题按出现序号追加 `-1`、`-2`…（首个不加后缀）。
 *   另：标题尾部 `{#custom-id}` 或 HTML `id="..."`/`name="..."` 作为显式锚点直接可用。
 */

export interface LinkIssue {
  /** 相对 root 的 POSIX 文件路径。 */
  file: string
  line: number
  /** 原始链接目标（未解析）。 */
  target: string
  kind: 'missing-file' | 'missing-anchor' | 'outside-root'
  message: string
  hint: string
}

export interface LinkCheckOptions {
  root?: string
  /** 仅检查指定文件（相对 root 的 POSIX 路径）；默认扫描活动文档集合。 */
  files?: string[]
}

export interface LinkCheckResult {
  root: string
  filesChecked: number
  linksChecked: number
  issues: LinkIssue[]
  files: string[]
}

const ACTIVE_ROOT_FILES = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'task.md', 'AGENTS.md']
const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage', '.git', '.pnpm-store', '.pnpm-cache', '.npmcache'])
const EXTERNAL_PREFIXES = ['http://', 'https://', 'mailto:', 'tel:', 'data:', '//', 'javascript:']

function toPosix(p: string): string {
  return p.split(sep).join('/')
}

function walkMarkdown(dir: string, root: string, out: string[], opts: { exclude?: (rel: string) => boolean } = {}): void {
  if (!existsSync(dir)) return
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return
  }
  entries.sort()
  for (const name of entries) {
    if (SKIP_DIRS.has(name) || name.startsWith('.tmp-')) continue
    const abs = join(dir, name)
    let st
    try {
      st = statSync(abs)
    } catch {
      continue
    }
    const rel = toPosix(relative(root, abs))
    if (st.isDirectory()) {
      if (opts.exclude?.(`${rel}/`)) continue
      walkMarkdown(abs, root, out, opts)
    } else if (st.isFile() && name.endsWith('.md')) {
      if (opts.exclude?.(rel)) continue
      out.push(rel)
    }
  }
}

function walkReadmes(dir: string, root: string, out: string[]): void {
  if (!existsSync(dir)) return
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return
  }
  entries.sort()
  for (const name of entries) {
    if (SKIP_DIRS.has(name) || name.startsWith('.tmp-')) continue
    const abs = join(dir, name)
    let st
    try {
      st = statSync(abs)
    } catch {
      continue
    }
    if (st.isDirectory()) walkReadmes(abs, root, out)
    else if (st.isFile() && name === 'README.md') out.push(toPosix(relative(root, abs)))
  }
}

/** 收集活动文档集合（相对 root 的 POSIX 路径，已排序）。 */
export function collectActiveDocFiles(root: string): string[] {
  const out = new Set<string>()
  for (const name of ACTIVE_ROOT_FILES) if (existsSync(join(root, name))) out.add(name)
  const docsFiles: string[] = []
  walkMarkdown(join(root, 'docs'), root, docsFiles, { exclude: (rel) => rel === 'docs/archive/' || rel.startsWith('docs/archive/') })
  for (const f of docsFiles) out.add(f)
  const appFiles: string[] = []
  walkReadmes(join(root, 'apps'), root, appFiles)
  for (const f of appFiles) out.add(f)
  const packageFiles: string[] = []
  walkReadmes(join(root, 'packages'), root, packageFiles)
  for (const f of packageFiles) out.add(f)
  const exampleFiles: string[] = []
  walkMarkdown(join(root, 'examples'), root, exampleFiles)
  for (const f of exampleFiles) out.add(f)
  const noteFiles: string[] = []
  const notesRoot = join(root, '.agents/notes')
  walkMarkdown(notesRoot, root, noteFiles, {
    exclude: (rel) => rel === '.agents/notes/archived/' || rel.startsWith('.agents/notes/archived/'),
  })
  for (const f of noteFiles) out.add(f)
  // 技能目录随仓库交付：SKILL/references 的示例链接位于行内代码中，会被 extractLinks 忽略；
  // PROVENANCE 与模板中的真实链接同样受检查。上游副本保持原样，不静默改写。
  const skillFiles: string[] = []
  walkMarkdown(join(root, '.agents/skills'), root, skillFiles)
  for (const f of skillFiles) out.add(f)
  if (existsSync(join(root, 'legacy/README.md'))) out.add('legacy/README.md')
  return [...out].sort()
}

// ─────────────────────────────────────────────────────────────────────────────
// 标题 slug 与锚点
// ─────────────────────────────────────────────────────────────────────────────

/** 计算标题 slug（中文保留；去标点；小写；空白 → `-`）。见文件头规则说明。 */
export function githubSlug(text: string): string {
  let t = text.trim()
  t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
  t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  t = t.replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
  t = t.replace(/`([^`]*)`/g, '$1')
  t = t.replace(/<[^>]*>/g, '')
  t = t.replace(/[*_~]+/g, '')
  t = t.toLowerCase()
  t = t.replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
  t = t.replace(/\s+/g, '-')
  return t
}

/** 收集 Markdown 标题 slug、显式 `{#id}` 与 HTML `id`/`name` 锚点（忽略 fenced code block）。 */
export function collectAnchors(markdown: string): Set<string> {
  const anchors = new Set<string>()
  const slugCount = new Map<string, number>()
  const lines = markdown.split(/\r?\n/)
  let fence: string | null = null
  const addSlug = (raw: string): void => {
    const existing = slugCount.get(raw) ?? 0
    slugCount.set(raw, existing + 1)
    anchors.add(existing === 0 ? raw : `${raw}-${existing}`)
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
    if (fenceMatch) {
      const marker = fenceMatch[1]![0]!
      if (fence === null) fence = marker
      else if (fence === marker) fence = null
      continue
    }
    if (fence !== null) continue

    // HTML id / name 属性（任意标签）
    const htmlRe = /\b(?:id|name)\s*=\s*["']([^"']+)["']/gi
    let hm: RegExpExecArray | null
    while ((hm = htmlRe.exec(line)) !== null) {
      if (hm[1]) anchors.add(hm[1])
    }

    const atx = /^\s{0,3}(#{1,6})\s+(.*?)\s*$/.exec(line)
    if (atx) {
      let text = atx[2]!.replace(/\s+#+\s*$/, '')
      const explicit = /\s*\{#([\w.:-]+)\}\s*$/.exec(text)
      if (explicit) {
        anchors.add(explicit[1]!)
        text = text.slice(0, explicit.index)
      } else {
        addSlug(githubSlug(text))
      }
      continue
    }
    // Setext 标题（下一行 === 或 --- 且当前行非空）
    if (i + 1 < lines.length && line.trim().length > 0 && !/^\s*[-*+]\s+/.test(line) && !/^\s*\|/.test(line)) {
      const next = lines[i + 1]!
      if (/^\s{0,3}=+\s*$/.test(next) || /^\s{0,3}-{2,}\s*$/.test(next)) {
        let text = line.trim()
        const explicit = /\s*\{#([\w.:-]+)\}\s*$/.exec(text)
        if (explicit) {
          anchors.add(explicit[1]!)
          text = text.slice(0, explicit.index)
        } else {
          addSlug(githubSlug(text))
        }
        i++
      }
    }
  }
  return anchors
}

// ─────────────────────────────────────────────────────────────────────────────
// Markdown 链接提取
// ─────────────────────────────────────────────────────────────────────────────

export interface RawLink {
  line: number
  target: string
  kind: 'inline' | 'refdef'
}

/** 把行内代码 span 替换为等长空白，保留列位置，避免误把代码里的 `[x](y)` 当链接。 */
function blankInlineCode(line: string): string {
  let out = ''
  let i = 0
  while (i < line.length) {
    if (line[i] === '`') {
      let run = 0
      while (line[i + run] === '`') run++
      const marker = '`'.repeat(run)
      const close = line.indexOf(marker, i + run)
      if (close >= 0) {
        out += ' '.repeat(close + run - i)
        i = close + run
        continue
      }
      out += line.slice(i, i + run)
      i += run
      continue
    }
    out += line[i]
    i++
  }
  return out
}

/** 找到与 `(` 配对的 `)`，允许 URL/标题中的括号嵌套。返回闭括号下标；不配对时返回 -1。 */
function findCloseParen(line: string, open: number): number {
  let depth = 0
  let inAngle = false
  for (let i = open; i < line.length; i++) {
    const ch = line[i]!
    if (inAngle) {
      if (ch === '>') inAngle = false
      continue
    }
    if (ch === '<') {
      inAngle = true
      continue
    }
    if (ch === '\\') {
      i++
      continue
    }
    if (ch === '(') depth++
    else if (ch === ')') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

/** 解析目标字符串：去掉 `<...>`、标题部分与首尾空白。 */
function parseLinkTarget(raw: string): string {
  let t = raw.trim()
  if (t.startsWith('<')) {
    const end = t.indexOf('>')
    if (end > 0) return t.slice(1, end).trim()
  }
  // 目标与可选标题之间以空白分隔；允许 URL 内无空格
  const m = /^(\S+)(?:\s+.*)?$/.exec(t)
  return m ? m[1]! : t
}

/** 提取一行内的链接目标（行内 `[x](target)` / `![x](target)` 与引用式定义 `[label]: target`）。 */
export function extractLinksFromLine(line: string): Array<{ target: string; kind: 'inline' | 'refdef' }> {
  const out: Array<{ target: string; kind: 'inline' | 'refdef' }> = []
  // 引用式定义
  const ref = /^\s{0,3}\[([^\]]+)\]:\s*(.+?)\s*$/.exec(line)
  if (ref) {
    const target = parseLinkTarget(ref[2]!)
    if (target) out.push({ target, kind: 'refdef' })
    return out
  }
  const masked = blankInlineCode(line)
  let idx = 0
  for (;;) {
    const marker = masked.indexOf('](', idx)
    if (marker < 0) break
    const open = marker + 1
    const close = findCloseParen(masked, open)
    if (close < 0) {
      idx = marker + 2
      continue
    }
    // 需存在前置 `[`（链接文本或图片 alt）
    const textStart = masked.lastIndexOf('[', marker)
    if (textStart < 0) {
      idx = close + 1
      continue
    }
    const raw = line.slice(open + 1, close)
    const target = parseLinkTarget(raw)
    if (target) out.push({ target, kind: 'inline' })
    idx = close + 1
  }
  return out
}

/** 提取整个 Markdown 文本中的相对链接（忽略代码块与外部/纯锚点链接）。 */
export function extractLinks(markdown: string): RawLink[] {
  const links: RawLink[] = []
  const lines = markdown.split(/\r?\n/)
  let fence: string | null = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
    if (fenceMatch) {
      const marker = fenceMatch[1]![0]!
      if (fence === null) fence = marker
      else if (fence === marker) fence = null
      continue
    }
    if (fence !== null) continue
    for (const found of extractLinksFromLine(line)) {
      const target = found.target
      if (!target) continue
      if (target.startsWith('#')) continue
      if (EXTERNAL_PREFIXES.some((p) => target.toLowerCase().startsWith(p))) continue
      if (target.startsWith('?')) continue
      links.push({ line: i + 1, target, kind: found.kind })
    }
  }
  return links
}

function splitTarget(target: string): { pathPart: string; anchor?: string } {
  const hash = target.indexOf('#')
  const beforeHash = hash >= 0 ? target.slice(0, hash) : target
  const anchor = hash >= 0 ? target.slice(hash + 1) : undefined
  const q = beforeHash.indexOf('?')
  const pathPart = q >= 0 ? beforeHash.slice(0, q) : beforeHash
  return { pathPart, anchor: anchor !== undefined && anchor.length > 0 ? anchor : undefined }
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function isMarkdown(path: string): boolean {
  return /\.md$/i.test(path)
}

/**
 * 将某个相对链接目标（来自 `fromRel` 文件）解析为相对 root 的 POSIX 路径；无法解析/越界返回 null。
 * 供 docs-check 的索引覆盖检查复用同一套解析规则（去 query/锚点、URL 解码、相对当前文件目录）。
 */
export function resolveLinkTarget(root: string, fromRel: string, target: string): string | null {
  const { pathPart } = splitTarget(target)
  if (!pathPart) return null
  const abs = resolve(dirname(join(root, fromRel)), safeDecode(pathPart))
  const rel = toPosix(relative(resolve(root), abs))
  if (rel === '' || rel.startsWith('..') || rel.startsWith('/')) return null
  return rel
}

/**
 * 检查活动文档的相对链接与锚点。
 * 所有解析以 `root` 为仓库根；`files` 可限定检查子集。
 */
export function checkLinks(options: LinkCheckOptions = {}): LinkCheckResult {
  const root = resolve(options.root ?? process.cwd())
  const files = (options.files ?? collectActiveDocFiles(root)).map((f) => toPosix(f)).sort()
  const issues: LinkIssue[] = []
  const anchorCache = new Map<string, Set<string>>()
  let linksChecked = 0

  const anchorsOf = (abs: string): Set<string> => {
    const cached = anchorCache.get(abs)
    if (cached) return cached
    let md = ''
    try {
      md = readFileSync(abs, 'utf8')
    } catch {
      md = ''
    }
    const set = collectAnchors(md)
    anchorCache.set(abs, set)
    return set
  }

  for (const file of files) {
    const abs = join(root, file)
    if (!existsSync(abs)) continue
    let content: string
    try {
      content = readFileSync(abs, 'utf8')
    } catch {
      continue
    }
    for (const link of extractLinks(content)) {
      linksChecked++
      const { pathPart, anchor } = splitTarget(link.target)
      if (pathPart.length === 0) continue
      const decodedPath = safeDecode(pathPart)
      const targetAbs = resolve(dirname(abs), decodedPath)
      const rel = toPosix(relative(root, targetAbs))
      if (rel.startsWith('..') || rel.startsWith('/')) {
        issues.push({
          file,
          line: link.line,
          target: link.target,
          kind: 'outside-root',
          message: `相对链接越出仓库根：${link.target} → ${rel}`,
          hint: '链接目标必须位于仓库内且存在于仓库根下',
        })
        continue
      }
      if (!existsSync(targetAbs)) {
        issues.push({
          file,
          line: link.line,
          target: link.target,
          kind: 'missing-file',
          message: `目标文件不存在：${link.target}（解析为 ${rel}）`,
          hint: '修正相对路径，或删除失效链接；新增页面后同步更新索引',
        })
        continue
      }
      if (!anchor) continue
      let st
      try {
        st = statSync(targetAbs)
      } catch {
        continue
      }
      if (!st.isFile() || !isMarkdown(rel)) continue
      const decodedAnchor = safeDecode(anchor)
      const anchors = anchorsOf(targetAbs)
      if (!anchors.has(decodedAnchor) && !anchors.has(anchor)) {
        issues.push({
          file,
          line: link.line,
          target: link.target,
          kind: 'missing-anchor',
          message: `锚点不存在：${link.target} → #${decodedAnchor}（目标 ${rel} 中无对应标题 slug 或显式 id）`,
          hint: '检查标题文字或显式 `{#id}`；slug 规则见 scripts/check-links.ts 文件头（中文保留、去标点转小写、空白→-）',
        })
      }
    }
  }

  issues.sort((a, b) => (a.file !== b.file ? (a.file < b.file ? -1 : 1) : a.line - b.line))
  return { root, filesChecked: files.length, linksChecked, issues, files }
}

export function formatLinkResult(result: LinkCheckResult): string {
  const lines: string[] = []
  for (const issue of result.issues) {
    lines.push(`✗ ${issue.file}:${issue.line} → ${issue.target}`)
    lines.push(`  ${issue.message}`)
    lines.push(`  修复提示：${issue.hint}`)
  }
  lines.push(`检查了 ${result.filesChecked} 个文件、${result.linksChecked} 个相对链接，错误数 ${result.issues.length}`)
  if (result.issues.length === 0) lines.push('✓ 活动文档相对链接与锚点检查通过')
  return lines.join('\n')
}

function parseArgs(argv: string[]): { root?: string; help: boolean } {
  let root: string | undefined
  let help = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--help' || arg === '-h') help = true
    else if (arg === '--root') root = argv[++i]
    else if (arg.startsWith('--root=')) root = arg.slice('--root='.length)
  }
  return { root, help }
}

const USAGE = `用法：tsx scripts/check-links.ts [--root <dir>]

检查活动文档（根 README/CONTRIBUTING/SECURITY/task.md/AGENTS.md、docs/ 非 archive、
.agents/notes 非 archived、.agents/skills/**、apps 与 packages 的 README、
examples/**/*.md、legacy/README.md）的相对链接与锚点；
忽略代码块、外部 URL 与纯锚点。
--root 指定检查根目录（测试夹具），默认当前工作目录。`

function main(): void {
  const { root, help } = parseArgs(process.argv.slice(2))
  if (help) {
    console.log(USAGE)
    return
  }
  const result = checkLinks({ root })
  console.log(formatLinkResult(result))
  if (result.issues.length > 0) process.exitCode = 1
}

const isDirectRun = (() => {
  try {
    return process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
})()

if (isDirectRun) main()
