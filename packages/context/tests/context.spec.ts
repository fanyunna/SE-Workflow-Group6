import { describe, expect, it } from 'vitest'
import type { ModelMessage, ModelToolCall } from '@se-workflow/contracts'
import {
  CHECKPOINT_HEADER,
  SUMMARY_SYSTEM_PROMPT,
  SUMMARY_TOOLS,
  alignOrdinalAfterToolGroup,
  buildContextMessages,
  dropIncompleteToolCalls,
  dropOrphanToolMessages,
  buildSummaryRequestMessages,
  computeBudget,
  estimateMessagesTokens,
  estimateTokens,
  leadingSystemCount,
  planCompaction,
  resolvePrefixCount,
  splitConversationUnits,
  trimLongToolOutputs,
} from '@se-workflow/context'

const sys = (content: string): ModelMessage => ({ role: 'system', content })
const user = (content: string): ModelMessage => ({ role: 'user', content })
const assistant = (content: string, toolCalls?: ModelToolCall[]): ModelMessage =>
  toolCalls ? { role: 'assistant', content, toolCalls } : { role: 'assistant', content }
const toolMsg = (content: string, toolCallId: string, name = 'read'): ModelMessage => ({
  role: 'tool',
  content,
  toolCallId,
  name,
})
const call = (callId: string, name: string, args: string): ModelToolCall => ({ callId, name, arguments: args })

/** 全 ASCII 文本：n 个字符约 n/4 token。 */
const ascii = (chars: number, ch = 'a'): string => ch.repeat(chars)

describe('estimateTokens / estimateMessagesTokens', () => {
  it('CJK 约 1 token/字，其他约 4 字符/token，向上取整', () => {
    expect(estimateTokens('')).toBe(0)
    expect(estimateTokens('a')).toBe(1)
    expect(estimateTokens('abcd')).toBe(1)
    expect(estimateTokens(ascii(400))).toBe(100)
    expect(estimateTokens(ascii(401))).toBe(101)
    expect(estimateTokens('你好世界')).toBe(4)
    // 全角标点按 CJK 计
    expect(estimateTokens('你好，世界！')).toBe(6)
    // 1 个汉字 + 4 个 ASCII = 1 + 1
    expect(estimateTokens('好abcd')).toBe(2)
    expect(estimateTokens('hello你好')).toBe(Math.ceil(5 / 4 + 2))
    // emoji 按码点算一个“其他字符”，不会因代理对被拆成两个
    expect(estimateTokens('🚀')).toBe(1)
    expect(estimateTokens('🚀🚀🚀🚀')).toBe(1)
  })

  it('随文本增长单调不减', () => {
    let previous = 0
    for (const length of [0, 1, 2, 3, 5, 8, 13, 21, 40, 100, 500]) {
      const current = estimateTokens(ascii(length))
      expect(current).toBeGreaterThanOrEqual(previous)
      previous = current
    }
  })

  it('estimateMessagesTokens 计入固定开销、正文与工具调用参数', () => {
    const plain = estimateMessagesTokens([user('你好')])
    expect(plain).toBe(4 + 2)
    expect(estimateMessagesTokens([])).toBe(0)

    const args = '{"path":"src/a.ts"}'
    const withToolCall = estimateMessagesTokens([assistant('', [call('call_1', 'read', args)])])
    expect(withToolCall).toBe(
      4 + 0 + 8 + estimateTokens('call_1') + estimateTokens('read') + estimateTokens(args),
    )
    // 参数越长估算越大
    const withLongArgs = estimateMessagesTokens([assistant('', [call('call_1', 'read', ascii(400))])])
    expect(withLongArgs).toBeGreaterThan(withToolCall)
    // 同样的正文，带工具调用的 assistant 估算更高
    expect(estimateMessagesTokens([assistant('正文', [call('c1', 'read', '{}')])])).toBeGreaterThan(
      estimateMessagesTokens([assistant('正文')]),
    )

    // tool 消息额外计入 toolCallId/name，长 tool 输出主导估算
    const longTool = estimateMessagesTokens([toolMsg(ascii(4000), 'call_1', 'read')])
    expect(longTool).toBe(4 + 1000 + 2 + estimateTokens('call_1') + estimateTokens('read'))
    expect(longTool).toBeGreaterThan(estimateMessagesTokens([user(ascii(4000))]))

    // private 推理字段不计入通用估算（按约定仅估算公开可见字段）
    const withPrivate: ModelMessage = { role: 'assistant', content: 'ok', private: { reasoningContent: ascii(40000) } }
    expect(estimateMessagesTokens([withPrivate], true)).toBeGreaterThan(estimateMessagesTokens([withPrivate]))
    expect(estimateMessagesTokens([withPrivate])).toBe(estimateMessagesTokens([assistant('ok')]))
  })
})

describe('computeBudget', () => {
  it('文档示例：W=128000, P=12000, O=8000, H=8000 → B=100000, trigger=80000, retain=16000', () => {
    const budget = computeBudget({ window: 128000, maxOutput: 8000, prefixTokens: 12000, safetyTokens: 8000 })
    expect(budget).toMatchObject({
      B: 100000,
      triggerAt: 80000,
      retainTokens: 16000,
      fits: true,
      prefixTokens: 12000,
      safetyTokens: 8000,
    })
    // 默认比例 0.8 / 0.16
    expect(budget.triggerRatio).toBe(0.8)
    expect(budget.retainRatio).toBe(0.16)
  })

  it('safetyTokens 缺省为 max(2000, ceil(window*5%))；prefixTokens 缺省 0 时 B=window-maxOutput-safety', () => {
    const big = computeBudget({ window: 128000, maxOutput: 8000 })
    expect(big.safetyTokens).toBe(6400)
    expect(big.B).toBe(128000 - 8000 - 6400)
    expect(big.triggerAt).toBe(Math.floor(big.B * 0.8))
    expect(big.retainTokens).toBe(Math.floor(big.B * 0.16))

    const small = computeBudget({ window: 10000, maxOutput: 1000 })
    expect(small.safetyTokens).toBe(2000)
    expect(small.B).toBe(7000)
  })

  it('P 可由调用方折叠进 safetyTokens（B=window-maxOutput-safety）或用 requiredTokens 别名传入', () => {
    const folded = computeBudget({ window: 128000, maxOutput: 8000, safetyTokens: 20000 })
    expect(folded.B).toBe(100000)
    expect(folded.triggerAt).toBe(80000)
    expect(folded.retainTokens).toBe(16000)

    const aliased = computeBudget({ window: 128000, maxOutput: 8000, safetyTokens: 8000, requiredTokens: 12000 })
    expect(aliased.B).toBe(100000)
    expect(aliased.prefixTokens).toBe(12000)

    // 同时给出 prefixTokens 与 requiredTokens 取较大值
    const both = computeBudget({ window: 128000, maxOutput: 8000, safetyTokens: 8000, prefixTokens: 1000, requiredTokens: 12000 })
    expect(both.prefixTokens).toBe(12000)
  })

  it('自定义比例：triggerAt/retainTokens 按 floor(B*ratio) 计算', () => {
    const budget = computeBudget({ window: 100000, maxOutput: 10000, prefixTokens: 10000, safetyTokens: 5000, triggerRatio: 0.7, retainRatio: 0.25 })
    expect(budget.B).toBe(75000)
    expect(budget.triggerAt).toBe(52500)
    expect(budget.retainTokens).toBe(18750)
  })

  it('B <= 0：返回 fits:false（不可压缩标记），triggerAt/retainTokens 为 0，不抛错', () => {
    const negative = computeBudget({ window: 8000, maxOutput: 6000, prefixTokens: 1000, safetyTokens: 3000 })
    expect(negative.B).toBe(-2000)
    expect(negative.fits).toBe(false)
    expect(negative.triggerAt).toBe(0)
    expect(negative.retainTokens).toBe(0)

    const zero = computeBudget({ window: 10000, maxOutput: 5000, prefixTokens: 2000, safetyTokens: 3000 })
    expect(zero.B).toBe(0)
    expect(zero.fits).toBe(false)
    expect(zero.triggerAt).toBe(0)
    expect(zero.retainTokens).toBe(0)
  })

  it('非法输入抛出 RangeError（配置错误而非静默压缩）', () => {
    expect(() => computeBudget({ window: 0, maxOutput: 1000 })).toThrow(RangeError)
    expect(() => computeBudget({ window: 10000, maxOutput: -1 })).toThrow(RangeError)
    expect(() => computeBudget({ window: Number.NaN, maxOutput: 1000 })).toThrow(RangeError)
    expect(() => computeBudget({ window: 10000, maxOutput: 1000, triggerRatio: 1.5 })).toThrow(RangeError)
    expect(() => computeBudget({ window: 10000, maxOutput: 1000, retainRatio: -0.1 })).toThrow(RangeError)
  })
})

describe('trimLongToolOutputs', () => {
  it('只裁剪超长 role=tool：开头 + 截断说明 + 结尾，长度不超过 maxChars，调用对与其它角色不动', () => {
    const longOutput = `HEAD${ascii(2000, 'x')}TAIL`
    const original: ModelMessage[] = [
      sys(ascii(5000, 's')), // 超长 system 不动
      user(ascii(5000, 'u')), // 超长 user 不动
      assistant('先读文件', [call('call_1', 'read', '{"path":"a.ts"}')]),
      toolMsg(longOutput, 'call_1', 'read'),
      assistant(ascii(5000, 'r')), // 超长 assistant 不动
      user('继续'),
    ]
    const snapshot = original.map((message) => ({ ...message }))
    const result = trimLongToolOutputs(original, { maxChars: 200 })

    expect(result.trimmedCount).toBe(1)
    expect(result.messages).not.toBe(original)
    expect(result.messages).toHaveLength(original.length)
    // 入参不被修改
    expect(original[3].content).toBe(longOutput)
    expect(original.map((message) => message.content)).toEqual(snapshot.map((message) => message.content))

    // 非 tool 消息原样返回（同一对象引用）
    for (const index of [0, 1, 2, 4, 5]) expect(result.messages[index]).toBe(original[index])

    const trimmed = result.messages[3]
    expect(trimmed.role).toBe('tool')
    if (trimmed.role === 'tool') {
      expect(trimmed.toolCallId).toBe('call_1')
      expect(trimmed.name).toBe('read')
    }
    expect(trimmed.content.length).toBe(200)
    expect(trimmed.content.startsWith('HEAD')).toBe(true)
    expect(trimmed.content.endsWith('TAIL')).toBe(true)
    expect(trimmed.content).toContain('工具输出过长已截断')
    expect(trimmed.content).toContain(`原 ${longOutput.length} 字符`)
    expect(trimmed.content).toContain('完整内容见工具结果记录')

    // 调用对完整保留：assistant 的 toolCalls 未变，tool 结果紧随其后
    expect(result.messages[2].role).toBe('assistant')
    expect(result.messages[2].toolCalls?.[0].callId).toBe('call_1')
    expect(result.messages[3].toolCallId).toBe('call_1')
  })

  it('多条约裁剪；未超阈值不动；maxChars 很小时的退化行为', () => {
    const messages: ModelMessage[] = [
      toolMsg(ascii(400), 'c1'),
      toolMsg(ascii(50), 'c2'),
      toolMsg(ascii(401), 'c3'),
    ]
    const result = trimLongToolOutputs(messages, { maxChars: 100 })
    expect(result.trimmedCount).toBe(2)
    expect(result.messages[1]).toBe(messages[1])
    expect(result.messages[0].content.length).toBe(100)
    expect(result.messages[2].content.length).toBe(100)
    for (const message of result.messages) expect(message.content.length).toBeLessThanOrEqual(100)

    // 上限只够放短说明
    const tiny = trimLongToolOutputs([toolMsg(ascii(400), 'c1')], { maxChars: 20 })
    expect(tiny.trimmedCount).toBe(1)
    expect(tiny.messages[0].content.length).toBe(20)
    expect(tiny.messages[0].content).toContain('[截断]')

    // 极小上限：纯截断
    expect(trimLongToolOutputs([toolMsg(ascii(400), 'c1')], { maxChars: 2 }).messages[0].content.length).toBe(2)
    expect(trimLongToolOutputs([toolMsg(ascii(400), 'c1')], { maxChars: 0 }).messages[0].content).toBe('')

    // 恰好等于阈值不裁剪
    const exact = trimLongToolOutputs([toolMsg(ascii(400), 'c1')], { maxChars: 400 })
    expect(exact.trimmedCount).toBe(0)

    expect(() => trimLongToolOutputs(messages, { maxChars: Number.NaN })).toThrow(RangeError)
  })
})

describe('planCompaction：阈值、保留比例与完整单元', () => {
  it('估算 <= trigger 返回 needed:false（overTrigger:false）', () => {
    const messages = [sys('规则'), user('你好'), assistant('好的')]
    const plan = planCompaction(messages, { triggerTokens: 100000, retainTokens: 16000 })
    expect(plan.needed).toBe(false)
    expect(plan.overTrigger).toBe(false)
    expect(plan.reason).toBe('within_trigger')
    expect(plan.totalTokens).toBe(estimateMessagesTokens(messages))
    expect(plan.summaryTokens).toBe(0)
  })

  it('保留前缀 + 从尾向前保留约 retainTokens 的单元；区间 [fromIndex,toIndex) 与 summaryTokens 一致', () => {
    const big = (callId: string, path: string): ModelMessage[] => [
      assistant(`读${path}`, [call(callId, 'read', `{"path":"${path}"}`)]),
      toolMsg(ascii(4000), callId, 'read'),
    ]
    const messages: ModelMessage[] = [
      sys('系统规则'),
      user('旧问题'),
      ...big('c1', 'a.ts'), // 大单元
      assistant('旧结论'),
      user('新问题'),
      ...big('c2', 'b.ts'), // 大单元
      assistant('新结论'),
    ]
    const triggerTokens = 1000
    const retainTokens = 1100
    const plan = planCompaction(messages, { triggerTokens, retainTokens })

    expect(plan.needed).toBe(true)
    expect(plan.overTrigger).toBe(true)
    expect(plan.totalTokens).toBe(estimateMessagesTokens(messages))
    expect(plan.totalTokens).toBeGreaterThan(triggerTokens)
    // 开头 system 前缀不动
    expect(plan.prefixCount).toBe(1)
    expect(plan.prefixTokens).toBe(estimateMessagesTokens([messages[0]]))
    expect(plan.fromIndex).toBe(1)
    // 待摘要区间恰好是 [fromIndex,toIndex)
    expect(plan.summaryTokens).toBe(estimateMessagesTokens(messages.slice(plan.fromIndex, plan.toIndex)))
    expect(plan.retainedTokens).toBe(estimateMessagesTokens(messages.slice(plan.toIndex)))
    expect(plan.retainedTokens).toBeLessThanOrEqual(retainTokens)
    // 保留后缀从 assistant('旧结论') 开始（保留 u3..u6：旧结论、新问题、新工具对、新结论），
    // 工具结果与其 assistant 不拆；边界不会落在 tool 消息上
    expect(plan.toIndex).toBe(4)
    expect(messages[plan.toIndex].role).toBe('assistant')
    expect(messages[plan.toIndex].content).toBe('旧结论')
    expect(plan.toIndex).toBeLessThan(messages.length - 1)
    expect(messages[plan.toIndex].role).not.toBe('tool')
    // 摘要区间 [1,4) 结束于 tool 消息时，其 assistant 也在区间内（不拆对）
    expect(messages.slice(plan.fromIndex, plan.toIndex).filter((message) => message.role === 'assistant')).toHaveLength(1)
    // 保留前缀与末尾：前缀不在区间内，末尾所有消息都在
    expect(plan.fromIndex).toBeGreaterThanOrEqual(plan.prefixCount)
    expect(plan.toIndex).toBeGreaterThan(plan.fromIndex)
  })

  it('不拆工具对：保留后缀起点永远落在 assistant/unit 边界，不会落在 tool 结果上', () => {
    const messages: ModelMessage[] = [
      sys('规则'),
      user('问题'),
      assistant('读a', [call('c1', 'read', '{"path":"a"}')]),
      toolMsg(ascii(4000), 'c1'),
      assistant('读b', [call('c2', 'read', '{"path":"b"}')]),
      toolMsg(ascii(4000), 'c2'),
      assistant('读c', [call('c3', 'read', '{"path":"c"}')]),
      toolMsg(ascii(4000), 'c3'),
    ]
    // 不同 retainTokens 下边界都不能把 tool 与其 assistant 拆开
    for (const retainTokens of [0, 100, 1100, 2500, 4000]) {
      const plan = planCompaction(messages, { triggerTokens: 1000, retainTokens })
      if (!plan.needed) continue
      expect(messages[plan.toIndex].role, `retain=${retainTokens}`).toBe('assistant')
      // 每个被保留的 tool 结果，其 assistant 也必须被保留
      for (let index = plan.toIndex; index < messages.length; index += 1) {
        if (messages[index].role !== 'tool') continue
        let assistantIndex = index - 1
        while (assistantIndex >= plan.toIndex && messages[assistantIndex].role !== 'assistant') assistantIndex -= 1
        expect(assistantIndex, `retain=${retainTokens} tool@${index}`).toBeGreaterThanOrEqual(plan.toIndex)
      }
      // 边界不能落在 tool 上，也不能落在 assistant（其 tool 在保留区）之后
      expect(messages[plan.toIndex].role, `retain=${retainTokens}`).not.toBe('tool')
    }
  })

  it('至少保留最近 1 个单元（retainTokens=0 时仍保留最后单元）', () => {
    const messages: ModelMessage[] = [
      sys('规则'),
      user('一'),
      user('二'),
      user('三'),
      user('四'),
    ]
    const plan = planCompaction(messages, { triggerTokens: 1, retainTokens: 0 })
    expect(plan.needed).toBe(true)
    expect(plan.toIndex).toBe(4) // 只保留最后一个单元（messages[4]）
    expect(plan.retainedTokens).toBe(estimateMessagesTokens([messages[4]]))
    expect(plan.summaryTokens).toBe(estimateMessagesTokens(messages.slice(1, 4)))
  })

  it('keepPrefix 显式保留更多开头消息，且从前缀之后开始摘要', () => {
    const messages: ModelMessage[] = [
      sys('规则'),
      user('必须保留的前缀一'),
      user('必须保留的前缀二'),
      user(ascii(4000)),
      user(ascii(4000)),
      user(ascii(4000)),
      user(ascii(4000)),
    ]
    const defaultPlan = planCompaction(messages, { triggerTokens: 1000, retainTokens: 2000 })
    expect(defaultPlan.fromIndex).toBe(1)
    expect(defaultPlan.prefixCount).toBe(1)

    const withPrefix = planCompaction(messages, { triggerTokens: 1000, retainTokens: 2000, keepPrefix: 3 })
    expect(withPrefix.prefixCount).toBe(3)
    expect(withPrefix.fromIndex).toBe(3)
    expect(withPrefix.fromIndex).toBeGreaterThan(defaultPlan.fromIndex ?? 0)
    expect(withPrefix.prefixTokens).toBe(estimateMessagesTokens(messages.slice(0, 3)))
    // 摘要区间不包含被保留的前缀
    expect(withPrefix.summaryTokens).toBe(estimateMessagesTokens(messages.slice(3, withPrefix.toIndex)))
    expect(withPrefix.fromIndex).toBeGreaterThanOrEqual(withPrefix.prefixCount)
  })

  it('前缀边界落在工具调用组中间时自动扩展前缀，不拆调用对', () => {
    const messages: ModelMessage[] = [
      sys('规则'),
      assistant('读a', [call('c1', 'read', '{}')]),
      toolMsg('结果a', 'c1'),
      user(ascii(4000)),
      user(ascii(4000)),
    ]
    // 显式 keepPrefix=2 会切在 assistant 与 tool 之间 → 自动扩展到 3
    expect(resolvePrefixCount(messages, 2)).toBe(3)
    expect(resolvePrefixCount(messages, 1)).toBe(1) // 1 正好是 assistant 组起点，不扩展
    expect(resolvePrefixCount(messages, 0)).toBe(1) // 默认只含开头 system
    const plan = planCompaction(messages, { triggerTokens: 100, retainTokens: 0, keepPrefix: 2 })
    expect(plan.prefixCount).toBe(3)
    expect(plan.fromIndex).toBe(3)
    expect(plan.needed).toBe(true)
  })

  it('超阈值但无可摘要区间（前缀过大/只有一个不可拆单元）：needed:false + overTrigger:true + nothing_to_summarize', () => {
    // 前缀（system）很大，非前缀消息在保留目标内
    const hugeSystem: ModelMessage[] = [sys(ascii(4000)), user('你好')]
    const plan1 = planCompaction(hugeSystem, { triggerTokens: 100, retainTokens: 16000 })
    expect(plan1.totalTokens).toBeGreaterThan(100)
    expect(plan1.overTrigger).toBe(true)
    expect(plan1.needed).toBe(false)
    expect(plan1.reason).toBe('nothing_to_summarize')
    expect(plan1.fromIndex).toBe(plan1.toIndex)

    // 只有一个不可拆分的大单元
    const singleUnit: ModelMessage[] = [sys('规则'), user(ascii(4000))]
    const plan2 = planCompaction(singleUnit, { triggerTokens: 100, retainTokens: 100 })
    expect(plan2.overTrigger).toBe(true)
    expect(plan2.needed).toBe(false)
    expect(plan2.reason).toBe('nothing_to_summarize')

    // 全部都是 system 前缀
    const onlySystem: ModelMessage[] = [sys(ascii(4000)), sys(ascii(4000))]
    const plan3 = planCompaction(onlySystem, { triggerTokens: 100, retainTokens: 100 })
    expect(plan3.needed).toBe(false)
    expect(plan3.reason).toBe('nothing_to_summarize')
  })

  it('splitConversationUnits：assistant 与其后 tool 结果同组；普通消息各为一组', () => {
    const messages: ModelMessage[] = [
      sys('规则'),
      user('q'),
      assistant('读', [call('c1', 'read', '{}')]),
      toolMsg('r1', 'c1'),
      toolMsg('r2', 'c1'),
      assistant('结论'),
      user('追问'),
    ]
    const units = splitConversationUnits(messages, 1)
    expect(units.map((unit) => [unit.start, unit.end])).toEqual([
      [1, 2],
      [2, 5], // assistant + 两个 tool 结果
      [5, 6],
      [6, 7],
    ])
    for (const unit of units) expect(unit.tokens).toBe(estimateMessagesTokens(messages.slice(unit.start, unit.end)))
    expect(leadingSystemCount(messages)).toBe(1)
    expect(splitConversationUnits([], 0)).toEqual([])
  })

  it('裁剪优先于摘要：超长工具输出先被裁剪，重新估算后无需压缩', () => {
    const bigOutput = ascii(400000)
    const messages: ModelMessage[] = [
      sys('你是主持人'),
      user('请读取大文件'),
      assistant('先读', [call('c1', 'read', '{"path":"big.txt"}')]),
      toolMsg(bigOutput, 'c1', 'read'),
      assistant('读完了'),
    ]
    const budget = computeBudget({ window: 128000, maxOutput: 8000, prefixTokens: 12000, safetyTokens: 8000 })
    expect(budget.fits).toBe(true)

    const before = estimateMessagesTokens(messages)
    expect(before).toBeGreaterThan(budget.triggerAt)
    const planBefore = planCompaction(messages, { triggerTokens: budget.triggerAt, retainTokens: budget.retainTokens })
    expect(planBefore.needed).toBe(true)

    // 第一步：裁剪长工具输出（阈值远小于预算）
    const trimmed = trimLongToolOutputs(messages, { maxChars: 2000 })
    expect(trimmed.trimmedCount).toBe(1)
    const after = estimateMessagesTokens(trimmed.messages)
    expect(after).toBeLessThan(before)
    expect(after).toBeLessThan(budget.triggerAt)

    // 第二步：重新估算后已不需摘要
    const planAfter = planCompaction(trimmed.messages, { triggerTokens: budget.triggerAt, retainTokens: budget.retainTokens })
    expect(planAfter.needed).toBe(false)
    expect(planAfter.overTrigger).toBe(false)
    // 工具调用对仍然完整
    expect(trimmed.messages[2].role).toBe('assistant')
    expect(trimmed.messages[2].toolCalls?.[0].callId).toBe('c1')
    expect(trimmed.messages[3].role).toBe('tool')
    expect(trimmed.messages[3].toolCallId).toBe('c1')
  })
})

describe('buildSummaryRequestMessages：无工具摘要请求', () => {
  it('只产出 system + user 纯文本；覆盖六项必填内容与“不编造”；不携带 toolCalls/private', () => {
    const messages: ModelMessage[] = [
      user('做个实验室预约系统'),
      assistant('我先读一下现有代码', [call('c1', 'read', '{"path":"src/a.ts"}')]),
      { role: 'tool', content: '{"ok":true,"data":{"content":"export const a = 1"}}', toolCallId: 'c1', name: 'read' },
      {
        role: 'assistant',
        content: '读完了',
        private: { reasoningContent: '这是私有的推理，不应进入摘要输入' },
      },
      user('继续'),
    ]
    const summaryMessages = buildSummaryRequestMessages(messages)
    expect(summaryMessages).toHaveLength(2)
    expect(summaryMessages[0].role).toBe('system')
    expect(summaryMessages[1].role).toBe('user')
    expect(summaryMessages[0].content).toBe(SUMMARY_SYSTEM_PROMPT)
    for (const keyword of ['已完成目标', '限制与约束', '证据位置', '未决问题', '任务进度', '下一步', '不编造', '不要调用工具']) {
      expect(summaryMessages[0].content).toContain(keyword)
    }
    // 无工具结构：没有任何消息带 toolCalls，也没有 role=tool 消息
    expect(summaryMessages.every((message) => message.toolCalls === undefined)).toBe(true)
    expect(summaryMessages.every((message) => message.role === 'system' || message.role === 'user')).toBe(true)
    expect(JSON.stringify(summaryMessages)).not.toContain('"toolCalls"')
    expect(JSON.stringify(summaryMessages)).not.toContain('"tools"')
    // 私有推理不进入摘要输入
    expect(summaryMessages[1].content).not.toContain('私有的推理')
    expect(JSON.stringify(summaryMessages)).not.toContain('reasoningContent')
    // 记录正文以纯文本呈现，包含工具调用与结果
    const transcript = summaryMessages[1].content
    expect(transcript).toContain('做个实验室预约系统')
    expect(transcript).toContain('我先读一下现有代码')
    expect(transcript).toContain('[工具调用] name=read callId=c1')
    expect(transcript).toContain('arguments={"path":"src/a.ts"}')
    expect(transcript).toContain('export const a = 1')
    expect(transcript).toContain('读完了')
    expect(transcript).toContain('继续')
    expect(transcript).toContain('role=tool name=read toolCallId=c1')
    // 摘要请求不带任何业务工具定义
    expect(SUMMARY_TOOLS).toEqual([])
  })

  it('空区间：仍返回 system + user 两条，并提示无历史可摘要', () => {
    const summaryMessages = buildSummaryRequestMessages([])
    expect(summaryMessages).toHaveLength(2)
    expect(summaryMessages[1].role).toBe('user')
    expect(summaryMessages[1].content).toContain('待摘要区间为空')
    expect(summaryMessages[1].content).not.toContain('role=')
  })
})

describe('buildContextMessages：system + 检查点摘要 + 历史 + 本轮注入', () => {
  const history: ModelMessage[] = [
    assistant('继续', [call('c2', 'write', '{"path":"b.ts"}')]),
    toolMsg('{"ok":true,"summary":"已写入"}', 'c2', 'write'),
    user('下一步'),
  ]

  it('无检查点：systemPrompt + 原样 history + 末尾注入（字符串转 user，消息原样保留）', () => {
    const injectionMessage: ModelMessage = { role: 'user', content: '注入二：DEC-03' }
    const result = buildContextMessages({
      systemPrompt: '你是主持人',
      history,
      injections: ['注入一：DEC-02 管理员可查看全部申请', injectionMessage],
    })
    expect(result[0]).toEqual({ role: 'system', content: '你是主持人' })
    expect(result.slice(1, 4)).toEqual(history)
    expect(result[4]).toEqual({ role: 'user', content: '注入一：DEC-02 管理员可查看全部申请' })
    expect(result[5]).toBe(injectionMessage)
    expect(result).toHaveLength(6)
    // history 中 role=tool 与 toolCalls 原样保留
    expect(result[2].role).toBe('tool')
    expect(result[1].toolCalls?.[0].callId).toBe('c2')
    // 不修改入参数组
    expect(history).toHaveLength(3)
    expect(result.slice(1, 4)).not.toBe(history)
  })

  it('有检查点：摘要说明在历史之前；关键裁决注入在摘要与历史之后仍可见，不被摘要替代', () => {
    const historyAfterCheckpoint: ModelMessage[] = [
      user('检查点之后的问题'),
      assistant('新回答'),
    ]
    const checkpoint = {
      summary: '早期摘要：已完成方案选择；旧裁决 DEC-01 保留；未决问题为超时通知对象。',
      checkpointId: 'cp-1',
      fromOrdinal: 0,
      toOrdinal: 12,
    }
    const result = buildContextMessages({
      systemPrompt: '你是主持人',
      checkpoint,
      history: historyAfterCheckpoint,
      injections: ['【本轮重新注入】用户裁决 DEC-02：超时通知申请人；DEC-04：管理员可查看全部申请'],
    })
    expect(result[0]).toEqual({ role: 'system', content: '你是主持人' })
    expect(result[1]).toEqual({ role: 'system', content: `${CHECKPOINT_HEADER}\n${checkpoint.summary}` })
    expect(result.slice(2, 4)).toEqual(historyAfterCheckpoint)
    const injection = result[4]
    expect(injection.role).toBe('user')
    expect(injection.content).toContain('DEC-02')
    expect(injection.content).toContain('DEC-04')

    // 注入位于摘要之后、位于历史之后，且是最后一条
    const summaryIndex = result.findIndex((message) => message.content.includes('早期摘要'))
    const injectionIndex = result.findIndex((message) => message.content.includes('DEC-02'))
    const dec01Index = result.findIndex((message) => message.content.includes('DEC-01'))
    const lastHistoryIndex = result.findIndex((message) => message.content.includes('新回答'))
    expect(summaryIndex).toBeGreaterThanOrEqual(0)
    expect(injectionIndex).toBeGreaterThan(summaryIndex)
    expect(injectionIndex).toBeGreaterThan(lastHistoryIndex)
    expect(dec01Index).toBe(summaryIndex) // 旧裁决只在摘要里
    expect(injectionIndex).toBe(result.length - 1)
    // 历史与摘要都未被注入覆盖/替换
    expect(result.some((message) => message.content.includes('检查点之后的问题'))).toBe(true)
    expect(result.some((message) => message.content.includes('旧裁决 DEC-01 保留'))).toBe(true)
  })

  it('检查点形式：字符串、对象、空值；checkpointRole 可配；空 systemPrompt 省略', () => {
    const fromString = buildContextMessages({ systemPrompt: 'S', checkpoint: '摘要文本', history: [], injections: [] })
    expect(fromString).toEqual([
      { role: 'system', content: 'S' },
      { role: 'system', content: `${CHECKPOINT_HEADER}\n摘要文本` },
    ])

    const userRole = buildContextMessages({
      systemPrompt: 'S',
      checkpoint: { summary: '摘要' },
      history: [],
      checkpointRole: 'user',
    })
    expect(userRole[1]).toEqual({ role: 'user', content: `${CHECKPOINT_HEADER}\n摘要` })

    // 空摘要/空检查点不生成摘要消息
    const emptyString = buildContextMessages({ systemPrompt: 'S', checkpoint: '   ', history: history })
    expect(emptyString).toHaveLength(1 + history.length)
    expect(emptyString[0]).toEqual({ role: 'system', content: 'S' })
    const emptyObject = buildContextMessages({ systemPrompt: 'S', checkpoint: { summary: '' }, history: [] })
    expect(emptyObject).toEqual([{ role: 'system', content: 'S' }])
    const nullCheckpoint = buildContextMessages({ systemPrompt: 'S', checkpoint: null, history: [] })
    expect(nullCheckpoint).toEqual([{ role: 'system', content: 'S' }])

    // 空 systemPrompt 省略；不传 injections 也能工作
    const noSystem = buildContextMessages({ systemPrompt: '', history: [user('你好')] })
    expect(noSystem).toEqual([{ role: 'user', content: '你好' }])
  })

  it('完整装配：裁剪/摘要后的历史 + 重新注入的裁决可直接拼成模型消息序列', () => {
    const historyAfterCheckpoint: ModelMessage[] = [
      user('继续执行'),
      assistant('我先改文件', [call('c9', 'edit', '{"path":"src/a.ts"}')]),
      toolMsg('{"ok":true,"summary":"已修改 src/a.ts"}', 'c9', 'edit'),
    ]
    const assembled = buildContextMessages({
      systemPrompt: '你是执行者',
      checkpoint: '已完成 T-01，T-02 进行中；限制：仅可写 src/a.ts；证据：docs/design.md DES-03。',
      history: historyAfterCheckpoint,
      injections: ['用户裁决 DEC-07：保持只读要求；不得改动 package.json'],
    })
    expect(assembled[0].role).toBe('system')
    expect(assembled[1].role).toBe('system')
    expect(assembled[1].content).toContain('T-01')
    expect(assembled[2]).toEqual(historyAfterCheckpoint[0])
    expect(assembled[3].role).toBe('assistant')
    expect(assembled[3].toolCalls?.[0].callId).toBe('c9')
    expect(assembled[4].role).toBe('tool')
    expect(assembled[5].role).toBe('user')
    expect(assembled[5].content).toContain('DEC-07')
    // 末尾注入仍可见，摘要不能替代关键裁决
    expect(assembled[assembled.length - 1].content).toContain('不得改动 package.json')
  })
})

describe('alignOrdinalAfterToolGroup：检查点切点对齐到完整工具组', () => {
  const rows = [
    { ordinal: 0, role: 'user' },
    { ordinal: 1, role: 'assistant' },
    { ordinal: 2, role: 'tool' },
    { ordinal: 3, role: 'tool' },
    { ordinal: 4, role: 'assistant' },
    { ordinal: 5, role: 'tool' },
    { ordinal: 6, role: 'user' },
  ]

  it('切点落在 assistant 与 tool 之间时推进到连续 tool 末尾', () => {
    expect(alignOrdinalAfterToolGroup(rows, 1)).toBe(3)
    expect(alignOrdinalAfterToolGroup(rows, 4)).toBe(5)
  })

  it('切点落在连续 tool 中间时推进到该组末尾', () => {
    expect(alignOrdinalAfterToolGroup(rows, 2)).toBe(3)
  })

  it('切点已在完整单元边界或非 tool 之前时保持不变', () => {
    expect(alignOrdinalAfterToolGroup(rows, 0)).toBe(0)
    expect(alignOrdinalAfterToolGroup(rows, 3)).toBe(3)
    expect(alignOrdinalAfterToolGroup(rows, 5)).toBe(5)
    expect(alignOrdinalAfterToolGroup(rows, 6)).toBe(6)
  })

  it('空列表或切点之后无消息时返回原切点', () => {
    expect(alignOrdinalAfterToolGroup([], 7)).toBe(7)
    expect(alignOrdinalAfterToolGroup(rows, 6)).toBe(6)
  })
})

describe('dropOrphanToolMessages：丢弃无配对前置 assistant 的孤立 tool', () => {
  it('投影首条即为孤立 tool 时丢弃，并保留后续配对的 assistant/tool 组', () => {
    // 复现真实故障：检查点 toOrdinal=81 切在 assistant(toolCalls) 与 tool 之间，
    // 剩余历史首条 orphan(c1) 被丢弃，随后 assistant(c2) + tool(c2) 完整保留。
    const projected: ModelMessage[] = [
      toolMsg('孤立结果', 'c1'),
      assistant('继续', [call('c2', 'read', '{}')]),
      toolMsg('正常结果', 'c2'),
    ]
    expect(dropOrphanToolMessages(projected)).toEqual([
      assistant('继续', [call('c2', 'read', '{}')]),
      toolMsg('正常结果', 'c2'),
    ])
  })

  it('并行 toolCalls 全部配对时原样保留', () => {
    const msgs: ModelMessage[] = [
      user('开始'),
      assistant('并行读取', [call('c1', 'read', '{}'), call('c2', 'grep', '{}')]),
      toolMsg('A', 'c1'),
      toolMsg('B', 'c2'),
      user('继续'),
    ]
    expect(dropOrphanToolMessages(msgs)).toEqual(msgs)
  })

  it('丢弃夹在中间的孤立 tool 与缺少 toolCallId 的 tool，不破坏合法配对', () => {
    const msgs: ModelMessage[] = [
      assistant('读取', [call('c1', 'read', '{}')]),
      toolMsg('orphan-before', 'x0'),
      toolMsg('正常结果', 'c1'),
      toolMsg('orphan-after', 'x1'),
    ]
    expect(dropOrphanToolMessages(msgs)).toEqual([
      assistant('读取', [call('c1', 'read', '{}')]),
      toolMsg('正常结果', 'c1'),
    ])
  })

  it('遇到 user/system 消息重置待配对集合，后续孤立 tool 被丢弃', () => {
    const msgs: ModelMessage[] = [
      assistant('读取', [call('c1', 'read', '{}')]),
      user('插入一条用户消息'),
      toolMsg('残留结果', 'c1'),
    ]
    expect(dropOrphanToolMessages(msgs)).toEqual([
      assistant('读取', [call('c1', 'read', '{}')]),
      user('插入一条用户消息'),
    ])
  })
})

describe('dropIncompleteToolCalls：丢弃 tool_calls 结果未收齐的残缺组', () => {
  it('并行 toolCalls 只回部分结果且被状态注入打断时剔除整组', () => {
    const msgs: ModelMessage[] = [
      user('先前上下文'),
      assistant('并行调用', [call('c1', 'read', '{}'), call('c2', 'read', '{}')]),
      toolMsg('部分结果', 'c1'),
      user('## 当前状态（暂停恢复注入）'),
    ]
    expect(dropIncompleteToolCalls(dropOrphanToolMessages(msgs))).toEqual([
      user('先前上下文'),
      user('## 当前状态（暂停恢复注入）'),
    ])
  })

  it('完整配对的并行组与后续正常组保持不变', () => {
    const msgs: ModelMessage[] = [
      assistant('并行调用', [call('c1', 'read', '{}'), call('c2', 'grep', '{}')]),
      toolMsg('A', 'c1'),
      toolMsg('B', 'c2'),
      user('继续'),
      assistant('读取', [call('c3', 'read', '{}')]),
      toolMsg('C', 'c3'),
    ]
    expect(dropIncompleteToolCalls(dropOrphanToolMessages(msgs))).toEqual(msgs)
  })

  it('assistant 无任何 tool 结果跟随的残缺组也被剔除', () => {
    const msgs: ModelMessage[] = [
      user('开始'),
      assistant('调用', [call('c1', 'read', '{}')]),
      user('恢复'),
    ]
    expect(dropIncompleteToolCalls(msgs)).toEqual([user('开始'), user('恢复')])
  })
})
