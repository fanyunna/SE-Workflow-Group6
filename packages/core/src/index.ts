/**
 * @se-workflow/core 公开出口：Agent 回合执行循环（runAgentTurn）。
 *
 * 接口见 .agent/PLAN.md「core 回合接口」；本包只依赖 @se-workflow/contracts，
 * 不依赖 llm / context / test-support，也不直接访问文件、数据库、网络或时钟（sleep 可注入）。
 *
 * 接线要点（详见 .agent/NOTES-runtime.md）：
 * - requestId 与 assistant messageId 同值：每次 llm.stream 尝试调用 hooks.nextMessageId() 一次；
 * - 重试（含 429/断流/截断）会为新尝试生成新 id，上一尝试的 partial 以 complete:false 保存且不进入后续上下文；
 * - 工具调用顺序执行：emit tool.requested → toolExecutor → saveToolResult → emit tool.finished；
 *   `toolCallId` 取稳定 `callId`（缺失时生成 call_<messageId>_<index>），`status` 仅由 ToolResult 判定；
 * - pending：当前调用只发 finished(pending)、不保存；同消息后续调用逐个保存 SKIPPED_PENDING 错误结果并补齐
 *   requested/finished 后返回 waiting；
 * - terminate：保存结果后返回 completed（reason:'tool_terminate'）；
 * - 恢复：末尾 assistant 未配对调用先执行；findExistingToolResult 命中时纯复用（不执行/不保存/不发事件）；
 * - 连续相同 (name+arguments)：第 3 次返回 TOOL_STALLED 工具错误并继续；第 4 次保存错误结果后 failed TOOL_STALLED；
 * - maxSteps 按实际 llm.stream 请求次数计（重试占步）；默认 16；
 * - 失败/截断/取消都会 saveAssistantMessage（complete:false，content 可为空串，errorCode 说明原因）；
 * - hooks 抛异常 → failed errorCode=INTERNAL，不重试；
 * - reasoning.delta 只收进 assistant 的 private.reasoningContent，不进入任何公开事件。
 */
export { CORE_ERROR_CODES, CORE_TURN_DEFAULTS, runAgentTurn } from './run.js'
export type {
  AgentTurnHooks,
  AgentTurnInput,
  AgentTurnResult,
  ExistingToolResult,
  ToolOutcome,
} from './types.js'
export {
  PREVIEW_LIMIT,
  clipPreview,
  makeArgumentsPreview,
  redactArguments,
  redactSensitiveText,
  sanitizePreview,
} from './preview.js'
