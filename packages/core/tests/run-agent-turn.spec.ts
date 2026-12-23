import { describe, expect, it } from 'vitest'
import type { ModelMessage, ToolResult } from '@se-workflow/contracts'
import { CORE_ERROR_CODES, CORE_TURN_DEFAULTS, runAgentTurn } from '@se-workflow/core'
import type { FakeStep } from '@se-workflow/test-support'
import {
  DEFAULT_MESSAGES,
  READ_TOOL,
  assistantWithCalls,
  createScriptedAdapter,
  eventsOfKind,
  makeHarness,
  messageDeltas,
  textOfDeltas,
  toolResultMessage,
} from './helpers.js'

describe('runAgentTurn：正文流 + 工具调用 + 继续请求（A17 主路径）', () => {
  it('流式正文逐段 emit message.delta（offset 递增）、工具顺序执行、结果回传后继续模型请求', async () => {
    const steps: FakeStep[] = [
      {
        id: 'call-read',
        response: {
          text: ['我先', '读文件'],
          toolCalls: [{ name: 'read', arguments: { path: 'src/a.ts' }, id: 'call_read' }],
          usage: { inputTokens: 50, outputTokens: 12, cachedTokens: 4 },
        },
      },
      {
        id: 'final',
        when: { lastToolName: 'read' },
        response: { text: '读完了：hello', usage: { inputTokens: 80, outputTokens: 6 } },
      },
    ]
    const harness = makeHarness({
      steps,
      maxOutputTokens: 1024,
      executor: async () => ({ status: 'result', result: { ok: true, summary: '读取成功', data: { content: 'hello' } } }),
    })
    const result = await harness.run()

    expect(result).toEqual({ status: 'completed', finalText: '读完了：hello', steps: 2 })
    expect(harness.adapter?.requests).toHaveLength(2)

    // 每次请求生成新的 requestId/messageId，并记录在 request.meta 中
    const requests = harness.adapter?.requests ?? []
    expect(requests.map((record) => record.meta.requestId)).toEqual(['msg-1', 'msg-2'])
    expect(requests[0].messages).toEqual(DEFAULT_MESSAGES)
    expect(requests[0].tools).toEqual([READ_TOOL])
    expect(requests[0].stream).toBe(true)
    expect(requests[0].maxOutputTokens).toBe(1024)

    // 第二次请求携带：assistant（工具调用）+ tool（结果）消息
    expect(requests[1].messages).toHaveLength(4)
    const assistantMsg = requests[1].messages[2]
    expect(assistantMsg.role).toBe('assistant')
    expect(assistantMsg.content).toBe('我先读文件')
    expect(assistantMsg.toolCalls).toEqual([{ callId: 'call_read', name: 'read', arguments: '{"path":"src/a.ts"}' }])
    const toolMsg = requests[1].messages[3]
    expect(toolMsg.role).toBe('tool')
    expect(toolMsg.toolCallId).toBe('call_read')
    expect(toolMsg.name).toBe('read')
    expect(toolMsg.isError).toBe(false)
    expect(toolMsg.content).toBe('{"ok":true,"summary":"读取成功","data":{"content":"hello"}}')

    // message.delta：offset 为已发正文字符数；不同请求使用不同 messageId
    expect(messageDeltas(harness, 'msg-1')).toEqual([
      { messageId: 'msg-1', sessionId: 'session-1', agentId: 'agent-1', role: 'host', offset: 0, delta: '我先' },
      { messageId: 'msg-1', sessionId: 'session-1', agentId: 'agent-1', role: 'host', offset: 2, delta: '读文件' },
    ])
    expect(messageDeltas(harness, 'msg-2')).toEqual([
      { messageId: 'msg-2', sessionId: 'session-1', agentId: 'agent-1', role: 'host', offset: 0, delta: '读完了：hello' },
    ])
    expect(textOfDeltas(harness)).toBe('我先读文件读完了：hello')

    // 事件顺序：正文增量 → tool.requested → tool.finished → 下一轮正文
    expect(harness.emitted.map((event) => event.kind)).toEqual([
      'message.delta',
      'message.delta',
      'tool.requested',
      'tool.finished',
      'message.delta',
    ])

    expect(eventsOfKind(harness.emitted, 'tool.requested')).toEqual([
      {
        toolCallId: 'call_read',
        callId: 'call_read',
        agentId: 'agent-1',
        sessionId: 'session-1',
        name: 'read',
        summary: '读取文件',
        argumentsPreview: '{"path":"src/a.ts"}',
      },
    ])
    expect(eventsOfKind(harness.emitted, 'tool.finished')).toEqual([
      {
        toolCallId: 'call_read',
        callId: 'call_read',
        agentId: 'agent-1',
        sessionId: 'session-1',
        name: 'read',
        status: 'ok',
        resultPreview: '读取成功',
      },
    ])
    expect(harness.executed).toEqual([{ callId: 'call_read', name: 'read', arguments: '{"path":"src/a.ts"}' }])
    expect(harness.toolResults).toEqual([
      {
        callId: 'call_read',
        name: 'read',
        content: '{"ok":true,"summary":"读取成功","data":{"content":"hello"}}',
        isError: false,
        toolCallId: 'call_read',
      },
    ])

    // 保存的 assistant 消息：工具调用消息 complete:true；最终消息 complete:true 且无工具
    expect(harness.assistantMessages).toEqual([
      { messageId: 'msg-1', content: '我先读文件', complete: true, toolCalls: [{ callId: 'call_read', name: 'read', arguments: '{"path":"src/a.ts"}' }] },
      { messageId: 'msg-2', content: '读完了：hello', complete: true, toolCalls: [] },
    ])
    // usage 按 requestId 记录
    expect(harness.usages).toEqual([
      { usage: { inputTokens: 50, outputTokens: 12, cachedTokens: 4 }, requestId: 'msg-1' },
      { usage: { inputTokens: 80, outputTokens: 6 }, requestId: 'msg-2' },
    ])
  })

  it('无工具、正常 stop：保存 complete 消息并返回 completed（finalText 为正文）', async () => {
    const harness = makeHarness({ steps: [{ response: { text: '直接回答' } }] })
    const result = await harness.run()
    expect(result).toEqual({ status: 'completed', finalText: '直接回答', steps: 1 })
    expect(harness.assistantMessages).toEqual([{ messageId: 'msg-1', content: '直接回答', complete: true, toolCalls: [] }])
    expect(harness.emitted.map((event) => event.kind)).toEqual(['message.delta'])
    // 无 usage 事件时由 core 记 0/未知（cachedTokens:null）
    expect(harness.usages).toEqual([{ usage: { inputTokens: 0, outputTokens: 0, cachedTokens: null }, requestId: 'msg-1' }])
    expect(harness.toolResults).toEqual([])
  })

  it('reasoning 只进入 assistant.private 回传上下文，不进入任何公开事件；下一请求带 private 推理', async () => {
    const harness = makeHarness({
      steps: [
        {
          response: {
            reasoning: ['内部推理', '继续想'],
            text: '正文',
            toolCalls: [{ name: 'read', arguments: {}, id: 'call_r' }],
          },
        },
        { when: { lastToolName: 'read' }, response: { text: '完成' } },
      ],
    })
    const result = await harness.run()

    expect(result).toEqual({ status: 'completed', finalText: '完成', steps: 2 })
    // 公开事件不含任何推理内容或 reasoning 事件
    const serializedEvents = JSON.stringify(harness.emitted)
    expect(serializedEvents).not.toContain('内部推理')
    expect(serializedEvents).not.toContain('继续想')
    expect(serializedEvents).not.toContain('reasoning')
    for (const event of harness.emitted) {
      expect(['message.delta', 'tool.requested', 'tool.finished']).toContain(event.kind)
    }
    // 公开正文只有正文，不含推理
    expect(textOfDeltas(harness)).toBe('正文完成')

    expect(harness.assistantMessages[0]).toEqual({
      messageId: 'msg-1',
      content: '正文',
      complete: true,
      toolCalls: [{ callId: 'call_r', name: 'read', arguments: '{}' }],
      private: { reasoningContent: '内部推理继续想' },
    })
    // 下一请求上下文中的 assistant 消息携带 private.reasoningContent（供 DeepSeek Chat 回传）
    const requests = harness.adapter?.requests ?? []
    const assistantInRequest = requests[1].messages[2]
    expect(assistantInRequest.role).toBe('assistant')
    expect(assistantInRequest.private).toEqual({ reasoningContent: '内部推理继续想' })
    // 最终消息没有推理时不带 private
    expect(harness.assistantMessages[1].private).toBeUndefined()
  })
})

describe('runAgentTurn：terminate 与 pending', () => {
  it('工具返回 terminate：保存结果后返回 completed，不再发起模型请求', async () => {
    const harness = makeHarness({
      steps: [
        {
          response: {
            text: '我来交接',
            toolCalls: [{ name: 'handoff', arguments: { summary: '已完成' }, id: 'call_h' }],
          },
        },
      ],
      executor: async () => ({ status: 'result', result: { ok: true, summary: '交接成功' }, terminate: true }),
    })
    const result = await harness.run()
    expect(result).toEqual({ status: 'completed', reason: 'tool_terminate', finalText: '我来交接', steps: 1 })
    expect(harness.adapter?.requests).toHaveLength(1)
    expect(harness.toolResults).toEqual([
      { callId: 'call_h', name: 'handoff', content: '{"ok":true,"summary":"交接成功"}', isError: false, toolCallId: 'call_h' },
    ])
    expect(eventsOfKind(harness.emitted, 'tool.finished')).toEqual([
      expect.objectContaining({ callId: 'call_h', name: 'handoff', status: 'ok', resultPreview: '交接成功' }),
    ])
    expect(harness.assistantMessages).toHaveLength(1)
    expect(harness.assistantMessages[0].complete).toBe(true)
  })

  it('pending：当前调用只发 finished(pending) 不保存；后续调用逐个保存 SKIPPED_PENDING 并补齐事件后 waiting', async () => {
    const harness = makeHarness({
      steps: [
        {
          response: {
            text: '',
            toolCalls: [
              { name: 'write', arguments: { path: 'a.ts' }, id: 'call_1' },
              { name: 'read', arguments: { path: 'b.ts' }, id: 'call_2' },
              { name: 'glob', arguments: { pattern: '*' }, id: 'call_3' },
            ],
          },
        },
      ],
      executor: async (call) => {
        if (call.name === 'write') return { status: 'result', result: { ok: true, summary: '写入成功' } }
        if (call.name === 'read') return { status: 'pending', reason: 'approval' }
        return { status: 'result', result: { ok: true, summary: '不应执行' } }
      },
    })
    const result = await harness.run()

    expect(result).toEqual({ status: 'waiting', reason: 'approval', steps: 1 })
    // 只执行到 pending 调用为止；后续调用不执行
    expect(harness.executed.map((call) => call.callId)).toEqual(['call_1', 'call_2'])
    // tool.requested 按调用顺序发出（含被跳过的 call_3）
    expect(eventsOfKind(harness.emitted, 'tool.requested').map((payload) => payload.callId)).toEqual([
      'call_1',
      'call_2',
      'call_3',
    ])
    const finished = eventsOfKind(harness.emitted, 'tool.finished')
    expect(finished).toEqual([
      {
        toolCallId: 'call_1',
        callId: 'call_1',
        agentId: 'agent-1',
        sessionId: 'session-1',
        name: 'write',
        status: 'ok',
        resultPreview: '写入成功',
      },
      {
        toolCallId: 'call_2',
        callId: 'call_2',
        agentId: 'agent-1',
        sessionId: 'session-1',
        name: 'read',
        status: 'pending',
      },
      {
        toolCallId: 'call_3',
        callId: 'call_3',
        agentId: 'agent-1',
        sessionId: 'session-1',
        name: 'glob',
        status: 'error',
        resultPreview: '前一个调用正在等待用户处理，未执行',
        errorCode: 'SKIPPED_PENDING',
        errorMessage: '前一个调用正在等待用户处理，未执行',
      },
    ])
    // 保存结果：call_1 ok、call_3 SKIPPED_PENDING；当前 pending 的 call_2 不保存
    expect(harness.toolResults).toEqual([
      { callId: 'call_1', name: 'write', content: '{"ok":true,"summary":"写入成功"}', isError: false, toolCallId: 'call_1' },
      {
        callId: 'call_3',
        name: 'glob',
        content: '{"ok":false,"errorCode":"SKIPPED_PENDING","errorMessage":"前一个调用正在等待用户处理，未执行"}',
        isError: true,
        toolCallId: 'call_3',
      },
    ])
    // 含工具调用的 assistant 消息完整保存
    expect(harness.assistantMessages[0]).toMatchObject({
      messageId: 'msg-1',
      complete: true,
      toolCalls: [
        { callId: 'call_1', name: 'write', arguments: '{"path":"a.ts"}' },
        { callId: 'call_2', name: 'read', arguments: '{"path":"b.ts"}' },
        { callId: 'call_3', name: 'glob', arguments: '{"pattern":"*"}' },
      ],
    })
    expect(harness.adapter?.requests).toHaveLength(1)
  })

  it('工具执行抛异常：转为 TOOL_FAILED 错误结果继续回合，不崩溃', async () => {
    const harness = makeHarness({
      steps: [
        { response: { text: '', toolCalls: [{ name: 'read', arguments: { path: 'x' }, id: 'call_err' }] } },
        { when: { lastToolName: 'read' }, response: { text: '工具失败了，我改用其他方式' } },
      ],
      executor: async () => {
        throw new Error('磁盘炸了')
      },
    })
    const result = await harness.run()
    expect(result).toEqual({ status: 'completed', finalText: '工具失败了，我改用其他方式', steps: 2 })
    expect(harness.toolResults).toHaveLength(1)
    const saved = harness.toolResults[0]
    expect(saved.isError).toBe(true)
    expect(saved.callId).toBe('call_err')
    expect(JSON.parse(saved.content)).toMatchObject({ ok: false, errorCode: 'TOOL_FAILED' })
    expect(saved.content).toContain('磁盘炸了')
    expect(eventsOfKind(harness.emitted, 'tool.finished')).toEqual([
      expect.objectContaining({
        callId: 'call_err',
        status: 'error',
        errorCode: 'TOOL_FAILED',
        errorMessage: expect.stringContaining('磁盘炸了'),
        resultPreview: expect.stringContaining('磁盘炸了'),
      }),
    ])
    // 第二次请求的 tool 消息是错误结果
    const requests = harness.adapter?.requests ?? []
    const toolMessage = requests[1].messages[requests[1].messages.length - 1]
    expect(toolMessage.role).toBe('tool')
    expect(toolMessage.isError).toBe(true)
    expect(toolMessage.content).toContain('TOOL_FAILED')
  })

  it('工具拒绝（APPROVAL_DENIED）：status 仍为 error，errorCode/errorMessage 单独传递', async () => {
    const denied: ToolResult = { ok: false, errorCode: 'APPROVAL_DENIED', errorMessage: '用户拒绝执行该命令' }
    const harness = makeHarness({
      steps: [
        { response: { text: '', toolCalls: [{ name: 'shell', arguments: { command: 'rm -rf build' }, id: 'call_sh' }] } },
        { when: { lastToolName: 'shell' }, response: { text: '已收到拒绝，改用只读检查' } },
      ],
      executor: async () => ({ status: 'result', result: denied }),
    })
    const result = await harness.run()
    expect(result.status).toBe('completed')
    expect(harness.toolResults).toEqual([
      {
        callId: 'call_sh',
        name: 'shell',
        content: '{"ok":false,"errorCode":"APPROVAL_DENIED","errorMessage":"用户拒绝执行该命令"}',
        isError: true,
        toolCallId: 'call_sh',
      },
    ])
    expect(eventsOfKind(harness.emitted, 'tool.finished')).toEqual([
      {
        toolCallId: 'call_sh',
        callId: 'call_sh',
        agentId: 'agent-1',
        sessionId: 'session-1',
        name: 'shell',
        status: 'error',
        resultPreview: '用户拒绝执行该命令',
        errorCode: 'APPROVAL_DENIED',
        errorMessage: '用户拒绝执行该命令',
      },
    ])
    // summary 使用 TOOL_TITLES；长命令参数作为 argumentsPreview
    expect(eventsOfKind(harness.emitted, 'tool.requested')[0]).toMatchObject({
      name: 'shell',
      summary: '执行命令',
      argumentsPreview: '{"command":"rm -rf build"}',
    })
  })
})

describe('runAgentTurn：恢复（末尾 assistant 的未完成工具调用）', () => {
  it('已有 tool 结果的跳过；未配对调用按顺序重新执行；恢复执行不计模型步', async () => {
    const messages: ModelMessage[] = [
      ...DEFAULT_MESSAGES,
      assistantWithCalls([
        { callId: 'call_a', name: 'read', arguments: '{"path":"a"}' },
        { callId: 'call_b', name: 'read', arguments: '{"path":"b"}' },
        { callId: 'call_c', name: 'glob', arguments: '{"pattern":"*"}' },
      ]),
      toolResultMessage('call_a', '{"ok":true,"summary":"已有A"}', 'read'),
    ]
    const harness = makeHarness({
      steps: [{ when: { lastToolName: 'glob' }, response: { text: '恢复后继续' } }],
      messages,
      executor: async (call) => ({ status: 'result', result: { ok: true, summary: `完成${call.callId}` } }),
    })
    const result = await harness.run()
    expect(result).toEqual({ status: 'completed', finalText: '恢复后继续', steps: 1 })

    // 只重新执行未配对的 B、C；A 不重复执行、不发事件
    expect(harness.executed.map((call) => call.callId)).toEqual(['call_b', 'call_c'])
    expect(eventsOfKind(harness.emitted, 'tool.requested').map((payload) => payload.callId)).toEqual(['call_b', 'call_c'])
    expect(eventsOfKind(harness.emitted, 'tool.finished').map((payload) => payload.callId)).toEqual(['call_b', 'call_c'])
    expect(harness.toolResults.map((item) => item.callId)).toEqual(['call_b', 'call_c'])

    // 恢复执行结果追加到本地上下文后发起模型请求
    const request = harness.adapter?.requests[0]
    expect(request?.messages).toHaveLength(6)
    expect(request?.messages.slice(0, 4)).toEqual(messages)
    expect(request?.messages[4]).toMatchObject({ role: 'tool', toolCallId: 'call_b', name: 'read', isError: false })
    expect(request?.messages[5]).toMatchObject({ role: 'tool', toolCallId: 'call_c', name: 'glob', isError: false })
    // 恢复不重新保存 assistant 消息；只有本次模型请求产生的 msg-1
    expect(harness.assistantMessages.map((msg) => msg.messageId)).toEqual(['msg-1'])
  })

  it('findExistingToolResult 命中（ExistingToolResult）：纯复用——不执行、不保存、不发事件，仅加入 tool 消息', async () => {
    const messages: ModelMessage[] = [
      ...DEFAULT_MESSAGES,
      assistantWithCalls([
        { callId: 'call_1', name: 'write', arguments: '{"path":"a"}' },
        { callId: 'call_2', name: 'read', arguments: '{"path":"b"}' },
        { callId: 'call_3', name: 'glob', arguments: '{"pattern":"*"}' },
      ]),
      toolResultMessage('call_1', '{"ok":true,"summary":"写入成功"}', 'write'),
      toolResultMessage('call_3', '{"ok":false,"errorCode":"SKIPPED_PENDING","errorMessage":"前一个调用正在等待用户处理，未执行"}', 'glob', true),
    ]
    const harness = makeHarness({
      steps: [{ response: { text: '已继续' } }],
      messages,
      findExisting: (callId) =>
        callId === 'call_2' ? { content: '{"ok":true,"summary":"用户已批准"}', isError: false } : undefined,
      executor: async () => ({ status: 'result', result: { ok: true, summary: '不应执行' } }),
    })
    const result = await harness.run()
    expect(result).toEqual({ status: 'completed', finalText: '已继续', steps: 1 })
    expect(harness.findExistingCalls).toEqual(['call_2'])
    expect(harness.executed).toEqual([])
    expect(harness.toolResults).toEqual([]) // 不重复保存
    // 不为复用的调用发任何工具事件；只有模型正文增量
    expect(harness.emitted.map((event) => event.kind)).toEqual(['message.delta'])
    // 复用的结果作为 tool 消息追加进本地上下文
    const request = harness.adapter?.requests[0]
    expect(request?.messages).toHaveLength(messages.length + 1)
    expect(request?.messages[messages.length]).toEqual({
      role: 'tool',
      content: '{"ok":true,"summary":"用户已批准"}',
      toolCallId: 'call_2',
      name: 'read',
      isError: false,
    })
  })

  it('findExistingToolResult 返回 ToolResult 形态也会被复用并序列化为 tool 消息内容', async () => {
    const messages: ModelMessage[] = [
      ...DEFAULT_MESSAGES,
      assistantWithCalls([{ callId: 'call_x', name: 'read', arguments: '{}' }]),
    ]
    const harness = makeHarness({
      steps: [{ response: { text: '好' } }],
      messages,
      findExisting: (callId) =>
        callId === 'call_x' ? { ok: true, summary: '用户已批准', data: { approved: true } } : undefined,
      executor: async () => ({ status: 'result', result: { ok: true, summary: '不应执行' } }),
    })
    const result = await harness.run()
    expect(result).toEqual({ status: 'completed', finalText: '好', steps: 1 })
    expect(harness.executed).toEqual([])
    expect(harness.toolResults).toEqual([])
    const request = harness.adapter?.requests[0]
    const appended = request?.messages[messages.length]
    expect(appended).toEqual({
      role: 'tool',
      content: '{"ok":true,"summary":"用户已批准","data":{"approved":true}}',
      toolCallId: 'call_x',
      name: 'read',
      isError: false,
    })
  })

  it('findExistingToolResult 返回 undefined：按未完成调用正常执行', async () => {
    const messages: ModelMessage[] = [
      ...DEFAULT_MESSAGES,
      assistantWithCalls([{ callId: 'call_y', name: 'read', arguments: '{}' }]),
    ]
    const harness = makeHarness({
      steps: [{ when: { lastToolName: 'read' }, response: { text: '继续' } }],
      messages,
      findExisting: () => undefined,
      executor: async () => ({ status: 'result', result: { ok: true, summary: '重新执行成功' } }),
    })
    const result = await harness.run()
    expect(result).toEqual({ status: 'completed', finalText: '继续', steps: 1 })
    expect(harness.findExistingCalls).toEqual(['call_y'])
    expect(harness.executed.map((call) => call.callId)).toEqual(['call_y'])
    expect(harness.toolResults).toHaveLength(1)
    expect(eventsOfKind(harness.emitted, 'tool.requested')).toHaveLength(1)
    expect(eventsOfKind(harness.emitted, 'tool.finished')).toHaveLength(1)
  })

  it('恢复时 terminate：保存结果后返回 completed（不发起模型请求，steps=0）', async () => {
    const messages: ModelMessage[] = [
      ...DEFAULT_MESSAGES,
      assistantWithCalls([{ callId: 'call_t', name: 'handoff', arguments: '{"summary":"done"}' }], '我来交接'),
    ]
    const harness = makeHarness({
      steps: [],
      messages,
      executor: async () => ({ status: 'result', result: { ok: true, summary: '交接成功' }, terminate: true }),
    })
    const result = await harness.run()
    expect(result).toEqual({ status: 'completed', reason: 'tool_terminate', finalText: '我来交接', steps: 0 })
    expect(harness.adapter?.requests).toHaveLength(0)
    expect(harness.executed).toHaveLength(1)
    expect(harness.toolResults).toHaveLength(1)
    expect(eventsOfKind(harness.emitted, 'tool.finished')[0]).toMatchObject({ status: 'ok', resultPreview: '交接成功' })
    expect(harness.assistantMessages).toEqual([])
  })

  it('恢复时 pending：后续未执行调用保存 SKIPPED_PENDING 后返回 waiting（steps=0）', async () => {
    const messages: ModelMessage[] = [
      ...DEFAULT_MESSAGES,
      assistantWithCalls([
        { callId: 'call_p', name: 'read', arguments: '{}' },
        { callId: 'call_q', name: 'glob', arguments: '{}' },
      ]),
    ]
    const harness = makeHarness({
      steps: [],
      messages,
      executor: async () => ({ status: 'pending', reason: 'interaction' }),
    })
    const result = await harness.run()
    expect(result).toEqual({ status: 'waiting', reason: 'interaction', steps: 0 })
    expect(harness.adapter?.requests).toHaveLength(0)
    expect(harness.executed.map((call) => call.callId)).toEqual(['call_p'])
    expect(harness.toolResults).toEqual([
      {
        callId: 'call_q',
        name: 'glob',
        content: '{"ok":false,"errorCode":"SKIPPED_PENDING","errorMessage":"前一个调用正在等待用户处理，未执行"}',
        isError: true,
        toolCallId: 'call_q',
      },
    ])
    expect(eventsOfKind(harness.emitted, 'tool.finished').map((payload) => [payload.callId, payload.status])).toEqual([
      ['call_p', 'pending'],
      ['call_q', 'error'],
    ])
  })

  it('消息末尾不是未完成 assistant（如以 user 结尾）时不触发恢复，直接进入模型循环', async () => {
    const harness = makeHarness({ steps: [{ response: { text: '直接回答' } }] })
    const result = await harness.run()
    expect(result.status).toBe('completed')
    expect(harness.executed).toEqual([])
    expect(harness.adapter?.requests).toHaveLength(1)
  })
})

describe('runAgentTurn：重复调用保护（TOOL_STALLED）', () => {
  const callStep = (id: string, name = 'read', args: Record<string, unknown> = { path: 'a' }): FakeStep => ({
    response: { text: '', toolCalls: [{ name, arguments: args, id }] },
  })

  it('连续相同调用：前两次执行，第 3 次返回 TOOL_STALLED 工具错误并继续模型循环，第 4 次失败 TOOL_STALLED', async () => {
    const harness = makeHarness({
      steps: [callStep('call_1'), callStep('call_2'), callStep('call_3'), callStep('call_4')],
      executor: async () => ({ status: 'result', result: { ok: true, summary: '读取完成' } }),
    })
    const result = await harness.run()

    expect(result.status).toBe('failed')
    expect(result.errorCode).toBe(CORE_ERROR_CODES.TOOL_STALLED)
    expect(result.steps).toBe(4)
    expect(result.reason).toContain('TOOL_STALLED')
    // 第 3、4 次不执行工具
    expect(harness.executed.map((call) => call.callId)).toEqual(['call_1', 'call_2'])
    expect(harness.adapter?.requests).toHaveLength(4)

    // 4 次调用都保存了结果：前两次 ok，后两次 TOOL_STALLED 错误
    expect(harness.toolResults.map((item) => [item.callId, item.isError])).toEqual([
      ['call_1', false],
      ['call_2', false],
      ['call_3', true],
      ['call_4', true],
    ])
    const third = JSON.parse(harness.toolResults[2].content) as Record<string, unknown>
    expect(third).toMatchObject({ ok: false, errorCode: 'TOOL_STALLED' })
    expect(String(third.errorMessage)).toContain('改变做法')
    const fourth = JSON.parse(harness.toolResults[3].content) as Record<string, unknown>
    expect(fourth).toMatchObject({ ok: false, errorCode: 'TOOL_STALLED' })
    expect(String(fourth.errorMessage)).toContain('已停止本回合')

    // tool.finished：前两次 ok，后两次 error + TOOL_STALLED；第 3 次错误结果也保存并进入下一轮上下文
    const finished = eventsOfKind(harness.emitted, 'tool.finished')
    expect(finished.map((payload) => [payload.callId, payload.status, payload.errorCode])).toEqual([
      ['call_1', 'ok', undefined],
      ['call_2', 'ok', undefined],
      ['call_3', 'error', 'TOOL_STALLED'],
      ['call_4', 'error', 'TOOL_STALLED'],
    ])
    expect(eventsOfKind(harness.emitted, 'tool.requested')).toHaveLength(4)
    const fourthRequest = harness.adapter?.requests[3]
    const toolMessages = fourthRequest?.messages.filter((message) => message.role === 'tool') ?? []
    expect(toolMessages.map((message) => message.content)).toEqual([
      '{"ok":true,"summary":"读取完成"}',
      '{"ok":true,"summary":"读取完成"}',
      JSON.stringify(third),
    ])
    expect(toolMessages[2].content).toContain('改变做法')
  })

  it('第 3 次返回工具错误后模型改变做法：回合继续并正常完成', async () => {
    const harness = makeHarness({
      steps: [
        callStep('call_1'),
        callStep('call_2'),
        callStep('call_3'),
        { when: { lastToolName: 'read' }, response: { text: '已改用其他方法' } },
      ],
      executor: async () => ({ status: 'result', result: { ok: true, summary: '读取完成' } }),
    })
    const result = await harness.run()
    expect(result).toEqual({ status: 'completed', finalText: '已改用其他方法', steps: 4 })
    expect(harness.executed.map((call) => call.callId)).toEqual(['call_1', 'call_2'])
    expect(harness.adapter?.requests).toHaveLength(4)
    expect(harness.toolResults).toHaveLength(3)
    expect(harness.toolResults[2].isError).toBe(true)
    expect(eventsOfKind(harness.emitted, 'tool.finished')[2]).toMatchObject({
      callId: 'call_3',
      status: 'error',
      errorCode: 'TOOL_STALLED',
    })
    // 第 4 次请求能看到第 3 次调用的错误结果
    const fourthRequest = harness.adapter?.requests[3]
    const lastToolMessage = fourthRequest?.messages[fourthRequest.messages.length - 1]
    expect(lastToolMessage?.role).toBe('tool')
    expect(lastToolMessage?.content).toContain('改变做法')
  })

  it('不同调用重置计数：A、A、B、A 不触发重复保护', async () => {
    const harness = makeHarness({
      steps: [
        callStep('call_1'),
        callStep('call_2'),
        callStep('call_3', 'glob', { pattern: '*' }),
        callStep('call_4'),
        { response: { text: '完成' } },
      ],
      executor: async () => ({ status: 'result', result: { ok: true, summary: '完成' } }),
    })
    const result = await harness.run()
    expect(result).toEqual({ status: 'completed', finalText: '完成', steps: 5 })
    expect(harness.executed.map((call) => call.callId)).toEqual(['call_1', 'call_2', 'call_3', 'call_4'])
    expect(harness.toolResults).toHaveLength(4)
    expect(harness.toolResults.every((item) => item.isError === false)).toBe(true)
    const finished = eventsOfKind(harness.emitted, 'tool.finished')
    expect(finished.every((payload) => payload.status === 'ok')).toBe(true)
  })
})

describe('runAgentTurn：maxSteps 与取消', () => {
  it('maxSteps：每次模型请求算一步；超出返回 failed STEP_LIMIT（不再执行下一轮工具）', async () => {
    const steps: FakeStep[] = [1, 2, 3, 4, 5].map((index) => ({
      response: { text: '', toolCalls: [{ name: 'read', arguments: { path: `f${index}` }, id: `call_${index}` }] },
    }))
    const harness = makeHarness({
      steps,
      maxSteps: 3,
      executor: async () => ({ status: 'result', result: { ok: true, summary: '完成' } }),
    })
    const result = await harness.run()
    expect(result.status).toBe('failed')
    expect(result.errorCode).toBe('STEP_LIMIT')
    expect(result.steps).toBe(3)
    expect(result.reason).toContain('最大模型步数（3）')
    expect(harness.adapter?.requests).toHaveLength(3)
    expect(harness.executed).toHaveLength(3)
    expect(harness.toolResults).toHaveLength(3)
    expect(harness.assistantMessages).toHaveLength(3)
    // 第 3 次工具照常执行并保存；回合在准备第 4 次模型请求时停止
    expect(eventsOfKind(harness.emitted, 'tool.finished')).toHaveLength(3)
  })

  it('默认 maxSteps 为 16', async () => {
    expect(CORE_TURN_DEFAULTS.maxSteps).toBe(16)
    const steps: FakeStep[] = Array.from({ length: 17 }, (_, index) => ({
      response: { text: '', toolCalls: [{ name: 'read', arguments: { path: `f${index}` }, id: `call_${index}` }] },
    }))
    const harness = makeHarness({
      steps,
      executor: async () => ({ status: 'result', result: { ok: true, summary: '完成' } }),
    })
    const result = await harness.run()
    expect(result.status).toBe('failed')
    expect(result.errorCode).toBe('STEP_LIMIT')
    expect(result.steps).toBe(16)
    expect(harness.adapter?.requests).toHaveLength(16)
    expect(harness.executed).toHaveLength(16)
  })

  it('重试也占步：maxSteps=2 时 429 后仍可重试一次成功；maxSteps=1 时无预算重试，返回真实错误', async () => {
    const steps: FakeStep[] = [
      { when: { index: 0 }, fail: { code: 'MODEL_RATE_LIMITED', retryable: true, times: 1 } },
      { when: { index: 1 }, response: { text: '重试成功' } },
    ]
    const okHarness = makeHarness({ steps, maxSteps: 2 })
    const okResult = await okHarness.run()
    expect(okResult).toEqual({ status: 'completed', finalText: '重试成功', steps: 2 })
    expect(okHarness.sleepCalls).toEqual([200])
    expect(okHarness.adapter?.requests).toHaveLength(2)

    const tightHarness = makeHarness({
      steps: [{ when: { index: 0 }, fail: { code: 'MODEL_RATE_LIMITED', retryable: true, times: 1 } }],
      maxSteps: 1,
    })
    const tightResult = await tightHarness.run()
    // 步数预算不足以发起重试请求：返回最后一次真实错误（而不是 STEP_LIMIT）
    expect(tightResult.status).toBe('failed')
    expect(tightResult.errorCode).toBe('MODEL_RATE_LIMITED')
    expect(tightResult.steps).toBe(1)
    expect(tightHarness.sleepCalls).toEqual([])
    expect(tightHarness.adapter?.requests).toHaveLength(1)
  })

  it('signal 开始前已中止：直接 cancelled，不发请求、不保存消息', async () => {
    const controller = new AbortController()
    controller.abort()
    const harness = makeHarness({ steps: [{ response: { text: '不应到达' } }], signal: controller.signal })
    const result = await harness.run()
    expect(result).toEqual({ status: 'cancelled', reason: 'aborted', steps: 0 })
    expect(harness.adapter?.requests).toHaveLength(0)
    expect(harness.assistantMessages).toEqual([])
    expect(harness.emitted).toEqual([])
    expect(harness.usages).toEqual([])
  })

  it('signal 在流中中止：保存已发正文为 incomplete(CANCELLED)，返回 cancelled', async () => {
    const controller = new AbortController()
    const harness = makeHarness({
      steps: [{ response: { text: ['第一段', '第二段', '第三段'] } }],
      signal: controller.signal,
      onEmit: (event) => {
        if (event.kind === 'message.delta') controller.abort()
      },
    })
    const result = await harness.run()
    expect(result).toEqual({ status: 'cancelled', reason: 'aborted', steps: 1 })
    expect(harness.emitted.map((event) => event.kind)).toEqual(['message.delta'])
    expect(textOfDeltas(harness)).toBe('第一段')
    expect(harness.assistantMessages).toEqual([
      { messageId: 'msg-1', content: '第一段', complete: false, toolCalls: [], errorCode: 'CANCELLED' },
    ])
    // 中止的流不记录 done / 不产生 usage（无 done 事件）
    expect(harness.usages).toEqual([])
  })

  it('signal 在重试退避期间中止：不再发起下一次请求，返回 cancelled', async () => {
    const controller = new AbortController()
    const harness = makeHarness({
      steps: [
        {
          fail: { code: 'MODEL_RATE_LIMITED', retryable: true, times: 2 },
          response: { text: '成功' },
        },
      ],
      signal: controller.signal,
      sleep: () => {
        controller.abort()
      },
    })
    const result = await harness.run()
    expect(result).toEqual({ status: 'cancelled', reason: 'aborted', steps: 1 })
    expect(harness.sleepCalls).toEqual([200])
    expect(harness.adapter?.requests).toHaveLength(1)
    expect(harness.assistantMessages).toEqual([
      { messageId: 'msg-1', content: '', complete: false, toolCalls: [], errorCode: 'MODEL_RATE_LIMITED' },
    ])
  })

  it('signal 在工具执行期间中止：工具结果照常保存/发 finished，随后返回 cancelled', async () => {
    const controller = new AbortController()
    const harness = makeHarness({
      steps: [{ response: { text: '', toolCalls: [{ name: 'read', arguments: { path: 'a' }, id: 'call_x' }] } }],
      signal: controller.signal,
      executor: async () => {
        controller.abort()
        return { status: 'result', result: { ok: true, summary: '完成' } }
      },
    })
    const result = await harness.run()
    expect(result).toEqual({ status: 'cancelled', reason: 'aborted', steps: 1 })
    expect(harness.executed).toHaveLength(1)
    expect(harness.toolResults).toHaveLength(1)
    expect(eventsOfKind(harness.emitted, 'tool.finished')).toEqual([
      expect.objectContaining({ callId: 'call_x', status: 'ok' }),
    ])
    expect(harness.assistantMessages).toHaveLength(1)
    expect(harness.assistantMessages[0].complete).toBe(true)
    // 不再发起下一轮模型请求
    expect(harness.adapter?.requests).toHaveLength(1)
  })

  it('工具调用 callId 缺省/重复时生成稳定 id：call_<messageId>_<index> 与去重后缀', async () => {
    // 参数各不相同，避免触发“连续相同调用”保护；callId 分别为缺省、dup、dup
    const toolCallEvents = [
      { type: 'tool_call.start' as const, index: 0, callId: '', name: 'read' },
      { type: 'tool_call.delta' as const, index: 0, argumentsDelta: '{"path":"a"}' },
      { type: 'tool_call.done' as const, index: 0, callId: '', name: 'read', arguments: '{"path":"a"}' },
      { type: 'tool_call.start' as const, index: 1, callId: 'dup', name: 'read' },
      { type: 'tool_call.delta' as const, index: 1, argumentsDelta: '{"path":"b"}' },
      { type: 'tool_call.done' as const, index: 1, callId: 'dup', name: 'read', arguments: '{"path":"b"}' },
      { type: 'tool_call.start' as const, index: 2, callId: 'dup', name: 'read' },
      { type: 'tool_call.delta' as const, index: 2, argumentsDelta: '{"path":"c"}' },
      { type: 'tool_call.done' as const, index: 2, callId: 'dup', name: 'read', arguments: '{"path":"c"}' },
      { type: 'done' as const, finishReason: 'tool_calls' as const },
    ]
    const llm = createScriptedAdapter((_request, index) =>
      index === 0 ? toolCallEvents : [{ type: 'text.delta' as const, text: '收尾' }, { type: 'done' as const, finishReason: 'stop' as const }],
    )
    const harness = makeHarness({
      llm,
      executor: async () => ({ status: 'result', result: { ok: true, summary: '完成' } }),
    })
    const result = await harness.run()
    expect(result).toEqual({ status: 'completed', finalText: '收尾', steps: 2 })
    expect(harness.assistantMessages[0].toolCalls.map((call) => call.callId)).toEqual(['call_msg-1_0', 'dup', 'dup_2'])
    expect(harness.executed.map((call) => call.callId)).toEqual(['call_msg-1_0', 'dup', 'dup_2'])
    expect(eventsOfKind(harness.emitted, 'tool.requested').map((payload) => payload.callId)).toEqual([
      'call_msg-1_0',
      'dup',
      'dup_2',
    ])
    expect(eventsOfKind(harness.emitted, 'tool.finished').map((payload) => payload.callId)).toEqual([
      'call_msg-1_0',
      'dup',
      'dup_2',
    ])
    expect(harness.toolResults.map((item) => [item.callId, item.toolCallId])).toEqual([
      ['call_msg-1_0', 'call_msg-1_0'],
      ['dup', 'dup'],
      ['dup_2', 'dup_2'],
    ])
    // 下一轮请求的 tool 消息与 assistant.toolCalls 的 callId 一一对应
    const secondRequestMessages = llm.requests[1].messages
    expect(secondRequestMessages.filter((message) => message.role === 'tool').map((message) => message.toolCallId)).toEqual([
      'call_msg-1_0',
      'dup',
      'dup_2',
    ])
  })

  it('runAgentTurn 直接调用（不经 harness）也可用，结果结构稳定', async () => {
    const llm = createScriptedAdapter(() => [{ type: 'text.delta' as const, text: '直接调用' }, { type: 'done' as const, finishReason: 'stop' as const }])
    const saved: unknown[] = []
    const result = await runAgentTurn({
      meta: { runId: 'r', agentId: 'a', sessionId: 's', role: 'host', phase: 'clarify', requestId: 'p' },
      route: { providerId: 'p', modelId: 'm', protocol: 'chat_completions', baseUrl: 'http://127.0.0.1:1' },
      llm,
      tools: [],
      messages: [{ role: 'user', content: 'hi' }],
      toolExecutor: async () => ({ status: 'result', result: { ok: true } }),
      hooks: {
        nextMessageId: () => 'm1',
        saveAssistantMessage: async (msg) => {
          saved.push(msg)
        },
        saveToolResult: async () => {},
        recordUsage: async () => {},
        emit: async () => {},
      },
    })
    expect(result).toEqual({ status: 'completed', finalText: '直接调用', steps: 1 })
    expect(saved).toEqual([{ messageId: 'm1', content: '直接调用', complete: true, toolCalls: [] }])
  })
})
