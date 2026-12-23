import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import type { AnchorHTMLAttributes, ReactNode } from 'react'

/**
 * 极简 history 路由：pushState / replaceState + popstate。
 * 不引入 react-router-dom；支持浏览器前进后退与刷新还原。
 */

export interface AppLocation {
  pathname: string
  search: string
  hash: string
}

export interface NavigateOptions {
  replace?: boolean
}

interface RouterValue {
  location: AppLocation
  navigate: (to: string, opts?: NavigateOptions) => void
}

const RouterContext = createContext<RouterValue | null>(null)

function readLocation(): AppLocation {
  if (typeof window === 'undefined') return { pathname: '/', search: '', hash: '' }
  const { pathname, search, hash } = window.location
  return { pathname: pathname || '/', search: search || '', hash: hash || '' }
}

export interface RouterProviderProps {
  children: ReactNode
  /** 测试可注入初始路径；默认读取 window.location。 */
  initialPath?: string
}

export function RouterProvider({ children, initialPath }: RouterProviderProps) {
  const [location, setLocation] = useState<AppLocation>(() => {
    if (typeof window === 'undefined') return { pathname: '/', search: '', hash: '' }
    if (initialPath) {
      try {
        const url = new URL(initialPath, window.location.origin)
        return { pathname: url.pathname, search: url.search, hash: url.hash }
      } catch {
        return readLocation()
      }
    }
    return readLocation()
  })

  useEffect(() => {
    const onPop = () => setLocation(readLocation())
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const navigate = useCallback((to: string, opts?: NavigateOptions) => {
    try {
      if (opts?.replace) window.history.replaceState(null, '', to)
      else window.history.pushState(null, '', to)
    } catch {
      // 极端环境（如受限 iframe）下退化为当前路径变化
    }
    setLocation(readLocation())
  }, [])

  const value = useMemo<RouterValue>(() => ({ location, navigate }), [location, navigate])

  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>
}

export function useRouter(): RouterValue {
  const ctx = useContext(RouterContext)
  if (!ctx) throw new Error('useRouter 必须在 RouterProvider 内使用')
  return ctx
}

export function useLocation(): AppLocation {
  return useRouter().location
}

export function useNavigate(): RouterValue['navigate'] {
  return useRouter().navigate
}

export interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> {
  to: string
  children: ReactNode
}

/** 站内链接：保留原生 href（可右键/新标签），普通左键点击走 pushState。 */
export function Link({ to, children, onClick, ...rest }: LinkProps) {
  const navigate = useNavigate()
  return (
    <a
      href={to}
      {...rest}
      onClick={(event) => {
        onClick?.(event)
        if (event.defaultPrevented) return
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        if (rest.target && rest.target !== '_self') return
        event.preventDefault()
        navigate(to)
      }}
    >
      {children}
    </a>
  )
}

/** 解析查询参数中的 atSeq（非负整数）；非法值返回 undefined（表示取最新）。 */
export function parseAtSeq(search: string): number | undefined {
  const params = new URLSearchParams(search)
  const raw = params.get('atSeq')
  if (raw === null || raw === '') return undefined
  const value = Number(raw)
  if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value)) return undefined
  return value
}

export interface RouteMatch {
  page: 'home' | 'run' | 'historyList' | 'historyDetail' | 'settings' | 'notFound'
  runId?: string
}

export function matchRoute(pathname: string): RouteMatch {
  const path = pathname.replace(/\/+$/, '') || '/'
  if (path === '/') return { page: 'home' }
  if (path === '/history') return { page: 'historyList' }
  if (path === '/settings') return { page: 'settings' }
  const run = /^\/runs\/([^/]+)$/.exec(path)
  if (run) return { page: 'run', runId: safeDecode(run[1] ?? '') }
  const hist = /^\/history\/([^/]+)$/.exec(path)
  if (hist) return { page: 'historyDetail', runId: safeDecode(hist[1] ?? '') }
  return { page: 'notFound' }
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}
