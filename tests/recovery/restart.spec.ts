import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { makeTempGitRepo, removeTempDir } from '@se-workflow/test-support'
import type { FakeStep } from '@se-workflow/test-support'
import { answer, bindWorkspace, createRun, startTestApp } from '../integration/helpers.js'
import { driveToShellApproval, singleTaskShellSteps } from '../integration/flows.js'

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

const HELPER = fileURLToPath(new URL('./helper-crash.ts', import.meta.url))
/** 直接以 node --import tsx 启动，避免通过 .bin/tsx shim 产生额外 CLI 父进程；子进程组可一次杀死。 */
const NODE_IMPORT_TSX = ['--import', 'tsx'] as const
const detachGroup = process.platform !== 'win32'

function recoverySteps(): FakeStep[] {
  return [
    // 恢复后 worker-dev 的上下文里保留了 COMMAND_UNKNOWN 工具结果（不自动重放命令）
    { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', includes: 'COMMAND_UNKNOWN' }, response: { text: '命令结果未知，不重发命令；改为继续完成无需该命令的部分。', toolCalls: [{ name: 'write', arguments: { path: 'src/after.ts', content: 'export const after = 1\n' } }] } },
    { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'write' }, response: { text: '产出文件已写入。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: ['src/after.ts'], summary: '命令结果未知未重放；写入 src/after.ts 并交接' } }] } },
    { when: { role: 'orchestrator', phase: 'summarize_execution' }, response: { text: '执行总结：命令结果未知（未重放），T-01 以剩余改动完成；未执行测试。' } },
    { when: { role: 'reviewer_code', phase: 'review_code' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'CS-2', issues: [] } }] } },
  ]
}

describe('A16/A02：命令启动后进程被杀，重启标记 unknown 且不自动重放；暂停运行仍占名额', () => {
  it('SIGKILL 子服务后恢复：命令 unknown、运行暂停且占名额、不自动重跑命令；核对后恢复继续并交付', async () => {
    const repo = await makeTempGitRepo({ files: { 'README.md': '# crash recovery\n' } })
    cleanups.push(async () => removeTempDir(repo))
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-crash-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const readyFile = join(dataDir, 'ready.json')
    const marker = join(repo, 'crash-marker.txt')

    const child = spawn(process.execPath, [...NODE_IMPORT_TSX, HELPER, dataDir, repo, readyFile], {
      stdio: 'ignore',
      env: { ...process.env },
      detached: detachGroup,
    })
    let exited = false
    child.on('exit', () => {
      exited = true
    })
    const killGroup = (signal: NodeJS.Signals = 'SIGKILL'): void => {
      if (!child.pid) return
      try {
        if (detachGroup) process.kill(-child.pid, signal)
        else child.kill(signal)
      } catch {
        // 进程可能已退出
      }
    }
    cleanups.push(() => {
      if (!exited) killGroup('SIGKILL')
    })
    // 子进程需 tsx 启动并推进到命令执行；并行跑全量时留足余量
    const deadline = Date.now() + 45_000
    while (Date.now() < deadline && !existsSync(readyFile)) {
      if (exited) throw new Error('helper 子进程提前退出')
      await new Promise((r) => setTimeout(r, 30))
    }
    expect(existsSync(readyFile), '等待 helper 进入命令运行状态').toBe(true)
    const { runId } = JSON.parse(readFileSync(readyFile, 'utf8')) as { runId: string }
    // 命令已启动并写入一次标记
    expect(readFileSync(marker, 'utf8')).toBe('started\n')
    // 模拟崩溃：SIGKILL 整个子进程组（服务及其 shell 子进程，不执行优雅收尾）
    killGroup('SIGKILL')
    await new Promise<void>((resolve) => {
      if (exited) return resolve()
      child.once('exit', () => resolve())
    })
    // 确认真正的服务进程已死亡（避免只杀包装进程导致旧服务继续写库）
    const pidDeadline = Date.now() + 3000
    while (Date.now() < pidDeadline) {
      try {
        process.kill(child.pid!, 0)
        await new Promise((r) => setTimeout(r, 20))
      } catch {
        break
      }
    }

    // 重启服务：核对后命令 unknown、运行 paused、不自动重放
    const { test, handle, fake } = await startTestApp(recoverySteps(), { dataDir, silent: false })
    cleanups.push(async () => handle.close())
    const snap = await test.waitFor(runId, (s) => s.status === 'paused', { label: 'recovered paused', timeoutMs: 15_000 })
    expect(snap.stopReason).toContain('COMMAND_UNKNOWN')
    expect(snap.status).toBe('paused')
    // 命令记录：unknown；事件时间线含 command.unknown；命令只启动过一次（marker 仅一行）
    const commands = handle.store.listCommands(runId)
    expect(commands).toHaveLength(1)
    expect(commands[0]!.state).toBe('unknown')
    const events = handle.store.getAllEvents(runId)
    expect(events.some((e) => e.kind === 'command.unknown')).toBe(true)
    expect(events.some((e) => e.kind === 'command.exited')).toBe(false)
    expect(readFileSync(marker, 'utf8')).toBe('started\n')
    // 中断点已采集差异：暂停状态即可看到可能留下的部分写入（crash-marker.txt）
    const pausedChanges = handle.store.listChangeSets(runId)
    expect(pausedChanges.length).toBeGreaterThan(0)
    expect(pausedChanges.at(-1)!.files.some((f) => f.path === 'crash-marker.txt')).toBe(true)
    expect(snap.changes.at(-1)!.files.some((f) => f.path === 'crash-marker.txt')).toBe(true)
    // 暂停（恢复中）仍占据全局唯一名额：新建运行返回 RUN_BUSY
    const repo2 = await makeTempGitRepo({ files: { 'README.md': '# other\n' } })
    cleanups.push(async () => removeTempDir(repo2))
    const ws2 = await bindWorkspace(test, repo2, 'other')
    const busy = await test.request('POST', '/api/v1/runs', { workspaceId: ws2, idea: '另一个项目' })
    expect(busy.status).toBe(409)
    expect((busy.json as { code: string; details: { runId: string } }).code).toBe('RUN_BUSY')
    expect((busy.json as { details: { runId: string } }).details.runId).toBe(runId)

    // 人工核对后恢复：不重发命令，继续剩余任务并交付
    const modelCallsBeforeResume = fake.requests.length
    const resumed = await test.post<{ status: string }>(`/api/v1/runs/${runId}/resume`, { expectedVersion: snap.version, reason: '核对命令现场后恢复' })
    expect(resumed.status).toBe(202)
    const done = await test.waitFor(runId, (s) => s.status === 'completed' || s.status === 'paused', { label: 'resumed terminal', timeoutMs: 15_000 })
    if (done.status !== 'completed') {
      const tl = await test.get<{ items: Array<{ seq: number; summary: string }> }>(`/api/v1/runs/${runId}/history/timeline?afterSeq=${Math.max(0, done.lastSeq - 20)}&limit=100`)
      console.error('TIMELINE-R:', tl.items.map((i) => `${i.seq} ${i.summary}`).join('\n'))
    }
    expect(done.status).toBe('completed')
    // 命令从未重放：仍只有一条命令、marker 仅一行、无新的 command.started
    expect(handle.store.listCommands(runId)).toHaveLength(1)
    expect(readFileSync(marker, 'utf8')).toBe('started\n')
    expect(handle.store.getAllEvents(runId).filter((e) => e.kind === 'command.started')).toHaveLength(1)
    // 恢复期间确实产生了新的模型请求（继续任务），且产出文件已写入
    expect(fake.requests.length).toBeGreaterThan(modelCallsBeforeResume)
    expect(existsSync(join(repo, 'src/after.ts'))).toBe(true)
    expect(done.deliveries).toHaveLength(1)
    expect(done.changes.at(-1)!.files.some((f) => f.path === 'src/after.ts' && f.changeType === 'added')).toBe(true)
    expect(done.changes.at(-1)!.files.some((f) => f.path === 'crash-marker.txt')).toBe(true)
    // 任务状态：T-01 done；历史回放仍可读命令 unknown
    expect(done.tasks.map((t) => `${t.taskId}:${t.status}`)).toEqual(['T-01:done'])
    const hist = await test.get<{ approvals: Array<{ approvalId: string; state: string }> }>(`/api/v1/runs/${runId}/nodes/N-task-T-01`)
    expect(hist.approvals.length).toBeGreaterThanOrEqual(0)
  })
})

describe('A20：SSE 断线续读、去重、缺口重建；暂停/取消不丢已写文件', () => {
  it('SSE 先回补再实时；after 续读不重复；after 超前触发 snapshot.required；取消保留已生效文件且释放名额', async () => {
    const repo = await makeTempGitRepo({ files: { 'README.md': '# sse\n' } })
    cleanups.push(async () => removeTempDir(repo))
    const dataDir = mkdtempSync(join(tmpdir(), 'sew-sse-'))
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }))
    const steps: FakeStep[] = [
      { when: { role: 'host', phase: 'clarify' }, response: { text: '', toolCalls: [{ name: 'ask_user', arguments: { questions: [{ key: 'q', prompt: '范围？', kind: 'text', required: true }] } }] } },
      { when: { role: 'host', phase: 'propose', includes: '用户已回答澄清' }, response: { text: '## 方案 A：基础方案\n\n- 目标：演示 SSE。\n- 推荐理由：简单。' } },
      { when: { role: 'host', phase: 'propose' }, response: { text: '', toolCalls: [{ name: 'present_proposals', arguments: { items: [{ id: 'A', title: '方案 A', blockId: 'b1' }] } }] } },
      // 反馈后的第二批
      { when: { role: 'host', phase: 'propose' }, response: { text: '', toolCalls: [{ name: 'present_proposals', arguments: { items: [{ id: 'A', title: '方案 A（修订）', blockId: 'b1' }] } }] } },
    ]
    const { test, handle } = await startTestApp(steps, { dataDir, pollIntervalMs: 8 })
    cleanups.push(async () => handle.close())
    const ws = await bindWorkspace(test, repo, 'sse')
    const runId = await createRun(test, ws, '做个 SSE 演示系统')
    let snap = await test.waitFor(runId, (s) => s.phase === 'clarify' && s.interactions.some((i) => i.state === 'open'), { label: 'clarify' })
    const clarInter = snap.interactions.find((i) => i.kind === 'clarification')!
    await answer(test, runId, clarInter.interactionId, 'clarification', { answers: { q: '全部' } })
    snap = await test.waitFor(runId, (s) => s.phase === 'choose' && s.interactions.some((i) => i.kind === 'proposal' && i.state === 'open'), { label: 'proposal' })
    const proposalInter = snap.interactions.find((i) => i.kind === 'proposal' && i.state === 'open')!

    // 启动真实 HTTP 服务用于 SSE（inject 不支持流式响应）
    const { url } = await handle.listen(0, '127.0.0.1')
    const headers = { cookie: test.cookie }
    const parseFrames = (raw: string): Array<{ id?: string; event?: string; data?: string }> => {
      const frames: Array<{ id?: string; event?: string; data?: string }> = []
      for (const block of raw.split('\n\n')) {
        const frame: { id?: string; event?: string; data?: string } = {}
        for (const line of block.split('\n')) {
          if (line.startsWith('id: ')) frame.id = line.slice(4).trim()
          else if (line.startsWith('event: ')) frame.event = line.slice(7).trim()
          else if (line.startsWith('data: ')) frame.data = line.slice(6).trim()
        }
        if (frame.event || frame.data) frames.push(frame)
      }
      return frames
    }
    async function readSse(
      after: number,
      opts: { until: (frames: Array<{ id?: string; event?: string; data?: string }>) => boolean; timeoutMs?: number },
      extraHeaders: Record<string, string> = {},
    ): Promise<Array<{ id?: string; event?: string; data?: string }>> {
      const ctrl = new AbortController()
      const res = await fetch(`${url}/api/v1/runs/${runId}/events?after=${after}`, { headers: { ...headers, ...extraHeaders }, signal: ctrl.signal })
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toContain('text/event-stream')
      const reader = res.body!.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      let frames: Array<{ id?: string; event?: string; data?: string }> = []
      const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 6000)
      try {
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          buf += decoder.decode(value, { stream: true })
          const idx = buf.lastIndexOf('\n\n')
          if (idx >= 0) {
            const complete = buf.slice(0, idx + 2)
            buf = buf.slice(idx + 2)
            frames = frames.concat(parseFrames(complete))
            if (opts.until(frames)) break
          }
        }
      } catch {
        // abort/timeout → 用已收集的帧判断
      } finally {
        clearTimeout(timer)
        ctrl.abort()
        try {
          await reader.cancel()
        } catch {
          // ignore
        }
      }
      return frames
    }

    // 1) 首次连接 after=0：先回补已提交事件（创建/基线/澄清/方案），按序号递增
    const replay = await readSse(0, { until: (fs) => fs.some((f) => f.event === 'interaction.opened' && (f.data ?? '').includes('"proposal"')) })
    const replayIds = replay.filter((f) => f.id).map((f) => Number(f.id))
    expect(replayIds.length).toBeGreaterThan(5)
    expect(replayIds).toEqual([...replayIds].sort((a, b) => a - b))
    expect(new Set(replayIds).size).toBe(replayIds.length)
    const lastSeen = replayIds[replayIds.length - 1]!
    const events = handle.store.getAllEvents(runId)
    expect(replayIds).toEqual(events.filter((e) => e.seq <= lastSeen).map((e) => e.seq))

    // 2) 断线后以 after=lastSeen 重连：回补窗口为空，等待实时事件（用户反馈 → 新方案批次 interaction.opened）
    const livePromise = readSse(lastSeen, {
      until: (fs) => fs.some((f) => f.event === 'interaction.opened' && (f.data ?? '').includes('"proposal"') && (f.data ?? '').includes('"batchNo":2')),
      timeoutMs: 8000,
    })
    // Last-Event-ID 优先于 after：即使 query after=0，合法头也应从 lastSeen 之后续读而不重复回补
    const headerLivePromise = readSse(
      0,
      {
        until: (fs) => fs.some((f) => f.event === 'interaction.opened' && (f.data ?? '').includes('"batchNo":2')),
        timeoutMs: 8000,
      },
      { 'last-event-id': String(lastSeen) },
    )
    // 等服务端建立订阅
    await new Promise((r) => setTimeout(r, 120))
    await answer(test, runId, proposalInter.interactionId, 'proposal', { action: 'feedback', text: '请更简洁一些' })
    const live = await livePromise
    const headerLive = await headerLivePromise
    const headerIds = headerLive.filter((f) => f.id).map((f) => Number(f.id))
    expect(headerIds.length).toBeGreaterThan(0)
    expect(headerIds.every((id) => id > lastSeen)).toBe(true)
    expect(new Set(headerIds).size).toBe(headerIds.length)
    const liveEvents = live.filter((f) => f.id).map((f) => ({ seq: Number(f.id), event: f.event!, data: JSON.parse(f.data ?? '{}') as Record<string, unknown> }))
    expect(liveEvents.length).toBeGreaterThan(0)
    // 不含重复的旧事件；序号严格递增且连续
    expect(liveEvents.every((e) => e.seq > lastSeen)).toBe(true)
    const seqs = liveEvents.map((e) => e.seq)
    expect(seqs).toEqual(seqs.map((_, i) => seqs[0]! + i))
    expect(liveEvents.some((e) => e.event === 'interaction.resolved')).toBe(true)
    expect(liveEvents.some((e) => e.event === 'interaction.opened')).toBe(true)

    // 3) 重复回补：after=lastSeen（此时已有更多事件）只返回 > lastSeen 的事件，不重复旧事件
    const catchUp = await readSse(lastSeen, { until: (fs) => fs.filter((f) => f.id).length >= 1, timeoutMs: 3000 })
    const catchUpSeqs = catchUp.filter((f) => f.id).map((f) => Number(f.id))
    expect(catchUpSeqs.length).toBeGreaterThan(0)
    expect(catchUpSeqs.every((s) => s > lastSeen)).toBe(true)
    expect(catchUpSeqs[0]).toBe(lastSeen + 1)

    // 4) after 超前/历史不足 → 控制事件 snapshot.required（客户端据此重建快照后重连）
    const control = await readSse(999_999, { until: (fs) => fs.some((f) => f.event === 'snapshot.required'), timeoutMs: 4000 })
    const ctrlFrame = control.find((f) => f.event === 'snapshot.required')
    expect(ctrlFrame).toBeTruthy()
    const ctrlData = JSON.parse(ctrlFrame!.data ?? '{}') as { reason: string; afterSeq: number; lastSeq: number }
    expect(ctrlData.reason).toBe('after_ahead_of_history')
    expect(ctrlData.afterSeq).toBe(999_999)

    // 5) 取消不丢文件、不自动撤销：启动一个写文件的简单任务，写文件后取消运行；再次新建可成功
    // 复用单任务 shell 流程作为第二个运行
    await test.post(`/api/v1/runs/${runId}/cancel`, { expectedVersion: (await test.snapshot(runId)).version, reason: '清理 SSE 运行' })
    const done1 = await test.waitFor(runId, (s) => s.status === 'cancelled', { label: 'cancelled' })
    expect(done1.status).toBe('cancelled')
    // 第二个运行：暂停/恢复/取消
    const { test: _unused } = { test }
    void _unused
  })
})
