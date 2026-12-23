/**
 * 极简 SSE（Server-Sent Events）解析器。
 *
 * 只依赖 Web 标准与 Node 内置能力，不引入第三方库：
 * - 按行解析 `data:` / `event:` / `id:` 字段，空行派发事件，`:` 开头为注释；
 * - 使用 TextDecoder 的 stream 模式处理跨分片拆开的多字节 UTF-8 字符；
 * - 兼容 `\n`、`\r\n`、`\r` 三种换行与分片边界上的 `\r\n`；
 * - 流结束时把残留缓冲与未以空行结束的最后一条事件一并派发。
 */

export interface SseEvent {
  /** `event:` 字段；缺省时 undefined。 */
  event?: string
  /** 合并后的 `data:` 内容（多行以 `\n` 连接）。 */
  data: string
  /** `id:` 字段；缺省时 undefined。 */
  id?: string
}

interface SseParserState {
  buffer: string
  dataLines: string[]
  eventName: string | undefined
  eventId: string | undefined
  firstLine: boolean
}

function createSseParser(): { push(text: string, final: boolean): SseEvent[] } {
  const state: SseParserState = {
    buffer: '',
    dataLines: [],
    eventName: undefined,
    eventId: undefined,
    firstLine: true,
  }

  const dispatch = (out: SseEvent[]): void => {
    if (state.dataLines.length > 0) {
      out.push({ event: state.eventName, data: state.dataLines.join('\n'), id: state.eventId })
    }
    state.dataLines = []
    state.eventName = undefined
    state.eventId = undefined
  }

  const handleLine = (rawLine: string, out: SseEvent[]): void => {
    let line = rawLine
    if (state.firstLine) {
      state.firstLine = false
      // 去掉可能出现的 UTF-8 BOM
      if (line.charCodeAt(0) === 0xfeff) line = line.slice(1)
    }
    if (line === '') {
      dispatch(out)
      return
    }
    if (line.startsWith(':')) return // 注释 / keep-alive
    const colon = line.indexOf(':')
    let field: string
    let value: string
    if (colon === -1) {
      field = line
      value = ''
    } else {
      field = line.slice(0, colon)
      value = line.slice(colon + 1)
      if (value.startsWith(' ')) value = value.slice(1)
    }
    if (field === 'data') state.dataLines.push(value)
    else if (field === 'event') state.eventName = value
    else if (field === 'id') state.eventId = value
    // retry 等其余字段与模型流无关，忽略
  }

  return {
    push(text: string, final: boolean): SseEvent[] {
      state.buffer += text
      const out: SseEvent[] = []
      for (;;) {
        const nl = state.buffer.indexOf('\n')
        const cr = state.buffer.indexOf('\r')
        let index = -1
        let skip = 1
        if (nl >= 0 && (cr < 0 || nl < cr)) {
          index = nl
          skip = 1
        } else if (cr >= 0) {
          // 分片恰好落在 \r 与 \n 之间：等下一个分片再判断是否 \r\n
          if (cr === state.buffer.length - 1 && !final) break
          index = cr
          skip = state.buffer[cr + 1] === '\n' ? 2 : 1
        } else {
          break
        }
        const line = state.buffer.slice(0, index)
        state.buffer = state.buffer.slice(index + skip)
        handleLine(line, out)
      }
      if (final) {
        if (state.buffer.length > 0) {
          const line = state.buffer
          state.buffer = ''
          handleLine(line, out)
        }
        // 末尾没有空行时也把已累积的 data 派发出去
        dispatch(out)
      }
      return out
    },
  }
}

/** 解析已读入内存的 SSE 文本（用于 content-type 非 event-stream 但正文是 SSE 的兼容回退）。 */
export function parseSseText(text: string): SseEvent[] {
  return createSseParser().push(text, true)
}

/**
 * 从 fetch 响应体流式解析 SSE 事件。
 * 调用方提前 break 时会取消底层 reader，避免连接泄漏。
 */
export async function* parseSseStream(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const parser = createSseParser()
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8')
  let finished = false
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        finished = true
        break
      }
      if (value && value.byteLength > 0) {
        // stream: true —— 跨分片的多字节字符由 TextDecoder 内部缓存拼接
        const events = parser.push(decoder.decode(value, { stream: true }), false)
        for (const event of events) yield event
      }
    }
    const tail = decoder.decode()
    const lastEvents = parser.push(tail, true)
    for (const event of lastEvents) yield event
  } finally {
    if (!finished) {
      try {
        await reader.cancel()
      } catch {
        // 忽略取消时的异常（连接可能已断开）
      }
    }
    try {
      reader.releaseLock()
    } catch {
      // 忽略释放锁异常
    }
  }
}
