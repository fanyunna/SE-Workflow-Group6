import { describe, expect, it } from 'vitest'
import {
  buildRunListQuery,
  buildTimelineQuery,
  isDateRangeInverted,
  localDateEndToUtcExclusive,
  localDateStartToUtc,
} from '../src/features/history/historyQuery.js'
import { formatElapsed, shortRunId } from '../src/app/format.js'

describe('历史筛选与查询参数构造', () => {
  it('空条件全部省略；本地日起止转为 UTC 左闭右开区间；q 去空白并截断 100 字符', () => {
    // 空条件：只发送 limit=20，不发送任何空字符串参数
    expect(buildRunListQuery({})).toEqual({ limit: 20 })
    expect(buildRunListQuery({ workspaceId: '   ', q: '   ', cursor: null, status: '' })).toEqual({ limit: 20 })

    // 本地日期 2026-12-21 00:00 → UTC；结束日次日 00:00 → UTC（右开），生成半开区间
    const start = new Date(2026, 11, 21, 0, 0, 0, 0)
    const end = new Date(2026, 11, 22, 0, 0, 0, 0)
    expect(localDateStartToUtc('2026-12-21')).toBe(start.toISOString())
    expect(localDateEndToUtcExclusive('2026-12-21')).toBe(end.toISOString())
    expect(start.getTime()).toBeLessThan(end.getTime())

    const query = buildRunListQuery({
      workspaceId: 'ws-1',
      q: '  实验室预约  ',
      status: 'waiting',
      startDate: '2026-12-21',
      endDate: '2026-12-21',
      cursor: 'cursor-abc',
      limit: 20,
    })
    expect(query).toEqual({
      limit: 20,
      workspaceId: 'ws-1',
      q: '实验室预约',
      status: 'waiting',
      startedFrom: start.toISOString(),
      startedBefore: end.toISOString(),
      cursor: 'cursor-abc',
    })

    // q 最多 100 字符；非法日期省略；结束早于开始可被识别
    expect(buildRunListQuery({ q: 'x'.repeat(150) }).q).toHaveLength(100)
    expect(buildRunListQuery({ startDate: '2026-13-40' }).startedFrom).toBeUndefined()
    expect(isDateRangeInverted({ startDate: '2026-12-22', endDate: '2026-12-21' })).toBe(true)
    expect(isDateRangeInverted({ startDate: '2026-12-21', endDate: '2026-12-21' })).toBe(false)
    expect(isDateRangeInverted({ startDate: '', endDate: '2026-12-21' })).toBe(false)
  })

  it('时间线查询：省略空过滤；afterSeq=0 省略；limit 默认 50；保留事件族 kind 与节点/Agent 过滤', () => {
    expect(buildTimelineQuery({ throughSeq: 128 })).toEqual({ throughSeq: 128, limit: 50 })
    expect(
      buildTimelineQuery({ throughSeq: 128, afterSeq: 0, nodeId: '', agentId: '  ', kind: '', limit: 50 }),
    ).toEqual({ throughSeq: 128, limit: 50 })
    expect(
      buildTimelineQuery({ throughSeq: 128, afterSeq: 50, nodeId: 'N-2', agentId: 'A-host', kind: 'message', limit: 200 }),
    ).toEqual({ throughSeq: 128, afterSeq: 50, nodeId: 'N-2', agentId: 'A-host', kind: 'message', limit: 100 })
  })
})

describe('耗时与短 ID 格式化', () => {
  it('elapsedMs 格式化为 HH:MM:SS；短 ID 便于区分同名运行', () => {
    expect(formatElapsed(0)).toBe('00:00:00')
    expect(formatElapsed(2_760_000)).toBe('00:46:00')
    expect(formatElapsed(3_661_000)).toBe('01:01:01')
    expect(formatElapsed(-5)).toBe('00:00:00')
    expect(formatElapsed(Number.NaN)).toBe('00:00:00')

    expect(shortRunId('W-17')).toBe('W-17')
    expect(shortRunId('run-abcdef123456')).toBe('…123456')
  })
})
