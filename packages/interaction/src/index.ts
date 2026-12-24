/**
 * @se-workflow/interaction 公开出口（纯状态与校验 helpers，无 I/O、无 SQLite、无 HTTP，仅依赖 contracts）。
 *
 * 包职责：
 * - 业务表单：createInteractionState / canAnswer / transitionInteraction（一次消费、版本与对象失效、kind 校验）；
 * - 回答校验：validateClarificationAnswer / validateProposalAnswer / validateTopicDecisionAnswer / validateReviewAnswer；
 * - 审批：approvalFingerprint（命令指纹）、applyApprovalDecision（once/deny/all_for_run）、
 *   grantPolicyChange / revokePolicyChange（运行级 allow_all 开关）、markConsumed（只消费一次）、
 *   staleApprovalsOnRestart（重启/取消/结束清理，策略复位 ask）。
 *
 * 错误约定：状态类失败 `{ok:false, errorCode:'STALE_INTERACTION'|'APPROVAL_NOT_GRANTED', ...}`；
 * 回答内容校验失败 `{ok:false, errorCode:'INVALID_OPTION', message, key?/field?}`；通过时返回规范化 value。
 */
export * from './forms.js'
export * from './approvals.js'
