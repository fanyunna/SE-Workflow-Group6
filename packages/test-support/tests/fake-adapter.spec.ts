import { describe, expect, it } from 'vitest'
import type { ModelMessage, ModelRequest, ModelRoute, ModelStreamEvent } from '@se-workflow/contracts'
import {
  FakeLlmAdapter,
  createFakeProvider,
  type FakeStep,
} from '@se-workflow/test-support'

const route: ModelRoute = {
  providerId: 'deepseek',
  modelId: 'deepseek-flash',
  protocol: 'chat_completions',
  baseUrl: 'http://127.0.0.1:1',
}

function makeRequest(overrides: Partial<ModelRequest> = {}): ModelRequest {
  const meta = {
    runId: 'run-1',
    agentId: 'agent-1',
    sessionId: 'session-1',
    role: 'host' as const,
    phase: 'clarify' as const,
    requestId: 'req-1',
    ...overrides.meta,
  }
  return {
    meta,
    route,
    messages: overrides.messages ?? [{ role: 'user', content: '做个预约系统' }],
    tools: overrides.tools ?? [
      { name: 'read', description: '读取文件', parameters: { type: 'object', properties: {} } },
    ],
    ...(overrides.maxOutputTokens !== undefined ? { maxOutputTokens: overrides.maxOutputTokens } : {}),
    stream: overrides.stream ?? true,
  }
}

async function collect(adapter: FakeLlmAdapter, request: ModelRequest, signal?: AbortSignal): Promise<ModelStreamEvent[]> {
  const events: ModelStreamEvent[] = []
  for await (const event of adapter.stream(request, signal)) events.push(event)
  return events
}

function typesOf(events: ModelStreamEvent[]): string[] {
  return events.map((event) => event.type)
}

function errorOf(events: ModelStreamEvent[]): Extract<ModelStreamEvent, { type: 'error' }>['error'] | undefined {
  const found = events.find((event): event is Extract<ModelStreamEvent, { type: 'error' }> => event.type === 'error')
  return found?.error
}

function textOf(events: ModelStreamEvent[]): string {
  return events
    .filter((event): event is Extract<ModelStreamEvent, { type: 'text.delta' }> => event.type === 'text.delta')
    .map((event) => event.text)
    .join('')
}

describe('FakeLlmAdapter：when 匹配与顺序', () => {
  it('取第一条未耗尽且 when 满足的 step；按 role/agentId/phase 匹配 meta', async () => {
    const steps: FakeStep[] = [
      { id: 'for-executor', when: { role: 'executor' }, response: { text: '执行者回复' } },
      { id: 'for-review', when: { agentId: ['reviewer-1', 'agent-x'], phase: ['resolve_req', 'requirements'] }, response: { text: '审查回复' } },
      { id: 'host', when: { role: 'host', phase: 'clarify', agentId: 'agent-1' }, response: { text: '主持人回复' } },
      { id: 'fallback-all', response: { text: '通用回复' } },
    ]
    const adapter = new FakeLlmAdapter({ steps })
    const first = await collect(adapter, makeRequest({ meta: { role: 'host', phase: 'clarify', agentId: 'agent-1' } as ModelRequest['meta'] }))
    expect(textOf(first)).toBe('主持人回复')
    const second = await collect(adapter, makeRequest({ meta: { role: 'executor', phase: 'execute', agentId: 'exec-1' } as ModelRequest['meta'] }))
    expect(textOf(second)).toBe('执行者回复')
    // 执行者 step 已耗尽 → 命中最后一条通用回复（在它之前审查 step 不匹配）
    const third = await collect(adapter, makeRequest({ meta: { role: 'executor', phase: 'execute', agentId: 'exec-1' } as ModelRequest['meta'] }))
    expect(textOf(third)).toBe('通用回复')
    // 审查 step 仍可命中（agentId 数组 + phase 数组）
    const fourth = await collect(adapter, makeRequest({ meta: { role: 'reviewer_requirements', phase: 'resolve_req', agentId: 'reviewer-1' } as ModelRequest['meta'] }))
    expect(textOf(fourth)).toBe('审查回复')
    // 通用回复默认 times=1，已耗尽 → 脚本耗尽
    const fifth = await collect(adapter, makeRequest({ meta: { role: 'executor', phase: 'execute', agentId: 'exec-1' } as ModelRequest['meta'] }))
    expect(errorOf(fifth)).toMatchObject({ code: 'FAKE_SCRIPT_EXHAUSTED', retryable: false })
  })

  it('when.index 按请求序号（从 0 开始）匹配；includes 检查最后注入/全部消息；lastToolName 看末尾 tool 消息', async () => {
    const steps: FakeStep[] = [
      { id: 'index-1', when: { index: 1 }, response: { text: '第二次请求' } },
      { id: 'has-decision', when: { includes: 'DEC-02' }, response: { text: '看到裁决' } },
      { id: 'tool-read', when: { lastToolName: 'read' }, response: { text: '读完继续' } },
      { id: 'default', times: 2, response: { text: '默认' } },
    ]
    const adapter = new FakeLlmAdapter({ steps })
    // 第 0 次：includes 不满足（消息里没有 DEC-02），无末尾 tool 消息 → 默认
    const r0 = await collect(adapter, makeRequest({ messages: [{ role: 'user', content: '开始' }] }))
    expect(textOf(r0)).toBe('默认')
    // 第 1 次：index=1 优先于 includes（顺序靠前）
    const r1 = await collect(
      adapter,
      makeRequest({
        messages: [
          { role: 'system', content: '系统提示里提到 DEC-02' },
          { role: 'user', content: '看裁决' },
        ],
      }),
    )
    expect(textOf(r1)).toBe('第二次请求')
    // 第 2 次：index 不满足，includes 在最后一条 user/system 消息里命中（即使它在 system 中）
    const r2 = await collect(
      adapter,
      makeRequest({
        messages: [
          { role: 'user', content: '旧的' },
          { role: 'system', content: '本轮注入：DEC-02 保留原申请' },
        ],
      }),
    )
    expect(textOf(r2)).toBe('看到裁决')
    // 第 3 次：includes 不满足，但末尾 tool 消息 name=read → lastToolName 命中
    const toolMessages: ModelMessage[] = [
      { role: 'user', content: '读文件' },
      { role: 'assistant', content: '', toolCalls: [{ callId: 'c1', name: 'read', arguments: '{}' }] },
      { role: 'tool', content: '{"ok":true}', toolCallId: 'c1', name: 'read' },
    ]
    const r3 = await collect(adapter, makeRequest({ messages: toolMessages }))
    expect(textOf(r3)).toBe('读完继续')
    // 第 4 次：两条都不满足 → 默认（默认 step 尚未被消耗）
    const r4 = await collect(adapter, makeRequest({ messages: [{ role: 'user', content: '其他' }] }))
    expect(textOf(r4)).toBe('默认')
  })

  it('includes 能命中全部消息中的工具调用参数与工具结果；lastToolName 回查 assistant 调用名', async () => {
    const steps: FakeStep[] = [
      { id: 'args', when: { includes: 'src/a.ts' }, response: { text: '看到了参数' } },
      { id: 'tool', when: { lastToolName: 'glob' }, response: { text: '看到了 glob' } },
    ]
    const adapter = new FakeLlmAdapter({ steps })
    const viaArgs = await collect(
      adapter,
      makeRequest({
        messages: [
          { role: 'user', content: '读' },
          { role: 'assistant', content: '', toolCalls: [{ callId: 'c1', name: 'read', arguments: '{"path":"src/a.ts"}' }] },
          { role: 'tool', content: '{"ok":true}', toolCallId: 'c1', name: 'read' },
        ],
      }),
    )
    expect(textOf(viaArgs)).toBe('看到了参数')
    // tool 消息没带 name 时，回查前一条 assistant 的对应 callId 名称
    const viaLookup = await collect(
      adapter,
      makeRequest({
        messages: [
          { role: 'user', content: '搜' },
          { role: 'assistant', content: '', toolCalls: [{ callId: 'c2', name: 'glob', arguments: '{"pattern":"*"}' }] },
          { role: 'tool', content: '[]', toolCallId: 'c2' },
        ],
      }),
    )
    expect(textOf(viaLookup)).toBe('看到了 glob')
  })

  it('lastToolName 不匹配非末尾 tool 消息（请求以 user 结尾时不命中）', async () => {
    const adapter = new FakeLlmAdapter({
      steps: [{ when: { lastToolName: 'read' }, response: { text: '不应命中' } }],
      fallback: { text: '兜底' },
    })
    const events = await collect(
      adapter,
      makeRequest({
        messages: [
          { role: 'assistant', content: '', toolCalls: [{ callId: 'c1', name: 'read', arguments: '{}' }] },
          { role: 'tool', content: '{"ok":true}', toolCallId: 'c1', name: 'read' },
          { role: 'user', content: '继续' },
        ],
      }),
    )
    expect(textOf(events)).toBe('兜底')
  })
})

describe('FakeLlmAdapter：times、fail 与 fallback', () => {
  it('times 默认 1；耗尽后跳过；相同 step 可多次服务', async () => {
    const adapter = new FakeLlmAdapter({
      steps: [
        { id: 'twice', times: 2, response: { text: ['第一回', '第二回'] } },
        { id: 'next', response: { text: '之后' } },
      ],
    })
    expect(textOf(await collect(adapter, makeRequest()))).toBe('第一回第二回')
    expect(textOf(await collect(adapter, makeRequest()))).toBe('第一回第二回')
    expect(textOf(await collect(adapter, makeRequest()))).toBe('之后')
    expect(errorOf(await collect(adapter, makeRequest()))).toMatchObject({ code: 'FAKE_SCRIPT_EXHAUSTED' })
    expect(adapter.snapshotRemaining().map((item) => [item.id, item.normal, item.fail])).toEqual([
      ['twice', 0, []],
      ['next', 0, []],
    ])
  })

  it('fail：先发 afterText 再发 error；失败不消耗正常响应；fail.times 可重复；fail 数组按序消耗', async () => {
    const adapter = new FakeLlmAdapter({
      steps: [
        {
          id: 'retry',
          times: 1,
          response: { text: '成功' },
          fail: [
            { afterText: '半截正文', code: 'MODEL_STREAM_INCOMPLETE', retryable: true, times: 2 },
            { code: 'MODEL_RATE_LIMITED', retryable: true },
          ],
        },
      ],
    })
    const first = await collect(adapter, makeRequest())
    expect(typesOf(first)).toEqual(['text.delta', 'error'])
    expect(textOf(first)).toBe('半截正文')
    expect(errorOf(first)).toEqual({
      code: 'MODEL_STREAM_INCOMPLETE',
      message: '模拟模型失败：MODEL_STREAM_INCOMPLETE',
      retryable: true,
    })
    const second = await collect(adapter, makeRequest())
    expect(typesOf(second)).toEqual(['text.delta', 'error'])
    expect(errorOf(second)?.code).toBe('MODEL_STREAM_INCOMPLETE')
    const third = await collect(adapter, makeRequest())
    expect(typesOf(third)).toEqual(['error'])
    expect(errorOf(third)).toEqual({
      code: 'MODEL_RATE_LIMITED',
      message: '模拟模型失败：MODEL_RATE_LIMITED',
      retryable: true,
      status: 429,
    })
    // 失败脚本耗尽后才消耗正常响应
    const fourth = await collect(adapter, makeRequest())
    expect(textOf(fourth)).toBe('成功')
    expect(typesOf(fourth)).toEqual(['text.delta', 'done'])
    expect(errorOf(await collect(adapter, makeRequest()))?.code).toBe('FAKE_SCRIPT_EXHAUSTED')
  })

  it('fail 缺省 code/retryable/status 有合理默认；status 可显式指定；非重试错误默认 retryable=false', async () => {
    const adapter = new FakeLlmAdapter({
      steps: [
        // fail-only step（不给 response）：每个 step 只服务一次失败，便于依次断言不同错误映射
        { id: 'a', fail: { code: 'MODEL_OVERFLOW' } },
        { id: 'b', fail: { code: 'MODEL_AUTH', status: 403 } },
        { id: 'c', fail: { message: '自定义错误', code: 'CUSTOM_CODE', retryable: false, status: 418 } },
      ],
    })
    const a = errorOf(await collect(adapter, makeRequest()))
    expect(a).toEqual({ code: 'MODEL_OVERFLOW', message: '模拟模型失败：MODEL_OVERFLOW', retryable: false, status: 400 })
    const b = errorOf(await collect(adapter, makeRequest()))
    expect(b).toEqual({ code: 'MODEL_AUTH', message: '模拟模型失败：MODEL_AUTH', retryable: false, status: 403 })
    const c = errorOf(await collect(adapter, makeRequest()))
    expect(c).toEqual({ code: 'CUSTOM_CODE', message: '自定义错误', retryable: false, status: 418 })
  })

  it('fail-only step（不给 response）：只服务 fail.times 次，之后耗尽跳过', async () => {
    const adapter = new FakeLlmAdapter({
      steps: [
        { id: 'fail-only', fail: { code: 'MODEL_STREAM_INCOMPLETE', afterText: '片', retryable: true }, response: undefined },
        { id: 'ok', response: { text: '好了' } },
      ],
    })
    expect(errorOf(await collect(adapter, makeRequest()))?.code).toBe('MODEL_STREAM_INCOMPLETE')
    expect(textOf(await collect(adapter, makeRequest()))).toBe('好了')
    expect(errorOf(await collect(adapter, makeRequest()))?.code).toBe('FAKE_SCRIPT_EXHAUSTED')
  })

  it('无匹配 step 且无 fallback：FAKE_SCRIPT_EXHAUSTED 且 message 含 role/phase/最近消息摘要', async () => {
    const adapter = new FakeLlmAdapter({
      steps: [{ when: { role: 'executor' }, response: { text: '仅执行者' } }],
    })
    const events = await collect(
      adapter,
      makeRequest({
        meta: { role: 'discussant', phase: 'speak', agentId: 'agent-9' } as ModelRequest['meta'],
        messages: [
          { role: 'system', content: '系统' },
          { role: 'user', content: '请说明你对预约冲突的看法' },
        ],
      }),
    )
    const error = errorOf(events)
    expect(error).toBeDefined()
    expect(error?.code).toBe('FAKE_SCRIPT_EXHAUSTED')
    expect(error?.retryable).toBe(false)
    expect(error?.message).toContain('role=discussant')
    expect(error?.message).toContain('phase=speak')
    expect(error?.message).toContain('agentId=agent-9')
    expect(error?.message).toContain('预约冲突')
    expect(typesOf(events)).toEqual(['error'])
  })

  it('fallback：无匹配时使用兜底响应（不消耗 steps），且记录请求', async () => {
    const adapter = new FakeLlmAdapter({
      // 默认请求 role=host，这里的 step 只匹配 executor → 两次请求都落到 fallback
      steps: [{ when: { role: 'executor' }, response: { text: '仅执行者' } }],
      fallback: { text: '兜底回复' },
    })
    expect(textOf(await collect(adapter, makeRequest()))).toBe('兜底回复')
    expect(textOf(await collect(adapter, makeRequest()))).toBe('兜底回复')
    expect(adapter.requests).toHaveLength(2)
    // fallback 也可以给 FakeStep 形态
    const withStep = new FakeLlmAdapter({
      steps: [],
      fallback: { response: { text: '步骤兜底' }, id: 'fb' },
    })
    expect(textOf(await collect(withStep, makeRequest()))).toBe('步骤兜底')
  })
})

describe('FakeLlmAdapter：响应事件形状与请求记录', () => {
  it('文本字符串单块、数组分块；无 usage 不发 usage；有 usage 才发', async () => {
    const adapter = new FakeLlmAdapter({
      steps: [
        { id: 'single', response: { text: '一整段' } },
        { id: 'chunks', response: { text: ['第一段', '', '第二段'], usage: { inputTokens: 10, outputTokens: 4 } } },
        { id: 'no-usage', response: { text: '没有用量', usage: undefined } },
        { id: 'cached', response: { text: 'x', usage: { inputTokens: 1, outputTokens: 2, cachedTokens: 0 } } },
      ],
    })
    const single = await collect(adapter, makeRequest())
    expect(typesOf(single)).toEqual(['text.delta', 'done'])
    expect(single[0]).toEqual({ type: 'text.delta', text: '一整段' })
    expect(single[1]).toEqual({ type: 'done', finishReason: 'stop' })

    const chunks = await collect(adapter, makeRequest())
    expect(typesOf(chunks)).toEqual(['text.delta', 'text.delta', 'usage', 'done'])
    expect(textOf(chunks)).toBe('第一段第二段')
    expect(chunks[2]).toEqual({ type: 'usage', usage: { inputTokens: 10, outputTokens: 4 } })
    expect(chunks[3]).toEqual({ type: 'done', finishReason: 'stop' })

    const noUsage = await collect(adapter, makeRequest())
    expect(typesOf(noUsage)).toEqual(['text.delta', 'done'])
    expect(noUsage.some((event) => event.type === 'usage')).toBe(false)

    const cached = await collect(adapter, makeRequest())
    expect(cached.find((event) => event.type === 'usage')).toEqual({
      type: 'usage',
      usage: { inputTokens: 1, outputTokens: 2, cachedTokens: 0 },
    })
  })

  it('toolCalls 依次 start→分两段 delta→done；对象参数序列化为 JSON；默认 finishReason=tool_calls；字符串参数原样', async () => {
    const adapter = new FakeLlmAdapter({
      steps: [
        {
          response: {
            text: '我先读文件',
            toolCalls: [
              { name: 'read', arguments: { path: 'src/a.ts' }, id: 'call_read' },
              { name: 'glob', arguments: '{"pattern":"**/*.ts"}' },
            ],
            usage: { inputTokens: 20, outputTokens: 9 },
          },
        },
      ],
    })
    const events = await collect(adapter, makeRequest())
    expect(typesOf(events)).toEqual([
      'text.delta',
      'tool_call.start',
      'tool_call.delta',
      'tool_call.delta',
      'tool_call.done',
      'tool_call.start',
      'tool_call.delta',
      'tool_call.delta',
      'tool_call.done',
      'usage',
      'done',
    ])
    const starts = events.filter((event) => event.type === 'tool_call.start')
    expect(starts).toEqual([
      { type: 'tool_call.start', index: 0, callId: 'call_read', name: 'read' },
      { type: 'tool_call.start', index: 1, callId: 'call_0_1', name: 'glob' },
    ])
    const dones = events.filter((event) => event.type === 'tool_call.done')
    expect(dones).toEqual([
      { type: 'tool_call.done', index: 0, callId: 'call_read', name: 'read', arguments: '{"path":"src/a.ts"}' },
      { type: 'tool_call.done', index: 1, callId: 'call_0_1', name: 'glob', arguments: '{"pattern":"**/*.ts"}' },
    ])
    // 参数拆两段，拼起来等于完整参数
    const firstDeltas = events.filter(
      (event): event is Extract<ModelStreamEvent, { type: 'tool_call.delta' }> =>
        event.type === 'tool_call.delta' && event.index === 0,
    )
    expect(firstDeltas).toHaveLength(2)
    expect(firstDeltas.map((event) => event.argumentsDelta).join('')).toBe('{"path":"src/a.ts"}')
    expect(events[events.length - 1]).toEqual({ type: 'done', finishReason: 'tool_calls' })
  })

  it('finishReason=length/content_filter 时不发工具调用；显式 stop 但带 toolCalls 仍发调用；done 按指定 finishReason', async () => {
    const adapter = new FakeLlmAdapter({
      steps: [
        { response: { text: '被截断', finishReason: 'length', toolCalls: [{ name: 'read', arguments: {} }] } },
        { response: { text: '被过滤', finishReason: 'content_filter' } },
        { response: { text: '带调用但 stop', finishReason: 'stop', toolCalls: [{ name: 'read', arguments: '{}' }] } },
      ],
    })
    const lengthEvents = await collect(adapter, makeRequest())
    expect(typesOf(lengthEvents)).toEqual(['text.delta', 'done'])
    expect(lengthEvents[1]).toEqual({ type: 'done', finishReason: 'length' })

    const filterEvents = await collect(adapter, makeRequest())
    expect(filterEvents[1]).toEqual({ type: 'done', finishReason: 'content_filter' })

    const stopWithTools = await collect(adapter, makeRequest())
    expect(stopWithTools.some((event) => event.type === 'tool_call.done')).toBe(true)
    expect(stopWithTools[stopWithTools.length - 1]).toEqual({ type: 'done', finishReason: 'stop' })
  })

  it('requests 记录 meta、消息数、最后一条内容、最后 user 内容、工具名与匹配到的 step；reset 清空并重置脚本', async () => {
    const adapter = new FakeLlmAdapter({
      steps: [
        { id: 'first', response: { text: '一' } },
        { id: 'second', when: { includes: '第二轮' }, response: { text: '二' } },
      ],
    })
    const messages1: ModelMessage[] = [
      { role: 'system', content: '系统' },
      { role: 'user', content: '第一轮' },
      { role: 'assistant', content: '先读', toolCalls: [{ callId: 'c1', name: 'read', arguments: '{}' }] },
      { role: 'tool', content: '{"ok":true}', toolCallId: 'c1', name: 'read' },
    ]
    await collect(adapter, makeRequest({ messages: messages1, maxOutputTokens: 512 }))
    const rec1 = adapter.requests[0]
    expect(rec1.index).toBe(0)
    expect(rec1.requestId).toBe('req-1')
    expect(rec1.meta.role).toBe('host')
    expect(rec1.messageCount).toBe(4)
    expect(rec1.lastContent).toBe('{"ok":true}')
    expect(rec1.lastUserContent).toBe('第一轮')
    expect(rec1.lastToolName).toBe('read')
    expect(rec1.toolNames).toEqual(['read'])
    expect(rec1.tools[0].name).toBe('read')
    expect(rec1.stream).toBe(true)
    expect(rec1.maxOutputTokens).toBe(512)
    expect(rec1.matchedStepId).toBe('first')
    expect(rec1.matchedStepIndex).toBe(0)
    // 记录的是快照：修改原消息不影响记录
    messages1[1].content = '被改了'
    expect(rec1.messages[1].content).toBe('第一轮')
    expect(rec1.messages[1]).not.toBe(messages1[1])

    const second = await collect(
      adapter,
      makeRequest({
        messages: [
          { role: 'user', content: '第一轮' },
          { role: 'user', content: '第二轮' },
        ],
      }),
    )
    expect(textOf(second)).toBe('二')
    expect(adapter.requests[1].matchedStepId).toBe('second')

    adapter.reset()
    expect(adapter.requests).toHaveLength(0)
    expect(adapter.snapshotRemaining().map((item) => item.normal)).toEqual([1, 1])
    const afterReset = await collect(adapter, makeRequest({ messages: [{ role: 'user', content: '第一轮' }] }))
    expect(textOf(afterReset)).toBe('一')
    expect(adapter.requests).toHaveLength(1)
    expect(adapter.requests[0].index).toBe(0)
  })

  it('createFakeProvider 返回 { adapter, steps, requests, reset }，requests 与 adapter.requests 同引用', async () => {
    const steps: FakeStep[] = [{ when: { role: 'host' }, response: { text: '主持' } }]
    const provider = createFakeProvider(steps)
    expect(provider.adapter).toBeInstanceOf(FakeLlmAdapter)
    expect(provider.steps).toBe(steps)
    expect(provider.requests).toBe(provider.adapter.requests)
    expect(textOf(await collect(provider.adapter, makeRequest()))).toBe('主持')
    expect(provider.requests).toHaveLength(1)
    provider.reset()
    expect(provider.requests).toHaveLength(0)
    expect(provider.adapter.snapshotRemaining()[0].normal).toBe(1)
  })

  it('signal 中止：开始前已中止不发任何事件；流中中止在下一事件前停止（不补 done）', async () => {
    const adapter = new FakeLlmAdapter({ steps: [{ response: { text: ['一', '二', '三'], toolCalls: [{ name: 'read', arguments: '{}' }] } }] })
    const pre = new AbortController()
    pre.abort()
    expect(await collect(adapter, makeRequest(), pre.signal)).toEqual([])
    // 中止请求不消耗脚本、不记录
    expect(adapter.requests).toHaveLength(0)

    const controller = new AbortController()
    const seen: ModelStreamEvent[] = []
    for await (const event of adapter.stream(makeRequest(), controller.signal)) {
      seen.push(event)
      if (event.type === 'text.delta') controller.abort()
    }
    expect(seen.map((event) => event.type)).toEqual(['text.delta'])
    expect(adapter.requests).toHaveLength(1)
  })
})
