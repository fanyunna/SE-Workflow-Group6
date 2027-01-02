import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTempGitRepo, removeTempDir } from '@se-workflow/test-support'
import type { FakeStep } from '@se-workflow/test-support'
import type { RunSnapshot } from '@se-workflow/contracts'
import { driveToShellApproval, singleTaskShellSteps } from './flows.js'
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

describe('群聊消息跨运行持久化', () => {
  async function setup(steps: FakeStep[]) {
    const repo = await makeTempGitRepo({ files: { 'README.md': '# discussion\n' } })
    cleanups.push(() => removeTempDir(repo))
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-public-msg-'))
    cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }))
    const app = await startTestApp(steps, { dataDir })
    cleanups.push(() => app.handle.close())
    return { ...app, ws: await bindWorkspace(app.test, repo, 'discussion') }
  }

  it('讨论者加载技能快照，实际调用已绑定 MCP 并把结果交回模型', async () => {
    const calls: unknown[] = []
    const server = createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      const { method, id, params } = JSON.parse(body)
      if (!id) { res.writeHead(202).end(); return }
      let result
      if (method === 'initialize') result = { protocolVersion: '2025-06-18', capabilities: { tools: {} } }
      if (method === 'tools/list') result = { tools: [
        { name: 'lookup', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
        { name: 'write', inputSchema: { type: 'object' } },
      ] }
      if (method === 'tools/call') {
        calls.push(params)
        result = { content: [{ type: 'text', text: 'MCP-EVIDENCE-69' }] }
      }
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result }))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => { server.close() })
    const address = server.address()
    if (!address || typeof address === 'string') throw Error()
    const args = { toolId: '', argumentsJson: '{"query":"check"}' }
    const flow: FakeStep[] = JSON.parse(JSON.stringify(singleTaskShellSteps({ command: 'echo test', reviewSubject: 'CS-1' })).replaceAll('architect', 'tester'))
    flow.splice(5, 0, { when: { phase: 'speak' }, response: { text: '', toolCalls: [{ name: 'mcp_call', arguments: args }] } })
    const { test, fake, ws, handle } = await setup(flow)
    const path = '/api/v1/capabilities'
    const input = { action: 'connect', name: 'demo', trusted: true, url: 'http://127.0.0.1:' + address.port + '/mcp' }
    expect((await test.request('POST', path, { ...input, url: 'http://example.org/mcp' })).status).toBeGreaterThanOrEqual(400)
    const service = (await test.post(path, input)).json.services[0]
    expect(service.tools.map((t: { name: string }) => t.name)).toEqual(['lookup'])
    args.toolId = service.tools[0].id
    const skill = (await test.post(path, { action: 'skill', name: '取证', body: 'SKILL-EVIDENCE-42' })).json.skills.at(-1)
    const role = { templateId: 'tester', responsibility: '核查', name: '测试者', skillIds: [skill.id], mcpToolIds: [args.toolId] }
    expect((await test.request('POST', '/api/v1/roles', { ...role, mcpToolIds: ['other'] })).status).toBeGreaterThanOrEqual(400)
    expect((await test.post('/api/v1/roles', role)).status).toBe(201)
    await test.post(path, { action: 'remove', id: skill.id })
    const runId = await createRun(test, ws, '核查工具')
    await driveToShellApproval(test, runId, answer)
    const requests = fake.requests.filter(r => r.meta.phase === 'speak')
    expect(JSON.stringify(requests[0])).toContain('SKILL-EVIDENCE-42')
    expect(requests[0]!.tools.some(t => t.name === 'mcp_call')).toBe(true)
    expect(calls).toEqual([{ name: 'lookup', arguments: { query: 'check' } }])
    expect(JSON.stringify(requests[1])).toContain('MCP-EVIDENCE-69')
    expect(handle.store.listToolCallsByRun(runId).some(t => t.name === 'mcp_call')).toBe(true)
    await test.post(path, { action: 'remove', id: service.id })
    expect((await test.get(path)).services).toEqual([])
  })

  it('旧发言与新运行共存，主键冲突回滚后只发布一次发言和执行总结', async () => {
    const flow = (name: string, reviewSubject: string) => singleTaskShellSteps({
      command: 'echo test', reviewSubject,
      deniedWrite: { path: 'src/' + name + '.ts', content: 'export const ok = true\n' },
    })
    const { test, handle, ws } = await setup([
      ...flow('first', 'CS-1'),
      { when: { phase: 'speak' }, response: { text: '这条发言未能保存' } },
      // 首次运行的工作区改动会形成第二次运行的初始差异。
      ...flow('second', 'CS-2'),
    ])
    // 首轮模拟旧版编号，第二轮故意重复一次，让真实 SQLite 主键约束触发事务回滚。
    const ids = vi.spyOn(handle.runtime as unknown as { nextPublicMessageId(runId: string): string }, 'nextPublicMessageId')
    const finish = async (runId: string, approvalId: string) => {
      await test.post(`/api/v1/approvals/${approvalId}/decisions`, { decision: 'deny', reason: '无需命令' })
      const done = await test.waitFor(runId, s => ['completed', 'paused', 'failed'].includes(s.status))
      expect(done.status, done.stopReason ?? undefined).toBe('completed')
    }
    const history = async (runId: string) => {
      const events = await test.get<{ items: Array<{ payload: { kind: string; messageId: string } }> }>(
        `/api/v1/runs/${runId}/history/timeline?kind=message.completed&limit=100`)
      return events.items.map(e => e.payload).filter(p => ['speech', 'execution_summary'].includes(p.kind))
    }
    ids.mockReturnValueOnce('SM-1')
    const first = await createRun(test, ws, '第一次讨论')
    await finish(first, (await driveToShellApproval(test, first, answer)).approvalId)
    const before = await history(first)
    expect(before.map(p => p.kind)).toEqual(['speech', 'execution_summary'])
    expect(before[0]!.messageId).toBe('SM-1')

    ids.mockReturnValueOnce('SM-1')
    const second = await createRun(test, ws, '第二次讨论')
    for (const kind of ['clarification', 'proposal'] as const) {
      const snap = await test.waitFor(second, s => s.interactions.some(i => i.kind === kind && i.state === 'open'))
      await answer(test, second, snap.interactions.find(i => i.kind === kind)!.interactionId, kind,
        kind === 'clarification' ? { answers: { scope: '单任务' } } : { action: 'select', proposalId: 'A' })
    }
    const paused = await test.waitFor(second, s => s.status === 'paused')
    expect(paused.phase).toBe('speak')
    expect(paused.stopReason).toContain('数据库操作失败')
    expect(paused.stopReason).not.toMatch(/MODEL_UNAVAILABLE|UNIQUE constraint/)
    expect(await history(second)).toEqual([])
    expect(handle.store.getSeats(second, 'TP-1-1', 1)[0]!.status).not.toBe('done')
    ids.mockRestore()
    await test.post(`/api/v1/runs/${second}/resume`, { expectedVersion: paused.version })
    const resumed = await test.waitFor(second, s => s.status === 'paused' || s.approvals.some(a => a.state === 'pending'))
    expect(resumed.status, resumed.stopReason ?? undefined).not.toBe('paused')
    await finish(second, resumed.approvals.find(a => a.state === 'pending')!.approvalId)
    const after = await history(second)
    expect(after.map(p => p.kind)).toEqual(['speech', 'execution_summary'])
    expect(new Set([...before, ...after].map(p => p.messageId)).size).toBe(4)
    expect(handle.store.getSeats(second, 'TP-1-1', 1)).toMatchObject([{ status: 'done', messageId: after[0]!.messageId }])
    expect(await history(first)).toEqual(before)
  })

  it('真正的模型故障仍提示模型调用失败', async () => {
    const { test, ws } = await setup([{ when: { phase: 'clarify' }, fail: { code: 'MODEL_UNAVAILABLE', retryable: false } }])
    const runId = await createRun(test, ws, '模型故障')
    const paused = await test.waitFor(runId, s => s.status === 'paused')
    expect(paused.stopReason).toContain('模型调用失败：MODEL_UNAVAILABLE')
  })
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
学生申请，设备管理员审批。

## 业务流程
提交申请 → 管理员审批 → 通知。

## 功能需求
### REQ-01 提交预约申请
学生选择设备、时段与用途提交申请。
### REQ-02 管理员审批
管理员批准或拒绝；同一时段只允许一条获批记录。
### REQ-03 冲突提示
冲突时保留原申请并提示。

## 非功能需求
本地单用户，1 秒内响应。

## 数据与外部接口
SQLite 存储申请与审批。

## 验收标准
- **AC-01** 学生可以提交预约（REQ-01）
- **AC-02** 管理员审批后状态更新（REQ-02）
- **AC-03** 冲突时保留原申请并提示（REQ-03）

## 决策与附录
无用户裁决。
`
const DESIGN_MD = `# 设计规格：实验室预约系统

## 设计目标和上游版本
依据 requirements-v1，覆盖 REQ-01、REQ-02、REQ-03。

## 系统结构
单体服务 + SQLite。

## 页面与操作
预约页与审批页。

## 业务模块
### DES-01 预约受理
处理 REQ-01。
### DES-02 审批互斥
处理 REQ-02。
### DES-03 冲突恢复
处理 REQ-03。

## API 与事件
POST /bookings；POST /approvals。

## 数据设计
bookings 表，唯一约束。

## 核心时序
提交 → 审批事务 → 通知。

## 安全与运维
回环绑定与审批日志。

## 需求映射
| 需求 | 设计 |
|---|---|
| REQ-01 | DES-01 |
| REQ-02 | DES-02 |
| REQ-03 | DES-03 |

## 版本附录
无。
`

function headerSteps(): FakeStep[] {
  return [
    // A14：主持人尝试写文件被拒（不在工具矩阵）；随后继续澄清
    { when: { role: 'host', phase: 'clarify' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'hack-host.txt', content: 'host should not write' } }] } },
    { when: { role: 'host', phase: 'clarify' }, response: { text: '', toolCalls: [{ name: 'ask_user', arguments: { questions: [{ key: 'scope', prompt: '范围确认？', kind: 'text', required: true }] } }] } },
    { when: { role: 'host', phase: 'propose', includes: '用户已回答澄清' }, response: { text: '## 方案 A：组会与受控执行\n\n- 目标：覆盖临时角色与断流重试。\n- 代价：流程较长。\n- 推荐理由：贴近验收场景。' } },
    { when: { role: 'host', phase: 'propose' }, response: { text: '', toolCalls: [{ name: 'present_proposals', arguments: { items: [{ id: 'A', title: '方案 A', blockId: 'b1' }] } }] } },
  ]
}

describe('A04/A05/A14：临时角色、断流重试与权限边界', () => {
  it('主持人写入被拒；创建临时设备管理员并点名；A 发言断流后同席位重试；B 只看到公开完整发言、写入被拒；临时角色不进入新运行', async () => {
    const repo = await makeTempGitRepo({ files: { 'README.md': '# meeting\n', 'src/note.txt': 'SECRET-NOTE-ARCHITECT-PRIVATE-123\n' } })
    cleanups.push(async () => removeTempDir(repo))
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-meet-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const steps: FakeStep[] = [
      ...headerSteps(),
      { when: { role: 'host', phase: 'roster' }, response: { text: '', toolCalls: [{ name: 'create_discussion_role', arguments: { name: '实验设备管理员', responsibility: '关注审批积压与设备停用', focus: ['审批积压', '设备停用'], reason: '内置模板缺少设备管理视角' } }] } },
      { when: { role: 'host', phase: 'roster', lastToolName: 'create_discussion_role' }, response: { text: '', toolCalls: [{ name: 'select_participants', arguments: { roleRefs: ['architect', 'role-temp-1'], agenda: [{ title: '审批积压与设备停用', question: '审批积压与设备停用如何处理？' }] } }] } },
      { when: { role: 'host', phase: 'open_topic' }, response: { text: '', toolCalls: [{ name: 'open_topic', arguments: { topicId: 'TP-1-1', question: '审批积压与设备停用如何处理？', orderedAgentIds: ['role-architect', 'role-temp-1'] } }] } },
      // A：先做私有读取，再遇到一次流中断（同席位重试），最终给出公开完整发言
      { when: { role: 'discussant', agentId: 'role-architect', phase: 'speak' }, response: { text: '【思考摘要】查阅设备说明', toolCalls: [{ name: 'read', arguments: { path: 'src/note.txt' } }] } },
      {
        when: { role: 'discussant', agentId: 'role-architect', phase: 'speak' },
        fail: { afterText: '半截发言：私有读取显示……', code: 'MODEL_STREAM_INCOMPLETE', retryable: true },
        response: { reasoning: 'private-reasoning-only', text: ['【思', '考摘要】核对设备状态 TOKEN=hidden-123', '\n架构师完整发言：审批积压应用排队列表展示，设备停用时冻结新申请。'] },
      },
      // B（临时角色）：尝试写文件被拒，随后发言；只应看到 A 的完整公开发言，不包含 A 的私有工具内容或半截发言
      { when: { role: 'discussant', agentId: 'role-temp-1', phase: 'speak' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'hack-temp.txt', content: 'temp role should not write' } }] } },
      { when: { role: 'discussant', agentId: 'role-temp-1', phase: 'speak' }, response: { text: '设备管理员完整发言：赞成排队列表，并建议停用设备自动暂停审批。' } },
      {
        when: { role: 'host', phase: 'summarize_round' },
        response: {
          text: '第 1 轮总结：两位成员同意排队与停用冻结，已收敛。',
          toolCalls: [{ name: 'finish_round', arguments: { consensus: ['审批积压用排队列表', '设备停用冻结新申请'], openIssues: [], outcome: 'converged' } }],
        },
      },
      { when: { role: 'host', phase: 'requirements' }, response: { text: REQ_MD, toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'requirements', blockIds: ['b3'] } }] } },
      { when: { role: 'reviewer_requirements', phase: 'review_req' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'requirements-v1', issues: [] } }] } },
      { when: { role: 'design_author', phase: 'design' }, response: { text: DESIGN_MD, toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'design', blockIds: ['b1'], baseVersion: 'requirements-v1' } }] } },
      { when: { role: 'orchestrator', phase: 'plan' }, response: { text: '', toolCalls: [{ name: 'submit_task_plan', arguments: { tasks: [{ taskId: 'T-01', title: '实现审批逻辑', objective: '写入审批模块', requirements: ['REQ-02'], designRefs: ['DES-02'], dependencies: [], ownerAgentId: 'worker-dev', readPaths: [], writePaths: ['src/'], handoff: '提供审批模块' }] } }] } },
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute' }, response: { text: '开始 T-01。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-1', understoodScope: ['src/'] } }] } },
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'src/approval.ts', content: 'export const approve = (busy: boolean) => !busy\n' } }] } },
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'write' }, response: { text: '审批模块完成。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: ['src/approval.ts'], summary: '新增审批模块' } }] } },
      { when: { role: 'orchestrator', phase: 'summarize_execution' }, response: { text: '执行总结：T-01 完成并交接；未执行测试。' } },
      { when: { role: 'reviewer_code', phase: 'review_code' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'CS-1', issues: [] } }] } },
      // 第二个运行：仅澄清后取消（验证临时角色不被继承）
      { when: { role: 'host', phase: 'clarify' }, response: { text: '', toolCalls: [{ name: 'ask_user', arguments: { questions: [{ key: 'q', prompt: '新运行确认？', kind: 'text', required: true }] } }] } },
    ]
    const { test, handle, fake } = await startTestApp(steps, { dataDir })
    cleanups.push(async () => handle.close())
    const ws = await bindWorkspace(test, repo, 'meeting')
    const runId = await createRun(test, ws, '做个设备预约系统')
    let snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'clarification' && i.state === 'open'), { label: 'clarify' })
    // A14：主持人写文件被拒，且没有审批/文件产生
    expect(fake.requests[0]!.tools.map((t) => t.name)).not.toContain('write')
    expect(fake.requests[0]!.tools.map((t) => t.name)).not.toContain('shell')
    expect(handle.store.listToolCallsByRun(runId)[0]).toMatchObject({ name: 'write', status: 'error', errorCode: 'TOOL_FORBIDDEN' })
    expect(handle.store.listApprovals({ runId })).toEqual([])
    await answer(test, runId, snap.interactions.find((i) => i.kind === 'clarification')!.interactionId, 'clarification', { answers: { scope: '全部' } })
    snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'proposal' && i.state === 'open'), { label: 'proposal' })
    await answer(test, runId, snap.interactions.find((i) => i.kind === 'proposal')!.interactionId, 'proposal', { action: 'select', proposalId: 'A' })

    snap = await test.waitFor(runId, (s) => s.status === 'completed' || s.status === 'paused', { label: 'terminal', timeoutMs: 15000 })
    if (snap.status !== 'completed') {
      const tl = await test.get<{ items: Array<{ seq: number; summary: string }> }>(`/api/v1/runs/${runId}/history/timeline?afterSeq=${Math.max(0, snap.lastSeq - 25)}&limit=100`)
      console.error('TIMELINE-M:', tl.items.map((i) => `${i.seq} ${i.summary}`).join('\n'))
    }
    expect(snap.status).toBe('completed')
    expect(snap.readOnly).toBe(true)

    // A04：临时角色以角色实例存在且参与发言；权限为只读（写入被拒），无越权文件/审批
    const tempAgent = snap.agents.find((a) => a.name === '实验设备管理员')
    expect(tempAgent?.agentId).toBe('role-temp-1')
    expect(tempAgent?.temporary).toBe(true)
    expect(handle.store.listToolCallsByRun(runId).find((t) => t.agentId === 'role-temp-1' && t.name === 'write')).toMatchObject({ status: 'error', errorCode: 'TOOL_FORBIDDEN' })
    expect(handle.store.listApprovals({ runId })).toEqual([])
    // A05：A 断流保留 incomplete 记录但不作为公开历史；同席位重试后只公开完整发言
    const architectMsgs = handle.store.listMessagesByNode(runId, 'N-discussion-TP-1-1-r1', { publicOnly: false }).filter((m) => m.agentId === 'role-architect')
    expect(architectMsgs.some((m) => !m.complete && (handle.store.getObjectText(m.contentRef) ?? '').includes('半截发言'))).toBe(true)
    const discussionNode = snap.nodes.find((n) => n.nodeId === 'N-discussion-TP-1-1-r1')!
    expect(discussionNode).toBeTruthy()
    const detail = await test.get<{ messages: Array<{ speakerName?: string; content: string; kind: string; thinkingSummary?: boolean; seq: number }>; tools: Array<{ name: string }> }>(`/api/v1/runs/${runId}/nodes/N-discussion-TP-1-1-r1`)
    const summaries = detail.messages.filter(m => m.thinkingSummary)
    expect(summaries).toMatchObject([
      { kind: 'analysis', content: '查阅设备说明' },
      { kind: 'analysis', content: '核对设备状态 TOKEN=[REDACTED]' },
    ])
    const events = JSON.stringify(handle.store.getAllEvents(runId))
    const states = handle.store.getAllEvents(runId).filter(e => e.kind === 'agent.thinking' && e.agentId === 'role-architect')
    expect(states.map(e => e.payload)).toEqual([
      { agentId: 'role-architect', active: true },
      { agentId: 'role-architect', active: false },
    ])
    expect(events).not.toMatch(/private-reasoning-only|hidden-123|【思考摘要】/)
    const early = await test.get<typeof detail>(`/api/v1/runs/${runId}/nodes/N-discussion-TP-1-1-r1?atSeq=${summaries[0]!.seq - 1}`)
    expect(early.messages.some(m => m.thinkingSummary)).toBe(false)
    const publicSpeeches = detail.messages.filter((m) => m.kind === 'speech')
    expect(publicSpeeches.map((m) => m.speakerName)).toEqual(['架构师', '实验设备管理员'])
    expect(publicSpeeches[0]!.content).toContain('架构师完整发言')
    expect(publicSpeeches[0]!.content).not.toContain('半截发言')
    // B 的可见上下文：只含 A 的完整公开发言，不含 A 的私有工具读取内容/半截文本
    const bReq = fake.requests.find((r) => r.meta.agentId === 'role-temp-1' && r.meta.phase === 'speak')!
    const bContext = bReq.lastUserContent + '\n' + bReq.messages.map((m) => m.content).join('\n')
    expect(bContext).toContain('架构师完整发言')
    expect(bContext).not.toContain('核对设备状态')
    expect(bContext).not.toContain('半截发言')
    expect(bContext).not.toContain('SECRET-NOTE-ARCHITECT-PRIVATE-123')
    // 席位只记录一次完成（同一 seatId 重试）
    const timeline = await test.get<{ items: Array<{ kind: string; payload: Record<string, unknown> }> }>(`/api/v1/runs/${runId}/history/timeline?kind=message.completed&limit=100`)
    const speeches = timeline.items.filter((e) => e.payload.kind === 'speech' && e.payload.complete === true)
    expect(new Set(speeches.map(e => e.payload.messageId)).size).toBe(2)
    expect(speeches.map((e) => e.payload.speakerName)).toEqual(['架构师', '实验设备管理员'])
    expect(detail.tools.length).toBeGreaterThan(0)
    // 文件未被越权创建
    expect(() => readFileSync(join(repo, 'hack-host.txt'))).toThrow()
    expect(() => readFileSync(join(repo, 'hack-temp.txt'))).toThrow()

    // A04：新运行不继承临时角色
    const run2 = await createRun(test, ws, '第二个运行')
    const snap2 = await test.waitFor(run2, (s) => s.interactions.some((i) => i.kind === 'clarification' && i.state === 'open'), { label: 'run2 clarify' })
    expect(snap2.agents.map((a) => a.agentId)).toEqual(['host'])
    expect(snap2.agents.some((a) => a.temporary)).toBe(false)
    await test.post(`/api/v1/runs/${run2}/cancel`, { expectedVersion: (await test.snapshot(run2)).version, reason: '清理' })
  })
})

describe('A18：上下文预算、长工具输出裁剪与摘要压缩', () => {
  it('降低模型窗口后：先裁剪超长工具输出，仍超阈值再生成检查点摘要；关键原始记录与历史回放仍可访问', async () => {
    const repo = await makeTempGitRepo({ files: { 'README.md': '# context\n', 'src/big/1.txt': 'A'.repeat(30_000), 'src/big/2.txt': 'B'.repeat(30_000), 'src/big/3.txt': 'C'.repeat(30_000), 'src/big/4.txt': 'D'.repeat(30_000), 'src/big/5.txt': 'E'.repeat(30_000) } })
    cleanups.push(async () => removeTempDir(repo))
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-ctx-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const steps: FakeStep[] = [
      // 摘要调用（无工具，任意 Agent 都可能触发）：按包含“早期对话记录”识别；其余回合不会命中
      { when: { includes: '早期对话记录' }, times: 12, response: { text: '上下文摘要：已确认当前阶段与写入范围；已完成读取（工具结果已裁剪，完整内容见受控对象）；未决问题：无；下一步：继续剩余步骤并交接。' } },
      ...headerSteps(),
      { when: { role: 'host', phase: 'roster' }, response: { text: '', toolCalls: [{ name: 'select_participants', arguments: { roleRefs: ['architect'], agenda: [{ title: '上下文预算', question: '长上下文如何压缩？' }] } }] } },
      { when: { role: 'host', phase: 'open_topic' }, response: { text: '', toolCalls: [{ name: 'open_topic', arguments: { topicId: 'TP-1-1', question: '长上下文如何压缩？', orderedAgentIds: ['role-architect'] } }] } },
      { when: { role: 'discussant', agentId: 'role-architect', phase: 'speak' }, response: { text: '架构师：先裁剪长工具输出，再摘要早期历史；用户裁决始终重新注入。' } },
      { when: { role: 'host', phase: 'summarize_round' }, response: { text: '总结：先裁剪再摘要，已收敛。', toolCalls: [{ name: 'finish_round', arguments: { consensus: ['先裁剪再摘要'], openIssues: [], outcome: 'converged' } }] } },
      { when: { role: 'host', phase: 'requirements' }, response: { text: REQ_MD, toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'requirements', blockIds: ['b3'] } }] } },
      { when: { role: 'reviewer_requirements', phase: 'review_req' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'requirements-v1', issues: [] } }] } },
      { when: { role: 'design_author', phase: 'design' }, response: { text: DESIGN_MD, toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'design', blockIds: ['b1'], baseVersion: 'requirements-v1' } }] } },
      { when: { role: 'orchestrator', phase: 'plan' }, response: { text: '', toolCalls: [{ name: 'submit_task_plan', arguments: { tasks: [{ taskId: 'T-01', title: '读取大文件并产出结果', objective: '读取三个大文件并写入摘要结果', requirements: ['REQ-01'], designRefs: ['DES-01'], dependencies: [], ownerAgentId: 'worker-dev', readPaths: ['src/big/'], writePaths: ['src/'], handoff: '提供结果文件' }] } }] } },
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute' }, response: { text: '开始 T-01。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-1', understoodScope: ['src/'] } }] } },
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'read', arguments: { path: 'src/big/1.txt' } }] } },
      // 压缩前：读取第二个大文件；随后上下文超过触发阈值，进入裁剪+摘要
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'read' }, response: { text: '', toolCalls: [{ name: 'read', arguments: { path: 'src/big/2.txt' } }] } },
      // 压缩发生后（上下文含检查点摘要）：按顺序继续读取剩余文件并写入结果（每一步都可能再次触发压缩，但请求始终带摘要与当前注入）
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', includes: '历史会话摘要' }, response: { text: '', toolCalls: [{ name: 'read', arguments: { path: 'src/big/3.txt' } }] } },
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', includes: '历史会话摘要' }, response: { text: '', toolCalls: [{ name: 'read', arguments: { path: 'src/big/4.txt' } }] } },
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', includes: '历史会话摘要' }, response: { text: '', toolCalls: [{ name: 'read', arguments: { path: 'src/big/5.txt' } }] } },
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', includes: '历史会话摘要' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'src/result.ts', content: 'export const result = "done"\n' } }] } },
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', includes: '历史会话摘要' }, response: { text: '大文件读取与结果写入完成。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: ['src/result.ts'], summary: '读取多个大文件并写入结果文件' } }] } },
      { when: { role: 'orchestrator', phase: 'summarize_execution' }, response: { text: '执行总结：T-01 完成；未执行测试。' } },
      { when: { role: 'reviewer_code', phase: 'review_code' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'CS-1', issues: [] } }] } },
    ]
    const { test, handle, fake } = await startTestApp(steps, { dataDir })
    cleanups.push(async () => handle.close())
    // 降低模型窗口：W=8000, O=500, H=2000 → B=5500，trigger=4400，retain=880
    const patched = await test.request('PATCH', '/api/v1/models/deepseek-flash', { window: 8000, maxOutput: 500 })
    expect(patched.status).toBe(200)
    const ws = await bindWorkspace(test, repo, 'ctx')
    const runId = await createRun(test, ws, '做个上下文压缩系统')
    let snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'clarification' && i.state === 'open'), { label: 'clarify' })
    expect(snap.config.context.window).toBe(8000)
    await answer(test, runId, snap.interactions.find((i) => i.kind === 'clarification')!.interactionId, 'clarification', { answers: { scope: '全部' } })
    snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'proposal' && i.state === 'open'), { label: 'proposal' })
    await answer(test, runId, snap.interactions.find((i) => i.kind === 'proposal')!.interactionId, 'proposal', { action: 'select', proposalId: 'A' })
    snap = await test.waitFor(runId, (s) => s.status === 'completed' || s.status === 'paused', { label: 'terminal', timeoutMs: 15000 })
    if (snap.status !== 'completed') {
      const tl = await test.get<{ items: Array<{ seq: number; summary: string }> }>(`/api/v1/runs/${runId}/history/timeline?afterSeq=${Math.max(0, snap.lastSeq - 25)}&limit=100`)
      console.error('TIMELINE-C:', tl.items.map((i) => `${i.seq} ${i.summary}`).join('\n'))
      console.error('REQS-C:', fake.requests.map((r) => `${r.index} ${r.meta.role}/${r.meta.phase}/${r.meta.agentId} last=${r.lastContent.slice(0, 50).replace(/\n/g, ' ')}`).join('\n'))
    }
    expect(snap.status).toBe('completed')

    // 产生了检查点摘要：事件 + 检查点记录；before > after 且 token 估算合理
    const events = handle.store.getAllEvents(runId)
    const compactEvents = events.filter((e) => e.kind === 'context.compacted')
    expect(compactEvents.length).toBeGreaterThanOrEqual(1)
    const cpPayload = compactEvents[0]!.payload as { checkpointId: string; fromOrdinal: number; toOrdinal: number; beforeTokens: number; afterTokens: number; agentId: string }
    expect(cpPayload.afterTokens).toBeLessThan(cpPayload.beforeTokens)
    expect(cpPayload.toOrdinal).toBeGreaterThan(cpPayload.fromOrdinal)
    const workerRequests = fake.requests.filter((r) => r.meta.agentId === 'worker-dev')
    const cp = handle.store.getLatestCheckpoint(`sess-${runId}-worker-dev`)
    expect(cp).not.toBeNull()
    expect(cp!.summary).toContain('上下文摘要')
    // 后续请求使用检查点摘要 + 近期原文；工具消息已裁剪到上限内
    // eslint-disable-next-line no-console
    const summarizedReq = workerRequests.find((r) => r.messages.some((m) => m.role === 'system' && m.content.includes('历史会话摘要')))!
    expect(summarizedReq).toBeTruthy()
    expect(summarizedReq.messages.some((m) => m.content.includes('上下文摘要'))).toBe(true)
    for (const m of summarizedReq.messages) {
      if (m.role === 'tool') expect(m.content.length).toBeLessThanOrEqual(6500)
    }
    // 完整调用对保留：assistant(toolCalls) 与其后 tool 结果成对出现
    const flat = summarizedReq.messages
    for (let i = 0; i < flat.length; i++) {
      if (flat[i]!.role === 'assistant' && flat[i]!.toolCalls?.length) {
        for (const call of flat[i]!.toolCalls!) {
          const hasResult = flat.slice(i + 1).some((m) => m.role === 'tool' && m.toolCallId === call.callId)
          // 未完成的调用（恢复场景）除外；正常请求中调用对必须完整
          expect(hasResult, `工具调用 ${call.name}/${call.callId} 缺少结果`).toBe(true)
        }
      }
    }
    // 历史回放仍可看完整工具轨迹与原始结果（压缩不影响历史与对象存储）
    const fullDetail = await test.get<{ tools: Array<{ name: string; status: string }> }>(`/api/v1/runs/${runId}/nodes/N-task-T-01`)
    expect(fullDetail.tools.filter((t) => t.name === 'read')).toHaveLength(5)
    expect(fullDetail.tools.every((t) => t.status === 'ok')).toBe(true)
    expect(snap.deliveries).toHaveLength(1)
    // 原始大文件内容仍在受控对象中（消息表完整），未被压缩删除
    const workerSession = handle.store.getSessionByAgent(runId, 'worker-dev')!
    const fullToolMsgs = handle.store.listMessages(workerSession.id).filter((m) => m.role === 'tool' && m.callId)
    expect(fullToolMsgs.length).toBeGreaterThanOrEqual(4)
    expect(fullToolMsgs.some((m) => (handle.store.getObjectText(m.contentRef) ?? '').length > 20_000)).toBe(true)
  })
})
