---
title: "team · 任务调度与信箱"
kind: package-reference
status: decided
summary: "本包管理单次运行的任务图、收件箱与改派。编排器与执行者通过它分配工作和确认范围。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# team · 任务调度与信箱

本包管理单次运行的任务图、收件箱与改派。编排器与执行者通过它分配工作和确认范围。

## 实现位置与公开出口

- 实现：`packages/team/src/plan.ts`（`validateTaskPlan`、`computeTodoOrder`、`blockedTasks`）、`schedule.ts`（`selectReadyTasks`/`planReadyTasks`）、`messages.ts`（`nextInboxSeq`、`validateMessageTransition`、`freezeOnMessage`、`applyMessageToTask`）、`scopes.ts`（范围规范化/重叠/租约，与 workspace 同规则独立实现）。
- 公开出口：`@se-workflow/team`（`src/index.ts`）；纯逻辑，仅依赖 `@se-workflow/contracts`，不访问文件、SQLite、HTTP 或进程。
- 设计契约映射：`submitPlan`/`dispatch`/`acknowledge`/`revise`/`deliver`/`handoff` 由本包的校验/调度/消息状态函数与 `apps/server/src/tool-exec.ts`、`runtime.ts` 的落库与派工接线共同实现；本包不直接写数据库或发事件。
- 调用方：`apps/server/src/tool-exec.ts`（`submit_task_plan`、`revise_task`、通信类工具）、`apps/server/src/runtime.ts`（调度、租约与消息注入）。

## 对外操作

- submitPlan 接收图和上游版本，返回 graphVersion，非法依赖返回可定位的任务 ID。（`validateTaskPlan`：`initial`/`fix`/`revise` 模式；fix 只追加新任务，无新任务报 `FIX_WITHOUT_NEW_TASK`；环返回完整环路径。）
- dispatch 结合依赖、并发槽和范围租约产生派工信件。角色进程的创建交给 core。（`selectReadyTasks` 返回 `ready`/`waiting` 原因/槽位；`waiting_approval` 不占范围与 owner，仍占并发计数由调用方传入 `runningCount` 决定。）
- deliver 根据调用者身份与目标关系持久投递，返回 messageId 和收件人序号。（`nextInboxSeq`/`compareInboxMessages`；实际落库在 storage 的 `inbox`/`receipts`。）
- acknowledge 记录执行者对指定修订的业务确认。已读、旧确认、重试回包不能代替当前确认。（`applyMessageToTask`：`ack` 写入 `ackRevision`；`schedule` 要求 `acknowledgedRevision === revision`。）
- revise 冻结旧授权，等安全边界后切换修订并通知关联任务。（`applyMessageToTask` 的 `revise`：revision 递增、`status:'offered'`、清空旧确认/冻结/stopping；`selectReadyTasks` 据此不再启动旧版本。）
- handoff 记录变更及下游须知。完成事件使后续任务重新评估就绪条件。（`handoff` → `done`；`blockedTasks` 依据 failed/cancelled 依赖传递阻塞。）

## 依赖与配置

依赖工作区租约端口、事务、时钟及事件端口。最大并发与答复提醒设置见[设置目录](../../docs/reference/configuration.md)。本包不直接访问文件，不启动 Shell，也不持有 HTTP 连接。调度为纯函数：`maxWorkers` 默认 3（非法抛错），`paused` 时 `ready` 恒为空且 `available=0`。任务负责人合法性（仅 `orchestrator` 或执行者 Agent）由 `apps/server/src/tool-exec.ts` 的 `validateTaskOwners` 在提交/修订任务时校验；`scheduler.replyReminderSec` 目前仅随运行冻结，尚未实现超时自动提醒。

## 模型可见行为

编排器能分配任务、查看状态、回应子 Agent 和修改计划。执行者只看自己的派工、相关交接、授权的上游文档和与编排器的通信。越权收件、重复交接和过期修订返回结构化工具错误。收到需要回答的问题时协调者会被唤醒。路由由 `validateMessageTransition` 限制为父子双向；`ack` 必须经 `ack_assignment`，`handoff` 仅 `handoff` 工具，`report_blocked` 仅 `blocked`；旧 revision 一律 `STALE_TASK`。

## 失败与限制

暂停保留未读消息和待确认的修订。取消撤销租约并终止派工。系统无法通过消息保证外部进程遵守文件范围，因此命令由独占执行通道管理。验证至少覆盖错收件人、重复投递、修改范围、等待互锁、并发上限及恢复。实现限制：等待原因只有 `dependencies`/`resources`/`owner_busy`/`not_acknowledged` 四类，细因写在 `detail`；重命名/内容同时变化的文件不会识别为 `renamed`（属于 workspace 变更检测，不是本包）。参阅[执行设计](../../docs/subsystems/execution.md)。

## 测试入口

- `packages/team/tests/plan.spec.ts`（图校验、环、fix/revise、拓扑）、`schedule.spec.ts`（并行、写写/写读排队、owner 独占、确认、暂停、阻塞）、`messages.spec.ts`（信箱排序、路由、冻结/解冻、确认/改派/终止/交接、完整协作时序）、`scopes.spec.ts`（范围与租约）。
- 运行：`./node_modules/.bin/vitest run packages/team`；验收映射：A09、A10、A11、A12、A24。

[能力包索引](../README.md) · [相关规范](../../docs/subsystems/execution.md) · [验收矩阵](../../docs/development/acceptance.md)
