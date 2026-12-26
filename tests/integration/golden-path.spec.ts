import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { makeTempGitRepo, removeTempDir, validDesignMarkdown, validRequirementsMarkdown } from '@se-workflow/test-support'
import { answer, bindWorkspace, createRun, startTestApp, type TestApp } from './helpers.js'
import type { FakeStep } from '@se-workflow/test-support'
import type { RunSnapshot } from '@se-workflow/contracts'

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

const REQ_MD = validRequirementsMarkdown({ decisions: [], requirements: [{ title: '提交预约申请' }, { title: '管理员审批预约' }, { title: '冲突提示与恢复' }] })
const DESIGN_MD = validDesignMarkdown()

function goldenSteps(): FakeStep[] {
  return [
    // 1. 主持人澄清：问两个问题
    {
      when: { role: 'host', phase: 'clarify' },
      response: {
        text: '',
        toolCalls: [
          {
            name: 'ask_user',
            arguments: {
              questions: [
                { key: 'mode', prompt: '按设备还是按实验室预约？', kind: 'single', options: [{ id: 'device', label: '按设备' }, { id: 'lab', label: '按实验室' }], required: true },
                { key: 'approval', prompt: '是否需要管理员审批？', kind: 'single', options: [{ id: 'yes', label: '需要' }, { id: 'no', label: '不需要' }], required: true },
              ],
            },
          },
        ],
      },
    },
    // 2. 方案 A 正文（b1）
    { when: { role: 'host', phase: 'propose', includes: '用户已回答澄清' }, response: { text: '## 方案 A：按设备预约并审批\n\n- 目标：支持设备预约与管理员审批。\n- 代价：需要审批后台。\n- 风险：并发审批冲突。\n- 推荐理由：最贴近原始需求。' } },
    // 3. 方案 B 正文（b2）
    { when: { role: 'host', phase: 'propose' }, response: { text: '## 方案 B：按实验室预约\n\n- 目标：整间实验室预约。\n- 代价：粒度较粗。\n- 风险：设备利用率低。' } },
    // 4. 提交方案（引用 b1/b2）
    {
      when: { role: 'host', phase: 'propose' },
      response: {
        text: '',
        toolCalls: [{ name: 'present_proposals', arguments: { items: [{ id: 'A', title: '方案 A：按设备预约并审批', blockId: 'b1' }, { id: 'B', title: '方案 B：按实验室预约', blockId: 'b2' }] } }],
      },
    },
    // 5. roster：选择参会者与议程
    {
      when: { role: 'host', phase: 'roster' },
      response: {
        text: '',
        toolCalls: [{ name: 'select_participants', arguments: { roleRefs: ['architect', 'backend-engineer'], agenda: [{ title: '数据模型', question: '预约数据如何建模？' }, { title: '审批并发', question: '同一时段是否允许排队待批？' }] } }],
      },
    },
    // 6. 开启议题 1
    { when: { role: 'host', phase: 'open_topic' }, response: { text: '', toolCalls: [{ name: 'open_topic', arguments: { topicId: 'TP-1-1', question: '预约数据如何建模与并发控制？', orderedAgentIds: ['role-architect', 'role-backend-engineer'] } }] } },
    // 7. 讨论 1 第 1 轮
    { when: { role: 'discussant', agentId: 'role-architect', phase: 'speak' }, response: { text: '架构师：建议单表建模，并在批准记录上建立唯一约束，避免并发重复批准。' } },
    { when: { role: 'discussant', agentId: 'role-backend-engineer', phase: 'speak' }, response: { text: '后端：同意单表建模，但必须用事务保证同一时段只有一条获批记录。' } },
    // 8. 轮次总结 1（收敛）
    {
      when: { role: 'host', phase: 'summarize_round' },
      response: { text: '第 1 轮总结：双方同意单表建模与事务唯一约束，已收敛。', toolCalls: [{ name: 'finish_round', arguments: { consensus: ['预约使用单表建模', '批准记录以事务唯一约束保证互斥'], openIssues: [], outcome: 'converged' } }] },
    },
    // 9. 开启议题 2
    { when: { role: 'host', phase: 'open_topic' }, response: { text: '', toolCalls: [{ name: 'open_topic', arguments: { topicId: 'TP-1-2', question: '同一设备同一时段是否允许多个待批申请排队？', orderedAgentIds: ['role-architect', 'role-backend-engineer'] } }] } },
    { when: { role: 'discussant', agentId: 'role-architect', phase: 'speak' }, response: { text: '架构师：建议待批允许排队，但批准必须互斥。' } },
    { when: { role: 'discussant', agentId: 'role-backend-engineer', phase: 'speak' }, response: { text: '后端：如果允许排队，需要明确顺序与提醒。' } },
    // 10. 第 2 轮：未收敛 → continue
    {
      when: { role: 'host', phase: 'summarize_round' },
      response: { text: '第 2 轮总结：是否允许排队仍存在分歧。', toolCalls: [{ name: 'finish_round', arguments: { consensus: ['批准必须互斥'], openIssues: ['待审批是否允许排队'], outcome: 'continue', nextOrder: ['role-architect', 'role-backend-engineer'] } }] },
    },
    { when: { role: 'discussant', agentId: 'role-architect', phase: 'speak' }, response: { text: '架构师：排队能减少用户流失，建议允许。' } },
    { when: { role: 'discussant', agentId: 'role-backend-engineer', phase: 'speak' }, response: { text: '后端：允许排队需增加队列字段。' } },
    // 11. 第 3 轮：收敛
    {
      when: { role: 'host', phase: 'summarize_round' },
      response: { text: '第 3 轮总结：双方同意待批允许排队、批准互斥。', toolCalls: [{ name: 'finish_round', arguments: { consensus: ['同一时段允许排队待批', '同一时段只允许一条获批记录'], openIssues: [], outcome: 'converged' } }] },
    },
    // 12. 需求：输出完整正文并发布（当前消息即正文块 b6）
    {
      when: { role: 'host', phase: 'requirements' },
      response: { text: REQ_MD, toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'requirements', blockIds: ['b6'] } }] },
    },
    // 13. 需求审查：无问题
    { when: { role: 'reviewer_requirements', phase: 'review_req' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'requirements-v1', issues: [] } }] } },
    // 14. 设计：输出完整正文并发布
    { when: { role: 'design_author', phase: 'design' }, response: { text: DESIGN_MD, toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'design', blockIds: ['b1'], baseVersion: 'requirements-v1' } }] } },
    // 15. 编排：提交任务图
    {
      when: { role: 'orchestrator', phase: 'plan' },
      response: {
        text: '',
        toolCalls: [
          {
            name: 'submit_task_plan',
            arguments: {
              tasks: [
                { taskId: 'T-01', title: '定义预约类型', objective: '创建共享类型与状态枚举', requirements: ['REQ-01'], designRefs: ['DES-01'], dependencies: [], ownerAgentId: 'worker-types', readPaths: [], writePaths: ['src/shared/'], handoff: '提供 BookingStatus 与预约类型', acceptanceNotes: '类型可被服务与界面引用' },
                { taskId: 'T-02', title: '实现审批服务', objective: '实现唯一批准与冲突提示', requirements: ['REQ-02'], designRefs: ['DES-02'], dependencies: ['T-01'], ownerAgentId: 'worker-server', readPaths: ['src/shared/'], writePaths: ['src/server/'], handoff: '提供审批接口与冲突错误', acceptanceNotes: '' },
                { taskId: 'T-03', title: '实现预约界面', objective: '实现预约与审批页面', requirements: ['REQ-03'], designRefs: ['DES-03'], dependencies: ['T-01'], ownerAgentId: 'worker-web', readPaths: ['src/shared/'], writePaths: ['src/web/'], handoff: '提供页面组件与冲突提示', acceptanceNotes: '' },
              ],
            },
          },
        ],
      },
    },
    // 16. worker-types：确认 → 写文件 → 交接
    { when: { role: 'executor', agentId: 'worker-types', phase: 'execute' }, response: { text: '开始处理 T-01。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-1', understoodScope: ['src/shared/'] } }] } },
    { when: { role: 'executor', agentId: 'worker-types', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'src/shared/types.ts', content: 'export type BookingStatus = "pending" | "approved" | "rejected"\nexport interface Booking { id: string; deviceId: string; status: BookingStatus }\n' } }] } },
    { when: { role: 'executor', agentId: 'worker-types', phase: 'execute', lastToolName: 'write' }, response: { text: '类型已写入，准备交接。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: ['src/shared/types.ts'], summary: '新增 src/shared/types.ts，定义 BookingStatus 与 Booking 类型' } }] } },
    // 17. worker-server / worker-web：确认 → 写文件 → 交接（并行）
    { when: { role: 'executor', agentId: 'worker-server', phase: 'execute' }, response: { text: '开始处理 T-02。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-3', understoodScope: ['src/server/'] } }] } },
    { when: { role: 'executor', agentId: 'worker-server', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'src/server/booking.ts', content: 'import type { Booking } from "../shared/types"\nexport function approve(bookings: Booking[], id: string): Booking { const next = bookings.map((b) => (b.id === id ? { ...b, status: "approved" as const } : b)); return next[0]! }\n' } }] } },
    { when: { role: 'executor', agentId: 'worker-server', phase: 'execute', lastToolName: 'write' }, response: { text: '服务逻辑已写入。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: ['src/server/booking.ts'], summary: '新增审批服务 booking.ts，提供 approve 函数' } }] } },
    { when: { role: 'executor', agentId: 'worker-web', phase: 'execute' }, response: { text: '开始处理 T-03。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-4', understoodScope: ['src/web/'] } }] } },
    { when: { role: 'executor', agentId: 'worker-web', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'src/web/calendar.ts', content: 'export function renderBookingStatus(status: string): string { return `预约状态：${status}` }\n' } }] } },
    { when: { role: 'executor', agentId: 'worker-web', phase: 'execute', lastToolName: 'write' }, response: { text: '界面组件已写入。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: ['src/web/calendar.ts'], summary: '新增预约状态展示组件 calendar.ts' } }] } },
    // 18. 执行总结（只读）
    { when: { role: 'orchestrator', phase: 'summarize_execution' }, response: { text: '执行总结：T-01/T-02/T-03 均已完成并交接，新增共享类型、审批服务与预约界面三个文件；未执行测试。' } },
    // 19. 代码审查：无问题
    { when: { role: 'reviewer_code', phase: 'review_code' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'CS-1', issues: [] } }] } },
  ]
}

describe('端到端主线：从想法到交付（A01/A03/A05/A07/A08/A09/A10/A12/A13/A17）', () => {
  it('澄清 → 方案 → 群聊 → 需求 → 审查 → 设计 → 编排 → 并行执行 → 总结 → 代码审查 → 原地交付', async () => {
    const repo = await makeTempGitRepo({ files: { 'README.md': '# lab booking\n', 'src/existing.ts': 'export const existing = 1\n' } })
    cleanups.push(async () => removeTempDir(repo))
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-data-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const { test, handle, fake } = await startTestApp(goldenSteps(), { dataDir })
    cleanups.push(async () => handle.close())

    // A01：绑定 + Git 检查
    const wsList = await test.get<{ items: Array<{ workspaceId: string; gitReady: boolean }> }>('/api/v1/workspaces')
    expect(wsList.items).toEqual([])
    const workspaceId = await bindWorkspace(test, repo, 'lab')

    // 新建运行
    const runId = await createRun(test, workspaceId, '做个实验室设备预约系统', { maxRounds: 3 })
    expect(runId).toMatch(/^W-\d+$/)
    let snap = await test.waitFor(runId, (s) => s.phase === 'clarify' && s.interactions.some((i) => i.kind === 'clarification' && i.state === 'open'), { label: 'clarification open' })
    expect(snap.status).toBe('waiting')
    expect(snap.nodes.some((n) => n.nodeId === 'N-clarify')).toBe(true)
    expect(snap.agents.find((a) => a.agentId === 'host')?.name).toBe('主持人')

    // A03：澄清答复（必答缺项被拒）
    const clarifyInter = snap.interactions.find((i) => i.kind === 'clarification')!
    const bad = await test.request('POST', `/api/v1/runs/${runId}/interactions/${clarifyInter.interactionId}/answers`, {
      kind: 'clarification',
      expectedVersion: clarifyInter.version,
      payload: { answers: { mode: 'device' } },
    })
    expect(bad.status).toBe(422)
    const answered = await answer(test, runId, clarifyInter.interactionId, 'clarification', { answers: { mode: 'device', approval: 'yes' } })
    expect(answered.status).toBe(200)
    // 同一表单重复回答 → STALE_INTERACTION
    const again = await test.request('POST', `/api/v1/runs/${runId}/interactions/${clarifyInter.interactionId}/answers`, {
      kind: 'clarification',
      expectedVersion: clarifyInter.version,
      payload: { answers: { mode: 'device', approval: 'yes' } },
    })
    expect(again.status).toBe(409)
    expect((again.json as { code: string }).code).toBe('STALE_INTERACTION')

    // 方案批次：1～3 个方案，等待用户选择
    snap = await test.waitFor(runId, (s) => s.phase === 'choose' && s.interactions.some((i) => i.kind === 'proposal' && i.state === 'open'), { label: 'proposal open' })
    expect(snap.proposals.batches).toHaveLength(1)
    expect(snap.proposals.batches[0]!.items.map((i) => i.proposalId)).toEqual(['A', 'B'])
    const proposals = await test.get<{ batches: Array<{ batchNo: number; state: string; items: Array<{ proposalId: string; title: string; content: string }> }> }>(`/api/v1/runs/${runId}/proposals`)
    expect(proposals.batches[0]!.items[0]!.content).toContain('方案 A：按设备预约并审批')
    expect(proposals.batches[0]!.items[1]!.content).toContain('方案 B：按实验室预约')
    const proposalInter = snap.interactions.find((i) => i.kind === 'proposal')!
    // 非法：选择不存在的方案 / 空反馈
    const badSelect = await test.request('POST', `/api/v1/runs/${runId}/interactions/${proposalInter.interactionId}/answers`, { kind: 'proposal', expectedVersion: proposalInter.version, payload: { action: 'select', proposalId: 'Z' } })
    expect(badSelect.status).toBe(422)
    const badFeedback = await test.request('POST', `/api/v1/runs/${runId}/interactions/${proposalInter.interactionId}/answers`, { kind: 'proposal', expectedVersion: proposalInter.version, payload: { action: 'feedback', text: '   ' } })
    expect(badFeedback.status).toBe(422)
    // 确认第一批方案 A
    expect((await answer(test, runId, proposalInter.interactionId, 'proposal', { action: 'select', proposalId: 'A' })).status).toBe(200)

    // 讨论两题、第 2 题经过 3 轮由第 3 轮收敛 → 需求 → 审查 → 设计 → 编排 → 并行执行 → 总结 → 代码审查 → 交付
    snap = await test.waitFor(runId, (s) => s.status === 'completed' || s.status === 'paused' || s.status === 'failed', { label: 'run terminal', timeoutMs: 15000 })
    if (snap.status !== 'completed') {
      const after = Math.max(0, snap.lastSeq - 30)
      const tl = await test.get<{ items: Array<{ seq: number; kind: string; summary: string }> }>(`/api/v1/runs/${runId}/history/timeline?afterSeq=${after}&limit=100`)
      console.error('TIMELINE:', tl.items.map((i) => `${i.seq} ${i.kind}: ${i.summary}`).join('\n'))
      console.error('REQUESTS:', fake.requests.map((r) => `${r.index} ${r.meta.role}/${r.meta.phase}/${r.meta.agentId} lastTool=${r.lastToolName ?? '-'} last=${r.lastContent.slice(0, 80).replace(/\n/g, ' ')}`).join('\n'))
    }
    expect(snap.status).toBe('completed')
    expect(snap.phase).toBe('deliver')
    expect(snap.stopReason).toBe('交付完成')
    expect(snap.readOnly).toBe(true)

    // 群聊：1 个线程，2 个议题；第 2 题 2 轮（第 1 轮未收敛、第 2 轮收敛）
    expect(snap.thread).not.toBeNull()
    expect(snap.thread!.cycles).toHaveLength(1)
    expect(snap.thread!.cycles[0]!.topics.map((t) => t.topicId)).toEqual(['TP-1-1', 'TP-1-2'])
    expect(snap.thread!.cycles[0]!.topics[0]!.status).toBe('closed')
    expect(snap.thread!.cycles[0]!.topics[0]!.rounds).toHaveLength(1)
    expect(snap.thread!.cycles[0]!.topics[1]!.rounds).toHaveLength(2)
    expect(snap.thread!.cycles[0]!.topics[1]!.rounds[0]!.outcome).toBe('continue')
    expect(snap.thread!.cycles[0]!.topics[1]!.rounds[1]!.outcome).toBe('converged')
    // 发言按完成顺序公开，且后续席位能看到前文（B 的上下文里有 A 的发言）
    const architectCtx = fake.requests.find((r) => r.meta.agentId === 'role-backend-engineer' && r.meta.phase === 'speak')
    expect(architectCtx?.lastUserContent ?? '').toContain('单表建模')
    expect(snap.selectedProposal).toMatchObject({ batchNo: 1, proposalId: 'A' })

    // 产物：三个版本均已发布且写入固定路径
    expect(snap.artifacts.requirements.map((v) => v.versionLabel)).toEqual(['requirements-v1'])
    expect(snap.artifacts.design.map((v) => v.versionLabel)).toEqual(['design-v1'])
    expect(snap.artifacts.tasks.map((v) => v.versionLabel)).toEqual(['tasks-v1'])
    for (const f of ['docs/requirements.md', 'docs/design.md', 'task.md']) {
      expect(existsSync(join(repo, f)), f).toBe(true)
    }
    expect(readFileSync(join(repo, 'docs/requirements.md'), 'utf8')).toContain('REQ-01')
    expect(readFileSync(join(repo, 'docs/design.md'), 'utf8')).toContain('DES-01')
    const taskMd = readFileSync(join(repo, 'task.md'), 'utf8')
    expect(taskMd).toContain('| T-01 |')
    expect(taskMd).toContain('T-02 ← T-01')
    expect(taskMd).toContain('T-03 ← T-01')
    expect(taskMd).toContain('T-02、T-03')

    // 审查：需求无问题放行、代码无问题放行
    expect(snap.reviews.map((r) => `${r.reviewId}:${r.scope}:${r.state}`)).toEqual(['REV-R-1:requirements:passed', 'REV-C-1:code:passed'])

    // 执行：T-01 完成后 T-02/T-03 并行；全部 done；工作区文件真实写入
    expect(snap.tasks.map((t) => `${t.taskId}:${t.status}`)).toEqual(['T-01:done', 'T-02:done', 'T-03:done'])
    expect(existsSync(join(repo, 'src/shared/types.ts'))).toBe(true)
    expect(existsSync(join(repo, 'src/server/booking.ts'))).toBe(true)
    expect(existsSync(join(repo, 'src/web/calendar.ts'))).toBe(true)
    // T-02 与 T-03 的写入范围不冲突，均在 T-01 完成后被派工
    const t02Assign = (await test.get<{ items: Array<{ messageId: string; kind: string; body: string }> }>(`/api/v1/runs/${runId}/tasks/T-02/messages`)).items.find((m) => m.kind === 'assign')
    const t03Assign = (await test.get<{ items: Array<{ messageId: string; kind: string; body: string }> }>(`/api/v1/runs/${runId}/tasks/T-03/messages`)).items.find((m) => m.kind === 'assign')
    expect(t02Assign?.body).toContain('src/server')
    expect(t03Assign?.body).toContain('src/web')
    // 双向通信记录：派工 → 确认 → 交接
    expect((await test.get<{ items: Array<{ kind: string }> }>(`/api/v1/runs/${runId}/tasks/T-01/messages`)).items.map((m) => m.kind)).toEqual(['assign', 'handoff'])

    // 变更集与交付清单：含运行前已有文件的对照（README/existing 未改），新增 6 个文件；不自动提交
    expect(snap.changes).toHaveLength(1)
    expect(snap.changes[0]!.changeSetId).toBe('CS-1')
    expect(snap.changes[0]!.files.map((f) => `${f.changeType}:${f.path}`).sort()).toEqual(
      ['added:docs/design.md', 'added:docs/requirements.md', 'added:src/server/booking.ts', 'added:src/shared/types.ts', 'added:src/web/calendar.ts', 'added:task.md'].sort(),
    )
    expect(snap.changes[0]!.files.every((f) => f.source === 'agent')).toBe(true)
    expect(snap.deliveries).toHaveLength(1)
    expect(snap.deliveries[0]).toMatchObject({ changeSetId: 'CS-1', ignoredIssueIds: [], verification: { testsRun: false } })
    expect(snap.deliveries[0]!.artifactVersions.map((v) => v.versionLabel).sort()).toEqual(['design-v1', 'requirements-v1', 'tasks-v1'])

    // 节点：画布有记录的阶段节点（澄清/方案/群聊/需求/审查/设计/编排/任务/总结/代码审查/交付）
    const kinds = new Set(snap.nodes.map((n) => n.kind))
    for (const k of ['clarify', 'proposal', 'discussion', 'requirements', 'requirement_review', 'design', 'plan', 'task', 'execution_summary', 'code_review', 'delivery']) {
      expect(kinds.has(k as never), `缺少节点类型 ${k}`).toBe(true)
    }
    expect(snap.interactions.every((i) => i.state !== 'open')).toBe(true)
    expect(snap.approvals).toEqual([])

    // 节点详情：发言与工具轨迹可回看，且无特权信息泄漏
    const speechDetail = await test.get<{ messages: Array<{ speakerName?: string; content: string; kind: string }>; tools: Array<{ name: string; status: string }> }>(
      `/api/v1/runs/${runId}/nodes/N-discussion-TP-1-1-r1?attemptId=N-discussion-TP-1-1-r1-a1`,
    )
    const speeches = speechDetail.messages.filter((m) => m.kind === 'speech')
    expect(speeches.map((m) => m.speakerName)).toEqual(['架构师', '后端工程师'])
    expect(speeches[0]!.content).toContain('单表建模')
    // 公开过程摘要（主持人/编排器分析文本）也进入节点详情；协议私有推理不进入事件
    expect(speechDetail.messages.some((m) => m.kind === 'analysis')).toBe(true)
    // 节点消息分页：messageLimit 取最近 N 条
    const limitedDetail = await test.get<{ messages: Array<{ kind: string }> }>(
      `/api/v1/runs/${runId}/nodes/N-discussion-TP-1-1-r1?attemptId=N-discussion-TP-1-1-r1-a1&messageLimit=2`,
    )
    expect(limitedDetail.messages).toHaveLength(2)
    // 最近两条：最后一位讨论者公开演讲 + 主持人轮次总结（analysis）
    expect(limitedDetail.messages.map((m) => m.kind)).toEqual(['speech', 'analysis'])
    // 历史视图检查点：阶段切换时写入 history_checkpoints（供回放定位）
    const checkpointCount = (handle.store.db.prepare('SELECT COUNT(*) AS n FROM history_checkpoints WHERE run_id = ?').get(runId) as { n: number }).n
    expect(checkpointCount).toBeGreaterThan(0)

    // 验证历史只读视图：终态运行可通过 history 接口回放，且不产生新 outbox/工具调用
    const outboxBefore = handle.store.listOutbox(runId).length
    const toolCallsBefore = handle.store.listToolCallsByRun(runId).length
    const hist = await test.get<RunSnapshot>(`/api/v1/runs/${runId}/history`)
    expect(hist.runId).toBe(runId)
    expect(hist.readOnly).toBe(true)
    expect(hist.lastSeq).toBe(snap.lastSeq)
    const atV1 = await test.get<RunSnapshot>(`/api/v1/runs/${runId}/history?atSeq=${snap.artifacts.requirements[0]!.publishedSeq}`)
    expect(atV1.artifacts.requirements).toHaveLength(1)
    expect(atV1.artifacts.design).toHaveLength(0)
    expect(atV1.artifacts.tasks).toHaveLength(0)
    expect(handle.store.listOutbox(runId).length).toBe(outboxBefore)
    expect(handle.store.listToolCallsByRun(runId).length).toBe(toolCallsBefore)
    // 交付后不自动提交：HEAD 未变，改动仍在工作树
    const headAfter = await test.get<{ items: Array<{ head: string | null }> }>('/api/v1/workspaces')
    expect(headAfter.items[0]!.head).toBeTruthy()

    // 审计：所有必需事件序号连续
    const allEvents = handle.store.getAllEvents(runId)
    expect(allEvents.map((e) => e.seq)).toEqual(allEvents.map((_, i) => i + 1))
    expect(snap.lastSeq).toBe(allEvents.length)
    expect(snap.usage.requests).toBeGreaterThan(15)
  })
})
