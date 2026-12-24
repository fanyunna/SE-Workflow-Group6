import { describe, expect, it } from 'vitest'
import {
  runConfigSchema,
  type EventEnvelope,
  type EventKind,
  type HistorySource,
  type RunRecord,
  type RunSnapshot,
} from '@se-workflow/contracts'
import { HistoryError, HistoryReader, projectRun, summarizeEvent } from '../src/index.js'

const MODEL = { providerId: 'deepseek', modelId: 'deepseek-flash', effort: 'high' as const }
const CONFIG = runConfigSchema.parse({
  maxRounds: 3,
  modelRef: MODEL,
  shellPolicy: 'ask',
  workspaceMode: 'shared',
  scheduler: { maxWorkers: 3, replyReminderSec: 90 },
  shell: { timeoutSec: 120 },
  context: { window: 128000, maxOutput: 8192, triggerRatio: 0.8, retainRatio: 0.16 },
})

class MemorySource implements HistorySource {
  runs = new Map<string, RunRecord>()
  events = new Map<string, EventEnvelope[]>()
  objects = new Map<string, string>()
  addRun(run: Partial<RunRecord> & { runId: string }): RunRecord {
    const full: RunRecord = {
      title: '实验室预约',
      workspaceId: 'ws-1',
      workspaceLabel: 'lab',
      idea: '做个预约系统',
      status: 'active',
      phase: 'preflight',
      version: 1,
      startedAt: '2026-12-21T06:10:00.000Z',
      endedAt: null,
      stopReason: null,
      lastSeq: 0,
      finalSeq: null,
      lastChangeSetId: null,
      maxRounds: 3,
      modelRef: MODEL,
      config: CONFIG,
      activeMs: 0,
      ...run,
    }
    this.runs.set(full.runId, full)
    this.events.set(full.runId, [])
    return full
  }
  getRun(runId: string): RunRecord | null {
    return this.runs.get(runId) ?? null
  }
  listRuns(): RunRecord[] {
    return [...this.runs.values()]
  }
  listEvents(runId: string): EventEnvelope[] {
    return [...(this.events.get(runId) ?? [])]
  }
  getObjectText(ref: string): string | null {
    return this.objects.get(ref) ?? null
  }
}

interface Builder {
  src: MemorySource
  runId: string
  seq: number
  at: (iso: string) => void
  time: string
  emit: <K extends EventKind>(kind: K, payload: Record<string, unknown>, meta?: { nodeId?: string; attemptId?: string; agentId?: string }) => number
  obj: (text: string) => string
  finalize: (patch?: Partial<RunRecord>) => void
}

function builder(runId = 'W-17', startedAt = '2026-12-21T06:10:00.000Z'): Builder {
  const src = new MemorySource()
  src.addRun({ runId, startedAt })
  const b: Builder = {
    src,
    runId,
    seq: 0,
    time: startedAt,
    at(iso: string) {
      b.time = iso
    },
    emit(kind, payload, meta = {}) {
      b.seq += 1
      const env: EventEnvelope = {
        schema: 1,
        runId,
        seq: b.seq,
        kind,
        at: b.time,
        payload,
        ...(meta.nodeId ? { nodeId: meta.nodeId } : {}),
        ...(meta.attemptId ? { attemptId: meta.attemptId } : {}),
        ...(meta.agentId ? { agentId: meta.agentId } : {}),
      }
      src.events.get(runId)!.push(env)
      return b.seq
    },
    obj(text: string) {
      const ref = `obj-${src.objects.size + 1}`
      src.objects.set(ref, text)
      return ref
    },
    finalize(patch = {}) {
      const run = src.runs.get(runId)!
      src.runs.set(runId, { ...run, lastSeq: b.seq, ...patch })
    },
  }
  return b
}

describe('投影：截至序号的状态与版本', () => {
  function scenario() {
    const b = builder()
    b.emit('run.created', {
      title: '实验室预约',
      workspaceId: 'ws-1',
      workspaceLabel: 'lab',
      idea: '做个预约系统',
      maxRounds: 3,
      modelRef: MODEL,
      config: CONFIG,
    })
    b.emit('baseline.captured', { fileCount: 2, head: null, dirty: false, worktreeHash: 'h' })
    b.emit('run.phase', { from: 'preflight', to: 'clarify' })
    // 需求 v1 在序号 83 发布
    const reqV1 = b.obj('# 需求 v1\nREQ-01')
    while (b.seq < 82) b.emit('tool.requested', { toolCallId: `x${b.seq}`, callId: `x${b.seq}`, agentId: 'host', sessionId: 's-host', name: 'read', summary: '读取文件', argumentsPreview: '{}' })
    const sArt1 = b.emit('artifact.published', {
      artifactId: 'A-req',
      kind: 'requirements',
      versionNo: 1,
      versionId: 'req-v1',
      versionLabel: 'requirements-v1',
      hash: 'h1',
      path: 'docs/requirements.md',
      publishState: 'published',
      bodyRef: reqV1,
      title: '需求规格',
    })
    b.emit('run.phase', { from: 'requirements', to: 'review_req' })
    b.emit('review.submitted', { reviewId: 'REV-R-1', scope: 'requirements', subjectVersion: 'requirements-v1', artifactVersionId: 'req-v1', artifactVersionLabel: 'requirements-v1', issues: [{ issueId: 'Q-12', location: 'REQ-04', title: '超时未定义', impact: 'x', evidence: 'y', suggestion: 'z', severity: 'medium', origin: 'reviewer' }] })
    b.emit('interaction.opened', { interactionId: 'I-1', kind: 'requirement_review', subjectId: 'REV-R-1', subjectVersion: 1, payload: { reviewId: 'REV-R-1', issues: [] } })
    const sDecision = b.emit('interaction.resolved', { interactionId: 'I-1', kind: 'requirement_review', state: 'resolved', resolvedBy: 'user', answer: { action: 'resolve', selectedIssueIds: ['Q-12'], additions: ['同时通知申请人'] } })
    b.emit('review.resolved', { reviewId: 'REV-R-1', scope: 'requirements', action: 'revise', selectedIssueIds: ['Q-12'], additions: ['同时通知申请人'] })
    b.emit('run.phase', { from: 'resolve_req', to: 'roster' })
    const reqV2 = b.obj('# 需求 v2\nREQ-01\nREQ-04')
    while (b.seq < 127) b.emit('tool.requested', { toolCallId: `y${b.seq}`, callId: `y${b.seq}`, agentId: 'host', sessionId: 's-host', name: 'read', summary: '读取文件', argumentsPreview: '{}' })
    const sArt2 = b.emit('artifact.published', {
      artifactId: 'A-req',
      kind: 'requirements',
      versionNo: 2,
      versionId: 'req-v2',
      versionLabel: 'requirements-v2',
      hash: 'h2',
      path: 'docs/requirements.md',
      publishState: 'published',
      sourceVersion: 'requirements-v1',
      parentVersionId: 'req-v1',
      bodyRef: reqV2,
      title: '需求规格',
    })
    b.emit('run.phase', { from: 'requirements', to: 'review_req' })
    b.at('2026-12-21T07:00:00.000Z')
    const sCancel = b.emit('run.status', { from: 'active', to: 'cancelled', reason: '用户取消' })
    b.emit('run.cancelled', { reason: '用户取消' })
    b.finalize({ status: 'cancelled', phase: 'review_req', endedAt: '2026-12-21T07:00:00.000Z', stopReason: '用户取消', finalSeq: sCancel + 1 })
    return { b, sArt1, sDecision, sArt2, sCancel }
  }

  it('A27：在 v1 与 v2 之间的裁决点回放，只显示 v1 与原会议，不提前显示 v2 或终态', () => {
    const { b, sArt1, sDecision } = scenario()
    const reader = new HistoryReader(b.src, { now: () => new Date('2026-12-21T08:00:00.000Z') })
    const atDecision = reader.getHistorySnapshot(b.runId, sDecision)
    expect(atDecision.readOnly).toBe(true)
    expect(atDecision.asOfSeq).toBe(sDecision)
    expect(atDecision.integrity).toBe('complete')
    expect(atDecision.artifacts.requirements.map((v) => v.versionLabel)).toEqual(['requirements-v1'])
    expect(atDecision.status).toBe('active')
    expect(atDecision.endedAt).toBeNull()
    expect(atDecision.reviews[0]?.state).toBe('pending')
    expect(reader.getHistorySnapshot(b.runId, sDecision + 1).reviews[0]?.state).toBe('revise')
    const full = reader.getHistorySnapshot(b.runId)
    expect(full.artifacts.requirements.map((v) => v.versionLabel)).toEqual(['requirements-v1', 'requirements-v2'])
    expect(full.status).toBe('cancelled')
    expect(full.stopReason).toBe('用户取消')
    expect(full.endedAt).toBe('2026-12-21T07:00:00.000Z')
    const atV1 = reader.getHistorySnapshot(b.runId, sArt1)
    expect(atV1.artifacts.requirements.map((v) => v.versionLabel)).toEqual(['requirements-v1'])
    expect(atV1.reviews).toHaveLength(0)
    expect(reader.getHistorySnapshot(b.runId, 1).phase).toBe('preflight')
    expect(() => reader.getHistorySnapshot(b.runId, 9999)).toThrowError(HistoryError)
  })

  it('产物正文按版本读取，不读取当前磁盘内容', () => {
    const { b } = scenario()
    const reader = new HistoryReader(b.src)
    expect(reader.getArtifact(b.runId, 'req-v1').content).toContain('需求 v1')
    expect(reader.getArtifact(b.runId, 'req-v2').content).toContain('需求 v2')
    expect(() => reader.getArtifact(b.runId, 'req-v2', 50)).toThrowError(/尚未发布|不存在/)
  })

  it('投影为纯函数：同一事件序列重复回放结果一致，且不依赖外部读取', () => {
    const { b, sDecision } = scenario()
    const events = b.src.listEvents(b.runId).filter((e) => e.seq <= sDecision)
    const run = b.src.getRun(b.runId)!
    const a = projectRun({ run, events, getObjectText: (r) => b.src.getObjectText(r), now: new Date('2026-12-21T08:00:00Z'), readOnly: true })
    const c = projectRun({ run, events, getObjectText: (r) => b.src.getObjectText(r), now: new Date('2026-12-21T08:00:00Z'), readOnly: true })
    expect(a.snapshot).toEqual(c.snapshot)
    expect(a.snapshot.interactions.every((i) => i.canAnswer === false)).toBe(true)
  })

  it('事件缺号时停在最后可信位置并给出缺失范围', () => {
    const { b } = scenario()
    const events = b.src.listEvents(b.runId).filter((e) => e.seq !== 5)
    const run = b.src.getRun(b.runId)!
    const p = projectRun({ run, events, getObjectText: (r) => b.src.getObjectText(r), readOnly: true })
    expect(p.snapshot.integrity).toBe('partial')
    expect(p.snapshot.asOfSeq).toBe(4)
    expect(p.snapshot.missingRanges).toEqual([{ from: 5, to: 5 }])
  })
})

describe('时间线、节点详情与列表查询', () => {
  function withDiscussion() {
    const b = builder('W-18')
    b.emit('run.created', { title: '预约', workspaceId: 'ws-1', workspaceLabel: 'lab', idea: 'x', maxRounds: 3, modelRef: MODEL, config: CONFIG })
    b.emit('run.phase', { from: 'preflight', to: 'clarify' })
    const order = [{ agentId: 'role-architect', name: '架构师', role: 'discussant' }, { agentId: 'role-backend', name: '后端', role: 'discussant' }]
    b.emit('thread.created', { threadId: 'H-1' })
    b.emit('cycle.started', { threadId: 'H-1', cycleNo: 1 })
    b.emit('agenda.set', { threadId: 'H-1', cycleNo: 1, topics: [{ topicId: 'TP-1-1', title: '数据模型' }] })
    b.at('2026-12-21T06:12:00.000Z')
    b.emit('topic.opened', { threadId: 'H-1', cycleNo: 1, topicId: 'TP-1-1', title: '数据模型', question: '如何建模？', agendaIndex: 0, order })
    b.emit('round.opened', { topicId: 'TP-1-1', threadId: 'H-1', cycleNo: 1, roundNo: 1, order }, { nodeId: 'N-discussion-TP-1-1-r1', attemptId: 'N-discussion-TP-1-1-r1-a1' })
    b.emit('node.started', { nodeId: 'N-discussion-TP-1-1-r1', kind: 'discussion', title: '议题 数据模型 · 第 1 轮', attemptId: 'N-discussion-TP-1-1-r1-a1', attemptNo: 1, topicId: 'TP-1-1', threadId: 'H-1', cycleNo: 1, roundNo: 1 }, { nodeId: 'N-discussion-TP-1-1-r1', attemptId: 'N-discussion-TP-1-1-r1-a1' })
    const msgA = b.obj('架构师：建议单表建模，理由充分。')
    b.at('2026-12-21T06:13:00.000Z')
    b.emit('message.completed', { messageId: 'M-A', sessionId: 's-a', agentId: 'role-architect', role: 'discussant', kind: 'speech', visibility: 'public', complete: true, ordinal: 0, contentRef: msgA, preview: '架构师：建议单表建模', speakerName: '架构师', threadId: 'H-1', topicId: 'TP-1-1', roundNo: 1, seatPosition: 0 }, { nodeId: 'N-discussion-TP-1-1-r1', attemptId: 'N-discussion-TP-1-1-r1-a1', agentId: 'role-architect' })
    b.emit('tool.requested', { toolCallId: 'call-1', callId: 'call-1', agentId: 'role-architect', sessionId: 's-a', name: 'read', summary: '读取文件 · path=src/a.ts', argumentsPreview: '{"path":"src/a.ts"}' }, { nodeId: 'N-discussion-TP-1-1-r1', attemptId: 'N-discussion-TP-1-1-r1-a1', agentId: 'role-architect' })
    b.emit('tool.finished', { toolCallId: 'call-1', callId: 'call-1', agentId: 'role-architect', sessionId: 's-a', name: 'read', status: 'ok', resultPreview: 'ok' }, { nodeId: 'N-discussion-TP-1-1-r1', attemptId: 'N-discussion-TP-1-1-r1-a1', agentId: 'role-architect' })
    const msgB = b.obj('后端：同意，但需索引。')
    b.at('2026-12-21T06:14:00.000Z')
    b.emit('message.completed', { messageId: 'M-B', sessionId: 's-b', agentId: 'role-backend', role: 'discussant', kind: 'speech', visibility: 'public', complete: true, ordinal: 0, contentRef: msgB, preview: '后端：同意', speakerName: '后端', threadId: 'H-1', topicId: 'TP-1-1', roundNo: 1, seatPosition: 1 }, { nodeId: 'N-discussion-TP-1-1-r1', attemptId: 'N-discussion-TP-1-1-r1-a1', agentId: 'role-backend' })
    b.at('2026-12-21T06:15:00.000Z')
    b.emit('round.closed', { topicId: 'TP-1-1', roundNo: 1, consensus: ['单表'], openIssues: [], outcome: 'converged', summaryPreview: '已收敛' })
    b.emit('node.finished', { nodeId: 'N-discussion-TP-1-1-r1', attemptId: 'N-discussion-TP-1-1-r1-a1', status: 'done' }, { nodeId: 'N-discussion-TP-1-1-r1', attemptId: 'N-discussion-TP-1-1-r1-a1' })
    b.finalize({ status: 'waiting', phase: 'summarize_round', title: '预约 W-18' })
    return b
  }

  it('讨论轮次：席位完成顺序、消息与工具在节点详情中可见，但只读', () => {
    const b = withDiscussion()
    const reader = new HistoryReader(b.src)
    const snap = reader.getHistorySnapshot(b.runId)
    const topic = snap.thread?.cycles[0]?.topics[0]
    expect(topic?.rounds[0]?.seats.map((s) => s.status)).toEqual(['done', 'done'])
    expect(reader.getHistorySnapshot(b.runId, 8).thread?.cycles[0]?.topics[0]?.rounds[0]?.seats[0]?.status).toBe('pending')
    const detail = reader.getNodeDetail(b.runId, 'N-discussion-TP-1-1-r1')
    expect(detail.messages.map((m) => m.speakerName)).toEqual(['架构师', '后端'])
    expect(detail.messages[0]?.content).toContain('单表建模')
    expect(detail.tools).toHaveLength(1)
    expect(detail.tools[0]?.status).toBe('ok')
    expect(detail.readOnly).toBe(true)
    expect(detail.attempts.map((a) => a.attemptId)).toEqual(['N-discussion-TP-1-1-r1-a1'])
  })

  it('时间线：分页、按节点/Agent/事件族过滤，摘要已脱敏', () => {
    const b = withDiscussion()
    const reader = new HistoryReader(b.src)
    const first = reader.getTimeline(b.runId, { limit: 5 })
    expect(first.items).toHaveLength(5)
    expect(first.hasMore).toBe(true)
    expect(first.nextAfterSeq).toBe(5)
    const rest = reader.getTimeline(b.runId, { afterSeq: 5, limit: 100 })
    expect(rest.hasMore).toBe(false)
    expect([...first.items, ...rest.items].map((i) => i.seq)).toEqual(b.src.listEvents(b.runId).map((e) => e.seq))
    expect(reader.getTimeline(b.runId, { kind: 'message' }).items.every((i) => i.family === 'message')).toBe(true)
    expect(reader.getTimeline(b.runId, { agentId: 'role-architect' }).items.length).toBeGreaterThan(0)
    expect(reader.getTimeline(b.runId, { nodeId: 'N-discussion-TP-1-1-r1' }).items.length).toBeGreaterThan(0)
    expect(() => reader.getTimeline(b.runId, { throughSeq: 9999 })).toThrowError(HistoryError)
    const summary = summarizeEvent({ schema: 1, runId: 'W', seq: 1, kind: 'approval.requested', at: '', payload: { approvalId: 'AP-1', kind: 'shell', command: 'DEEPSEEK_API_KEY=sk-abcdefgh12345 curl x', cwd: '/', purpose: 'x', timeoutSec: 30 } })
    expect(summary).not.toContain('sk-abcdefgh12345')
  })

  it('A26：列表按工作区/标题/状态/日期过滤并按 20 条游标翻页无重复', () => {
    const src = new MemorySource()
    const sameTime = '2026-12-21T06:10:00.000Z'
    for (let i = 1; i <= 41; i++) {
      src.addRun({
        runId: `R-${String(i).padStart(2, '0')}`,
        title: i % 2 === 0 ? '实验室预约' : '课程表',
        workspaceId: i % 3 === 0 ? 'ws-2' : 'ws-1',
        workspaceLabel: i % 3 === 0 ? 'lab2' : 'lab1',
        status: i % 4 === 0 ? 'cancelled' : i % 5 === 0 ? 'failed' : 'completed',
        startedAt: i <= 10 ? sameTime : `2026-12-${String(10 + i).padStart(2, '0')}T00:00:00.000Z`,
        endedAt: `2026-12-${String(10 + i).padStart(2, '0')}T01:00:00.000Z`,
      })
    }
    const reader = new HistoryReader(src, { now: () => new Date('2026-12-23T00:00:00Z') })
    const all = reader.listRuns({ limit: 100 })
    expect(all.items).toHaveLength(41)
    expect(new Set(all.items.map((r) => r.runId)).size).toBe(41)
    const p1 = reader.listRuns({ limit: 20 })
    expect(p1.items).toHaveLength(20)
    expect(p1.nextCursor).not.toBeNull()
    const p2 = reader.listRuns({ limit: 20, cursor: p1.nextCursor! })
    const p3 = reader.listRuns({ limit: 20, cursor: p2.nextCursor! })
    expect(p2.items).toHaveLength(20)
    expect(p3.items).toHaveLength(1)
    expect(p3.nextCursor).toBeNull()
    const ids = [...p1.items, ...p2.items, ...p3.items].map((r) => r.runId)
    expect(new Set(ids).size).toBe(41)
    // 相同时间戳按 runId 倒序稳定
    const same = reader.listRuns({ limit: 100, startedBefore: '2026-12-30T00:00:00Z' }).items.filter((r) => r.startedAt === sameTime)
    expect(same.map((r) => r.runId)).toEqual(same.map((r) => r.runId).sort().reverse())

    expect(reader.listRuns({ workspaceId: 'ws-2', limit: 100 }).items.every((r) => r.workspaceId === 'ws-2')).toBe(true)
    expect(reader.listRuns({ q: '实验室', limit: 100 }).items.every((r) => r.title.includes('实验室'))).toBe(true)
    expect(reader.listRuns({ q: 'r-1', limit: 100 }).items.length).toBeGreaterThan(0)
    expect(reader.listRuns({ status: 'failed', limit: 100 }).items.every((r) => r.status === 'failed')).toBe(true)
    expect(reader.listRuns({ startedFrom: '2026-12-20T00:00:00Z', startedBefore: '2026-12-22T00:00:00Z', limit: 100 }).items.length).toBeLessThan(41)
    // 游标绑定筛选：换筛选后沿用旧游标报错
    const filtered = reader.listRuns({ workspaceId: 'ws-1', limit: 5 })
    expect(() => reader.listRuns({ workspaceId: 'ws-2', limit: 5, cursor: filtered.nextCursor! })).toThrowError(/筛选/)
    // 清空筛选重新查到全部
    expect(reader.listRuns({ limit: 100 }).items).toHaveLength(41)
    // 无结果
    expect(reader.listRuns({ q: '不存在的关键词', limit: 100 }).items).toEqual([])
  })
})

describe('T02 兼容版本夹具：协议版本不支持/未知事件族时停止在最后可信位置', () => {
  const ev = (seq: number, kind: string, payload: Record<string, unknown>, schema = 1): EventEnvelope => ({
    schema,
    runId: 'W-COMPAT',
    seq,
    kind,
    at: '2026-12-21T06:10:00.000Z',
    payload,
  })
  const baseEvent = (): EventEnvelope =>
    ev(1, 'run.created', {
      title: '兼容性测试',
      workspaceId: 'ws-1',
      workspaceLabel: 'lab',
      idea: '测试旧版本事件',
      maxRounds: 3,
      modelRef: MODEL,
      config: CONFIG,
    })

  it('事件 schema 高于当前支持版本：停止投影并标记缺失区间（不猜测未来字段）', () => {
    const src = new MemorySource()
    const run = src.addRun({ runId: 'W-COMPAT', lastSeq: 3 })
    src.events.set('W-COMPAT', [
      baseEvent(),
      ev(2, 'run.status', { from: 'active', to: 'active', reason: '未来协议字段' }, 2),
      ev(3, 'run.status', { from: 'active', to: 'active' }),
    ])
    const projected = projectRun({ run, events: src.listEvents('W-COMPAT'), getObjectText: (ref) => src.getObjectText(ref), readOnly: true })
    expect(projected.snapshot.integrity).toBe('partial')
    expect(projected.snapshot.asOfSeq).toBe(1)
    expect(projected.snapshot.missingRanges).toEqual([{ from: 2, to: 2 }])
    // 停止后的事件即使可解析也不应用，避免用未来版本覆盖可信前缀
    expect(projected.snapshot.status).toBe('active')
  })

  it('未知事件族：同样停止在最后可信位置并暴露缺口', () => {
    const src = new MemorySource()
    const run = src.addRun({ runId: 'W-COMPAT', lastSeq: 3 })
    src.events.set('W-COMPAT', [
      baseEvent(),
      ev(2, 'future.event', { anything: true }),
      ev(3, 'run.phase', { from: 'preflight', to: 'clarify' }),
    ])
    const projected = projectRun({ run, events: src.listEvents('W-COMPAT'), getObjectText: (ref) => src.getObjectText(ref), readOnly: true })
    expect(projected.snapshot.integrity).toBe('partial')
    expect(projected.snapshot.asOfSeq).toBe(1)
    expect(projected.snapshot.missingRanges).toEqual([{ from: 2, to: 2 }])
    expect(projected.snapshot.phase).toBe('preflight')
  })
})

describe('时间线分页：afterSeq 向后、beforeSeq 向前（加载更早事件）', () => {
  function setup(): { reader: HistoryReader; runId: string } {
    const b = builder('W-TL')
    b.emit('run.created', {
      title: '时间线分页',
      workspaceId: 'ws-1',
      workspaceLabel: 'lab',
      idea: '分页测试',
      maxRounds: 3,
      modelRef: MODEL,
      config: CONFIG,
    })
    for (let i = 0; i < 79; i += 1) b.emit('run.status', { from: 'active', to: 'active', reason: `心跳 ${i + 1}` }, i % 2 === 0 ? { nodeId: 'N-1' } : {})
    b.finalize()
    return { reader: new HistoryReader(b.src, { now: () => new Date('2026-12-21T08:00:00.000Z') }), runId: b.runId }
  }

  it('afterSeq 向后翻页：返回最早 limit 条并给出 nextAfterSeq', () => {
    const { reader, runId } = setup()
    const first = reader.getTimeline(runId, { limit: 50 })
    expect(first.items.map((i) => i.seq)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1))
    expect(first.hasMore).toBe(true)
    expect(first.nextAfterSeq).toBe(50)
    const second = reader.getTimeline(runId, { afterSeq: first.nextAfterSeq, limit: 50 })
    expect(second.items.map((i) => i.seq)).toEqual(Array.from({ length: 30 }, (_, i) => i + 51))
    expect(second.hasMore).toBe(false)
  })

  it('beforeSeq 向前翻页：返回窗口内最近 limit 条，hasMoreBefore/nextBeforeSeq 可一路取到最早事件', () => {
    const { reader, runId } = setup()
    const page1 = reader.getTimeline(runId, { beforeSeq: 81, limit: 20 })
    expect(page1.items.map((i) => i.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 61))
    expect(page1.hasMoreBefore).toBe(true)
    expect(page1.hasMore).toBe(false)
    expect(page1.nextBeforeSeq).toBe(61)
    const page2 = reader.getTimeline(runId, { beforeSeq: page1.nextBeforeSeq, limit: 20 })
    expect(page2.items.map((i) => i.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 41))
    expect(page2.nextBeforeSeq).toBe(41)
    const page3 = reader.getTimeline(runId, { beforeSeq: page2.nextBeforeSeq, limit: 20 })
    expect(page3.items.map((i) => i.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 21))
    const page4 = reader.getTimeline(runId, { beforeSeq: page3.nextBeforeSeq, limit: 20 })
    expect(page4.items.map((i) => i.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1))
    expect(page4.hasMoreBefore).toBe(false)
    expect(page4.nextBeforeSeq).toBeUndefined()
  })

  it('beforeSeq 与筛选组合：只统计命中筛选的条数；非法 beforeSeq 返回 AT_SEQ_OUT_OF_RANGE', () => {
    const { reader, runId } = setup()
    const filtered = reader.getTimeline(runId, { beforeSeq: 81, nodeId: 'N-1', limit: 10 })
    expect(filtered.items.every((i) => i.nodeId === 'N-1')).toBe(true)
    expect(filtered.items.length).toBe(10)
    expect(filtered.hasMoreBefore).toBe(true)
    // 事件 2,4,…,80 带 nodeId N-1；筛选命中 40 条，向前取最近 10 条，末尾为 #80
    expect(filtered.items.at(-1)?.seq).toBe(80)
    expect(() => reader.getTimeline(runId, { beforeSeq: 0 })).toThrow(/beforeSeq/)
  })

  it('末尾窗口（默认最新视图）：beforeSeq=throughSeq+1 返回最近事件，目标序号落在窗口内', () => {
    const { reader, runId } = setup()
    const latest = reader.getTimeline(runId, { throughSeq: 80, beforeSeq: 81, limit: 50 })
    expect(latest.items.map((i) => i.seq)).toEqual(Array.from({ length: 50 }, (_, i) => i + 31))
    expect(latest.hasMoreBefore).toBe(true)
    expect(latest.nextBeforeSeq).toBe(31)
  })
})

describe('审批事件投影：同一审批重复 requested（暂停中全部批准退回待审/重发）不产生重复条目', () => {
  it('重复 approval.requested 覆盖视图但不重复登记顺序；快照 approvals 每个 approvalId 仅一条', () => {
    const b = builder('W-AP')
    b.emit('run.created', {
      title: '审批去重',
      workspaceId: 'ws-1',
      workspaceLabel: 'lab',
      idea: '审批去重',
      maxRounds: 3,
      modelRef: MODEL,
      config: CONFIG,
    })
    b.emit('approval.requested', {
      approvalId: 'AP-1',
      kind: 'shell',
      runId: 'W-AP',
      agentId: 'worker-dev',
      taskId: 'T-01',
      taskRevision: 1,
      command: 'echo hi',
      cwd: '.',
      purpose: '测试',
      timeoutSec: 120,
    })
    // 开启全部批准 → granted；暂停中命令未启动被退回 pending 并重发 requested
    b.emit('approval.resolved', { approvalId: 'AP-1', state: 'granted', decision: 'auto', actor: 'system' })
    b.emit('approval.resolved', { approvalId: 'AP-1', state: 'stale', actor: 'system', reason: '本次全部批准已关闭，命令退回待审' })
    b.emit('approval.requested', {
      approvalId: 'AP-1',
      kind: 'shell',
      runId: 'W-AP',
      agentId: 'worker-dev',
      taskId: 'T-01',
      taskRevision: 1,
      command: 'echo hi',
      cwd: '.',
      purpose: '测试',
      timeoutSec: 120,
    })
    b.finalize({ status: 'waiting', stopReason: '等待用户审批命令' })
    const reader = new HistoryReader(b.src, { now: () => new Date('2026-12-21T08:00:00.000Z') })
    const snap = reader.getHistorySnapshot('W-AP')
    expect(snap.approvals).toHaveLength(1)
    expect(snap.approvals[0]).toMatchObject({ approvalId: 'AP-1', state: 'pending' })
    expect(snap.approvals[0]?.decision).toBeUndefined()
  })
})

it('并行会话可复用调用编号，重试同毫秒也只返回选定尝试的消息', () => {
  const b = builder()
  for (const id of ['A', 'B']) {
    const meta = { agentId: id, nodeId: id, attemptId: id + '-1' }
    b.emit('node.started', { ...meta, kind: 'task', title: id, taskId: id, attemptNo: 1 }, meta)
    const call = { agentId: id, sessionId: id, callId: '1', toolCallId: '1', name: id === 'A' ? 'read' : 'shell' }
    b.emit('tool.requested', { ...call, summary: id, argumentsPreview: '{"path":"app.ts"}' }, meta)
    if (id === 'B') b.emit('approval.requested', { ...call, approvalId: 'ap', kind: 'shell', command: 'echo ok', cwd: '.', purpose: '测试', timeoutSec: 10 }, meta)
    b.emit('tool.finished', { ...call, toolCallId: 'db-' + id, status: 'ok', resultPreview: id }, meta)
    b.emit('message.completed', { messageId: id, agentId: id, sessionId: id, contentRef: b.obj(id), visibility: 'public', role: 'executor', complete: true, ordinal: 0, kind: 'analysis' }, meta)
  }
  b.emit('command.started', { commandId: 'c', approvalId: 'ap', command: 'echo ok', cwd: '.' })
  b.emit('command.output', { commandId: 'c', stream: 'stdout', chunk: 'ok' })
  const before = b.seq
  b.emit('command.output', { commandId: 'c', stream: 'stderr', chunk: 'x'.repeat(610) })
  b.emit('node.finished', { nodeId: 'A', attemptId: 'A-1', status: 'done' })
  b.emit('node.started', { nodeId: 'A', attemptId: 'A-2', kind: 'task', title: 'A', attemptNo: 2, agentId: 'A', taskId: 'A' })
  b.finalize()
  const reader = new HistoryReader(b.src)
  expect(reader.getHistorySnapshot(b.runId, before).commands[0]?.outputPreview).toBe('ok')
  expect(reader.getHistorySnapshot(b.runId).commands[0]?.outputPreview).toHaveLength(600)
  expect(reader.getHistorySnapshot(b.runId).commands[0]?.outputTruncated).toBe(true)
  const a = reader.getNodeDetail(b.runId, 'A', { atSeq: before })
  expect(a.tools).toMatchObject([{ target: 'app.ts', resultPreview: 'A' }])
  expect(a.messages).toMatchObject([{ attemptId: 'A-1', content: 'A' }])
  expect(reader.getNodeDetail(b.runId, 'A').messages).toEqual([])
  expect(reader.getNodeDetail(b.runId, 'B').tools).toMatchObject([{ approvalId: 'ap', resultPreview: 'B' }])
})
