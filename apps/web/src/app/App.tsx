import { Component, useEffect } from 'react'
import type { ErrorInfo, ReactNode } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { Link, RouterProvider, matchRoute, useLocation } from './router.js'
import { AppShell, SidebarToggle } from './shell.js'
import { EmptyState, ErrorBanner, LoadingBlock, Spinner } from '../components/Feedback.js'
import { Icon, Logo } from '../components/icons.js'
import { createQueryClient, useSessionQuery } from '../transport/queries.js'
import { describeError } from '../transport/api.js'
import { useAppStore, watchSystemTheme } from '../transport/store.js'
import { HomePage } from '../features/workspaces/HomePage.js'
import { RunPage } from '../features/runs/RunPage.js'
import { HistoryListPage } from '../features/history/HistoryListPage.js'
import { HistoryDetailPage } from '../features/history/HistoryDetailPage.js'
import { SettingsPage } from '../features/settings/SettingsPage.js'

const appQueryClient = createQueryClient()

interface BoundaryState {
  error: Error | null
}

/** 渲染错误兜底：避免单页异常导致整页白屏；展示错误信息并可重试。 */
class RenderErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  override state: BoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('界面渲染出错：', error, info.componentStack)
  }

  override render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="page">
          <header className="topbar">
            <SidebarToggle />
            <h1 className="run-title">界面出错</h1>
          </header>
          <div className="page-scroll">
            <div className="content-narrow">
              <ErrorBanner
                error={this.state.error}
                title="界面渲染出错"
                onRetry={() => this.setState({ error: null })}
                retryLabel="重试渲染"
              />
              <p className="hint">如果问题持续存在，请刷新页面；运行本身不会因页面异常而停止或改变。</p>
              <div className="row wrap">
                <Link className="btn" to="/">
                  <Icon name="home" /> 返回工作台
                </Link>
                <Link className="btn" to="/history">
                  <Icon name="history" /> 运行历史
                </Link>
              </div>
            </div>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

function BootScreen({ error, onRetry }: { error?: unknown; onRetry?: () => void }) {
  return (
    <div className="boot-screen" role="status" aria-live="polite">
      <div className="boot-card">
        <div className="boot-brand">
          <Logo size={38} />
          <div>
            <b>SE-Workflow</b>
          </div>
        </div>
        {error ? (
          <>
            <ErrorBanner error={error} title="无法连接本地服务" onRetry={onRetry} retryLabel="重新连接" />
            <p className="hint">
              页面启动时需要先获取本机会话与防伪令牌。请确认本地服务已启动（默认 http://127.0.0.1:3088），然后重试。
            </p>
            <details>
              <summary>诊断信息</summary>
              <pre>{describeError(error)}</pre>
            </details>
          </>
        ) : (
          <div className="boot-loading">
            <Spinner size="lg" label="正在连接本地服务" />
            <div>
              <b>正在连接本地服务…</b>
              <p className="hint">获取会话与防伪令牌后即可进入工作台。</p>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function NotFoundPage() {
  return (
    <div className="page">
      <header className="topbar">
        <SidebarToggle />
        <h1 className="run-title">页面不存在</h1>
      </header>
      <div className="page-scroll">
        <div className="content-narrow">
          <EmptyState icon="info" title="没有找到这个页面">
            <p>链接可能已失效或地址有误。</p>
            <div className="row wrap">
              <Link className="btn primary" to="/">
                <Icon name="home" /> 返回工作台
              </Link>
              <Link className="btn" to="/history">
                <Icon name="history" /> 运行历史
              </Link>
            </div>
          </EmptyState>
        </div>
      </div>
    </div>
  )
}

function Routes() {
  const { pathname } = useLocation()
  const route = matchRoute(pathname)
  switch (route.page) {
    case 'home':
      return <HomePage />
    case 'run':
      return <RunPage key={route.runId} runId={route.runId ?? ''} />
    case 'historyList':
      return <HistoryListPage />
    case 'historyDetail':
      return <HistoryDetailPage key={route.runId} runId={route.runId ?? ''} />
    case 'settings':
      return <SettingsPage />
    default:
      return <NotFoundPage />
  }
}

function SessionGate() {
  const session = useSessionQuery()
  if (session.isPending) return <BootScreen />
  if (session.isError) return <BootScreen error={session.error} onRetry={() => void session.refetch()} />
  return (
    <AppShell>
      <RenderErrorBoundary>
        <Routes />
      </RenderErrorBoundary>
    </AppShell>
  )
}

/** 将外观偏好同步到文档根，并在“跟随系统”时响应系统深浅色变化。 */
function ThemeSync() {
  const theme = useAppStore((s) => s.theme)
  const syncTheme = useAppStore((s) => s.syncTheme)
  useEffect(() => {
    syncTheme()
  }, [theme, syncTheme])
  useEffect(() => watchSystemTheme(() => syncTheme()), [syncTheme])
  return null
}

/**
 * 应用入口：启动先 GET /api/v1/session 获取 CSRF 令牌；随后按自定义 history 路由渲染页面。
 * 路由：/、/runs/:runId、/history、/history/:runId、/settings。
 */
export function App() {
  return (
    <QueryClientProvider client={appQueryClient}>
      <ThemeSync />
      <RouterProvider>
        <SessionGate />
      </RouterProvider>
    </QueryClientProvider>
  )
}

export { LoadingBlock }
