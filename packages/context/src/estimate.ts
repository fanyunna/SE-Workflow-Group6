import type { ModelMessage } from '@se-workflow/contracts'

/**
 * 上下文 token 估算（纯函数、确定性、可复算）。
 *
 * 估算约定（docs/subsystems/runtime.md「预算与压缩」）：
 * - CJK 字符（汉字、假名、谚文、全角标点）约 1 token/字；
 * - 其他字符（拉丁字母、数字、空白、符号、emoji 等）约 4 字符/token；
 * - 结果向上取整；空串为 0。
 * 这是保守估算而非供应商真实分词器：用于预算、阈值与压缩边界，不用于计费。
 */

/** CJK 及全角标点范围（按码点判断）。 */
export const CJK_CHAR_RE = /[\u3000-\u303F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF\uFF00-\uFFEF]/

/** 每条消息的角色与格式开销（近似值）。 */
export const MESSAGE_OVERHEAD_TOKENS = 4
/** 每个工具调用（id、name、arguments 与结构）的额外开销。 */
export const TOOL_CALL_OVERHEAD_TOKENS = 8

/** 估算一段文本的 token 数：CJK 约 1 token/字，其他约 4 字符/token。 */
export function estimateTokens(text: string): number {
  if (typeof text !== 'string' || text.length === 0) return 0
  let cjk = 0
  let other = 0
  // 按 Unicode 码点遍历，避免把 emoji 等代理对拆成两个字符
  for (const char of text) {
    if (CJK_CHAR_RE.test(char)) cjk += 1
    else other += 1
  }
  return Math.ceil(cjk + other / 4)
}

/**
 * 估算消息数组的 token 数。
 *
 * 计入：每条消息的固定开销 + 正文（content）+ 工具调用名称与参数（toolCalls）；
 * role=tool 的消息额外计入 toolCallId 与 name 的少量开销。
 * 仅当调用方确认请求会回传推理时，将其长度计入预算。
 */
export function estimateMessagesTokens(messages: readonly ModelMessage[], includeReasoning = false): number {
  let total = 0
  for (const message of messages) {
    total += MESSAGE_OVERHEAD_TOKENS + estimateTokens(message.content ?? '')
    if (includeReasoning && message.role === 'assistant') {
      const reasoning = message.private?.reasoningContent ?? message.private?.reasoning_content
      if (typeof reasoning === 'string') total += estimateTokens(reasoning)
    }
    if (message.role === 'tool') {
      total += 2 + estimateTokens(message.toolCallId ?? '') + estimateTokens(message.name ?? '')
    }
    if (message.toolCalls !== undefined) {
      for (const call of message.toolCalls) {
        total +=
          TOOL_CALL_OVERHEAD_TOKENS +
          estimateTokens(call.callId) +
          estimateTokens(call.name) +
          estimateTokens(call.arguments)
      }
    }
  }
  return total
}
