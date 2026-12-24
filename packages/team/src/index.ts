/**
 * @se-workflow/team 公开出口（纯逻辑，无 I/O、无 SQLite、无 HTTP，仅依赖 contracts）。
 *
 * 包职责：
 * - 任务范围规范化/冲突判定/租约授予（与 workspace 同一规则，独立实现并用单测锁定）；
 * - 任务图校验（validateTaskPlan：ID/依赖/自环/环/owner/scope/fix 轮至少一个新任务）；
 * - 调度（selectReadyTasks / planReadyTasks：依赖、确认版本、owner 独占、范围租约、并发槽、暂停、优先级/拓扑）；
 * - 拓扑序与阻塞任务（computeTodoOrder / blockedTasks）；
 * - 信箱（nextInboxSeq / sortInboxMessages）、消息路由校验（validateMessageTransition）、
 *   冻结判定（freezeOnMessage）与消息对任务状态的影响（applyMessageToTask）。
 */
export * from './scopes.js'
export * from './plan.js'
export * from './schedule.js'
export * from './messages.js'
