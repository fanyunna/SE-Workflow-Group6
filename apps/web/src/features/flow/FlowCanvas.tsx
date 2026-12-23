import { useEffect, useMemo } from 'react'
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

const nodeTypes = {
  flowNode: FlowNodeView,
  stageLabel: StageLabelView,
} as unknown as NodeTypes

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
  /** 历史回放：atSeq / 选中变化时自动定位到节点。实时运行页不抢焦点。 */
  autoFocus?: boolean
  emptyText?: string
}

function FlowCanvasInner(props: FlowCanvasProps) {
  const { snapshot, selectedNodeId, onSelectNode, viewportKey, autoFocus } = props
  const flowView = useAppStore((s) => s.flowView)
  const setFlowView = useAppStore((s) => s.setFlowView)
  const savedViewport = useAppStore((s) => s.viewports[viewportKey])
  const setViewport = useAppStore((s) => s.setViewport)
  const rf = useReactFlow()

  const graph = useMemo(
    () => buildFlowGraph({ snapshot: snapshot as Pick<RunSnapshot, 'nodes' | 'tasks' | 'reviews' | 'approvals'> & { agents?: RunSnapshot['agents'] }, selectedNodeId }),
    [snapshot, selectedNodeId],
  )
  const currentId = useMemo(() => defaultActiveNodeId(snapshot.nodes), [snapshot.nodes])
  const focusTarget = selectedNodeId ?? currentId

  const interaction = useMemo<FlowInteraction>(() => ({ onSelectNode }), [onSelectNode])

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
    const target = selectedNodeId ?? currentId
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
  }, [autoFocus, selectedNodeId, currentId, snapshot.nodes, rf])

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

      {snapshot.nodes.length === 0 ? (
        <div className="canvas-empty">
          <EmptyState icon="flow" title={props.emptyText ?? '尚无已记录的节点'}>
            运行开始后，各阶段节点会按发生顺序出现在这里；尚未发生的阶段不会提前显示。
          </EmptyState>
        </div>
      ) : flowView === 'list' ? (
        <div className="node-list-scroll">
          <NodeListView
            nodes={snapshot.nodes}
            tasks={snapshot.tasks}
            agents={snapshot.agents}
            approvals={snapshot.approvals}
            selectedNodeId={selectedNodeId}
            onSelectNode={onSelectNode}
            emptyText={props.emptyText}
          />
        </div>
      ) : (
        <div className="flow-wrap" role="region" aria-label="工作流节点画布（可缩放和平移）">
          <FlowInteractionContext.Provider value={interaction}>
            <ReactFlow
              nodes={graph.nodes}
              edges={graph.edges}
              nodeTypes={nodeTypes}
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
              <Background variant={BackgroundVariant.Dots} gap={16} size={1} color="#d7dfed" />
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
        </div>
        <small className="hint">{flowView === 'graph' ? '节点不可拖动，仅用于查看与选择' : '列表视图：Tab 聚焦、Enter 选择'}</small>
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
