import { useState } from 'react'
import { normalizeWorkspaceInput, type PickDirectoryRequest } from '@se-workflow/contracts'
import type { usePickDirectory } from '../../transport/mutations.js'
import { ErrorBanner, LoadingBlock } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import { useDirectoryListing } from '../../transport/queries.js'

export interface DirectoryBrowserProps {
  initialPath?: string
  picker: ReturnType<typeof usePickDirectory>
  busy: boolean
  onPick: (path: string) => void
  onClose: () => void
}

export function DirectoryBrowser({ initialPath = '', picker, busy, onPick, onClose }: DirectoryBrowserProps) {
  const [pathInput, setPathInput] = useState(normalizeWorkspaceInput(initialPath))
  const [queryPath, setQueryPath] = useState(pathInput)
  const query = useDirectoryListing(queryPath, queryPath.length > 0)
  const pick = (mode: PickDirectoryRequest['mode']) => {
    if (busy) return
    picker.mutate(mode, {
      onSuccess: ({ path }) => {
        if (path) onPick(path)
      },
    })
  }
  const go = (path: string) => {
    picker.reset()
    setPathInput(path)
    if (path === queryPath) void query.refetch()
    else setQueryPath(path)
  }
  const openDirectory = () => {
    const path = normalizeWorkspaceInput(pathInput)
    if (path) go(path)
    else pick('directory')
  }

  return (
    <div className="dir-browser" aria-label="本机目录浏览">
      <div className="row wrap dir-bar">
        <label htmlFor="dir-path" className="sr-only">
          目录绝对路径
        </label>
        <input
          id="dir-path"
          type="text"
          value={pathInput}
          disabled={busy}
          placeholder="留空打开系统窗口，或输入目录路径"
          onChange={(event) => setPathInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              if (!event.nativeEvent.isComposing) openDirectory()
            }
          }}
        />
        <button
          type="button"
          className="btn sm"
          onClick={openDirectory}
          disabled={busy}
        >
          <Icon name="folder" />
          <span>打开目录</span>
        </button>
        <button type="button" className="btn sm" disabled={busy} onClick={() => pick('file')}>
          <Icon name="file" />
          <span>选择文件</span>
        </button>
      </div>
      <small className="hint">选择文件会填入它所在的文件夹。</small>
      {picker.isPending ? <LoadingBlock label="请在系统窗口中选择或取消…" /> : null}
      {picker.isError ? <ErrorBanner error={picker.error} title="系统选择失败" compact /> : null}
      {queryPath && query.isPending ? <LoadingBlock label="读取目录…" /> : null}
      {!busy && query.isError ? (
        <>
          <ErrorBanner error={query.error} title="目录读取失败" onRetry={() => void query.refetch()} compact />
          <div className="row wrap dir-actions">
            <button type="button" className="btn sm" onClick={onClose}>
              关闭浏览
            </button>
          </div>
        </>
      ) : null}
      {!busy && query.isSuccess ? (
        <div className="dir-body">
          <div className="row between wrap dir-head">
            <button
              type="button"
              className="btn text sm"
              onClick={() => query.data.parent && go(query.data.parent)}
              disabled={!query.data.parent}
            >
              <Icon name="left" />
              <span>上一级</span>
            </button>
            <code className="dir-current" title={query.data.path}>
              {query.data.path}
            </code>
          </div>
          {query.data.restricted ? (
            <p className="hint">
              <Icon name="lock" /> 该目录受限，仅显示允许访问的条目。
            </p>
          ) : null}
          {query.data.entries.length === 0 ? (
            <p className="hint">此目录没有可显示的条目。可以选择当前目录或返回上一级。</p>
          ) : (
            <ul className="dir-list" aria-label="目录内容">
              {query.data.entries.map((entry) => (
                <li key={entry.path}>
                  {entry.kind === 'directory' ? (
                    <button type="button" className="dir-item" onClick={() => go(entry.path)} title={entry.path}>
                      <Icon name="folder" />
                      <span className="cut">{entry.name}</span>
                      {entry.isGitRepo ? (
                        <span className="tag tone-ok inline-tag">
                          <Icon name="check" /> Git 仓库
                        </span>
                      ) : null}
                    </button>
                  ) : (
                    <span className="dir-item" title={entry.name}>
                      <Icon name="file" />
                      <span className="cut">{entry.name}</span>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          <div className="row wrap dir-actions">
            <button type="button" className="btn primary sm" onClick={() => onPick(query.data.path)}>
              <Icon name="check" />
              <span>选择当前目录</span>
            </button>
            <button type="button" className="btn sm" onClick={onClose}>
              关闭浏览
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
