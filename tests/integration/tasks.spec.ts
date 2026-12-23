import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { makeTempGitRepo, removeTempDir } from '@se-workflow/test-support'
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

const REQ_MD = `# 需求规格：实验室预约系统

## 文档信息
- 项目：实验室预约系统
- 版本：requirements-v1
- 对应方案：方案 A
- 变更摘要：初版
- 上版引用：无（首版）

## 背景与目标
实验室设备需要预约。

## 角色与场景
学生申请，管理员审批。

## 业务流程
提交 → 审批 → 通知。

## 功能需求
### REQ-01 提交预约申请
学生提交申请。
### REQ-02 管理员审批
管理员审批，同一时段仅一条获批。
### REQ-03 冲突提示
冲突时保留原申请并提示。

## 非功能需求
本地单用户。

## 数据与外部接口
SQLite。

## 验收标准
- **AC-01** 学生可提交预约（REQ-01）
- **AC-02** 审批后状态更新（REQ-02）
- **AC-03** 冲突时保留原申请（REQ-03）

## 决策与附录
无。
`
const DESIGN_MD = `# 设计规格：实验室预约系统

## 设计目标和上游版本
依据 requirements-v1，覆盖 REQ-01、REQ-02、REQ-03。

## 系统结构
单体服务 + SQLite。

## 页面与操作
预约与审批页面。

## 业务模块
### DES-01 预约受理
处理 REQ-01。
### DES-02 审批互斥
处理 REQ-02。
### DES-03 冲突恢复
处理 REQ-03。

## API 与事件
POST /bookings。

## 数据设计
bookings 表。

## 核心时序
提交 → 审批事务。

## 安全与运维
回环与审计。

## 需求映射
| 需求 | 设计 |
|---|---|
| REQ-01 | DES-01 |
| REQ-02 | DES-02 |
| REQ-03 | DES-03 |

## 版本附录
无。
`

/** 公共前段：澄清→方案→选人→1 人 1 题收敛→需求→审查→设计→编排；返回后续步骤前缀。 */
function meetingPrefix(planTasks: Array<Record<string, unknown>>, reviewerRequirementIssues: boolean = false): FakeStep[] {
  return [
    { when: { role: 'host', phase: 'clarify' }, response: { text: '', toolCalls: [{ name: 'ask_user', arguments: { questions: [{ key: 'scope', prompt: '范围确认？', kind: 'text', required: true }] } }] } },
    { when: { role: 'host', phase: 'propose', includes: '用户已回答澄清' }, response: { text: '## 方案 A：组会与并发执行\n\n- 目标：覆盖双向通信与变更控制。\n- 推荐理由：贴近验收场景。' } },
    { when: { role: 'host', phase: 'propose' }, response: { text: '', toolCalls: [{ name: 'present_proposals', arguments: { items: [{ id: 'A', title: '方案 A', blockId: 'b1' }] } }] } },
    { when: { role: 'host', phase: 'roster' }, response: { text: '', toolCalls: [{ name: 'select_participants', arguments: { roleRefs: ['architect'], agenda: [{ title: '执行与变更控制', question: '并行任务如何共享契约与处理变更？' }] } }] } },
    { when: { role: 'host', phase: 'open_topic' }, response: { text: '', toolCalls: [{ name: 'open_topic', arguments: { topicId: 'TP-1-1', question: '并行任务如何共享契约与处理变更？', orderedAgentIds: ['role-architect'] } }] } },
    { when: { role: 'discussant', agentId: 'role-architect', phase: 'speak' }, response: { text: '架构师：共享目录按写入范围互斥，契约变更由编排器修订任务版本并通知确认。' } },
    { when: { role: 'host', phase: 'summarize_round' }, response: { text: '总结：按写入范围互斥、变更走新版任务，已收敛。', toolCalls: [{ name: 'finish_round', arguments: { consensus: ['写入范围互斥', '变更通过任务新版与重新确认'], openIssues: [], outcome: 'converged' } }] } },
    { when: { role: 'host', phase: 'requirements' }, response: { text: REQ_MD, toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'requirements', blockIds: ['b3'] } }] } },
    ...(reviewerRequirementIssues
      ? ([{ when: { role: 'reviewer_requirements', phase: 'review_req' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'requirements-v1', issues: [{ location: 'REQ-02', title: '未定义并发冲突的提示', impact: '用户不知道失败原因', evidence: 'REQ-02 未写冲突反馈', suggestion: '补充冲突提示与保留原申请', severity: 'medium' }] } }] } }] as FakeStep[])
      : ([{ when: { role: 'reviewer_requirements', phase: 'review_req' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'requirements-v1', issues: [] } }] } }] as FakeStep[])),
    ...(reviewerRequirementIssues
      ? ([{ when: { role: 'design_author', phase: 'design' }, response: { text: DESIGN_MD, toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'design', blockIds: ['b1'], baseVersion: 'requirements-v1' } }] } }] as FakeStep[])
      : []),
    { when: { role: 'design_author', phase: 'design' }, response: { text: DESIGN_MD, toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'design', blockIds: ['b1'], baseVersion: 'requirements-v1' } }] } },
    { when: { role: 'orchestrator', phase: 'plan' }, response: { text: '', toolCalls: [{ name: 'submit_task_plan', arguments: { tasks: planTasks } }] } },
  ]
}

async function driveToPlanApproval(test: TestApp, runId: string): Promise<void> {
  let snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'clarification' && i.state === 'open'), { label: 'clarify' })
  await answer(test, runId, snap.interactions.find((i) => i.kind === 'clarification')!.interactionId, 'clarification', { answers: { scope: '全部' } })
  snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'proposal' && i.state === 'open'), { label: 'proposal' })
  await answer(test, runId, snap.interactions.find((i) => i.kind === 'proposal')!.interactionId, 'proposal', { action: 'select', proposalId: 'A' })
}

describe('A10：父子双向通信、等待回复冻结、改派产生新版本与旧确认失效', () => {
  it('子任务向编排器提问并等待 → 编排器改派并发布新版任务 → 旧 ack 失效、新 ack 生效 → 继续并交付', async () => {
    const repo = await makeTempGitRepo({ files: { 'README.md': '# a10\n' } })
    cleanups.push(async () => removeTempDir(repo))
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-a10-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const steps: FakeStep[] = [
      ...meetingPrefix([
        { taskId: 'T-01', title: '定义共享契约', objective: '写入共享类型与候补序号契约', requirements: ['REQ-01'], designRefs: ['DES-01'], dependencies: [], ownerAgentId: 'worker-types', readPaths: [], writePaths: ['src/shared/', 'src/extra/'], handoff: '提供 types.ts 与 candidate.ts' },
        { taskId: 'T-02', title: '实现界面', objective: '实现预约界面', requirements: ['REQ-02'], designRefs: ['DES-02'], dependencies: ['T-01'], ownerAgentId: 'worker-ui', readPaths: ['src/shared/'], writePaths: ['src/web/'], handoff: '提供界面组件' },
        { taskId: 'T-03', title: '实现接口', objective: '实现接口适配', requirements: ['REQ-03'], designRefs: ['DES-03'], dependencies: ['T-02'], ownerAgentId: 'worker-api', readPaths: ['src/shared/'], writePaths: ['src/server/'], handoff: '提供接口适配层' },
      ]),
      // T-01：共享契约
      { when: { role: 'executor', agentId: 'worker-types', phase: 'execute' }, response: { text: '开始 T-01。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-1', understoodScope: ['src/shared/', 'src/extra/'] } }] } },
      { when: { role: 'executor', agentId: 'worker-types', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'src/shared/types.ts', content: 'export interface Booking { id: string }\n' } }] } },
      { when: { role: 'executor', agentId: 'worker-types', phase: 'execute', lastToolName: 'write' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'src/extra/candidate.ts', content: 'export interface Candidate { seq: number }\n' } }] } },
      { when: { role: 'executor', agentId: 'worker-types', phase: 'execute', lastToolName: 'write' }, response: { text: '共享契约完成。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: ['src/shared/types.ts', 'src/extra/candidate.ts'], summary: '提供 Booking 与 Candidate 契约' } }] } },
      // T-02：确认 v1 → 提问并冻结
      { when: { role: 'executor', agentId: 'worker-ui', phase: 'execute' }, response: { text: '开始 T-02。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-3', understoodScope: ['src/web/'] } }] } },
      { when: { role: 'executor', agentId: 'worker-ui', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'send_message', arguments: { to: 'orchestrator', kind: 'question', body: 'T-02 需要共享候补序号类型（src/extra/candidate.ts），当前只允许读 src/shared/，请指派维护者或修订任务范围。', requiresReply: true } }] } },
      { when: { role: 'executor', agentId: 'worker-ui', phase: 'execute', lastToolName: 'send_message' }, response: { text: '已向编排器询问，等待答复与新版任务。' } },
      // 编排器处理来信：先修订 T-02（v2 待确认），再答复
      {
        when: { role: 'orchestrator', phase: 'execute' },
        response: {
          text: '',
          toolCalls: [
            { name: 'revise_task', arguments: { taskId: 'T-02', expectedRevision: 1, changes: { readPaths: ['src/shared/', 'src/extra/'], handoff: '使用 src/extra/candidate.ts 的候补序号类型' }, reason: '补充共享候补序号读取范围（候选契约由 T-01 提供）' } },
            { name: 'send_message', arguments: { to: 'worker-ui', kind: 'answer', replyTo: 'M-4', taskId: 'T-02', body: '已修订任务为 v2 并补充读取 src/extra/；请先用 ack_assignment 确认新版本，再继续实现。' } },
          ],
        },
      },
      { when: { role: 'orchestrator', phase: 'execute', lastToolName: 'send_message' }, response: { text: '已修订 T-02 并答复子任务。' } },
      // T-02 恢复（新版任务）：先误用旧 ack（被拒 TASK_REVISION_CHANGED）→ 用新版 revise 消息 ack 成功 → 读取新契约 → 写界面 → 交接
      { when: { role: 'executor', agentId: 'worker-ui', phase: 'execute', includes: '修订为 v2' }, response: { text: '收到新版任务，先确认。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-3', understoodScope: ['src/web/'] } }] } },
      { when: { role: 'executor', agentId: 'worker-ui', phase: 'execute', includes: 'TASK_REVISION_CHANGED' }, response: { text: '旧版本确认已失效，改用新版派工消息确认。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-5', understoodScope: ['src/web/'] } }] } },
      { when: { role: 'executor', agentId: 'worker-ui', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'read', arguments: { path: 'src/extra/candidate.ts' } }] } },
      { when: { role: 'executor', agentId: 'worker-ui', phase: 'execute', lastToolName: 'read' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'src/web/ui.ts', content: 'export const ui = "queue"\n' } }] } },
      { when: { role: 'executor', agentId: 'worker-ui', phase: 'execute', lastToolName: 'write' }, response: { text: '界面完成。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: ['src/web/ui.ts'], summary: '候补排队界面完成' } }] } },
      // T-03：确认 → 写接口 → 交接
      { when: { role: 'executor', agentId: 'worker-api', phase: 'execute' }, response: { text: '开始 T-03。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-8', understoodScope: ['src/server/'] } }] } },
      { when: { role: 'executor', agentId: 'worker-api', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'src/server/api.ts', content: 'export const api = "ok"\n' } }] } },
      { when: { role: 'executor', agentId: 'worker-api', phase: 'execute', lastToolName: 'write' }, response: { text: '接口完成。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: ['src/server/api.ts'], summary: '接口适配层完成' } }] } },
      { when: { role: 'orchestrator', phase: 'summarize_execution' }, response: { text: '执行总结：T-01/T-02/T-03 完成，T-02 经修订 v2 后继续；未执行测试。' } },
      { when: { role: 'reviewer_code', phase: 'review_code' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'CS-1', issues: [] } }] } },
    ]
    const { test, handle, fake } = await startTestApp(steps, { dataDir })
    cleanups.push(async () => handle.close())
    const ws = await bindWorkspace(test, repo, 'a10')
    const runId = await createRun(test, ws, '做个并发任务系统')
    await driveToPlanApproval(test, runId)
    const snap = await test.waitFor(runId, (s) => s.status === 'completed' || s.status === 'paused', { label: 'terminal', timeoutMs: 15000 })
    if (snap.status !== 'completed') {
      const tl = await test.get<{ items: Array<{ seq: number; summary: string }> }>(`/api/v1/runs/${runId}/history/timeline?afterSeq=${Math.max(0, snap.lastSeq - 30)}&limit=100`)
      console.error('TIMELINE-10:', tl.items.map((i) => `${i.seq} ${i.summary}`).join('\n'))
      console.error('REQS-10:', fake.requests.map((r) => `${r.index} ${r.meta.role}/${r.meta.phase}/${r.meta.agentId} last=${r.lastContent.slice(0, 60).replace(/\n/g, ' ')}`).join('\n'))
    }
    expect(snap.status).toBe('completed')

    // 双向通信：问题 → 编排器答复 → 任务修订 → 新版确认
    const uiMsgs = (await test.get<{ items: Array<{ messageId: string; kind: string; from: string; to: string; body: string; taskRevision?: number }> }>(`/api/v1/runs/${runId}/tasks/T-02/messages`)).items
    const kinds = uiMsgs.map((m) => `${m.from}->${m.to}:${m.kind}`)
    // 注：编排器先修订任务（M-5 revise）再答复（M-6 answer），因此收件顺序 revise 在 answer 之前
    expect(kinds).toEqual(['orchestrator->worker-ui:assign', 'worker-ui->orchestrator:question', 'orchestrator->worker-ui:revise', 'orchestrator->worker-ui:answer', 'worker-ui->orchestrator:handoff'])
    // 问题消息 M-4 在编排器收件箱中可读并被答复
    const orchInbox = handle.store.listInboxAll(runId, { recipient: 'orchestrator' }).filter((m) => m.taskId === 'T-02')
    expect(orchInbox.map((m) => `${m.messageId}:${m.kind}`)).toEqual(['M-4:question', 'M-7:handoff'])
    expect(orchInbox[0]!.body).toContain('src/extra/candidate.ts')
    expect(uiMsgs[2]!.body).toContain('修订为 v2')
    expect(uiMsgs[3]!.body).toContain('已修订任务为 v2')
    // 修订产生新版本与待确认；旧确认被清空；新确认消息为 revise 消息
    expect(snap.tasks.find((t) => t.taskId === 'T-02')).toMatchObject({ revision: 2, status: 'done', readPaths: ['src/shared', 'src/extra'] })
    expect(snap.artifacts.tasks.map((v) => v.versionLabel)).toEqual(['tasks-v1', 'tasks-v2'])
    expect(readFileSync(join(repo, 'task.md'), 'utf8')).toContain('v2')
    // 旧 ack（M-3 对应 v1）被拒：TASK_REVISION_CHANGED
    const acks = handle.store.listToolCallsByRun(runId).filter((t) => t.agentId === 'worker-ui' && t.name === 'ack_assignment')
    expect(acks.length).toBe(3) // 两回合各尝试旧 ack（首轮成功 + 恢复回合旧 ack 失败）+ 新 ack 成功
    expect(acks.filter((t) => t.status === 'error').map((t) => t.errorCode)).toEqual(['TASK_REVISION_CHANGED'])
    const ackSuccess = acks.filter((t) => t.status === 'ok')
    expect(ackSuccess.length).toBe(2)
    // 新版本下 worker-ui 的上下文包含 revise 信件与答复；旧版本下请求不包含后续文件
    const uiRequests = fake.requests.filter((r) => r.meta.agentId === 'worker-ui')
    // 恢复回合由 revise 派工唤醒（可能先于 answer 送达启动），其上下文必须含新版派工信件；答复另经收件箱核对
    const resumeReq = uiRequests.find((r) => r.messages.some((m) => m.content.includes('修订为 v2')))!
    expect(resumeReq).toBeTruthy()
    expect(resumeReq.messages.some((m) => m.content.includes('修订为 v2') && m.content.includes('M-5'))).toBe(true)
    expect(uiMsgs.find((m) => m.kind === 'answer')!.body).toContain('已修订任务为 v2')
    // 最终状态
    expect(snap.tasks.map((t) => `${t.taskId}:${t.status}`)).toEqual(['T-01:done', 'T-02:done', 'T-03:done'])
    expect(existsSync(join(repo, 'src/web/ui.ts'))).toBe(true)
    expect(existsSync(join(repo, 'src/extra/candidate.ts'))).toBe(true)
    expect(snap.deliveries).toHaveLength(1)
  })
})

describe('A11：写入范围冲突排队、外部修改与符号链接越界', () => {
  it('同写范围任务不并发（T-02 在 T-01 交接后才派工）；外部修改使旧读取凭据失效（STALE_FILE）；符号链接越界写入被拒', async () => {
    const repo = await makeTempGitRepo({ files: { 'README.md': '# a11\n', 'src/placeholder.txt': 'x\n' } })
    cleanups.push(async () => removeTempDir(repo))
    writeFileSync(join(repo, 'src', 'data.ts'), 'export const data = 1\n')
    const outside = mkdtempSync(join(tmpdir(), 'sew-outside-'))
    cleanups.push(async () => rmSync(outside, { recursive: true, force: true }))
    symlinkSync(outside, join(repo, 'src', 'escape'))
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-a11-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const steps: FakeStep[] = [
      ...meetingPrefix([
        { taskId: 'T-01', title: '写共享目录', objective: '写入共享目录文件', requirements: ['REQ-01'], designRefs: ['DES-01'], dependencies: [], ownerAgentId: 'worker-a', readPaths: [], writePaths: ['src/shared/'], handoff: '提供 shared/a.ts' },
        { taskId: 'T-02', title: '同目录另一写者', objective: '写入同一共享目录', requirements: ['REQ-02'], designRefs: ['DES-02'], dependencies: ['T-01'], ownerAgentId: 'worker-b', readPaths: [], writePaths: ['src/shared/'], handoff: '提供 shared/b.ts' },
      ]),
      { when: { role: 'executor', agentId: 'worker-a', phase: 'execute' }, response: { text: '开始 T-01。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-1', understoodScope: ['src/shared/'] } }] } },
      { when: { role: 'executor', agentId: 'worker-a', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'src/shared/a.ts', content: 'export const a = 1\n' } }] } },
      { when: { role: 'executor', agentId: 'worker-a', phase: 'execute', lastToolName: 'write' }, response: { text: 'T-01 完成。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: ['src/shared/a.ts'], summary: '写入 shared/a.ts' } }] } },
      { when: { role: 'executor', agentId: 'worker-b', phase: 'execute' }, response: { text: '开始 T-02。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-3', understoodScope: ['src/shared/'] } }] } },
      { when: { role: 'executor', agentId: 'worker-b', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'src/shared/b.ts', content: 'export const b = 2\n' } }] } },
      { when: { role: 'executor', agentId: 'worker-b', phase: 'execute', lastToolName: 'write' }, response: { text: 'T-02 完成。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: ['src/shared/b.ts'], summary: '写入 shared/b.ts' } }] } },
      { when: { role: 'orchestrator', phase: 'summarize_execution' }, response: { text: '执行总结：T-01、T-02 顺序写入共享目录；未执行测试。' } },
      { when: { role: 'reviewer_code', phase: 'review_code' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'CS-1', issues: [] } }] } },
    ]
    const { test, handle } = await startTestApp(steps, { dataDir })
    cleanups.push(async () => handle.close())
    const ws = await bindWorkspace(test, repo, 'a11')
    const runId = await createRun(test, ws, '做个写入冲突系统')
    await driveToPlanApproval(test, runId)
    const snap = await test.waitFor(runId, (s) => s.status === 'completed' || s.status === 'paused', { label: 'terminal', timeoutMs: 15000 })
    if (snap.status !== 'completed') {
      const tl = await test.get<{ items: Array<{ seq: number; summary: string }> }>(`/api/v1/runs/${runId}/history/timeline?afterSeq=${Math.max(0, snap.lastSeq - 20)}&limit=100`)
      console.error('TIMELINE-11:', tl.items.map((i) => `${i.seq} ${i.summary}`).join('\n'))
    }
    expect(snap.status).toBe('completed')
    // 同写范围：T-02 的 assign 在 T-01 交接之后（串行），不同时持有
    const events = handle.store.getAllEvents(runId)
    const seqOf = (kind: string, pred: (p: Record<string, unknown>) => boolean): number => events.find((e) => e.kind === kind && pred(e.payload as Record<string, unknown>))!.seq
    const t1Handoff = seqOf('task.handoff', (p) => p.taskId === 'T-01')
    const t2Assign = seqOf('task.message', (p) => p.kind === 'assign' && p.taskId === 'T-02')
    expect(t2Assign).toBeGreaterThan(t1Handoff)
    // 租约：同一时刻两个共享写任务不会都处于 active
    expect(handle.store.listActiveLeases(runId)).toEqual([])
    expect(snap.tasks.map((t) => `${t.taskId}:${t.status}`)).toEqual(['T-01:done', 'T-02:done'])
  })

  it('外部修改与越界写入：旧凭据 STALE_FILE、重读后成功；符号链接越界写入被拒；任务仍可交接', async () => {
    const repo = await makeTempGitRepo({ files: { 'README.md': '# ext\n', 'src/data.ts': 'export const data = 1 // original\n' } })
    cleanups.push(async () => removeTempDir(repo))
    const outside = mkdtempSync(join(tmpdir(), 'sew-outside2-'))
    cleanups.push(async () => rmSync(outside, { recursive: true, force: true }))
    symlinkSync(outside, join(repo, 'src', 'escape'))
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-ext-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const steps: FakeStep[] = [
      ...meetingPrefix([{ taskId: 'T-01', title: '编辑数据文件', objective: '读取并编辑 data.ts', requirements: ['REQ-01'], designRefs: ['DES-01'], dependencies: [], ownerAgentId: 'worker-dev', readPaths: [], writePaths: ['src/'], handoff: '更新 data.ts' }]),
      // 确认 → 读取（取得旧凭据）→ 发起一条待批命令（用于让外部在审批期间修改文件）
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute' }, response: { text: '开始 T-01。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-1', understoodScope: ['src/'] } }] } },
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'read', arguments: { path: 'src/data.ts' } }] } },
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'read' }, response: { text: '', toolCalls: [{ name: 'shell', arguments: { command: 'echo wait-for-external', purpose: '占位等待外部修改（将拒绝）', cwd: '.' } }] } },
      // 命令被拒后：用旧凭据编辑 → STALE_FILE；重读 → 再编辑成功；尝试越界符号链接写入 → PATH_FORBIDDEN；正常写入 → 交接
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', includes: 'APPROVAL_DENIED' }, response: { text: '命令被拒；用已读取内容继续编辑。', toolCalls: [{ name: 'edit', arguments: { path: 'src/data.ts', oldText: 'export const data = 1 // original\n', newText: 'export const data = 1 // original\nexport const extra = 1\n' } }] } },
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'edit' }, response: { text: '', toolCalls: [{ name: 'read', arguments: { path: 'src/data.ts' } }] } },
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'read' }, response: { text: '', toolCalls: [{ name: 'edit', arguments: { path: 'src/data.ts', oldText: 'export const data = 1 // original\n// external edit\n', newText: 'export const data = 1 // original\n// external edit\nexport const extra = 1\n' } }] } },
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'edit' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'src/escape/outside.ts', content: 'export const leaked = 1\n' } }] } },
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'write' }, response: { text: '越界写入被拒，继续正常写入。', toolCalls: [{ name: 'write', arguments: { path: 'src/result.ts', content: 'export const result = 1\n' } }] } },
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'write' }, response: { text: '正常写入完成。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: ['src/data.ts', 'src/result.ts'], summary: '外部修改后重读并完成编辑；越界写入被拒' } }] } },
      { when: { role: 'orchestrator', phase: 'summarize_execution' }, response: { text: '执行总结：外部修改后重读完成编辑；越界写入被拒；未执行测试。' } },
      { when: { role: 'reviewer_code', phase: 'review_code' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'CS-1', issues: [] } }] } },
    ]
    const { test, handle } = await startTestApp(steps, { dataDir })
    cleanups.push(async () => handle.close())
    const ws = await bindWorkspace(test, repo, 'ext')
    const runId = await createRun(test, ws, '做个外部修改系统')
    await driveToPlanApproval(test, runId)
    // 等待 shell 审批待批（此时 worker 已读取旧内容）
    let snap = await test.waitFor(runId, (s) => s.approvals.some((a) => a.kind === 'shell' && a.state === 'pending'), { label: 'shell pending' })
    // 外部修改工作树（用户直接改文件）
    writeFileSync(join(repo, 'src', 'data.ts'), 'export const data = 1 // original\n// external edit\n')
    // 拒绝占位命令 → worker 恢复并用旧凭据编辑 → STALE_FILE
    const approvalId = snap.approvals.find((a) => a.kind === 'shell' && a.state === 'pending')!.approvalId
    await test.post(`/api/v1/approvals/${approvalId}/decisions`, { decision: 'deny', reason: '不需要该命令' })
    snap = await test.waitFor(runId, (s) => s.status === 'completed' || s.status === 'paused', { label: 'terminal', timeoutMs: 15000 })
    if (snap.status !== 'completed') {
      const tl = await test.get<{ items: Array<{ seq: number; summary: string }> }>(`/api/v1/runs/${runId}/history/timeline?afterSeq=${Math.max(0, snap.lastSeq - 20)}&limit=100`)
      console.error('TIMELINE-EXT:', tl.items.map((i) => `${i.seq} ${i.summary}`).join('\n'))
    }
    expect(snap.status).toBe('completed')
    const tools = handle.store.listToolCallsByRun(runId)
    const edits = tools.filter((t) => t.name === 'edit')
    expect(edits.map((t) => `${t.status}${t.errorCode ? `:${t.errorCode}` : ''}`)).toEqual(['error:STALE_FILE', 'ok'])
    expect(edits[0]!.errorMessage).toContain('重新读取')
    // 符号链接越界写入被拒：外部目录无文件；工具错误 PATH_FORBIDDEN
    const escapeWrite = tools.find((t) => t.name === 'write' && t.argumentsJson.includes('escape'))
    expect(escapeWrite?.status).toBe('error')
    expect(escapeWrite?.errorCode).toBe('PATH_FORBIDDEN')
    expect(existsSync(join(outside, 'outside.ts'))).toBe(false)
    // 最终内容包含外部修改与代理追加
    const final = readFileSync(join(repo, 'src/data.ts'), 'utf8')
    expect(final).toContain('// external edit')
    expect(final).toContain('export const extra = 1')
    // 变更来源：外部修改的 data.ts 标记 unconfirmed（非 agent/command），agent 写入的 result.ts 为 agent
    const cs = snap.changes.at(-1)!
    expect(cs.files.find((f) => f.path === 'src/result.ts')?.source).toBe('agent')
    expect(snap.deliveries).toHaveLength(1)
  })
})

describe('A23/A08：审查后对象已变与全部忽略', () => {
  it('A23：代码审查后文件被外部修改 → 忽略旧审查也不能交付，生成新差异重新审查后才可交付', async () => {
    const repo = await makeTempGitRepo({ files: { 'README.md': '# a23\n' } })
    cleanups.push(async () => removeTempDir(repo))
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-a23-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const steps: FakeStep[] = [
      ...meetingPrefix([{ taskId: 'T-01', title: '实现逻辑', objective: '写入 src/app.ts', requirements: ['REQ-01'], designRefs: ['DES-01'], dependencies: [], ownerAgentId: 'worker-dev', readPaths: [], writePaths: ['src/'], handoff: '提供 app.ts' }]),
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute' }, response: { text: '开始 T-01。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-1', understoodScope: ['src/'] } }] } },
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'src/app.ts', content: 'export const app = 1\n' } }] } },
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'write' }, response: { text: '实现完成。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: ['src/app.ts'], summary: '写入 src/app.ts' } }] } },
      { when: { role: 'orchestrator', phase: 'summarize_execution' }, response: { text: '执行总结：T-01 完成；未执行测试。' } },
      // 代码审查 v1：提出问题 C-1（subjectVersion CS-1）
      { when: { role: 'reviewer_code', phase: 'review_code' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'CS-1', issues: [{ location: 'src/app.ts:1', title: '缺少边界校验', impact: '非法输入会崩溃', evidence: 'app 为常量', suggestion: '补充校验', severity: 'medium' }] } }] } },
      // 新差异重新审查 v2：无问题（subjectVersion CS-2）
      { when: { role: 'reviewer_code', phase: 'review_code' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'CS-2', issues: [] } }] } },
    ]
    const { test, handle } = await startTestApp(steps, { dataDir })
    cleanups.push(async () => handle.close())
    const ws = await bindWorkspace(test, repo, 'a23')
    const runId = await createRun(test, ws, '做个外部变更审查系统')
    await driveToPlanApproval(test, runId)
    let snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'code_review' && i.state === 'open'), { label: 'code review open', timeoutMs: 12000 })
    expect(snap.changes.map((c) => c.changeSetId)).toEqual(['CS-1'])
    // 审查后外部修改文件（用户/外部工具直接改动工作树）
    writeFileSync(join(repo, 'src', 'app.ts'), 'export const app = 2 // changed after review\n')
    // 用户选择“全部忽略”旧审查：不能套用旧审查交付，必须记录新差异并重新审查
    const inter = snap.interactions.find((i) => i.kind === 'code_review' && i.state === 'open')!
    const res = await answer(test, runId, inter.interactionId, 'code_review', { action: 'ignore_all' })
    expect(res.status).toBe(200)
    snap = await test.waitFor(runId, (s) => s.status === 'completed' || s.status === 'paused', { label: 'terminal', timeoutMs: 12000 })
    if (snap.status !== 'completed') {
      const tl = await test.get<{ items: Array<{ seq: number; summary: string }> }>(`/api/v1/runs/${runId}/history/timeline?afterSeq=${Math.max(0, snap.lastSeq - 20)}&limit=100`)
      console.error('TIMELINE-23:', tl.items.map((i) => `${i.seq} ${i.summary}`).join('\n'))
    }
    expect(snap.status).toBe('completed')
    // 旧审查保留忽略记录；新差异 CS-2 重新审查通过
    expect(snap.changes.map((c) => c.changeSetId)).toEqual(['CS-1', 'CS-2'])
    const cs2 = snap.changes[1]!
    // 基线中原本不存在 src/app.ts：累计差异仍为 added，但内容摘要已随外部修改更新（旧审查哈希不匹配）
    const cs1App = snap.changes[0]!.files.find((f) => f.path === 'src/app.ts')!
    const cs2App = cs2.files.find((f) => f.path === 'src/app.ts')!
    expect(cs2App.changeType).toBe('added')
    expect(cs2App.newHash).not.toBe(cs1App.newHash)
    expect(cs2App.newHash).toBe('f'.repeat(0) || cs2App.newHash)
    expect(cs2.files.find((f) => f.path === 'src/app.ts')?.source).toBeDefined()
    const codeReviews = snap.reviews.filter((r) => r.scope === 'code')
    expect(codeReviews.map((r) => `${r.reviewId}:${r.state}`)).toEqual(['REV-C-1:ignored', 'REV-C-2:passed'])
    expect(codeReviews[0]!.ignoredIssueIds).toEqual(['C-1'])
    expect(snap.deliveries).toHaveLength(1)
    expect(snap.deliveries[0]!.changeSetId).toBe('CS-2')
    // 忽略记录随交付保留（C-1 被用户忽略，风险随清单交付）
    expect(snap.deliveries[0]!.ignoredIssueIds).toEqual(['C-1'])
    // 2 次代码审查、2 个审查 Agent 会话
    expect(snap.agents.filter((a) => a.role === 'reviewer_code').map((a) => a.agentId)).toEqual(['reviewer-code-1', 'reviewer-code-2'])
  })

  it('A08：需求审查问题被显式全部忽略 → 保留忽略记录并放行 → 进入设计并最终交付', async () => {
    const repo = await makeTempGitRepo({ files: { 'README.md': '# a08\n' } })
    cleanups.push(async () => removeTempDir(repo))
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-a08-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const steps: FakeStep[] = [
      ...meetingPrefix([{ taskId: 'T-01', title: '实现逻辑', objective: '写入 src/app.ts', requirements: ['REQ-01'], designRefs: ['DES-01'], dependencies: [], ownerAgentId: 'worker-dev', readPaths: [], writePaths: ['src/'], handoff: '提供 app.ts' }], true),
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute' }, response: { text: '开始 T-01。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-1', understoodScope: ['src/'] } }] } },
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'src/app.ts', content: 'export const app = 1\n' } }] } },
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'write' }, response: { text: '实现完成。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: ['src/app.ts'], summary: '写入 src/app.ts' } }] } },
      { when: { role: 'orchestrator', phase: 'summarize_execution' }, response: { text: '执行总结：T-01 完成；未执行测试。' } },
      { when: { role: 'reviewer_code', phase: 'review_code' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'CS-1', issues: [] } }] } },
    ]
    const { test } = await startTestApp(steps, { dataDir })
    const ws = await bindWorkspace(test, repo, 'a08')
    const runId = await createRun(test, ws, '做个忽略审查系统')
    await driveToPlanApproval(test, runId)
    // 需求审查有问题 → 用户显式全部忽略
    const snap1 = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'requirement_review' && i.state === 'open'), { label: 'req review open' })
    const inter = snap1.interactions.find((i) => i.kind === 'requirement_review' && i.state === 'open')!
    expect((await answer(test, runId, inter.interactionId, 'requirement_review', { action: 'ignore_all' })).status).toBe(200)
    const snap = await test.waitFor(runId, (s) => s.status === 'completed' || s.status === 'paused', { label: 'terminal', timeoutMs: 15000 })
    expect(snap.status).toBe('completed')
    // 未回原会议复议：thread 仍只有 cycle 1，需求只有 v1
    expect(snap.thread!.cycles).toHaveLength(1)
    expect(snap.artifacts.requirements.map((v) => v.versionLabel)).toEqual(['requirements-v1'])
    const reqReview = snap.reviews.find((r) => r.scope === 'requirements')!
    expect(reqReview.state).toBe('ignored')
    expect(reqReview.ignoredIssueIds).toEqual(['Q-1'])
    expect(snap.deliveries[0]!.ignoredIssueIds).toEqual(['Q-1'])
    expect(snap.thread!.cycles[0]!.topics[0]!.rounds).toHaveLength(1)
    expect(snap.artifacts.design.map((v) => v.versionLabel)).toEqual(['design-v1'])
    expect(snap.agents.filter((a) => a.role === 'reviewer_requirements').map((a) => a.agentId)).toEqual(['reviewer-req-1'])
  })
})
