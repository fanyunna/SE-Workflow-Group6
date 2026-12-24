/**
 * 工作区文件引用解析（Markdown 行内代码 / 相对链接 → 只读文件预览目标）。
 *
 * 支持形态：
 * - `src/foo.ts`
 * - `docs/requirements.md:12`
 * - `src/a.ts:12-20`
 * - `./src/a.ts:3` / `[需求](docs/requirements.md)` / `[片段](src/a.ts:12-20)`
 *
 * 仅接受工作区相对路径（含扩展名、无协议/绝对路径/`..` 段）；解析失败返回 null，
 * 调用方保持普通文本/普通代码渲染，不做任何跳转。
 */

export interface FileRefTarget {
  /** 工作区相对路径（去掉 ./ 与行号后缀）。 */
  path: string
  /** 起始行（1-based）；未指定时为 undefined。 */
  startLine?: number
  /** 结束行（1-based，含）；单行时与 startLine 相同。 */
  endLine?: number
  /** 原始引用文本（用于标题/测试）。 */
  raw: string
}

const SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/
const EXT_RE = /\.([A-Za-z][A-Za-z0-9]{0,9})$/
const LINE_SPEC_RE = /^(.*?):(\d+)(?:-(\d+))?$/

function isSafeWorkspacePath(path: string): boolean {
  if (!path || path.length > 500) return false
  if (path.startsWith('/') || path.startsWith('~')) return false
  if (path.includes('\\') || path.includes('://')) return false
  if (path.includes(':') || /\s/.test(path)) return false
  if (/[*?<>|"']/.test(path)) return false
  const segments = path.split('/')
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) return false
  const base = segments[segments.length - 1] ?? ''
  // 路径段需以扩展名结尾（避免把任意单词/版本号/目录当作文件引用）。
  if (!EXT_RE.test(base)) return false
  return true
}

/**
 * 解析文件引用。可传入 Markdown 链接 href（会先去掉锚点 `#...`）或行内代码文本。
 * 返回 null 表示不是可预览的工作区文件引用。
 */
export function parseFileRef(input: string | null | undefined): FileRefTarget | null {
  if (typeof input !== 'string') return null
  let text = input.trim()
  if (!text) return null
  const raw = text
  // 协议链接（http/https/mailto 等）不当作工作区文件。
  if (SCHEME_RE.test(text)) return null
  // 纯锚点不是文件。
  if (text.startsWith('#')) return null
  // 链接可带锚点：docs/requirements.md#section → docs/requirements.md。
  const hashIndex = text.indexOf('#')
  if (hashIndex >= 0) text = text.slice(0, hashIndex)
  try {
    text = decodeURIComponent(text)
  } catch {
    // 非法百分号编码：保留原文继续判断
  }
  while (text.startsWith('./')) text = text.slice(2)
  let startLine: number | undefined
  let endLine: number | undefined
  const lineMatch = LINE_SPEC_RE.exec(text)
  if (lineMatch) {
    text = lineMatch[1] ?? ''
    const start = Number(lineMatch[2])
    const end = lineMatch[3] != null ? Number(lineMatch[3]) : start
    // 带行号后缀但行号非法（0 等）：整体视为非文件引用，避免把 `src/a.ts:0` 误当成 `src/a.ts`。
    if (!(Number.isFinite(start) && start >= 1 && Number.isFinite(end) && end >= 1)) return null
    startLine = Math.floor(start)
    endLine = Math.max(startLine, Math.floor(end))
  }
  if (!isSafeWorkspacePath(text)) return null
  return {
    path: text,
    ...(startLine != null ? { startLine, endLine } : {}),
    raw,
  }
}

/** 行号范围的人类可读标签，例如 `第 12 行` 或 `第 12–20 行`。 */
export function formatLineRange(target: Pick<FileRefTarget, 'startLine' | 'endLine'>): string {
  if (target.startLine == null) return ''
  if (target.endLine != null && target.endLine !== target.startLine) {
    return `第 ${target.startLine}–${target.endLine} 行`
  }
  return `第 ${target.startLine} 行`
}
