import { describe, expect, it } from 'vitest'
import {
  LLM_ERROR_CODES,
  classifyProviderError,
  extractProviderError,
  isOverflowMessage,
  mapHttpError,
  parseSseStream,
  parseSseText,
  redactSecret,
  redactSecrets,
} from '@se-workflow/llm'

describe('SSE 解析', () => {
  it('parseSseText：BOM、注释、多行 data、event/id 字段、\\r\\n 与末尾无空行', () => {
    const text =
      '\uFEFF: keep-alive\n' +
      'event: response.output_text.delta\n' +
      'id: 7\n' +
      'data: {"a":1}\n' +
      '\n' +
      'data: line1\n' +
      'data: line2\r\n' +
      '\r\n' +
      'data: [DONE]' // 末尾没有空行也要派发
    const events = parseSseText(text)
    expect(events).toEqual([
      { event: 'response.output_text.delta', data: '{"a":1}', id: '7' },
      { event: undefined, data: 'line1\nline2', id: undefined },
      { event: undefined, data: '[DONE]', id: undefined },
    ])
  })

  it('parseSseStream：UTF-8 多字节字符与 \\r\\n 被拆到不同分片时仍正确拼接', async () => {
    const text = 'event: message\r\ndata: {"text":"你好，世界🚀"}\r\n\r\ndata: 第二段\r\n\r\n'
    const bytes = new TextEncoder().encode(text)
    // 每 3 字节一片：必然切开中文（3 字节）与 emoji（4 字节），也会切开 \r\n
    const chunks: Uint8Array[] = []
    for (let offset = 0; offset < bytes.length; offset += 3) chunks.push(bytes.slice(offset, offset + 3))
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk)
        controller.close()
      },
    })
    const events = []
    for await (const event of parseSseStream(body)) events.push(event)
    expect(events).toEqual([
      { event: 'message', data: '{"text":"你好，世界🚀"}', id: undefined },
      { event: undefined, data: '第二段', id: undefined },
    ])
  })

  it('parseSseStream：调用方提前 break 会取消底层 reader（不泄漏连接）', async () => {
    let cancelled = false
    let enqueued = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        enqueued += 1
        if (enqueued > 50) {
          controller.close()
          return
        }
        controller.enqueue(new TextEncoder().encode('data: {"n":1}\n\n'))
      },
      cancel() {
        cancelled = true
      },
    })
    const seen: string[] = []
    for await (const event of parseSseStream(body)) {
      seen.push(event.data)
      break
    }
    expect(seen).toHaveLength(1)
    expect(cancelled).toBe(true)
  })
})

describe('错误映射与脱敏纯函数', () => {
  it('isOverflowMessage：识别中英文上下文超限表达，不误伤普通参数错误', () => {
    expect(isOverflowMessage("This model's maximum context length is 65536 tokens. However, you requested 70000 tokens")).toBe(true)
    expect(isOverflowMessage('context_length_exceeded')).toBe(true)
    expect(isOverflowMessage('Prompt is too long: 200000 tokens')).toBe(true)
    expect(isOverflowMessage('请求超出上下文窗口限制')).toBe(true)
    expect(isOverflowMessage('上下文长度超过上限')).toBe(true)
    expect(isOverflowMessage('invalid request: bad tool schema')).toBe(false)
    expect(isOverflowMessage('rate limit exceeded')).toBe(false)
  })

  it('redactSecret / redactSecrets：精确密钥与常见令牌模式都被替换', () => {
    const key = 'sk-test-runtime-0123456789abcdef'
    expect(redactSecret(`failed with ${key}`, key)).toBe('failed with ***')
    expect(redactSecret('Authorization: Bearer abcdefghijklmnop', key)).toBe('Authorization: Bearer ***')
    expect(redactSecrets('api_key=super-secret-value')).not.toContain('super-secret-value')
    expect(redactSecrets('key sk-abcdefgh12345678')).not.toContain('sk-abcdefgh12345678')
  })

  it('extractProviderError：兼容 error 对象、error 字符串、顶层 message/code 与纯文本', () => {
    expect(extractProviderError({ error: { message: 'boom', type: 'server_error', code: 'x' } })).toMatchObject({
      message: 'boom',
      code: 'x',
      type: 'server_error',
    })
    expect(extractProviderError({ error: 'plain error' })).toMatchObject({ message: 'plain error' })
    expect(extractProviderError({ message: 'top', code: 'rate_limit_exceeded' })).toMatchObject({ message: 'top', code: 'rate_limit_exceeded' })
    expect(extractProviderError('text body')).toEqual({ message: 'text body' })
    expect(extractProviderError({ choices: [] })).toBeUndefined()
  })

  it('classifyProviderError：语义优先于状态兜底', () => {
    expect(classifyProviderError({ error: { message: 'context length exceeded', code: 'context_length_exceeded' } })).toMatchObject({
      code: LLM_ERROR_CODES.OVERFLOW,
      retryable: false,
    })
    expect(classifyProviderError({ error: { message: 'Rate limit reached', code: 'rate_limit_exceeded' } })).toMatchObject({
      code: LLM_ERROR_CODES.RATE_LIMITED,
      retryable: true,
    })
    expect(classifyProviderError({ error: { message: 'server_error: try again' } })).toMatchObject({
      code: LLM_ERROR_CODES.UNAVAILABLE,
      retryable: true,
    })
    expect(classifyProviderError({ error: { message: 'content_filter: blocked by policy' } })).toMatchObject({
      code: LLM_ERROR_CODES.CONTENT_FILTER,
      retryable: false,
    })
    // 无特征无状态 → 可重试的暂时性错误
    expect(classifyProviderError({ message: 'something odd' })).toMatchObject({
      code: LLM_ERROR_CODES.UNAVAILABLE,
      retryable: true,
    })
  })

  it('mapHttpError：413/溢出/未知 4xx 与消息限长', () => {
    expect(mapHttpError(413, 'payload too large')).toMatchObject({ code: LLM_ERROR_CODES.OVERFLOW, retryable: false, status: 413 })
    expect(mapHttpError(400, '{"error":{"message":"maximum context length exceeded"}}')).toMatchObject({
      code: LLM_ERROR_CODES.OVERFLOW,
      retryable: false,
      status: 400,
    })
    expect(mapHttpError(418, 'teapot')).toMatchObject({ code: LLM_ERROR_CODES.INVALID_RESPONSE, retryable: false, status: 418 })
    const long = mapHttpError(500, 'x'.repeat(5000))
    expect(long.message.length).toBeLessThanOrEqual(500)
    expect(long.message.endsWith('…')).toBe(true)
  })
})
