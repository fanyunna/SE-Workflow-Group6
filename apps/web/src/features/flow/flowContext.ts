import { createContext, useContext } from 'react'

/** 画布节点交互：自定义节点通过上下文通知选中，不由节点数据携带回调。 */
export interface FlowInteraction {
  onSelectNode: (nodeId: string) => void
}

export const FlowInteractionContext = createContext<FlowInteraction>({
  onSelectNode: () => {},
})

export function useFlowInteraction(): FlowInteraction {
  return useContext(FlowInteractionContext)
}
