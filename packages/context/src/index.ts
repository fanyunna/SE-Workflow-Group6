/**
 * @se-workflow/context 公开出口：上下文预算与压缩的纯函数集合。
 *
 * 典型调用顺序（server / agents 接线时）：
 *   1. 用 estimateTokens / estimateMessagesTokens 估算固定前缀（system + 必需材料 + 工具定义）
 *      与历史消息；
 *   2. computeBudget({window, maxOutput, prefixTokens, safetyTokens}) 得到 B / triggerAt / retainTokens；
 *      B <= 0（fits:false）→ 停止请求并提示调整模型或按章节拆分，不强行删除用户裁决；
 *   3. 动态历史超过 triggerAt 时：先 trimLongToolOutputs 裁剪超长工具输出并重新估算（优先于摘要）；
 *   4. 仍超阈值 → planCompaction 选区间；needed:true 时用 buildSummaryRequestMessages 生成
 *      无工具摘要请求（tools 用 SUMMARY_TOOLS），摘要成功后再估算；
 *   5. 新会话/恢复时用 buildContextMessages 装配 system + 检查点摘要说明 + 历史 + 本轮注入。
 *
 * 本包只依赖 @se-workflow/contracts 与纯计算，不读写文件、不访问网络、不依赖时钟/随机数。
 */
export {
  CJK_CHAR_RE,
  MESSAGE_OVERHEAD_TOKENS,
  TOOL_CALL_OVERHEAD_TOKENS,
  estimateMessagesTokens,
  estimateTokens,
} from './estimate.js'
export {
  DEFAULT_RETAIN_RATIO,
  DEFAULT_TRIGGER_RATIO,
  computeBudget,
  type BudgetInput,
  type BudgetResult,
} from './budget.js'
export {
  trimLongToolOutputs,
  type TrimLongToolOutputsOptions,
  type TrimLongToolOutputsResult,
} from './trim.js'
export {
  alignOrdinalAfterToolGroup,
  dropIncompleteToolCalls,
  dropOrphanToolMessages,
  leadingSystemCount,
  planCompaction,
  resolvePrefixCount,
  splitConversationUnits,
  type CompactionOptions,
  type CompactionPlan,
  type ConversationUnit,
} from './compaction.js'
export {
  CHECKPOINT_HEADER,
  SUMMARY_SYSTEM_PROMPT,
  SUMMARY_TOOLS,
  buildContextMessages,
  buildSummaryRequestMessages,
  type BuildContextInput,
  type CheckpointInput,
  type ContextCheckpoint,
} from './prompts.js'
