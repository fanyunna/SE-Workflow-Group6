import { createContext, useCallback, useContext, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { EmptyState, ErrorBanner, LoadingBlock } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import { Modal } from '../../components/Modal.js'
import { useFilePreview } from '../../transport/queries.js'
import { formatLineRange } from './fileRef.js'
import type { FileRefTarget } from './fileRef.js'

export type FilePreviewMode = 'live' | 'history'

export interface FilePreviewContextValue {
  mode: FilePreviewMode
  runId: string
  openFileRef: (target: FileRefTarget) => void
}

const FilePreviewContext = createContext<FilePreviewContextValue | null>(null)

/** Markdown 通过该 hook 判断是否启用文件引用；页面级 Provider 提供“打开只读预览”的能力。 */
export function useFilePreviewOpener(): FilePreviewContextValue | null {
  return useContext(FilePreviewContext)
}

export interface FilePreviewProviderProps {
  runId: string
  /** live：请求 GET /runs/:r/files/preview；history：不请求当前工作区文件，点击只提示不可用。 */
  mode: FilePreviewMode
  children: ReactNode
}

/**
 * 页面级文件预览 Provider：包裹运行页/历史页内容（含节点详情与底部 Dock）。
 * 历史模式不会调用 /files/preview；点击文件引用只展示“历史回放不读取当前工作区文件”。
 */
export function FilePreviewProvider({ runId, mode, children }: FilePreviewProviderProps) {
  const [target, setTarget] = useState<FileRefTarget | null>(null)
  const openFileRef = useCallback((next: FileRefTarget) => setTarget(next), [])
  const close = useCallback(() => setTarget(null), [])
  const value = useMemo<FilePreviewContextValue>(() => ({ mode, runId, openFileRef }), [mode, runId, openFileRef])
  return (
    <FilePreviewContext.Provider value={value}>
      {children}
      <FilePreviewModal runId={runId} mode={mode} target={target} onClose={close} />
    </FilePreviewContext.Provider>
  )
}

export interface FilePreviewModalProps {
  runId: string
  mode: FilePreviewMode
  target: FileRefTarget | null
  onClose: () => void
}

/** 只读文件预览弹窗：行号、目标行高亮、截断提示、关闭；历史模式仅提示不请求。 */
export function FilePreviewModal({ runId, mode, target, onClose }: FilePreviewModalProps) {
  const open = target !== null
  const live = mode === 'live'
  const query = useFilePreview(runId, target?.path, target?.startLine, target?.endLine, open && live)
  const rangeLabel = target ? formatLineRange(target) : ''
  const title = target ? `文件预览：${target.path}${rangeLabel ? `（${rangeLabel}）` : ''}` : '文件预览'

  if (!target) return null

  const body = !live ? (
    <div className="file-preview-history">
      <div className="warn-box" role="status">
        <b>
          <Icon name="lock" /> 历史回放不读取当前工作区文件
        </b>
        <p>
          历史回放只展示当时记录的事件与产物，不会读取当前工作区文件，避免用现在的磁盘内容冒充历史状态。请回到活动运行页或查看“文件”标签中的当时变更记录。
        </p>
      </div>
      <p className="hint">
        引用目标：<code>{target.path}</code>
        {rangeLabel ? ` · ${rangeLabel}` : ''}
      </p>
    </div>
  ) : query.isPending ? (
    <LoadingBlock label={`正在读取 ${target.path}…`} />
  ) : query.isError ? (
    <ErrorBanner error={query.error} title="文件预览加载失败" onRetry={() => void query.refetch()} />
  ) : query.data ? (
    <FilePreviewBody target={target} data={query.data} />
  ) : (
    <EmptyState compact icon="file" title="没有可预览的内容">
      该文件没有返回内容。
    </EmptyState>
  )

  return (
    <Modal
      open={open}
      title={title}
      onClose={onClose}
      wide
      closeLabel="关闭文件预览"
      footer={
        <button type="button" className="btn" onClick={onClose}>
          关闭
        </button>
      }
    >
      {body}
    </Modal>
  )
}

function FilePreviewBody({
  target,
  data,
}: {
  target: FileRefTarget
  data: {
    path: string
    content: string
    lineCount?: number
    startLine?: number
    endLine?: number
    truncated?: boolean
  }
}) {
  const content = typeof data.content === 'string' ? data.content : ''
  const startLine = data.startLine ?? target.startLine ?? 1
  const endLine = data.endLine
  const lineCount = data.lineCount
  const rawLines = content.split(/\r?\n/)
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '' && content.endsWith('\n')) rawLines.pop()
  const truncated = data.truncated === true
  const targetStart = target.startLine
  const targetEnd = target.endLine ?? target.startLine
  const displayEnd = endLine ?? (rawLines.length > 0 ? startLine + rawLines.length - 1 : startLine)

  return (
    <div className="file-preview" data-file-preview-path={data.path || target.path}>
      <div className="row wrap file-preview-meta">
        <span className="tag tone-muted">
          <Icon name="file" /> {data.path || target.path}
        </span>
        {lineCount != null ? <span className="hint">共 {lineCount} 行</span> : null}
        <span className="hint">
          显示第 {startLine}–{displayEnd} 行
        </span>
        {targetStart != null ? (
          <span className="tag tone-info">
            <Icon name="check" /> 目标 {formatLineRange(target)}
          </span>
        ) : null}
        {truncated ? (
          <span className="tag tone-wait">
            <Icon name="alert" /> 已截断
          </span>
        ) : null}
      </div>
      {truncated ? (
        <p className="hint warn-text" role="status">
          <Icon name="alert" /> 内容较长已被截断，仅显示第 {startLine}–{displayEnd} 行；完整内容请在“文件”标签查看变更差异。
        </p>
      ) : null}
      <div className="file-preview-code" role="region" aria-label={`文件内容 ${data.path || target.path}`}>
        {rawLines.map((line, index) => {
          const lineNo = startLine + index
          const isTarget = targetStart != null && lineNo >= targetStart && lineNo <= (targetEnd ?? targetStart)
          return (
            <div
              key={lineNo}
              className={`file-line ${isTarget ? 'target' : ''}`.trim()}
              data-line={lineNo}
              data-target={isTarget ? 'true' : undefined}
              aria-current={isTarget ? 'true' : undefined}
            >
              <span className="file-line-no" aria-hidden="true">
                {lineNo}
              </span>
              <span className="file-line-text">{line || ' '}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
