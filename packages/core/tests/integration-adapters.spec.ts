import { createServer } from 'node:http'
import type { ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import { ChatCompletionsAdapter, ResponsesAdapter } from '@se-workflow/llm'
import { eventsOfKind, makeHarness } from './helpers.js'

/**
 * 真实适配器 + core 的联合回放（A17 的本地化版本）：
 * 用本地回环 HTTP 服务伪造两套协议的 SSE，跑通“读取一个文件后输出一段说明”的完整回合，
 * 并断言第二轮请求里工具结果/调用标识/reasoning_content 回传正确、正文无 JSON 包装。
 */

interface RecordedRequest {
  url: string
  body: Record<string, unknown>
}

interface LoopbackServer {
  baseUrl: string
  requests: RecordedRequest[]
  close(): Promise<void>
}

async function startLoopback(
  handler: (body: Record<string, unknown>, res: ServerResponse, index: number) => void,
): Promise<LoopbackServer> {
  const requests: RecordedRequest[] = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
    req.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString('utf8')
      let body: Record<string, unknown> = {}
      try {
        const parsed: unknown = JSON.parse(bodyText)
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed as Record<string, unknown>
      } catch {
        body = {}
      }
      requests.push({ url: req.url ?? '', body })
      handler(body, res, requests.length)
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('本地测试服务未拿到端口')
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

function sseData(res: ServerResponse, payload: unknown): void {
  res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

function sseEvent(res: ServerResponse, name: string, payload: unknown): void {
  res.write(`event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`)
}

const READ_ARGS = '{"path":"src/a.ts"}'
const TOOL_RESULT = { ok: true, summary: '读取成功', data: { content: 'hello' } }

describe('真实适配器 + core 联合回放（本地 SSE 夹具）', () => {
  it('Chat Completions：工具调用 → 执行 → 第二轮回传 reasoning_content 与 tool_call_id → 输出说明正文', async () => {
    const server = await startLoopback((body, res, requestNo) => {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
      if (requestNo === 1) {
        sseData(res, { id: 'chatcmpl-1', choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: '我需要先读文件' } }] })
        sseData(res, { id: 'chatcmpl-1', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_read', type: 'function', function: { name: 'read', arguments: '{"path":"' } }] } }] })
        sseData(res, { id: 'chatcmpl-1', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: 'src/a.ts"}' } }] } }] })
        sseData(res, { id: 'chatcmpl-1', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
        sseData(res, { id: 'chatcmpl-1', choices: [], usage: { prompt_tokens: 40, completion_tokens: 10 } })
      } else {
        sseData(res, { id: 'chatcmpl-2', choices: [{ index: 0, delta: { content: '文件里是 hello，已读完。' } }] })
        sseData(res, { id: 'chatcmpl-2', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
        sseData(res, { id: 'chatcmpl-2', choices: [], usage: { prompt_tokens: 80, completion_tokens: 8 } })
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })
    try {
      const harness = makeHarness({
        llm: new ChatCompletionsAdapter(),
        route: { baseUrl: `${server.baseUrl}/v1/`, protocol: 'chat_completions', apiKey: 'sk-integration-key-0123456789' },
        executor: async () => ({ status: 'result', result: TOOL_RESULT }),
      })
      const result = await harness.run()

      expect(result).toEqual({ status: 'completed', finalText: '文件里是 hello，已读完。', steps: 2 })
      // 路由保留 /v1 前缀，不重复追加
      expect(server.requests.map((request) => request.url)).toEqual(['/v1/chat/completions', '/v1/chat/completions'])

      // 第二轮请求体：assistant 带 tool_calls + reasoning_content 回传；tool 带 tool_call_id
      const second = server.requests[1].body
      const messages = second.messages as Array<Record<string, unknown>>
      expect(messages).toHaveLength(4)
      expect(messages[2]).toMatchObject({
        role: 'assistant',
        content: '',
        reasoning_content: '我需要先读文件',
        tool_calls: [{ id: 'call_read', type: 'function', function: { name: 'read', arguments: READ_ARGS } }],
      })
      expect(messages[3]).toEqual({
        role: 'tool',
        content: JSON.stringify(TOOL_RESULT),
        tool_call_id: 'call_read',
      })
      expect(second.stream).toBe(true)
      expect(second).not.toHaveProperty('response_format')

      // 公开事件只含正文与工具摘要，不含原始推理；推理保存在 assistant.private
      const serialized = JSON.stringify(harness.emitted)
      expect(serialized).not.toContain('我需要先读文件')
      expect(eventsOfKind(harness.emitted, 'message.delta').map((payload) => payload.delta)).toEqual([
        '文件里是 hello，已读完。',
      ])
      expect(eventsOfKind(harness.emitted, 'tool.requested')).toHaveLength(1)
      expect(eventsOfKind(harness.emitted, 'tool.finished')).toEqual([
        expect.objectContaining({ callId: 'call_read', name: 'read', status: 'ok', resultPreview: '读取成功' }),
      ])
      expect(harness.assistantMessages[0]).toMatchObject({
        messageId: 'msg-1',
        content: '',
        complete: true,
        toolCalls: [{ callId: 'call_read', name: 'read', arguments: READ_ARGS }],
        private: { reasoningContent: '我需要先读文件' },
      })
      expect(harness.assistantMessages[1]).toMatchObject({ messageId: 'msg-2', content: '文件里是 hello，已读完。', complete: true })
      // 用量按 requestId 记录
      expect(harness.usages).toEqual([
        { usage: { inputTokens: 40, outputTokens: 10 }, requestId: 'msg-1' },
        { usage: { inputTokens: 80, outputTokens: 8 }, requestId: 'msg-2' },
      ])
      // 没有重复文件操作：只执行一次 read
      expect(harness.executed).toEqual([{ callId: 'call_read', name: 'read', arguments: READ_ARGS }])
    } finally {
      await server.close()
    }
  })

  it('Responses：function_call → 执行 → 第二轮 input 重建 function_call_output 与 call_id → 输出说明正文', async () => {
    const server = await startLoopback((body, res, requestNo) => {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
      if (requestNo === 1) {
        sseEvent(res, 'response.created', { type: 'response.created', response: { id: 'resp_1', status: 'in_progress', output: [] } })
        sseEvent(res, 'response.output_item.added', {
          type: 'response.output_item.added',
          output_index: 0,
          item: { id: 'fc_1', type: 'function_call', status: 'in_progress', call_id: 'call_read', name: 'read', arguments: '' },
        })
        sseEvent(res, 'response.function_call_arguments.delta', {
          type: 'response.function_call_arguments.delta',
          item_id: 'fc_1',
          output_index: 0,
          delta: '{"path":"src/a.ts"}',
        })
        sseEvent(res, 'response.output_item.done', {
          type: 'response.output_item.done',
          output_index: 0,
          item: { id: 'fc_1', type: 'function_call', status: 'completed', call_id: 'call_read', name: 'read', arguments: READ_ARGS },
        })
        sseEvent(res, 'response.completed', {
          type: 'response.completed',
          response: {
            id: 'resp_1',
            status: 'completed',
            output: [{ id: 'fc_1', type: 'function_call', status: 'completed', call_id: 'call_read', name: 'read', arguments: READ_ARGS }],
            usage: { input_tokens: 30, output_tokens: 9 },
          },
        })
      } else {
        sseEvent(res, 'response.created', { type: 'response.created', response: { id: 'resp_2', status: 'in_progress', output: [] } })
        sseEvent(res, 'response.output_text.delta', { type: 'response.output_text.delta', delta: '已读取并总结：hello' })
        sseEvent(res, 'response.completed', {
          type: 'response.completed',
          response: {
            id: 'resp_2',
            status: 'completed',
            output: [{ id: 'msg_2', type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: '已读取并总结：hello' }] }],
            usage: { input_tokens: 60, output_tokens: 7, input_tokens_details: { cached_tokens: 5 } },
          },
        })
      }
      res.end()
    })
    try {
      const harness = makeHarness({
        llm: new ResponsesAdapter(),
        route: { baseUrl: `${server.baseUrl}/v1`, protocol: 'responses', apiKey: 'sk-integration-key-0123456789' },
        executor: async () => ({ status: 'result', result: TOOL_RESULT }),
      })
      const result = await harness.run()

      expect(result).toEqual({ status: 'completed', finalText: '已读取并总结：hello', steps: 2 })
      expect(server.requests.map((request) => request.url)).toEqual(['/v1/responses', '/v1/responses'])

      // 第一轮：instructions + input(user)，没有 previous_response_id
      const first = server.requests[0].body
      expect(first.instructions).toBe('你是主持人')
      expect(first.input).toEqual([{ role: 'user', content: '做个预约系统' }])
      expect(first).not.toHaveProperty('previous_response_id')

      // 第二轮：本地重建 input，顺序与 call_id 保持；工具回传为 function_call_output
      const second = server.requests[1].body
      expect(second.input).toEqual([
        { role: 'user', content: '做个预约系统' },
        { type: 'function_call', call_id: 'call_read', name: 'read', arguments: READ_ARGS },
        { type: 'function_call_output', call_id: 'call_read', output: JSON.stringify(TOOL_RESULT) },
      ])
      expect(second).not.toHaveProperty('previous_response_id')
      expect(second).not.toHaveProperty('conversation')

      // 只执行一次工具；结果消息与调用标识正确
      expect(harness.executed).toEqual([{ callId: 'call_read', name: 'read', arguments: READ_ARGS }])
      expect(harness.executed).toHaveLength(1)
      expect(harness.toolResults).toEqual([
        { callId: 'call_read', name: 'read', content: JSON.stringify(TOOL_RESULT), isError: false, toolCallId: 'call_read' },
      ])
      expect(eventsOfKind(harness.emitted, 'message.delta').map((payload) => payload.delta)).toEqual(['已读取并总结：hello'])
      expect(harness.assistantMessages).toEqual([
        { messageId: 'msg-1', content: '', complete: true, toolCalls: [{ callId: 'call_read', name: 'read', arguments: READ_ARGS }] },
        { messageId: 'msg-2', content: '已读取并总结：hello', complete: true, toolCalls: [] },
      ])
      expect(harness.usages).toEqual([
        { usage: { inputTokens: 30, outputTokens: 9 }, requestId: 'msg-1' },
        { usage: { inputTokens: 60, outputTokens: 7, cachedTokens: 5 }, requestId: 'msg-2' },
      ])
    } finally {
      await server.close()
    }
  })
})
