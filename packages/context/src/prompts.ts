import type { ModelMessage, ToolDef } from '@se-workflow/contracts'

/**
 * 摘要请求与上下文装配（纯函数）。
 *
 * 摘要请求是独立、无工具、无业务提交权的调用：只返回 system + user 两条纯文本消息，
 * 不携带 toolCalls、不携带 tools 结构（调用方使用 SUMMARY_TOOLS / 空 tools 数组）。
 * 摘要只覆盖「已完成目标、限制、证据位置、未决问题、任务进度、下一步」，不编造；
 * 关键裁决不依赖摘要复述——server 每轮把结构化 decisions 作为 injections 重新注入，
 * 追加在摘要与历史之后。
 */

/** 摘要调用的 system 提示词（导出便于测试与文档同步）。 */
export const SUMMARY_SYSTEM_PROMPT = [
  '你是上下文压缩器。请把用户给出的早期对话记录压缩成一份可供后续回合继续工作的摘要。',
  '必须覆盖以下六项，并按小节清楚列出：',
  '1. 已完成目标：已经达成或已产出的结论、产物与决定编号；',
  '2. 限制与约束：用户明确要求、禁止事项、已确认裁决与硬性边界；',
  '3. 证据位置：文件路径、需求/设计/任务编号、命令或工具结果引用；',
  '4. 未决问题：尚未回答、存在分歧或等待用户裁决的事项；',
  '5. 任务进度：已完成、进行中、被阻塞的步骤或任务；',
  '6. 下一步：后续回合应继续做什么。',
  '规则：只依据给定对话记录，不编造未出现的事实、决定、文件或测试结果；不确定时写“未提及”。',
  '保留关键编号、路径与用户裁决原文。不要调用工具，也不要输出工具调用；只输出 Markdown 摘要正文。',
].join('\n')

/** 摘要调用应使用的工具列表（空：摘要请求无工具、无业务提交权）。 */
export const SUMMARY_TOOLS: ToolDef[] = []

/** 渲染一条消息为摘要输入中的纯文本块（不暴露 ModelMessage.private 推理字段）。 */
function renderMessage(message: ModelMessage, index: number): string {
  const headerParts = [`[${index + 1}]`, `role=${message.role}`]
  if (message.role === 'tool') {
    if (message.name !== undefined) headerParts.push(`name=${message.name}`)
    if (message.toolCallId !== undefined) headerParts.push(`toolCallId=${message.toolCallId}`)
    if (message.isError === true) headerParts.push('isError=true')
  }
  const lines: string[] = [`=== ${headerParts.join(' ')} ===`]
  const content = message.content ?? ''
  if (content !== '') lines.push(content)
  if (message.toolCalls !== undefined && message.toolCalls.length > 0) {
    for (const call of message.toolCalls) {
      lines.push(`[工具调用] name=${call.name} callId=${call.callId} arguments=${call.arguments}`)
    }
  }
  if (content === '' && (message.toolCalls === undefined || message.toolCalls.length === 0)) {
    lines.push('（空消息）')
  }
  return lines.join('\n')
}

/**
 * 构造摘要请求消息：system（压缩器要求）+ user（待摘要区间的纯文本记录）。
 * 返回的消息不含 toolCalls 字段，也不含 role='tool' 消息；调用方不应附带任何工具定义。
 */
export function buildSummaryRequestMessages(messagesToSummarize: readonly ModelMessage[]): ModelMessage[] {
  const header = `以下是需要压缩的早期对话记录（共 ${messagesToSummarize.length} 条消息，按时间顺序）。请按要求输出摘要：`
  const body =
    messagesToSummarize.length === 0
      ? '（待摘要区间为空：没有可压缩的历史消息，请只输出“无历史内容可摘要”。）'
      : messagesToSummarize.map((message, index) => renderMessage(message, index)).join('\n\n')
  return [
    { role: 'system', content: SUMMARY_SYSTEM_PROMPT },
    { role: 'user', content: `${header}\n\n${body}` },
  ]
}

/** 检查点输入：字符串摘要，或带元数据的对象（来自 server 的持久化检查点）。 */
export interface ContextCheckpoint {
  summary: string
  checkpointId?: string
  fromOrdinal?: number
  toOrdinal?: number
}

export type CheckpointInput = string | ContextCheckpoint | null | undefined

export interface BuildContextInput {
  /** 固定角色/阶段提示词，放在最前面的 system 消息。 */
  systemPrompt: string
  /** 已生效的上下文压缩检查点摘要；没有则不生成摘要说明消息。 */
  checkpoint?: CheckpointInput
  /** 检查点之后保留的历史（原样拼入；role=tool 等消息保留）。 */
  history: readonly ModelMessage[]
  /** 本轮注入（如每轮重新注入的用户裁决 decisions）；字符串按 user 消息追加在末尾。 */
  injections?: ReadonlyArray<string | ModelMessage>
  /** 摘要说明消息的角色，默认 'system'（与固定提示词分离，避免被误当作用户新输入）。 */
  checkpointRole?: 'system' | 'user'
}

/** 摘要说明消息的固定抬头（明确其只是背景，不替代用户裁决与约束）。 */
export const CHECKPOINT_HEADER =
  '【历史会话摘要（系统压缩生成，仅作背景参考，不替代用户裁决、明确约束与已确认决定）】'

function normalizeSummary(checkpoint: CheckpointInput): string | undefined {
  if (checkpoint === null || checkpoint === undefined) return undefined
  const summary = typeof checkpoint === 'string' ? checkpoint : checkpoint.summary
  if (typeof summary !== 'string') return undefined
  const trimmed = summary.trim()
  return trimmed === '' ? undefined : trimmed
}

/**
 * 装配一次模型请求的消息上下文：
 *   systemPrompt +（有检查点时的摘要说明）+ 检查点之后的 history + injections（末尾追加）。
 *
 * - 摘要说明位于历史之前、固定 system 之外，便于后续请求只投影有效检查点与新增历史；
 * - injections 始终追加在最后（即使已有摘要），因此关键裁决不会只存在于摘要里；
 * - 不修改入参；history 中的 role='tool'、assistant.toolCalls 等原样保留。
 */
export function buildContextMessages(input: BuildContextInput): ModelMessage[] {
  const messages: ModelMessage[] = []
  const systemPrompt = typeof input.systemPrompt === 'string' ? input.systemPrompt : ''
  if (systemPrompt !== '') messages.push({ role: 'system', content: systemPrompt })

  const summary = normalizeSummary(input.checkpoint)
  if (summary !== undefined) {
    messages.push({
      role: input.checkpointRole ?? 'system',
      content: `${CHECKPOINT_HEADER}\n${summary}`,
    })
  }

  for (const message of input.history) messages.push(message)

  for (const injection of input.injections ?? []) {
    if (typeof injection === 'string') messages.push({ role: 'user', content: injection })
    else messages.push(injection)
  }
  return messages
}
