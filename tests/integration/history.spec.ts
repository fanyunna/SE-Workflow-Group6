import { existsSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { makeTempGitRepo, removeTempDir, validRequirementsMarkdown } from '@se-workflow/test-support'
import type { ApprovalView, ArtifactVersionView, ChangeSetView, RunListItem, RunSnapshot, TimelineResponse } from '@se-workflow/contracts'
import { answer, bindWorkspace, createRun, startTestApp, type TestApp } from './helpers.js'
import { driveToShellApproval, singleTaskShellSteps } from './flows.js'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    try {
      await fn()
    } catch {
      // ignore
    }
  }
})

const CONFIG = {
  maxRounds: 3,
  modelRef: { providerId: 'deepseek', modelId: 'deepseek-flash', effort: 'high' as const },
  shellPolicy: 'ask' as const,
  workspaceMode: 'shared' as const,
  scheduler: { maxWorkers: 3, replyReminderSec: 90 },
  shell: { timeoutSec: 120 },
  context: { window: 128000, maxOutput: 8192, triggerRatio: 0.8, retainRatio: 0.16 },
}

interface SeedRunOpts {
  runId: string
  workspaceId: string
  title?: string
  status: 'completed' | 'cancelled' | 'failed' | 'paused' | 'waiting'
  phase?: RunSnapshot['phase']
  startedAt?: string
  endedAt?: string | null
  stopReason?: string
}

/** 直接落库一条运行与可回放事件（用于历史列表/只读回放场景，不启动模型）。 */
function seedRun(handle: Awaited<ReturnType<typeof startTestApp>>['handle'], opts: SeedRunOpts): void {
  const startedAt = opts.startedAt ?? '2026-12-20T10:00:00.000Z'
  const endedAt = opts.endedAt === undefined ? (['completed', 'cancelled', 'failed'].includes(opts.status) ? '2026-12-20T10:30:00.000Z' : null) : opts.endedAt
  const store = handle.store
  store.tx(() => {
    store.createRun({
      id: opts.runId,
      workspaceId: opts.workspaceId,
      title: opts.title ?? '实验室预约',
      workspaceLabel: 'lab',
      idea: '做个预约系统',
      gotStatus: 'active',
      phase: 'preflight',
      config: CONFIG,
      modelRef: CONFIG.modelRef,
      maxRounds: 3,
      startedAt,
    })
    store.appendEvent(opts.runId, {
      kind: 'run.created',
      payload: { title: opts.title ?? '实验室预约', workspaceId: opts.workspaceId, workspaceLabel: 'lab', idea: '做个预约系统', maxRounds: 3, modelRef: CONFIG.modelRef, config: CONFIG },
    })
    store.appendEvent(opts.runId, { kind: 'run.phase', payload: { from: 'preflight', to: 'clarify' } })
    store.appendEvent(opts.runId, { kind: 'run.status', payload: { from: 'active', to: opts.status === 'completed' ? 'active' : opts.status === 'failed' || opts.status === 'cancelled' ? opts.status : opts.status, ...(opts.stopReason ? { reason: opts.stopReason } : {}) } })
    if (opts.status === 'completed') {
      store.appendEvent(opts.runId, { kind: 'run.completed', payload: { reason: opts.stopReason ?? '交付完成' } })
    } else if (opts.status === 'cancelled') {
      store.appendEvent(opts.runId, { kind: 'run.cancelled', payload: { reason: opts.stopReason ?? '用户取消' } })
    } else if (opts.status === 'failed') {
      store.appendEvent(opts.runId, { kind: 'run.failed', payload: { reason: opts.stopReason ?? '不可恢复失败' } })
    }
    const run = store.getRun(opts.runId)!
    store.updateRun(opts.runId, {
      status: opts.status as never,
      phase: opts.phase ?? (opts.status === 'completed' ? 'deliver' : 'clarify'),
      endedAt,
      ...(endedAt ? { finalSeq: run.lastSeq } : {}),
      ...(opts.stopReason ? { stopReason: opts.stopReason } : {}),
      version: run.version + 1,
    })
  })
}

describe('A25/A26：运行历史索引、跨重启持久化、筛选与分页', () => {
  it('回收站跨重启保留，独立分页，保留回放和运行编号', async () => {
    const repo = await makeTempGitRepo({ files: { 'README.md': '# trash\n' } })
    cleanups.push(() => removeTempDir(repo))
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-trash-'))
    cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }))
    const first = await startTestApp([], { dataDir })
    const workspaceId = await bindWorkspace(first.test, repo, 'trash')
    const path = '/api/v1/runs'
    try {
      for (const [index, status] of (['completed', 'failed', 'cancelled'] as const).entries()) {
        seedRun(first.handle, { workspaceId, runId: `W-${index + 1}`, status })
      }
      const before = first.handle.store.getAllEvents('W-3')
      const remove = () => first.test.request('DELETE', path + '/W-3', {}, { idempotencyKey: 'trash-w3' })
      const result = await remove()
      expect(result.status).toBe(200)
      expect((await remove()).json).toEqual(result.json)
      expect(first.handle.store.getAllEvents('W-3')).toEqual(before)
      expect((await first.test.request('DELETE', path + '/W-2')).status).toBe(200)
      expect((await first.test.request('DELETE', path + '/W-99')).status).toBe(404)
    } finally {
      await first.handle.close()
    }
    const { test, handle } = await startTestApp([], { dataDir })
    cleanups.push(() => handle.close())
    expect(await test.get(path + '?trashed=false&limit=1')).toMatchObject({ items: [{ runId: 'W-1' }], nextCursor: null })
    const trash = await test.get(path + '?trashed=true&limit=1')
    expect(trash.items).toMatchObject([{ runId: 'W-3' }])
    const cursor = encodeURIComponent(trash.nextCursor)
    expect((await test.get(path + '?trashed=true&cursor=' + cursor)).items).toMatchObject([{ runId: 'W-2' }])
    expect((await test.request('GET', path + '?cursor=' + cursor)).status).toBe(400)
    expect((await test.get(path + '?trashed=true&status=failed&q=W-2')).items).toMatchObject([{ runId: 'W-2' }])
    expect((await test.get(path + '/W-3/history')).readOnly).toBe(true)
    expect(await createRun(test, workspaceId)).toBe('W-4')
    expect((await test.post(path + '/W-3/restore')).status).toBe(200)
    expect((await test.get(path + '?q=W-3')).items).toMatchObject([{ runId: 'W-3' }])
    expect((await test.get(path + '/W-3/history')).status).toBe('cancelled')
  })

  it('A25：同名运行分别交付/取消/失败 + 一次暂停；重启后查到 4 个独立 ID，最后一条仍占名额', async () => {
    const repo = await makeTempGitRepo({ files: { 'README.md': '# hist\n' } })
    cleanups.push(async () => removeTempDir(repo))
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-hist-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const first = await startTestApp([], { dataDir })
    const ws = await bindWorkspace(first.test, repo, 'histws')
    seedRun(first.handle, { runId: 'W-101', workspaceId: ws, title: '实验室预约', status: 'completed', startedAt: '2026-12-20T10:00:00.000Z', endedAt: '2026-12-20T10:20:00.000Z', stopReason: '交付完成' })
    seedRun(first.handle, { runId: 'W-102', workspaceId: ws, title: '实验室预约', status: 'cancelled', startedAt: '2026-12-20T11:00:00.000Z', endedAt: '2026-12-20T11:05:00.000Z', stopReason: '用户取消' })
    seedRun(first.handle, { runId: 'W-103', workspaceId: ws, title: '实验室预约', status: 'failed', startedAt: '2026-12-20T12:00:00.000Z', endedAt: '2026-12-20T12:01:00.000Z', stopReason: '基线采集失败：目录不可访问' })
    seedRun(first.handle, { runId: 'W-104', workspaceId: ws, title: '实验室预约', status: 'paused', startedAt: '2026-12-20T13:00:00.000Z', endedAt: null, stopReason: '用户暂停' })
    await first.handle.close()

    // 重启服务：历史仍可查；暂停的运行仍占名额
    const second = await startTestApp([], { dataDir })
    cleanups.push(async () => second.handle.close())
    const list = await second.test.get<{ items: RunListItem[]; nextCursor: string | null }>('/api/v1/runs?limit=20')
    expect(list.items.map((r) => r.runId)).toEqual(['W-104', 'W-103', 'W-102', 'W-101'])
    expect(list.items.map((r) => r.title)).toEqual(['实验室预约', '实验室预约', '实验室预约', '实验室预约'])
    expect(list.items.map((r) => r.status)).toEqual(['paused', 'failed', 'cancelled', 'completed'])
    expect(list.items[0]!.stopReason).toBe('用户暂停')
    expect(list.items[2]!.stopReason).toBe('用户取消')
    expect(list.items[0]!.endedAt).toBeNull()
    expect(list.items[3]!.endedAt).toBe('2026-12-20T10:20:00.000Z')
    expect(list.items[3]!.elapsedMs).toBe(20 * 60 * 1000)
    // 恢复后的历史详情可读（只读）
    const hist = await second.test.get<RunSnapshot>('/api/v1/runs/W-101/history')
    expect(hist.readOnly).toBe(true)
    expect(hist.status).toBe('completed')
    expect(hist.lastSeq).toBeGreaterThan(0)
    // 暂停的运行仍占全局名额：其他工作区/同工作区新建 → RUN_BUSY
    const repo2 = await makeTempGitRepo({ files: { 'README.md': '# ws2\n' } })
    cleanups.push(async () => removeTempDir(repo2))
    const ws2 = await bindWorkspace(second.test, repo2, 'ws2')
    const busy = await second.test.request('POST', '/api/v1/runs', { workspaceId: ws2, idea: '新运行' })
    expect(busy.status).toBe(409)
    expect((busy.json as { code: string; details: { runId: string } }).code).toBe('RUN_BUSY')
    expect((busy.json as { details: { runId: string } }).details.runId).toBe('W-104')
    const active = await second.test.get<{ active: RunListItem | null }>('/api/v1/runs/active')
    expect(active.active?.runId).toBe('W-104')
    expect((await second.test.request('DELETE', '/api/v1/runs/W-104')).status).toBe(409)
    expect((await second.test.request('POST', '/api/v1/runs/W-104/restore', {})).status).toBe(409)
    expect((await second.test.get('/api/v1/runs?trashed=true')).items).toEqual([])
  })

  it('A26：跨工作区 41 条记录按工作区/标题/状态/日期筛选，按 20 条游标翻页无重复，清空条件重新查到全部', async () => {
    const repo = await makeTempGitRepo({ files: { 'README.md': '# a26\n' } })
    cleanups.push(async () => removeTempDir(repo))
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-a26-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const { test, handle } = await startTestApp([], { dataDir })
    cleanups.push(async () => handle.close())
    const ws1 = await bindWorkspace(test, repo, 'lab1')
    seedRun(handle, { runId: 'W-0001', workspaceId: ws1, title: '种子', status: 'completed', startedAt: '2026-12-01T00:00:00.000Z', endedAt: '2026-12-01T00:10:00.000Z', stopReason: '交付完成' })
    for (let i = 1; i <= 41; i++) {
      const id = `R-${String(i).padStart(2, '0')}`
      seedRun(handle, {
        runId: id,
        workspaceId: ws1,
        title: i % 2 === 0 ? '实验室预约' : '课程表',
        status: i % 4 === 0 ? 'cancelled' : i % 5 === 0 ? 'failed' : 'completed',
        startedAt: i <= 10 ? '2026-12-21T06:10:00.000Z' : `2026-12-${String(10 + i).padStart(2, '0')}T00:00:00.000Z`,
        endedAt: `2026-12-${String(10 + i).padStart(2, '0')}T01:00:00.000Z`,
      })
    }
    // 默认 20 条 + 游标翻页
    const p1 = await test.get<{ items: RunListItem[]; nextCursor: string | null }>('/api/v1/runs?workspaceId=' + ws1)
    expect(p1.items).toHaveLength(20)
    expect(p1.nextCursor).toBeTruthy()
    const p2 = await test.get<{ items: RunListItem[]; nextCursor: string | null }>(`/api/v1/runs?workspaceId=${ws1}&cursor=${encodeURIComponent(p1.nextCursor!)}`)
    expect(p2.items).toHaveLength(20)
    const p3 = await test.get<{ items: RunListItem[]; nextCursor: string | null }>(`/api/v1/runs?workspaceId=${ws1}&cursor=${encodeURIComponent(p2.nextCursor!)}`)
    expect(p3.items).toHaveLength(2) // 41 + 1 条种子
    expect(p3.nextCursor).toBeNull()
    const ids = [...p1.items, ...p2.items, ...p3.items].map((r) => r.runId)
    expect(new Set(ids).size).toBe(42)
    // 相同时间戳按 runId 倒序稳定
    const sameTime = (await test.get<{ items: RunListItem[] }>(`/api/v1/runs?workspaceId=${ws1}&limit=100`)).items.filter((r) => r.startedAt === '2026-12-21T06:10:00.000Z')
    expect(sameTime.map((r) => r.runId)).toEqual(sameTime.map((r) => r.runId).sort().reverse())
    // 过滤：标题 q、状态、日期（UTC 半开区间）
    expect((await test.get<{ items: RunListItem[] }>('/api/v1/runs?q=实验室&limit=100')).items.every((r) => r.title.includes('实验室'))).toBe(true)
    expect((await test.get<{ items: RunListItem[] }>('/api/v1/runs?q=r-1&limit=100')).items.length).toBeGreaterThan(0)
    expect((await test.get<{ items: RunListItem[] }>('/api/v1/runs?status=failed&limit=100')).items.every((r) => r.status === 'failed')).toBe(true)
    const dated = await test.get<{ items: RunListItem[] }>('/api/v1/runs?startedFrom=2026-12-20T00:00:00.000Z&startedBefore=2026-12-23T00:00:00.000Z&limit=100')
    expect(dated.items.length).toBeGreaterThan(0)
    expect(dated.items.every((r) => r.startedAt >= '2026-12-20T00:00:00.000Z' && r.startedAt < '2026-12-23T00:00:00.000Z')).toBe(true)
    // 游标绑定筛选条件：更换筛选沿用旧游标 → 400
    const filtered = await test.get<{ items: RunListItem[]; nextCursor: string | null }>('/api/v1/runs?status=completed&limit=5')
    const badCursor = await test.request('GET', `/api/v1/runs?status=cancelled&limit=5&cursor=${encodeURIComponent(filtered.nextCursor!)}`)
    expect(badCursor.status).toBe(400)
    expect((badCursor.json as { code: string }).code).toBe('VALIDATION_ERROR')
    // 无结果 → 空列表；清空条件重新查到全部（41 + 1 种子）
    expect((await test.get<{ items: RunListItem[] }>('/api/v1/runs?q=不存在的关键词')).items).toEqual([])
    const all = await test.get<{ items: RunListItem[] }>('/api/v1/runs?limit=100')
    expect(all.items).toHaveLength(42)
    // 不存在的工作区筛选 → 空
    expect((await test.get<{ items: RunListItem[] }>('/api/v1/runs?workspaceId=WS-999')).items).toEqual([])
  })
})

describe('A27：只读回放与版本定位', () => {
  it('v1 与 v2 之间的裁决点回放只显示当时版本与原会议；时间线/节点/产物/变更/任务消息按序号过滤', async () => {
    const repo = await makeTempGitRepo({ files: { 'README.md': '# replay\n' } })
    cleanups.push(async () => removeTempDir(repo))
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-a27-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const { test, handle } = await startTestApp([], { dataDir })
    cleanups.push(async () => handle.close())
    const ws = await bindWorkspace(test, repo, 'replay')
    const store = handle.store
    const runId = 'W-17'
    const reqV1 = validRequirementsMarkdown({ decisions: [], requirements: [{ title: '提交预约申请' }, { title: '管理员审批预约' }, { title: '冲突提示与恢复' }] })
    const reqV2 = validRequirementsMarkdown({ version: 'requirements-v2', changeSummary: '补充超时处理', previousVersion: 'requirements-v1', decisions: [], requirements: [{ title: '提交预约申请' }, { title: '管理员审批预约' }, { title: '冲突提示与恢复' }] })
    const seq: Record<string, number> = {}
    store.tx(() => {
      store.createRun({ id: runId, workspaceId: ws, title: '实验室预约', workspaceLabel: 'replay', idea: '做个预约系统', gotStatus: 'active', phase: 'preflight', config: CONFIG, modelRef: CONFIG.modelRef, maxRounds: 3, startedAt: '2026-12-21T06:10:00.000Z' })
      const ev = (kind: Parameters<typeof store.appendEvent>[1]['kind'], payload: Record<string, unknown>, meta: Record<string, unknown> = {}): number => store.appendEvent(runId, { kind, payload, ...meta }).seq
      seq.created = ev('run.created', { title: '实验室预约', workspaceId: ws, workspaceLabel: 'replay', idea: '做个预约系统', maxRounds: 3, modelRef: CONFIG.modelRef, config: CONFIG })
      seq.baseline = ev('baseline.captured', { fileCount: 1, head: null, dirty: false, worktreeHash: 'h' })
      ev('run.phase', { from: 'preflight', to: 'clarify' })
      ev('run.phase', { from: 'clarify', to: 'propose' })
      ev('run.phase', { from: 'propose', to: 'choose' })
      ev('run.phase', { from: 'choose', to: 'roster' })
      seq.thread = ev('thread.created', { threadId: 'H-1' })
      ev('cycle.started', { threadId: 'H-1', cycleNo: 1 })
      ev('agenda.set', { threadId: 'H-1', cycleNo: 1, topics: [{ topicId: 'TP-1-1', title: '审批并发' }, { topicId: 'TP-1-2', title: '排队策略' }] })
      const order = [{ agentId: 'role-architect', name: '架构师', role: 'discussant' }]
      seq.discNode = ev('node.started', { nodeId: 'N-discussion-TP-1-1-r1', kind: 'discussion', title: '议题 审批并发 · 第 1 轮', attemptId: 'A1', attemptNo: 1, topicId: 'TP-1-1', threadId: 'H-1', roundNo: 1 }, { nodeId: 'N-discussion-TP-1-1-r1', attemptId: 'A1' })
      ev('topic.opened', { threadId: 'H-1', cycleNo: 1, topicId: 'TP-1-1', title: '审批并发', question: '是否允许排队？', agendaIndex: 0, order })
      ev('round.opened', { topicId: 'TP-1-1', threadId: 'H-1', cycleNo: 1, roundNo: 1, order }, { nodeId: 'N-discussion-TP-1-1-r1', attemptId: 'A1' })
      seq.speech = ev('message.completed', { messageId: 'SM-1', sessionId: 'sess-a', agentId: 'role-architect', role: 'discussant', kind: 'speech', visibility: 'public', complete: true, ordinal: 0, contentRef: store.putObject('架构师：建议允许排队。'), preview: '架构师：建议允许排队。', speakerName: '架构师', threadId: 'H-1', topicId: 'TP-1-1', roundNo: 1, seatPosition: 0 }, { nodeId: 'N-discussion-TP-1-1-r1', attemptId: 'A1', agentId: 'role-architect' })
      ev('round.closed', { topicId: 'TP-1-1', roundNo: 1, consensus: [], openIssues: ['是否允许排队'], outcome: 'decision_required' })
      ev('topic.closed', { topicId: 'TP-1-1', outcome: 'decided' })
      ev('run.phase', { from: 'summarize_round', to: 'next_topic' })
      ev('run.phase', { from: 'next_topic', to: 'requirements' })
      seq.artV1 = ev('artifact.published', { artifactId: 'requirements', kind: 'requirements', versionNo: 1, versionId: 'req-v1', versionLabel: 'requirements-v1', hash: 'h1', path: 'docs/requirements.md', publishState: 'published', bodyRef: store.putObject(reqV1), title: '需求规格说明书' })
      ev('run.phase', { from: 'requirements', to: 'review_req' })
      seq.reviewSubmitted = ev('review.submitted', { reviewId: 'REV-R-1', scope: 'requirements', subjectVersion: 'requirements-v1', artifactVersionId: 'req-v1', artifactVersionLabel: 'requirements-v1', issues: [{ issueId: 'Q-1', location: 'REQ-02', title: '超时未定义', impact: '用户无法安排', evidence: 'REQ-02 无超时', suggestion: '补充超时处理', severity: 'medium', origin: 'reviewer' }] })
      seq.reviewInterOpen = ev('interaction.opened', { interactionId: 'INT-1', kind: 'requirement_review', subjectId: 'REV-R-1', subjectVersion: 1, payload: { reviewId: 'REV-R-1', issues: [{ issueId: 'Q-1', location: 'REQ-02', title: '超时未定义', impact: '用户无法安排', evidence: 'REQ-02 无超时', suggestion: '补充超时处理', severity: 'medium', origin: 'reviewer' }], canIgnoreAll: true } })
      ev('interaction.resolved', { interactionId: 'INT-1', kind: 'requirement_review', state: 'resolved', answer: { action: 'resolve', selectedIssueIds: ['Q-1'], additions: [] }, resolvedBy: 'user' })
      // 裁决点：用户处理旧审查意见并转复议（同一事务内 interaction.resolved + review.resolved）
      seq.decisionPoint = ev('review.resolved', { reviewId: 'REV-R-1', scope: 'requirements', action: 'revise', selectedIssueIds: ['Q-1'], additions: [], artifactVersionId: 'req-v1' })
      ev('run.phase', { from: 'review_req', to: 'resolve_req' })
      ev('run.phase', { from: 'resolve_req', to: 'roster' })
      ev('cycle.started', { threadId: 'H-1', cycleNo: 2, issueRefs: ['Q-1'], previousVersion: 'requirements-v1' })
      ev('run.phase', { from: 'roster', to: 'open_topic' })
      ev('run.phase', { from: 'open_topic', to: 'speak' })
      ev('run.phase', { from: 'speak', to: 'summarize_round' })
      ev('run.phase', { from: 'summarize_round', to: 'next_topic' })
      ev('run.phase', { from: 'next_topic', to: 'requirements' })
      seq.artV2 = ev('artifact.published', { artifactId: 'requirements', kind: 'requirements', versionNo: 2, versionId: 'req-v2', versionLabel: 'requirements-v2', hash: 'h2', path: 'docs/requirements.md', publishState: 'published', sourceVersion: 'requirements-v1', parentVersionId: 'req-v1', bodyRef: store.putObject(reqV2), title: '需求规格说明书' })
      ev('run.phase', { from: 'requirements', to: 'review_req' })
      // 执行阶段的任务消息、审批与变更集
      ev('run.phase', { from: 'review_req', to: 'design' })
      ev('run.phase', { from: 'design', to: 'plan' })
      ev('run.phase', { from: 'plan', to: 'execute' })
      const task = { taskId: 'T-03', revision: 1, title: '实现日历组件', objective: '实现日历', requirements: ['REQ-02'], designRefs: ['DES-02'], dependencies: [], ownerAgentId: 'worker-ui', readPaths: [], writePaths: ['src/web/'], handoff: '提供日历组件', acceptanceNotes: '', priority: 50, status: 'planned' as const, nodeId: 'N-task-T-03' }
      seq.plan = ev('task.plan.published', { graphVersion: 1, reason: 'initial', tasks: [task], taskDocVersion: 1, taskDocVersionId: 'tasks-v1' })
      store.upsertTask(runId, { runId, taskId: 'T-03', revision: 1, graphVersion: 1, title: '实现日历组件', objective: '实现日历', requirements: ['REQ-02'], designRefs: ['DES-02'], dependencies: [], ownerAgentId: 'worker-ui', readPaths: [], writePaths: ['src/web/'], handoff: '提供日历组件', acceptanceNotes: '', priority: 50, status: 'planned', stallCount: 0 })
      seq.taskNode = ev('node.started', { nodeId: 'N-task-T-03', kind: 'task', title: '任务 T-03 · 实现日历组件', attemptId: 'TA1', attemptNo: 1, taskId: 'T-03', agentId: 'worker-ui', role: 'executor' }, { nodeId: 'N-task-T-03', attemptId: 'TA1', taskId: 'T-03' })
      store.deliverInbox({ runId, messageId: 'M-1', recipient: 'worker-ui', sender: 'orchestrator', taskId: 'T-03', taskRevision: 1, kind: 'assign', body: '派工 T-03 v1', requiresReply: false, refs: [], inboxSeq: 1 })
      store.deliverInbox({ runId, messageId: 'M-2', recipient: 'worker-ui', sender: 'orchestrator', taskId: 'T-03', taskRevision: 2, kind: 'revise', body: '改派：T-03 需增加候补序号', requiresReply: false, refs: [], inboxSeq: 2 })
      store.deliverInbox({ runId, messageId: 'M-3', recipient: 'orchestrator', sender: 'worker-ui', taskId: 'T-03', taskRevision: 2, kind: 'handoff', body: '交接：日历组件完成', requiresReply: false, refs: [], inboxSeq: 1 })
      seq.assign = ev('task.message', { messageId: 'M-1', taskId: 'T-03', taskRevision: 1, from: 'orchestrator', to: 'worker-ui', kind: 'assign', requiresReply: false, bodyRef: store.putObject('派工 T-03 v1'), bodyPreview: '派工 T-03 v1', inboxSeq: 1 })
      seq.ack = ev('task.acknowledged', { messageId: 'M-1', taskId: 'T-03', taskRevision: 1, agentId: 'worker-ui', understoodScope: ['src/web/'] })
      seq.revise = ev('task.message', { messageId: 'M-2', taskId: 'T-03', taskRevision: 2, from: 'orchestrator', to: 'worker-ui', kind: 'revise', requiresReply: false, bodyRef: store.putObject('改派：T-03 需增加候补序号'), bodyPreview: '改派：T-03 需增加候补序号', inboxSeq: 2 })
      seq.approvalReq = ev('approval.requested', { approvalId: 'AP-1', kind: 'shell', agentId: 'worker-ui', taskId: 'T-03', taskRevision: 2, command: 'echo checked', cwd: '.', purpose: '运行检查', timeoutSec: 30 }, { agentId: 'worker-ui' })
      seq.approvalRes = ev('approval.resolved', { approvalId: 'AP-1', state: 'granted', decision: 'once', actor: 'user' })
      seq.handoff = ev('task.message', { messageId: 'M-3', taskId: 'T-03', taskRevision: 2, from: 'worker-ui', to: 'orchestrator', kind: 'handoff', requiresReply: false, bodyRef: store.putObject('交接：日历组件完成'), bodyPreview: '交接：日历组件完成', inboxSeq: 3 })
      ev('task.handoff', { taskId: 'T-03', taskRevision: 2, agentId: 'worker-ui', changedPaths: ['src/web/calendar.ts'], summary: '日历组件完成' })
      ev('task.changed', { taskId: 'T-03', revision: 2, status: 'done', ownerAgentId: 'worker-ui', nodeId: 'N-task-T-03' })
      const cs1 = { fileId: 'f-cal', path: 'src/web/calendar.ts', changeType: 'added', oldHash: null, newHash: 'nh1', binary: false, truncated: false, source: 'agent', diffRef: store.putObject('+ export const calendar = 1') }
      seq.cs1 = ev('changes.updated', { changeSetId: 'CS-1', versionNo: 1, files: [cs1], counts: { added: 1, modified: 0, deleted: 0, renamed: 0, binary: 0, unconfirmed: 0 }, complete: true, label: '执行后差异', scannedAt: '2026-12-21T06:40:00.000Z', baselineHead: null })
      seq.cs2 = ev('changes.updated', { changeSetId: 'CS-2', versionNo: 2, files: [cs1, { ...cs1, fileId: 'f-fix', path: 'src/web/calendar.fix.ts', diffRef: store.putObject('+ export const fix = 1') }], counts: { added: 2, modified: 0, deleted: 0, renamed: 0, binary: 0, unconfirmed: 0 }, complete: true, label: '修复后差异', scannedAt: '2026-12-21T06:50:00.000Z', baselineHead: null })
      ev('run.status', { from: 'active', to: 'recovering' })
      ev('run.status', { from: 'recovering', to: 'completed' })
      ev('run.completed', { reason: '交付完成' })
      const run = store.getRun(runId)!
      store.updateRun(runId, { status: 'completed', phase: 'deliver', endedAt: '2026-12-21T07:00:00.000Z', finalSeq: run.lastSeq, stopReason: '交付完成', version: run.version + 1 })
    })

    const atDecision = await test.get<RunSnapshot>(`/api/v1/runs/${runId}/history?atSeq=${seq.decisionPoint}`)
    expect(atDecision.readOnly).toBe(true)
    expect(atDecision.asOfSeq).toBe(seq.decisionPoint)
    expect(atDecision.integrity).toBe('complete')
    // 当时只有 v1；v2 与终态不得提前出现
    expect(atDecision.artifacts.requirements.map((v) => v.versionLabel)).toEqual(['requirements-v1'])
    expect(atDecision.status).toBe('active')
    expect(atDecision.endedAt).toBeNull()
    expect(atDecision.reviews.map((r) => `${r.reviewId}:${r.state}`)).toEqual(['REV-R-1:revise'])
    expect(atDecision.interactions.find((i) => i.interactionId === 'INT-1')?.state).toBe('resolved')
    expect(atDecision.interactions.find((i) => i.interactionId === 'INT-1')?.canAnswer).toBe(false)
    // 原会议：cycle 1 且当时只有议题 1；尚未进入 cycle 2
    expect(atDecision.thread?.cycles).toHaveLength(1)
    expect(atDecision.thread!.cycles[0]!.topics.map((t) => t.topicId)).toEqual(['TP-1-1', 'TP-1-2'])
    expect(atDecision.thread!.cycles[0]!.topics[1]!.status).toBe('planned')
    // 终态回放
    const full = await test.get<RunSnapshot>(`/api/v1/runs/${runId}/history`)
    expect(full.status).toBe('completed')
    expect(full.artifacts.requirements.map((v) => v.versionLabel)).toEqual(['requirements-v1', 'requirements-v2'])
    expect(full.thread?.cycles).toHaveLength(2)
    expect(full.changes.map((c) => c.changeSetId)).toEqual(['CS-1', 'CS-2'])
    // 按事件回看改派、审批与审查对应版本（时间线过滤 + 序号定位）
    const tlAll = await test.get<TimelineResponse>(`/api/v1/runs/${runId}/history/timeline?limit=100`)
    expect(tlAll.items.every((e) => e.seq > 0)).toBe(true)
    const tlTaskMessages = await test.get<TimelineResponse>(`/api/v1/runs/${runId}/history/timeline?kind=task.message&limit=100`)
    expect(tlTaskMessages.items.map((e) => (e.payload as { messageId: string }).messageId)).toEqual(['M-1', 'M-2', 'M-3'])
    expect(tlTaskMessages.items.find((e) => e.seq === seq.revise)?.summary).toContain('改派')
    const tlApproval = await test.get<TimelineResponse>(`/api/v1/runs/${runId}/history/timeline?kind=approval&limit=100`)
    expect(tlApproval.items.map((e) => e.kind)).toEqual(['approval.requested', 'approval.resolved'])
    // 时间线分页：throughSeq 截断
    const tlBeforeFix = await test.get<TimelineResponse>(`/api/v1/runs/${runId}/history/timeline?throughSeq=${seq.ack}&limit=100`)
    expect(tlBeforeFix.items.every((e) => e.seq <= seq.ack)).toBe(true)
    expect(tlBeforeFix.items.some((e) => e.kind === 'task.message' && (e.payload as { messageId: string }).messageId === 'M-2')).toBe(false)
    // 节点详情按 atSeq：讨论节点在发言前没有消息，发言后有公开消息
    const beforeSpeech = await test.get<{ messages: Array<{ content: string }> }>(`/api/v1/runs/${runId}/nodes/N-discussion-TP-1-1-r1?atSeq=${seq.speech - 1}`)
    expect(beforeSpeech.messages).toEqual([])
    const afterSpeech = await test.get<{ messages: Array<{ content: string; speakerName?: string }>; readOnly: boolean }>(`/api/v1/runs/${runId}/nodes/N-discussion-TP-1-1-r1?atSeq=${seq.speech}`)
    expect(afterSpeech.messages.map((m) => m.speakerName)).toEqual(['架构师'])
    expect(afterSpeech.messages[0]!.content).toContain('建议允许排队')
    expect(afterSpeech.readOnly).toBe(true)
    // 任务节点按 atSeq：审批请求与处置在各自序号之后才出现（任务往来信件经 /tasks/:t/messages 按 atSeq 查询）
    const taskBefore = await test.get<{ approvals: ApprovalView[] }>(`/api/v1/runs/${runId}/nodes/N-task-T-03?atSeq=${seq.approvalReq - 1}`)
    expect(taskBefore.approvals).toEqual([])
    const taskAfter = await test.get<{ approvals: ApprovalView[]; node: { taskId?: string } }>(`/api/v1/runs/${runId}/nodes/N-task-T-03?atSeq=${seq.approvalRes}`)
    expect(taskAfter.node.taskId).toBe('T-03')
    expect(taskAfter.approvals.map((a) => `${a.approvalId}:${a.state}`)).toEqual(['AP-1:granted'])
    // 任务消息接口按 atSeq 过滤
    const msgsEarly = await test.get<{ items: Array<{ messageId: string }> }>(`/api/v1/runs/${runId}/tasks/T-03/messages?atSeq=${seq.ack}`)
    expect(msgsEarly.items.map((m) => m.messageId)).toEqual(['M-1'])
    const msgsLate = await test.get<{ items: Array<{ messageId: string }> }>(`/api/v1/runs/${runId}/tasks/T-03/messages?atSeq=${seq.handoff}`)
    expect(msgsLate.items.map((m) => m.messageId)).toEqual(['M-1', 'M-2', 'M-3'])
    // 产物按 atSeq 读取不可变正文：v1/v2 互不覆盖
    const artV1 = await test.get<{ version: ArtifactVersionView; content: string }>(`/api/v1/runs/${runId}/artifacts/requirements/versions/requirements-v1?atSeq=${seq.decisionPoint}`)
    expect(artV1.content).toContain('requirements-v1')
    expect(artV1.content).not.toContain('requirements-v2')
    const artV2 = await test.get<{ version: ArtifactVersionView; content: string }>(`/api/v1/runs/${runId}/artifacts/requirements/versions/req-v2?atSeq=${seq.artV2 + 1}`)
    expect(artV2.content).toContain('requirements-v2')
    // 越界序号 422；不存在/未发布 404
    expect((await test.request('GET', `/api/v1/runs/${runId}/history?atSeq=${seq.created + 9999}`)).status).toBe(422)
    expect((await test.request('GET', `/api/v1/runs/${runId}/artifacts/requirements/versions/requirements-v2?atSeq=${seq.decisionPoint}`)).status).toBe(404)
    // 变更集版本定位与差异：CS-1 只有日历；CS-2 有修复文件
    const cs1 = await test.get<{ changeSet: ChangeSetView }>(`/api/v1/runs/${runId}/changes/CS-1?atSeq=${seq.cs1}`)
    expect(cs1.changeSet.files.map((f) => f.path)).toEqual(['src/web/calendar.ts'])
    expect((await test.request('GET', `/api/v1/runs/${runId}/changes/CS-2?atSeq=${seq.cs1}`)).status).toBe(404)
    const cs2 = await test.get<{ changeSet: ChangeSetView; file: { path: string; diff?: string } }>(`/api/v1/runs/${runId}/changes/CS-2?fileId=f-fix&atSeq=${seq.cs2}`)
    expect(cs2.file.path).toBe('src/web/calendar.fix.ts')
    expect(cs2.file.diff).toContain('export const fix = 1')
    // 回放不产生模型调用、outbox、工具调用、审批或命令（只读）
    const before = { outbox: handle.store.listOutbox(runId).length, tools: handle.store.listToolCallsByRun(runId).length, commands: handle.store.listCommands(runId).length }
    await test.get(`/api/v1/runs/${runId}/history?atSeq=${seq.decisionPoint}`)
    await test.get(`/api/v1/runs/${runId}/history/timeline?limit=100`)
    await test.get(`/api/v1/runs/${runId}/nodes/N-task-T-03?atSeq=${seq.handoff}`)
    await test.get(`/api/v1/runs/${runId}/changes/CS-2?atSeq=${seq.cs2}`)
    expect({ outbox: handle.store.listOutbox(runId).length, tools: handle.store.listToolCallsByRun(runId).length, commands: handle.store.listCommands(runId).length }).toEqual(before)
  })
})

describe('A28：工作区移走、轮转日志后的历史与缺失对象', () => {
  it('解绑并移走项目、清空日志后仍能回放产物与差异；缺失对象给出原因；不触发任何执行', async () => {
    const repo = await makeTempGitRepo({ files: { 'README.md': '# move me\n' } })
    cleanups.push(async () => removeTempDir(repo))
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-a28-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const { test, handle, fake } = await startTestApp([], { dataDir })
    cleanups.push(async () => handle.close())
    const ws = await bindWorkspace(test, repo, 'movable')
    const store = handle.store
    const reqMd = validRequirementsMarkdown({ decisions: [], requirements: [{ title: '提交预约申请' }, { title: '管理员审批预约' }, { title: '冲突提示与恢复' }] })
    store.tx(() => {
      store.createRun({ id: 'W-20', workspaceId: ws, title: '会被移走的项目', workspaceLabel: 'movable', idea: '做个预约系统', gotStatus: 'active', phase: 'preflight', config: CONFIG, modelRef: CONFIG.modelRef, maxRounds: 3, startedAt: '2026-12-21T06:10:00.000Z' })
      store.appendEvent('W-20', { kind: 'run.created', payload: { title: '会被移走的项目', workspaceId: ws, workspaceLabel: 'movable', idea: '做个预约系统', maxRounds: 3, modelRef: CONFIG.modelRef, config: CONFIG } })
      store.appendEvent('W-20', { kind: 'run.phase', payload: { from: 'preflight', to: 'clarify' } })
      store.appendEvent('W-20', { kind: 'run.phase', payload: { from: 'clarify', to: 'propose' } })
      store.appendEvent('W-20', { kind: 'run.phase', payload: { from: 'propose', to: 'choose' } })
      store.appendEvent('W-20', { kind: 'run.phase', payload: { from: 'choose', to: 'roster' } })
      store.appendEvent('W-20', { kind: 'run.phase', payload: { from: 'roster', to: 'open_topic' } })
      store.appendEvent('W-20', { kind: 'run.phase', payload: { from: 'open_topic', to: 'speak' } })
      store.appendEvent('W-20', { kind: 'run.phase', payload: { from: 'speak', to: 'summarize_round' } })
      store.appendEvent('W-20', { kind: 'run.phase', payload: { from: 'summarize_round', to: 'next_topic' } })
      store.appendEvent('W-20', { kind: 'run.phase', payload: { from: 'next_topic', to: 'requirements' } })
      store.appendEvent('W-20', { kind: 'artifact.published', payload: { artifactId: 'requirements', kind: 'requirements', versionNo: 1, versionId: 'req-v1', versionLabel: 'requirements-v1', hash: 'h1', path: 'docs/requirements.md', publishState: 'published', bodyRef: store.putObject(reqMd), title: '需求规格说明书' } })
      store.appendEvent('W-20', { kind: 'run.phase', payload: { from: 'requirements', to: 'review_req' } })
      store.appendEvent('W-20', { kind: 'run.phase', payload: { from: 'review_req', to: 'design' } })
      store.appendEvent('W-20', { kind: 'run.phase', payload: { from: 'design', to: 'plan' } })
      store.appendEvent('W-20', { kind: 'run.phase', payload: { from: 'plan', to: 'execute' } })
      const cs = { fileId: 'f1', path: 'src/app.ts', changeType: 'added', oldHash: null, newHash: 'nh1', binary: false, truncated: false, source: 'agent', diffRef: store.putObject('+ export const app = 1') }
      store.appendEvent('W-20', { kind: 'changes.updated', payload: { changeSetId: 'CS-1', versionNo: 1, files: [cs], counts: { added: 1, modified: 0, deleted: 0, renamed: 0, binary: 0, unconfirmed: 0 }, complete: true, label: '执行后差异', scannedAt: '2026-12-21T06:40:00.000Z', baselineHead: null } })
      store.appendEvent('W-20', { kind: 'run.status', payload: { from: 'active', to: 'completed' } })
      store.appendEvent('W-20', { kind: 'run.completed', payload: { reason: '交付完成' } })
      const run = store.getRun('W-20')!
      store.updateRun('W-20', { status: 'completed', phase: 'deliver', endedAt: '2026-12-21T06:50:00.000Z', finalSeq: run.lastSeq, stopReason: '交付完成', version: run.version + 1 })
    })
    const requestsBefore = fake.requests.length
    const storeBefore = { outbox: store.listOutbox('W-20').length, tools: store.listToolCallsByRun('W-20').length, commands: store.listCommands('W-20').length }
    // 解绑工作区并移走项目目录；轮转（清空）诊断日志
    const unbind = await test.post<{ workspace: { unboundAt?: string } }>(`/api/v1/workspaces/${ws}/unbind`, {})
    expect(unbind.json.workspace.unboundAt).toBeTruthy()
    const moved = `${repo}-moved`
    renameSync(repo, moved)
    cleanups.push(async () => {
      if (existsSync(moved)) await removeTempDir(moved)
    })
    for (const f of readdirSync(join(dataDir, 'logs'))) rmSync(join(dataDir, 'logs', f), { force: true })
    // 工作区列表不再显示已解绑项，但历史可查
    expect((await test.get<{ items: Array<{ workspaceId: string }> }>('/api/v1/workspaces')).items.some((w) => w.workspaceId === ws)).toBe(false)
    const hist = await test.get<RunSnapshot>('/api/v1/runs/W-20/history')
    expect(hist.readOnly).toBe(true)
    expect(hist.workspaceId).toBe(ws)
    expect(hist.workspaceLabel).toBe('movable')
    expect(hist.status).toBe('completed')
    const art = await test.get<{ version: ArtifactVersionView; content: string }>('/api/v1/runs/W-20/artifacts/requirements/versions/requirements-v1')
    expect(art.content).toContain('REQ-01')
    const diff = await test.get<{ file: { path: string; diff?: string } }>('/api/v1/runs/W-20/changes/CS-1?fileId=f1')
    expect(diff.file.diff).toContain('export const app = 1')
    // 缺失对象：删除产物正文对象 → 404 给出原因；历史快照仍可读、显示缺失
    const artEvent = store.getAllEvents('W-20').find((e) => e.kind === 'artifact.published')!
    const bodyRef = String(artEvent.payload.bodyRef)
    rmSync(join(dataDir, 'objects', bodyRef.slice(0, 2), bodyRef), { force: true })
    const missing = await test.request('GET', '/api/v1/runs/W-20/artifacts/requirements/versions/requirements-v1')
    expect(missing.status).toBe(404)
    expect((missing.json as { message: string }).message).toContain('正文对象缺失')
    const histStill = await test.get<RunSnapshot>('/api/v1/runs/W-20/history')
    expect(histStill.artifacts.requirements).toHaveLength(1)
    // 只读回放不产生模型调用、新 outbox、工具调用或命令
    expect(fake.requests.length).toBe(requestsBefore)
    expect({ outbox: store.listOutbox('W-20').length, tools: store.listToolCallsByRun('W-20').length, commands: store.listCommands('W-20').length }).toEqual(storeBefore)
    // 已解绑工作区的旧路径无法再发起写操作（历史记录不能用来执行）
    const newRun = await test.request('POST', '/api/v1/runs', { workspaceId: ws, idea: '旧路径重开' })
    expect(newRun.status).toBe(404)
  })
})

describe('A29：活动运行待批时切到历史记录，旧页面不能消费请求，返回后原请求仍有效', () => {
  it('历史页只读：旧记录的表单/审批/恢复均被拒绝；活动运行的待批审批在查阅历史后仍可批准一次并完成交付', async () => {
    const repo = await makeTempGitRepo({ files: { 'README.md': '# a29\n' } })
    cleanups.push(async () => removeTempDir(repo))
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-a29-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const steps = singleTaskShellSteps({
      command: 'echo a29 >> a29.log',
      purpose: '交付 A29 验证命令',
      afterWrite: { path: 'src/a29.ts', content: 'export const a29 = 1\n' },
      reviewSubject: 'CS-2',
      writePaths: ['src/', 'a29.log'],
    })
    const { test, handle, fake } = await startTestApp(steps, { dataDir })
    cleanups.push(async () => handle.close())
    const ws = await bindWorkspace(test, repo, 'activews')
    // 旧记录：一条已取消运行，含已取消表单与失效审批（用于验证旧页面不能审批/恢复/重发工具）
    seedRun(handle, { runId: 'W-OLD', workspaceId: ws, title: '旧运行', status: 'cancelled', stopReason: '用户取消', startedAt: '2026-12-19T08:00:00.000Z', endedAt: '2026-12-19T08:10:00.000Z' })
    handle.store.tx(() => {
      const openEv = handle.store.appendEvent('W-OLD', { kind: 'interaction.opened', payload: { interactionId: 'INT-OLD', kind: 'proposal', subjectId: 'proposal-batch-1', subjectVersion: 1, payload: { batchNo: 1, items: [{ proposalId: 'A', title: '旧方案' }] } } })
      handle.store.openInteraction({ interactionId: 'INT-OLD', runId: 'W-OLD', kind: 'proposal', subjectId: 'proposal-batch-1', subjectVersion: 1, payload: { batchNo: 1, items: [{ proposalId: 'A', title: '旧方案' }] }, openedSeq: openEv.seq })
      handle.store.resolveInteraction('W-OLD', 'INT-OLD', { state: 'cancelled' })
      handle.store.appendEvent('W-OLD', { kind: 'interaction.resolved', payload: { interactionId: 'INT-OLD', kind: 'proposal', state: 'cancelled', resolvedBy: 'system', reason: '运行已取消' } })
      handle.store.appendEvent('W-OLD', { kind: 'approval.requested', payload: { approvalId: 'AP-OLD', kind: 'shell', agentId: 'worker-old', command: 'echo old', cwd: '.', purpose: '旧命令', timeoutSec: 30 } })
      handle.store.appendEvent('W-OLD', { kind: 'approval.resolved', payload: { approvalId: 'AP-OLD', state: 'stale', actor: 'system', reason: '运行已取消，授权失效' } })
    })
    handle.store.insertApproval({ id: 'ap-old', runId: 'W-OLD', workspaceId: ws, approvalId: 'AP-OLD', kind: 'shell', agentId: 'worker-old', command: 'echo old', cwd: '.', purpose: '旧命令', timeoutSec: 30, fingerprint: 'fp', state: 'stale' })

    // 活动运行：推进到 shell 审批待批
    const runId = await createRun(test, ws, '做个设备预约系统')
    const driven = await driveToShellApproval(test, runId, answer)
    expect(driven.snap.status).toBe('waiting')
    expect(driven.snap.approvals.filter((a) => a.state === 'pending')).toHaveLength(1)
    const activeApprovalId = driven.approvalId
    const activeSnapshotBefore = await test.snapshot(runId)
    const outboxBefore = handle.store.listOutbox(runId).length
    const requestsBefore = fake.requests.length

    // 切换到历史：打开旧记录（只读）并浏览时间线/节点
    const oldHist = await test.get<RunSnapshot>('/api/v1/runs/W-OLD/history')
    expect(oldHist.readOnly).toBe(true)
    expect(oldHist.status).toBe('cancelled')
    expect(oldHist.interactions.every((i) => i.canAnswer === false)).toBe(true)
    expect(oldHist.approvals.every((a) => a.state !== 'pending')).toBe(true)
    const oldTimeline = await test.get<TimelineResponse>('/api/v1/runs/W-OLD/history/timeline?limit=100')
    expect(oldTimeline.items.length).toBeGreaterThan(0)
    // 旧页面尝试消费旧请求：全部被拒
    const oldAnswer = await test.request('POST', '/api/v1/runs/W-OLD/interactions/INT-OLD/answers', { kind: 'proposal', expectedVersion: 1, payload: { action: 'select', proposalId: 'A' } })
    expect(oldAnswer.status).toBe(409)
    expect((oldAnswer.json as { code: string }).code).toBe('STALE_INTERACTION')
    const oldApprove = await test.request('POST', '/api/v1/approvals/AP-OLD/decisions', { decision: 'once' })
    expect(oldApprove.status).toBe(409)
    const oldResume = await test.request('POST', '/api/v1/runs/W-OLD/resume', { expectedVersion: oldHist.version, reason: '尝试恢复旧记录' })
    expect(oldResume.status).toBe(409)
    const oldCancel = await test.request('POST', '/api/v1/runs/W-OLD/cancel', { expectedVersion: oldHist.version })
    expect(oldCancel.status).toBe(409)
    const oldPause = await test.request('POST', '/api/v1/runs/W-OLD/pause', { expectedVersion: oldHist.version })
    expect(oldPause.status).toBe(409)
    // 查阅历史不影响活动运行：待办仍在、原请求仍有效、未触发模型/outbox
    expect(fake.requests.length).toBe(requestsBefore)
    expect(handle.store.listOutbox(runId).length).toBe(outboxBefore)
    const activeNow = await test.snapshot(runId)
    expect(activeNow.status).toBe('waiting')
    expect(activeNow.approvals.filter((a) => a.state === 'pending').map((a) => a.approvalId)).toEqual([activeApprovalId])
    const pendingGlobal = await test.get<{ items: ApprovalView[] }>('/api/v1/approvals?state=pending')
    expect(pendingGlobal.items.map((a) => a.approvalId)).toEqual([activeApprovalId])
    expect(pendingGlobal.items[0]!.runId).toBe(runId)
    // 返回活动运行：批准原请求 → 命令执行 → 交付完成
    const approved = await test.post<{ approval: ApprovalView; affectedApprovalIds: string[] }>(`/api/v1/approvals/${activeApprovalId}/decisions`, { decision: 'once' })
    expect(approved.status).toBe(200)
    expect(approved.json.approval.state).toBe('granted')
    const done = await test.waitFor(runId, (s) => s.status === 'completed' || s.status === 'paused', { label: 'active run complete', timeoutMs: 12000 })
    if (done.status !== 'completed') {
      const tl = await test.get<{ items: Array<{ seq: number; summary: string }> }>(`/api/v1/runs/${runId}/history/timeline?afterSeq=${Math.max(0, done.lastSeq - 15)}&limit=100`)
      console.error('TIMELINE29:', tl.items.map((i) => `${i.seq} ${i.summary}`).join('\n'))
    }
    expect(done.status).toBe('completed')
    expect(readdirSync(repo).length).toBeGreaterThan(0)
    expect(existsSync(join(repo, 'a29.log'))).toBe(true)
    expect(existsSync(join(repo, 'src/a29.ts'))).toBe(true)
    expect(done.deliveries).toHaveLength(1)
  })
})
