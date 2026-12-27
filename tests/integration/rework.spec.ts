import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { makeTempGitRepo, removeTempDir, validDesignMarkdown, validRequirementsMarkdown } from '@se-workflow/test-support'
import type { FakeStep } from '@se-workflow/test-support'
import type { RunSnapshot } from '@se-workflow/contracts'
import { answer, bindWorkspace, createRun, startTestApp, type TestApp } from './helpers.js'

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

const REQ_V1 = validRequirementsMarkdown({
  decisions: [{ id: 'DEC-01', statement: '同一设备同一时段允许排队待批，但只允许一条获批记录。' }],
  requirements: [{ title: '提交预约申请' }, { title: '管理员审批预约', decision: 'DEC-01' }, { title: '冲突提示与恢复' }],
})
const REQ_V2 = validRequirementsMarkdown({
  version: 'requirements-v2',
  changeSummary: '复议：明确排队顺序与节假日审批时限',
  previousVersion: 'requirements-v1',
  decisions: [{ id: 'DEC-01', statement: '同一设备同一时段允许排队待批，但只允许一条获批记录；按提交顺序处理。' }],
  requirements: [{ title: '提交预约申请' }, { title: '管理员审批预约', decision: 'DEC-01' }, { title: '冲突提示与恢复' }],
})
const DESIGN_MD = validDesignMarkdown()

type Revision = 'combined' | 'selected' | 'addition'

function reworkSteps(mode: Revision): FakeStep[] {
  const extraIssues = mode === 'selected' ? ['未选邮件提醒', '未选报表导出'].map((title) => ({
    location: 'REQ-03', title, impact: '额外操作', evidence: '未说明', suggestion: title, severity: 'medium',
  })) : []
  const repeat = mode === 'addition'
  const finalVersion = repeat ? 'requirements-v3' : 'requirements-v2'
  return [
    // 澄清
    {
      when: { role: 'host', phase: 'clarify' },
      response: { text: '', toolCalls: [{ name: 'ask_user', arguments: { questions: [{ key: 'approval', prompt: '是否需要管理员审批？', kind: 'single', options: [{ id: 'yes', label: '需要' }, { id: 'no', label: '不需要' }], required: true }] } }] },
    },
    // 方案（b1）
    { when: { role: 'host', phase: 'propose', includes: '用户已回答澄清' }, response: { text: '## 方案 A：按设备预约并审批\n\n- 目标：设备预约与管理员审批。\n- 代价：需要审批后台。\n- 推荐理由：符合原始需求。' } },
    { when: { role: 'host', phase: 'propose' }, response: { text: '', toolCalls: [{ name: 'present_proposals', arguments: { items: [{ id: 'A', title: '方案 A：按设备预约并审批', blockId: 'b1' }] } }] } },
    // 选人：1 位参会者、1 个议题
    { when: { role: 'host', phase: 'roster' }, response: { text: '', toolCalls: [{ name: 'select_participants', arguments: { roleRefs: ['product-manager'], agenda: [{ title: '审批并发与排队', question: '同一时段是否允许排队待批？' }] } }] } },
    // 议题 1
    { when: { role: 'host', phase: 'open_topic' }, response: { text: '', toolCalls: [{ name: 'open_topic', arguments: { topicId: 'TP-1-1', question: '同一设备同一时段是否允许多个待批申请排队？', orderedAgentIds: ['role-product-manager'] } }] } },
    // 三轮讨论：始终未收敛 → 强制裁决
    { when: { role: 'discussant', agentId: 'role-product-manager', phase: 'speak' }, response: { text: '产品经理：建议允许排队，减少用户流失。' } },
    { when: { role: 'host', phase: 'summarize_round' }, response: { text: '第 1 轮总结：是否允许排队仍有分歧。', toolCalls: [{ name: 'finish_round', arguments: { consensus: [], openIssues: ['待审批是否允许排队'], outcome: 'continue' } }] } },
    { when: { role: 'discussant', agentId: 'role-product-manager', phase: 'speak' }, response: { text: '产品经理：仍主张允许排队，并说明顺序。' } },
    { when: { role: 'host', phase: 'summarize_round' }, response: { text: '第 2 轮总结：分歧依旧。', toolCalls: [{ name: 'finish_round', arguments: { consensus: [], openIssues: ['待审批是否允许排队'], outcome: 'continue' } }] } },
    { when: { role: 'discussant', agentId: 'role-product-manager', phase: 'speak' }, response: { text: '产品经理：坚持允许排队，请用户裁决。' } },
    { when: { role: 'host', phase: 'summarize_round' }, response: { text: '第 3 轮总结：达到上限仍未收敛，提交用户裁决。', toolCalls: [{ name: 'finish_round', arguments: { consensus: [], openIssues: ['待审批是否允许排队'], outcome: 'continue' } }] } },
    // 主持人请求裁决
    { when: { role: 'host', phase: 'decide' }, response: { text: '', toolCalls: [{ name: 'request_decision', arguments: { question: '同一设备同一时段是否允许多个待批申请排队？', options: [{ optionId: 'allow', label: '允许排队，按提交顺序处理' }, { optionId: 'lock', label: '锁定该时段，拒绝新的待批申请', recommended: true }], recommendation: '建议锁定以避免审批积压' } }] } },
    // 需求 v1（b5）：b1 方案 + b2/b3/b4 三轮总结
    { when: { role: 'host', phase: 'requirements' }, response: { text: REQ_V1, toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'requirements', blockIds: ['b5'] } }] } },
    // 需求审查 v1：提出问题 Q-1
    { when: { role: 'reviewer_requirements', phase: 'review_req' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'requirements-v1', issues: [{ location: 'REQ-02', title: '未说明排队顺序与节假日时限', impact: '用户无法预期审批时间', evidence: 'REQ-02 只描述审批动作', suggestion: '补充排队顺序与节假日审批时限', severity: 'medium' }, ...extraIssues] } }] } },
    // 首次越界必须被拒，随后重试单题且省略编号。
    ...(mode === 'selected' ? [{
      when: { role: 'host', phase: 'roster' },
      response: { text: '', toolCalls: [{ name: 'select_participants', arguments: {
        roleRefs: ['product-manager'], agenda: [{ title: '越界议题', issueRefs: ['Q-2', 'Q-3'] }],
      } }] },
    }] satisfies FakeStep[] : []),
    // 复议（cycle 2）：重选参会者与议题
    { when: { role: 'host', phase: 'roster' }, response: { text: '', toolCalls: [{ name: 'select_participants', arguments: { roleRefs: ['product-manager', 'requirements-analyst'], agenda: [{ title: '复议：排队顺序与节假日时限', question: '排队顺序与节假日审批时限如何规定？' }], ...(mode === 'combined' ? { issueRefs: ['Q-1', 'Q-2'] } : {}) } }] } },
    { when: { role: 'host', phase: 'open_topic' }, response: { text: '', toolCalls: [{ name: 'open_topic', arguments: { topicId: 'TP-2-1', question: '排队顺序与节假日审批时限如何规定？', orderedAgentIds: ['role-product-manager', 'role-requirements-analyst'] } }] } },
    { when: { role: 'discussant', agentId: 'role-product-manager', phase: 'speak' }, response: { text: '产品经理：建议按提交顺序处理排队，节假日 24 小时内给出审批结果。' } },
    { when: { role: 'discussant', agentId: 'role-requirements-analyst', phase: 'speak' }, response: { text: '需求分析师：同意，并将时限写成可验收条款。' } },
    { when: { role: 'host', phase: 'summarize_round' }, response: { text: '复议总结：已就排队顺序与节假日时限达成共识。', toolCalls: [{ name: 'finish_round', arguments: { consensus: ['按提交顺序处理排队', '节假日审批时限 24 小时'], openIssues: [], outcome: 'converged' } }] } },
    // 需求 v2（b7）：b6 复议总结
    { when: { role: 'host', phase: 'requirements' }, response: { text: REQ_V2, toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'requirements', blockIds: ['b7'], baseVersion: 'requirements-v1' } }] } },
    // 仅补充场景再复议一批，验证旧问题不会成为新议程，且多题按各自编号注入。
    ...(repeat ? [
      { when: { role: 'reviewer_requirements', phase: 'review_req' }, response: { toolCalls: [{ name: 'submit_review', arguments: {
        subjectVersion: 'requirements-v2',
        issues: ['取消预约条件', '到期提醒方式'].map((title) => ({ title, location: 'REQ-03', impact: '用户不清楚', evidence: '缺少约定', suggestion: title, severity: 'medium' })),
      } }] } },
      { when: { role: 'host', phase: 'roster' }, response: { toolCalls: [{ name: 'select_participants', arguments: {
        roleRefs: ['product-manager'], agenda: [{ title: '取消', issueRefs: ['Q-3'] }, { title: '提醒', issueRefs: ['Q-4'] }],
      } }] } },
      ...['允许在开始前取消', '到期前一天提醒'].flatMap((text): FakeStep[] => [
        { when: { role: 'host', phase: 'open_topic' }, response: { toolCalls: [{ name: 'open_topic', arguments: { question: text + '是否合适？', orderedAgentIds: ['role-product-manager'] } }] } },
        { when: { role: 'discussant', phase: 'speak' }, response: { text } },
        { when: { role: 'host', phase: 'summarize_round' }, response: { text, toolCalls: [{ name: 'finish_round', arguments: { consensus: [text], openIssues: [], outcome: 'converged' } }] } },
      ]),
      { when: { role: 'host', phase: 'requirements' }, response: {
        text: REQ_V2.replaceAll('requirements-v2', finalVersion).replaceAll('requirements-v1', 'requirements-v2').replace('明确排队顺序与节假日审批时限', '允许在开始前取消，到期前一天提醒'),
        toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'requirements', blockIds: ['b10'], baseVersion: 'requirements-v2' } }],
      } },
    ] satisfies FakeStep[] : []),
    { when: { role: 'reviewer_requirements', phase: 'review_req' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: finalVersion, issues: [] } }] } },
    // 设计
    { when: { role: 'design_author', phase: 'design' }, response: { text: DESIGN_MD, toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'design', blockIds: ['b1'], baseVersion: finalVersion } }] } },
    // 编排 v1：单任务 T-01
    { when: { role: 'orchestrator', phase: 'plan' }, response: { text: '', toolCalls: [{ name: 'submit_task_plan', arguments: { tasks: [{ taskId: 'T-01', title: '实现审批服务', objective: '实现预约审批与冲突提示', requirements: ['REQ-02'], designRefs: ['DES-02'], dependencies: [], ownerAgentId: 'worker-dev', readPaths: [], writePaths: ['src/'], handoff: '提供审批函数与冲突错误' }] } }] } },
    // T-01 执行
    { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute' }, response: { text: '开始 T-01。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-1', understoodScope: ['src/'] } }] } },
    { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'read', arguments: { path: 'src/app.ts' } }] } },
    { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'read' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'src/app.ts', content: 'export const approve = () => true\n' } }] } },
    { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'write' }, response: { text: '审批逻辑已写入。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: ['src/app.ts'], summary: '更新 src/app.ts，提供 approve 函数' } }] } },
    // 执行总结 v1
    { when: { role: 'orchestrator', phase: 'summarize_execution' }, response: { text: '执行总结 v1：T-01 已完成并交接，新增 src/app.ts；未执行测试。' } },
    // 代码审查 v1：提出问题 C-1
    { when: { role: 'reviewer_code', phase: 'review_code' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'CS-1', issues: [{ location: 'src/app.ts:1', title: '并发批准可能绕过互斥', impact: '同一时段可能出现两条获批记录', evidence: 'approve 恒返回 true，没有并发检查', suggestion: '在事务内校验时段唯一性并在冲突时抛错', severity: 'high' }] } }] } },
    // 修复计划（追加 FIX-01）
    { when: { role: 'orchestrator', phase: 'plan' }, response: { text: '', toolCalls: [{ name: 'submit_task_plan', arguments: { tasks: [{ taskId: 'FIX-01', title: '修复并发批准互斥', objective: '在 approve 中增加并发冲突检查并补充错误提示', requirements: ['REQ-02'], designRefs: ['DES-02'], dependencies: ['T-01'], ownerAgentId: 'worker-fix', readPaths: ['src/'], writePaths: ['src/'], handoff: '修复并发互斥，交接改动与限制' }] } }] } },
    // FIX-01 执行：读 → 改 → 新增 → 交接
    { when: { role: 'executor', agentId: 'worker-fix', phase: 'execute' }, response: { text: '开始 FIX-01。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-3', understoodScope: ['src/'] } }] } },
    { when: { role: 'executor', agentId: 'worker-fix', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'read', arguments: { path: 'src/app.ts' } }] } },
    { when: { role: 'executor', agentId: 'worker-fix', phase: 'execute', lastToolName: 'read' }, response: { text: '', toolCalls: [{ name: 'edit', arguments: { path: 'src/app.ts', oldText: 'export const approve = () => true\n', newText: 'export function approve(busy: boolean): boolean {\n  if (busy) throw new Error("conflict: slot already approved")\n  return true\n}\n' } }] } },
    { when: { role: 'executor', agentId: 'worker-fix', phase: 'execute', lastToolName: 'edit' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'src/extra.ts', content: 'export const conflictMessage = "该时段已有获批记录"\n' } }] } },
    { when: { role: 'executor', agentId: 'worker-fix', phase: 'execute', lastToolName: 'write' }, response: { text: '并发互斥已修复。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: ['src/app.ts', 'src/extra.ts'], summary: '修复 approve 并发检查并新增冲突提示常量', remaining: '未运行浏览器验证' } }] } },
    // 执行总结 v2
    { when: { role: 'orchestrator', phase: 'summarize_execution' }, response: { text: '执行总结 v2：FIX-01 完成，累计改动 src/app.ts 并新增 src/extra.ts；未执行测试。' } },
    // 代码审查 v2：无问题
    { when: { role: 'reviewer_code', phase: 'review_code' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'CS-2', issues: [] } }] } },
  ]
}

async function runToCompletion(mode: Revision = 'combined'): Promise<{ test: TestApp; repo: string; runId: string; snap: RunSnapshot; dataDir: string }> {
  const repo = await makeTempGitRepo({ files: { 'README.md': '# demo\n', 'src/app.ts': 'export const approve = () => true // baseline\n' } })
  cleanups.push(async () => removeTempDir(repo))
  const dataDir = mkdtempSync(join(tmpdir(), 'sew-rework-'))
  cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
  const { test, handle, fake } = await startTestApp(reworkSteps(mode), { dataDir })
  cleanups.push(async () => handle.close())
  // 运行前已有改动与未跟踪文件：记录进基线，但不属于本次运行新增改动
  writeFileSync(join(repo, 'README.md'), '# demo\n\nuser edit before run\n')
  writeFileSync(join(repo, 'notes.txt'), 'untracked note\n')
  const ws = await bindWorkspace(test, repo, 'lab')
  const runId = await createRun(test, ws, '做个实验室设备预约系统', { maxRounds: 3 })
  let snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.state === 'open'), { label: 'first interaction' })
  // 澄清
  const clar = snap.interactions.find((i) => i.kind === 'clarification' && i.state === 'open')!
  await answer(test, runId, clar.interactionId, 'clarification', { answers: { approval: 'yes' } })
  snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'proposal' && i.state === 'open'), { label: 'proposal' })
  // 仅一个方案也需显式选择
  await answer(test, runId, snap.interactions.find((i) => i.kind === 'proposal' && i.state === 'open')!.interactionId, 'proposal', { action: 'select', proposalId: 'A' })
  // 三轮未收敛 → 用户裁决
  snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'topic_decision' && i.state === 'open'), { label: 'topic decision' })
  expect(snap.phase).toBe('decide')
  expect(snap.thread!.cycles[0]!.topics[0]!.rounds).toHaveLength(3)
  const decInter = snap.interactions.find((i) => i.kind === 'topic_decision' && i.state === 'open')!
  expect((await answer(test, runId, decInter.interactionId, 'topic_decision', { customText: '允许排队，但需按提交顺序处理' })).status).toBe(200)
  // 需求审查 v1：有问题 → 勾选 + 补充
  try {
    snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'requirement_review' && i.state === 'open'), { label: 'requirement review' })
  } catch (e) {
    snap = await test.snapshot(runId)
    const after = Math.max(0, snap.lastSeq - 40)
    const tl = await test.get<{ items: Array<{ seq: number; kind: string; summary: string; payload: Record<string, unknown> }> }>(`/api/v1/runs/${runId}/history/timeline?afterSeq=${after}&limit=100`)
    console.error('TIMELINE:', tl.items.map((i) => `${i.seq} ${i.kind}: ${i.summary}`).join('\n'))
    const tools = handle.store.listToolCallsByRun(runId).filter((t) => t.name === 'publish_artifact')
    console.error('PUBLISH:', JSON.stringify(tools.map((t) => ({ seq: t.requestedSeq, status: t.status, err: t.errorMessage }))))
    throw e
  }
  expect(snap.decisions.map((d) => d.decisionId)).toEqual(['DEC-01'])
  expect(snap.artifacts.requirements.map((v) => v.versionLabel)).toEqual(['requirements-v1'])
  const revInter = snap.interactions.find((i) => i.kind === 'requirement_review' && i.state === 'open')!
  expect(revInter.payload.issues as Array<{ issueId: string }>).toHaveLength(mode === 'selected' ? 3 : 1)
  // 空提交被拒
  const empty = await test.request('POST', `/api/v1/runs/${runId}/interactions/${revInter.interactionId}/answers`, { kind: 'requirement_review', expectedVersion: revInter.version, payload: { action: 'resolve', selectedIssueIds: [], additions: [] } })
  expect(empty.status).toBe(422)
  await answer(test, runId, revInter.interactionId, 'requirement_review', { action: 'resolve', selectedIssueIds: mode === 'addition' ? [] : ['Q-1'], additions: mode === 'selected' ? [] : ['补充节假日的审批时限'] })
  let endOfCycle = Infinity
  if (mode === 'addition') {
    const second = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'requirement_review' && i.state === 'open'), { label: 'second review' })
    const review = second.interactions.find((i) => i.kind === 'requirement_review' && i.state === 'open')!
    endOfCycle = fake.requests.length
    await answer(test, runId, review.interactionId, 'requirement_review', { action: 'resolve', selectedIssueIds: ['Q-3', 'Q-4'], additions: [] })
  }
  // 复议 cycle 2 → 需求 v2 → 再审通过 → 设计 → 编排 → 执行 → 代码审查有问题
  snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'code_review' && i.state === 'open') || s.status === 'paused', { label: 'code review open', timeoutMs: 15000 })
  expect(snap.stopReason).toBeNull()
  const agenda = handle.store.listEvents(runId, { kind: 'agenda.set' }).filter((e) => e.payload.cycleNo === 2)
  expect(agenda).toHaveLength(1)
  expect(agenda[0]!.payload.topics).toEqual([expect.objectContaining({
    topicId: 'TP-2-1', issueRefs: mode === 'combined' ? ['Q-1', 'Q-2'] : mode === 'selected' ? ['Q-1'] : ['Q-2'],
  })])
  if (mode === 'addition') {
    const scoped = fake.requests.slice(endOfCycle).filter((r) => ['open_topic', 'speak', 'summarize_round'].includes(String(r.meta.phase)))
    expect(scoped).toHaveLength(6)
    scoped.forEach((turn, index) => {
      expect(turn.lastUserContent).toContain(index < 3 ? '取消预约条件' : '到期提醒方式')
      expect(turn.lastUserContent).not.toContain(index < 3 ? '到期提醒方式' : '取消预约条件')
      expect(turn.lastUserContent).not.toContain('Q-2 用户补充')
    })
  }
  const turns = fake.requests.slice(0, endOfCycle).filter((r) => r.lastUserContent.includes('## 复议范围'))
  expect(new Set(turns.map((r) => r.meta.phase))).toEqual(new Set(['roster', 'open_topic', 'speak', 'summarize_round', 'requirements']))
  for (const turn of turns) {
    expect(turn.lastUserContent).not.toMatch(/未选邮件提醒|未选报表导出/)
    if (mode === 'addition') {
      expect(turn.lastUserContent).toContain('Q-2 用户补充：补充节假日的审批时限')
      expect(turn.lastUserContent).not.toContain('未说明排队顺序与节假日时限')
    } else {
      expect(turn.lastUserContent).toContain('未说明排队顺序与节假日时限')
    }
  }
  const codeInter = snap.interactions.find((i) => i.kind === 'code_review' && i.state === 'open')!
  expect(codeInter.payload.issues as Array<{ issueId: string }>).toHaveLength(1)
  expect((await answer(test, runId, codeInter.interactionId, 'code_review', { action: 'resolve', selectedIssueIds: ['C-1'], additions: ['补充单元测试说明'] })).status).toBe(200)
  // 追加 FIX-01 → 执行 → 总结 v2 → 代码审查 v2 通过 → 交付
  snap = await test.waitFor(runId, (s) => s.status === 'completed' || s.status === 'paused' || s.status === 'failed', { label: 'run terminal', timeoutMs: 15000 })
  if (snap.status !== 'completed') {
    const after = Math.max(0, snap.lastSeq - 30)
    const tl = await test.get<{ items: Array<{ seq: number; kind: string; summary: string }> }>(`/api/v1/runs/${runId}/history/timeline?afterSeq=${after}&limit=100`)
    console.error('TIMELINE:', tl.items.map((i) => `${i.seq} ${i.kind}: ${i.summary}`).join('\n'))
  }
  expect(snap.status).toBe('completed')
  return { test, repo, runId, snap, dataDir }
}

describe('复议与返工：A06 议题裁决、A07 需求复议、A13 增量修复与累计差异', () => {
  it('仅选 Q-1 时拒绝 Q-2、Q-3 议程，重试后只复议 Q-1', async () => {
    await runToCompletion('selected')
  })

  it('仅复议补充问题，下一批按议题隔离新问题', async () => {
    await runToCompletion('addition')
  })

  it('三轮未收敛强制用户裁决 → 需求审查复议 v2 → 代码审查追加 FIX-01 → 累计变更重审 → 交付', async () => {
    const { test, repo, runId, snap } = await runToCompletion()
    // A06：达到轮次上限后进入 decide，用户自定义裁决生成 DEC-01
    expect(snap.decisions).toHaveLength(1)
    expect(snap.decisions[0]).toMatchObject({ decisionId: 'DEC-01', text: '允许排队，但需按提交顺序处理' })
    expect(snap.thread!.cycles[0]!.topics[0]!.decision?.decisionId).toBe('DEC-01')

    // A07：复议共享原 thread，新增 cycle 2；v1/v2 并存且 v2 保留原编号；重审通过
    expect(snap.thread!.cycles).toHaveLength(2)
    expect(snap.thread!.cycles[1]!.issueRefs).toEqual(['Q-1', 'Q-2'])
    expect(snap.thread!.cycles[1]!.previousVersion).toBe('requirements-v1')
    expect(snap.artifacts.requirements.map((v) => v.versionLabel)).toEqual(['requirements-v1', 'requirements-v2'])
    const reqReviews = snap.reviews.filter((r) => r.scope === 'requirements')
    expect(reqReviews.map((r) => `${r.reviewId}:${r.state}`)).toEqual(['REV-R-1:revise', 'REV-R-2:passed'])
    // 旧审查保留：原问题 Q-1 与用户补充 Q-2（origin=user）；新审查 v2 无问题
    expect(reqReviews[0]!.issues.map((i) => `${i.issueId}:${i.origin}`)).toEqual(['Q-1:reviewer', 'Q-2:user'])
    expect(reqReviews[0]!.additions).toEqual(['补充节假日的审批时限'])
    expect(reqReviews[0]!.selectedIssueIds).toEqual(['Q-1'])
    expect(reqReviews[1]!.issues).toEqual([])
    // v2 正文保留原编号并包含用户决定
    const reqV2 = readFileSync(join(repo, 'docs/requirements.md'), 'utf8')
    expect(reqV2).toContain('REQ-01')
    expect(reqV2).toContain('DEC-01')
    expect(reqV2).toContain('requirements-v2')
    // 复议只重开相关议题（cycle 2 仅 1 题）
    expect(snap.thread!.cycles[1]!.topics).toHaveLength(1)
    expect(snap.thread!.cycles[1]!.topics[0]!.rounds[0]!.outcome).toBe('converged')

    // A13：代码审查问题 → 用户勾选 + 补充 → 追加 FIX-01，T-01 不重做
    const codeReviews = snap.reviews.filter((r) => r.scope === 'code')
    expect(codeReviews.map((r) => `${r.reviewId}:${r.state}`)).toEqual(['REV-C-1:revise', 'REV-C-2:passed'])
    expect(codeReviews[0]!.issues.map((i) => `${i.issueId}:${i.origin}`)).toEqual(['C-1:reviewer', 'C-2:user'])
    expect(codeReviews[0]!.additions).toEqual(['补充单元测试说明'])
    expect(codeReviews[0]!.selectedIssueIds).toEqual(['C-1'])
    expect(codeReviews[1]!.issues).toEqual([])
    expect(snap.tasks.map((t) => `${t.taskId}:${t.status}`)).toEqual(['T-01:done', 'FIX-01:done'])
    expect(snap.tasks.find((t) => t.taskId === 'FIX-01')).toMatchObject({ revision: 1, ownerAgentId: 'worker-fix', dependencies: ['T-01'] })
    // 累计变更集：相对最初基线（不重置为仅修复差异）
    expect(snap.changes.map((c) => c.changeSetId)).toEqual(['CS-1', 'CS-2'])
    // CS-1：相对运行前基线（含用户已有改动）只列出本次改动；preexisting 的 README/notes 未变，不出现
    expect(snap.changes[0]!.files.map((f) => `${f.changeType}:${f.path}`).sort()).toEqual(['added:docs/design.md', 'added:docs/requirements.md', 'added:task.md', 'modified:src/app.ts'])
    expect(snap.changes[0]!.label).toContain('含运行前已有改动')
    expect(snap.changes[0]!.files.some((f) => f.path === 'README.md' || f.path === 'notes.txt')).toBe(false)
    const cs2 = snap.changes[1]!
    const byPath = new Map(cs2.files.map((f) => [f.path, f]))
    expect(byPath.get('src/app.ts')?.changeType).toBe('modified')
    expect(byPath.get('src/extra.ts')?.changeType).toBe('added')
    // 基线中原本不存在规格文件：累计差异中仍为 added（相对初始基线 B→C）
    expect(byPath.get('task.md')?.changeType).toBe('added')
    expect(byPath.get('docs/requirements.md')?.changeType).toBe('added')
    expect(byPath.get('docs/design.md')?.changeType).toBe('added')
    // 修复后 work tree 实际内容
    expect(readFileSync(join(repo, 'src/app.ts'), 'utf8')).toContain('conflict: slot already approved')
    expect(readFileSync(join(repo, 'src/extra.ts'), 'utf8')).toContain('该时段已有获批记录')
    // task.md v2 追加修复记录并保留已完成任务
    const taskMd = readFileSync(join(repo, 'task.md'), 'utf8')
    expect(taskMd).toContain('FIX-01')
    expect(taskMd).toContain('T-01')
    expect(taskMd).toContain('修复记录')
    expect(taskMd).toContain('REV-C-1')
    expect(snap.artifacts.tasks.map((v) => v.versionLabel)).toEqual(['tasks-v1', 'tasks-v2'])
    // 修复任务依赖 T-01 → T-01 完成前不派发；FIX-01 派工消息在 T-01 交接之后（M-3）
    const fixMsgs = (await test.get<{ items: Array<{ messageId: string; kind: string; body: string }> }>(`/api/v1/runs/${runId}/tasks/FIX-01/messages`)).items
    expect(fixMsgs.map((m) => `${m.messageId}:${m.kind}`)).toEqual(['M-3:assign', 'M-4:handoff'])
    // 交付：包含轮次、忽略项（无）、验证记录（未执行测试）、最新版本
    expect(snap.deliveries).toHaveLength(1)
    expect(snap.deliveries[0]).toMatchObject({ changeSetId: 'CS-2', ignoredIssueIds: [], verification: { testsRun: false } })
    expect(snap.deliveries[0]!.reviewIds).toEqual(['REV-R-1', 'REV-R-2', 'REV-C-1', 'REV-C-2'])
    expect(snap.deliveries[0]!.artifactVersions.map((v) => v.versionLabel).sort()).toEqual(['design-v1', 'requirements-v2', 'tasks-v2'])
    // 交付不自动提交：用户原有改动仍在工作树
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toContain('user edit before run')
    expect(readFileSync(join(repo, 'notes.txt'), 'utf8')).toContain('untracked note')
    // 历史回放：v1 与 v2 之间的裁决点只看得到 v1 与原会议（A27 数据关系）
    const decisionSeq = snap.decisions[0]!.atSeq
    const atDecision = await test.get<RunSnapshot>(`/api/v1/runs/${runId}/history?atSeq=${decisionSeq}`)
    expect(atDecision.artifacts.requirements).toEqual([])
    expect(atDecision.thread!.cycles).toHaveLength(1)
    expect(atDecision.decisions).toHaveLength(1)
    const v1Seq = snap.artifacts.requirements[0]!.publishedSeq
    const atV1 = await test.get<RunSnapshot>(`/api/v1/runs/${runId}/history?atSeq=${v1Seq}`)
    expect(atV1.artifacts.requirements.map((v) => v.versionLabel)).toEqual(['requirements-v1'])
    expect(atV1.artifacts.requirements[0]!.publishedSeq).toBe(v1Seq)
  })
})
