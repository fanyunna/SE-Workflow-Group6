import { createContext, useContext, useMemo, useRef } from 'react'
import type { ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import type { Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Icon } from './icons.js'
import { useFilePreviewOpener } from '../features/files/FilePreview.js'
import { parseFileRef } from '../features/files/fileRef.js'
import type { FileRefTarget } from '../features/files/fileRef.js'

/**
 * 只读 Markdown 渲染：react-markdown + remark-gfm；禁用原始 HTML（skipHtml），不执行脚本。
 * 链接仅允许 http(s) 外链新窗口打开；不做危险协议跳转。
 */

export interface HeadingEntry {
  level: number
  text: string
  id: string
}

function reactNodeToText(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(reactNodeToText).join('')
  if (typeof node === 'object' && 'props' in node) {
    const props = (node as { props?: { children?: ReactNode } }).props
    return reactNodeToText(props?.children)
  }
  return ''
}

function slugify(text: string): string {
  const base = text
    .trim()
    .toLowerCase()
    .replace(/[`*_~[\]()#!]/g, '')
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}_-]/gu, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  return base || 'section'
}

/** 与渲染器一致的标题 ID 生成：同一文本第 n 次出现时追加 -n。 */
export function nextHeadingId(counters: Map<string, number>, text: string): string {
  const base = `md-${slugify(text)}`
  const count = counters.get(base) ?? 0
  counters.set(base, count + 1)
  return count === 0 ? base : `${base}-${count}`
}

/** 从 Markdown 正文提取 h1~h3 标题，用于目录定位（忽略围栏代码块）。 */
export function extractHeadings(markdown: string): HeadingEntry[] {
  const headings: HeadingEntry[] = []
  const counters = new Map<string, number>()
  let inFence = false
  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trimEnd()
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const match = /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line)
    if (!match) continue
    const level = match[1]?.length ?? 1
    const text = (match[2] ?? '')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .trim()
    if (!text) continue
    headings.push({ level, text, id: nextHeadingId(counters, text) })
  }
  return headings
}

export interface MarkdownProps {
  content: string
  className?: string
  /** 为 h1~h3 添加稳定 id，供目录定位；普通对话渲染不需要。 */
  headingIds?: boolean
  /**
   * 工作区文件引用回调（相对链接与行内代码中的 `src/foo.ts:12-20`）。
   * 仅在提供回调（或页面级 FilePreviewProvider）时启用；未提供时文件引用保持普通文本/代码。
   */
  onFileRef?: (target: FileRefTarget) => void
}

/** 区分围栏代码块（pre 内）与行内代码，避免把代码块内容误判为文件引用。 */
const InPreContext = createContext(false)

function codeText(children: ReactNode): string {
  return reactNodeToText(children)
}

export function Markdown({ content, className, headingIds = false, onFileRef }: MarkdownProps) {
  const previewContext = useFilePreviewOpener()
  // 通过 ref 读取最新回调，使 components 在内容流式更新时保持稳定：
  // React 按组件类型引用协调元素，稳定的 Code/a 组件可复用 DOM，避免每次增量都重建按钮/代码块。
  const openRef = useRef<((target: FileRefTarget) => void) | undefined>(undefined)
  openRef.current = onFileRef ?? previewContext?.openFileRef
  const countersRef = useRef<Map<string, number>>(new Map())
  countersRef.current = new Map<string, number>()

  const components = useMemo<Components>(() => {
    const heading = (level: 1 | 2 | 3 | 4) =>
      function Heading({ children }: { children?: ReactNode }) {
        const text = reactNodeToText(children)
        const id = headingIds ? nextHeadingId(countersRef.current, text) : undefined
        const headingClass = `md-heading md-h${level}`
        if (level === 1) return <h1 id={id} className={headingClass}>{children}</h1>
        if (level === 2) return <h2 id={id} className={headingClass}>{children}</h2>
        if (level === 3) return <h3 id={id} className={headingClass}>{children}</h3>
        return <h4 id={id} className={headingClass}>{children}</h4>
      }
    return {
      h1: heading(1),
      h2: heading(2),
      h3: heading(3),
      h4: heading(4),
      a: ({ href, children }) => {
        const safe = typeof href === 'string' && /^https?:\/\//i.test(href)
        const openFileRef = openRef.current
        if (!safe && openFileRef && typeof href === 'string') {
          const target = parseFileRef(href)
          if (target) {
            return (
              <button
                type="button"
                className="md-file-link"
                title={`打开只读文件预览：${target.path}`}
                onClick={() => openRef.current?.(target)}
              >
                {children}
              </button>
            )
          }
        }
        return (
          <a href={safe ? href : undefined} target={safe ? '_blank' : undefined} rel={safe ? 'noreferrer noopener' : undefined}>
            {children}
          </a>
        )
      },
      pre: ({ children }) => (
        <pre className="md-pre">
          <InPreContext.Provider value={true}>{children}</InPreContext.Provider>
        </pre>
      ),
      code: function Code({ className: codeClass, children }) {
        const inPre = useContext(InPreContext)
        const openFileRef = openRef.current
        if (!inPre && openFileRef) {
          const target = parseFileRef(codeText(children))
          if (target) {
            return (
              <button
                type="button"
                className="md-file-ref"
                title={`打开只读文件预览：${target.path}`}
                data-file-ref={target.path}
                onClick={() => openRef.current?.(target)}
              >
                <code className={codeClass ? `md-code ${codeClass}` : 'md-code'}>{children}</code>
              </button>
            )
          }
        }
        return <code className={codeClass ? `md-code ${codeClass}` : 'md-code'}>{children}</code>
      },
      table: ({ children }) => (
        <div className="md-table-wrap">
          <table>{children}</table>
        </div>
      ),
    }
  }, [headingIds])

  return (
    <div className={`markdown prose ${className ?? ''}`.trim()}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={components}>
        {content ?? ''}
      </ReactMarkdown>
    </div>
  )
}

export interface MarkdownDocumentProps {
  content: string
  className?: string
  onTocClick?: (id: string) => void
}

/** 只读文档阅读：左侧目录定位 + 完整 Markdown 正文。 */
export function MarkdownDocument({ content, className, onTocClick }: MarkdownDocumentProps) {
  const headings = extractHeadings(content)
  const jump = (id: string) => {
    onTocClick?.(id)
    const el = document.getElementById(id)
    if (el && typeof el.scrollIntoView === 'function') {
      try {
        el.scrollIntoView({ block: 'start', behavior: 'smooth' })
      } catch {
        // jsdom 等环境不支持平滑滚动时忽略
      }
    }
  }
  return (
    <div className={`doc-layout ${className ?? ''}`.trim()}>
      <nav className="doc-toc" aria-label="文档目录">
        <div className="doc-toc-title">
          <Icon name="list" /> 目录
        </div>
        {headings.length === 0 ? (
          <p className="hint">本文没有可定位的标题。</p>
        ) : (
          <ul>
            {headings.map((h) => (
              <li key={h.id} className={`toc-level-${h.level}`}>
                <button type="button" className="toc-link" onClick={() => jump(h.id)}>
                  {h.text}
                </button>
              </li>
            ))}
          </ul>
        )}
      </nav>
      <div className="doc-body">
        <Markdown content={content} headingIds />
      </div>
    </div>
  )
}
