import type { ModelMessage } from '@se-workflow/contracts'

/**
 * 超长工具输出裁剪（预算不足时优先于摘要执行）。
 *
 * 只处理 role='tool' 的消息：把超过 maxChars 的正文投影为「开头 + 截断说明 + 结尾」，
 * 完整内容由 server 按保留策略存放并在截断说明中提示“见工具结果记录”。
 * assistant / user / system 一律不裁剪；工具调用对（assistant.toolCalls 与其后的 tool 结果）
 * 保持原样成对存在，只缩短 tool 正文。返回新数组，不修改入参。
 */

export interface TrimLongToolOutputsOptions {
  /** 单条 tool 输出允许保留的最大字符数（按 JS 字符串长度，即 UTF-16 码元）。 */
  maxChars: number
}

export interface TrimLongToolOutputsResult {
  messages: ModelMessage[]
  /** 被裁剪的 tool 消息数量。 */
  trimmedCount: number
}

/** 构造截断说明；正文长度与上限都写进说明，便于回放与排查。 */
function buildMarker(originalLength: number): string {
  return `\n…[工具输出过长已截断：原 ${originalLength} 字符，仅保留开头与结尾，完整内容见工具结果记录]…\n`
}

const SHORT_MARKER = '\n…[截断]…\n'

/** 把正文裁成 开头 + 截断说明 + 结尾，总长度不超过 maxChars。 */
function trimContent(content: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  if (content.length <= maxChars) return content
  if (maxChars <= 2) return `${content.slice(0, Math.max(0, maxChars - 1))}…`
  const marker = buildMarker(content.length)
  const useMarker = maxChars >= marker.length + 16 ? marker : SHORT_MARKER
  const remaining = maxChars - useMarker.length
  if (remaining < 2) {
    // 上限连截断说明都放不下：退化为纯截断
    return `${content.slice(0, maxChars - 1)}…`
  }
  const headLength = Math.ceil(remaining / 2)
  const tailLength = remaining - headLength
  return `${content.slice(0, headLength)}${useMarker}${content.slice(content.length - tailLength)}`
}

export function trimLongToolOutputs(
  messages: readonly ModelMessage[],
  options: TrimLongToolOutputsOptions,
): TrimLongToolOutputsResult {
  const maxChars = options.maxChars
  if (typeof maxChars !== 'number' || !Number.isFinite(maxChars) || maxChars < 0) {
    throw new RangeError('maxChars 必须是非负有限数字')
  }
  let trimmedCount = 0
  const next: ModelMessage[] = messages.map((message) => {
    if (message.role !== 'tool') return message
    if (message.content.length <= maxChars) return message
    trimmedCount += 1
    return { ...message, content: trimContent(message.content, maxChars) }
  })
  return { messages: next, trimmedCount }
}
