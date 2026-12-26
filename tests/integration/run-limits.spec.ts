import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { makeTempGitRepo, removeTempDir } from '@se-workflow/test-support'
import { answer, bindWorkspace, createRun, startTestApp } from './helpers.js'
import { driveToShellApproval, singleTaskShellSteps } from './flows.js'

it('运行限制随创建冻结，超限议程重提，执行者按 ID 累计并复用', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'sew-limits-'))
  const repo = await makeTempGitRepo({ files: { 'README.md': '# limits' } })
  const steps = singleTaskShellSteps({ command: 'echo test', reviewSubject: 'CS-1' })
  steps.unshift({
    when: { role: 'host', phase: 'roster' },
    response: { text: '', toolCalls: [{ name: 'select_participants', arguments: {
      roleRefs: ['architect'], agenda: [{ title: '议题甲', question: '甲如何处理？' }, { title: '议题乙', question: '乙如何处理？' }],
    } }] },
  })
  const { test, handle } = await startTestApp(steps, { dataDir })
  try {
    const ws = await bindWorkspace(test, repo, 'limits')
    const url = '/api/v1/settings/run-limits'
    const limits = { maxTopics: 1, maxSubAgents: 1 }
    for (const invalid of [{ maxTopics: 11 }, { maxSubAgents: 0 }, { maxSubAgents: 1.5 }, { maxSubAgents: 41 }]) {
      expect((await test.request('PATCH', url, { ...limits, ...invalid })).status).toBe(400)
      expect((await test.request('POST', '/api/v1/runs', { workspaceId: ws, idea: '测试', ...invalid })).status).toBe(400)
    }
    expect((await test.request('PATCH', url, limits)).status).toBe(200)
    const id = await createRun(test, ws)
    expect((await test.request('PATCH', url, { maxTopics: 5, maxSubAgents: 5 })).status).toBe(200)
    expect(handle.store.getSetting('discussion.maxRounds')).toBe(1)
    expect(handle.store.getRun(id)?.config).toMatchObject({ ...limits, maxRounds: 1 })
    await driveToShellApproval(test, id, answer)
    expect(handle.store.listTopics(id).map(t => t.title)).toEqual(['执行方式'])
    const runtime = handle.runtime
    expect(runtime.executorLimitError(id, ['worker-dev', 'worker-dev', 'orchestrator'])).toBeNull()
    expect(runtime.ensureExecutor(id, 'worker-dev').agentId).toBe('worker-dev')
    expect(() => runtime.ensureExecutor(id, 'worker-extra')).toThrow('复用')
    expect(handle.store.listAgents(id).filter(a => a.role === 'executor')).toHaveLength(1)
  } finally {
    await handle.close()
    await removeTempDir(repo)
    rmSync(dataDir, { recursive: true, force: true })
  }
})
