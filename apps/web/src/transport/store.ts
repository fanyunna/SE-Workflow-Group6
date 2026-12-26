import { create } from 'zustand'
import { applyDelta, applyDeltaBatch, deltaKey, markDeltaCompleted, removeDelta } from './sse.js'
import type { DeltaMap, DeltaPayload, DeltaUpdate, LiveDelta } from './sse.js'

export type MobilePane = 'map' | 'detail'
export type FlowView = 'graph' | 'list'
/** 外观偏好：浅色、深色或跟随系统；默认浅色，不随系统自动变暗。 */
export type ThemePreference = 'light' | 'dark' | 'system'
export type ResolvedTheme = 'light' | 'dark'

export const SIDEBAR_MIN_WIDTH = 180
export const SIDEBAR_MAX_WIDTH = 360
const SIDEBAR_WIDTH_KEY = 'sew.sidebarWidth'
const THEME_KEY = 'sew.theme'
const DARK_SCHEME_QUERY = '(prefers-color-scheme: dark)'

function readThemePreference(): ThemePreference {
  if (typeof window === 'undefined') return 'system'
  try {
    const raw = window.localStorage.getItem(THEME_KEY)
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw
  } catch {
    // 隐私模式或禁用存储时忽略
  }
  return 'light'
}

function persistThemePreference(theme: ThemePreference): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(THEME_KEY, theme)
  } catch {
    // 隐私模式或禁用存储时忽略，仅在本次会话内生效
  }
}

/** 按偏好解析当前生效主题；跟随系统时读取 prefers-color-scheme。 */
export function resolveTheme(preference: ThemePreference): ResolvedTheme {
  if (preference !== 'system') return preference
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'light'
  return window.matchMedia(DARK_SCHEME_QUERY).matches ? 'dark' : 'light'
}

/** 将当前主题同步到 <html data-theme> 与原生表单/滚动条配色。 */
export function applyThemeToDocument(preference: ThemePreference): ResolvedTheme {
  const resolved = resolveTheme(preference)
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', resolved)
    document.documentElement.style.colorScheme = resolved
  }
  return resolved
}

/** 监听系统深浅色变化，仅在“跟随系统”时重新应用主题；返回取消订阅函数。 */
export function watchSystemTheme(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {}
  const mql = window.matchMedia(DARK_SCHEME_QUERY)
  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }
  mql.addListener(onChange)
  return () => mql.removeListener(onChange)
}

function readSidebarWidth(): number | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(SIDEBAR_WIDTH_KEY)
    if (!raw) return null
    const value = Number(raw)
    if (!Number.isFinite(value)) return null
    return Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, value)))
  } catch {
    return null
  }
}

function persistSidebarWidth(width: number | null): void {
  if (typeof window === 'undefined') return
  try {
    if (width === null) window.localStorage.removeItem(SIDEBAR_WIDTH_KEY)
    else window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(width))
  } catch {
    // 隐私模式或禁用存储时忽略，仅在本次会话内生效
  }
}

export interface SelectionState {
  runId: string
  nodeId: string
  /** 用户主动选择为 true；自动跟随当前节点为 false。旧节点被钉住后不会被新事件抢走焦点。 */
  pinned: boolean
}

export interface FlowViewport {
  x: number
  y: number
  zoom: number
}

export interface AppStore {
  // 布局与画布
  sidebarCollapsed: boolean
  sidebarOpen: boolean
  /** 桌面侧栏宽度（px）；null 表示跟随响应式默认值，用户拖动后记忆到此值。 */
  sidebarWidth: number | null
  /** 外观偏好，保存在本机浏览器并同步到 <html data-theme>。 */
  theme: ThemePreference
  /** 当前实际生效的主题；跟随系统时随系统变化更新。 */
  resolvedTheme: ResolvedTheme
  mobilePane: MobilePane
  flowView: FlowView
  // 每个 run 的当前选中节点（以 runId 为键，不同运行互不覆盖；切回原运行保留原选中）
  selections: Record<string, SelectionState>
  // 尝试版本选择：`${runId}:${nodeId}` → attemptId
  attempts: Record<string, string>
  // 表单草稿：`${runId}:${interactionId}:${field}` → 文本
  drafts: Record<string, string>
  // 实时 message.delta 草稿
  deltas: DeltaMap
  // 画布位置：`${runId}` 或 `${runId}:history` → viewport
  viewports: Record<string, FlowViewport>
  // 节点详情滚动位置：`${mode}:${runId}:${nodeId ?? '-'}:${tab}` → scrollTop（内存记录，切回时恢复）
  detailScroll: Record<string, number | 'latest'>
  // 轻提示
  toast: string | null

  setSidebarCollapsed(collapsed: boolean): void
  setSidebarOpen(open: boolean): void
  setSidebarWidth(width: number | null): void
  setTheme(theme: ThemePreference): void
  /** 重新解析并同步当前主题（系统深浅色变化时调用）。 */
  syncTheme(): void
  setMobilePane(pane: MobilePane): void
  setFlowView(view: FlowView): void
  selectNode(runId: string, nodeId: string, opts?: { pinned?: boolean; switchPane?: boolean }): void
  autoSelect(runId: string, nodeId: string): void
  clearSelection(runId?: string): void
  setAttempt(runId: string, nodeId: string, attemptId: string): void
  clearAttempt(runId: string, nodeId: string): void
  setDraft(key: string, value: string): void
  clearDraft(key: string): void
  clearRunDrafts(runId: string): void
  pushDeltas(runId: string, updates: DeltaUpdate[]): void
  pushDelta(runId: string, payload: DeltaPayload, meta?: { nodeId?: string; attemptId?: string; taskId?: string }): void
  completeDelta(runId: string, messageId: string): void
  dropDelta(runId: string, messageId: string): void
  clearRunDeltas(runId: string): void
  setViewport(key: string, viewport: FlowViewport): void
  setDetailScroll(key: string, top: number | 'latest'): void
  showToast(message: string): void
  clearToast(): void
}

export const attemptKey = (runId: string, nodeId: string): string => `${runId}:${nodeId}`
export const detailScrollKey = (mode: 'run' | 'history', runId: string, nodeId: string | null | undefined, tab: string): string =>
  `${mode}:${runId}:${nodeId ?? '-'}:${tab}`

export const useAppStore = create<AppStore>((set) => ({
  sidebarCollapsed: false,
  sidebarOpen: false,
  sidebarWidth: readSidebarWidth(),
  theme: readThemePreference(),
  resolvedTheme: resolveTheme(readThemePreference()),
  mobilePane: 'map',
  flowView: 'graph',
  selections: {},
  attempts: {},
  drafts: {},
  deltas: {},
  viewports: {},
  detailScroll: {},
  toast: null,

  setSidebarCollapsed(collapsed) {
    set({ sidebarCollapsed: collapsed })
  },
  setSidebarOpen(open) {
    set({ sidebarOpen: open })
  },
  setSidebarWidth(width) {
    const safe = width === null ? null : Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width)))
    persistSidebarWidth(safe)
    set({ sidebarWidth: safe })
  },
  setTheme(theme) {
    persistThemePreference(theme)
    const resolved = applyThemeToDocument(theme)
    set({ theme, resolvedTheme: resolved })
  },
  syncTheme() {
    const resolved = applyThemeToDocument(useAppStore.getState().theme)
    if (useAppStore.getState().resolvedTheme !== resolved) set({ resolvedTheme: resolved })
  },
  setMobilePane(pane) {
    set({ mobilePane: pane })
  },
  setFlowView(view) {
    set({ flowView: view })
  },
  selectNode(runId, nodeId, opts) {
    set((state) => ({
      selections: { ...state.selections, [runId]: { runId, nodeId, pinned: opts?.pinned ?? true } },
      mobilePane: opts?.switchPane === false ? state.mobilePane : 'detail',
    }))
  },
  autoSelect(runId, nodeId) {
    set((state) => {
      const current = state.selections[runId]
      // 用户已钉住旧节点时不抢焦点；同一运行未钉住时跟随当前节点。
      if (current && current.runId === runId && current.pinned && current.nodeId) return {}
      if (current && current.runId === runId && current.nodeId === nodeId && !current.pinned) return {}
      return { selections: { ...state.selections, [runId]: { runId, nodeId, pinned: false } } }
    })
  },
  clearSelection(runId) {
    set((state) => {
      if (!runId) return { selections: {} }
      if (!(runId in state.selections)) return {}
      const next = { ...state.selections }
      delete next[runId]
      return { selections: next }
    })
  },
  setAttempt(runId, nodeId, attemptId) {
    set((state) => ({ attempts: { ...state.attempts, [attemptKey(runId, nodeId)]: attemptId } }))
  },
  clearAttempt(runId, nodeId) {
    set((state) => {
      const key = attemptKey(runId, nodeId)
      if (!(key in state.attempts)) return {}
      const next = { ...state.attempts }
      delete next[key]
      return { attempts: next }
    })
  },
  setDraft(key, value) {
    set((state) => ({ drafts: { ...state.drafts, [key]: value } }))
  },
  clearDraft(key) {
    set((state) => {
      if (!(key in state.drafts)) return {}
      const next = { ...state.drafts }
      delete next[key]
      return { drafts: next }
    })
  },
  clearRunDrafts(runId) {
    set((state) => {
      const prefix = `${runId}:`
      const next: Record<string, string> = {}
      for (const [k, v] of Object.entries(state.drafts)) {
        if (!k.startsWith(prefix)) next[k] = v
      }
      return { drafts: next }
    })
  },
  pushDeltas(runId, updates) {
    set((state) => {
      const deltas = applyDeltaBatch(state.deltas, runId, updates)
      return deltas === state.deltas ? state : { deltas }
    })
  },
  pushDelta(runId, payload, meta) {
    set((state) => ({ deltas: applyDelta(state.deltas, runId, payload, meta) }))
  },
  completeDelta(runId, messageId) {
    set((state) => ({ deltas: markDeltaCompleted(state.deltas, runId, messageId) }))
  },
  dropDelta(runId, messageId) {
    set((state) => ({ deltas: removeDelta(state.deltas, runId, messageId) }))
  },
  clearRunDeltas(runId) {
    set((state) => {
      const next: DeltaMap = {}
      for (const [k, v] of Object.entries(state.deltas)) {
        if (v.runId !== runId) next[k] = v
      }
      return { deltas: next }
    })
  },
  setViewport(key, viewport) {
    set((state) => ({ viewports: { ...state.viewports, [key]: viewport } }))
  },
  setDetailScroll(key, top) {
    set((state) => {
      const safe = top === 'latest' ? top : Number.isFinite(top) && top > 0 ? Math.round(top) : 0
      if (state.detailScroll[key] === safe) return {}
      return { detailScroll: { ...state.detailScroll, [key]: safe } }
    })
  },
  showToast(message) {
    set({ toast: message })
  },
  clearToast() {
    set({ toast: null })
  },
}))

/** 读取某运行当前实时增量（按开始时间排序）。 */
export function selectRunDeltas(state: AppStore, runId: string): LiveDelta[] {
  return Object.values(state.deltas)
    .filter((d) => d.runId === runId)
    .sort((a, b) => a.startedAt - b.startedAt)
}

export { deltaKey }
