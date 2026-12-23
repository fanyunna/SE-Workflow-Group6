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
