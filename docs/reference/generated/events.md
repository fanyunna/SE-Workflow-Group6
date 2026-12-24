---
title: "事件目录（生成）"
kind: reference
status: implemented
summary: "由事件声明自动生成的事件族、事件说明与 payload 字段表；请勿手工编辑。"
generated: true
---

[文档首页](../../../README.md)　/　[完整目录](../../README.md)　/　reference

# 事件目录（生成）

> 本文件由 `pnpm docs:generate` 从可信源码声明生成，请勿手工编辑。

共 51 个事件，按 family（`EVENT_FAMILIES` 顺序）与 kind 排序；payload 字段取自 `EVENT_DEF_MAP[kind].payload`（`z.toJSONSchema` 输入视角，按字段名排序）。

手写接口与事件示例见 [工作流工具参数与事件示例](../actions.md)、[本机 API 与 SSE 事件目录](../api.md)。

## 事件族总览

| family | 含义 | 事件数 |
|---|---|---|
| `run` | 运行 | 6 |
| `baseline` | 基线 | 2 |
| `node` | 节点与尝试 | 2 |
| `agent` | Agent 与角色 | 4 |
| `message` | 消息 | 2 |
| `tool` | 工具调用 | 2 |
| `meeting` | 会议与讨论 | 10 |
| `interaction` | 人工交互 | 4 |
| `artifact` | 产物与版本 | 2 |
| `review` | 审查 | 1 |
| `task` | 任务与信箱 | 5 |
| `approval` | 审批 | 3 |
| `command` | 命令执行 | 4 |
| `changes` | 变更集 | 1 |
| `delivery` | 交付 | 1 |
| `context` | 上下文压缩 | 1 |
| `usage` | 用量 | 1 |

## run（运行）

### `run.cancelled`

说明：运行已取消

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `reason` | string | 否 | — |

### `run.completed`

说明：运行交付完成

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `reason` | string | 否 | — |

### `run.created`

说明：创建运行：保存原始意图与冻结配置

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `config` | object{maxTopics, maxSubAgents, maxRounds, modelRef, routeSnapshot, shellPolicy, workspaceMode, scheduler, shell, context} | 是 | — |
| `idea` | string | 是 | — |
| `maxRounds` | integer | 是 | — |
| `modelRef` | object{providerId, modelId, effort} | 是 | — |
| `title` | string | 是 | — |
| `workspaceId` | string | 是 | — |
| `workspaceLabel` | string | 是 | — |

### `run.failed`

说明：运行不可恢复失败

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `errorCode` | string | 否 | — |
| `reason` | string | 是 | — |

### `run.phase`

说明：业务阶段转换

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `cycleNo` | integer | 否 | — |
| `from` | "preflight" \| "clarify" \| "propose" \| "choose" \| "roster" \| "open_topic" \| "speak" \| "summarize_round" \| "decide" \| "next_topic" \| "requirements" \| "review_req" \| "resolve_req" \| "design" \| "plan" \| "execute" \| "summarize_execution" \| "review_code" \| "resolve_code" \| "deliver" | 是 | — |
| `roundNo` | integer | 否 | — |
| `threadId` | string | 否 | — |
| `to` | "preflight" \| "clarify" \| "propose" \| "choose" \| "roster" \| "open_topic" \| "speak" \| "summarize_round" \| "decide" \| "next_topic" \| "requirements" \| "review_req" \| "resolve_req" \| "design" \| "plan" \| "execute" \| "summarize_execution" \| "review_code" \| "resolve_code" \| "deliver" | 是 | — |
| `topicId` | string | 否 | — |

### `run.status`

说明：非终态生命周期状态变化

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `from` | "active" \| "waiting" \| "pausing" \| "paused" \| "recovering" \| "cancelling" \| "completed" \| "cancelled" \| "failed" | 是 | — |
| `reason` | string | 否 | — |
| `to` | "active" \| "waiting" \| "pausing" \| "paused" \| "recovering" \| "cancelling" \| "completed" \| "cancelled" \| "failed" | 是 | — |

## baseline（基线）

### `baseline.captured`

说明：运行开始基线已记录

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `dirty` | boolean | 是 | — |
| `fileCount` | integer | 是 | — |
| `head` | string \| null | 是 | — |
| `worktreeHash` | string | 是 | — |

### `baseline.failed`

说明：基线采集失败

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `reason` | string | 是 | — |

## node（节点与尝试）

### `node.finished`

说明：节点实例完成

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `attemptId` | string | 是 | — |
| `nodeId` | string | 是 | — |
| `status` | "running" \| "done" \| "failed" \| "cancelled" \| "interrupted" | 是 | — |
| `summary` | string | 否 | — |

### `node.started`

说明：节点实例开始

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `agentId` | string | 否 | — |
| `attemptId` | string | 是 | — |
| `attemptNo` | integer | 是 | — |
| `cycleNo` | integer | 否 | — |
| `kind` | "clarify" \| "proposal" \| "discussion" \| "requirements" \| "requirement_review" \| "design" \| "plan" \| "task" \| "execution_summary" \| "code_review" \| "delivery" | 是 | — |
| `nodeId` | string | 是 | — |
| `parentId` | string | 否 | — |
| `role` | string | 否 | — |
| `roundNo` | integer | 否 | — |
| `taskId` | string | 否 | — |
| `threadId` | string | 否 | — |
| `title` | string | 是 | — |
| `topicId` | string | 否 | — |

## agent（Agent 与角色）

### `agent.created`

说明：创建 Agent 与会话

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `agentId` | string | 是 | — |
| `name` | string | 是 | — |
| `role` | "host" \| "discussant" \| "design_author" \| "orchestrator" \| "executor" \| "reviewer_requirements" \| "reviewer_code" | 是 | — |
| `sessionId` | string | 是 | — |
| `taskId` | string | 否 | — |
| `templateId` | string | 否 | — |
| `templateRevision` | integer | 否 | — |
| `temporary` | boolean | 否 | — |

### `agent.thinking`

说明：模型思考状态变化（仅状态，不含推理正文）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `active` | boolean | 是 | — |
| `agentId` | string | 是 | — |

### `agent.turn.finished`

说明：一次模型回合结束

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `agentId` | string | 是 | — |
| `phase` | "preflight" \| "clarify" \| "propose" \| "choose" \| "roster" \| "open_topic" \| "speak" \| "summarize_round" \| "decide" \| "next_topic" \| "requirements" \| "review_req" \| "resolve_req" \| "design" \| "plan" \| "execute" \| "summarize_execution" \| "review_code" \| "resolve_code" \| "deliver" | 是 | — |
| `reason` | string | 否 | — |
| `role` | "host" \| "discussant" \| "design_author" \| "orchestrator" \| "executor" \| "reviewer_requirements" \| "reviewer_code" | 是 | — |
| `sessionId` | string | 是 | — |
| `status` | "completed" \| "suspended" \| "failed" \| "cancelled" \| "waiting" | 是 | — |

### `agent.turn.started`

说明：一次模型回合开始

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `agentId` | string | 是 | — |
| `modelRef` | object{providerId, modelId, effort} | 否 | — |
| `phase` | "preflight" \| "clarify" \| "propose" \| "choose" \| "roster" \| "open_topic" \| "speak" \| "summarize_round" \| "decide" \| "next_topic" \| "requirements" \| "review_req" \| "resolve_req" \| "design" \| "plan" \| "execute" \| "summarize_execution" \| "review_code" \| "resolve_code" \| "deliver" | 是 | — |
| `role` | "host" \| "discussant" \| "design_author" \| "orchestrator" \| "executor" \| "reviewer_requirements" \| "reviewer_code" | 是 | — |
| `sessionId` | string | 是 | — |
| `thinking` | boolean | 否 | — |
| `turnId` | string | 否 | — |

## message（消息）

### `message.completed`

说明：消息完成（公开发言、总结、交接等）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `agentId` | string | 是 | — |
| `complete` | boolean | 是 | — |
| `contentRef` | string | 是 | — |
| `kind` | "speech" \| "round_summary" \| "execution_summary" \| "handoff" \| "analysis" | 是 | — |
| `messageId` | string | 是 | — |
| `ordinal` | integer | 是 | — |
| `preview` | string | 是 | — |
| `role` | "host" \| "discussant" \| "design_author" \| "orchestrator" \| "executor" \| "reviewer_requirements" \| "reviewer_code" | 是 | — |
| `roundNo` | integer | 否 | — |
| `seatPosition` | integer | 否 | — |
| `sessionId` | string | 是 | — |
| `speakerName` | string | 否 | — |
| `taskId` | string | 否 | — |
| `thinkingSummary` | boolean | 否 | — |
| `threadId` | string | 否 | — |
| `topicId` | string | 否 | — |
| `visibility` | "public" \| "private" | 是 | — |

### `message.delta`

说明：助手正文流增量

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `agentId` | string | 是 | — |
| `delta` | string | 是 | — |
| `messageId` | string | 是 | — |
| `offset` | integer | 是 | — |
| `role` | "host" \| "discussant" \| "design_author" \| "orchestrator" \| "executor" \| "reviewer_requirements" \| "reviewer_code" | 是 | — |
| `sessionId` | string | 是 | — |

## tool（工具调用）

### `tool.finished`

说明：工具调用结束

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `agentId` | string | 是 | — |
| `callId` | string | 是 | — |
| `errorCode` | string | 否 | — |
| `errorMessage` | string | 否 | — |
| `name` | string | 是 | — |
| `resultPreview` | string | 否 | — |
| `sessionId` | string | 是 | — |
| `status` | "ok" \| "error" \| "denied" \| "pending" \| "unknown" | 是 | — |
| `taskId` | string | 否 | — |
| `toolCallId` | string | 是 | — |

### `tool.requested`

说明：工具调用请求

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `agentId` | string | 是 | — |
| `argumentsPreview` | string | 是 | — |
| `callId` | string | 是 | — |
| `name` | string | 是 | — |
| `sessionId` | string | 是 | — |
| `summary` | string | 是 | — |
| `taskId` | string | 否 | — |
| `toolCallId` | string | 是 | — |

## meeting（会议与讨论）

### `agenda.set`

说明：设置本轮议程

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `cycleNo` | integer | 是 | — |
| `threadId` | string | 是 | — |
| `topics` | object{topicId, title, question, issueRefs}[] | 是 | — |

### `cycle.started`

说明：开始会议批次（复议共享 thread）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `cycleNo` | integer | 是 | — |
| `issueRefs` | string[] | 否 | — |
| `previousVersion` | string | 否 | — |
| `threadId` | string | 是 | — |

### `proposal.batch.closed`

说明：关闭方案批次

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `batchNo` | integer | 是 | — |
| `reason` | "feedback" \| "selected" | 是 | — |

### `proposal.batch.published`

说明：发布一批 1～3 个备选方案

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `batchNo` | integer | 是 | — |
| `items` | object{proposalId, title, contentRef, preview, recommended}[] | 是 | — |

### `proposal.selected`

说明：用户确认方案

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `batchNo` | integer | 是 | — |
| `proposalId` | string | 是 | — |
| `title` | string | 是 | — |

### `round.closed`

说明：一轮讨论总结

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `consensus` | string[] | 是 | — |
| `nextRoundNo` | integer | 否 | — |
| `openIssues` | string[] | 是 | — |
| `outcome` | "converged" \| "continue" \| "decision_required" | 是 | — |
| `roundNo` | integer | 是 | — |
| `summaryPreview` | string | 否 | — |
| `summaryRef` | string | 否 | — |
| `topicId` | string | 是 | — |

### `round.opened`

说明：开始一轮讨论

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `cycleNo` | integer | 否 | — |
| `order` | object{agentId, name, role}[] | 是 | — |
| `roundNo` | integer | 是 | — |
| `threadId` | string | 否 | — |
| `topicId` | string | 是 | — |

### `thread.created`

说明：创建会议线程

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `threadId` | string | 是 | — |

### `topic.closed`

说明：议题结束

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `decisionId` | string | 否 | — |
| `outcome` | "converged" \| "decided" | 是 | — |
| `topicId` | string | 是 | — |

### `topic.opened`

说明：开启议题

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `agendaIndex` | integer | 是 | — |
| `cycleNo` | integer | 是 | — |
| `order` | object{agentId, name, role}[] | 是 | — |
| `question` | string | 是 | — |
| `threadId` | string | 是 | — |
| `title` | string | 是 | — |
| `topicId` | string | 是 | — |

## interaction（人工交互）

### `decision.made`

说明：用户对议题作出不可变决定

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `decisionId` | string | 是 | — |
| `interactionId` | string | 是 | — |
| `optionId` | string | 否 | — |
| `supersedes` | string[] | 否 | — |
| `text` | string | 是 | — |
| `topicId` | string | 是 | — |

### `interaction.opened`

说明：打开需用户处理的一次性表单

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `interactionId` | string | 是 | — |
| `kind` | "clarification" \| "proposal" \| "topic_decision" \| "requirement_review" \| "code_review" | 是 | — |
| `payload` | Record<string, unknown> | 是 | — |
| `subjectId` | string | 是 | — |
| `subjectVersion` | integer | 是 | — |

### `interaction.resolved`

说明：表单被消费或关闭

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `answer` | Record<string, unknown> | 否 | — |
| `decisionId` | string | 否 | — |
| `interactionId` | string | 是 | — |
| `kind` | "clarification" \| "proposal" \| "topic_decision" \| "requirement_review" \| "code_review" | 是 | — |
| `reason` | string | 否 | — |
| `resolvedBy` | "user" \| "system" | 是 | — |
| `state` | "open" \| "resolved" \| "stale" \| "cancelled" | 是 | — |

### `review.resolved`

说明：用户对审查意见的处置

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `action` | "passed" \| "ignored" \| "revise" | 是 | — |
| `additions` | string[] | 否 | — |
| `artifactVersionId` | string | 否 | — |
| `changeSetId` | string | 否 | — |
| `cycleNo` | integer | 否 | — |
| `ignoredIssueIds` | string[] | 否 | — |
| `reviewId` | string | 是 | — |
| `scope` | "requirements" \| "code" | 是 | — |
| `selectedIssueIds` | string[] | 否 | — |

## artifact（产物与版本）

### `artifact.publish_failed`

说明：文档发布校验或写入失败

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `kind` | "requirements" \| "design" \| "tasks" | 是 | — |
| `reason` | string | 是 | — |

### `artifact.published`

说明：发布不可变文档版本并同步公开文件

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `artifactId` | string | 是 | — |
| `bodyRef` | string | 是 | — |
| `explanationRef` | string | 否 | — |
| `hash` | string | 是 | — |
| `kind` | "requirements" \| "design" \| "tasks" | 是 | — |
| `parentVersionId` | string | 否 | — |
| `path` | string | 是 | — |
| `publishState` | "published" \| "relocated" \| "versioned" | 是 | — |
| `sourceVersion` | string | 否 | — |
| `title` | string | 是 | — |
| `versionId` | string | 是 | — |
| `versionLabel` | string | 是 | — |
| `versionNo` | integer | 是 | — |

## review（审查）

### `review.submitted`

说明：审查者提交问题清单

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `artifactVersionId` | string | 否 | — |
| `artifactVersionLabel` | string | 否 | — |
| `changeSetId` | string | 否 | — |
| `issues` | object{issueId, location, title, impact, evidence, suggestion, severity, origin}[] | 是 | — |
| `reviewId` | string | 是 | — |
| `scope` | "requirements" \| "code" | 是 | — |
| `subjectVersion` | string | 是 | — |

## task（任务与信箱）

### `task.acknowledged`

说明：执行者确认当前任务版本

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `agentId` | string | 是 | — |
| `handoff` | string | 否 | — |
| `messageId` | string | 是 | — |
| `taskId` | string | 是 | — |
| `taskRevision` | integer | 是 | — |
| `understoodScope` | string[] | 是 | — |

### `task.changed`

说明：任务状态或版本变化

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `nodeId` | string | 否 | — |
| `ownerAgentId` | string | 否 | — |
| `reason` | string | 否 | — |
| `revision` | integer | 是 | — |
| `status` | "planned" \| "offered" \| "acknowledged" \| "ready" \| "running" \| "waiting_approval" \| "needs_clarification" \| "blocked" \| "done" \| "failed" \| "cancelled" | 是 | — |
| `taskId` | string | 是 | — |

### `task.handoff`

说明：执行者交接任务

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `agentId` | string | 是 | — |
| `changedPaths` | string[] | 是 | — |
| `handoffMessageId` | string | 否 | — |
| `refs` | string[] | 否 | — |
| `remaining` | string | 否 | — |
| `summary` | string | 是 | — |
| `taskId` | string | 是 | — |
| `taskRevision` | integer | 是 | — |

### `task.message`

说明：父子定向信件投递

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `bodyPreview` | string | 是 | — |
| `bodyRef` | string | 是 | — |
| `from` | string | 是 | — |
| `inboxSeq` | integer | 是 | — |
| `kind` | "assign" \| "revise" \| "ack" \| "question" \| "answer" \| "blocked" \| "progress" \| "handoff" \| "stop" \| "stopped" | 是 | — |
| `messageId` | string | 是 | — |
| `refs` | string[] | 否 | — |
| `replyTo` | string | 否 | — |
| `requiresReply` | boolean | 是 | — |
| `taskId` | string | 否 | — |
| `taskRevision` | integer | 否 | — |
| `to` | string | 是 | — |

### `task.plan.published`

说明：发布任务图与 task.md

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `graphVersion` | integer | 是 | — |
| `reason` | "initial" \| "fix" \| "revise" | 是 | — |
| `reviewId` | string | 否 | — |
| `taskDocVersion` | integer | 否 | — |
| `taskDocVersionId` | string | 否 | — |
| `tasks` | object{taskId, revision, title, objective, requirements, designRefs, dependencies, ownerAgentId, readPaths, writePaths, handoff, acceptanceNotes, priority, status, nodeId}[] | 是 | — |

## approval（审批）

### `approval.requested`

说明：请求 Shell 或初始化审批

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `agentId` | string | 否 | — |
| `approvalId` | string | 是 | — |
| `callId` | string | 否 | — |
| `command` | string | 是 | — |
| `cwd` | string | 是 | — |
| `kind` | "shell" \| "init" | 是 | — |
| `purpose` | string | 是 | — |
| `sessionId` | string | 否 | — |
| `taskId` | string | 否 | — |
| `taskRevision` | integer | 否 | — |
| `timeoutSec` | integer | 是 | — |
| `workspaceId` | string | 否 | — |

### `approval.resolved`

说明：审批处置

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `actor` | "user" \| "system" | 是 | — |
| `approvalId` | string | 是 | — |
| `decision` | "once" \| "deny" \| "all_for_run" \| "auto" | 否 | — |
| `reason` | string | 否 | — |
| `state` | "pending" \| "granted" \| "denied" \| "stale" \| "consumed" | 是 | — |

### `shell.policy.changed`

说明：运行级 Shell 审批策略变化

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `affectedApprovalIds` | string[] | 否 | — |
| `policy` | "ask" \| "allow_all" | 是 | — |

## command（命令执行）

### `command.exited`

说明：命令结束并记录结果

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `commandId` | string | 是 | — |
| `durationMs` | integer | 否 | — |
| `exitCode` | integer \| null | 是 | — |
| `outputPreview` | string | 否 | — |
| `outputRef` | string | 否 | — |
| `signal` | string \| null | 是 | — |
| `state` | "pending" \| "running" \| "exited" \| "failed" \| "timed_out" \| "cancelled" \| "unknown" | 是 | — |

### `command.output`

说明：命令输出片段

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `chunk` | string | 是 | — |
| `commandId` | string | 是 | — |
| `stream` | "stdout" \| "stderr" | 是 | — |
| `truncated` | boolean | 否 | — |

### `command.started`

说明：命令开始执行

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `agentId` | string | 否 | — |
| `approvalId` | string | 是 | — |
| `command` | string | 是 | — |
| `commandId` | string | 是 | — |
| `cwd` | string | 是 | — |
| `pid` | integer | 否 | — |
| `taskId` | string | 否 | — |

### `command.unknown`

说明：命令结果无法确认

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `commandId` | string | 是 | — |
| `reason` | string | 是 | — |

## changes（变更集）

### `changes.updated`

说明：记录一个文件变更集版本

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `baselineHead` | string \| null | 否 | — |
| `changeSetId` | string | 是 | — |
| `complete` | boolean | 是 | — |
| `counts` | object{added, modified, deleted, renamed, binary, unconfirmed} | 是 | — |
| `files` | object{fileId, path, changeType, oldPath, oldHash, newHash, oldSize, newSize, binary, truncated, source, diffRef}[] | 是 | — |
| `label` | string | 否 | — |
| `scannedAt` | string | 是 | — |
| `versionNo` | integer | 是 | — |

## delivery（交付）

### `delivery.recorded`

说明：冻结交付记录并释放运行名额

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `artifactVersions` | object{kind, versionNo, versionId, versionLabel}[] | 是 | — |
| `changeSetId` | string | 否 | — |
| `deliveryId` | string | 是 | — |
| `ignoredIssueIds` | string[] | 否 | — |
| `recordedAt` | string | 是 | — |
| `reviewIds` | string[] | 否 | — |
| `taskStatuses` | object{taskId, status, revision}[] | 否 | — |
| `verification` | object{testsRun, notes} | 否 | — |

## context（上下文压缩）

### `context.compacted`

说明：会话上下文压缩检查点

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `afterTokens` | integer | 是 | — |
| `agentId` | string | 是 | — |
| `beforeTokens` | integer | 是 | — |
| `checkpointId` | string | 是 | — |
| `fromOrdinal` | integer | 是 | — |
| `sessionId` | string | 是 | — |
| `toOrdinal` | integer | 是 | — |

## usage（用量）

### `usage.updated`

说明：模型用量结算

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `agentId` | string | 是 | — |
| `cachedTokens` | integer \| null | 否 | — |
| `inputTokens` | integer | 是 | — |
| `modelRef` | object{providerId, modelId, effort} | 是 | — |
| `outputTokens` | integer | 是 | — |
| `requestId` | string | 是 | — |
| `sessionId` | string | 是 | — |

---

来源：`packages/contracts/src/domain/events.ts`（`EVENT_DEFS`/`EVENT_DEF_MAP`）；再生成命令：pnpm docs:generate；请勿手工编辑。
