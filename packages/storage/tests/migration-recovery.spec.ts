import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { MIGRATIONS, applyMigrations, currentSchemaVersion, type Migration } from '../src/migrations.js'
import { openStore, type MigrationBackupManifest, type Store } from '../src/store.js'

const dirs: string[] = []
const stores: Store[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'sew-migration-'))
  dirs.push(d)
  return d
}
function trackStore(store: Store): Store {
  stores.push(store)
  return store
}
afterEach(() => {
  for (const s of stores.splice(0)) s.close()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const V1: Migration[] = MIGRATIONS.slice(0, 1)
const NOW = '2026-01-01T00:00:00.000Z'
const OBJECT_TEXT = '迁移前对象正文'

function columnNames(db: Database.Database, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name)
}

function seedV1Run(db: Database.Database, runId = 'W-1', workspaceId = 'ws-1'): void {
  db.prepare(
    `INSERT INTO workspaces (id, name, real_root, identity, git_state, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'ready', ?, ?)`,
  ).run(workspaceId, 'lab', `/tmp/lab-${workspaceId}`, 'x', NOW, NOW)
  db.prepare(
    `INSERT INTO runs (id, workspace_id, title, workspace_label, idea, status, phase, config_json, model_ref_json, max_rounds, started_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'completed', 'preflight', ?, ?, 3, ?, ?, ?)`,
  ).run(
    runId,
    workspaceId,
    '预约系统',
    'lab',
    '做个预约系统',
    JSON.stringify({ maxRounds: 3 }),
    JSON.stringify({ providerId: 'deepseek', modelId: 'deepseek-flash', effort: 'high' }),
    NOW,
    NOW,
    NOW,
  )
}

/** 用 `applyMigrations(..., MIGRATIONS.slice(0, 1))` 造一个真实 v1 库：含一条运行、一条 cycles 行与一个内容对象。 */
function createV1Fixture(): { dataDir: string; objectHash: string; objectSize: number } {
  const dataDir = tempDir()
  const db = new Database(join(dataDir, 'workflow.sqlite'))
  const result = applyMigrations(db, undefined, MIGRATIONS.slice(0, 1))
  expect(result).toMatchObject({ from: 0, to: 1, applied: [1] })
  seedV1Run(db)
  db.prepare(
    `INSERT INTO cycles (run_id, thread_id, cycle_no, status, issue_refs_json, previous_version, created_at)
     VALUES (?, ?, ?, 'open', ?, ?, ?)`,
  ).run('W-1', 'H-1', 1, JSON.stringify(['ISS-1']), 'v1', NOW)
  const objectContent = Buffer.from(OBJECT_TEXT, 'utf8')
  const objectHash = createHash('sha256').update(objectContent).digest('hex')
  mkdirSync(join(dataDir, 'objects', objectHash.slice(0, 2)), { recursive: true })
  writeFileSync(join(dataDir, 'objects', objectHash.slice(0, 2), objectHash), objectContent)
  db.prepare('INSERT INTO objects (hash, length, content_type, reason, created_at) VALUES (?, ?, ?, ?, ?)').run(
    objectHash,
    objectContent.length,
    'text/plain; charset=utf-8',
    'test',
    NOW,
  )
  db.close()
  return { dataDir, objectHash, objectSize: objectContent.length }
}

function backupsOf(dataDir: string): { sqlite: string[]; manifests: string[] } {
  const files = readdirSync(join(dataDir, 'backups'))
  return {
    sqlite: files.filter((f) => /^pre-migration-v\d+-.*\.sqlite$/.test(f)),
    manifests: files.filter((f) => /^pre-migration-v\d+-.*\.manifest\.json$/.test(f)),
  }
}

describe('迁移备份、失败恢复与 checksum 校验', () => {
  it('v2→v4：保留历史裁决，允许不同运行回答同编号表单', () => {
    const dataDir = tempDir()
    const raw = new Database(join(dataDir, 'workflow.sqlite'))
    try {
      applyMigrations(raw, undefined, MIGRATIONS.slice(0, 2))
      seedV1Run(raw)
      seedV1Run(raw, 'W-3', 'ws-3')
      raw.prepare(
        `INSERT INTO decisions (id, run_id, decision_id, interaction_id, topic_id, kind, option_id, text, supersedes_json, at_seq, created_at)
         VALUES (7, 'W-1', 'DEC-02', 'INT-3', 'T-1', 'topic', 'O-1', '旧裁决', '["DEC-01"]', 19, ?)`,
      ).run(NOW)
    } finally {
      raw.close()
    }

    const store = trackStore(openStore({ dataDir }))
    const historicalRows = store.db.prepare('SELECT * FROM decisions').all()
    const nextDecision = { runId: 'W-3', decisionId: 'DEC-01', interactionId: 'INT-3', topicId: 'T-1', kind: 'topic', text: '本次裁决', atSeq: 20 }
    store.insertDecision(nextDecision)

    const { sqlite } = backupsOf(dataDir)
    expect(sqlite).toHaveLength(1)
    const backup = new Database(join(dataDir, 'backups', sqlite[0]!), { readonly: true })
    try {
      expect(currentSchemaVersion(backup)).toBe(2)
      expect(historicalRows).toEqual(backup.prepare('SELECT * FROM decisions').all())
    } finally {
      backup.close()
    }

    expect(store.listDecisions('W-1')).toEqual([expect.objectContaining({ decisionId: 'DEC-02', text: '旧裁决' })])
    expect(store.listDecisions('W-3')).toEqual([expect.objectContaining({ decisionId: 'DEC-01', text: '本次裁决' })])
    expect(() => store.insertDecision({ ...nextDecision, decisionId: 'DEC-02' })).toThrow(/UNIQUE constraint failed: decisions.run_id, decisions.interaction_id/)
    expect(() => store.insertDecision({ ...nextDecision, interactionId: 'INT-4' })).toThrow(/UNIQUE constraint failed: decisions.run_id, decisions.decision_id/)
    expect(currentSchemaVersion(store.db)).toBe(4)
  })

  it('v1→v4：迁移前生成一致性备份与对象清单，迁移后保留旧数据并启用新列', () => {
    const { dataDir, objectHash, objectSize } = createV1Fixture()

    const store = trackStore(openStore({ dataDir }))

    // 备份文件与清单成对出现，文件名带迁移前版本与同一时间戳
    const { sqlite, manifests } = backupsOf(dataDir)
    expect(sqlite).toHaveLength(1)
    expect(manifests).toHaveLength(1)
    const sqliteFile = sqlite[0]!
    expect(sqliteFile).toMatch(/^pre-migration-v1-.*\.sqlite$/)
    expect(manifests[0]).toBe(sqliteFile.replace(/\.sqlite$/, '.manifest.json'))

    // 清单包含备份时间、迁移前后版本、数据库副本摘要以及对象 hash/size
    const manifest = JSON.parse(readFileSync(join(dataDir, 'backups', manifests[0]!), 'utf8')) as MigrationBackupManifest
    expect(manifest.manifestVersion).toBe(1)
    expect(manifest.version).toBe(1)
    expect(manifest.fromVersion).toBe(1)
    expect(manifest.toVersion).toBe(4)
    expect(manifest.backupTime).toBe(manifest.createdAt)
    expect(Number.isNaN(Date.parse(manifest.backupTime))).toBe(false)
    const backupBuf = readFileSync(join(dataDir, 'backups', sqliteFile))
    expect(manifest.database).toEqual({
      file: sqliteFile,
      sha256: createHash('sha256').update(backupBuf).digest('hex'),
      size: backupBuf.length,
    })
    expect(manifest.objects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          hash: objectHash,
          size: objectSize,
          path: `${objectHash.slice(0, 2)}/${objectHash}`,
        }),
      ]),
    )

    // 备份副本是迁移前的 v1：没有 v2 列，且保留旧 cycles 行
    const backupDb = new Database(join(dataDir, 'backups', sqliteFile), { readonly: true })
    try {
      expect(currentSchemaVersion(backupDb)).toBe(1)
      expect(columnNames(backupDb, 'cycles')).not.toContain('member_ids_json')
      expect(columnNames(backupDb, 'proposals')).not.toContain('recommendation')
      expect((backupDb.prepare('SELECT COUNT(*) AS n FROM cycles').get() as { n: number }).n).toBe(1)
    } finally {
      backupDb.close()
    }

    // 已迁移到 v4，旧数据保留
    expect(currentSchemaVersion(store.db)).toBe(4)
    expect(store.getLatestCycle('W-1')).toEqual({
      threadId: 'H-1',
      cycleNo: 1,
      status: 'open',
      issueRefs: ['ISS-1'],
      previousVersion: 'v1',
      memberIds: [],
    })
    // 对象文件仍在且可按摘要读回
    expect(store.getObjectText(objectHash)).toBe(OBJECT_TEXT)

    // v2 新列可用：cycles.member_ids_json 与 proposals.recommendation
    store.updateCycleMembers('W-1', 1, ['role-architect', 'role-temp-1'])
    expect(store.getLatestCycle('W-1')?.memberIds).toEqual(['role-architect', 'role-temp-1'])
    store.createBatch('W-1', 1, [
      { proposalId: 'P-1', title: '方案一', contentRef: 'ref-1', preview: '预览一', recommended: true, recommendation: '推荐方案一' },
      { proposalId: 'P-2', title: '方案二', contentRef: 'ref-2', preview: '预览二' },
    ])
    const proposals = store.getBatches('W-1')[0]!.proposals
    expect(proposals[0]).toMatchObject({ proposalId: 'P-1', recommended: true, recommendation: '推荐方案一' })
    expect(proposals[1]).not.toHaveProperty('recommendation')
  })

  it('迁移失败：关闭连接、恢复 v1 原库并清理 -wal/-shm，不留下 v2 半迁移状态', () => {
    const { dataDir } = createV1Fixture()
    const broken: Migration = {
      version: 2,
      name: 'broken v2',
      sql: `
ALTER TABLE cycles ADD COLUMN member_ids_json TEXT;
ALTER TABLE proposals ADD COLUMN recommendation TEXT;
CREATE TABLE broken_v2 (id INTEGER PRIMARY KEY, ;
`,
    }

    let thrown: unknown
    try {
      openStore({ dataDir, migrations: [...V1, broken] })
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(Error)
    const message = (thrown as Error).message
    expect(message).toMatch(/迁移失败/)
    // 带出底层原因（SQLite 语法错误）
    expect(message).toMatch(/syntax|语法|broken_v2/i)

    // 迁移失败后连接已关闭、WAL/SHM 已清理
    expect(existsSync(join(dataDir, 'workflow.sqlite-wal'))).toBe(false)
    expect(existsSync(join(dataDir, 'workflow.sqlite-shm'))).toBe(false)

    // 原库恢复为 v1：无 v2 列/表，旧数据仍在
    const restored = new Database(join(dataDir, 'workflow.sqlite'), { readonly: true })
    try {
      expect(currentSchemaVersion(restored)).toBe(1)
      expect(restored.prepare('SELECT version FROM schema_migrations ORDER BY version').all()).toEqual([{ version: 1 }])
      expect(columnNames(restored, 'cycles')).not.toContain('member_ids_json')
      expect(columnNames(restored, 'proposals')).not.toContain('recommendation')
      expect(restored.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='broken_v2'").get()).toBeUndefined()
      expect((restored.prepare('SELECT COUNT(*) AS n FROM cycles').get() as { n: number }).n).toBe(1)
      expect((restored.prepare('SELECT COUNT(*) AS n FROM runs').get() as { n: number }).n).toBe(1)
    } finally {
      restored.close()
    }

    // 备份文件与清单保留，备份库本身是 v1 且含旧数据
    const { sqlite, manifests } = backupsOf(dataDir)
    expect(sqlite).toHaveLength(1)
    expect(manifests).toHaveLength(1)
    const backupDb = new Database(join(dataDir, 'backups', sqlite[0]!), { readonly: true })
    try {
      expect(currentSchemaVersion(backupDb)).toBe(1)
      expect((backupDb.prepare('SELECT COUNT(*) AS n FROM cycles').get() as { n: number }).n).toBe(1)
    } finally {
      backupDb.close()
    }
  })

  it('已应用迁移的 checksum 与当前定义不一致时拒绝启动', () => {
    const dataDir = tempDir()
    const first = trackStore(openStore({ dataDir }))
    first.close()
    stores.pop()

    const raw = new Database(join(dataDir, 'workflow.sqlite'))
    raw.prepare("UPDATE schema_migrations SET checksum = 'tampered' WHERE version = 1").run()
    raw.close()

    let thrown: unknown
    try {
      openStore({ dataDir })
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(Error)
    const message = (thrown as Error).message
    expect(message).toMatch(/checksum|校验和/)
    expect(message).toContain('v1')
    expect(message).toContain('tampered')
    // 失败后连接应已关闭，数据库文件仍可正常打开
    const check = new Database(join(dataDir, 'workflow.sqlite'), { readonly: true })
    try {
      expect(currentSchemaVersion(check)).toBe(4)
    } finally {
      check.close()
    }
  })

  it('迁移前备份失败：中止启动、抛出明确错误且不执行迁移', () => {
    const { dataDir } = createV1Fixture()
    // 注入非法时间戳，使备份文件名指向不存在的子目录，VACUUM INTO 失败（不依赖文件权限）
    const badClock = { now: () => new Date(NOW), nowIso: () => 'bad/timestamp' }

    let thrown: unknown
    try {
      openStore({ dataDir, clock: badClock })
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(Error)
    expect((thrown as Error).message).toMatch(/备份失败/)
    expect((thrown as Error).message).toContain('已中止启动')

    // 数据库保持 v1，未执行迁移
    const raw = new Database(join(dataDir, 'workflow.sqlite'), { readonly: true })
    try {
      expect(currentSchemaVersion(raw)).toBe(1)
      expect(columnNames(raw, 'cycles')).not.toContain('member_ids_json')
      expect(columnNames(raw, 'proposals')).not.toContain('recommendation')
    } finally {
      raw.close()
    }
    // 不留下半成品备份/清单
    expect(readdirSync(join(dataDir, 'backups'))).toEqual([])
  })
})
