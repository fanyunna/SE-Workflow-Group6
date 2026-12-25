import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { Link, useLocation } from './router.js'
import { Icon, Logo } from '../components/icons.js'
import { Toast } from '../components/Toast.js'
import { useActiveRun, useWorkspaces } from '../transport/queries.js'
import { SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH, useAppStore } from '../transport/store.js'

const NARROW_QUERY = '(max-width: 1050px)'

/**
 * 订阅 ≤1050px 断点：窗口跨断点缩放时及时更新，避免沿用旧的桌面/抽屉语义。
 * jsdom 等无 matchMedia 的环境退化为读取 innerWidth。
 */
function useIsNarrowViewport(): boolean {
  const read = (): boolean => {
    if (typeof window === 'undefined') return false
    if (typeof window.matchMedia === 'function') return window.matchMedia(NARROW_QUERY).matches
    return window.innerWidth <= 1050
  }
  const [narrow, setNarrow] = useState(read)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mql = window.matchMedia(NARROW_QUERY)
    const onChange = (): void => setNarrow(mql.matches)
    onChange()
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }, [])
  return narrow
}

/** 侧栏切换按钮：桌面收起/展开；≤1050px 打开/关闭抽屉。 */
export function SidebarToggle({ className }: { className?: string }) {
  const collapsed = useAppStore((s) => s.sidebarCollapsed)
  const open = useAppStore((s) => s.sidebarOpen)
  const setSidebarCollapsed = useAppStore((s) => s.setSidebarCollapsed)
  const setSidebarOpen = useAppStore((s) => s.setSidebarOpen)
  const narrow = useIsNarrowViewport()
  const expanded = narrow ? open : !collapsed
  return (
    <button
      type="button"
      className={`icon-btn ${className ?? ''}`.trim()}
      aria-label={expanded ? '收起导航侧栏' : '展开导航侧栏'}
      title={expanded ? '收起导航侧栏' : '展开导航侧栏'}
      aria-expanded={expanded}
      onClick={() => {
        if (narrow) setSidebarOpen(!open)
        else setSidebarCollapsed(!collapsed)
      }}
    >
      <Icon name="panel" />
    </button>
  )
}

/**
 * 应用外壳：桌面 218px 可收起侧栏；≤1050px 变为抽屉；主区域滚动由各页面自己管理。
 */
export function AppShell({ children }: { children: ReactNode }) {
  const location = useLocation()
  const collapsed = useAppStore((s) => s.sidebarCollapsed)
  const open = useAppStore((s) => s.sidebarOpen)
  const setSidebarOpen = useAppStore((s) => s.setSidebarOpen)
  const sidebarWidth = useAppStore((s) => s.sidebarWidth)
  const setSidebarWidth = useAppStore((s) => s.setSidebarWidth)
  const activeQuery = useActiveRun()
  const workspacesQuery = useWorkspaces()
  const clearToast = useAppStore((s) => s.clearToast)
  const active = activeQuery.data?.active ?? null
  const workspaces = workspacesQuery.data ?? []
  const path = location.pathname
  const isHome = path === '/'
  const isHistory = path === '/history' || path.startsWith('/history/')
  const isSettings = path === '/settings'
  const isRun = path.startsWith('/runs/')
  const asideRef = useRef<HTMLElement | null>(null)
  const narrow = useIsNarrowViewport()
  const [resizing, setResizing] = useState(false)
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null)

  // 仅桌面展开侧栏时应用用户自定义宽度；收起或窄屏抽屉沿用 CSS 响应式默认。
  const desktopResizable = !narrow && !collapsed
  const appStyle: CSSProperties | undefined =
    desktopResizable && sidebarWidth !== null ? ({ '--left': `${sidebarWidth}px` } as CSSProperties) : undefined

  useEffect(() => {
    if (!resizing) return
    document.body.classList.add('resizing-sidebar')
    return () => document.body.classList.remove('resizing-sidebar')
  }, [resizing])

  const currentSidebarWidth = () => {
    const measured = asideRef.current?.getBoundingClientRect().width ?? 0
    return measured > 0 ? measured : (sidebarWidth ?? 218)
  }
  const onResizeDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    const startWidth = currentSidebarWidth()
    dragRef.current = { startX: event.clientX, startWidth }
    event.currentTarget.setPointerCapture(event.pointerId)
    setResizing(true)
  }
  const onResizeMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag) return
    setSidebarWidth(drag.startWidth + (event.clientX - drag.startX))
  }
  const onResizeEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return
    dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    setResizing(false)
  }
  const onResizeKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const current = currentSidebarWidth()
    const step = event.shiftKey ? 32 : 16
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      setSidebarWidth(current - step)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      setSidebarWidth(current + step)
    } else if (event.key === 'Home') {
      event.preventDefault()
      setSidebarWidth(SIDEBAR_MIN_WIDTH)
    } else if (event.key === 'End') {
      event.preventDefault()
      setSidebarWidth(SIDEBAR_MAX_WIDTH)
    } else if (event.key === 'Enter' || event.key === 'Backspace' || event.key === 'Delete') {
      event.preventDefault()
      setSidebarWidth(null)
    }
  }

  // 切换页面时自动关闭窄屏抽屉，并清理上一页的轻提示（避免只读历史页残留“已批准一次…”等提示）。
  useEffect(() => {
    setSidebarOpen(false)
    clearToast()
  }, [location.pathname, setSidebarOpen, clearToast])

  // 抽屉打开时：聚焦侧栏内首个控件、Esc 关闭、Tab 在抽屉内循环；关闭后焦点归还触发按钮。
  useEffect(() => {
    if (!open) return
    const aside = asideRef.current
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const focusables = (): HTMLElement[] =>
      aside
        ? Array.from(
            aside.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled])'),
          ).filter((el) => getComputedStyle(el).visibility !== 'hidden')
        : []
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setSidebarOpen(false)
        return
      }
      if (event.key !== 'Tab') return
      const items = focusables()
      if (items.length === 0) return
      const first = items[0]!
      const last = items[items.length - 1]!
      const active = document.activeElement
      if (event.shiftKey) {
        if (active === first || !aside?.contains(active)) {
          event.preventDefault()
          last.focus()
        }
      } else if (active === last || !aside?.contains(active)) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    const timer = window.setTimeout(() => focusables()[0]?.focus?.(), 30)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.clearTimeout(timer)
      if (previous && document.contains(previous)) previous.focus?.()
    }
  }, [open, setSidebarOpen])

  return (
    <div
      className={`app ${collapsed ? 'slim' : ''} ${open ? 'open' : ''} ${resizing ? 'resizing' : ''}`.trim()}
      style={appStyle}
    >
      <aside
        className="sidebar"
        aria-label="主导航"
        ref={asideRef}
        onClick={(event) => {
          // 点击当前页面的导航项时路径不变，useEffect 不会触发；这里显式关闭抽屉。
          if (open && (event.target as HTMLElement).closest('a')) setSidebarOpen(false)
        }}
      >
        <div className="brand">
          <Logo />
          <div className="brand-text">
            <b>SE-Workflow</b>
          </div>
          <button type="button" className="icon-btn sidebar-close" onClick={() => setSidebarOpen(false)} aria-label="关闭导航">
            <Icon name="close" />
          </button>
        </div>

        <nav className="side-nav" aria-label="页面导航">
          <Link to="/" className={`sidebtn ${isHome ? 'active' : ''}`.trim()} aria-current={isHome ? 'page' : undefined}>
            <Icon name="home" />
            <span>工作台</span>
          </Link>
          <Link
            to="/history"
            className={`sidebtn ${isHistory ? 'active' : ''}`.trim()}
            aria-current={isHistory ? 'page' : undefined}
          >
            <Icon name="history" />
            <span>运行历史</span>
          </Link>
          <Link
            to="/settings"
            className={`sidebtn ${isSettings ? 'active' : ''}`.trim()}
            aria-current={isSettings ? 'page' : undefined}
          >
            <Icon name="settings" />
            <span>模型与设置</span>
          </Link>
          {active ? (
            <Link
              to={`/runs/${encodeURIComponent(active.runId)}`}
              className={`sidebtn ${isRun ? 'active' : ''}`.trim()}
              aria-current={isRun ? 'page' : undefined}
            >
              <Icon name="play" />
              <span>当前运行</span>
              <span className="side-dot tone-wait" aria-hidden="true" />
            </Link>
          ) : null}
        </nav>

        <div className="sidehead">工作区</div>
        <div className="side-workspaces">
          {workspacesQuery.isPending ? <p className="hint side-hint">加载工作区…</p> : null}
          {workspacesQuery.isError ? <p className="hint side-hint">工作区加载失败</p> : null}
          {!workspacesQuery.isPending && !workspacesQuery.isError && workspaces.length === 0 ? (
            <p className="hint side-hint">尚未绑定工作区</p>
          ) : null}
          {workspaces.map((ws) => (
            <div key={ws.workspaceId} className="side-ws">
              <Link to="/" className="sidebtn ws-btn" title={`${ws.realRoot}（${ws.gitReady ? 'Git 已就绪' : 'Git 未初始化'}）`}>
                <Icon name="folder" />
                <span className="cut">{ws.name}</span>
                {ws.gitReady ? (
                  <span className="tag tone-ok inline-tag">Git</span>
                ) : (
                  <span className="tag tone-wait inline-tag">未初始化</span>
                )}
              </Link>
            </div>
          ))}
        </div>

        <div className="sidefoot">
          <div className="local">
            <span className="side-dot tone-ok" aria-hidden="true" /> 本地单用户 · 仅本机
          </div>
        </div>
      </aside>
      {desktopResizable ? (
        <div
          className="sidebar-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调节侧栏宽度"
          aria-valuemin={SIDEBAR_MIN_WIDTH}
          aria-valuemax={SIDEBAR_MAX_WIDTH}
          aria-valuenow={Math.round(currentSidebarWidth())}
          tabIndex={0}
          title="拖动调节宽度，双击恢复默认；方向键微调"
          onPointerDown={onResizeDown}
          onPointerMove={onResizeMove}
          onPointerUp={onResizeEnd}
          onPointerCancel={onResizeEnd}
          onKeyDown={onResizeKey}
          onDoubleClick={() => setSidebarWidth(null)}
        >
          <span className="sidebar-resizer-grip" aria-hidden="true" />
        </div>
      ) : null}
      {open ? (
        <button type="button" className="sidebar-backdrop" aria-label="关闭导航抽屉" onClick={() => setSidebarOpen(false)} />
      ) : null}
      <main className="main">{children}</main>
      <Toast />
    </div>
  )
}
