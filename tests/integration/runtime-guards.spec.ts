import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FakeLlmAdapter } from '@se-workflow/test-support'
import type { FakeStep } from '@se-workflow/test-support'
import type { ApprovalView, ModelRoute } from '@se-workflow/contracts'
import { makeTempGitRepo, removeTempDir } from '@se-workflow/test-support'
import { answer, bindWorkspace, createRun, startTestApp } from './helpers.js'
import { FLOW_DESIGN_MD, FLOW_REQ_MD, driveToShellApproval, singleTaskShellSteps } from './flows.js'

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

const CLARIFY_STEPS: FakeStep[] = [
  { when: { role: 'host', phase: 'clarify' }, response: { text: '', toolCalls: [{ name: 'ask_user', arguments: { questions: [{ key: 'q', prompt: '范围？', kind: 'text', required: true }] } }] } },
  { when: { role: 'host', phase: 'propose', includes: '用户已回答澄清' }, response: { text: '## 方案 A：最小方案\n\n- 目标：验证运行保护。\n- 推荐理由：最小。' } },
  { when: { role: 'host', phase: 'propose' }, response: { text: '', toolCalls: [{ name: 'present_proposals', arguments: { items: [{ id: 'A', title: '方案 A', blockId: 'b1' }] } }] } },
]

describe('删除本机模型配置', () => {
  it('活动运行和讨论者阻止删除，取消运行后保留历史引用', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-model-in-use-'))
    cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }))
    const repo = await makeTempGitRepo({ files: { 'README.md': '示例' } })
    cleanups.push(() => removeTempDir(repo))
    const { test, handle } = await startTestApp(CLARIFY_STEPS, { dataDir })
    cleanups.push(() => handle.close())
    const ws = await bindWorkspace(test, repo, 'model-in-use')
    const runId = await createRun(test, ws, '确认项目范围')
    const snap = await test.waitFor(runId, s => s.status === 'waiting')
    handle.store.createAgent({
      runId, agentId: 'custom-review', name: '审查员', role: 'discussant', sessionId: 'custom-review-session',
      modelRef: { providerId: 'deepseek', modelId: 'deepseek-chat' },
    })
    const removeDefault = () => test.request('DELETE', '/api/v1/models/deepseek-flash', { replacementModelId: 'deepseek-chat' })
    expect((await removeDefault()).status).toBe(409)
    expect((await test.request('DELETE', '/api/v1/models/deepseek-chat')).status).toBe(409)
    expect(handle.store.getSetting('model.id')).toBe('deepseek-flash')
    await test.post(`/api/v1/runs/${runId}/cancel`, { expectedVersion: snap.version, reason: '验证历史引用' })
    await test.waitFor(runId, s => s.status === 'cancelled')
    expect((await removeDefault()).status).toBe(200)
    expect(handle.store.getRun(runId)?.modelRef.modelId).toBe('deepseek-flash')
    expect((await test.snapshot(runId)).status).toBe('cancelled')
  })

  it('保护当前模板和默认模型，跨供应商切换后重启不补回预置项', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-delete-model-'))
    cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }))
    const { test, handle } = await startTestApp([], { dataDir })
    const flash = '/api/v1/models/deepseek-flash'
    const chat = '/api/v1/models/deepseek-chat'
    try {
      await test.post('/api/v1/roles', {
        templateId: 'reviewer', name: '审查员', responsibility: '评审',
        modelRef: { providerId: 'deepseek', modelId: 'deepseek-chat' },
      })
      expect((await test.request('DELETE', chat)).status).toBe(409)
      expect((await test.request('PATCH', '/api/v1/roles/reviewer', { modelRef: null })).status).toBe(200)
      const opts = { idempotencyKey: 'delete-chat-once' }
      const deleted = await test.request('DELETE', chat, {}, opts)
      expect(deleted.status).toBe(200)
      expect((await test.request('DELETE', chat, {}, opts)).json).toEqual(deleted.json)
      expect((await test.request('DELETE', chat)).status).toBe(404)
      await test.post('/api/v1/providers', {
        providerId: 'local', name: 'Local', protocol: 'responses',
        baseUrl: 'http://127.0.0.1:9999', credentialRef: 'env:LOCAL_KEY', enabled: false,
      })
      await test.post('/api/v1/models', { providerId: 'local', modelId: 'next' })
      await test.post('/api/v1/models', { providerId: 'deepseek', modelId: 'no-tools', tools: false })
      for (const replacementModelId of [undefined, 'deepseek-flash', 'missing', 'no-tools', 'next']) {
        expect((await test.request('DELETE', flash, { replacementModelId })).status).toBe(422)
      }
      expect(handle.store.getSetting('model.id')).toBe('deepseek-flash')
      expect(handle.store.getModel('deepseek-flash')).toBeTruthy()
      await test.request('PATCH', '/api/v1/providers/local', { enabled: true })
      expect((await test.request('DELETE', flash, { replacementModelId: 'next' })).status).toBe(200)
    } finally {
      await handle.close()
    }
    const restarted = await startTestApp([], { dataDir })
    cleanups.push(() => restarted.handle.close())
    const store = restarted.handle.store
    expect(store.getModel('deepseek-chat')).toBeFalsy()
    expect(store.getModel('deepseek-flash')).toBeFalsy()
    expect(store.getProvider('deepseek')?.credentialRef).toBe('env:DEEPSEEK_API_KEY')
    expect(store.getSetting('model.id')).toBe('next')
    expect(store.getSetting('model.provider')).toBe('local')
  })
})

describe('运行保护：预算不足、供应商路由冻结与命令越界', () => {
  it('同一主持人回合可完成 25 次读取，然后进入等待澄清', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-long-turn-'))
    cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }))
    const files = Object.fromEntries(Array.from({ length: 25 }, (_, index) => [`file-${index}.txt`, `内容 ${index}\n`]))
    const repo = await makeTempGitRepo({ files })
    cleanups.push(() => removeTempDir(repo))
    const steps: FakeStep[] = Object.keys(files).map((path) => ({
      when: { role: 'host', phase: 'clarify' },
      response: { text: '', toolCalls: [{ name: 'read', arguments: { path } }] },
    }))
    const { test, handle, fake } = await startTestApp([...steps, ...CLARIFY_STEPS], { dataDir })
    cleanups.push(() => handle.close())
    const ws = await bindWorkspace(test, repo, 'long-turn')
    const runId = await createRun(test, ws, '读取项目文件后询问范围')

    const snap = await test.waitFor(runId, (s) => s.status === 'waiting' || s.status === 'paused', { label: 'long turn waits for clarification' })
    expect(snap.status, snap.stopReason ?? undefined).toBe('waiting')
    expect(snap.interactions).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'clarification', state: 'open' })]))
    expect(fake.requests).toHaveLength(26)
    const reads = handle.store.listToolCallsByRun(runId).filter((tool) => tool.name === 'read')
    expect(reads).toHaveLength(25)
    expect(reads.map((tool) => tool.status)).toEqual(Array<string>(25).fill('ok'))
  })

  it('上下文预算 B ≤ 0：不发送任何模型请求，暂停并提示 MODEL_OVERFLOW', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-budget-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const repo = await makeTempGitRepo({ files: { 'README.md': '# budget\n' } })
    cleanups.push(async () => removeTempDir(repo))
    const { test, handle, fake } = await startTestApp(CLARIFY_STEPS, { dataDir })
    cleanups.push(async () => handle.close())
    // 模型窗口 1000 + 最大输出 500：B = W - P - O - H < 0，必须在请求前停止
    const patched = await test.request('PATCH', '/api/v1/models/deepseek-flash', { window: 1000, maxOutput: 500 })
    expect(patched.status).toBe(200)
    const ws = await bindWorkspace(test, repo, 'budgetws')
    const runId = await createRun(test, ws, '验证预算不足停止请求')
    const snap = await test.waitFor(runId, (s) => s.status === 'paused' || s.status === 'completed', { label: 'paused by budget', timeoutMs: 8000 })
    expect(snap.status).toBe('paused')
    expect(snap.stopReason ?? '').toContain('MODEL_OVERFLOW')
    expect(snap.stopReason ?? '').toContain('预算不足')
    // 请求从未发送到模型适配器
    expect(fake.requests).toHaveLength(0)
    // 给出可定位的暂停原因，用户可调整模型/窗口后恢复
    expect(snap.stopReason ?? '').toMatch(/调整|拆分/)
  })

  it('运行开始冻结供应商路由与能力：运行中修改 provider 不改变既有运行的适配器路由', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-freeze-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const repo = await makeTempGitRepo({ files: { 'README.md': '# freeze\n' } })
    cleanups.push(async () => removeTempDir(repo))
    const routes: ModelRoute[] = []
    const fake = new FakeLlmAdapter({ steps: CLARIFY_STEPS })
    const { test, handle } = await startTestApp([], {
      dataDir,
      llmFactory: (route) => {
        routes.push({ ...route })
        return fake
      },
    })
    cleanups.push(async () => handle.close())
    const ws = await bindWorkspace(test, repo, 'freezews')
    const runId = await createRun(test, ws, '验证路由冻结')
    let snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'clarification' && i.state === 'open'), { label: 'clarify' })
    expect(routes.length).toBeGreaterThan(0)
    const originalBase = routes[0]!.baseUrl
    expect(originalBase).toBe('https://api.deepseek.com')
    // 运行中修改供应商地址（不应影响已开始运行的回合路由）
    const patched = await test.request('PATCH', '/api/v1/providers/deepseek', { baseUrl: 'https://changed.example.invalid' })
    expect(patched.status).toBe(200)
    await answer(test, runId, snap.interactions.find((i) => i.kind === 'clarification' && i.state === 'open')!.interactionId, 'clarification', { answers: { q: '全部' } })
    snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'proposal' && i.state === 'open'), { label: 'proposal' })
    expect(routes.length).toBeGreaterThan(1)
    for (const route of routes) expect(route.baseUrl).toBe(originalBase)
    await test.post(`/api/v1/runs/${runId}/cancel`, { expectedVersion: snap.version, reason: '清理' })
  })

  it('Shell 命令改写任务写入范围外的文件：任务冻结为 blocked、通知编排器，变更保留且不作为成功交接', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-scope-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const repo = await makeTempGitRepo({ files: { 'README.md': '# scope\n' } })
    cleanups.push(async () => removeTempDir(repo))
    const steps = singleTaskShellSteps({
      command: 'echo stray >> outside.log',
      purpose: '故意写出任务范围，验证越界暂停',
      afterWrite: { path: 'src/after.ts', content: 'export const after = 1\n' },
      reviewSubject: 'CS-1',
      writePaths: ['src/'],
    })
    const { test, handle } = await startTestApp(steps, { dataDir })
    cleanups.push(async () => handle.close())
    const ws = await bindWorkspace(test, repo, 'scopews')
    const runId = await createRun(test, ws, '验证命令越界暂停')
    let snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'clarification' && i.state === 'open'), { label: 'clarify' })
    await answer(test, runId, snap.interactions.find((i) => i.kind === 'clarification' && i.state === 'open')!.interactionId, 'clarification', { answers: { scope: '单任务' } })
    snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'proposal' && i.state === 'open'), { label: 'proposal' })
    await answer(test, runId, snap.interactions.find((i) => i.kind === 'proposal' && i.state === 'open')!.interactionId, 'proposal', { action: 'select', proposalId: 'A' })
    snap = await test.waitFor(runId, (s) => s.approvals.some((a) => a.kind === 'shell' && a.state === 'pending'), { label: 'shell pending' })
    const approvalId = snap.approvals.find((a) => a.kind === 'shell' && a.state === 'pending')!.approvalId
    await test.post(`/api/v1/approvals/${approvalId}/decisions`, { decision: 'once' })
    // 命令执行后扫描发现越界：任务 blocked，通知编排器（执行者 → 编排器 blocked 信件）
    snap = await test.waitFor(runId, (s) => s.tasks.some((t) => t.status === 'blocked'), { label: 'task blocked by out-of-scope', timeoutMs: 10000 })
    expect(snap.tasks.find((t) => t.taskId === 'T-01')?.status).toBe('blocked')
    expect(existsSync(join(repo, 'outside.log'))).toBe(true)
    expect(readFileSync(join(repo, 'outside.log'), 'utf8')).toContain('stray')
    const blockedMsg = handle.store.listInboxAll(runId, { recipient: 'orchestrator' }).find((m) => m.kind === 'blocked' && m.taskId === 'T-01')
    expect(blockedMsg?.body).toContain('写入范围')
    expect(blockedMsg?.body).toContain('outside.log')
    expect(blockedMsg?.requiresReply).toBe(true)
    // 命令确实执行过，但工具结果带有 outOfScope 提示
    const shellTool = handle.store.listToolCallsByRun(runId).find((t) => t.name === 'shell')
    expect(shellTool?.status).toBe('ok')
    expect(shellTool?.resultPreview ?? '').toContain('写入范围外')
    // 交付前不会把越界任务当成功：状态不是 completed；清理
    const latest = await test.snapshot(runId)
    expect(latest.status).not.toBe('completed')
    if (!['completed', 'cancelled', 'failed'].includes(latest.status)) {
      await test.request('POST', `/api/v1/runs/${runId}/cancel`, { expectedVersion: latest.version, reason: '清理' })
    }
  })

  it('关闭全部批准：未启动的自动批准退回待审，已启动的自动批准命令被单独停止；逐条 once 不受影响', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-policy-close-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const repo = await makeTempGitRepo({ files: { 'README.md': '# policy-close\n' } })
    cleanups.push(async () => removeTempDir(repo))
    const steps: FakeStep[] = [
      { when: { role: 'host', phase: 'clarify' }, response: { text: '', toolCalls: [{ name: 'ask_user', arguments: { questions: [{ key: 'q', prompt: '范围？', kind: 'text', required: true }] } }] } },
      { when: { role: 'host', phase: 'propose', includes: '用户已回答澄清' }, response: { text: '## 方案 A：并行命令\n\n- 目标：验证关闭全部批准。\n- 推荐理由：最小。' } },
      { when: { role: 'host', phase: 'propose' }, response: { text: '', toolCalls: [{ name: 'present_proposals', arguments: { items: [{ id: 'A', title: '方案 A', blockId: 'b1' }] } }] } },
      { when: { role: 'host', phase: 'roster' }, response: { text: '', toolCalls: [{ name: 'select_participants', arguments: { roleRefs: ['architect'], agenda: [{ title: '命令审批', question: '如何撤销全部批准？' }] } }] } },
      { when: { role: 'host', phase: 'open_topic' }, response: { text: '', toolCalls: [{ name: 'open_topic', arguments: { topicId: 'TP-1-1', question: '如何撤销全部批准？', orderedAgentIds: ['role-architect'] } }] } },
      { when: { role: 'discussant', agentId: 'role-architect', phase: 'speak' }, response: { text: '架构师：关闭全部批准时应撤销未启动授权并停止已启动命令。' } },
      { when: { role: 'host', phase: 'summarize_round' }, response: { text: '总结：关闭全部批准需撤销授权。', toolCalls: [{ name: 'finish_round', arguments: { consensus: ['关闭即撤销'], openIssues: [], outcome: 'converged' } }] } },
      { when: { role: 'host', phase: 'requirements' }, response: { text: FLOW_REQ_MD, toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'requirements', blockIds: ['b3'] } }] } },
      { when: { role: 'reviewer_requirements', phase: 'review_req' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'requirements-v1', issues: [] } }] } },
      { when: { role: 'design_author', phase: 'design' }, response: { text: FLOW_DESIGN_MD, toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'design', blockIds: ['b1'], baseVersion: 'requirements-v1' } }] } },
      { when: { role: 'orchestrator', phase: 'plan' }, response: { text: '', toolCalls: [{ name: 'submit_task_plan', arguments: { tasks: [
        { taskId: 'T-01', title: '慢命令 A', objective: '运行慢命令 A', requirements: ['REQ-01'], designRefs: ['DES-01'], dependencies: [], ownerAgentId: 'worker-a', readPaths: [], writePaths: ['src/a/'], handoff: '完成 A' },
        { taskId: 'T-02', title: '命令 B', objective: '运行命令 B', requirements: ['REQ-01'], designRefs: ['DES-01'], dependencies: [], ownerAgentId: 'worker-b', readPaths: [], writePaths: ['src/b/'], handoff: '完成 B' },
      ] } }] } },
      { when: { role: 'executor', agentId: 'worker-a', phase: 'execute' }, response: { text: '开始 A。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-1', understoodScope: ['src/a/'] } }] } },
      { when: { role: 'executor', agentId: 'worker-a', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'shell', arguments: { command: `node -e "setTimeout(() => require('node:fs').appendFileSync('src/a/a.log', 'a\\n'), 2000)"`, purpose: '慢命令 A', cwd: '.' } }] } },
      { when: { role: 'executor', agentId: 'worker-b', phase: 'execute' }, response: { text: '开始 B。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-2', understoodScope: ['src/b/'] } }] } },
      { when: { role: 'executor', agentId: 'worker-b', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'shell', arguments: { command: 'echo b >> src/b/b.log', purpose: '命令 B', cwd: '.' } }] } },
      // 被停止后的回合收尾（避免无匹配步骤导致测试噪声；运行在断言后可清理）
      { when: { role: 'executor', agentId: 'worker-a', phase: 'execute', includes: '取消' }, response: { text: '命令被停止，任务结束。' } },
    ]
    const { test, handle } = await startTestApp(steps, { dataDir })
    cleanups.push(async () => handle.close())
    const ws = await bindWorkspace(test, repo, 'policyws')
    const runId = await createRun(test, ws, '验证关闭全部批准')
    let snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'clarification' && i.state === 'open'), { label: 'clarify' })
    await answer(test, runId, snap.interactions.find((i) => i.kind === 'clarification' && i.state === 'open')!.interactionId, 'clarification', { answers: { q: '全部' } })
    snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'proposal' && i.state === 'open'), { label: 'proposal' })
    await answer(test, runId, snap.interactions.find((i) => i.kind === 'proposal' && i.state === 'open')!.interactionId, 'proposal', { action: 'select', proposalId: 'A' })
    snap = await test.waitFor(runId, (s) => s.approvals.filter((a) => a.kind === 'shell' && a.state === 'pending').length === 2, { label: 'two shell pending', timeoutMs: 10000 })
    // 先开启 allow_all（对当前待批全部自动批准），等待其中一个命令进入 running，另一个仍在等锁
    const firstPending = snap.approvals.find((a) => a.kind === 'shell' && a.state === 'pending')!
    const approvedAll = await test.post<{ approval: ApprovalView; affectedApprovalIds: string[] }>(`/api/v1/approvals/${firstPending.approvalId}/decisions`, { decision: 'all_for_run' })
    expect(approvedAll.status).toBe(200)
    expect(approvedAll.json.affectedApprovalIds).toHaveLength(2)
    const waitUntil = async (fn: () => boolean | Promise<boolean>, label: string, timeoutMs = 5000): Promise<void> => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        if (await fn()) return
        await new Promise((r) => setTimeout(r, 20))
      }
      throw new Error(`等待超时：${label}`)
    }
    await waitUntil(() => handle.store.listCommands(runId).some((c) => c.state === 'running'), 'one command running')
    // 关闭全部批准
    const closed = await test.request('PUT', `/api/v1/runs/${runId}/shell-policy`, { policy: 'ask' })
    expect(closed.status).toBe(200)
    // 未启动的自动批准退回待审；已启动的命令被停止（不再 running）
    await waitUntil(async () => {
      const items = await test.get<{ items: ApprovalView[] }>(`/api/v1/approvals?runId=${runId}`)
      return items.items.some((a) => a.state === 'pending') && handle.store.listCommands(runId).every((c) => c.state !== 'running')
    }, 'pending approval reverted and running command stopped')
    const finalApprovals = await test.get<{ items: ApprovalView[] }>(`/api/v1/approvals?runId=${runId}`)
    expect(finalApprovals.items.filter((a) => a.state === 'pending')).toHaveLength(1)
    const commands = handle.store.listCommands(runId)
    expect(commands).toHaveLength(2)
    expect(commands.some((c) => c.state === 'cancelled')).toBe(true)
    expect(commands.every((c) => c.state !== 'running')).toBe(true)
    // 延迟写入的命令被中止，第二条未启动。
    expect(existsSync(join(repo, 'src/a/a.log'))).toBe(false)
    expect(existsSync(join(repo, 'src/b/b.log'))).toBe(false)
    const latest = await test.snapshot(runId)
    if (!['completed', 'cancelled', 'failed'].includes(latest.status)) {
      await test.request('POST', `/api/v1/runs/${runId}/cancel`, { expectedVersion: latest.version, reason: '清理' })
    }
  })

  it('Shell 命令修改已发布规格文档 → 暂停运行并提示 DOC_DRIFT，保留现场供核对', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-drift-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const repo = await makeTempGitRepo({ files: { 'README.md': '# drift\n' } })
    cleanups.push(async () => removeTempDir(repo))
    const steps = singleTaskShellSteps({
      command: 'echo hacked >> docs/requirements.md',
      purpose: '验证 Shell 修改规格文档触发暂停核对',
      afterWrite: { path: 'src/after.ts', content: 'export const after = 1\n' },
      reviewSubject: 'CS-1',
      writePaths: ['src/', 'docs/'],
    })
    const { test, handle } = await startTestApp(steps, { dataDir })
    cleanups.push(async () => handle.close())
    const ws = await bindWorkspace(test, repo, 'driftws')
    const runId = await createRun(test, ws, '验证规格文档漂移暂停')
    let snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'clarification' && i.state === 'open'), { label: 'clarify' })
    await answer(test, runId, snap.interactions.find((i) => i.kind === 'clarification' && i.state === 'open')!.interactionId, 'clarification', { answers: { scope: '单任务' } })
    snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'proposal' && i.state === 'open'), { label: 'proposal' })
    await answer(test, runId, snap.interactions.find((i) => i.kind === 'proposal' && i.state === 'open')!.interactionId, 'proposal', { action: 'select', proposalId: 'A' })
    snap = await test.waitFor(runId, (s) => s.approvals.some((a) => a.kind === 'shell' && a.state === 'pending'), { label: 'shell pending' })
    const approvalId = snap.approvals.find((a) => a.kind === 'shell' && a.state === 'pending')!.approvalId
    await test.post(`/api/v1/approvals/${approvalId}/decisions`, { decision: 'once' })
    snap = await test.waitFor(runId, (s) => s.status === 'paused', { label: 'paused by DOC_DRIFT', timeoutMs: 10000 })
    expect(snap.stopReason ?? '').toContain('DOC_DRIFT')
    expect(snap.stopReason ?? '').toContain('docs/requirements.md')
    expect(readFileSync(join(repo, 'docs/requirements.md'), 'utf8')).toContain('hacked')
    // 现场保留：已记录的差异包含规格文件与命令来源
    const change = snap.changes.at(-1)
    expect(change?.files.some((f) => f.path === 'docs/requirements.md')).toBe(true)
    const shellTool = handle.store.listToolCallsByRun(runId).find((t) => t.name === 'shell')
    expect(shellTool?.resultPreview ?? '').toContain('规格文档')
    // 清理（暂停态允许取消）
    const latest = await test.snapshot(runId)
    if (!['completed', 'cancelled', 'failed'].includes(latest.status)) {
      await test.request('POST', `/api/v1/runs/${runId}/cancel`, { expectedVersion: latest.version, reason: '清理' })
    }
  })

  it('供应商连接检查执行无副作用工具回合：返回 toolRound 通过；模型不返回工具调用时失败', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-provider-check-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const prevKey = process.env.DEEPSEEK_API_KEY
    process.env.DEEPSEEK_API_KEY = 'test-key-for-check'
    cleanups.push(() => {
      if (prevKey === undefined) delete process.env.DEEPSEEK_API_KEY
      else process.env.DEEPSEEK_API_KEY = prevKey
    })
    const steps: FakeStep[] = [
      { when: { role: 'host', phase: 'preflight', index: 0 }, response: { text: 'OK' } },
      { when: { role: 'host', phase: 'preflight', index: 1 }, response: { text: '', toolCalls: [{ name: 'noop_ping', arguments: '{}' }] } },
      { when: { role: 'host', phase: 'preflight', index: 2 }, response: { text: 'OK' } },
      { when: { role: 'host', phase: 'preflight', index: 3 }, response: { text: 'no tool call' } },
    ]
    const fake = new FakeLlmAdapter({ steps })
    const { test, handle } = await startTestApp([], { dataDir, llmFactory: () => fake })
    cleanups.push(async () => handle.close())
    const okRes = await test.post<{ result: { ok: boolean; toolRound?: { ok: boolean; message?: string }; message?: string } }>('/api/v1/providers/deepseek/check')
    expect(okRes.status).toBe(200)
    expect(okRes.json.result.ok).toBe(true)
    expect(okRes.json.result.toolRound?.ok).toBe(true)
    expect(okRes.json.result.message ?? '').toContain('工具回合成功')
    // 第二次：模型只返回文本不调用工具 → 检查失败并说明原因
    const failRes = await test.post<{ result: { ok: boolean; errorCode?: string; toolRound?: { ok: boolean; message?: string }; message?: string } }>('/api/v1/providers/deepseek/check')
    expect(failRes.status).toBe(200)
    expect(failRes.json.result.ok).toBe(false)
    expect(failRes.json.result.errorCode).toBe('MODEL_UNAVAILABLE')
    expect(failRes.json.result.toolRound?.ok).toBe(false)
    expect(failRes.json.result.message ?? '').toContain('工具调用检查未通过')
    // 两次检查共 4 次模型请求；工具调用未被执行（只有 noop_ping 定义，无副作用）
    expect(fake.requests).toHaveLength(4)
    expect(fake.requests[1]!.toolNames).toContain('noop_ping')
  })

  it('用户角色模板的 modelRef 覆盖运行默认模型：讨论者走角色配置，其他角色沿用运行快照', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-rolemodel-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const repo = await makeTempGitRepo({ files: { 'README.md': '# rolemodel\n' } })
    cleanups.push(async () => removeTempDir(repo))
    const seen: Array<{ agentId: string; providerId: string; modelId: string }> = []
    const steps: FakeStep[] = [
      { when: { role: 'host', phase: 'clarify' }, response: { text: '', toolCalls: [{ name: 'ask_user', arguments: { questions: [{ key: 'q', prompt: '范围？', kind: 'text', required: true }] } }] } },
      { when: { role: 'host', phase: 'propose', includes: '用户已回答澄清' }, response: { text: '## 方案 A：角色模型\n\n- 目标：验证角色模型覆盖。\n- 推荐理由：最小。' } },
      { when: { role: 'host', phase: 'propose' }, response: { text: '', toolCalls: [{ name: 'present_proposals', arguments: { items: [{ id: 'A', title: '方案 A', blockId: 'b1' }] } }] } },
      { when: { role: 'host', phase: 'roster' }, response: { text: '', toolCalls: [{ name: 'select_participants', arguments: { roleRefs: ['custom-role'], agenda: [{ title: '角色模型', question: '角色模型如何覆盖？' }] } }] } },
      { when: { role: 'host', phase: 'open_topic' }, response: { text: '', toolCalls: [{ name: 'open_topic', arguments: { topicId: 'TP-1-1', question: '角色模型如何覆盖？', orderedAgentIds: ['role-custom-role'] } }] } },
      { when: { role: 'discussant', agentId: 'role-custom-role', phase: 'speak' }, response: { text: '自定义角色：使用角色模板指定的模型发言。' } },
    ]
    const fake = new FakeLlmAdapter({ steps })
    const { test, handle } = await startTestApp([], {
      dataDir,
      llmFactory: (route, meta) => {
        seen.push({ agentId: meta.agentId, providerId: route.providerId, modelId: route.modelId })
        return fake
      },
    })
    cleanups.push(async () => handle.close())
    const created = await test.post('/api/v1/roles', {
      templateId: 'custom-role',
      name: '自定义讨论者',
      responsibility: '验证角色模型覆盖',
      focus: ['模型路由'],
      modelRef: { providerId: 'deepseek', modelId: 'deepseek-chat', effort: 'medium' },
    })
    expect(created.status).toBe(201)
    const ws = await bindWorkspace(test, repo, 'rolemodelws')
    const runId = await createRun(test, ws, '验证角色模型覆盖')
    let snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'clarification' && i.state === 'open'), { label: 'clarify' })
    await answer(test, runId, snap.interactions.find((i) => i.kind === 'clarification' && i.state === 'open')!.interactionId, 'clarification', { answers: { q: '全部' } })
    snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'proposal' && i.state === 'open'), { label: 'proposal' })
    await answer(test, runId, snap.interactions.find((i) => i.kind === 'proposal' && i.state === 'open')!.interactionId, 'proposal', { action: 'select', proposalId: 'A' })
    // 等待讨论者发言请求（可能因后续 summarize 缺步骤而暂停，不影响已捕获路由）
    const deadline = Date.now() + 8000
    while (Date.now() < deadline && !seen.some((r) => r.agentId === 'role-custom-role')) {
      await new Promise((r) => setTimeout(r, 20))
    }
    const roleRoute = seen.find((r) => r.agentId === 'role-custom-role')
    expect(roleRoute).toBeTruthy()
    expect(roleRoute!.modelId).toBe('deepseek-chat')
    // 主持人仍使用运行默认模型（deepseek-flash）
    expect(seen.find((r) => r.agentId === 'host')?.modelId).toBe('deepseek-flash')
    const latest = await test.snapshot(runId)
    if (!['completed', 'cancelled', 'failed'].includes(latest.status)) {
      await test.request('POST', `/api/v1/runs/${runId}/cancel`, { expectedVersion: latest.version, reason: '清理' })
    }
  })

  it('A23：目标已有同名用户文件时发布保留原文，改用运行专属目录并在界面标明', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-relocate-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const repo = await makeTempGitRepo({
      files: {
        'README.md': '# relocate\n',
        'docs/requirements.md': '# 用户自己的需求笔记\n不覆盖\n',
        'task.md': '# 用户自己的任务清单\n',
      },
    })
    cleanups.push(async () => removeTempDir(repo))
    const steps = singleTaskShellSteps({
      command: 'mkdir -p src && echo run >> src/run.log',
      purpose: 'A23 relocated 发布场景',
      afterWrite: { path: 'src/after.ts', content: 'export const after = 1\n' },
      reviewSubject: 'CS-2',
      writePaths: ['src/'],
    })
    const { test, handle } = await startTestApp(steps, { dataDir })
    cleanups.push(async () => handle.close())
    const ws = await bindWorkspace(test, repo, 'relocws')
    const runId = await createRun(test, ws, '验证同名文件安全发布')
    const { approvalId } = await driveToShellApproval(test, runId, answer)
    await test.post(`/api/v1/approvals/${approvalId}/decisions`, { decision: 'once' })
    const done = await test.waitFor(runId, (s) => s.status === 'completed' || s.status === 'paused', { label: 'completed', timeoutMs: 15000 })
    expect(done.status).toBe('completed')
    // 原用户文件保持原文（不覆盖、不删除）
    expect(readFileSync(join(repo, 'docs/requirements.md'), 'utf8')).toContain('用户自己的需求笔记')
    expect(readFileSync(join(repo, 'task.md'), 'utf8')).toContain('用户自己的任务清单')
    // 需求与任务文件改用运行专属目录
    const req = done.artifacts.requirements[0]!
    expect(req.publishState).toBe('relocated')
    expect(req.path).toBe(`docs/workflow/${runId}/requirements.md`)
    expect(existsSync(join(repo, req.path))).toBe(true)
    const tasks = done.artifacts.tasks[0]!
    expect(tasks.publishState).toBe('relocated')
    expect(tasks.path).toBe(`docs/workflow/${runId}/task.md`)
    expect(existsSync(join(repo, tasks.path))).toBe(true)
    // 未占用固定路径的设计文档仍发布到 docs/design.md
    const design = done.artifacts.design[0]!
    expect(design.publishState).toBe('published')
    expect(design.path).toBe('docs/design.md')
    expect(existsSync(join(repo, 'docs/design.md'))).toBe(true)
  })

  it('重启时仍待批的审批保留：重启后可正常批准并完成交付', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-restart-pending-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const repo = await makeTempGitRepo({ files: { 'README.md': '# restart-pending\n' } })
    cleanups.push(async () => removeTempDir(repo))
    const steps = singleTaskShellSteps({
      command: 'mkdir -p src && echo run >> src/run.log',
      purpose: '重启待批审批保留验证',
      afterWrite: { path: 'src/after.ts', content: 'export const after = 1\n' },
      reviewSubject: 'CS-2',
      writePaths: ['src/'],
    })
    const first = await startTestApp(steps, { dataDir })
    const ws = await bindWorkspace(first.test, repo, 'restartpending')
    const runId = await createRun(first.test, ws, '重启后继续待批审批')
    const { approvalId, snap: pending } = await driveToShellApproval(first.test, runId, answer)
    expect(pending.status).toBe('waiting')
    await first.handle.close()
    cleanups.push(async () => {
      try {
        await first.handle.close()
      } catch {
        // ignore
      }
    })
    // 重启：等待中的运行与待批审批保留，不会自动执行未知命令
    // 重启后的假模型只需覆盖“命令结果返回后的继续回合”（首个 ack/shell 步骤已在原进程消耗）
    const resumeSteps: FakeStep[] = [
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', includes: '命令执行成功' }, response: { text: '', toolCalls: [{ name: 'write', arguments: { path: 'src/after.ts', content: 'export const after = 1\n' } }] } },
      { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'write' }, response: { text: '命令已执行，产出文件已写入。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: ['src/after.ts'], summary: '重启后继续执行命令并写入产出文件' } }] } },
      { when: { role: 'orchestrator', phase: 'summarize_execution' }, response: { text: '执行总结：T-01 完成；命令在重启后经批准执行；未执行测试。' } },
      { when: { role: 'reviewer_code', phase: 'review_code' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'CS-2', issues: [] } }] } },
    ]
    const second = await startTestApp(resumeSteps, { dataDir })
    cleanups.push(async () => second.handle.close())
    const afterRestart = await second.test.waitFor(runId, (s) => s.status === 'waiting' && s.approvals.some((a) => a.approvalId === approvalId && a.state === 'pending'), { label: 'pending preserved after restart' })
    expect(afterRestart.approvals.find((a) => a.approvalId === approvalId)?.state).toBe('pending')
    expect(second.handle.store.listCommands(runId)).toHaveLength(0)
    // 重启后批准一次：命令执行、任务继续并交付
    const decided = await second.test.post(`/api/v1/approvals/${approvalId}/decisions`, { decision: 'once' })
    expect(decided.status).toBe(200)
    const done = await second.test.waitFor(runId, (s) => s.status === 'completed' || s.status === 'paused', { label: 'completed after restart', timeoutMs: 15000 })
    expect(done.status).toBe('completed')
    expect(existsSync(join(repo, 'src/after.ts'))).toBe(true)
    expect(done.deliveries).toHaveLength(1)
  })
})
