import { describe, expect, it } from 'vitest'
import type { ModelMessage, ModelStreamEvent, ModelToolCall } from '@se-workflow/contracts'
import {
  ChatCompletionsAdapter,
  LLM_ERROR_CODES,
  buildChatRequestBody,
  createLlmAdapter,
  joinRouteUrl,
  resolveCredential,
  resolveRouteApiKey,
  type ChatRequestBody,
} from '@se-workflow/llm'
import {
  TEST_API_KEY,
  collectEvents,
  doneOf,
  errorsOf,
  jsonResponse,
  makeRequest,
  makeRoute,
  reasoningOf,
  sendSseData,
  sleep,
  sseHead,
  startFixtureServer,
  textOf,
  toolDonesOf,
  writeInSlices,
} from './helpers.js'

const TOOLS = [
  {
    name: 'read',
    description: '读取工作区文件',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  },
]

function assistantMessage(overrides: Partial<ModelMessage> = {}): ModelMessage {
  return { role: 'assistant', content: '好的', ...overrides }
}

function toolCallsOf(events: ModelStreamEvent[]): Extract<ModelStreamEvent, { type: 'tool_call.start' }>[] {
  return events.filter((event): event is Extract<ModelStreamEvent, { type: 'tool_call.start' }> => event.type === 'tool_call.start')
}

function usageOf(events: ModelStreamEvent[]): Extract<ModelStreamEvent, { type: 'usage' }>['usage'] | undefined {
  return events.find((event): event is Extract<ModelStreamEvent, { type: 'usage' }> => event.type === 'usage')?.usage
}

describe('ChatCompletionsAdapter：正文、推理、用量与请求映射', () => {
  it('流式正文按分片与拆分 UTF-8 拼接，正文就是文本且无 JSON 包装；推理独立进入 reasoning.delta', async () => {
    const server = await startFixtureServer(async (_req, res) => {
      sseHead(res)
      const sse =
        `data: ${JSON.stringify({ id: 'chatcmpl-1', choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: '先想' } }] })}\n\n` +
        `data: ${JSON.stringify({ id: 'chatcmpl-1', choices: [{ index: 0, delta: { reasoning_content: '一下' } }] })}\n\n` +
        `data: ${JSON.stringify({ id: 'chatcmpl-1', choices: [{ index: 0, delta: { content: '你好，世界' } }] })}\n\n` +
        `data: ${JSON.stringify({ id: 'chatcmpl-1', choices: [{ index: 0, delta: { content: '！' } }] })}\n\n` +
        `data: ${JSON.stringify({ id: 'chatcmpl-1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n` +
        `data: ${JSON.stringify({ id: 'chatcmpl-1', choices: [], usage: { prompt_tokens: 120, completion_tokens: 8, total_tokens: 128, prompt_cache_hit_tokens: 32 } })}\n\n` +
        'data: [DONE]\n\n'
      // 7 字节切片会把中文和 JSON 拆到多个 TCP 分片，验证 TextDecoder stream 与逐行解析
      await writeInSlices(res, sse, 7, 1)
      res.end()
    })
    try {
      const route = makeRoute({ baseUrl: `${server.baseUrl}/api/prefix/` })
      const adapter = createLlmAdapter(route)
      expect(adapter.protocol).toBe('chat_completions')
      const request = makeRequest(
        route,
        [
          { role: 'system', content: '你是主持人' },
          { role: 'user', content: '做个预约系统' },
        ],
        { tools: TOOLS, maxOutputTokens: 1024 },
      )
      const events = await collectEvents(adapter, request)

      expect(errorsOf(events)).toEqual([])
      expect(textOf(events)).toBe('你好，世界！') // 正文就是纯文本，没有被 JSON 包装
      expect(reasoningOf(events)).toBe('先想一下')
      expect(usageOf(events)).toEqual({ inputTokens: 120, outputTokens: 8, cachedTokens: 32 })
      expect(doneOf(events)).toEqual([{ type: 'done', finishReason: 'stop', responseId: 'chatcmpl-1' }])

      // 请求路由：保留 baseUrl 已有路径前缀、规范末尾斜杠、追加 /chat/completions
      expect(server.requests).toHaveLength(1)
      const recorded = server.requests[0]
      expect(recorded.method).toBe('POST')
      expect(recorded.url).toBe('/api/prefix/chat/completions')
      expect(recorded.headers.authorization).toBe(`Bearer ${TEST_API_KEY}`)
      expect(String(recorded.headers['content-type'])).toContain('application/json')

      const body = recorded.body as unknown as ChatRequestBody
      expect(body.model).toBe('deepseek-flash')
      expect(body.stream).toBe(true)
      expect(body.stream_options).toEqual({ include_usage: true })
      expect(body.max_tokens).toBe(1024)
      expect(body.thinking).toEqual({ type: 'enabled' })
      expect(body.reasoning_effort).toBe('high')
      expect(body.tools).toEqual([
        {
          type: 'function',
          function: { name: 'read', description: '读取工作区文件', parameters: TOOLS[0].parameters },
        },
      ])
      expect(body.messages).toEqual([
        { role: 'system', content: '你是主持人' },
        { role: 'user', content: '做个预约系统' },
      ])
      // 禁止在普通请求上设置 JSON 正文模式
      expect(body).not.toHaveProperty('response_format')
      expect(recorded.bodyText).not.toContain(TEST_API_KEY)
    } finally {
      await server.close()
    }
  })

  it('baseUrl 已有 /v1 时不重复追加版本段；末尾斜杠规范化', async () => {
    expect(joinRouteUrl('https://api.deepseek.com', 'chat_completions')).toBe('https://api.deepseek.com/chat/completions')
    expect(joinRouteUrl('https://api.deepseek.com/v1/', 'chat_completions')).toBe('https://api.deepseek.com/v1/chat/completions')
    expect(joinRouteUrl('https://api.deepseek.com/v1', 'responses')).toBe('https://api.deepseek.com/v1/responses')
    expect(joinRouteUrl('https://host/v1/chat/completions/', 'chat_completions')).toBe('https://host/v1/chat/completions')
    expect(joinRouteUrl('https://host/v1', 'chat_completions')).not.toContain('/v1/v1')
    expect(() => joinRouteUrl('   ', 'chat_completions')).toThrow()

    const server = await startFixtureServer((_req, res) => {
      sseHead(res)
      sendSseData(res, { id: 'x', choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] })
      res.write('data: [DONE]\n\n')
      res.end()
    })
    try {
      const route = makeRoute({ baseUrl: `${server.baseUrl}/v1` })
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'hi' }]))
      expect(textOf(events)).toBe('ok')
      expect(server.requests[0].url).toBe('/v1/chat/completions')
    } finally {
      await server.close()
    }
  })

  it('交错到达的多个工具调用按 index/id 组装参数，按 index 顺序输出 done', async () => {
    const server = await startFixtureServer((_req, res) => {
      sseHead(res)
      const chunks = [
        { id: 'chatcmpl-tools', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'read', arguments: '{"path":"' } }] } }] },
        { id: 'chatcmpl-tools', choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: 'call_b', type: 'function', function: { name: 'glob', arguments: '{"pattern":"**/*.ts"' } }] } }] },
        { id: 'chatcmpl-tools', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: 'src/a.ts"}' } }] } }] },
        { id: 'chatcmpl-tools', choices: [{ index: 0, delta: { tool_calls: [{ index: 1, function: { arguments: '}' } }] } }] },
        { id: 'chatcmpl-tools', choices: [{ index: 0, delta: { content: '我先读文件' }, finish_reason: 'tool_calls' }] },
        { id: 'chatcmpl-tools', choices: [], usage: { prompt_tokens: 50, completion_tokens: 12, total_tokens: 62 } },
      ]
      for (const chunk of chunks) sendSseData(res, chunk)
      res.write('data: [DONE]\n\n')
      res.end()
    })
    try {
      const route = makeRoute({ baseUrl: server.baseUrl })
      const events = await collectEvents(
        createLlmAdapter(route),
        makeRequest(route, [{ role: 'user', content: '读文件' }], { tools: TOOLS }),
      )

      expect(errorsOf(events)).toEqual([])
      expect(textOf(events)).toBe('我先读文件')
      expect(toolCallsOf(events).map((event) => [event.index, event.callId, event.name])).toEqual([
        [0, 'call_a', 'read'],
        [1, 'call_b', 'glob'],
      ])
      // 分片增量都带 index/callId
      const deltas = events.filter(
        (event): event is Extract<ModelStreamEvent, { type: 'tool_call.delta' }> => event.type === 'tool_call.delta',
      )
      expect(deltas.map((event) => [event.index, event.argumentsDelta])).toEqual([
        [0, '{"path":"'],
        [1, '{"pattern":"**/*.ts"'],
        [0, 'src/a.ts"}'],
        [1, '}'],
      ])
      expect(toolDonesOf(events)).toEqual([
        { type: 'tool_call.done', index: 0, callId: 'call_a', name: 'read', arguments: '{"path":"src/a.ts"}' },
        { type: 'tool_call.done', index: 1, callId: 'call_b', name: 'glob', arguments: '{"pattern":"**/*.ts"}' },
      ])
      expect(usageOf(events)).toEqual({ inputTokens: 50, outputTokens: 12 })
      expect(doneOf(events)).toEqual([{ type: 'done', finishReason: 'tool_calls', responseId: 'chatcmpl-tools' }])
    } finally {
      await server.close()
    }
  })

  it('无 id 的工具调用使用稳定兜底 callId；空参数归一为 {}', async () => {
    const server = await startFixtureServer((_req, res) => {
      sseHead(res)
      sendSseData(res, { id: 'c1', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, type: 'function', function: { name: 'list_roles' } }] } }] })
      sendSseData(res, { id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
      res.write('data: [DONE]\n\n')
      res.end()
    })
    try {
      const route = makeRoute({ baseUrl: server.baseUrl })
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: '列角色' }]))
      expect(toolCallsOf(events)).toEqual([{ type: 'tool_call.start', index: 0, callId: 'call_0', name: 'list_roles' }])
      expect(toolDonesOf(events)).toEqual([
        { type: 'tool_call.done', index: 0, callId: 'call_0', name: 'list_roles', arguments: '{}' },
      ])
      expect(doneOf(events)[0].finishReason).toBe('tool_calls')
    } finally {
      await server.close()
    }
  })

  it('finish_reason=stop 但带完整工具调用时仍归一为 tool_calls', async () => {
    const server = await startFixtureServer((_req, res) => {
      sseHead(res)
      sendSseData(res, { id: 'c2', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_s', function: { name: 'read', arguments: '{"path":"a"}' } }] } }] })
      sendSseData(res, { id: 'c2', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
      res.write('data: [DONE]\n\n')
      res.end()
    })
    try {
      const route = makeRoute({ baseUrl: server.baseUrl })
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }]))
      expect(toolDonesOf(events)).toHaveLength(1)
      expect(doneOf(events)[0].finishReason).toBe('tool_calls')
    } finally {
      await server.close()
    }
  })
})

describe('ChatCompletionsAdapter：异常与不完整调用', () => {
  it('工具参数不是合法 JSON：不输出 tool_call.done、不输出 done，错误结束', async () => {
    const server = await startFixtureServer((_req, res) => {
      sseHead(res)
      sendSseData(res, { id: 'bad-args', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_x', function: { name: 'write', arguments: '{"path":' } }] } }] })
      sendSseData(res, { id: 'bad-args', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
      res.write('data: [DONE]\n\n')
      res.end()
    })
    try {
      const route = makeRoute({ baseUrl: server.baseUrl })
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: '写文件' }]))
      expect(errorsOf(events)).toEqual([
        expect.objectContaining({ code: LLM_ERROR_CODES.INVALID_RESPONSE, retryable: false }),
      ])
      expect(toolDonesOf(events)).toEqual([])
      expect(doneOf(events)).toEqual([])
    } finally {
      await server.close()
    }
  })

  it('工具调用缺少 name：不输出 start/done，错误结束', async () => {
    const server = await startFixtureServer((_req, res) => {
      sseHead(res)
      sendSseData(res, { id: 'no-name', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_y', function: { arguments: '{}' } }] } }] })
      sendSseData(res, { id: 'no-name', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
      res.write('data: [DONE]\n\n')
      res.end()
    })
    try {
      const route = makeRoute({ baseUrl: server.baseUrl })
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }]))
      expect(toolCallsOf(events)).toEqual([])
      expect(toolDonesOf(events)).toEqual([])
      expect(doneOf(events)).toEqual([])
      expect(errorsOf(events)[0].code).toBe(LLM_ERROR_CODES.INVALID_RESPONSE)
      expect(errorsOf(events)[0].message).toContain('缺少名称')
    } finally {
      await server.close()
    }
  })

  it('finish_reason=tool_calls 却没有任何完整调用：错误结束', async () => {
    const server = await startFixtureServer((_req, res) => {
      sseHead(res)
      sendSseData(res, { id: 'empty-tools', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
      res.write('data: [DONE]\n\n')
      res.end()
    })
    try {
      const route = makeRoute({ baseUrl: server.baseUrl })
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }]))
      expect(toolDonesOf(events)).toEqual([])
      expect(doneOf(events)).toEqual([])
      expect(errorsOf(events)[0]).toMatchObject({ code: LLM_ERROR_CODES.INVALID_RESPONSE, retryable: false })
    } finally {
      await server.close()
    }
  })

  it('HTTP 400 工具参数被拒：映射为不可重试的 MODEL_INVALID_RESPONSE，且不泄漏密钥', async () => {
    const server = await startFixtureServer((_req, res) => {
      jsonResponse(res, 400, {
        error: {
          message: `tool_call_id not found (authorization: Bearer ${TEST_API_KEY})`,
          type: 'invalid_request_error',
          code: 'invalid_request_error',
        },
      })
    })
    try {
      const route = makeRoute({ baseUrl: server.baseUrl })
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }]))
      const errors = errorsOf(events)
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({ code: LLM_ERROR_CODES.INVALID_RESPONSE, retryable: false, status: 400 })
      expect(errors[0].message).toContain('tool_call_id not found')
      expect(errors[0].message).not.toContain(TEST_API_KEY)
      expect(errors[0].message).toContain('***')
      expect(doneOf(events)).toEqual([])
    } finally {
      await server.close()
    }
  })

  it('无用量时不上报 usage；重复结束事件与结束后的正文只处理一次', async () => {
    const server = await startFixtureServer((_req, res) => {
      sseHead(res)
      sendSseData(res, { id: 'dup', choices: [{ index: 0, delta: { content: '甲' } }] })
      sendSseData(res, { id: 'dup', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
      // 重复结束 + 结束后的正文 + 结束后的 usage：正文忽略，usage 仍采纳，done 只一次
      sendSseData(res, { id: 'dup', choices: [{ index: 0, delta: { content: '乙' }, finish_reason: 'stop' }] })
      sendSseData(res, { id: 'dup', choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } })
      res.write('data: [DONE]\n\n')
      res.write('data: [DONE]\n\n')
      res.end()
    })
    try {
      const route = makeRoute({ baseUrl: server.baseUrl })
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }]))
      expect(errorsOf(events)).toEqual([])
      expect(textOf(events)).toBe('甲')
      expect(doneOf(events)).toHaveLength(1)
      expect(doneOf(events)[0].finishReason).toBe('stop')
      expect(usageOf(events)).toEqual({ inputTokens: 5, outputTokens: 2 })
    } finally {
      await server.close()
    }
  })

  it('无用量且没有任何 usage 字段：不产生 usage 事件', async () => {
    const server = await startFixtureServer((_req, res) => {
      sseHead(res)
      sendSseData(res, { id: 'no-usage', choices: [{ index: 0, delta: { content: '好' }, finish_reason: 'stop' }] })
      res.write('data: [DONE]\n\n')
      res.end()
    })
    try {
      const route = makeRoute({ baseUrl: server.baseUrl })
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }]))
      expect(textOf(events)).toBe('好')
      expect(usageOf(events)).toBeUndefined()
      expect(doneOf(events)).toHaveLength(1)
    } finally {
      await server.close()
    }
  })

  it('断流：缺少结束原因 → 已发正文保留，发 MODEL_STREAM_INCOMPLETE（可重试），不补 done', async () => {
    const server = await startFixtureServer((_req, res) => {
      sseHead(res)
      sendSseData(res, { id: 'cut', choices: [{ index: 0, delta: { content: '部分正文' } }] })
      res.end() // 连接关闭，没有 finish_reason 也没有 [DONE]
    })
    try {
      const route = makeRoute({ baseUrl: server.baseUrl })
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }]))
      expect(textOf(events)).toBe('部分正文')
      expect(errorsOf(events)).toEqual([
        expect.objectContaining({ code: LLM_ERROR_CODES.STREAM_INCOMPLETE, retryable: true }),
      ])
      expect(doneOf(events)).toEqual([])
    } finally {
      await server.close()
    }
  })

  it('有 finish_reason 但连接提前关闭（无 [DONE]）仍视为正常结束', async () => {
    const server = await startFixtureServer((_req, res) => {
      sseHead(res)
      sendSseData(res, { id: 'fin', choices: [{ index: 0, delta: { content: '完整' }, finish_reason: 'stop' }] })
      res.end()
    })
    try {
      const route = makeRoute({ baseUrl: server.baseUrl })
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }]))
      expect(textOf(events)).toBe('完整')
      expect(errorsOf(events)).toEqual([])
      expect(doneOf(events)).toEqual([{ type: 'done', finishReason: 'stop', responseId: 'fin' }])
    } finally {
      await server.close()
    }
  })

  it('[DONE] 但没有 finish_reason：按缺少结束原因处理', async () => {
    const server = await startFixtureServer((_req, res) => {
      sseHead(res)
      sendSseData(res, { id: 'no-fin', choices: [{ index: 0, delta: { content: '半截' } }] })
      res.write('data: [DONE]\n\n')
      res.end()
    })
    try {
      const route = makeRoute({ baseUrl: server.baseUrl })
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }]))
      expect(textOf(events)).toBe('半截')
      expect(errorsOf(events)[0]).toMatchObject({ code: LLM_ERROR_CODES.STREAM_INCOMPLETE, retryable: true })
      expect(doneOf(events)).toEqual([])
    } finally {
      await server.close()
    }
  })
})

describe('ChatCompletionsAdapter：HTTP/网络错误映射', () => {
  const cases: Array<{
    name: string
    path: string
    status: number
    body: unknown
    expect: { code: string; retryable: boolean; status: number }
  }> = [
    { name: '429 限流', path: 'rate', status: 429, body: { error: { message: 'rate limit exceeded', type: 'rate_limit_error' } }, expect: { code: LLM_ERROR_CODES.RATE_LIMITED, retryable: true, status: 429 } },
    { name: '401 鉴权失败', path: 'auth401', status: 401, body: { error: { message: 'Incorrect API key provided', type: 'authentication_error' } }, expect: { code: LLM_ERROR_CODES.AUTH, retryable: false, status: 401 } },
    { name: '403 禁止访问', path: 'auth403', status: 403, body: { error: { message: 'forbidden' } }, expect: { code: LLM_ERROR_CODES.AUTH, retryable: false, status: 403 } },
    { name: '402 余额不足', path: 'balance', status: 402, body: { error: { message: 'Insufficient Balance' } }, expect: { code: LLM_ERROR_CODES.AUTH, retryable: false, status: 402 } },
    { name: '500 服务错误', path: 'server500', status: 500, body: { error: { message: 'internal server error' } }, expect: { code: LLM_ERROR_CODES.UNAVAILABLE, retryable: true, status: 500 } },
    { name: '503 不可用', path: 'server503', status: 503, body: { error: { message: 'service unavailable' } }, expect: { code: LLM_ERROR_CODES.UNAVAILABLE, retryable: true, status: 503 } },
    { name: '400 上下文超限', path: 'overflow', status: 400, body: { error: { message: "This model's maximum context length is 65536 tokens. However, you requested 70000 tokens", type: 'invalid_request_error' } }, expect: { code: LLM_ERROR_CODES.OVERFLOW, retryable: false, status: 400 } },
    { name: '400 普通参数错误', path: 'bad400', status: 400, body: { error: { message: 'invalid request: bad tool schema' } }, expect: { code: LLM_ERROR_CODES.INVALID_RESPONSE, retryable: false, status: 400 } },
    { name: '404 模型不存在', path: 'notfound', status: 404, body: { error: { message: 'model not found' } }, expect: { code: LLM_ERROR_CODES.INVALID_RESPONSE, retryable: false, status: 404 } },
  ]

  it('按状态码与正文语义映射错误，且错误消息脱敏', async () => {
    const server = await startFixtureServer((req, res) => {
      const path = (req.url ?? '').split('/')[1]
      const found = cases.find((item) => item.path === path)
      if (!found) {
        jsonResponse(res, 500, { error: { message: 'unknown case' } })
        return
      }
      // 401 场景故意把密钥回显在错误体里，验证错误消息不会泄漏
      if (found.status === 401) {
        jsonResponse(res, found.status, { error: { message: `Incorrect API key provided: ${TEST_API_KEY}` } })
        return
      }
      jsonResponse(res, found.status, found.body)
    })
    try {
      for (const item of cases) {
        const route = makeRoute({ baseUrl: `${server.baseUrl}/${item.path}` })
        const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }]))
        const errors = errorsOf(events)
        expect(errors, item.name).toHaveLength(1)
        expect(errors[0], item.name).toMatchObject(item.expect)
        expect(errors[0].message, item.name).not.toContain(TEST_API_KEY)
        expect(doneOf(events), item.name).toEqual([])
      }
    } finally {
      await server.close()
    }
  })

  it('网络异常（fetch 抛错）映射为可重试的 MODEL_UNAVAILABLE；注入的 fetch 生效', async () => {
    let fetchCalls = 0
    const adapter = new ChatCompletionsAdapter({
      fetch: async () => {
        fetchCalls += 1
        throw new TypeError('fetch failed: connect ECONNREFUSED')
      },
    })
    const route = makeRoute({ baseUrl: 'http://127.0.0.1:9' })
    const events = await collectEvents(adapter, makeRequest(route, [{ role: 'user', content: 'x' }]))
    expect(fetchCalls).toBe(1)
    expect(errorsOf(events)).toEqual([
      expect.objectContaining({ code: LLM_ERROR_CODES.UNAVAILABLE, retryable: true }),
    ])
    expect(errorsOf(events)[0].message).toContain('ECONNREFUSED')
  })

  it('SSE event: error（data 只有 code/message）也按语义映射为限流错误', async () => {
    const server = await startFixtureServer((_req, res) => {
      sseHead(res)
      res.write(`event: error\ndata: ${JSON.stringify({ code: 'rate_limit_exceeded', message: 'too many requests' })}\n\n`)
      res.end()
    })
    try {
      const route = makeRoute({ baseUrl: server.baseUrl })
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }]))
      expect(errorsOf(events)).toEqual([
        expect.objectContaining({ code: LLM_ERROR_CODES.RATE_LIMITED, retryable: true }),
      ])
      expect(doneOf(events)).toEqual([])
    } finally {
      await server.close()
    }
  })

  it('流内 {error:{...}} 载荷按语义映射（上下文超限 → MODEL_OVERFLOW）', async () => {
    const server = await startFixtureServer((_req, res) => {
      sseHead(res)
      sendSseData(res, { error: { message: 'context_length_exceeded: too many tokens', type: 'invalid_request_error', code: 'context_length_exceeded' } })
      res.end()
    })
    try {
      const route = makeRoute({ baseUrl: server.baseUrl })
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }]))
      expect(errorsOf(events)).toEqual([
        expect.objectContaining({ code: LLM_ERROR_CODES.OVERFLOW, retryable: false }),
      ])
      expect(doneOf(events)).toEqual([])
    } finally {
      await server.close()
    }
  })
})

describe('ChatCompletionsAdapter：凭据、超时与中止', () => {
  it('缺密钥 / 非 env: 凭据引用：不发请求，直接 error(MODEL_AUTH) 且不抛出', async () => {
    const server = await startFixtureServer((_req, res) => jsonResponse(res, 200, { choices: [] }))
    try {
      const noKeyRoute = makeRoute({ baseUrl: server.baseUrl, apiKey: undefined, credentialRef: undefined })
      const events1 = await collectEvents(createLlmAdapter(noKeyRoute), makeRequest(noKeyRoute, [{ role: 'user', content: 'x' }]))
      expect(errorsOf(events1)).toEqual([
        expect.objectContaining({ code: LLM_ERROR_CODES.AUTH, retryable: false, status: 401 }),
      ])
      expect(events1.filter((event) => event.type === 'done')).toEqual([])

      const missingEnvRoute = makeRoute({ baseUrl: server.baseUrl, apiKey: undefined, credentialRef: 'env:SE_WORKFLOW_RUNTIME_TEST_MISSING' })
      const events2 = await collectEvents(createLlmAdapter(missingEnvRoute), makeRequest(missingEnvRoute, [{ role: 'user', content: 'x' }]))
      expect(errorsOf(events2)[0]).toMatchObject({ code: LLM_ERROR_CODES.AUTH, retryable: false })

      // 不支持的非 env: 引用（不读取文件或其他形式）
      const fileRefRoute = makeRoute({ baseUrl: server.baseUrl, apiKey: undefined, credentialRef: 'file:/tmp/secret.key' })
      const events3 = await collectEvents(createLlmAdapter(fileRefRoute), makeRequest(fileRefRoute, [{ role: 'user', content: 'x' }]))
      expect(errorsOf(events3)[0]).toMatchObject({ code: LLM_ERROR_CODES.AUTH, retryable: false })

      expect(server.requests).toHaveLength(0)
    } finally {
      await server.close()
    }
  })

  it('resolveCredential 只认 env:VAR；route.apiKey 优先于 credentialRef', async () => {
    const env = { SE_WORKFLOW_RUNTIME_KEY: 'env-secret-value', EMPTY_KEY: '   ' }
    expect(resolveCredential('env:SE_WORKFLOW_RUNTIME_KEY', env)).toBe('env-secret-value')
    expect(resolveCredential('env:MISSING', env)).toBeUndefined()
    expect(resolveCredential('env:EMPTY_KEY', env)).toBeUndefined()
    expect(resolveCredential('file:/tmp/k', env)).toBeUndefined()
    expect(resolveCredential(undefined, env)).toBeUndefined()
    expect(resolveRouteApiKey({ apiKey: 'direct', credentialRef: 'env:SE_WORKFLOW_RUNTIME_KEY' }, env)).toBe('direct')
    expect(resolveRouteApiKey({ apiKey: undefined, credentialRef: 'env:SE_WORKFLOW_RUNTIME_KEY' }, env)).toBe('env-secret-value')

    const previous = process.env.SE_WORKFLOW_RUNTIME_ENV_KEY
    process.env.SE_WORKFLOW_RUNTIME_ENV_KEY = 'from-process-env'
    try {
      const server = await startFixtureServer((_req, res) => {
        sseHead(res)
        sendSseData(res, { id: 'env', choices: [{ index: 0, delta: { content: '好' }, finish_reason: 'stop' }] })
        res.write('data: [DONE]\n\n')
        res.end()
      })
      try {
        const route = makeRoute({ baseUrl: server.baseUrl, apiKey: undefined, credentialRef: 'env:SE_WORKFLOW_RUNTIME_ENV_KEY' })
        const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }]))
        expect(textOf(events)).toBe('好')
        expect(server.requests[0].headers.authorization).toBe('Bearer from-process-env')
      } finally {
        await server.close()
      }
    } finally {
      if (previous === undefined) delete process.env.SE_WORKFLOW_RUNTIME_ENV_KEY
      else process.env.SE_WORKFLOW_RUNTIME_ENV_KEY = previous
    }
  })

  it('超时：已产生的正文保留，随后 error 为可重试的 MODEL_UNAVAILABLE（含“超时”）', async () => {
    const server = await startFixtureServer(async (_req, res) => {
      sseHead(res)
      sendSseData(res, { id: 'slow', choices: [{ index: 0, delta: { content: '半' } }] })
      // 之后故意挂起不结束，等待客户端超时
      await sleep(1500)
      res.end()
    })
    try {
      const route = makeRoute({ baseUrl: server.baseUrl, timeoutSec: 0.08 })
      const startedAt = Date.now()
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }]))
      const elapsed = Date.now() - startedAt
      expect(textOf(events)).toBe('半')
      expect(errorsOf(events)).toEqual([
        expect.objectContaining({ code: LLM_ERROR_CODES.UNAVAILABLE, retryable: true }),
      ])
      expect(errorsOf(events)[0].message).toContain('超时')
      expect(doneOf(events)).toEqual([])
      expect(elapsed).toBeLessThan(1500)
    } finally {
      await server.close()
    }
  })

  it('调用方 signal 中止：未开始时不发请求；流中中止保留已发正文并发 CANCELLED', async () => {
    // (1) 开始前已中止
    const preAborted = new AbortController()
    preAborted.abort()
    const server = await startFixtureServer((_req, res) => {
      sseHead(res)
      sendSseData(res, { id: 'abort', choices: [{ index: 0, delta: { content: '开始' } }] })
      // 挂起，等待客户端中止
      setTimeout(() => res.end(), 1500)
    })
    try {
      const route = makeRoute({ baseUrl: server.baseUrl })
      const preEvents = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }]), preAborted.signal)
      expect(errorsOf(preEvents)).toEqual([
        expect.objectContaining({ code: LLM_ERROR_CODES.CANCELLED, retryable: false }),
      ])
      expect(server.requests).toHaveLength(0)

      // (2) 收到第一段正文后中止
      const controller = new AbortController()
      const events: ModelStreamEvent[] = []
      const adapter = createLlmAdapter(route)
      const task = (async () => {
        for await (const event of adapter.stream(makeRequest(route, [{ role: 'user', content: 'x' }]), controller.signal)) {
          events.push(event)
          if (event.type === 'text.delta') controller.abort()
        }
      })()
      await task
      expect(textOf(events)).toBe('开始')
      expect(errorsOf(events)).toEqual([
        expect.objectContaining({ code: LLM_ERROR_CODES.CANCELLED, retryable: false }),
      ])
      expect(doneOf(events)).toEqual([])
    } finally {
      await server.close()
    }
  })
})

describe('ChatCompletionsAdapter：非流式回退与请求映射纯函数', () => {
  it('服务端返回 application/json 时回退解析完整 Chat 响应（含工具调用与用量）', async () => {
    const server = await startFixtureServer((_req, res) => {
      jsonResponse(res, 200, {
        id: 'chatcmpl-json',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: '完整正文',
              reasoning_content: '内部推理',
              tool_calls: [{ id: 'call_j', type: 'function', function: { name: 'read', arguments: '{"path":"a.ts"}' } }],
            },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30, prompt_tokens_details: { cached_tokens: 4 } },
      })
    })
    try {
      const route = makeRoute({ baseUrl: server.baseUrl })
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }], { tools: TOOLS }))
      expect(errorsOf(events)).toEqual([])
      expect(textOf(events)).toBe('完整正文')
      expect(reasoningOf(events)).toBe('内部推理')
      expect(toolCallsOf(events)).toEqual([{ type: 'tool_call.start', index: 0, callId: 'call_j', name: 'read' }])
      expect(toolDonesOf(events)).toEqual([
        { type: 'tool_call.done', index: 0, callId: 'call_j', name: 'read', arguments: '{"path":"a.ts"}' },
      ])
      expect(usageOf(events)).toEqual({ inputTokens: 10, outputTokens: 20, cachedTokens: 4 })
      expect(doneOf(events)[0]).toEqual({ type: 'done', finishReason: 'tool_calls', responseId: 'chatcmpl-json' })
    } finally {
      await server.close()
    }
  })

  it('request.stream=false 时发送 stream:false 且不带 stream_options；JSON 缺 finish_reason 按 stop 容忍', async () => {
    const server = await startFixtureServer((_req, res) => {
      jsonResponse(res, 200, { id: 'chatcmpl-nonstream', choices: [{ index: 0, message: { role: 'assistant', content: '非流式' } }] })
    })
    try {
      const route = makeRoute({ baseUrl: server.baseUrl })
      const events = await collectEvents(
        createLlmAdapter(route),
        makeRequest(route, [{ role: 'user', content: 'x' }], { stream: false }),
      )
      expect(textOf(events)).toBe('非流式')
      expect(doneOf(events)[0].finishReason).toBe('stop')
      const body = server.requests[0].body as unknown as ChatRequestBody
      expect(body.stream).toBe(false)
      expect(body).not.toHaveProperty('stream_options')
    } finally {
      await server.close()
    }
  })

  it('content-type 非 event-stream 但正文是 SSE 时兼容解析', async () => {
    const server = await startFixtureServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(
        `data: ${JSON.stringify({ id: 'plain-sse', choices: [{ index: 0, delta: { content: '兼容' }, finish_reason: 'stop' }] })}\n\n` +
          'data: [DONE]\n\n',
      )
    })
    try {
      const route = makeRoute({ baseUrl: server.baseUrl })
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }]))
      expect(textOf(events)).toBe('兼容')
      expect(doneOf(events)[0].finishReason).toBe('stop')
    } finally {
      await server.close()
    }
  })

  it('DeepSeek Chat 带工具时回传历史 reasoning_content；包括直接回答的 assistant；工具消息带 tool_call_id', () => {
    const tools = TOOLS
    const messages: ModelMessage[] = [
      { role: 'system', content: '系统' },
      { role: 'user', content: '读一下文件' },
      assistantMessage({
        content: '',
        toolCalls: [{ callId: 'call_1', name: 'read', arguments: '{"path":"a.ts"}' }],
        private: { reasoningContent: '我需要先读取文件' },
      }),
      { role: 'tool', content: '{"ok":true,"data":{"content":"hello"}}', toolCallId: 'call_1', name: 'read' },
      assistantMessage({ content: '读完了', private: { reasoningContent: '上一轮摘要前推理' } }),
      { role: 'user', content: '继续' },
    ]
    const route = makeRoute({ baseUrl: 'http://127.0.0.1:1' })
    const body = buildChatRequestBody(makeRequest(route, messages, { tools }))
    expect(body.messages).toEqual([
      { role: 'system', content: '系统' },
      { role: 'user', content: '读一下文件' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read', arguments: '{"path":"a.ts"}' } }],
        reasoning_content: '我需要先读取文件',
      },
      { role: 'tool', content: '{"ok":true,"data":{"content":"hello"}}', tool_call_id: 'call_1' },
      { role: 'assistant', content: '读完了', reasoning_content: '上一轮摘要前推理' },
      { role: 'user', content: '继续' },
    ])
    const plain = buildChatRequestBody(makeRequest(route, messages))
    expect(JSON.stringify(plain.messages)).not.toContain('reasoning_content')
    const other = buildChatRequestBody(makeRequest({ ...route, providerId: 'other' }, messages, { tools }))
    expect(other.messages[4]).not.toHaveProperty('reasoning_content')
    // 不修改入参
    expect(messages[2].private).toEqual({ reasoningContent: '我需要先读取文件' })
    expect(messages[2].content).toBe('')
  })

  it('DeepSeek 显式关闭思考；无工具时不发送 tools；effort 缺省 high', () => {
    const offRoute = makeRoute({ baseUrl: 'http://127.0.0.1:1', thinking: false, effort: 'low' })
    const offBody = buildChatRequestBody(makeRequest(offRoute, [{ role: 'user', content: 'x' }]))
    expect(offBody.thinking).toEqual({ type: 'disabled' })
    const other = buildChatRequestBody(makeRequest({ ...offRoute, providerId: 'other' }, []))
    expect(other).not.toHaveProperty('thinking')
    for (const effort of ['low', 'medium', 'high', 'max'] as const) {
      const on = buildChatRequestBody(makeRequest({ ...offRoute, thinking: true, effort }, []))
      expect(on.reasoning_effort).toBe(effort === 'medium' ? 'high' : effort)
    }
    expect(offBody).not.toHaveProperty('reasoning_effort')
    expect(offBody).not.toHaveProperty('tools')

    const onRoute = makeRoute({ baseUrl: 'http://127.0.0.1:1', thinking: true, effort: undefined })
    const onBody = buildChatRequestBody(makeRequest(onRoute, [{ role: 'user', content: 'x' }]))
    expect(onBody.thinking).toEqual({ type: 'enabled' })
    expect(onBody.reasoning_effort).toBe('high')
  })

  it('createLlmAdapter 按协议选择实现，未知协议抛错；tool_call 类型兼容', async () => {
    const chat = createLlmAdapter(makeRoute({ baseUrl: 'http://127.0.0.1:1' }))
    expect(chat.protocol).toBe('chat_completions')
    expect(chat).toBeInstanceOf(ChatCompletionsAdapter)
    const responses = createLlmAdapter(makeRoute({ baseUrl: 'http://127.0.0.1:1', protocol: 'responses' }))
    expect(responses.protocol).toBe('responses')
    expect(() => createLlmAdapter(makeRoute({ baseUrl: 'http://x', protocol: 'unknown' as never }))).toThrow(/不支持的模型协议/)

    const call: ModelToolCall = { callId: 'c', name: 'read', arguments: '{}' }
    expect(call.name).toBe('read')
    const toolCalls = toolCallsOf([])
    expect(toolCalls).toEqual([])
  })
})
