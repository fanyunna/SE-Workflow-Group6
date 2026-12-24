import { useState } from 'react'
import { ErrorBanner, LoadingBlock } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import { useDirectoryListing } from '../../transport/queries.js'

export interface DirectoryBrowserProps {
  initialPath?: string
  onPick: (path: string) => void
  onClose: () => void
}

/**
 * 可选的本机目录浏览：GET /directories?path=。
 * 后端未提供该端点或受限时，仍可手动填写路径绑定；不阻塞主流程。
 */
export function DirectoryBrowser({ initialPath = '', onPick, onClose }: DirectoryBrowserProps) {
  const [pathInput, setPathInput] = useState(initialPath.trim())
  const [queryPath, setQueryPath] = useState(initialPath.trim())
  const query = useDirectoryListing(queryPath, queryPath.length > 0)
  const go = (path: string) => {
    setPathInput(path)
    setQueryPath(path)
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
          placeholder="输入目录绝对路径，例如 /home/you/projects"
          onChange={(event) => setPathInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              if (pathInput.trim()) setQueryPath(pathInput.trim())
            }
          }}
        />
        <button
          type="button"
          className="btn sm"
          onClick={() => setQueryPath(pathInput.trim())}
          disabled={!pathInput.trim()}
        >
          <Icon name="folder" />
          <span>打开目录</span>
        </button>
      </div>
      {queryPath && query.isPending ? <LoadingBlock label="读取目录…" /> : null}
      {query.isError ? (
        <>
          <ErrorBanner error={query.error} title="目录读取失败" onRetry={() => void query.refetch()} compact />
          <div className="row wrap dir-actions">
            <button type="button" className="btn sm" onClick={onClose}>
              关闭浏览
            </button>
          </div>
        </>
      ) : null}
      {query.isSuccess ? (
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
