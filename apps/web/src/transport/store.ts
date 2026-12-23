import { create } from 'zustand'
import { applyDelta, deltaKey, markDeltaCompleted, removeDelta } from './sse.js'
import type { DeltaMap, DeltaPayload, LiveDelta } from './sse.js'

export type MobilePane = 'map' | 'detail'
export type FlowView = 'graph' | 'list'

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
  mobilePane: MobilePane
  flowView: FlowView
  // 每个 run 的当前选中节点（不同运行不复用）
  selection: SelectionState | null
  // 尝试版本选择：`${runId}:${nodeId}` → attemptId
  attempts: Record<string, string>
  // 表单草稿：`${runId}:${interactionId}:${field}` → 文本
  drafts: Record<string, string>
  // 实时 message.delta 草稿
  deltas: DeltaMap
  // 画布位置：`${runId}` 或 `${runId}:history` → viewport
  viewports: Record<string, FlowViewport>
  // 轻提示
  toast: string | null

  setSidebarCollapsed(collapsed: boolean): void
  setSidebarOpen(open: boolean): void
  setMobilePane(pane: MobilePane): void
  setFlowView(view: FlowView): void
  selectNode(runId: string, nodeId: string, opts?: { pinned?: boolean; switchPane?: boolean }): void
  autoSelect(runId: string, nodeId: string): void
  clearSelection(runId?: string): void
  setAttempt(runId: string, nodeId: string, attemptId: string): void
  setDraft(key: string, value: string): void
  clearDraft(key: string): void
  clearRunDrafts(runId: string): void
  pushDelta(runId: string, payload: DeltaPayload, meta?: { nodeId?: string; taskId?: string }): void
  completeDelta(runId: string, messageId: string): void
  dropDelta(runId: string, messageId: string): void
  clearRunDeltas(runId: string): void
  setViewport(key: string, viewport: FlowViewport): void
  showToast(message: string): void
  clearToast(): void
}

export const attemptKey = (runId: string, nodeId: string): string => `${runId}:${nodeId}`

export const useAppStore = create<AppStore>((set) => ({
  sidebarCollapsed: false,
  sidebarOpen: false,
  mobilePane: 'map',
  flowView: 'graph',
  selection: null,
  attempts: {},
  drafts: {},
  deltas: {},
  viewports: {},
  toast: null,

  setSidebarCollapsed(collapsed) {
    set({ sidebarCollapsed: collapsed })
  },
  setSidebarOpen(open) {
    set({ sidebarOpen: open })
  },
  setMobilePane(pane) {
    set({ mobilePane: pane })
  },
  setFlowView(view) {
    set({ flowView: view })
  },
  selectNode(runId, nodeId, opts) {
    set((state) => ({
      selection: { runId, nodeId, pinned: opts?.pinned ?? true },
      mobilePane: opts?.switchPane === false ? state.mobilePane : 'detail',
    }))
  },
  autoSelect(runId, nodeId) {
    set((state) => {
      const current = state.selection
      // 用户已钉住旧节点时不抢焦点；同一运行未钉住时跟随当前节点。
      if (current && current.runId === runId && current.pinned && current.nodeId) return {}
      if (current && current.runId === runId && current.nodeId === nodeId && !current.pinned) return {}
      return { selection: { runId, nodeId, pinned: false } }
    })
  },
  clearSelection(runId) {
    set((state) => {
      if (runId && state.selection?.runId !== runId) return {}
      return { selection: null }
    })
  },
  setAttempt(runId, nodeId, attemptId) {
    set((state) => ({ attempts: { ...state.attempts, [attemptKey(runId, nodeId)]: attemptId } }))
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
