import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DRIZZLE_TABLES } from '../src/schema.js'
import { MIGRATIONS } from '../src/migrations.js'
import { openStore, type Store } from '../src/store.js'
import { acquireInstanceLock } from '../src/instance-lock.js'

const dirs: string[] = []
const stores: Store[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'sew-storage-'))
  dirs.push(d)
  return d
}
function makeStore(): { store: Store; dataDir: string } {
  const dataDir = tempDir()
  const store = openStore({ dataDir })
  stores.push(store)
  return { store, dataDir }
}
afterEach(() => {
  for (const s of stores.splice(0)) s.close()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const RUN_CONFIG = {
  maxRounds: 3,
  modelRef: { providerId: 'deepseek', modelId: 'deepseek-flash', effort: 'high' as const },
  shellPolicy: 'ask' as const,
  workspaceMode: 'shared' as const,
  scheduler: { maxWorkers: 3, replyReminderSec: 90 },
  shell: { timeoutSec: 120 },
  context: { window: 128000, maxOutput: 8192, triggerRatio: 0.8, retainRatio: 0.16 },
}

function seedRun(store: Store, id: string, workspaceId: string): void {
  if (!store.getWorkspace(workspaceId)) {
    store.createWorkspace({ id: workspaceId, name: 'lab', realRoot: `/tmp/lab-${workspaceId}`, identity: 'x', gitState: 'ready', head: null, dirty: false })
  }
  store.createRun({
    id,
    workspaceId,
    title: '预约系统',
    workspaceLabel: 'lab',
    idea: '做个预约系统',
    gotStatus: 'active',
    phase: 'preflight',
    config: RUN_CONFIG,
    modelRef: RUN_CONFIG.modelRef,
    maxRounds: 3,
    startedAt: new Date().toISOString(),
  })
}

describe('预置模型', () => {
  it('首次建库按模型设置上下文窗口、输出预算和能力', () => {
    const { store } = makeStore()
    const shared = { providerId: 'deepseek', effort: 'high', tools: true, images: false, cacheUsage: true }
    expect(store.getModel('deepseek-flash')).toEqual({
      ...shared, modelId: 'deepseek-flash', window: 1_000_000, maxOutput: 65_536, thinking: true,
    })
    expect(store.getModel('deepseek-chat')).toEqual({
      ...shared, modelId: 'deepseek-chat', window: 128_000, maxOutput: 8_192, thinking: false,
    })
  })

  it('重新打开数据库保留自定义预算、缓存用量设置和删除结果', () => {
    const dataDir = tempDir()
    const store = openStore({ dataDir })
    const custom = { ...store.getModel('deepseek-flash')!, window: 256_000, maxOutput: 16_384, cacheUsage: false }
    try {
      store.upsertModel(custom)
      store.deleteModel('deepseek-chat')
    } finally {
      store.close()
    }
    const reopened = openStore({ dataDir })
    stores.push(reopened)
    expect(reopened.getModel('deepseek-flash')).toEqual(custom)
    expect(reopened.getModel('deepseek-chat')).toBeNull()
  })
})

describe('storage 迁移与 Drizzle 表结构', () => {
  it('迁移后可查询表，Drizzle 声明列与实际 SQLite 列一致', () => {
    const { store } = makeStore()
    for (const [jsName, table] of Object.entries(DRIZZLE_TABLES)) {
      const nameSym = Object.getOwnPropertySymbols(table).find((s) => String(s).includes('drizzle:Name'))
      const name = nameSym ? String((table as unknown as Record<symbol, unknown>)[nameSym]) : jsName
      const columns = store.db.prepare(`PRAGMA table_info(${name})`).all() as Array<{ name: string }>
      expect(columns.length, `表 ${name} 不存在`).toBeGreaterThan(0)
      const actual = columns.map((c) => c.name).sort()
      const declared = Object.values(table as unknown as Record<string, { name?: unknown }>)
        .map((c) => (c && typeof c === 'object' && typeof c.name === 'string' ? c.name : null))
        .filter((n): n is string => n != null)
        .sort()
      expect(declared, `表 ${name} 的 Drizzle 声明与迁移不一致`).toEqual(actual)
    }
    const versions = store.db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{ version: number }>
    expect(versions.map((v) => v.version)).toEqual(MIGRATIONS.map((m) => m.version))
  })

  it('重复打开同一数据目录保持幂等且不重复建表', () => {
    const { store: first, dataDir } = makeStore()
    seedRun(first, 'W-1', 'ws-1')
    first.close()
    stores.pop()
    const second = openStore({ dataDir })
    stores.push(second)
    expect(second.getRun('W-1')?.title).toBe('预约系统')
    expect(second.getRun('W-1')?.lastSeq).toBe(0)
  })

  it('全局唯一活动运行：等待/暂停也占名额，终态后可新建', () => {
    const { store } = makeStore()
    seedRun(store, 'W-1', 'ws-1')
    expect(() => seedRun(store, 'W-2', 'ws-1')).toThrow()
    store.updateRun('W-1', { status: 'paused' })
    expect(() => seedRun(store, 'W-2', 'ws-1')).toThrow()
    expect(store.getActiveRun()?.runId).toBe('W-1')
    store.updateRun('W-1', { status: 'completed', endedAt: new Date().toISOString() })
    expect(() => seedRun(store, 'W-2', 'ws-1')).not.toThrow()
    expect(store.getActiveRun()?.runId).toBe('W-2')
  })
})

describe('内容对象、事件与 outbox', () => {
  it('对象按摘要寻址且读回校验，缺失返回 null', () => {
    const { store } = makeStore()
    const hash = store.putObject('你好，世界')
    expect(hash).toHaveLength(64)
    expect(store.getObjectText(hash)).toBe('你好，世界')
    expect(store.hasObject(hash)).toBe(true)
    expect(store.getObjectText('0'.repeat(64))).toBeNull()
  })

  it('事件序号严格递增、同事务业务行与事件一起提交，监听者在提交后收到', () => {
    const { store } = makeStore()
    seedRun(store, 'W-1', 'ws-1')
    const seen: number[] = []
    store.onEvent((e) => seen.push(e.seq))
    let rolledBack: number[] = []
    try {
      store.tx(() => {
        rolledBack.push(store.appendEvent('W-1', { kind: 'run.status', payload: { from: 'active', to: 'waiting', reason: 'x' } }).seq)
        throw new Error('boom')
      })
    } catch {
      // expected
    }
    expect(rolledBack).toEqual([1])
    expect(store.getLastSeq('W-1')).toBe(0)
    expect(seen).toEqual([])
    const env = store.appendEvent('W-1', { kind: 'run.status', payload: { from: 'active', to: 'waiting', reason: '等待用户' } })
    expect(env.seq).toBe(1)
    expect(seen).toEqual([1])
    expect(store.getLastSeq('W-1')).toBe(1)
    const list = store.getAllEvents('W-1')
    expect(list).toHaveLength(1)
    expect(list[0]!.payload.reason).toBe('等待用户')
    // 未注册事件或非法负载被拒绝
    expect(() => store.appendEvent('W-1', { kind: 'run.status', payload: { from: 'nope', to: 'waiting' } as never })).toThrow()
  })

  it('outbox 领取、失败重试与取消', () => {
    const { store } = makeStore()
    seedRun(store, 'W-1', 'ws-1')
    const op = store.enqueueOutbox('W-1', 'agent.turn', { agentId: 'host' })
    const claimed = store.claimOutbox(1)
    expect(claimed).toHaveLength(1)
    expect(claimed[0]!.operationId).toBe(op)
    expect(claimed[0]!.attempts).toBe(1)
    expect(store.claimOutbox(1)).toHaveLength(0)
    store.failOutbox(claimed[0]!.id, 'temporary', 0)
    const again = store.claimOutbox(1)
    expect(again).toHaveLength(1)
    expect(again[0]!.attempts).toBe(2)
    store.completeOutbox(again[0]!.id)
    expect(store.listOutbox('W-1')[0]!.state).toBe('done')
    store.enqueueOutbox('W-1', 'agent.turn', { agentId: 'host' }, 'op-2')
    store.cancelOutboxForRun('W-1')
    expect(store.listOutbox('W-1').find((o) => o.operationId === 'op-2')!.state).toBe('cancelled')
  })

  it('单实例锁拒绝存活进程重复占用，陈旧锁可回收', () => {
    const dataDir = tempDir()
    const lock = acquireInstanceLock(dataDir)
    expect(existsSync(lock.path)).toBe(true)
    // 写入另一个存活 PID 模拟已被占用：使用当前进程号以外的存活进程（父进程）
    const otherPid = process.ppid
    if (otherPid && otherPid !== process.pid) {
      const path = join(dataDir, 'instance.lock')
      const fs = require('node:fs') as typeof import('node:fs')
      const original = fs.readFileSync(path, 'utf8')
      fs.writeFileSync(path, `${otherPid}\n`)
      expect(() => acquireInstanceLock(dataDir)).toThrow()
      fs.writeFileSync(path, '99999999\n')
      const recovered = acquireInstanceLock(dataDir)
      recovered.release()
      fs.writeFileSync(path, original)
    }
    lock.release()
    expect(existsSync(lock.path)).toBe(false)
  })
})

describe('cycles 成员与方案推荐字段', () => {
  it('cycles memberIds：创建写入、缺省空数组、读取与更新', () => {
    const { store } = makeStore()
    seedRun(store, 'W-1', 'ws-1')
    store.createThread('W-1', 'H-1')
    store.createCycle('W-1', 'H-1', 1, {
      issueRefs: ['ISS-1'],
      previousVersion: 'v1',
      memberIds: ['role-architect', 'role-temp-1'],
    })
    expect(store.getLatestCycle('W-1')).toEqual({
      threadId: 'H-1',
      cycleNo: 1,
      status: 'open',
      issueRefs: ['ISS-1'],
      previousVersion: 'v1',
      memberIds: ['role-architect', 'role-temp-1'],
    })
    // 持久化在 cycles.member_ids_json（JSON 数组）
    const raw = store.db.prepare('SELECT member_ids_json FROM cycles WHERE run_id = ? AND cycle_no = ?').get('W-1', 1) as {
      member_ids_json: string
    }
    expect(JSON.parse(raw.member_ids_json)).toEqual(['role-architect', 'role-temp-1'])

    store.updateCycleMembers('W-1', 1, ['role-dev'])
    expect(store.getLatestCycle('W-1')?.memberIds).toEqual(['role-dev'])

    // 不传 memberIds 的新一届缺省为空数组
    store.createCycle('W-1', 'H-1', 2)
    expect(store.getLatestCycle('W-1')).toMatchObject({ cycleNo: 2, issueRefs: [], memberIds: [] })
  })

  it('proposals recommendation：createBatch 入库，getBatches 按可选字段返回', () => {
    const { store } = makeStore()
    seedRun(store, 'W-1', 'ws-1')
    store.createBatch('W-1', 1, [
      { proposalId: 'P-1', title: '方案一', contentRef: 'ref-1', preview: '预览一', recommended: true, recommendation: '推荐方案一' },
      { proposalId: 'P-2', title: '方案二', contentRef: 'ref-2', preview: '预览二' },
    ])
    const batches = store.getBatches('W-1')
    expect(batches).toHaveLength(1)
    expect(batches[0]!.proposals[0]).toEqual({
      proposalId: 'P-1',
      title: '方案一',
      contentRef: 'ref-1',
      preview: '预览一',
      recommended: true,
      recommendation: '推荐方案一',
    })
    // 未提供 recommendation 时保持旧返回形状（不出现该键）
    expect(batches[0]!.proposals[1]).toEqual({
      proposalId: 'P-2',
      title: '方案二',
      contentRef: 'ref-2',
      preview: '预览二',
      recommended: false,
    })
    expect('recommendation' in batches[0]!.proposals[1]!).toBe(false)
  })
})

describe('outbox 精准取消与审批字段清空', () => {
  it('cancelOutboxForApproval 只取消目标运行/审批的 command.run 待执行行', () => {
    const { store } = makeStore()
    seedRun(store, 'W-1', 'ws-1')

    // 两条已领取（claimed）的目标审批命令
    const opClaimed1 = store.enqueueOutbox('W-1', 'command.run', { approvalId: 'AP-1', commandId: 'CMD-1' })
    const opClaimed2 = store.enqueueOutbox('W-1', 'command.run', { approvalId: 'AP-1', commandId: 'CMD-2' })
    expect(store.claimOutbox(2).map((o) => o.operationId).sort()).toEqual([opClaimed1, opClaimed2].sort())

    // 一条已完成（done）的目标审批命令，不应被改成 cancelled
    const opDone = store.enqueueOutbox('W-1', 'command.run', { approvalId: 'AP-1', commandId: 'CMD-3' })
    const claimedDone = store.claimOutbox(1)
    expect(claimedDone).toHaveLength(1)
    expect(claimedDone[0]!.operationId).toBe(opDone)
    store.completeOutbox(claimedDone[0]!.id)

    // 一条待执行（pending）的目标审批命令
    const opPending = store.enqueueOutbox('W-1', 'command.run', { approvalId: 'AP-1', commandId: 'CMD-4' })
    // 其它审批的 command.run、同 payload 但非 command.run 的 outbox 都不应受影响
    const opOtherApproval = store.enqueueOutbox('W-1', 'command.run', { approvalId: 'AP-2', commandId: 'CMD-5' })
    const opOtherKind = store.enqueueOutbox('W-1', 'schedule', { approvalId: 'AP-1' })

    // 另一运行里同 approvalId 的 command.run 不应被误伤
    store.updateRun('W-1', { status: 'completed', endedAt: new Date().toISOString() })
    seedRun(store, 'W-2', 'ws-1')
    const opOtherRun = store.enqueueOutbox('W-2', 'command.run', { approvalId: 'AP-1', commandId: 'CMD-6' })

    expect(store.cancelOutboxForApproval('W-1', 'AP-1')).toBe(3)

    const stateOf = (operationId: string): string => store.listOutbox().find((o) => o.operationId === operationId)!.state
    expect(stateOf(opClaimed1)).toBe('cancelled')
    expect(stateOf(opClaimed2)).toBe('cancelled')
    expect(stateOf(opPending)).toBe('cancelled')
    expect(stateOf(opDone)).toBe('done')
    expect(stateOf(opOtherApproval)).toBe('pending')
    expect(stateOf(opOtherKind)).toBe('pending')
    expect(stateOf(opOtherRun)).toBe('pending')
    // 幂等：再次调用不再命中待取消行
    expect(store.cancelOutboxForApproval('W-1', 'AP-1')).toBe(0)
  })

  it('updateApproval 支持 null 清空 decision/commandId/reason/resolvedAt', () => {
    const { store } = makeStore()
    seedRun(store, 'W-1', 'ws-1')
    store.insertApproval({
      id: 'approval-row-1',
      runId: 'W-1',
      approvalId: 'AP-1',
      kind: 'shell',
      command: 'echo hi',
      cwd: '/tmp',
      purpose: '测试',
      timeoutSec: 120,
      fingerprint: 'fp-1',
    })
    const granted = store.updateApproval('AP-1', {
      state: 'granted',
      decision: 'once',
      commandId: 'CMD-1',
      reason: '用户批准',
      resolvedAt: '2026-01-01T00:00:00.000Z',
      auto: false,
    })
    expect(granted).toMatchObject({
      state: 'granted',
      decision: 'once',
      commandId: 'CMD-1',
      reason: '用户批准',
      resolvedAt: '2026-01-01T00:00:00.000Z',
    })

    // granted → pending：显式传 null 清空为 SQL NULL（undefined 仍表示不修改）
    const reset = store.updateApproval('AP-1', {
      state: 'pending',
      decision: null,
      commandId: null,
      reason: null,
      resolvedAt: null,
      auto: false,
    })
    expect(reset?.state).toBe('pending')
    expect(reset?.decision).toBeUndefined()
    expect(reset?.commandId).toBeUndefined()
    expect(reset?.reason).toBeUndefined()
    expect(reset?.resolvedAt).toBeUndefined()
    const raw = store.db
      .prepare('SELECT decision, command_id, reason, resolved_at FROM approvals WHERE approval_id = ?')
      .get('AP-1') as Record<string, unknown>
    expect(raw).toEqual({ decision: null, command_id: null, reason: null, resolved_at: null })
  })
})

describe('存储边界', () => {
  it('数据目录包含 sqlite、objects、logs、backups；不写入目标工作区', () => {
    const { store, dataDir } = makeStore()
    for (const p of ['workflow.sqlite', 'objects', 'logs', 'backups']) {
      expect(existsSync(join(dataDir, p)), p).toBe(true)
    }
    expect(store.listSettings()['scheduler.maxWorkers']).toBe(3)
    expect(store.getProvider('deepseek')?.credentialRef).toBe('env:DEEPSEEK_API_KEY')
  })
})
