import type { ModelMessage } from '@se-workflow/contracts'
import { estimateMessagesTokens } from './estimate.js'

/**
 * 历史压缩区间规划（纯函数）。
 *
 * 以「完整对话单元」划界：
 * - assistant 消息与其后紧随的 role='tool' 结果属于同一单元（assistant 的整组工具调用、
 *   对应结果不可拆；没有前置 assistant 的连续 tool 消息也归为一组）；
 * - 其他消息（system/user/assistant 无工具）各为一个单元；
 * - 开头的 system 消息（以及调用方指定的 keepPrefix 条前缀消息）永不进入摘要区间。
 *
 * 超过触发阈值后，从尾向前保留约 retainTokens 的完整单元（至少保留最近 1 个单元），
 * 返回待摘要区间 [fromIndex, toIndex)：fromIndex 为前缀之后，toIndex 为保留后缀起点。
 * 保留前缀与末尾，摘要区间内不会出现被拆开的工具调用对。
 *
 * 若总估算 <= triggerTokens → needed:false（未超阈值）。
 * 若已超阈值但没有任何可摘要区间（前缀/必需材料过大，或全部非前缀消息都在保留目标内，
 * 或只有一个不可拆分的巨大单元）→ needed:false 且 overTrigger:true、reason:'nothing_to_summarize'，
 * 由 server 按“不可压缩/按章节拆分”提示，而不是丢弃必需材料。
 */

export interface CompactionOptions {
  /** 动态历史达到该估算值即开始整理（通常取 computeBudget().triggerAt）。 */
  triggerTokens: number
  /** 从尾向前保留的近期原文目标（通常取 computeBudget().retainTokens）。 */
  retainTokens: number
  /** 仅对回传历史推理的请求计入推理长度。 */
  includeReasoning?: boolean
  /** 额外保留的开头消息条数；缺省只保留开头连续的 system 消息。 */
  keepPrefix?: number
}

export interface ConversationUnit {
  /** 单元起始消息下标（含）。 */
  start: number
  /** 单元结束消息下标（不含）。 */
  end: number
  /** 单元的 token 估算。 */
  tokens: number
}

export interface CompactionPlan {
  /** true 表示存在非空待摘要区间 [fromIndex, toIndex)，可以发起摘要调用。 */
  needed: boolean
  /** 总估算是否超过 triggerTokens（needed:false 时用于区分“未超阈值”与“超了但不可压缩”）。 */
  overTrigger: boolean
  totalTokens: number
  /** 前缀消息条数（开头 system + keepPrefix，且不会拆开工具对）。 */
  prefixCount: number
  prefixTokens: number
  /** 待摘要区间起点（含）。needed:false 时为 0 或 prefixCount。 */
  fromIndex: number
  /** 待摘要区间终点（不含）；等于保留后缀的起点。 */
  toIndex: number
  /** 待摘要区间的 token 估算（摘要调用的输入规模参考）。 */
  summaryTokens: number
  /** 保留后缀（toIndex 之后）的 token 估算。 */
  retainedTokens: number
  reason?: 'within_trigger' | 'nothing_to_summarize'
}

/**
 * 把检查点切分点对齐到「完整工具调用组」之后。
 *
 * 检查点覆盖 ordinal <= toOrdinal，剩余历史从 toOrdinal + 1 开始投影给模型。
 * 若切点落在「带 toolCalls 的 assistant 与其 tool 结果之间」或连续 tool 组中间，
 * 则剩余历史的首条会是孤立 tool 消息，模型接口（如 DeepSeek）会拒绝整次请求
 * （Messages with role 'tool' must be a response to a preceding message with 'tool_calls'）。
 * 本函数把切点向后推进到紧随其后的连续 tool 末尾，使切点之后不再以 tool 开头，
 * 从而保证被摘要覆盖的 assistant 与它的工具结果同侧、不会拆散调用对。
 *
 * rows 需按 ordinal 升序；返回对齐后的 ordinal（<= rows 最后一条的 ordinal）。
 */
export function alignOrdinalAfterToolGroup(
  rows: readonly { ordinal: number; role: string }[],
  ordinal: number,
): number {
  let aligned = ordinal
  let index = rows.findIndex((r) => r.ordinal > ordinal)
  while (index !== -1 && rows[index].role === 'tool') {
    aligned = rows[index].ordinal
    index += 1
  }
  return aligned
}

/**
 * 丢弃没有配对前置 assistant.toolCalls 的孤立 tool 消息。
 *
 * 用于从持久化历史投影给模型前的防御性清洗：即使旧检查点或中断/恢复留下了
 * 切在工具组中间的坏数据，也不会把孤立 tool 消息发给模型导致整次请求被拒。
 * 配对规则：最近一条 assistant 的 toolCalls.callId 集合内的 tool 消息按序消费；
 * 遇到 user/system 消息或新的 assistant 时重置待配对集合。
 */
export function dropOrphanToolMessages(messages: readonly ModelMessage[]): ModelMessage[] {
  const result: ModelMessage[] = []
  let pending = new Set<string>()
  for (const message of messages) {
    if (message.role === 'tool') {
      const id = message.toolCallId
      if (id !== undefined && id !== '' && pending.has(id)) {
        pending.delete(id)
        result.push(message)
      }
      continue
    }
    pending = message.role === 'assistant'
      ? new Set((message.toolCalls ?? []).map((call) => call.callId))
      : new Set()
    result.push(message)
  }
  return result
}

/**
 * 丢弃「assistant 带 toolCalls，但紧随其后的 tool 结果未收齐」的整组消息。
 *
 * 运行暂停/恢复时的状态注入、任务中断或检查点切分，可能把 user 消息插进尚未收齐结果的
 * 工具组中间，导致投影给模型的请求里 assistant.tool_calls 多于后续 tool 消息数量，
 * 被严格校验的模型接口以 `insufficient tool messages following tool_calls message` 拒绝。
 * 与 dropOrphanToolMessages 串联使用，可保证投影中每个工具组都完整配对。
 */
export function dropIncompleteToolCalls(messages: readonly ModelMessage[]): ModelMessage[] {
  const result: ModelMessage[] = []
  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i]
    const calls = message.role === 'assistant' ? (message.toolCalls ?? []) : []
    if (calls.length === 0) {
      result.push(message)
      continue
    }
    const expected = new Set(calls.map((call) => call.callId))
    let j = i + 1
    const got = new Set<string>()
    while (j < messages.length && messages[j].role === 'tool') {
      const id = messages[j].toolCallId
      if (id && expected.has(id)) got.add(id)
      j += 1
    }
    const complete = expected.size === calls.length
      && (j - i - 1) === expected.size
      && [...expected].every((id) => got.has(id))
    if (complete) {
      result.push(message)
      for (let k = i + 1; k < j; k += 1) result.push(messages[k])
    }
    i = j - 1
  }
  return result
}

/** 开头连续 system 消息的数量。 */
export function leadingSystemCount(messages: readonly ModelMessage[]): number {
  let count = 0
  while (count < messages.length && messages[count].role === 'system') count += 1
  return count
}

/**
 * 解析前缀条数：至少保留开头连续 system 消息，再取 keepPrefix 的较大值；
 * 若前缀边界落在工具调用组中间（下一条是 tool 且它前面的 assistant/tool 已在前缀内），
 * 向后扩展到工具组结束，避免拆散调用对。
 */
export function resolvePrefixCount(messages: readonly ModelMessage[], keepPrefix?: number): number {
  const systemCount = leadingSystemCount(messages)
  const explicit = typeof keepPrefix === 'number' && Number.isFinite(keepPrefix) ? Math.max(0, Math.floor(keepPrefix)) : 0
  let count = Math.min(messages.length, Math.max(systemCount, explicit))
  while (
    count > 0 &&
    count < messages.length &&
    messages[count].role === 'tool' &&
    (messages[count - 1].role === 'assistant' || messages[count - 1].role === 'tool')
  ) {
    count += 1
  }
  return count
}

/** 把 prefixCount 之后的消息切成不可拆的对话单元。 */
export function splitConversationUnits(messages: readonly ModelMessage[], prefixCount = 0, includeReasoning = false): ConversationUnit[] {
  const units: ConversationUnit[] = []
  let index = Math.max(0, Math.min(prefixCount, messages.length))
  while (index < messages.length) {
    let end = index + 1
    if (messages[index].role === 'assistant' || messages[index].role === 'tool') {
      while (end < messages.length && messages[end].role === 'tool') end += 1
    }
    units.push({
      start: index,
      end,
      tokens: estimateMessagesTokens(messages.slice(index, end), includeReasoning),
    })
    index = end
  }
  return units
}

export function planCompaction(
  messages: readonly ModelMessage[],
  options: CompactionOptions,
): CompactionPlan {
  const { triggerTokens, retainTokens } = options
  if (typeof triggerTokens !== 'number' || !Number.isFinite(triggerTokens) || triggerTokens < 0) {
    throw new RangeError('triggerTokens 必须是非负有限数字')
  }
  if (typeof retainTokens !== 'number' || !Number.isFinite(retainTokens) || retainTokens < 0) {
    throw new RangeError('retainTokens 必须是非负有限数字')
  }

  const totalTokens = estimateMessagesTokens(messages, options.includeReasoning)
  const prefixCount = resolvePrefixCount(messages, options.keepPrefix)
  const prefixTokens = estimateMessagesTokens(messages.slice(0, prefixCount))
  const overTrigger = totalTokens > triggerTokens

  if (!overTrigger) {
    return {
      needed: false,
      overTrigger: false,
      totalTokens,
      prefixCount,
      prefixTokens,
      fromIndex: 0,
      toIndex: 0,
      summaryTokens: 0,
      retainedTokens: 0,
      reason: 'within_trigger',
    }
  }

  const units = splitConversationUnits(messages, prefixCount, options.includeReasoning)
  if (units.length === 0) {
    return {
      needed: false,
      overTrigger: true,
      totalTokens,
      prefixCount,
      prefixTokens,
      fromIndex: prefixCount,
      toIndex: prefixCount,
      summaryTokens: 0,
      retainedTokens: 0,
      reason: 'nothing_to_summarize',
    }
  }

  // 从尾向前：至少保留最近 1 个单元；继续向前加入单元，直到再加入就会超过 retainTokens 目标
  let startUnit = units.length - 1
  let retainedTokens = units[startUnit].tokens
  for (let unitIndex = units.length - 2; unitIndex >= 0; unitIndex -= 1) {
    const unit = units[unitIndex]
    if (retainedTokens + unit.tokens <= retainTokens) {
      retainedTokens += unit.tokens
      startUnit = unitIndex
    } else {
      break
    }
  }
  const toIndex = units[startUnit].start
  const fromIndex = prefixCount

  if (toIndex <= fromIndex) {
    // 已超阈值，但所有非前缀消息都在保留目标内（或只有一个不可拆单元）：没有可安全摘要的区间
    return {
      needed: false,
      overTrigger: true,
      totalTokens,
      prefixCount,
      prefixTokens,
      fromIndex,
      toIndex,
      summaryTokens: 0,
      retainedTokens,
      reason: 'nothing_to_summarize',
    }
  }

  const summaryTokens = estimateMessagesTokens(messages.slice(fromIndex, toIndex), options.includeReasoning)
  return {
    needed: true,
    overTrigger: true,
    totalTokens,
    prefixCount,
    prefixTokens,
    fromIndex,
    toIndex,
    summaryTokens,
    retainedTokens,
  }
}
