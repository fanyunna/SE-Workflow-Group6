import { useEffect } from 'react'
import type { ReactNode } from 'react'
import { Link, useLocation } from './router.js'
import { Icon, Logo } from '../components/icons.js'
import { Toast } from '../components/Toast.js'
import { useActiveRun, useWorkspaces } from '../transport/queries.js'
import { useAppStore } from '../transport/store.js'

/** 侧栏切换按钮：桌面收起/展开；≤1050px 打开/关闭抽屉。 */
export function SidebarToggle({ className }: { className?: string }) {
  const collapsed = useAppStore((s) => s.sidebarCollapsed)
  const open = useAppStore((s) => s.sidebarOpen)
  const setSidebarCollapsed = useAppStore((s) => s.setSidebarCollapsed)
  const setSidebarOpen = useAppStore((s) => s.setSidebarOpen)
  const narrow = typeof window !== 'undefined' && window.innerWidth <= 1050
  const expanded = narrow ? open : !collapsed
  return (
    <button
      type="button"
      className={`icon-btn ${className ?? ''}`.trim()}
      aria-label={expanded ? '收起导航侧栏' : '展开导航侧栏'}
      title={expanded ? '收起导航侧栏' : '展开导航侧栏'}
      aria-expanded={expanded}
      onClick={() => {
        if (typeof window !== 'undefined' && window.innerWidth <= 1050) setSidebarOpen(!open)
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
  const activeQuery = useActiveRun()
  const workspacesQuery = useWorkspaces()
  const active = activeQuery.data?.active ?? null
  const workspaces = workspacesQuery.data ?? []
  const path = location.pathname
  const isHome = path === '/'
  const isHistory = path === '/history' || path.startsWith('/history/')
  const isSettings = path === '/settings'
  const isRun = path.startsWith('/runs/')

  // 切换页面时自动关闭窄屏抽屉。
  useEffect(() => {
    setSidebarOpen(false)
  }, [location.pathname, setSidebarOpen])

  return (
    <div className={`app ${collapsed ? 'slim' : ''} ${open ? 'open' : ''}`.trim()}>
      <aside className="sidebar" aria-label="主导航">
        <div className="brand">
          <Logo />
          <div className="brand-text">
            <b>序流</b>
            <small>SE Workflow</small>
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
              {active && active.workspaceId === ws.workspaceId ? (
                <Link
                  to={`/runs/${encodeURIComponent(active.runId)}`}
                  className={`sidebtn child ${isRun ? 'active' : ''}`.trim()}
                  aria-current={isRun ? 'page' : undefined}
                  title={active.title}
                >
                  <span className="side-dot tone-wait" aria-hidden="true" />
                  <span className="cut">{active.title}</span>
                </Link>
              ) : null}
            </div>
          ))}
        </div>

        <div className="sidefoot">
          <div className="local">
            <span className="side-dot tone-ok" aria-hidden="true" /> 本地服务 · 单用户 · 仅本机
          </div>
          <div className="local">
            <Icon name="shield" /> 审批与命令只在本机处理
          </div>
        </div>
      </aside>
      {open ? (
        <button type="button" className="sidebar-backdrop" aria-label="关闭导航抽屉" onClick={() => setSidebarOpen(false)} />
      ) : null}
      <main className="main">{children}</main>
      <Toast />
    </div>
  )
}
