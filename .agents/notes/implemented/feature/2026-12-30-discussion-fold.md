# Agent Note: 工作流中的议题折叠

Status: implemented

## Problem

讨论轮次增多后，议题节点占据画布，用户难以查看后续审查和执行阶段。

## Decision

在[画布](../../../../apps/web/src/features/flow/FlowCanvas.tsx)中给流程图和列表使用同一份显示数据。连续讨论默认合并，保留真实节点编号，展开时恢复完整顺序。见[决策记录](../../../../docs/decisions/README.md)。

## Alternatives considered

服务端只返回摘要可以减少传输，但会导致旧轮次和复议连线丢失。前端仅折叠相邻讨论，保留中间的审查节点。

## Consequences

折叠时只展示代表节点的状态。查看全部轮次需要展开。选择、审批和历史事件仍引用原始记录。

## Verification

用[浏览器测试](../../../../tests/e2e/browser/discussion-stream.spec.ts)检查展开、切换、收起和发言保留。跨运行不保存展开偏好。
