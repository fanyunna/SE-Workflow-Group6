import type { ModelStreamEvent } from '@se-workflow/contracts'
import { redactSecrets } from '@se-workflow/contracts'

const marker = '【思考摘要】'

export const summaryInstruction = `每次回复（包括调用工具前）请在正文第一行写“${marker}一句话”，换行后再输出原定正文或调用工具。摘要只向用户简述当前目标、公开依据或下一步要核实的问题，沿用用户语言，限 100 字。不得包含内部推理、私密信息、凭据或原始工具输出。没有有用信息时省略整行。摘要不计入正文块，也不能代替正文和工具调用。`

/** 只识别公开正文的首行。先分离再交给 core 计算流式偏移、正文块和模型历史。 */
export async function* separatePublicSummary(
  source: AsyncIterable<ModelStreamEvent>,
  publish: (summary: string) => void,
): AsyncGenerator<ModelStreamEvent> {
  let pending = ''
  let reading = true
  let oversized = false
  const finishLine = (line: string) => {
    if (oversized || line.length > 512) return
    const summary = redactSecrets(line.slice(marker.length).trim())
    if (summary) publish(summary)
  }
  for await (const event of source) {
    if (reading && event.type === 'text.delta') {
      pending += event.text
      const end = pending.indexOf('\n')
      const line = end < 0 ? pending : pending.slice(0, end)
      if (end < 0 && (marker.startsWith(line) || line.startsWith(marker))) {
        // 超长标记行丢弃至换行，避免其变成未脱敏的正文，也不无限缓存。
        if (line.length > 512) {
          oversized = true
          pending = marker
        }
        continue
      }
      reading = false
      if (line.startsWith(marker)) {
        finishLine(line)
        pending = pending.slice(end + 1)
      }
      if (pending) yield { type: 'text.delta', text: pending }
      pending = ''
      continue
    }
    if (reading && (event.type.startsWith('tool_call.') || event.type === 'done' || event.type === 'error')) {
      reading = false
      if (pending.startsWith(marker)) {
        if (event.type !== 'error') finishLine(pending)
      } else if (pending) yield { type: 'text.delta', text: pending }
      pending = ''
    }
    yield event
  }
}
