import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { makeTempDir, makeTempGitRepo, removeTempDir, validDesignMarkdown, validRequirementsMarkdown } from '@se-workflow/test-support'
import type { FakeStep } from '@se-workflow/test-support'
import type { ApprovalView, RunSnapshot } from '@se-workflow/contracts'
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

const REQ_MD = validRequirementsMarkdown({ decisions: [], requirements: [{ title: '提交预约申请' }, { title: '管理员审批预约' }, { title: '冲突提示与恢复' }] })
const DESIGN_MD = validDesignMarkdown()

async function freshApp(steps: FakeStep[]): Promise<{ test: TestApp; handle: Awaited<ReturnType<typeof startTestApp>>['handle']; fake: Awaited<ReturnType<typeof startTestApp>>['fake']; dataDir: string }> {
  const dataDir = mkdtempSync(join(tmpdir(), 'sew-appr-'))
  cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
  const { test, handle, fake } = await startTestApp(steps, { dataDir })
  cleanups.push(async () => handle.close())
  return { test, handle, fake, dataDir }
}

async function approve(test: TestApp, approvalId: string, decision: 'once' | 'deny' | 'all_for_run', reason?: string) {
  return test.post<{ approval: ApprovalView; affectedApprovalIds: string[] }>(`/api/v1/approvals/${approvalId}/decisions`, { decision, ...(reason ? { reason } : {}) })
}

describe('A01/A02：Git 初始化审批、拒绝与全局唯一运行', () => {
  it('普通目录绑定 → 未初始化不可启动 → 拒绝初始化保持原状 → 批准一次 git init → 可启动；第二工作区同时创建返回 RUN_BUSY', async () => {
    const dir = await makeTempDir('sew-nogit-')
    cleanups.push(async () => removeTempDir(dir))
    writeFileSync(join(dir, 'hello.txt'), 'hi\n')
    const repo2 = await makeTempGitRepo({ files: { 'README.md': '# second\n' } })
    cleanups.push(async () => removeTempDir(repo2))
    const { test, handle } = await freshApp([
      // 首个运行进入澄清后等待；第二个运行创建被拒
      { when: { role: 'host', phase: 'clarify' }, response: { text: '', toolCalls: [{ name: 'ask_user', arguments: { questions: [{ key: 'q1', prompt: '做多大范围？', kind: 'text', required: true }] } }] } },
    ])

    // 绑定非 Git 目录
    const bind = await test.post<{ workspace: { workspaceId: string; gitReady: boolean; gitState: string; realRoot: string } }>('/api/v1/workspaces', { path: dir, name: 'plain' })
    expect(bind.status).toBe(201)
    const wsPlain = bind.json.workspace
    expect(wsPlain.gitReady).toBe(false)
    expect(wsPlain.gitState).toBe('not_repo')

    // 未初始化不能启动，且不留下空运行（不占用名额）
    const rejected = await test.request('POST', '/api/v1/runs', { workspaceId: wsPlain.workspaceId, idea: '做个预约系统' })
    expect(rejected.status).toBe(409)
    expect((rejected.json as { code: string }).code).toBe('GIT_NOT_READY')
    expect(handle.store.listRunsRaw()).toHaveLength(0)
    expect((await test.get<{ active: unknown }>('/api/v1/runs/active')).active).toBeNull()

    // 初始化审批：全局待办里可见，无 runId、有 workspaceId；init 不允许 all_for_run
    const initReq = await test.post<{ approvalId: string; state: string }>(`/api/v1/workspaces/${wsPlain.workspaceId}/init-requests`, {})
    expect(initReq.status).toBe(201)
    expect(initReq.json.state).toBe('pending')
    const approvalId = initReq.json.approvalId
    const pending = await test.get<{ items: ApprovalView[] }>('/api/v1/approvals?state=pending')
    const initApproval = pending.items.find((a) => a.approvalId === approvalId)!
    expect(initApproval).toMatchObject({ kind: 'init', state: 'pending', workspaceId: wsPlain.workspaceId })
    expect(initApproval.runId).toBeUndefined()
    expect(initApproval.command).toBe('git init')
    const badAll = await test.request('POST', `/api/v1/approvals/${approvalId}/decisions`, { decision: 'all_for_run' })
    expect(badAll.status).toBe(422)
    // 拒绝初始化：命令不执行、目录保持原状、仍不能启动
    const denied = await approve(test, approvalId, 'deny', '暂不初始化')
    expect(denied.json.approval.state).toBe('denied')
    expect(existsSync(join(dir, '.git'))).toBe(false)
    const stillNotReady = await test.request('POST', '/api/v1/runs', { workspaceId: wsPlain.workspaceId, idea: '做个预约系统' })
    expect(stillNotReady.status).toBe(409)
    // 再次请求初始化 → 批准一次 → 无提交的空 Git 根
    const initReq2 = await test.post<{ approvalId: string }>(`/api/v1/workspaces/${wsPlain.workspaceId}/init-requests`, {})
    const approved = await approve(test, initReq2.json.approvalId, 'once')
    expect(approved.json.approval.state).toBe('consumed')
    expect(existsSync(join(dir, '.git'))).toBe(true)
    const wsAfter = (await test.get<{ items: Array<{ workspaceId: string; gitReady: boolean; head: string | null }> }>('/api/v1/workspaces')).items.find((w) => w.workspaceId === wsPlain.workspaceId)!
    expect(wsAfter.gitReady).toBe(true)
    expect(wsAfter.head).toBeNull() // 无提交也有效
    // 同一审批不能再次决定
    const again = await test.request('POST', `/api/v1/approvals/${initReq2.json.approvalId}/decisions`, { decision: 'once' })
    expect(again.status).toBe(409)

    // 批准后进入澄清；A02：另一工作区同时创建 → RUN_BUSY，等待/暂停时仍占用名额
    const runId = await createRun(test, wsPlain.workspaceId, '做个预约系统')
    const snap = await test.waitFor(runId, (s) => s.phase === 'clarify' && s.interactions.some((i) => i.state === 'open'), { label: 'clarify' })
    expect(snap.status).toBe('waiting')
    const ws2 = await bindWorkspace(test, repo2, 'second')
    const busy = await test.request('POST', '/api/v1/runs', { workspaceId: ws2, idea: '另一个项目' })
    expect(busy.status).toBe(409)
    expect((busy.json as { code: string; details: { runId: string } }).code).toBe('RUN_BUSY')
    expect((busy.json as { details: { runId: string } }).details.runId).toBe(runId)
    // 暂停仍占名额
    const paused = await test.post<{ status: string }>(`/api/v1/runs/${runId}/pause`, { expectedVersion: snap.version, reason: '临时暂停' })
    expect(paused.status).toBe(202)
    expect(paused.json.status).toBe('paused')
    const busy2 = await test.request('POST', '/api/v1/runs', { workspaceId: ws2, idea: '另一个项目' })
    expect(busy2.status).toBe(409)
    expect((busy2.json as { code: string }).code).toBe('RUN_BUSY')
    // 暂停时不能回答表单；恢复后可回答
    const inter = snap.interactions.find((i) => i.state === 'open')!
    const whilePaused = await test.request('POST', `/api/v1/runs/${runId}/interactions/${inter.interactionId}/answers`, { kind: 'clarification', expectedVersion: inter.version, payload: { answers: { q1: 'x' } } })
    expect(whilePaused.status).toBe(409)
    const resumed = await test.post<{ status: string }>(`/api/v1/runs/${runId}/resume`, { expectedVersion: (await test.snapshot(runId)).version })
    expect(resumed.status).toBe(202)
    // 恢复后同一待办仍有效（版本未变）
    const afterResume = await answer(test, runId, inter.interactionId, 'clarification', { answers: { q1: '只做预约与审批' } })
    expect(afterResume.status).toBe(200)
    // 取消后释放名额
    const cancelled = await test.post<{ status: string }>(`/api/v1/runs/${runId}/cancel`, { expectedVersion: (await test.snapshot(runId)).version, reason: '测试结束' })
    expect(cancelled.status).toBe(202)
    expect(cancelled.json.status).toBe('cancelled')
    const run2 = await test.request('POST', '/api/v1/runs', { workspaceId: ws2, idea: '另一个项目' })
    expect(run2.status).toBe(201)
  })
})

// ───────────────────────── Shell 审批流程脚本 ─────────────────────────

const SHELL_FLOW_STEPS: FakeStep[] = [
  { when: { role: 'host', phase: 'clarify' }, response: { text: '', toolCalls: [{ name: 'ask_user', arguments: { questions: [{ key: 'approval', prompt: '是否需要管理员审批？', kind: 'single', options: [{ id: 'yes', label: '需要' }, { id: 'no', label: '不需要' }], required: true }] } }] } },
  { when: { role: 'host', phase: 'propose', includes: '用户已回答澄清' }, response: { text: '## 方案 A：按设备预约并审批\n\n- 目标：设备预约与管理员审批。\n- 推荐理由：符合需求。' } },
  { when: { role: 'host', phase: 'propose' }, response: { text: '', toolCalls: [{ name: 'present_proposals', arguments: { items: [{ id: 'A', title: '方案 A', blockId: 'b1' }] } }] } },
  { when: { role: 'host', phase: 'roster' }, response: { text: '', toolCalls: [{ name: 'select_participants', arguments: { roleRefs: ['architect'], agenda: [{ title: '审批模型', question: '审批如何保证互斥？' }] } }] } },
  { when: { role: 'host', phase: 'open_topic' }, response: { text: '', toolCalls: [{ name: 'open_topic', arguments: { topicId: 'TP-1-1', question: '审批如何保证互斥？', orderedAgentIds: ['role-architect'] } }] } },
  { when: { role: 'discussant', agentId: 'role-architect', phase: 'speak' }, response: { text: '架构师：使用事务与唯一约束保证同一时段只有一条获批记录。' } },
  { when: { role: 'host', phase: 'summarize_round' }, response: { text: '第 1 轮总结：同意以事务与唯一约束保证互斥，已收敛。', toolCalls: [{ name: 'finish_round', arguments: { consensus: ['事务与唯一约束保证互斥'], openIssues: [], outcome: 'converged' } }] } },
  { when: { role: 'host', phase: 'requirements' }, response: { text: REQ_MD, toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'requirements', blockIds: ['b3'] } }] } },
  { when: { role: 'reviewer_requirements', phase: 'review_req' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'requirements-v1', issues: [] } }] } },
  { when: { role: 'design_author', phase: 'design' }, response: { text: DESIGN_MD, toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'design', blockIds: ['b1'], baseVersion: 'requirements-v1' } }] } },
  { when: { role: 'orchestrator', phase: 'plan' }, response: { text: '', toolCalls: [{ name: 'submit_task_plan', arguments: { tasks: [
    { taskId: 'T-01', title: '准备共享与基线文件', objective: '写入类型与初始日历文件', requirements: ['REQ-01'], designRefs: ['DES-01'], dependencies: [], ownerAgentId: 'worker-base', readPaths: [], writePaths: ['src/shared/', 'src/web/'], handoff: '提供 types.ts 与 calendar.ts 初版' },
    { taskId: 'T-02', title: '审批服务与命令', objective: '实现服务并运行受控命令', requirements: ['REQ-02'], designRefs: ['DES-02'], dependencies: ['T-01'], ownerAgentId: 'worker-shell', readPaths: ['src/web/'], writePaths: ['src/server/', 'src/web/', 'shell-runs.log'], handoff: '提供服务实现与更新后的日历文件' },
    { taskId: 'T-03', title: '界面页面', objective: '实现独立页面组件', requirements: ['REQ-03'], designRefs: ['DES-03'], dependencies: ['T-01'], ownerAgentId: 'worker-ui', readPaths: ['src/shared/'], writePaths: ['src/ui/'], handoff: '提供页面组件' },
  ] } }] } },
  // T-01：写两个文件
  { when: { role: 'executor', agentId: 'worker-base', phase: 'execute' }, response: { text: '开始 T-01。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-1', understoodScope: ['src/shared/', 'src/web/'] } }] } },
  { when: { role: 'executor', agentId: 'worker-base', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'src/shared/types.ts', content: 'export type BookingStatus = "pending" | "approved" | "rejected"\n' } }] } },
  { when: { role: 'executor', agentId: 'worker-base', phase: 'execute', lastToolName: 'write' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'src/web/calendar.ts', content: 'export const initialCalendar = true\n' } }] } },
  { when: { role: 'executor', agentId: 'worker-base', phase: 'execute' }, response: { text: '', toolCalls: [{ name: 'handoff', arguments: { changedPaths: ['src/shared/types.ts', 'src/web/calendar.ts'], summary: '新增类型与日历初版' } }] } },
  // T-03（独立于审批）：读共享类型 → 写页面 → 交接
  { when: { role: 'executor', agentId: 'worker-ui', phase: 'execute' }, response: { text: '开始 T-03。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-4', understoodScope: ['src/ui/'] } }] } },
  { when: { role: 'executor', agentId: 'worker-ui', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'read', arguments: { path: 'src/shared/types.ts' } }] } },
  { when: { role: 'executor', agentId: 'worker-ui', phase: 'execute', lastToolName: 'read' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'src/ui/page.ts', content: 'export const pageTitle = "预约与审批"\n' } }] } },
  { when: { role: 'executor', agentId: 'worker-ui', phase: 'execute', lastToolName: 'write' }, response: { text: '页面组件完成。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: ['src/ui/page.ts'], summary: '新增 src/ui/page.ts 页面组件' } }] } },
  // T-02：确认 → 读日历 → 命令 1（待批）→ 批准后编辑（旧凭据失效）→ 重读 → 再编辑 → 命令 2（被拒）→ 交接
  { when: { role: 'executor', agentId: 'worker-shell', phase: 'execute' }, response: { text: '开始 T-02。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-3', understoodScope: ['src/server/', 'src/web/'] } }] } },
  { when: { role: 'executor', agentId: 'worker-shell', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'read', arguments: { path: 'src/web/calendar.ts' } }] } },
  { when: { role: 'executor', agentId: 'worker-shell', phase: 'execute', lastToolName: 'read', includes: 'initialCalendar' }, response: { text: '', toolCalls: [{ name: 'shell', arguments: { command: 'echo run-1 >> shell-runs.log', purpose: '记录一次受控命令执行', cwd: '.' } }] } },
  // 命令结束（epoch 变化）后用旧读取凭据编辑 → STALE_FILE；重读后再次编辑成功（审批后以新回合恢复，上下文以工具结果区分）
  { when: { role: 'executor', agentId: 'worker-shell', phase: 'execute', includes: '命令执行成功' }, response: { text: '', toolCalls: [{ name: 'edit', arguments: { path: 'src/web/calendar.ts', oldText: 'export const initialCalendar = true\n', newText: 'export const initialCalendar = true\nexport const calendarStatus = "approved"\n' } }] } },
  { when: { role: 'executor', agentId: 'worker-shell', phase: 'execute', lastToolName: 'edit' }, response: { text: '', toolCalls: [{ name: 'read', arguments: { path: 'src/web/calendar.ts' } }] } },
  { when: { role: 'executor', agentId: 'worker-shell', phase: 'execute', lastToolName: 'read' }, response: { text: '', toolCalls: [{ name: 'edit', arguments: { path: 'src/web/calendar.ts', oldText: 'export const initialCalendar = true\n', newText: 'export const initialCalendar = true\nexport const calendarStatus = "pending-or-approved"\n' } }] } },
  // 第二条命令（可选检查）被用户拒绝 → 不启动，仍可完成交接（拒绝后以新回合恢复，历史含 APPROVAL_DENIED）
  { when: { role: 'executor', agentId: 'worker-shell', phase: 'execute', lastToolName: 'edit' }, response: { text: '', toolCalls: [{ name: 'shell', arguments: { command: 'echo never >> shell-runs.log', purpose: '验证拒绝后不启动命令', cwd: '.' } }] } },
  { when: { role: 'executor', agentId: 'worker-shell', phase: 'execute', includes: 'APPROVAL_DENIED' }, response: { text: '用户拒绝了第二条命令，该命令不是必需步骤；任务其余改动已完成。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: ['src/server/service.ts', 'src/web/calendar.ts'], summary: '新增服务实现并更新日历文件；第二条可选命令被拒绝未执行' } }] } },
  { when: { role: 'orchestrator', phase: 'summarize_execution' }, response: { text: '执行总结：T-01/T-02/T-03 完成；一条受控命令已执行，另一条被用户拒绝未执行；未执行测试。' } },
  { when: { role: 'reviewer_code', phase: 'review_code' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'CS-2', issues: [] } }] } },
]

async function driveShellFlow(test: TestApp, runId: string): Promise<RunSnapshot> {
  let snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'clarification' && i.state === 'open'), { label: 'clarify' })
  await answer(test, runId, snap.interactions.find((i) => i.kind === 'clarification')!.interactionId, 'clarification', { answers: { approval: 'yes' } })
  snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'proposal' && i.state === 'open'), { label: 'proposal' })
  await answer(test, runId, snap.interactions.find((i) => i.kind === 'proposal')!.interactionId, 'proposal', { action: 'select', proposalId: 'A' })
  // 等待第一条 shell 审批待批
  snap = await test.waitFor(runId, (s) => s.approvals.some((a) => a.state === 'pending' && a.kind === 'shell'), { label: 'shell approval pending' })
  return snap
}

describe('A14/A15/A24：Shell 逐条审批、拒绝不执行、命令后扫描与读取凭据失效', () => {
  it('T-02 命令待批时 T-03 独立完成；批准一次执行命令并重新扫描；旧读取凭据失效后需重读；拒绝的命令不启动；交付记录保留未执行证据', async () => {
    const repo = await makeTempGitRepo({ files: { 'README.md': '# shell flow\n', 'src/shared/types.ts': 'export const existing = 1\n' } })
    cleanups.push(async () => removeTempDir(repo))
    const { test, handle, fake } = await freshApp(SHELL_FLOW_STEPS)
    const ws = await bindWorkspace(test, repo, 'shellflow')
    const runId = await createRun(test, ws, '做个设备预约系统')
    let snap = await driveShellFlow(test, runId)

    // T-02 的 shell 审批待批；此时 T-03 仍继续并完成（不冲突任务可继续）
    const pendingApproval = snap.approvals.find((a) => a.state === 'pending' && a.kind === 'shell')!
    expect(pendingApproval.agentId).toBe('worker-shell')
    expect(pendingApproval.taskId).toBe('T-02')
    expect(pendingApproval.command).toBe('echo run-1 >> shell-runs.log')
    expect(pendingApproval.purpose).toContain('受控命令')
    snap = await test.waitFor(runId, (s) => s.tasks.find((t) => t.taskId === 'T-03')?.status === 'done', { label: 'T-03 done while approval pending' })
    expect(snap.tasks.find((t) => t.taskId === 'T-02')?.status).toBe('waiting_approval')
    // 审批待批期间命令尚未执行，日志文件不存在
    expect(existsSync(join(repo, 'shell-runs.log'))).toBe(false)
    // 待批时运行可能处于 waiting（无其他可执行工作）；待办由 approvals 派生
    expect(['active', 'waiting']).toContain(snap.status)
    // 审批列表：按 runId 过滤能取到原始命令
    const approvalList = await test.get<{ items: ApprovalView[] }>(`/api/v1/approvals?runId=${runId}&state=pending`)
    expect(approvalList.items.map((a) => a.approvalId)).toEqual([pendingApproval.approvalId])
    // 重复决定/旧页面复制请求：伪造 approval id 返回 404；已处理后再决定返回 409
    const fakeDecision = await test.request('POST', '/api/v1/approvals/AP-9999/decisions', { decision: 'once' })
    expect(fakeDecision.status).toBe(404)

    // 批准一次：命令执行，审批 consumed，工具结果回传，T-02 继续执行
    const decided = await approve(test, pendingApproval.approvalId, 'once')
    expect(decided.json.approval.state).toBe('granted')
    expect(decided.json.affectedApprovalIds).toEqual([pendingApproval.approvalId])
    const dup = await test.request('POST', `/api/v1/approvals/${pendingApproval.approvalId}/decisions`, { decision: 'once' })
    expect(dup.status).toBe(409)

    // 第二条命令待批（由 worker-shell 在第一次命令成功后发起）：拒绝 → 不启动
    try {
      snap = await test.waitFor(runId, (s) => s.approvals.filter((a) => a.state === 'pending' && a.kind === 'shell').length === 1, { label: 'second approval pending' })
    } catch (e) {
      snap = await test.snapshot(runId)
      const tl = await test.get<{ items: Array<{ seq: number; kind: string; summary: string }> }>(`/api/v1/runs/${runId}/history/timeline?afterSeq=${Math.max(0, snap.lastSeq - 30)}&limit=100`)
      console.error('TIMELINE:', tl.items.map((i) => `${i.seq} ${i.kind}: ${i.summary}`).join('\n'))
      const tcs = handle.store.listToolCallsByRun(runId).filter((t) => t.sessionId.includes('worker-shell'))
      console.error('SHELL_TOOLS:', JSON.stringify(tcs.map((t) => ({ name: t.name, status: t.status, err: t.errorCode }))))
      console.error('REQS:', fake.requests.filter((r) => r.meta.agentId === 'worker-shell').map((r) => `${r.index} lastTool=${r.lastToolName ?? '-'} last=${r.lastContent.slice(0, 100).replace(/\n/g, ' ')}`).join('\n'))
      throw e
    }
    const secondPending = snap.approvals.find((a) => a.state === 'pending' && a.kind === 'shell')!
    expect(secondPending.approvalId).not.toBe(pendingApproval.approvalId)
    expect(secondPending.command).toBe('echo never >> shell-runs.log')
    // 第一条已执行一次
    expect(readFileSync(join(repo, 'shell-runs.log'), 'utf8')).toBe(process.platform === 'win32' ? 'run-1 \r\n' : 'run-1\n')
    const denied = await approve(test, secondPending.approvalId, 'deny', '可选命令不需要')
    expect(denied.json.approval.state).toBe('denied')
    expect(denied.json.approval.reason).toBe('可选命令不需要')

    // 等待交付
    snap = await test.waitFor(runId, (s) => s.status === 'completed' || s.status === 'paused', { label: 'terminal', timeoutMs: 12000 })
    if (snap.status !== 'completed') {
      const tl = await test.get<{ items: Array<{ seq: number; summary: string }> }>(`/api/v1/runs/${runId}/history/timeline?afterSeq=${Math.max(0, snap.lastSeq - 20)}&limit=100`)
      console.error('TIMELINE:', tl.items.map((i) => `${i.seq} ${i.summary}`).join('\n'))
    }
    expect(snap.status).toBe('completed')

    // 命令只执行了一次；被拒绝的命令从未启动
    expect(readFileSync(join(repo, 'shell-runs.log'), 'utf8')).toBe(process.platform === 'win32' ? 'run-1 \r\n' : 'run-1\n')
    // 审批状态：一条 consumed、一条 denied；无 pending
    const finalApprovals = await test.get<{ items: ApprovalView[] }>(`/api/v1/approvals?runId=${runId}`)
    expect(finalApprovals.items.map((a) => `${a.command.split(' ')[1]}:${a.state}`).sort()).toEqual(['never:denied', 'run-1:consumed'])
    // 命令表记录真实退出码与状态
    const commands = handle.store.listCommands(runId)
    expect(commands).toHaveLength(1)
    expect(commands[0]).toMatchObject({ state: 'exited', exitCode: 0 })
    // 读取凭据失效证据：命令结束后扫描清空读取凭据，worker-shell 用旧凭据 edit 被拒（READ_REQUIRED），重读后成功
    const toolCalls = handle.store.listToolCallsByRun(runId).filter((t) => t.sessionId.includes('worker-shell'))
    const editCalls = toolCalls.filter((t) => t.name === 'edit')
    expect(editCalls).toHaveLength(2)
    expect(editCalls[0]!.status).toBe('error')
    expect(editCalls[0]!.errorCode).toBe('READ_REQUIRED')
    expect(editCalls[1]!.status).toBe('ok')
    // 最终工作树内容
    expect(readFileSync(join(repo, 'src/web/calendar.ts'), 'utf8')).toContain('pending-or-approved')
    expect(readFileSync(join(repo, 'src/ui/page.ts'), 'utf8')).toContain('预约与审批')
    // 变更来源：agent 写入与 command 写入分别归因；命令后扫描生成 CS-2
    expect(snap.changes.at(-1)!.changeSetId).toBe('CS-2')
    const lastFiles = snap.changes.at(-1)!.files
    expect(lastFiles.find((f) => f.path === 'shell-runs.log')?.source).toBe('command')
    expect(lastFiles.find((f) => f.path === 'src/web/calendar.ts')?.source).toBe('agent')
    // 交付：命令记录可追溯（未执行测试）；拒绝不影响可选步骤完成
    expect(snap.deliveries).toHaveLength(1)
    expect(snap.deliveries[0]!.verification.testsRun).toBe(false)
    expect(snap.deliveries[0]!.changeSetId).toBe('CS-2')
  })
})

// 极简 shell 流程：两个并行任务各自发起命令，用于 all_for_run
const ALL_APPROVE_STEPS: FakeStep[] = [
  { when: { role: 'host', phase: 'clarify' }, response: { text: '', toolCalls: [{ name: 'ask_user', arguments: { questions: [{ key: 'q', prompt: '确认范围？', kind: 'text', required: true }] } }] } },
  { when: { role: 'host', phase: 'propose', includes: '用户已回答澄清' }, response: { text: '## 方案 A：单任务执行\n\n- 目标：演示全部批准。\n- 推荐理由：简洁。' } },
  { when: { role: 'host', phase: 'propose' }, response: { text: '', toolCalls: [{ name: 'present_proposals', arguments: { items: [{ id: 'A', title: '方案 A', blockId: 'b1' }] } }] } },
  { when: { role: 'host', phase: 'roster' }, response: { text: '', toolCalls: [{ name: 'select_participants', arguments: { roleRefs: ['architect'], agenda: [{ title: '执行方式', question: '如何并行？' }] } }] } },
  { when: { role: 'host', phase: 'open_topic' }, response: { text: '', toolCalls: [{ name: 'open_topic', arguments: { topicId: 'TP-1-1', question: '如何并行？', orderedAgentIds: ['role-architect'] } }] } },
  { when: { role: 'discussant', agentId: 'role-architect', phase: 'speak' }, response: { text: '架构师：两个独立目录可并行。' } },
  { when: { role: 'host', phase: 'summarize_round' }, response: { text: '总结：两个任务可并行。', toolCalls: [{ name: 'finish_round', arguments: { consensus: ['两个独立任务并行'], openIssues: [], outcome: 'converged' } }] } },
  { when: { role: 'host', phase: 'requirements' }, response: { text: REQ_MD, toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'requirements', blockIds: ['b3'] } }] } },
  { when: { role: 'reviewer_requirements', phase: 'review_req' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'requirements-v1', issues: [] } }] } },
  { when: { role: 'design_author', phase: 'design' }, response: { text: DESIGN_MD, toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'design', blockIds: ['b1'], baseVersion: 'requirements-v1' } }] } },
  { when: { role: 'orchestrator', phase: 'plan' }, response: { text: '', toolCalls: [{ name: 'submit_task_plan', arguments: { tasks: [
    { taskId: 'T-01', title: '任务 A', objective: '运行命令 A', requirements: ['REQ-01'], designRefs: ['DES-01'], dependencies: [], ownerAgentId: 'worker-a', readPaths: [], writePaths: ['src/a/'], handoff: '完成 A' },
    { taskId: 'T-02', title: '任务 B', objective: '运行命令 B', requirements: ['REQ-02'], designRefs: ['DES-02'], dependencies: [], ownerAgentId: 'worker-b', readPaths: [], writePaths: ['src/b/'], handoff: '完成 B' },
  ] } }] } },
  { when: { role: 'executor', agentId: 'worker-a', phase: 'execute' }, response: { text: '开始 A。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-1', understoodScope: ['src/a/'] } }] } },
  { when: { role: 'executor', agentId: 'worker-a', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'shell', arguments: { command: "node -e \"const fs=require('fs');fs.mkdirSync('src/a',{recursive:true});fs.appendFileSync('src/a/all.log','all-a')\"", purpose: '执行任务 A 的命令', cwd: '.' } }] } },
  { when: { role: 'executor', agentId: 'worker-a', phase: 'execute', includes: 'all-a' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'src/a/a.ts', content: 'export const a = 1\n' } }] } },
  { when: { role: 'executor', agentId: 'worker-a', phase: 'execute', lastToolName: 'write' }, response: { text: 'A 完成。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: ['src/a/a.ts'], summary: 'A 完成' } }] } },
  { when: { role: 'executor', agentId: 'worker-b', phase: 'execute' }, response: { text: '开始 B。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-2', understoodScope: ['src/b/'] } }] } },
  { when: { role: 'executor', agentId: 'worker-b', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'shell', arguments: { command: "node -e \"const fs=require('fs');fs.mkdirSync('src/b',{recursive:true});fs.appendFileSync('src/b/all.log','all-b')\"", purpose: '执行任务 B 的命令', cwd: '.' } }] } },
  { when: { role: 'executor', agentId: 'worker-b', phase: 'execute', includes: 'all-b' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'src/b/b.ts', content: 'export const b = 2\n' } }] } },
  { when: { role: 'executor', agentId: 'worker-b', phase: 'execute', lastToolName: 'write' }, response: { text: 'B 完成。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: ['src/b/b.ts'], summary: 'B 完成' } }] } },
  { when: { role: 'orchestrator', phase: 'summarize_execution' }, response: { text: '执行总结：A、B 两个任务并行完成，两条命令均按全部批准执行；未执行测试。' } },
  { when: { role: 'reviewer_code', phase: 'review_code' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'CS-3', issues: [] } }] } },
  // 新运行：仅澄清后取消
  { when: { role: 'host', phase: 'clarify' }, response: { text: '', toolCalls: [{ name: 'ask_user', arguments: { questions: [{ key: 'q', prompt: '新运行确认？', kind: 'text', required: true }] } }] } },
]

describe('A15：本次运行全部批准（all_for_run）与运行级策略', () => {
  it('开启全部批准后当前待批自动批准并逐个执行；新运行恢复逐条确认；Policy 接口可切换并影响待批', async () => {
    const repo = await makeTempGitRepo({ files: { 'README.md': '# all approve\n' } })
    cleanups.push(async () => removeTempDir(repo))
    const { test, handle } = await freshApp(ALL_APPROVE_STEPS)
    const ws = await bindWorkspace(test, repo, 'allflow')
    const runId = await createRun(test, ws, '做个并行任务系统')
    let snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'clarification' && i.state === 'open'), { label: 'clarify' })
    await answer(test, runId, snap.interactions.find((i) => i.kind === 'clarification')!.interactionId, 'clarification', { answers: { q: '两个任务都做' } })
    snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'proposal' && i.state === 'open'), { label: 'proposal' })
    await answer(test, runId, snap.interactions.find((i) => i.kind === 'proposal')!.interactionId, 'proposal', { action: 'select', proposalId: 'A' })
    // 两个任务并行，各自发起 shell → 两条待批
    snap = await test.waitFor(runId, (s) => s.approvals.filter((a) => a.state === 'pending' && a.kind === 'shell').length === 2, { label: 'two pending approvals' })
    const pendingIds = snap.approvals.filter((a) => a.state === 'pending').map((a) => a.approvalId).sort()
    expect(pendingIds).toHaveLength(2)
    expect(existsSync(join(repo, 'all-runs.log'))).toBe(false)
    // 对其中一条选择 all_for_run：当前待批全部批准并自动执行
    const target = pendingIds[0]!
    const res = await approve(test, target, 'all_for_run')
    expect(res.json.approval.state).toBe('granted')
    expect(res.json.affectedApprovalIds.sort()).toEqual(pendingIds)
    // 运行级策略变为 allow_all
    snap = await test.waitFor(runId, (s) => s.config.shellPolicy === 'allow_all', { label: 'policy allow_all' })
    try {
      snap = await test.waitFor(runId, (s) => s.status === 'completed' || s.status === 'paused', { label: 'terminal', timeoutMs: 12000 })
    } catch (e) {
      snap = await test.snapshot(runId)
      const tl = await test.get<{ items: Array<{ seq: number; kind: string; summary: string }> }>(`/api/v1/runs/${runId}/history/timeline?afterSeq=${Math.max(0, snap.lastSeq - 25)}&limit=100`)
      console.error('TIMELINE3:', tl.items.map((i) => `${i.seq} ${i.kind}: ${i.summary}`).join('\n'))
      console.error('APPROVALS3:', JSON.stringify((await test.get<{ items: ApprovalView[] }>(`/api/v1/approvals?runId=${runId}`)).items.map((a) => ({ id: a.approvalId, state: a.state, task: a.taskId, cmd: a.command }))))
      console.error('CMDS3:', JSON.stringify(handle.store.listCommands(runId).map((c) => ({ id: c.commandId, state: c.state, t: c.taskId, approval: c.approvalId }))))
      console.error('OUTBOX3:', JSON.stringify(handle.store.listOutbox(runId).map((o) => ({ kind: o.kind, state: o.state, p: o.payload }))))
      throw e
    }
    expect(snap.status).toBe('completed')
    // 两条命令均执行一次，且都写入各自任务的写入范围内
    expect(readFileSync(join(repo, 'src/a/all.log'), 'utf8').trim()).toBe('all-a')
    expect(readFileSync(join(repo, 'src/b/all.log'), 'utf8').trim()).toBe('all-b')
    expect(handle.store.listCommands(runId).filter((c) => c.state === 'exited')).toHaveLength(2)
    // 审批均为自动/全部批准，无 pending
    const approvals = await test.get<{ items: ApprovalView[] }>(`/api/v1/approvals?runId=${runId}`)
    expect(approvals.items.every((a) => a.state === 'consumed')).toBe(true)
    expect(approvals.items.every((a) => a.auto === true)).toBe(true)

    // 新运行：默认逐条确认（ask），不继承上次 allow_all
    const run2 = await createRun(test, ws, '第二个运行')
    snap = await test.waitFor(run2, (s) => s.phase === 'clarify' && s.interactions.some((i) => i.state === 'open'), { label: 'run2 clarify' })
    expect(snap.config.shellPolicy).toBe('ask')
    // 取消第二个运行释放名额
    await test.post(`/api/v1/runs/${run2}/cancel`, { expectedVersion: snap.version, reason: '清理' })
  })
})
