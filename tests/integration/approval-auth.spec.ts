import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { makeTempGitRepo, removeTempDir, type FakeStep } from '@se-workflow/test-support'
import type { ApprovalView, RunSnapshot } from '@se-workflow/contracts'
import { answer, bindWorkspace, createRun, startTestApp } from './helpers.js'
import { FLOW_DESIGN_MD, FLOW_REQ_MD } from './flows.js'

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

const STEPS: FakeStep[] = [
  { when: { role: 'host', phase: 'clarify' }, response: { text: '', toolCalls: [{ name: 'ask_user', arguments: { questions: [{ key: 'q', prompt: '范围确认？', kind: 'text', required: true }] } }] } },
  { when: { role: 'host', phase: 'propose', includes: '用户已回答澄清' }, response: { text: '## 方案 A：审批授权验证\n\n- 目标：验证改派使旧审批失效。\n- 推荐理由：覆盖授权边界。' } },
  { when: { role: 'host', phase: 'propose' }, response: { text: '', toolCalls: [{ name: 'present_proposals', arguments: { items: [{ id: 'A', title: '方案 A', blockId: 'b1' }] } }] } },
  { when: { role: 'host', phase: 'roster' }, response: { text: '', toolCalls: [{ name: 'select_participants', arguments: { roleRefs: ['architect'], agenda: [{ title: '授权与改派', question: '改派后旧命令授权是否失效？' }] } }] } },
  { when: { role: 'host', phase: 'open_topic' }, response: { text: '', toolCalls: [{ name: 'open_topic', arguments: { topicId: 'TP-1-1', question: '改派后旧命令授权是否失效？', orderedAgentIds: ['role-architect'] } }] } },
  { when: { role: 'discussant', agentId: 'role-architect', phase: 'speak' }, response: { text: '架构师：改派必须使旧版本命令授权失效。' } },
  { when: { role: 'host', phase: 'summarize_round' }, response: { text: '总结：改派后旧授权失效。', toolCalls: [{ name: 'finish_round', arguments: { consensus: ['改派使旧授权失效'], openIssues: [], outcome: 'converged' } }] } },
  { when: { role: 'host', phase: 'requirements' }, response: { text: FLOW_REQ_MD, toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'requirements', blockIds: ['b3'] } }] } },
  { when: { role: 'reviewer_requirements', phase: 'review_req' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'requirements-v1', issues: [] } }] } },
  { when: { role: 'design_author', phase: 'design' }, response: { text: FLOW_DESIGN_MD, toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'design', blockIds: ['b1'], baseVersion: 'requirements-v1' } }] } },
  { when: { role: 'orchestrator', phase: 'plan' }, response: { text: '', toolCalls: [{ name: 'submit_task_plan', arguments: { tasks: [
    { taskId: 'T-01', title: '旧任务', objective: '执行旧任务', requirements: ['REQ-01'], designRefs: ['DES-01'], dependencies: [], ownerAgentId: 'worker-dev', readPaths: [], writePaths: ['src/a/'], handoff: '完成旧任务' },
    { taskId: 'T-02', title: '协调任务', objective: '发起提问并等待答复', requirements: ['REQ-01'], designRefs: ['DES-01'], dependencies: [], ownerAgentId: 'worker-q', readPaths: [], writePaths: ['src/b/'], handoff: '完成协调任务' },
  ] } }] } },
  // T-01：确认旧版本后发起 shell（待批）；新版本确认步骤必须先于通用 ack 链匹配
  { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', includes: '修订为 v2' }, response: { text: '确认新版。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-4', understoodScope: ['src/a/', 'src/c/'] } }] } },
  { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', includes: '修订为 v2', lastToolName: 'ack_assignment' }, response: { text: '按新范围完成任务。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: [], summary: '按新范围完成任务' } }] } },
  { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', includes: '派工 T-01' }, response: { text: '开始 T-01。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-1', understoodScope: ['src/a/'] } }] } },
  { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'shell', arguments: { command: 'echo old >> src/a/old.log', purpose: '旧版本命令', cwd: '.' } }] } },
  // T-02：尝试借他人 taskId 发消息（应被拒），再用自己的任务提问（应冻结并唤醒编排器）
  { when: { role: 'executor', agentId: 'worker-q', phase: 'execute', includes: '派工 T-02' }, response: { text: '开始 T-02。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-2', understoodScope: ['src/b/'] } }] } },
  { when: { role: 'executor', agentId: 'worker-q', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'send_message', arguments: { to: 'orchestrator', kind: 'question', taskId: 'T-01', body: '越权冻结他人任务', requiresReply: true } }] } },
  { when: { role: 'executor', agentId: 'worker-q', phase: 'execute', lastToolName: 'send_message' }, response: { text: '', toolCalls: [{ name: 'send_message', arguments: { to: 'orchestrator', kind: 'question', body: 'T-02 需要接口确认，请修订 T-01 范围。', requiresReply: true } }] } },
  { when: { role: 'executor', agentId: 'worker-q', phase: 'execute', includes: '请修订 T-01' }, response: { text: '已向编排器询问，等待答复。' } },
  // 编排器：修订 T-01 v2（改派/扩范围），使旧审批失效
  { when: { role: 'orchestrator', phase: 'execute' }, response: { text: '', toolCalls: [{ name: 'revise_task', arguments: { taskId: 'T-01', expectedRevision: 1, changes: { title: '扩展范围任务', objective: '按新范围执行', writePaths: ['src/a/', 'src/c/'] }, reason: '补充写入范围，旧审批需重新确认' } }] } },
  { when: { role: 'orchestrator', phase: 'execute', lastToolName: 'revise_task' }, response: { text: '', toolCalls: [{ name: 'send_message', arguments: { to: 'worker-q', kind: 'answer', replyTo: 'M-3', taskId: 'T-02', body: '已修订 T-01，请继续协调任务并交接。' } }] } },
  { when: { role: 'orchestrator', phase: 'execute', lastToolName: 'send_message' }, response: { text: '已修订并答复。' } },
  { when: { role: 'executor', agentId: 'worker-q', phase: 'execute', includes: '请继续协调任务' }, response: { text: '协调完成。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: [], summary: '协调完成' } }] } },
  { when: { role: 'orchestrator', phase: 'summarize_execution' }, response: { text: '执行总结：T-01 按 v2 完成，T-02 协调完成；未执行测试。' } },
  { when: { role: 'reviewer_code', phase: 'review_code' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'CS-1', issues: [] } }] } },
]

describe('审批授权与任务版本/改派绑定（R13/R14/R19）', () => {
  it('改派/修订使旧命令审批失效（批准返回 409、命令未启动）；执行者不能挂他人 taskId 发消息', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-appr-auth-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const repo = await makeTempGitRepo({ files: { 'README.md': '# appr-auth\n' } })
    cleanups.push(async () => removeTempDir(repo))
    const { test, handle } = await startTestApp(STEPS, { dataDir })
    cleanups.push(async () => handle.close())
    const ws = await bindWorkspace(test, repo, 'authws')
    const runId = await createRun(test, ws, '验证审批授权绑定任务版本')
    let snap: RunSnapshot = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'clarification' && i.state === 'open'), { label: 'clarify' })
    await answer(test, runId, snap.interactions.find((i) => i.kind === 'clarification' && i.state === 'open')!.interactionId, 'clarification', { answers: { q: '全部' } })
    snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'proposal' && i.state === 'open'), { label: 'proposal' })
    await answer(test, runId, snap.interactions.find((i) => i.kind === 'proposal' && i.state === 'open')!.interactionId, 'proposal', { action: 'select', proposalId: 'A' })
    // 等待编排器修订 T-01 为 v2 并进入终态（旧审批在修订瞬间失效，不执行）
    snap = await test.waitFor(runId, (s) => s.tasks.find((t) => t.taskId === 'T-01')?.revision === 2 && s.status === 'completed', { label: 'T-01 revised and run completed', timeoutMs: 12000 })
    const approvalList = await test.get<{ items: ApprovalView[] }>(`/api/v1/approvals?runId=${runId}`)
    const approval = approvalList.items.find((a) => a.kind === 'shell' && a.taskId === 'T-01')!
    expect(approval).toBeTruthy()
    expect(approval.taskRevision).toBe(1)
    // 旧审批已失效（状态 stale），批准返回 409，命令从未启动
    expect(approval.state).toBe('stale')
    expect(snap.approvals.find((a) => a.approvalId === approval.approvalId)?.state).toBe('stale')
    const decide = await test.request('POST', `/api/v1/approvals/${approval.approvalId}/decisions`, { decision: 'once' })
    expect(decide.status).toBe(409)
    expect((decide.json as { code: string }).code).toBe('CONFLICT')
    expect(handle.store.listCommands(runId)).toHaveLength(0)
    // 旧审批的待处理工具已回传失效错误，不会让旧 owner 继续回合
    const shellCalls = handle.store.listToolCallsByRun(runId).filter((t) => t.name === 'shell')
    expect(shellCalls).toHaveLength(1)
    expect(shellCalls[0]!.status).toBe('error')
    expect(shellCalls[0]!.errorCode).toBe('TASK_REVISION_CHANGED')

    // worker-q 的越权消息被拒（无法挂到 T-01 或冻结它），仅自己的 T-02 提问生效
    const qCalls = handle.store.listToolCallsByRun(runId).filter((t) => t.agentId === 'worker-q' && t.name === 'send_message')
    expect(qCalls.map((t) => t.status)).toEqual(['error', 'ok'])
    expect(qCalls[0]!.errorCode).toBe('TOOL_FORBIDDEN')
    const t01Inbox = handle.store.listInboxAll(runId, { taskId: 'T-01' }).filter((m) => m.sender === 'worker-q')
    expect(t01Inbox).toEqual([])
    const t02Question = handle.store.listInboxAll(runId, { taskId: 'T-02' }).find((m) => m.kind === 'question')
    expect(t02Question?.body).toContain('请修订 T-01')
    // 旧审批在 /approvals 中也返回脱敏后的已处理记录（此处命令无密钥，仍是普通命令文本）
    const list = await test.get<{ items: ApprovalView[] }>(`/api/v1/approvals?runId=${runId}`)
    expect(list.items.find((a) => a.approvalId === approval.approvalId)?.state).toBe('stale')

    // 清理
    const latest = await test.snapshot(runId)
    if (!['completed', 'cancelled', 'failed'].includes(latest.status)) {
      await test.post(`/api/v1/runs/${runId}/cancel`, { expectedVersion: latest.version, reason: '测试清理' })
    }
  })
})
