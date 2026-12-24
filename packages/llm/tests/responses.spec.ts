import { describe, expect, it } from 'vitest'
import type { ModelMessage, ModelStreamEvent } from '@se-workflow/contracts'
import {
  LLM_ERROR_CODES,
  ResponsesAdapter,
  buildResponsesRequestBody,
  createLlmAdapter,
  toResponsesInput,
  type ResponsesRequestBody,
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
  sendSseEvent,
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

function messageItem(id: string, text: string): Record<string, unknown> {
  return {
    id,
    type: 'message',
    status: 'completed',
    role: 'assistant',
    content: [{ type: 'output_text', text, annotations: [] }],
  }
}

function functionItem(id: string, callId: string, name: string, args: string): Record<string, unknown> {
  return { id, type: 'function_call', status: 'completed', call_id: callId, name, arguments: args }
}

function toolStartsOf(events: ModelStreamEvent[]): Extract<ModelStreamEvent, { type: 'tool_call.start' }>[] {
  return events.filter((event): event is Extract<ModelStreamEvent, { type: 'tool_call.start' }> => event.type === 'tool_call.start')
}

function usageOf(events: ModelStreamEvent[]): Extract<ModelStreamEvent, { type: 'usage' }>['usage'] | undefined {
  return events.find((event): event is Extract<ModelStreamEvent, { type: 'usage' }> => event.type === 'usage')?.usage
}

function responsesRoute(serverUrl: string, overrides: Record<string, unknown> = {}): ReturnType<typeof makeRoute> {
  return { ...makeRoute({ baseUrl: serverUrl, protocol: 'responses' }), ...overrides } as ReturnType<typeof makeRoute>
}

describe('ResponsesAdapter：正文、推理、用量与请求映射', () => {
  it('完整 SSE 生命周期：正文分块、拆分 UTF-8、推理隔离、usage、请求体映射', async () => {
    const text = '这是设计说明：先读文件，再写结论。'
    const server = await startFixtureServer(async (_req, res) => {
      sseHead(res)
      const parts = ['这是设计说明：', '先读文件，', '再写结论。']
      const events: Array<[string, Record<string, unknown>]> = [
        ['response.created', { type: 'response.created', response: { id: 'resp_1', status: 'in_progress', output: [] } }],
        [
          'response.output_item.added',
          {
            type: 'response.output_item.added',
            output_index: 0,
            item: { id: 'msg_1', type: 'message', status: 'in_progress', role: 'assistant', content: [] },
          },
        ],
        ['response.reasoning_summary_text.delta', { type: 'response.reasoning_summary_text.delta', delta: '先思考' }],
        ['response.reasoning_summary_text.delta', { type: 'response.reasoning_summary_text.delta', delta: '再回答' }],
        ...parts.map((delta) => [
          'response.output_text.delta',
          { type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0, content_index: 0, delta },
        ] as [string, Record<string, unknown>]),
        ['response.output_text.done', { type: 'response.output_text.done', item_id: 'msg_1', output_index: 0, text, content_index: 0 }],
        [
          'response.output_item.done',
          { type: 'response.output_item.done', output_index: 0, item: messageItem('msg_1', text) },
        ],
        [
          'response.completed',
          {
            type: 'response.completed',
            response: {
              id: 'resp_1',
              status: 'completed',
              output: [messageItem('msg_1', text)],
              usage: { input_tokens: 30, output_tokens: 12, input_tokens_details: { cached_tokens: 6 } },
            },
          },
        ],
      ]
      const sse = events.map(([name, payload]) => `event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`).join('')
      await writeInSlices(res, sse, 9, 1)
      res.end()
    })
    try {
      const route = responsesRoute(`${server.baseUrl}/v1/`)
      const request = makeRequest(
        route,
        [
          { role: 'system', content: '你是设计作者' },
          { role: 'system', content: '遵守模板' },
          { role: 'user', content: '写一份设计' },
        ],
        { tools: TOOLS, maxOutputTokens: 2048 },
      )
      const events = await collectEvents(createLlmAdapter(route), request)

      expect(errorsOf(events)).toEqual([])
      expect(textOf(events)).toBe(text) // 正文即文本，无 JSON 包装；output_text.done 不重复
      expect(reasoningOf(events)).toBe('先思考再回答')
      expect(usageOf(events)).toEqual({ inputTokens: 30, outputTokens: 12, cachedTokens: 6 })
      expect(doneOf(events)).toEqual([{ type: 'done', finishReason: 'stop', responseId: 'resp_1' }])

      expect(server.requests).toHaveLength(1)
      const recorded = server.requests[0]
      expect(recorded.url).toBe('/v1/responses')
      expect(recorded.headers.authorization).toBe(`Bearer ${TEST_API_KEY}`)
      const body = recorded.body as unknown as ResponsesRequestBody
      expect(body.model).toBe('deepseek-flash')
      expect(body.stream).toBe(true)
      expect(body.instructions).toBe('你是设计作者\n\n遵守模板')
      expect(body.input).toEqual([{ role: 'user', content: '写一份设计' }])
      expect(body.reasoning).toEqual({ effort: 'high' })
      expect(body.max_output_tokens).toBe(2048)
      expect(body.tools).toEqual([
        { type: 'function', name: 'read', description: '读取工作区文件', parameters: TOOLS[0].parameters },
      ])
      // 本地重建 input，不依赖 previous_response_id / conversation / store
      expect(body).not.toHaveProperty('previous_response_id')
      expect(body).not.toHaveProperty('conversation')
      expect(body).not.toHaveProperty('store')
      expect(recorded.bodyText).not.toContain(TEST_API_KEY)
    } finally {
      await server.close()
    }
  })

  it('交错工具调用：按 output_index/item_id 累积参数并保存 call_id，多个调用输出完整 done', async () => {
    const server = await startFixtureServer((_req, res) => {
      sseHead(res)
      const events: Array<[string, Record<string, unknown>]> = [
        ['response.created', { type: 'response.created', response: { id: 'resp_tools', status: 'in_progress', output: [] } }],
        [
          'response.output_item.added',
          {
            type: 'response.output_item.added',
            output_index: 0,
            item: { id: 'fc_1', type: 'function_call', status: 'in_progress', call_id: 'call_read', name: 'read', arguments: '' },
          },
        ],
        [
          'response.output_item.added',
          {
            type: 'response.output_item.added',
            output_index: 1,
            item: { id: 'fc_2', type: 'function_call', status: 'in_progress', call_id: 'call_glob', name: 'glob', arguments: '' },
          },
        ],
        ['response.function_call_arguments.delta', { type: 'response.function_call_arguments.delta', item_id: 'fc_1', output_index: 0, delta: '{"path":"' }],
        ['response.function_call_arguments.delta', { type: 'response.function_call_arguments.delta', item_id: 'fc_2', output_index: 1, delta: '{"pattern":"**/*.ts"' }],
        ['response.function_call_arguments.delta', { type: 'response.function_call_arguments.delta', item_id: 'fc_1', output_index: 0, delta: 'src/a.ts"}' }],
        ['response.function_call_arguments.delta', { type: 'response.function_call_arguments.delta', item_id: 'fc_2', output_index: 1, delta: '}' }],
        ['response.function_call_arguments.done', { type: 'response.function_call_arguments.done', item_id: 'fc_1', output_index: 0, arguments: '{"path":"src/a.ts"}' }],
        ['response.function_call_arguments.done', { type: 'response.function_call_arguments.done', item_id: 'fc_2', output_index: 1, arguments: '{"pattern":"**/*.ts"}' }],
        ['response.output_item.done', { type: 'response.output_item.done', output_index: 0, item: functionItem('fc_1', 'call_read', 'read', '{"path":"src/a.ts"}') }],
        ['response.output_item.done', { type: 'response.output_item.done', output_index: 1, item: functionItem('fc_2', 'call_glob', 'glob', '{"pattern":"**/*.ts"}') }],
        [
          'response.completed',
          {
            type: 'response.completed',
            response: {
              id: 'resp_tools',
              status: 'completed',
              output: [
                functionItem('fc_1', 'call_read', 'read', '{"path":"src/a.ts"}'),
                functionItem('fc_2', 'call_glob', 'glob', '{"pattern":"**/*.ts"}'),
              ],
              usage: { input_tokens: 20, output_tokens: 9 },
            },
          },
        ],
      ]
      for (const [name, payload] of events) sendSseEvent(res, name, payload)
      res.end()
    })
    try {
      const route = responsesRoute(server.baseUrl)
      const events = await collectEvents(
        createLlmAdapter(route),
        makeRequest(route, [{ role: 'user', content: '读文件' }], { tools: TOOLS }),
      )
      expect(errorsOf(events)).toEqual([])
      expect(toolStartsOf(events).map((event) => [event.index, event.callId, event.name])).toEqual([
        [0, 'call_read', 'read'],
        [1, 'call_glob', 'glob'],
      ])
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
        { type: 'tool_call.done', index: 0, callId: 'call_read', name: 'read', arguments: '{"path":"src/a.ts"}' },
        { type: 'tool_call.done', index: 1, callId: 'call_glob', name: 'glob', arguments: '{"pattern":"**/*.ts"}' },
      ])
      expect(toolDonesOf(events)).toHaveLength(2) // 不重复 done
      expect(usageOf(events)).toEqual({ inputTokens: 20, outputTokens: 9 })
      expect(doneOf(events)).toEqual([{ type: 'done', finishReason: 'tool_calls', responseId: 'resp_tools' }])
    } finally {
      await server.close()
    }
  })

  it('两轮恢复：由 messages 重建 input（assistant 正文 + function_call + function_call_output，call_id 匹配且顺序保持）', async () => {
    const toolArgs = '{"path":"src/a.ts"}'
    const toolOutput = '{"ok":true,"data":{"content":"hello"}}'
    const server = await startFixtureServer((_req, res) => {
      sseHead(res)
      const requestNumber = server.requests.length
      if (requestNumber === 1) {
        sendSseEvent(res, 'response.created', { type: 'response.created', response: { id: 'resp_r1', status: 'in_progress', output: [] } })
        sendSseEvent(res, 'response.output_item.added', {
          type: 'response.output_item.added',
          output_index: 0,
          item: { id: 'fc_1', type: 'function_call', status: 'in_progress', call_id: 'call_read', name: 'read', arguments: '' },
        })
        sendSseEvent(res, 'response.function_call_arguments.delta', {
          type: 'response.function_call_arguments.delta',
          item_id: 'fc_1',
          output_index: 0,
          delta: toolArgs,
        })
        sendSseEvent(res, 'response.output_item.done', {
          type: 'response.output_item.done',
          output_index: 0,
          item: functionItem('fc_1', 'call_read', 'read', toolArgs),
        })
        sendSseEvent(res, 'response.completed', {
          type: 'response.completed',
          response: { id: 'resp_r1', status: 'completed', output: [functionItem('fc_1', 'call_read', 'read', toolArgs)] },
        })
        res.end()
        return
      }
      sendSseEvent(res, 'response.created', { type: 'response.created', response: { id: 'resp_r2', status: 'in_progress', output: [] } })
      sendSseEvent(res, 'response.output_text.delta', { type: 'response.output_text.delta', delta: '文件里是 hello。' })
      sendSseEvent(res, 'response.completed', {
        type: 'response.completed',
        response: {
          id: 'resp_r2',
          status: 'completed',
          output: [messageItem('msg_2', '文件里是 hello。')],
          usage: { input_tokens: 40, output_tokens: 8 },
        },
      })
      res.end()
    })
    try {
      const route = responsesRoute(server.baseUrl)
      const baseMessages: ModelMessage[] = [
        { role: 'system', content: '你是设计作者' },
        { role: 'user', content: '读取 src/a.ts 并说明' },
      ]
      const adapter = createLlmAdapter(route)
      const first = await collectEvents(adapter, makeRequest(route, baseMessages, { tools: TOOLS }))
      expect(toolDonesOf(first)).toEqual([
        { type: 'tool_call.done', index: 0, callId: 'call_read', name: 'read', arguments: toolArgs },
      ])
      expect(doneOf(first)[0].finishReason).toBe('tool_calls')

      const secondMessages: ModelMessage[] = [
        ...baseMessages,
        {
          role: 'assistant',
          content: '我先读文件',
          toolCalls: [{ callId: 'call_read', name: 'read', arguments: toolArgs }],
        },
        { role: 'tool', content: toolOutput, toolCallId: 'call_read', name: 'read' },
      ]
      const second = await collectEvents(adapter, makeRequest(route, secondMessages, { tools: TOOLS }))
      expect(textOf(second)).toBe('文件里是 hello。')
      expect(doneOf(second)).toEqual([{ type: 'done', finishReason: 'stop', responseId: 'resp_r2' }])

      expect(server.requests).toHaveLength(2)
      const secondBody = server.requests[1].body as unknown as ResponsesRequestBody
      expect(secondBody.instructions).toBe('你是设计作者')
      expect(secondBody.input).toEqual([
        { role: 'user', content: '读取 src/a.ts 并说明' },
        { role: 'assistant', content: '我先读文件' },
        { type: 'function_call', call_id: 'call_read', name: 'read', arguments: toolArgs },
        { type: 'function_call_output', call_id: 'call_read', output: toolOutput },
      ])
      expect(secondBody).not.toHaveProperty('previous_response_id')
      // 第一轮请求里没有历史 function_call/output
      const firstBody = server.requests[0].body as unknown as ResponsesRequestBody
      expect(firstBody.input).toEqual([{ role: 'user', content: '读取 src/a.ts 并说明' }])
    } finally {
      await server.close()
    }
  })

  it('仅从 output_item.done 拿到 name 时：先缓存参数，name 到达后按 start→delta→done 发出', async () => {
    const server = await startFixtureServer((_req, res) => {
      sseHead(res)
      // added 里没有 name，参数先到；name 只在 output_item.done 出现
      sendSseEvent(res, 'response.output_item.added', {
        type: 'response.output_item.added',
        output_index: 0,
        item: { id: 'fc_x', type: 'function_call', status: 'in_progress', call_id: 'call_x', arguments: '' },
      })
      sendSseEvent(res, 'response.function_call_arguments.delta', {
        type: 'response.function_call_arguments.delta',
        item_id: 'fc_x',
        output_index: 0,
        delta: '{"path":"x.ts"}',
      })
      sendSseEvent(res, 'response.output_item.done', {
        type: 'response.output_item.done',
        output_index: 0,
        item: functionItem('fc_x', 'call_x', 'read', '{"path":"x.ts"}'),
      })
      sendSseEvent(res, 'response.completed', {
        type: 'response.completed',
        response: {
          id: 'resp_x',
          status: 'completed',
          output: [functionItem('fc_x', 'call_x', 'read', '{"path":"x.ts"}')],
        },
      })
      res.end()
    })
    try {
      const route = responsesRoute(server.baseUrl)
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }], { tools: TOOLS }))
      expect(errorsOf(events)).toEqual([])
      const types = events.map((event) => event.type)
      expect(types.indexOf('tool_call.start')).toBeLessThan(types.indexOf('tool_call.delta'))
      expect(types.indexOf('tool_call.delta')).toBeLessThan(types.indexOf('tool_call.done'))
      expect(toolDonesOf(events)).toEqual([
        { type: 'tool_call.done', index: 0, callId: 'call_x', name: 'read', arguments: '{"path":"x.ts"}' },
      ])
    } finally {
      await server.close()
    }
  })
})

describe('ResponsesAdapter：异常与不完整响应', () => {
  it('工具缺 name / 参数非法 JSON：不输出 done，completed 时按 MODEL_INVALID_RESPONSE 错误结束', async () => {
    const server = await startFixtureServer((req, res) => {
      const path = (req.url ?? '').split('/')[1]
      sseHead(res)
      if (path === 'noname') {
        sendSseEvent(res, 'response.output_item.added', {
          type: 'response.output_item.added',
          output_index: 0,
          item: { id: 'fc_n', type: 'function_call', status: 'in_progress', call_id: 'call_n', arguments: '' },
        })
        sendSseEvent(res, 'response.function_call_arguments.delta', {
          type: 'response.function_call_arguments.delta',
          item_id: 'fc_n',
          output_index: 0,
          delta: '{}',
        })
        sendSseEvent(res, 'response.output_item.done', {
          type: 'response.output_item.done',
          output_index: 0,
          item: { id: 'fc_n', type: 'function_call', status: 'completed', call_id: 'call_n', arguments: '{}' },
        })
        sendSseEvent(res, 'response.completed', {
          type: 'response.completed',
          response: {
            id: 'resp_n',
            status: 'completed',
            output: [{ id: 'fc_n', type: 'function_call', status: 'completed', call_id: 'call_n', arguments: '{}' }],
          },
        })
      } else {
        sendSseEvent(res, 'response.output_item.added', {
          type: 'response.output_item.added',
          output_index: 0,
          item: { id: 'fc_b', type: 'function_call', status: 'in_progress', call_id: 'call_b', name: 'write', arguments: '' },
        })
        sendSseEvent(res, 'response.function_call_arguments.delta', {
          type: 'response.function_call_arguments.delta',
          item_id: 'fc_b',
          output_index: 0,
          delta: '{"path":',
        })
        sendSseEvent(res, 'response.output_item.done', {
          type: 'response.output_item.done',
          output_index: 0,
          item: functionItem('fc_b', 'call_b', 'write', '{"path":'),
        })
        sendSseEvent(res, 'response.completed', {
          type: 'response.completed',
          response: {
            id: 'resp_b',
            status: 'completed',
            output: [functionItem('fc_b', 'call_b', 'write', '{"path":')],
          },
        })
      }
      res.end()
    })
    try {
      for (const path of ['noname', 'badargs']) {
        const route = responsesRoute(`${server.baseUrl}/${path}`)
        const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }], { tools: TOOLS }))
        expect(errorsOf(events), path).toEqual([
          expect.objectContaining({ code: LLM_ERROR_CODES.INVALID_RESPONSE, retryable: false }),
        ])
        expect(toolDonesOf(events), path).toEqual([])
        expect(doneOf(events), path).toEqual([])
      }
    } finally {
      await server.close()
    }
  })

  it('断流：未收到终态事件 → 已发正文保留，发可重试的 MODEL_STREAM_INCOMPLETE，不补 done', async () => {
    const server = await startFixtureServer((_req, res) => {
      sseHead(res)
      sendSseEvent(res, 'response.output_text.delta', { type: 'response.output_text.delta', delta: '写到一半' })
      res.end()
    })
    try {
      const route = responsesRoute(server.baseUrl)
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }]))
      expect(textOf(events)).toBe('写到一半')
      expect(errorsOf(events)).toEqual([
        expect.objectContaining({ code: LLM_ERROR_CODES.STREAM_INCOMPLETE, retryable: true }),
      ])
      expect(doneOf(events)).toEqual([])
    } finally {
      await server.close()
    }
  })

  it('工具调用已 done 但终态缺失：仍按断流报错，不输出 done（core 不执行工具）', async () => {
    const server = await startFixtureServer((_req, res) => {
      sseHead(res)
      sendSseEvent(res, 'response.output_item.added', {
        type: 'response.output_item.added',
        output_index: 0,
        item: { id: 'fc_1', type: 'function_call', status: 'in_progress', call_id: 'call_1', name: 'read', arguments: '' },
      })
      sendSseEvent(res, 'response.function_call_arguments.delta', {
        type: 'response.function_call_arguments.delta',
        item_id: 'fc_1',
        output_index: 0,
        delta: '{"path":"a.ts"}',
      })
      sendSseEvent(res, 'response.output_item.done', {
        type: 'response.output_item.done',
        output_index: 0,
        item: functionItem('fc_1', 'call_1', 'read', '{"path":"a.ts"}'),
      })
      res.end()
    })
    try {
      const route = responsesRoute(server.baseUrl)
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }], { tools: TOOLS }))
      expect(toolDonesOf(events)).toHaveLength(1)
      expect(errorsOf(events)[0]).toMatchObject({ code: LLM_ERROR_CODES.STREAM_INCOMPLETE, retryable: true })
      expect(doneOf(events)).toEqual([])
    } finally {
      await server.close()
    }
  })

  it('response.incomplete：max_output_tokens → done(length)，content_filter → done(content_filter)，未闭合工具不发 done', async () => {
    const server = await startFixtureServer((req, res) => {
      const path = (req.url ?? '').split('/')[1]
      sseHead(res)
      sendSseEvent(res, 'response.output_text.delta', { type: 'response.output_text.delta', delta: '被截断的正文' })
      sendSseEvent(res, 'response.output_item.added', {
        type: 'response.output_item.added',
        output_index: 1,
        item: { id: 'fc_part', type: 'function_call', status: 'in_progress', call_id: 'call_part', name: 'write', arguments: '' },
      })
      sendSseEvent(res, 'response.function_call_arguments.delta', {
        type: 'response.function_call_arguments.delta',
        item_id: 'fc_part',
        output_index: 1,
        delta: '{"path":"a',
      })
      const reason = path === 'filter' ? 'content_filter' : 'max_output_tokens'
      sendSseEvent(res, 'response.incomplete', {
        type: 'response.incomplete',
        response: {
          id: 'resp_inc',
          status: 'incomplete',
          incomplete_details: { reason },
          output: [messageItem('msg_inc', '被截断的正文')],
          usage: { input_tokens: 15, output_tokens: 7 },
        },
      })
      res.end()
    })
    try {
      const route = responsesRoute(`${server.baseUrl}/max`)
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }], { tools: TOOLS }))
      expect(textOf(events)).toBe('被截断的正文') // output 兜底不重复正文
      expect(toolDonesOf(events)).toEqual([])
      expect(usageOf(events)).toEqual({ inputTokens: 15, outputTokens: 7 })
      expect(doneOf(events)).toEqual([{ type: 'done', finishReason: 'length', responseId: 'resp_inc' }])

      const filterRoute = responsesRoute(`${server.baseUrl}/filter`)
      const filterEvents = await collectEvents(createLlmAdapter(filterRoute), makeRequest(filterRoute, [{ role: 'user', content: 'x' }], { tools: TOOLS }))
      expect(doneOf(filterEvents)).toEqual([{ type: 'done', finishReason: 'content_filter', responseId: 'resp_inc' }])
      expect(toolDonesOf(filterEvents)).toEqual([])
    } finally {
      await server.close()
    }
  })

  it('response.completed 中 status=incomplete 也按截断处理', async () => {
    const server = await startFixtureServer((_req, res) => {
      sseHead(res)
      sendSseEvent(res, 'response.completed', {
        type: 'response.completed',
        response: {
          id: 'resp_ci',
          status: 'incomplete',
          incomplete_details: { reason: 'max_output_tokens' },
          output: [messageItem('m', '半截')],
        },
      })
      res.end()
    })
    try {
      const route = responsesRoute(server.baseUrl)
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }]))
      expect(textOf(events)).toBe('半截')
      expect(doneOf(events)).toEqual([{ type: 'done', finishReason: 'length', responseId: 'resp_ci' }])
    } finally {
      await server.close()
    }
  })

  it('response.failed / error 事件：按错误语义映射（溢出/限流/服务错误/非法请求）', async () => {
    const cases: Array<{ path: string; event: [string, Record<string, unknown>]; expect: { code: string; retryable: boolean } }> = [
      {
        path: 'overflow',
        event: ['response.failed', { type: 'response.failed', response: { status: 'failed', error: { code: 'context_length_exceeded', message: "This model's maximum context length is 128000 tokens" } } }],
        expect: { code: LLM_ERROR_CODES.OVERFLOW, retryable: false },
      },
      {
        path: 'rate',
        event: ['response.failed', { type: 'response.failed', response: { status: 'failed', error: { code: 'rate_limit_exceeded', message: 'Rate limit reached for requests' } } }],
        expect: { code: LLM_ERROR_CODES.RATE_LIMITED, retryable: true },
      },
      {
        path: 'server',
        event: ['response.failed', { type: 'response.failed', response: { status: 'failed', error: { code: 'server_error', message: 'internal server error' } } }],
        expect: { code: LLM_ERROR_CODES.UNAVAILABLE, retryable: true },
      },
      {
        path: 'invalid',
        event: ['response.failed', { type: 'response.failed', response: { status: 'failed', error: { code: 'invalid_request_error', message: 'invalid parameter: tools' } } }],
        expect: { code: LLM_ERROR_CODES.INVALID_RESPONSE, retryable: false },
      },
      {
        path: 'errorevent',
        event: ['error', { type: 'error', code: 'rate_limit_exceeded', message: 'too many requests' }],
        expect: { code: LLM_ERROR_CODES.RATE_LIMITED, retryable: true },
      },
      {
        path: 'errorevent2',
        event: ['error', { type: 'error', error: { code: 'invalid_request_error', message: 'bad request: unknown parameter' } }],
        expect: { code: LLM_ERROR_CODES.INVALID_RESPONSE, retryable: false },
      },
      {
        path: 'failednodetail',
        event: ['response.failed', { type: 'response.failed', response: { status: 'failed' } }],
        expect: { code: LLM_ERROR_CODES.UNAVAILABLE, retryable: true },
      },
    ]
    const server = await startFixtureServer((req, res) => {
      const path = (req.url ?? '').split('/')[1]
      const found = cases.find((item) => item.path === path)
      sseHead(res)
      if (!found) {
        res.end()
        return
      }
      sendSseEvent(res, found.event[0], found.event[1])
      res.end()
    })
    try {
      for (const item of cases) {
        const route = responsesRoute(`${server.baseUrl}/${item.path}`)
        const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }]))
        expect(errorsOf(events), item.path).toEqual([expect.objectContaining(item.expect)])
        expect(doneOf(events), item.path).toEqual([])
      }
    } finally {
      await server.close()
    }
  })

  it('重复 response.completed 只处理一次；end 事件后不再读取', async () => {
    const server = await startFixtureServer((_req, res) => {
      sseHead(res)
      sendSseEvent(res, 'response.output_text.delta', { type: 'response.output_text.delta', delta: '一次' })
      sendSseEvent(res, 'response.completed', {
        type: 'response.completed',
        response: { id: 'resp_dup', status: 'completed', output: [messageItem('m', '一次')], usage: { input_tokens: 1, output_tokens: 1 } },
      })
      sendSseEvent(res, 'response.output_text.delta', { type: 'response.output_text.delta', delta: '二次' })
      sendSseEvent(res, 'response.completed', {
        type: 'response.completed',
        response: { id: 'resp_dup2', status: 'completed', output: [messageItem('m2', '二次')] },
      })
      res.end()
    })
    try {
      const route = responsesRoute(server.baseUrl)
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }]))
      expect(textOf(events)).toBe('一次')
      expect(doneOf(events)).toEqual([{ type: 'done', finishReason: 'stop', responseId: 'resp_dup' }])
      expect(usageOf(events)).toEqual({ inputTokens: 1, outputTokens: 1 })
    } finally {
      await server.close()
    }
  })

  it('无 usage 时不发 usage 事件', async () => {
    const server = await startFixtureServer((_req, res) => {
      sseHead(res)
      sendSseEvent(res, 'response.output_text.delta', { type: 'response.output_text.delta', delta: '好' })
      sendSseEvent(res, 'response.completed', {
        type: 'response.completed',
        response: { id: 'resp_nu', status: 'completed', output: [messageItem('m', '好')] },
      })
      res.end()
    })
    try {
      const route = responsesRoute(server.baseUrl)
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }]))
      expect(textOf(events)).toBe('好')
      expect(usageOf(events)).toBeUndefined()
      expect(doneOf(events)[0].finishReason).toBe('stop')
    } finally {
      await server.close()
    }
  })
})

describe('ResponsesAdapter：非流式回退、HTTP 错误、超时与无密钥', () => {
  it('application/json 完整响应：output 项重建正文、工具调用与用量', async () => {
    const server = await startFixtureServer((_req, res) => {
      jsonResponse(res, 200, {
        id: 'resp_json',
        status: 'completed',
        output: [
          messageItem('m1', '正文来自 output'),
          functionItem('fc1', 'call_json', 'read', '{"path":"a.ts"}'),
        ],
        usage: { input_tokens: 11, output_tokens: 22, input_tokens_details: { cached_tokens: 3 } },
      })
    })
    try {
      const route = responsesRoute(server.baseUrl)
      const events = await collectEvents(
        createLlmAdapter(route),
        makeRequest(route, [{ role: 'user', content: 'x' }], { tools: TOOLS, stream: false }),
      )
      expect(errorsOf(events)).toEqual([])
      expect(textOf(events)).toBe('正文来自 output')
      expect(toolStartsOf(events)).toEqual([{ type: 'tool_call.start', index: 1, callId: 'call_json', name: 'read' }])
      // 无 delta 时补一段完整参数 delta，再发 done
      const deltas = events.filter(
        (event): event is Extract<ModelStreamEvent, { type: 'tool_call.delta' }> => event.type === 'tool_call.delta',
      )
      expect(deltas).toEqual([{ type: 'tool_call.delta', index: 1, callId: 'call_json', argumentsDelta: '{"path":"a.ts"}' }])
      expect(toolDonesOf(events)).toEqual([
        { type: 'tool_call.done', index: 1, callId: 'call_json', name: 'read', arguments: '{"path":"a.ts"}' },
      ])
      expect(usageOf(events)).toEqual({ inputTokens: 11, outputTokens: 22, cachedTokens: 3 })
      expect(doneOf(events)).toEqual([{ type: 'done', finishReason: 'tool_calls', responseId: 'resp_json' }])
      const body = server.requests[0].body as unknown as ResponsesRequestBody
      expect(body.stream).toBe(false)
    } finally {
      await server.close()
    }
  })

  it('application/json 的 incomplete / failed 状态按对应语义处理', async () => {
    const server = await startFixtureServer((req, res) => {
      const path = (req.url ?? '').split('/')[1]
      if (path === 'inc') {
        jsonResponse(res, 200, {
          id: 'resp_ji',
          status: 'incomplete',
          incomplete_details: { reason: 'max_output_tokens' },
          output: [messageItem('m', '半截')],
          usage: { input_tokens: 2, output_tokens: 3 },
        })
        return
      }
      jsonResponse(res, 200, {
        id: 'resp_jf',
        status: 'failed',
        error: { code: 'server_error', message: 'internal server error' },
      })
    })
    try {
      const incRoute = responsesRoute(`${server.baseUrl}/inc`)
      const incEvents = await collectEvents(createLlmAdapter(incRoute), makeRequest(incRoute, [{ role: 'user', content: 'x' }], { stream: false }))
      expect(textOf(incEvents)).toBe('半截')
      expect(doneOf(incEvents)).toEqual([{ type: 'done', finishReason: 'length', responseId: 'resp_ji' }])
      expect(usageOf(incEvents)).toEqual({ inputTokens: 2, outputTokens: 3 })

      const failedRoute = responsesRoute(`${server.baseUrl}/failed`)
      const failedEvents = await collectEvents(createLlmAdapter(failedRoute), makeRequest(failedRoute, [{ role: 'user', content: 'x' }], { stream: false }))
      expect(errorsOf(failedEvents)).toEqual([
        expect.objectContaining({ code: LLM_ERROR_CODES.UNAVAILABLE, retryable: true }),
      ])
      expect(doneOf(failedEvents)).toEqual([])
    } finally {
      await server.close()
    }
  })

  it('SSE 未发 delta 仅 completed.output 带正文时补发一次正文；output_item.done 与 completed 不重复', async () => {
    const server = await startFixtureServer((_req, res) => {
      sseHead(res)
      // 既没有 output_text.delta，也在 output_item.done 里给了 message
      sendSseEvent(res, 'response.output_item.done', {
        type: 'response.output_item.done',
        output_index: 0,
        item: messageItem('m_only', '仅末帧正文'),
      })
      sendSseEvent(res, 'response.completed', {
        type: 'response.completed',
        response: { id: 'resp_only', status: 'completed', output: [messageItem('m_only', '仅末帧正文')] },
      })
      res.end()
    })
    try {
      const route = responsesRoute(server.baseUrl)
      const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }]))
      expect(textOf(events)).toBe('仅末帧正文')
      expect(doneOf(events)[0].finishReason).toBe('stop')
    } finally {
      await server.close()
    }
  })

  it('HTTP 错误映射：429/401/400 溢出/500；无密钥不发请求；超时映射为可重试 MODEL_UNAVAILABLE', async () => {
    const cases: Array<{ path: string; status: number; body: unknown; expect: { code: string; retryable: boolean; status: number } }> = [
      { path: 'rate', status: 429, body: { error: { message: 'rate limit exceeded', type: 'rate_limit_error' } }, expect: { code: LLM_ERROR_CODES.RATE_LIMITED, retryable: true, status: 429 } },
      { path: 'auth', status: 401, body: { error: { message: 'invalid api key', type: 'authentication_error' } }, expect: { code: LLM_ERROR_CODES.AUTH, retryable: false, status: 401 } },
      { path: 'overflow', status: 400, body: { error: { message: 'context_length_exceeded: too many tokens', code: 'context_length_exceeded' } }, expect: { code: LLM_ERROR_CODES.OVERFLOW, retryable: false, status: 400 } },
      { path: 'server', status: 503, body: { error: { message: 'server overloaded, try again' } }, expect: { code: LLM_ERROR_CODES.UNAVAILABLE, retryable: true, status: 503 } },
    ]
    const server = await startFixtureServer((req, res) => {
      const path = (req.url ?? '').split('/')[1]
      const found = cases.find((item) => item.path === path)
      if (found) jsonResponse(res, found.status, found.body)
      else res.end()
    })
    try {
      for (const item of cases) {
        const route = responsesRoute(`${server.baseUrl}/${item.path}`)
        const events = await collectEvents(createLlmAdapter(route), makeRequest(route, [{ role: 'user', content: 'x' }]))
        expect(errorsOf(events), item.path).toEqual([expect.objectContaining({ ...item.expect })])
        expect(doneOf(events), item.path).toEqual([])
      }

      // 无密钥
      const beforeCount = server.requests.length
      const noKey = responsesRoute(server.baseUrl, { apiKey: undefined, credentialRef: undefined })
      const noKeyEvents = await collectEvents(createLlmAdapter(noKey), makeRequest(noKey, [{ role: 'user', content: 'x' }]))
      expect(errorsOf(noKeyEvents)).toEqual([
        expect.objectContaining({ code: LLM_ERROR_CODES.AUTH, retryable: false, status: 401 }),
      ])
      expect(server.requests.length).toBe(beforeCount)

      // 超时（服务端挂起不响应）
      const slowServer = await startFixtureServer(async (_req, res) => {
        await sleep(1200)
        res.end()
      })
      try {
        const slowRoute = responsesRoute(slowServer.baseUrl, { timeoutSec: 0.08 })
        const startedAt = Date.now()
        const events = await collectEvents(createLlmAdapter(slowRoute), makeRequest(slowRoute, [{ role: 'user', content: 'x' }]))
        const elapsed = Date.now() - startedAt
        expect(errorsOf(events)).toEqual([
          expect.objectContaining({ code: LLM_ERROR_CODES.UNAVAILABLE, retryable: true }),
        ])
        expect(errorsOf(events)[0].message).toContain('超时')
        expect(elapsed).toBeLessThan(1000)
        expect(doneOf(events)).toEqual([])
      } finally {
        await slowServer.close()
      }
    } finally {
      await server.close()
    }
  })

  it('createLlmAdapter(responses) 返回 ResponsesAdapter', () => {
    const adapter = createLlmAdapter(makeRoute({ baseUrl: 'http://127.0.0.1:1', protocol: 'responses' }))
    expect(adapter).toBeInstanceOf(ResponsesAdapter)
    expect(adapter.protocol).toBe('responses')
  })
})

describe('Responses 请求映射纯函数', () => {
  it('toResponsesInput：system 合并为 instructions；空正文 assistant 只输出 function_call；tool 结果配对 call_id', () => {
    const messages: ModelMessage[] = [
      { role: 'system', content: '规则一' },
      { role: 'user', content: '问题' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [
          { callId: 'call_1', name: 'read', arguments: '{"path":"a"}' },
          { callId: 'call_2', name: 'glob', arguments: '{"pattern":"*"}' },
        ],
      },
      { role: 'tool', content: '结果一', toolCallId: 'call_1', name: 'read' },
      { role: 'tool', content: '结果二', toolCallId: 'call_2', name: 'glob' },
      { role: 'assistant', content: '结论' },
      { role: 'system', content: '规则二' },
      { role: 'user', content: '追问' },
    ]
    const built = toResponsesInput(messages)
    expect(built.instructions).toBe('规则一\n\n规则二')
    expect(built.input).toEqual([
      { role: 'user', content: '问题' },
      { type: 'function_call', call_id: 'call_1', name: 'read', arguments: '{"path":"a"}' },
      { type: 'function_call', call_id: 'call_2', name: 'glob', arguments: '{"pattern":"*"}' },
      { type: 'function_call_output', call_id: 'call_1', output: '结果一' },
      { type: 'function_call_output', call_id: 'call_2', output: '结果二' },
      { role: 'assistant', content: '结论' },
      { role: 'user', content: '追问' },
    ])
    expect(toResponsesInput([{ role: 'user', content: 'x' }])).toEqual({ input: [{ role: 'user', content: 'x' }] })
  })

  it('buildResponsesRequestBody：DeepSeek 关闭发送 none，其他供应商省略；无工具不发 tools；工具定义扁平；不依赖 previous_response_id', () => {
    const route = responsesRoute('http://127.0.0.1:1', { thinking: false, effort: 'low' })
    const body = buildResponsesRequestBody(makeRequest(route, [{ role: 'user', content: 'x' }]))
    expect(body.reasoning).toEqual({ effort: 'none' })
    const other = buildResponsesRequestBody(makeRequest({ ...route, providerId: 'other' }, []))
    expect(other).not.toHaveProperty('reasoning')
    expect(body).not.toHaveProperty('tools')
    expect(body).not.toHaveProperty('instructions')
    expect(body.input).toEqual([{ role: 'user', content: 'x' }])
    expect(body.stream).toBe(true)
    expect(JSON.stringify(body)).not.toContain('previous_response_id')

    const thinkingRoute = responsesRoute('http://127.0.0.1:1', { thinking: true, effort: 'medium' })
    const withTools = buildResponsesRequestBody(
      makeRequest(thinkingRoute, [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }], { tools: TOOLS, maxOutputTokens: 512 }),
    )
    expect(withTools.reasoning).toEqual({ effort: 'high' })
    expect(buildResponsesRequestBody(makeRequest({ ...thinkingRoute, providerId: 'other' }, [])).reasoning).toEqual({ effort: 'medium' })
    expect(withTools.tools?.[0]).toEqual({
      type: 'function',
      name: 'read',
      description: '读取工作区文件',
      parameters: TOOLS[0].parameters,
    })
    expect(withTools.tools?.[0]).not.toHaveProperty('function')
    expect(withTools.max_output_tokens).toBe(512)
    expect(withTools.instructions).toBe('s')
  })
})
