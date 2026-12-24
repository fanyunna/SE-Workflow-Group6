import { useEffect } from 'react'
import type { NodeView } from '@se-workflow/contracts'
import { useAppStore } from '../../transport/store.js'
import { defaultActiveNodeId } from './graphLayout.js'

/**
 * 运行页选中逻辑：
 * - 用户主动选择（pinned）后不被新节点/新事件抢走焦点（"选中旧节点不抢焦点"）。
 * - 未钉住时跟随当前节点（优先进行中的最后一个节点，否则最后创建节点）。
 */
export function useRunSelection(runId: string, nodes: NodeView[]) {
  const selection = useAppStore((s) => s.selections[runId])
  const selectNodeAction = useAppStore((s) => s.selectNode)
  const autoSelect = useAppStore((s) => s.autoSelect)
  const defaultId = defaultActiveNodeId(nodes)
  const valid = selection != null && selection.runId === runId && nodes.some((n) => n.nodeId === selection.nodeId)
  const selectedNodeId = valid && selection ? selection.nodeId : defaultId

  useEffect(() => {
    if (nodes.length === 0) return
    const currentValid =
      selection != null && selection.runId === runId && nodes.some((n) => n.nodeId === selection.nodeId)
    const fallback = defaultActiveNodeId(nodes)
    if (!currentValid) {
      if (fallback) autoSelect(runId, fallback)
      return
    }
    if (selection && !selection.pinned && fallback && selection.nodeId !== fallback) {
      autoSelect(runId, fallback)
    }
  }, [runId, nodes, selection, autoSelect])

  const onSelectNode = (nodeId: string) => {
    selectNodeAction(runId, nodeId)
  }

  return { selectedNodeId, onSelectNode, defaultId }
}

/**
 * 历史页选中逻辑：优先当前 atSeq 事件对应的节点；用户点击节点/事件后钉住；
 * 若选中的节点在当前 asOfSeq 尚不存在，则回退到首选节点。
 */
export function useHistorySelection(runId: string, nodes: NodeView[], preferredNodeId: string | null | undefined) {
  const selection = useAppStore((s) => s.selections[runId])
  const selectNodeAction = useAppStore((s) => s.selectNode)
  const autoSelect = useAppStore((s) => s.autoSelect)
  const preferredValid =
    preferredNodeId && nodes.some((n) => n.nodeId === preferredNodeId) ? preferredNodeId : null
  const fallback = preferredValid ?? defaultActiveNodeId(nodes)
  const valid = selection != null && selection.runId === runId && nodes.some((n) => n.nodeId === selection.nodeId)
  const selectedNodeId = valid && selection ? selection.nodeId : fallback

  useEffect(() => {
    if (nodes.length === 0) return
    const currentValid =
      selection != null && selection.runId === runId && nodes.some((n) => n.nodeId === selection.nodeId)
    if (!currentValid) {
      if (fallback) autoSelect(runId, fallback)
      return
    }
    if (selection && !selection.pinned && fallback && selection.nodeId !== fallback) {
      autoSelect(runId, fallback)
    }
  }, [runId, nodes, selection, autoSelect, fallback])

  /** 画布/列表点击节点：钉住并（在窄屏）自动切回详情。 */
  const onSelectNode = (nodeId: string) => {
    selectNodeAction(runId, nodeId)
  }
  /** 时间线点击：钉住节点但不切换窄屏视图（保留图/时间线）。 */
  const selectFromTimeline = (nodeId: string | null | undefined) => {
    if (nodeId) selectNodeAction(runId, nodeId, { pinned: true, switchPane: false })
  }

  return { selectedNodeId, onSelectNode, selectFromTimeline, fallback }
}
