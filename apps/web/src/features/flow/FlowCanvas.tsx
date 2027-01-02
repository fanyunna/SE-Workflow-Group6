import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Background,
  BackgroundVariant,
  Controls,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from '@xyflow/react'
import type { NodeTypes, Viewport } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import type { AgentView, ApprovalView, NodeView, ReviewView, RunSnapshot, TaskView } from '@se-workflow/contracts'
import { EmptyState } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import { useAppStore } from '../../transport/store.js'
import type { FlowView } from '../../transport/store.js'
import { buildFlowGraph, defaultActiveNodeId } from './graphLayout.js'
import { FlowInteractionContext } from './flowContext.js'
import type { FlowInteraction } from './flowContext.js'
import { FlowNodeView, StageLabelView } from './FlowNode.js'
import { NodeListView } from './NodeListView.js'
import { ReworkEdge } from './ReworkEdge.js'

const nodeTypes = {
  flowNode: FlowNodeView,
  stageLabel: StageLabelView,
} as unknown as NodeTypes
const edgeTypes = { rework: ReworkEdge }

type FlowSnapshot = Pick<RunSnapshot, 'runId' | 'nodes' | 'tasks' | 'reviews' | 'approvals' | 'agents'>

export interface FlowCanvasProps {
  snapshot: {
    runId: string
    nodes: NodeView[]
    tasks: TaskView[]
    reviews: ReviewView[]
    approvals: ApprovalView[]
    agents: AgentView[]
  }
  selectedNodeId: string | null
  onSelectNode: (nodeId: string) => void
  /** 标题旁的副标题，例如「截至 #128」或「实时」。 */
  subtitle?: string
  /** 画布位置缓存键（按运行/实时与历史隔离）。 */
  viewportKey: string
  /** 历史回放：atSeq / 选中变化时自动定位到节点。实时运行页仅在未钉住旧节点时跟随当前节点。 */
  autoFocus?: boolean
  /** “定位当前”按钮与自动跟随以当前活动节点（而非被钉住的旧选中节点）为目标（运行页使用）。 */
  focusCurrent?: boolean
  emptyText?: string
}

// 只合并连续的讨论节点，避免将复议节点移到审查之前。
function discussionSummary(nodes: NodeView[], selected: string | null) {
  const visible: NodeView[] = []
  const representatives = new Map<string, string>()
  for (let i = 0; i < nodes.length;) {
    const first = nodes[i++]!
    if (first.kind !== 'discussion') {
      visible.push(first)
      continue
    }
    const group = [first]
    while (nodes[i]?.kind === 'discussion') group.push(nodes[i++]!)
    if (group.length === 1) {
      visible.push(first)
      continue
    }
    const active = defaultActiveNodeId(group)
    const representative = group.find(n => n.nodeId === selected) ?? group.find(n => n.nodeId === active)!
    for (const item of group) representatives.set(item.nodeId, representative.nodeId)
    const count = new Set(group.map(n => n.topicId ?? n.nodeId)).size
    const label = count === 1 ? group.length + ' 轮讨论' : count + ' 个议题'
    visible.push({ ...representative, title: label + ' · ' + representative.title })
  }
  return { visible, representatives }
}

function FlowCanvasInner(props: FlowCanvasProps) {
  const { snapshot, selectedNodeId, onSelectNode, viewportKey, autoFocus, focusCurrent } = props
  const flowView = useAppStore((s) => s.flowView)
  const resolvedTheme = useAppStore((s) => s.resolvedTheme)
  const setFlowView = useAppStore((s) => s.setFlowView)
  const savedViewport = useAppStore((s) => s.viewports[viewportKey])
  const setViewport = useAppStore((s) => s.setViewport)
  const rf = useReactFlow()
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const [expandedKey, setExpandedKey] = useState<string | null>(null)
  const summary = useMemo(() => discussionSummary(snapshot.nodes, selectedNodeId), [snapshot.nodes, selectedNodeId])
  const expanded = expandedKey === viewportKey
  const visibleNodes = expanded ? snapshot.nodes : summary.visible

  const graph = useMemo(
    () => buildFlowGraph({ snapshot: { ...snapshot, nodes: visibleNodes }, selectedNodeId }),
    [snapshot, visibleNodes, selectedNodeId],
  )
  const currentId = useMemo(() => defaultActiveNodeId(snapshot.nodes), [snapshot.nodes])
  // 运行页“定位当前”始终找当前活动节点（即使选中了旧节点）；历史回放以当前选中/事件节点为准。
  const requested = focusCurrent ? (currentId ?? selectedNodeId) : (selectedNodeId ?? currentId)
  const focusTarget = !expanded && requested ? summary.representatives.get(requested) ?? requested : requested

  const interaction = useMemo<FlowInteraction>(() => ({ onSelectNode }), [onSelectNode])
  const toggled = useRef(false)
  useEffect(() => {
    if (!toggled.current) return
    toggled.current = false
    const ids = Array.from(summary.representatives.keys())
    const timer = window.setTimeout(() => {
      if (flowView === 'list') {
        const rows = wrapRef.current?.querySelectorAll<HTMLElement>('[data-node-id]') ?? []
        Array.from(rows).find(row => ids.includes(row.dataset.nodeId ?? ''))?.scrollIntoView?.({ block: 'nearest' })
      } else {
        void rf.fitView({ nodes: ids.map(id => ({ id })), padding: 0.25, maxZoom: 1.1, duration: 180 })
      }
    }, 80)
    return () => window.clearTimeout(timer)
  }, [expanded, flowView, rf])

  const locate = () => {
    if (!focusTarget) return
    if (flowView === 'list') {
      const target = Array.from(document.querySelectorAll<HTMLElement>('[data-node-id]')).find(
        (el) => el.getAttribute('data-node-id') === focusTarget,
      )
      target?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
      return
    }
    try {
      const result = rf.fitView({ nodes: [{ id: focusTarget }], padding: 0.8, maxZoom: 1.1, duration: 200 })
      if (result && typeof result.catch === 'function') result.catch(() => {})
    } catch {
      // 画布尺寸尚未就绪时忽略
    }
  }

  useEffect(() => {
    if (!autoFocus) return
    // 运行页自动跟随当前节点（未钉住旧节点时 selectedNodeId 即 currentId）；历史页跟随选中/事件节点。
    const target = focusTarget
    if (!target || !snapshot.nodes.some((n) => n.nodeId === target)) return
    const timer = window.setTimeout(() => {
      try {
        const result = rf.fitView({ nodes: [{ id: target }], padding: 0.8, maxZoom: 1.0, duration: 200 })
        if (result && typeof result.catch === 'function') result.catch(() => {})
      } catch {
        // 忽略定位失败
      }
    }, 60)
    return () => window.clearTimeout(timer)
  }, [autoFocus, focusTarget, snapshot.nodes, rf])

  // 画布尺寸变化（窗口缩放/旋转、窄屏从画布切回详情再切回）时重新定位当前/选中节点，
  // 避免缩放后当前节点落在视口外。首次布局由 React Flow 的 fitView / autoFocus 处理。
  useEffect(() => {
    if (flowView !== 'graph') return
    const el = wrapRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let timer = 0
    let lastW = 0
    let lastH = 0
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (!rect || rect.width < 40 || rect.height < 40) return
      if (Math.abs(rect.width - lastW) < 2 && Math.abs(rect.height - lastH) < 2) return
      lastW = rect.width
      lastH = rect.height
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        const target = focusTarget
        if (!target || !snapshot.nodes.some((n) => n.nodeId === target)) return
        try {
          const result = rf.fitView({ nodes: [{ id: target }], padding: 0.8, maxZoom: 1.0, duration: 120 })
          if (result && typeof result.catch === 'function') result.catch(() => {})
        } catch {
          // 画布尚未就绪时忽略
        }
      }, 90)
    })
    ro.observe(el)
    return () => {
      ro.disconnect()
      window.clearTimeout(timer)
    }
  }, [flowView, focusTarget, snapshot.nodes, rf])

  const onMoveEnd = (_event: MouseEvent | TouchEvent | null, viewport: Viewport) => {
    setViewport(viewportKey, { x: viewport.x, y: viewport.y, zoom: viewport.zoom })
  }

  const toggleLabel = flowView === 'graph' ? '列表' : '流程'
  return (
    <div className={`canvas flow-canvas mode-${flowView}`}>
      <div className="cvtop">
        <Icon name="flow" />
        <b>工作流</b>
        <small>
          {snapshot.nodes.length} 个节点{props.subtitle ? ` · ${props.subtitle}` : ''}
        </small>
        <div className="cvtop-actions">
          <button
            type="button"
            className="btn sm"
            onClick={() => setFlowView(flowView === 'graph' ? 'list' : 'graph')}
            aria-pressed={flowView === 'list'}
            aria-label={flowView === 'graph' ? '切换为节点列表视图' : '切换为流程图视图'}
          >
            <Icon name={flowView === 'graph' ? 'list' : 'map'} />
            <span>{toggleLabel}</span>
          </button>
          <button type="button" className="btn sm" onClick={locate} disabled={!focusTarget}>
            <Icon name="fit" />
            <span>定位当前</span>
          </button>
        </div>
      </div>

      {summary.representatives.size > 0 && (
        <button
          type="button"
          className="btn sm discussion-toggle"
          aria-expanded={expanded}
          onClick={() => {
            toggled.current = true
            setExpandedKey(expanded ? null : viewportKey)
          }}
        >
          <Icon name="users" />
          {expanded ? '收起议题' : '展开全部议题'}
          <span>共 {summary.representatives.size} 个讨论节点</span>
        </button>
      )}
      {snapshot.nodes.length === 0 ? (
        <div className="canvas-empty">
          <EmptyState icon="flow" title={props.emptyText ?? '尚无已记录的节点'}>
            运行开始后，各阶段节点会按发生顺序出现在这里；尚未发生的阶段不会提前显示。
          </EmptyState>
        </div>
      ) : flowView === 'list' ? (
        <div className="node-list-scroll" ref={wrapRef}>
          <NodeListView
            nodes={visibleNodes}
            tasks={snapshot.tasks}
            agents={snapshot.agents}
            approvals={snapshot.approvals}
            selectedNodeId={selectedNodeId}
            onSelectNode={onSelectNode}
            emptyText={props.emptyText}
          />
        </div>
      ) : (
        <div className="flow-wrap" ref={wrapRef} role="region" aria-label="工作流节点画布（可缩放和平移）">
          <FlowInteractionContext.Provider value={interaction}>
            <ReactFlow
              forceColorMode={resolvedTheme}
              nodes={graph.nodes}
              edges={graph.edges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              fitView={!savedViewport}
              fitViewOptions={{ padding: 0.2, maxZoom: 1.05 }}
              defaultViewport={savedViewport ?? undefined}
              minZoom={0.35}
              maxZoom={1.8}
              nodesDraggable={false}
              nodesConnectable={false}
              elementsSelectable={false}
              nodesFocusable={false}
              edgesFocusable={false}
              panOnDrag
              zoomOnScroll
              zoomOnPinch
              zoomOnDoubleClick={false}
              deleteKeyCode={null}
              selectionKeyCode={null}
              multiSelectionKeyCode={null}
              onMoveEnd={onMoveEnd}
            >
              <Background bgColor="var(--bg3)" variant={BackgroundVariant.Dots} gap={16} size={1} color="var(--canvas-dot)" />
              <Controls showInteractive={false} position="bottom-left" />
            </ReactFlow>
          </FlowInteractionContext.Provider>
        </div>
      )}

      <div className="cvbottom">
        <div className="legend" aria-label="状态图例">
          <span>
            <i className="legend-dot tone-info" aria-hidden="true" />
            进行中
          </span>
          <span>
            <i className="legend-dot tone-ok" aria-hidden="true" />
            已完成
          </span>
          <span>
            <i className="legend-dot tone-err" aria-hidden="true" />
            失败
          </span>
          <span>
            <i className="legend-dot tone-wait" aria-hidden="true" />
            等待审批
          </span>
          <span>
            <i className="legend-dot tone-muted" aria-hidden="true" />
            已中断
          </span>
        </div>
      </div>
    </div>
  )
}

/**
 * 受控 React Flow 画布：稳定 ID、节点不可拖动、支持缩放/平移/适配视图、
 * 自定义节点 + 键盘可达的列表替代视图。
 */
export function FlowCanvas(props: FlowCanvasProps) {
  return (
    <ReactFlowProvider key={props.viewportKey}>
      <FlowCanvasInner {...props} />
    </ReactFlowProvider>
  )
}

export type { FlowSnapshot, FlowView }
