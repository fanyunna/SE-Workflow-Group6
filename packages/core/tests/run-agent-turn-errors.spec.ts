import { describe, expect, it } from 'vitest'
import type { ModelStreamEvent } from '@se-workflow/contracts'
import { CORE_ERROR_CODES, type ToolOutcome } from '@se-workflow/core'
import type { FakeStep } from '@se-workflow/test-support'
import {
  DEFAULT_MESSAGES,
  createScriptedAdapter,
  eventsOfKind,
  makeHarness,
  messageDeltas,
} from './helpers.js'

const ZERO_USAGE = { inputTokens: 0, outputTokens: 0, cachedTokens: null }

describe('runAgentTurn：流中断与临时错误重试', () => {
  it('流中断（MODEL_STREAM_INCOMPLETE + afterText）：保留 partial incomplete，退避后重试成功；partial 不进入下一请求上下文', async () => {
    const harness = makeHarness({
      steps: [
        {
          fail: { afterText: '部分正文', code: 'MODEL_STREAM_INCOMPLETE', retryable: true, times: 1 },
          response: { text: '完整回答' },
        },
      ],
    })
    const result = await harness.run()
    expect(result).toEqual({ status: 'completed', finalText: '完整回答', steps: 2 })
    expect(harness.sleepCalls).toEqual([200]) // 默认 retryDelayMs=200，第 0 次重试等待 200
    expect(harness.adapter?.requests).toHaveLength(2)

    // 失败尝试保存 partial incomplete；重试成功保存新的 complete 消息（重试期间已保存的 incomplete 保留）
    expect(harness.assistantMessages).toEqual([
      { messageId: 'msg-1', content: '部分正文', complete: false, toolCalls: [], errorCode: 'MODEL_STREAM_INCOMPLETE' },
      { messageId: 'msg-2', content: '完整回答', complete: true, toolCalls: [] },
    ])
    // 两次尝试的正文都经过了 message.delta；重试使用新的 messageId 且 offset 从 0 重新计数
    expect(messageDeltas(harness, 'msg-1')).toEqual([
      { messageId: 'msg-1', sessionId: 'session-1', agentId: 'agent-1', role: 'host', offset: 0, delta: '部分正文' },
    ])
    expect(messageDeltas(harness, 'msg-2')).toEqual([
      { messageId: 'msg-2', sessionId: 'session-1', agentId: 'agent-1', role: 'host', offset: 0, delta: '完整回答' },
    ])
    // 不完整消息不出现在下一次模型上下文：第二次请求仍是原始消息
    expect(harness.adapter?.requests[1].messages).toEqual(DEFAULT_MESSAGES)
    expect(harness.adapter?.requests[1].messages.some((message) => message.content.includes('部分正文'))).toBe(false)
    // 失败的流没有 done，不记 usage；成功请求无 usage 事件 → 记 0/未知
    expect(harness.usages).toEqual([{ usage: ZERO_USAGE, requestId: 'msg-2' }])
  })

  it('429 限流：按 retryDelayMs * 2^attempt 退避重试；重试耗尽返回最后一次错误码', async () => {
    const harness = makeHarness({
      steps: [
        {
          fail: { code: 'MODEL_RATE_LIMITED', retryable: true, times: 2 },
          response: { text: '成功', usage: { inputTokens: 9, outputTokens: 3 } },
        },
      ],
      retryDelayMs: 10,
    })
    const result = await harness.run()
    expect(result).toEqual({ status: 'completed', finalText: '成功', steps: 3 })
    expect(harness.sleepCalls).toEqual([10, 20])
    expect(harness.adapter?.requests).toHaveLength(3)
    expect(harness.assistantMessages).toEqual([
      { messageId: 'msg-1', content: '', complete: false, toolCalls: [], errorCode: 'MODEL_RATE_LIMITED' },
      { messageId: 'msg-2', content: '', complete: false, toolCalls: [], errorCode: 'MODEL_RATE_LIMITED' },
      { messageId: 'msg-3', content: '成功', complete: true, toolCalls: [] },
    ])
    // 失败尝试不记录 usage；成功请求记录供应商上报的 usage
    expect(harness.usages).toEqual([{ usage: { inputTokens: 9, outputTokens: 3 }, requestId: 'msg-3' }])
    // 每次重试都使用原始上下文，不含空 partial
    expect(harness.adapter?.requests[2].messages).toEqual(DEFAULT_MESSAGES)
    // 失败尝试不产生任何公开正文/工具事件
    expect(harness.emitted.map((event) => event.kind)).toEqual(['message.delta'])
  })

  it('重试耗尽：maxRetries 默认 2（共 3 次尝试），退避 200、400 后返回最后一次错误', async () => {
    const harness = makeHarness({
      steps: [{ fail: { code: 'MODEL_UNAVAILABLE', retryable: true, times: 5 }, response: { text: '不会到达' } }],
    })
    const result = await harness.run()
    expect(result.status).toBe('failed')
    expect(result.errorCode).toBe('MODEL_UNAVAILABLE')
    expect(result.steps).toBe(3)
    expect(result.reason).toContain('MODEL_UNAVAILABLE')
    expect(harness.sleepCalls).toEqual([200, 400])
    expect(harness.adapter?.requests).toHaveLength(3)
    expect(harness.assistantMessages).toHaveLength(3)
    expect(harness.assistantMessages.every((msg) => msg.complete === false && msg.errorCode === 'MODEL_UNAVAILABLE')).toBe(true)
    expect(harness.usages).toEqual([])

    // 自定义 maxRetries=1、retryDelayMs=5：只重试 1 次
    const custom = makeHarness({
      steps: [{ fail: { code: 'MODEL_UNAVAILABLE', retryable: true, times: 5 }, response: { text: '不会到达' } }],
      maxRetries: 1,
      retryDelayMs: 5,
    })
    const customResult = await custom.run()
    expect(customResult.status).toBe('failed')
    expect(customResult.errorCode).toBe('MODEL_UNAVAILABLE')
    expect(customResult.steps).toBe(2)
    expect(custom.sleepCalls).toEqual([5])
    expect(custom.adapter?.requests).toHaveLength(2)

    // maxRetries=0：不重试
    const noRetry = makeHarness({
      steps: [{ fail: { code: 'MODEL_UNAVAILABLE', retryable: true, times: 5 }, response: { text: '不会到达' } }],
      maxRetries: 0,
    })
    const noRetryResult = await noRetry.run()
    expect(noRetryResult.status).toBe('failed')
    expect(noRetryResult.steps).toBe(1)
    expect(noRetry.sleepCalls).toEqual([])
  })

  it('MODEL_OVERFLOW 一律不重试（即使适配器误标 retryable），直接 failed；MODEL_AUTH 同样不重试', async () => {
    const overflow = makeHarness({
      steps: [{ fail: { code: 'MODEL_OVERFLOW', retryable: true, times: 2 }, response: { text: '不会到达' } }],
    })
    const overflowResult = await overflow.run()
    expect(overflowResult.status).toBe('failed')
    expect(overflowResult.errorCode).toBe('MODEL_OVERFLOW')
    expect(overflowResult.steps).toBe(1)
    expect(overflow.sleepCalls).toEqual([])
    expect(overflow.adapter?.requests).toHaveLength(1)
    expect(overflow.assistantMessages).toEqual([
      { messageId: 'msg-1', content: '', complete: false, toolCalls: [], errorCode: 'MODEL_OVERFLOW' },
    ])

    const auth = makeHarness({
      steps: [{ fail: { code: 'MODEL_AUTH', retryable: true, times: 2, status: 401 }, response: { text: '不会到达' } }],
    })
    const authResult = await auth.run()
    expect(authResult.status).toBe('failed')
    expect(authResult.errorCode).toBe('MODEL_AUTH')
    expect(authResult.steps).toBe(1)
    expect(auth.sleepCalls).toEqual([])
    expect(auth.adapter?.requests).toHaveLength(1)

    const invalid = makeHarness({
      steps: [{ fail: { code: 'MODEL_INVALID_RESPONSE', retryable: true, times: 2 }, response: { text: '不会到达' } }],
    })
    const invalidResult = await invalid.run()
    expect(invalidResult.errorCode).toBe('MODEL_INVALID_RESPONSE')
    expect(invalidResult.steps).toBe(1)
    expect(invalid.sleepCalls).toEqual([])
  })
})

describe('runAgentTurn：截断、内容过滤与异常结束', () => {
  it('finishReason=length：保存 incomplete(MODEL_TRUNCATED) 后按临时错误重试；重试成功', async () => {
    const harness = makeHarness({
      steps: [
        { response: { text: '半截正文', finishReason: 'length' } },
        { response: { text: '完整正文' } },
      ],
    })
    const result = await harness.run()
    expect(result).toEqual({ status: 'completed', finalText: '完整正文', steps: 2 })
    expect(harness.sleepCalls).toEqual([200])
    expect(harness.assistantMessages).toEqual([
      { messageId: 'msg-1', content: '半截正文', complete: false, toolCalls: [], errorCode: 'MODEL_TRUNCATED' },
      { messageId: 'msg-2', content: '完整正文', complete: true, toolCalls: [] },
    ])
    expect(harness.adapter?.requests[1].messages).toEqual(DEFAULT_MESSAGES)
    // length 的 done 事件带 usage 缺失 → core 记 0/未知；成功请求同理
    expect(harness.usages).toEqual([
      { usage: ZERO_USAGE, requestId: 'msg-1' },
      { usage: ZERO_USAGE, requestId: 'msg-2' },
    ])
  })

  it('length 重试耗尽：failed errorCode=MODEL_TRUNCATED，保留每次的 incomplete', async () => {
    const harness = makeHarness({
      steps: [{ times: 3, response: { text: '半截正文', finishReason: 'length' } }],
    })
    const result = await harness.run()
    expect(result.status).toBe('failed')
    expect(result.errorCode).toBe('MODEL_TRUNCATED')
    expect(result.steps).toBe(3)
    expect(result.reason).toContain('截断')
    expect(harness.sleepCalls).toEqual([200, 400])
    expect(harness.adapter?.requests).toHaveLength(3)
    expect(harness.assistantMessages).toHaveLength(3)
    expect(
      harness.assistantMessages.every(
        (msg) => msg.complete === false && msg.content === '半截正文' && msg.errorCode === 'MODEL_TRUNCATED',
      ),
    ).toBe(true)
  })

  it('finishReason=content_filter：保存 incomplete 后直接 failed，不重试', async () => {
    const harness = makeHarness({
      steps: [{ response: { text: '被过滤的正文', finishReason: 'content_filter' } }],
    })
    const result = await harness.run()
    expect(result.status).toBe('failed')
    expect(result.errorCode).toBe('MODEL_CONTENT_FILTER')
    expect(result.steps).toBe(1)
    expect(harness.sleepCalls).toEqual([])
    expect(harness.adapter?.requests).toHaveLength(1)
    expect(harness.assistantMessages).toEqual([
      { messageId: 'msg-1', content: '被过滤的正文', complete: false, toolCalls: [], errorCode: 'MODEL_CONTENT_FILTER' },
    ])
    // 已发出的正文保留在公开增量里
    expect(harness.emitted.map((event) => event.kind)).toEqual(['message.delta'])
  })

  it('流提前结束（无 done）：按 MODEL_STREAM_INCOMPLETE 重试；缺结束原因不补 done', async () => {
    const llm = createScriptedAdapter((_request, index): ModelStreamEvent[] =>
      index === 0
        ? [{ type: 'text.delta', text: '半截' }] // 没有 done
        : [
            { type: 'text.delta', text: '完整' },
            { type: 'done', finishReason: 'stop' },
          ],
    )
    const harness = makeHarness({ llm })
    const result = await harness.run()
    expect(result).toEqual({ status: 'completed', finalText: '完整', steps: 2 })
    expect(harness.sleepCalls).toEqual([200])
    expect(harness.assistantMessages).toEqual([
      { messageId: 'msg-1', content: '半截', complete: false, toolCalls: [], errorCode: 'MODEL_STREAM_INCOMPLETE' },
      { messageId: 'msg-2', content: '完整', complete: true, toolCalls: [] },
    ])
    // 第二次请求不含 partial
    expect(harness.emitted.filter((event) => event.kind === 'message.delta').map((event) => [event.payload.messageId, event.payload.delta])).toEqual([
      ['msg-1', '半截'],
      ['msg-2', '完整'],
    ])
  })

  it('流提前结束且不重试（maxRetries=0）：failed MODEL_STREAM_INCOMPLETE', async () => {
    const llm = createScriptedAdapter((): ModelStreamEvent[] => [{ type: 'text.delta', text: '半截' }])
    const harness = makeHarness({ llm, maxRetries: 0 })
    const result = await harness.run()
    expect(result.status).toBe('failed')
    expect(result.errorCode).toBe('MODEL_STREAM_INCOMPLETE')
    expect(result.steps).toBe(1)
    expect(harness.sleepCalls).toEqual([])
    expect(harness.assistantMessages).toEqual([
      { messageId: 'msg-1', content: '半截', complete: false, toolCalls: [], errorCode: 'MODEL_STREAM_INCOMPLETE' },
    ])
  })

  it('done 的 finishReason=error：保存 incomplete 后按可重试的 MODEL_UNAVAILABLE 处理', async () => {
    const llm = createScriptedAdapter((): ModelStreamEvent[] => [
      { type: 'text.delta', text: '半截' },
      { type: 'done', finishReason: 'error' },
    ])
    const harness = makeHarness({ llm, maxRetries: 0 })
    const result = await harness.run()
    expect(result.status).toBe('failed')
    expect(result.errorCode).toBe('MODEL_UNAVAILABLE')
    expect(result.steps).toBe(1)
    expect(harness.assistantMessages).toEqual([
      { messageId: 'msg-1', content: '半截', complete: false, toolCalls: [], errorCode: 'MODEL_UNAVAILABLE' },
    ])
    expect(harness.usages).toEqual([{ usage: ZERO_USAGE, requestId: 'msg-1' }])
  })

  it('finishReason=tool_calls 却没有任何完整工具调用：MODEL_INVALID_RESPONSE 不重试', async () => {
    const harness = makeHarness({ steps: [{ response: { text: '无调用', finishReason: 'tool_calls' } }] })
    const result = await harness.run()
    expect(result.status).toBe('failed')
    expect(result.errorCode).toBe('MODEL_INVALID_RESPONSE')
    expect(result.steps).toBe(1)
    expect(harness.sleepCalls).toEqual([])
    expect(harness.adapter?.requests).toHaveLength(1)
    expect(harness.assistantMessages).toEqual([
      { messageId: 'msg-1', content: '无调用', complete: false, toolCalls: [], errorCode: 'MODEL_INVALID_RESPONSE' },
    ])
    expect(harness.executed).toEqual([])
  })

  it('工具调用未闭合（有 start/delta 无 done 却 done stop）：不执行任何工具，MODEL_INVALID_RESPONSE', async () => {
    const llm = createScriptedAdapter((): ModelStreamEvent[] => [
      { type: 'tool_call.start', index: 0, callId: 'call_part', name: 'read' },
      { type: 'tool_call.delta', index: 0, callId: 'call_part', argumentsDelta: '{"path":' },
      { type: 'done', finishReason: 'stop' },
    ])
    const harness = makeHarness({ llm })
    const result = await harness.run()
    expect(result.status).toBe('failed')
    expect(result.errorCode).toBe('MODEL_INVALID_RESPONSE')
    expect(result.steps).toBe(1)
    expect(harness.executed).toEqual([])
    expect(harness.toolResults).toEqual([])
    expect(eventsOfKind(harness.emitted, 'tool.requested')).toEqual([])
    expect(harness.assistantMessages).toEqual([
      { messageId: 'msg-1', content: '', complete: false, toolCalls: [], errorCode: 'MODEL_INVALID_RESPONSE' },
    ])
  })

  it('模型流抛异常：兜底为可重试的 MODEL_UNAVAILABLE；未抛出的取消优先级在其它用例覆盖', async () => {
    const llm = createScriptedAdapter(() => {
      throw new Error('底层连接被重置')
    })
    const harness = makeHarness({ llm, maxRetries: 1 })
    // 每次调用都抛异常：两次尝试后失败
    const result = await harness.run()
    expect(result.status).toBe('failed')
    expect(result.errorCode).toBe('MODEL_UNAVAILABLE')
    expect(result.steps).toBe(2)
    expect(harness.sleepCalls).toEqual([200])
    expect(result.reason).toContain('底层连接被重置')
    expect(harness.assistantMessages).toHaveLength(2)
    expect(harness.assistantMessages.every((msg) => msg.complete === false && msg.errorCode === 'MODEL_UNAVAILABLE')).toBe(
      true,
    )
  })
})

describe('runAgentTurn：钩子异常与工具执行器异常结果', () => {
  it('hooks.emit 抛异常：返回 failed INTERNAL，不重试', async () => {
    const harness = makeHarness({
      steps: [{ response: { text: '正文' } }],
      hooksOverrides: {
        emit: async () => {
          throw new Error('事件写入失败')
        },
      },
    })
    const result = await harness.run()
    expect(result.status).toBe('failed')
    expect(result.errorCode).toBe('INTERNAL')
    expect(result.steps).toBe(1)
    expect(result.reason).toContain('emit')
    expect(result.reason).toContain('事件写入失败')
    expect(harness.adapter?.requests).toHaveLength(1)
    expect(harness.sleepCalls).toEqual([])
    expect(harness.assistantMessages).toEqual([])
  })

  it('hooks.saveAssistantMessage 抛异常（含可重试错误场景）：返回 failed INTERNAL，不重试', async () => {
    const harness = makeHarness({
      steps: [{ response: { text: '正文' } }],
      hooksOverrides: {
        saveAssistantMessage: async () => {
          throw new Error('数据库只读')
        },
      },
    })
    const result = await harness.run()
    expect(result.status).toBe('failed')
    expect(result.errorCode).toBe('INTERNAL')
    expect(result.steps).toBe(1)
    expect(result.reason).toContain('saveAssistantMessage')
    expect(harness.adapter?.requests).toHaveLength(1)
    expect(harness.sleepCalls).toEqual([])

    // 即使错误本身可重试，save 抛异常也不进入重试
    const retryable = makeHarness({
      steps: [{ fail: { code: 'MODEL_RATE_LIMITED', retryable: true, times: 3 }, response: { text: '成功' } }],
      hooksOverrides: {
        saveAssistantMessage: async () => {
          throw new Error('落库失败')
        },
      },
    })
    const retryableResult = await retryable.run()
    expect(retryableResult.status).toBe('failed')
    expect(retryableResult.errorCode).toBe('INTERNAL')
    expect(retryableResult.steps).toBe(1)
    expect(retryable.adapter?.requests).toHaveLength(1)
    expect(retryable.sleepCalls).toEqual([])
  })

  it('hooks.saveToolResult 抛异常：返回 failed INTERNAL，不再发 tool.finished/继续请求', async () => {
    const harness = makeHarness({
      steps: [{ response: { text: '', toolCalls: [{ name: 'read', arguments: { path: 'a' }, id: 'call_1' }] } }],
      hooksOverrides: {
        saveToolResult: async () => {
          throw new Error('工具结果落库失败')
        },
      },
    })
    const result = await harness.run()
    expect(result.status).toBe('failed')
    expect(result.errorCode).toBe('INTERNAL')
    expect(result.steps).toBe(1)
    expect(result.reason).toContain('saveToolResult')
    expect(harness.executed).toHaveLength(1)
    expect(eventsOfKind(harness.emitted, 'tool.requested')).toHaveLength(1)
    // save 在 emit finished 之前：失败后不补发 finished
    expect(eventsOfKind(harness.emitted, 'tool.finished')).toEqual([])
    expect(harness.adapter?.requests).toHaveLength(1)
    expect(harness.sleepCalls).toEqual([])
  })

  it('hooks.recordUsage 抛异常：返回 failed INTERNAL，不重试', async () => {
    const harness = makeHarness({
      steps: [{ response: { text: '正文', usage: { inputTokens: 1, outputTokens: 1 } } }],
      hooksOverrides: {
        recordUsage: async () => {
          throw new Error('用量写入失败')
        },
      },
    })
    const result = await harness.run()
    expect(result.status).toBe('failed')
    expect(result.errorCode).toBe('INTERNAL')
    expect(result.steps).toBe(1)
    expect(result.reason).toContain('recordUsage')
    expect(harness.adapter?.requests).toHaveLength(1)
    expect(harness.sleepCalls).toEqual([])
  })

  it('findExistingToolResult 抛异常：failed INTERNAL，不执行工具', async () => {
    const messages = [
      ...DEFAULT_MESSAGES,
      { role: 'assistant' as const, content: '', toolCalls: [{ callId: 'call_1', name: 'read', arguments: '{}' }] },
    ]
    const harness = makeHarness({
      messages,
      findExisting: () => {
        throw new Error('查询工具结果失败')
      },
    })
    const result = await harness.run()
    expect(result.status).toBe('failed')
    expect(result.errorCode).toBe('INTERNAL')
    expect(result.reason).toContain('findExistingToolResult')
    expect(harness.executed).toEqual([])
    expect(harness.adapter?.requests).toHaveLength(0)
  })

  it('toolExecutor 返回无效结果（undefined/未知状态）：转成 INTERNAL 错误结果继续回合，不崩溃', async () => {
    const harness = makeHarness({
      steps: [
        {
          response: {
            text: '',
            toolCalls: [
              { name: 'read', arguments: { path: 'a' }, id: 'call_bad1' },
              { name: 'glob', arguments: { pattern: 'b' }, id: 'call_bad2' },
            ],
          },
        },
        { response: { text: '都处理完了' } },
      ],
      // 直接返回 undefined 与未知状态，模拟执行器实现缺陷
      executor: async (call) => (call.name === 'read' ? undefined : { status: 'weird' }) as unknown as ToolOutcome,
    })
    const result = await harness.run()
    expect(result).toEqual({ status: 'completed', finalText: '都处理完了', steps: 2 })
    expect(harness.toolResults).toHaveLength(2)
    for (const saved of harness.toolResults) {
      expect(saved.isError).toBe(true)
      expect(JSON.parse(saved.content)).toMatchObject({ ok: false, errorCode: 'INTERNAL' })
    }
    const finished = eventsOfKind(harness.emitted, 'tool.finished')
    expect(finished.map((payload) => [payload.callId, payload.status, payload.errorCode])).toEqual([
      ['call_bad1', 'error', 'INTERNAL'],
      ['call_bad2', 'error', 'INTERNAL'],
    ])
    expect(eventsOfKind(harness.emitted, 'tool.requested')).toHaveLength(2)
    expect(CORE_ERROR_CODES.INTERNAL).toBe('INTERNAL')
  })
})
