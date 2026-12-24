---
title: "workflow · 业务流程"
kind: package-reference
status: decided
summary: "根据阶段、对象版本和输入计算下一状态、持久化事件及待执行意图，保留复议和修复批次。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# workflow · 业务流程

根据阶段、对象版本和输入计算下一状态、持久化事件及待执行意图，保留复议和修复批次。

## 实现位置与公开出口

- 实现：`packages/workflow/src/state.ts`（阶段状态机、节点 ID 映射、岗位/提交规则）、`artifacts.ts`（需求/设计文档校验、章节读取、`renderTaskMarkdown`、范围冲突）、`discussion.ts`（方案/参会者/轮次/裁决校验）、`review.ts`（审查提交/处置校验、问题编号与来源）。
- 公开出口：`@se-workflow/workflow`（`src/index.ts` 重导出四个模块）；主要导出 `PHASE_TRANSITIONS`、`canTransitionPhase`、`phaseRequiresSubmission`、`validateRequirementsDocument`/`validateDesignDocument`、`renderTaskMarkdown`、`validatePresentProposals`、`validateSelectParticipants`、`validateOpenTopic`、`evaluateFinishRound`、`validateTopicDecision`、`validateReviewSubmission`/`validateReviewResolution`、`nodeIdFor*` 等。
- 依赖：仅 `@se-workflow/contracts` 与纯函数；不访问文件/数据库/HTTP/进程。
- 调用方：`apps/server/src/runtime.ts`、`tool-exec.ts`、`answers.ts`、`turn-context.ts`；状态机推进与落库在 server 的 SQLite 事务 + 事件 + outbox 中完成。

## 依赖与可见范围

依赖领域端口而非 HTTP 或进程 API。主动提问、方案反馈、审查和裁决必须走不同动作。实现中业务校验为纯函数，返回 `{ok:true,...}` 或带可定位错误的结构化失败（`TaskPlanError`/`DocValidationIssue`/`ReviewError` 等）；`publish_artifact` 的固定路径写盘、`sourceRefs` 校验与 `published`/`relocated`/`versioned` 路径选择由 `apps/server/src/tool-exec.ts`（`computeDocPath`）与 `packages/workspace` 协作；`open_topic`/`finish_round` 的成员名单由调用方传入本届 `memberIds`；`ask_user` 阶段（clarify / propose 发布首批方案前）、方案推荐理由、`request_decision` 2～4 选项与 `evidenceRefs` 由契约 Schema 与 server 校验/落库；Shell 越界与 `DOC_DRIFT` 由 server 运行时处理。

## 失败与限制

过期表单返回冲突，非法跨阶段调用不能改变状态。发布文档失败保留原版本。实现限制：设计无审查与人工签收；`strict` 文档章节/编号校验失败时拒绝发布并保留旧版本；`renderTaskMarkdown` 仅生成计划文档，不执行任务；节点 ID 在复议/返工循环中沿用同节点标识，保留历史尝试。

## 测试入口

- `packages/workflow/tests/workflow.spec.ts`（阶段转移全链路、岗位规则、节点 ID、需求/设计文档校验、章节读取、任务渲染与范围冲突、方案/参会者/轮次/裁决、审查契约）。
- 运行：`./node_modules/.bin/vitest run packages/workflow`；验收映射：A03、A04、A06～A09、A11、A23。

## 验证

A03、A06～A09、A13。模拟不收敛和两类返工，检查唯一运行身份。

[能力包索引](../README.md) · [相关规范](../../docs/subsystems/workflow.md) · [验收矩阵](../../docs/development/acceptance.md)
