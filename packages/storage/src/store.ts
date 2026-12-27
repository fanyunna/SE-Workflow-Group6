import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import type {
  ActorRef,
  ApprovalKind,
  ApprovalState,
  ArtifactKind,
  ChangeFileSummary,
  ChangeSource,
  ChangeType,
  DeliveryRecord,
  EventEnvelope,
  EventKind,
  InteractionKind,
  InteractionState,
  ModelRef,
  Phase,
  ReviewIssue,
  RunConfig,
  RunRecord,
  RunStatus,
  TaskMessageKind,
  TaskSnapshot,
  TaskStatus,
  UsageSummary,
} from '@se-workflow/contracts'
import { DEFAULT_MAX_ROUNDS, DEFAULT_RUN_LIMITS, EVENT_DEF_MAP, EVENT_SCHEMA_VERSION, artifactVersionLabel, parseEventPayload } from '@se-workflow/contracts'
import { MIGRATIONS, applyMigrations, currentSchemaVersion, verifyAppliedMigrationChecksums } from './migrations.js'
import type { Migration } from './migrations.js'
import * as schema from './schema.js'

export interface Clock {
  now(): Date
  nowIso(): string
}

export const systemClock: Clock = {
  now: () => new Date(),
  nowIso: () => new Date().toISOString(),
}

export interface StoreOptions {
  dataDir: string
  clock?: Clock
  /** 仅测试用：覆盖迁移列表（缺省 MIGRATIONS）；用于模拟旧版本库与迁移失败。 */
  migrations?: Migration[]
}

/** 迁移前对象清单条目：`hash` 为对象文件内容的 sha256，`path` 为相对 objects/ 的路径。 */
export interface MigrationBackupObject {
  hash: string
  size: number
  path: string
}

/**
 * 迁移前备份清单（`backups/pre-migration-v{from}-{timestamp}.manifest.json`）。
 * 记录备份时间、迁移前后版本、数据库备份文件摘要以及当前 objects/ 中对象的 hash 与 size。
 */
export interface MigrationBackupManifest {
  /** 清单格式版本，当前为 1。 */
  manifestVersion: 1
  /** 备份时数据库 schema 版本（与 fromVersion 相同，保留简短字段便于读取）。 */
  version: number
  fromVersion: number
  toVersion: number
  /** 备份时间（UTC ISO 字符串，与 createdAt 相同）。 */
  backupTime: string
  createdAt: string
  database: { file: string; sha256: string; size: number }
  objects: MigrationBackupObject[]
}

interface MigrationBackup {
  sqlitePath: string
  manifestPath: string
  manifest: MigrationBackupManifest
}

export interface WorkspaceRow {
  workspaceId: string
  name: string
  realRoot: string
  identity: string
  gitState: 'ready' | 'not_repo' | 'missing'
  head: string | null
  dirty: boolean
  unboundAt: string | null
  createdAt: string
  updatedAt: string
}

export interface AgentRow {
  runId: string
  agentId: string
  role: string
  name: string
  sessionId: string
  templateId?: string
  templateRevision?: number
  responsibility?: string
  focus: string[]
  prompt?: string
  modelRef?: ModelRef
  temporary: boolean
  taskId?: string
  status: string
  createdAt: string
}

export interface MessageRow {
  id: string
  runId: string
  sessionId: string
  agentId: string
  ordinal: number
  role: string
  visibility: string
  type: string
  contentRef: string
  contentPreview: string
  callId?: string
  toolCalls?: { callId: string; name: string; arguments: string }[]
  privateData?: Record<string, unknown>
  complete: boolean
  seq: number
  nodeId?: string
  attemptId?: string
  threadId?: string
  topicId?: string
  roundNo?: number
  seatPosition?: number
  taskId?: string
  createdAt: string
}

export interface InteractionRow {
  interactionId: string
  runId: string
  kind: InteractionKind
  subjectId: string
  subjectVersion: number
  state: InteractionState
  payload: Record<string, unknown>
  version: number
  openedSeq: number
  openedAt: string
  resolvedAt?: string
  answer?: Record<string, unknown>
  decisionId?: string
}

export interface ApprovalRow {
  approvalId: string
  runId?: string
  workspaceId?: string
  kind: ApprovalKind
  agentId?: string
  taskId?: string
  taskRevision?: number
  command: string
  cwd: string
  purpose: string
  timeoutSec: number
  fingerprint: string
  state: ApprovalState
  decision?: 'once' | 'deny' | 'all_for_run' | 'auto'
  auto: boolean
  reason?: string
  commandId?: string
  createdAt: string
  resolvedAt?: string
}

export interface TaskRow {
  runId: string
  taskId: string
  revision: number
  graphVersion: number
  title: string
  objective: string
  requirements: string[]
  designRefs: string[]
  dependencies: string[]
  ownerAgentId: string
  readPaths: string[]
  writePaths: string[]
  handoff: string
  acceptanceNotes: string
  priority: number
  status: TaskStatus
  nodeId?: string
  frozenByMessageId?: string
  acknowledgedAt?: string
  completedAt?: string
  stallCount: number
}

export interface ArtifactVersionRow {
  runId: string
  artifactId: string
  kind: ArtifactKind
  versionNo: number
  versionId: string
  versionLabel: string
  sourceVersion?: string
  parentVersionId?: string
  bodyRef: string
  explanationRef?: string
  hash: string
  path: string
  title: string
  publishState: 'published' | 'relocated' | 'versioned'
  publishedSeq: number
  createdAt: string
}

export interface ChangeSetRow {
  runId: string
  changeSetId: string
  versionNo: number
  label?: string
  complete: boolean
  scannedAt: string
  baselineHead?: string | null
  counts: { added: number; modified: number; deleted: number; renamed: number; binary: number; unconfirmed: number }
  files: ChangeFileSummary[]
  createdAt: string
}

export interface InboxRow {
  runId: string
  messageId: string
  recipient: string
  sender: string
  taskId?: string
  taskRevision?: number
  kind: TaskMessageKind
  body: string
  replyTo?: string
  requiresReply: boolean
  refs: string[]
  inboxSeq: number
  readAt?: string
  ackAt?: string
  createdAt: string
}

export interface ToolCallRow {
  id: string
  runId: string
  sessionId: string
  agentId: string
  callId: string
  name: string
  argumentsJson: string
  argumentsPreview: string
  status: string
  resultPreview?: string
  resultJson?: string
  errorCode?: string
  errorMessage?: string
  messageId?: string
  interactionId?: string
  approvalId?: string
  commandId?: string
  nodeId?: string
  attemptId?: string
  taskId?: string
  requestedSeq: number
  finishedSeq?: number | null
  createdAt: string
  finishedAt?: string
}

export interface CommandRow {
  runId?: string
  commandId: string
  approvalId: string
  agentId?: string
  taskId?: string
  taskRevision?: number
  command: string
  cwd: string
  state: string
  pid?: number
  exitCode?: number | null
  signal?: string | null
  outputRef?: string
  outputPreview?: string
  outputTruncated?: boolean
  durationMs?: number
  startedAt?: string
  endedAt?: string
  createdAt: string
}

export interface ReviewRow {
  runId: string
  reviewId: string
  scope: 'requirements' | 'code'
  subjectVersion: string
  artifactVersionId?: string
  artifactVersionLabel?: string
  changeSetId?: string
  reviewerAgentId?: string
  state: 'pending' | 'passed' | 'ignored' | 'revise'
  issues: ReviewIssue[]
  selectedIssueIds?: string[]
  additions?: string[]
  ignoredIssueIds?: string[]
  createdAt: string
  resolvedAt?: string
}

export interface DecisionRow {
  runId: string
  decisionId: string
  interactionId: string
  topicId: string
  kind: string
  optionId?: string
  text: string
  supersedes?: string[]
  atSeq: number
  createdAt: string
}

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (value == null) return fallback
  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}

function sha256Hex(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

function describeError(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err)
}

export class Store {
  readonly dataDir: string
  readonly objectsDir: string
  readonly logsDir: string
  readonly backupsDir: string
  readonly dbPath: string
  readonly db: Database.Database
  readonly drizzleDb: ReturnType<typeof drizzle<typeof schema>>
  readonly clock: Clock
  private readonly migrations: Migration[]
  private eventListeners: Array<(event: EventEnvelope) => void> = []
  private pendingEvents: EventEnvelope[] = []
  private txDepth = 0
  private closed = false

  constructor(options: StoreOptions) {
    this.dataDir = options.dataDir
    this.objectsDir = join(options.dataDir, 'objects')
    this.logsDir = join(options.dataDir, 'logs')
    this.backupsDir = join(options.dataDir, 'backups')
    this.dbPath = join(options.dataDir, 'workflow.sqlite')
    this.clock = options.clock ?? systemClock
    this.migrations = options.migrations ?? MIGRATIONS
    for (const dir of [this.dataDir, this.objectsDir, this.logsDir, this.backupsDir]) {
      mkdirSync(dir, { recursive: true })
    }
    this.db = new Database(this.dbPath)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    this.db.pragma('busy_timeout = 5000')
    this.migrateExistingDatabase()
    this.drizzleDb = drizzle(this.db, { schema })
    this.seedDefaults()
  }

  /**
   * 打开数据库时的迁移流程：
   * 1. 校验已应用迁移的 checksum（定义漂移/篡改时拒绝启动）；
   * 2. 旧版本库（0 < from < latest）迁移前做一致性备份并写对象清单，备份失败中止启动；
   * 3. 执行迁移；失败时关闭连接、从备份恢复原库并清理 -wal/-shm，然后抛出带原因的错误。
   */
  private migrateExistingDatabase(): void {
    const latest = this.migrations.reduce((max, m) => Math.max(max, m.version), 0)
    const from = currentSchemaVersion(this.db)
    let backup: MigrationBackup | null = null
    try {
      // 迁移准备阶段（校验/备份）失败时数据库尚未改动，关闭连接后直接抛出明确错误
      verifyAppliedMigrationChecksums(this.db, this.migrations)
      if (from > 0 && from < latest) backup = this.backupBeforeMigration(from, latest)
    } catch (err) {
      this.closeDbQuietly()
      throw err instanceof Error ? err : new Error(`迁移准备失败：${describeError(err)}`)
    }
    try {
      applyMigrations(this.db, undefined, this.migrations)
    } catch (err) {
      this.recoverFromFailedMigration(err, backup)
    }
  }

  private closeDbQuietly(): void {
    try {
      this.db.close()
    } catch {
      // 连接可能已关闭；忽略关闭异常，继续恢复流程
    }
  }

  private removeSqliteWalFiles(): void {
    rmSync(`${this.dbPath}-wal`, { force: true })
    rmSync(`${this.dbPath}-shm`, { force: true })
  }

  /** 迁移前一致性备份：VACUUM INTO 生成独立数据库副本，并写对象清单。任一失败都抛错并清理半成品。 */
  private backupBeforeMigration(from: number, targetVersion: number): MigrationBackup {
    let sqlitePath: string | undefined
    let manifestPath: string | undefined
    try {
      const backupTime = this.clock.nowIso()
      const stamp = backupTime.replace(/[:.]/g, '-')
      const baseName = `pre-migration-v${from}-${stamp}`
      // 固定时钟（测试）下同一时间戳可能重复：追加序号避免覆盖已有备份
      let sqliteName = `${baseName}.sqlite`
      let manifestName = `${baseName}.manifest.json`
      let suffix = 1
      while (existsSync(join(this.backupsDir, sqliteName)) || existsSync(join(this.backupsDir, manifestName))) {
        sqliteName = `${baseName}-${suffix}.sqlite`
        manifestName = `${baseName}-${suffix}.manifest.json`
        suffix += 1
      }
      sqlitePath = join(this.backupsDir, sqliteName)
      manifestPath = join(this.backupsDir, manifestName)
      // VACUUM INTO 通过当前连接读取已提交内容（含 WAL 中尚未 checkpoint 的部分），得到一致性副本
      this.db.prepare('VACUUM INTO ?').run(sqlitePath)
      const dbBuf = readFileSync(sqlitePath)
      const manifest: MigrationBackupManifest = {
        manifestVersion: 1,
        version: from,
        fromVersion: from,
        toVersion: targetVersion,
        backupTime,
        createdAt: backupTime,
        database: { file: sqliteName, sha256: sha256Hex(dbBuf), size: dbBuf.length },
        objects: this.collectObjectManifest(),
      }
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
      return { sqlitePath, manifestPath, manifest }
    } catch (err) {
      if (sqlitePath) {
        try {
          rmSync(sqlitePath, { force: true })
        } catch {
          // 清理失败不掩盖原始错误
        }
      }
      if (manifestPath) {
        try {
          rmSync(manifestPath, { force: true })
        } catch {
          // 清理失败不掩盖原始错误
        }
      }
      throw new Error(`迁移前备份失败（v${from} → v${targetVersion}），已中止启动：${describeError(err)}`, { cause: err })
    }
  }

  /** 列出当前 objects/ 中全部对象文件（跳过写入中的 .tmp），记录内容 sha256 与字节数。 */
  private collectObjectManifest(): MigrationBackupObject[] {
    const objects: MigrationBackupObject[] = []
    const walk = (dir: string, relDir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const relPath = relDir ? `${relDir}/${entry.name}` : entry.name
        const absPath = join(dir, entry.name)
        if (entry.isDirectory()) {
          walk(absPath, relPath)
        } else if (entry.isFile()) {
          if (entry.name.endsWith('.tmp')) continue
          const buf = readFileSync(absPath)
          objects.push({ hash: sha256Hex(buf), size: buf.length, path: relPath })
        }
      }
    }
    walk(this.objectsDir, '')
    objects.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    return objects
  }

  /** 迁移执行失败：关闭连接，从备份恢复原库并清理 -wal/-shm，随后抛出带原因的错误。 */
  private recoverFromFailedMigration(err: unknown, backup: MigrationBackup | null): never {
    const reason = describeError(err)
    this.closeDbQuietly()
    if (backup) {
      try {
        // 先清理旧 WAL/SHM，避免恢复后的原库回放半迁移日志
        this.removeSqliteWalFiles()
        copyFileSync(backup.sqlitePath, this.dbPath)
        this.removeSqliteWalFiles()
      } catch (restoreErr) {
        throw new Error(
          `数据库迁移失败（${reason}），且从备份恢复原库失败（${describeError(restoreErr)}）；` +
            `备份仍保留在 ${backup.sqlitePath}，请人工恢复数据目录后重试`,
          { cause: err },
        )
      }
      throw new Error(`数据库迁移失败，已中止启动并从备份 ${basename(backup.sqlitePath)} 恢复原库：${reason}`, { cause: err })
    }
    throw new Error(`数据库迁移失败，已中止启动（无迁移前备份可恢复）：${reason}`, { cause: err })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    try {
      this.db.pragma('wal_checkpoint(TRUNCATE)')
      this.db.close()
    } catch {
      // ignore
    }
  }

  onEvent(listener: (event: EventEnvelope) => void): () => void {
    this.eventListeners.push(listener)
    return () => {
      this.eventListeners = this.eventListeners.filter((l) => l !== listener)
    }
  }

  tx<T>(fn: () => T): T {
    if (this.txDepth > 0) return fn()
    this.txDepth = 1
    let result: T
    try {
      const runner = this.db.transaction(fn)
      result = runner()
    } catch (err) {
      this.txDepth = 0
      this.pendingEvents = []
      throw err
    }
    this.txDepth = 0
    this.flushEvents()
    return result
  }

  private flushEvents(): void {
    if (this.pendingEvents.length === 0) return
    const events = this.pendingEvents
    this.pendingEvents = []
    for (const event of events) {
      for (const listener of this.eventListeners) {
        try {
          listener(event)
        } catch {
          // 监听者异常不影响已提交事务
        }
      }
    }
  }

  private get<T>(sql: string, ...params: unknown[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined
  }

  private all<T>(sql: string, ...params: unknown[]): T[] {
    return this.db.prepare(sql).all(...params) as T[]
  }

  private run(sql: string, ...params: unknown[]): Database.RunResult {
    return this.db.prepare(sql).run(...params)
  }

  // ───────────────────────── objects ─────────────────────────

  putObject(content: string | Buffer, opts: { contentType?: string; reason?: string } = {}): string {
    const buf = typeof content === 'string' ? Buffer.from(content, 'utf8') : content
    const hash = sha256Hex(buf)
    const dir = join(this.objectsDir, hash.slice(0, 2))
    const file = join(dir, hash)
    if (!existsSync(file)) {
      mkdirSync(dir, { recursive: true })
      const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
      writeFileSync(tmp, buf)
      renameSync(tmp, file)
    }
    this.run(
      'INSERT OR IGNORE INTO objects (hash, length, content_type, reason, created_at) VALUES (?, ?, ?, ?, ?)',
      hash,
      buf.length,
      opts.contentType ?? 'text/plain; charset=utf-8',
      opts.reason ?? null,
      this.clock.nowIso(),
    )
    return hash
  }

  hasObject(hash: string): boolean {
    if (!hash) return false
    if (existsSync(join(this.objectsDir, hash.slice(0, 2), hash))) return true
    return false
  }

  getObject(hash: string): Buffer | null {
    if (!hash) return null
    const file = join(this.objectsDir, hash.slice(0, 2), hash)
    if (!existsSync(file)) return null
    try {
      const buf = readFileSync(file)
      if (sha256Hex(buf) !== hash) return null
      return buf
    } catch {
      return null
    }
  }

  getObjectText(hash: string): string | null {
    const buf = this.getObject(hash)
    return buf ? buf.toString('utf8') : null
  }

  // ───────────────────────── events ─────────────────────────

  appendEvent(
    runId: string,
    input: {
      kind: EventKind
      payload: Record<string, unknown>
      nodeId?: string
      attemptId?: string
      agentId?: string
      operationId?: string
    },
  ): EventEnvelope {
    return this.tx(() => {
      const run = this.get<{ last_seq: number }>('SELECT last_seq FROM runs WHERE id = ?', runId)
      if (!run) throw new Error(`run not found: ${runId}`)
      const parsed = parseEventPayload(input.kind, input.payload) as Record<string, unknown>
      const seq = run.last_seq + 1
      const at = this.clock.nowIso()
      const def = EVENT_DEF_MAP[input.kind]
      this.run(
        `INSERT INTO events (run_id, seq, kind, schema_version, payload_json, occurred_at, node_id, attempt_id, agent_id, operation_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        runId,
        seq,
        input.kind,
        EVENT_SCHEMA_VERSION,
        JSON.stringify(parsed),
        at,
        input.nodeId ?? null,
        input.attemptId ?? null,
        input.agentId ?? null,
        input.operationId ?? null,
        at,
      )
      this.run('UPDATE runs SET last_seq = ?, updated_at = ? WHERE id = ?', seq, at, runId)
      const envelope: EventEnvelope = {
        schema: EVENT_SCHEMA_VERSION,
        runId,
        seq,
        kind: def.kind,
        at,
        payload: parsed,
      }
      if (input.nodeId) envelope.nodeId = input.nodeId
      if (input.attemptId) envelope.attemptId = input.attemptId
      if (input.agentId) envelope.agentId = input.agentId
      this.pendingEvents.push(envelope)
      return envelope
    })
  }

  getLastSeq(runId: string): number {
    return this.get<{ last_seq: number }>('SELECT last_seq FROM runs WHERE id = ?', runId)?.last_seq ?? 0
  }

  getEvent(runId: string, seq: number): EventEnvelope | null {
    const row = this.get<{
      run_id: string
      seq: number
      kind: string
      payload_json: string
      occurred_at: string
      node_id: string | null
      attempt_id: string | null
      agent_id: string | null
    }>('SELECT * FROM events WHERE run_id = ? AND seq = ?', runId, seq)
    if (!row) return null
    return this.eventRowToEnvelope(row)
  }

  private eventRowToEnvelope(row: {
    run_id: string
    seq: number
    kind: string
    payload_json: string
    occurred_at: string
    node_id: string | null
    attempt_id: string | null
    agent_id: string | null
  }): EventEnvelope {
    const env: EventEnvelope = {
      schema: EVENT_SCHEMA_VERSION,
      runId: row.run_id,
      seq: row.seq,
      kind: row.kind,
      at: row.occurred_at,
      payload: parseJson<Record<string, unknown>>(row.payload_json, {}),
    }
    if (row.node_id) env.nodeId = row.node_id
    if (row.attempt_id) env.attemptId = row.attempt_id
    if (row.agent_id) env.agentId = row.agent_id
    return env
  }

  listEvents(
    runId: string,
    opts: {
      afterSeq?: number
      throughSeq?: number
      limit?: number
      nodeId?: string
      agentId?: string
      kind?: string
    } = {},
  ): EventEnvelope[] {
    const where: string[] = ['run_id = ?']
    const params: unknown[] = [runId]
    if (opts.afterSeq != null) {
      where.push('seq > ?')
      params.push(opts.afterSeq)
    }
    if (opts.throughSeq != null) {
      where.push('seq <= ?')
      params.push(opts.throughSeq)
    }
    if (opts.nodeId) {
      where.push('node_id = ?')
      params.push(opts.nodeId)
    }
    if (opts.agentId) {
      where.push('agent_id = ?')
      params.push(opts.agentId)
    }
    if (opts.kind) {
      where.push('(kind = ? OR kind LIKE ?)')
      params.push(opts.kind, `${opts.kind}.%`)
    }
    const limit = opts.limit != null ? ` LIMIT ${Math.max(1, Math.min(10000, opts.limit))}` : ''
    const rows = this.all<Parameters<Store['eventRowToEnvelope']>[0]>(
      `SELECT * FROM events WHERE ${where.join(' AND ')} ORDER BY seq ASC${limit}`,
      ...params,
    )
    return rows.map((r) => this.eventRowToEnvelope(r))
  }

  getAllEvents(runId: string): EventEnvelope[] {
    return this.listEvents(runId)
  }

  recordHistoryCheckpoint(runId: string, throughSeq: number, hash: string, projectionRef?: string): void {
    this.run(
      `INSERT OR IGNORE INTO history_checkpoints (run_id, through_seq, schema_version, projection_ref, hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      runId,
      throughSeq,
      EVENT_SCHEMA_VERSION,
      projectionRef ?? null,
      hash,
      this.clock.nowIso(),
    )
  }

  getIdempotency(scope: string, key: string): { bodyHash: string; status: number; result: unknown } | null {
    const row = this.get<{ body_hash: string; status: number; result_json: string }>(
      'SELECT body_hash, status, result_json FROM idempotency WHERE scope = ? AND key = ?',
      scope,
      key,
    )
    if (!row) return null
    return { bodyHash: row.body_hash, status: row.status, result: parseJson<unknown>(row.result_json, null) }
  }

  saveIdempotency(scope: string, key: string, bodyHash: string, status: number, result: unknown): void {
    this.run(
      'INSERT INTO idempotency (scope, key, body_hash, status, result_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      scope,
      key,
      bodyHash,
      status,
      JSON.stringify(result ?? null),
      this.clock.nowIso(),
    )
  }

  deleteIdempotency(scope: string, key: string): void {
    this.run('DELETE FROM idempotency WHERE scope = ? AND key = ?', scope, key)
  }

  // ───────────────────────── workspaces ─────────────────────────

  private workspaceRowToView(row: {
    id: string
    name: string
    real_root: string
    identity: string
    git_state: string
    head: string | null
    dirty: number
    unbound_at: string | null
    created_at: string
    updated_at: string
  }): WorkspaceRow {
    return {
      workspaceId: row.id,
      name: row.name,
      realRoot: row.real_root,
      identity: row.identity,
      gitState: row.git_state as WorkspaceRow['gitState'],
      head: row.head,
      dirty: row.dirty === 1,
      unboundAt: row.unbound_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }

  createWorkspace(input: {
    id: string
    name: string
    realRoot: string
    identity: string
    gitState: WorkspaceRow['gitState']
    head: string | null
    dirty: boolean
  }): WorkspaceRow {
    const now = this.clock.nowIso()
    this.run(
      `INSERT INTO workspaces (id, name, real_root, identity, git_state, head, dirty, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.id,
      input.name,
      input.realRoot,
      input.identity,
      input.gitState,
      input.head,
      input.dirty ? 1 : 0,
      now,
      now,
    )
    return this.getWorkspace(input.id)!
  }

  getWorkspace(id: string): WorkspaceRow | null {
    const row = this.get<Parameters<Store['workspaceRowToView']>[0]>('SELECT * FROM workspaces WHERE id = ?', id)
    return row ? this.workspaceRowToView(row) : null
  }

  getWorkspaceByRoot(realRoot: string): WorkspaceRow | null {
    const row = this.get<Parameters<Store['workspaceRowToView']>[0]>('SELECT * FROM workspaces WHERE real_root = ?', realRoot)
    return row ? this.workspaceRowToView(row) : null
  }

  listWorkspaces(includeUnbound = false): WorkspaceRow[] {
    const rows = this.all<Parameters<Store['workspaceRowToView']>[0]>(
      includeUnbound
        ? 'SELECT * FROM workspaces ORDER BY created_at ASC, id ASC'
        : 'SELECT * FROM workspaces WHERE unbound_at IS NULL ORDER BY created_at ASC, id ASC',
    )
    return rows.map((r) => this.workspaceRowToView(r))
  }

  updateWorkspace(
    id: string,
    patch: Partial<{ name: string; gitState: WorkspaceRow['gitState']; head: string | null; dirty: boolean; unboundAt: string | null }>,
  ): WorkspaceRow | null {
    const sets: string[] = []
    const params: unknown[] = []
    if (patch.name !== undefined) {
      sets.push('name = ?')
      params.push(patch.name)
    }
    if (patch.gitState !== undefined) {
      sets.push('git_state = ?')
      params.push(patch.gitState)
    }
    if (patch.head !== undefined) {
      sets.push('head = ?')
      params.push(patch.head)
    }
    if (patch.dirty !== undefined) {
      sets.push('dirty = ?')
      params.push(patch.dirty ? 1 : 0)
    }
    if (patch.unboundAt !== undefined) {
      sets.push('unbound_at = ?')
      params.push(patch.unboundAt)
    }
    sets.push('updated_at = ?')
    params.push(this.clock.nowIso())
    params.push(id)
    this.run(`UPDATE workspaces SET ${sets.join(', ')} WHERE id = ?`, ...params)
    return this.getWorkspace(id)
  }

  // ───────────────────────── runs ─────────────────────────

  private runRowToRecord(row: Record<string, unknown>): RunRecord {
    return {
      runId: row.id as string,
      title: row.title as string,
      workspaceId: row.workspace_id as string,
      workspaceLabel: row.workspace_label as string,
      idea: row.idea as string,
      status: row.status as RunStatus,
      phase: row.phase as Phase,
      version: row.version as number,
      startedAt: row.started_at as string,
      endedAt: (row.ended_at as string | null) ?? null,
      stopReason: (row.stop_reason as string | null) ?? null,
      lastSeq: row.last_seq as number,
      finalSeq: (row.final_seq as number | null) ?? null,
      lastChangeSetId: (row.last_change_set_id as string | null) ?? null,
      maxRounds: row.max_rounds as number,
      modelRef: parseJson<ModelRef>(row.model_ref_json as string, { providerId: '', modelId: '' }),
      config: parseJson<RunConfig>(row.config_json as string, {} as RunConfig),
      activeMs: (row.active_ms as number) ?? 0,
    }
  }

  createRun(input: {
    id: string
    workspaceId: string
    title: string
    workspaceLabel: string
    idea: string
    gotStatus: RunStatus
    phase: Phase
    config: RunConfig
    modelRef: ModelRef
    maxRounds: number
    startedAt: string
  }): RunRecord {
    this.run(
      `INSERT INTO runs (id, workspace_id, title, workspace_label, idea, status, phase, config_json, model_ref_json, max_rounds, last_seq, slot, version, started_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, 1, ?, ?, ?)`,
      input.id,
      input.workspaceId,
      input.title,
      input.workspaceLabel,
      input.idea,
      input.gotStatus,
      input.phase,
      JSON.stringify(input.config),
      JSON.stringify(input.modelRef),
      input.maxRounds,
      input.startedAt,
      input.startedAt,
      input.startedAt,
    )
    return this.getRun(input.id)!
  }

  getRun(runId: string): RunRecord | null {
    const row = this.get<Record<string, unknown>>('SELECT * FROM runs WHERE id = ?', runId)
    return row ? this.runRowToRecord(row) : null
  }

  getActiveRun(): RunRecord | null {
    const row = this.get<Record<string, unknown>>(
      "SELECT * FROM runs WHERE status IN ('active','waiting','pausing','paused','recovering','cancelling') LIMIT 1",
    )
    return row ? this.runRowToRecord(row) : null
  }

  updateRun(
    runId: string,
    patch: Partial<{
      status: RunStatus
      phase: Phase
      version: number
      bumpVersion: boolean
      endedAt: string | null
      stopReason: string | null
      finalSeq: number | null
      lastChangeSetId: string | null
      activeMs: number
      title: string
    }>,
  ): RunRecord | null {
    const sets: string[] = []
    const params: unknown[] = []
    if (patch.status !== undefined) {
      sets.push('status = ?')
      params.push(patch.status)
    }
    if (patch.phase !== undefined) {
      sets.push('phase = ?')
      params.push(patch.phase)
    }
    if (patch.version !== undefined) {
      sets.push('version = ?')
      params.push(patch.version)
    }
    if (patch.bumpVersion) {
      sets.push('version = version + 1')
    }
    if (patch.endedAt !== undefined) {
      sets.push('ended_at = ?')
      params.push(patch.endedAt)
    }
    if (patch.stopReason !== undefined) {
      sets.push('stop_reason = ?')
      params.push(patch.stopReason)
    }
    if (patch.finalSeq !== undefined) {
      sets.push('final_seq = ?')
      params.push(patch.finalSeq)
    }
    if (patch.lastChangeSetId !== undefined) {
      sets.push('last_change_set_id = ?')
      params.push(patch.lastChangeSetId)
    }
    if (patch.activeMs !== undefined) {
      sets.push('active_ms = ?')
      params.push(patch.activeMs)
    }
    if (patch.title !== undefined) {
      sets.push('title = ?')
      params.push(patch.title)
    }
    sets.push('updated_at = ?')
    params.push(this.clock.nowIso(), runId)
    this.run(`UPDATE runs SET ${sets.join(', ')} WHERE id = ?`, ...params)
    return this.getRun(runId)
  }

  updateRunConfig(runId: string, config: RunConfig, bumpVersion = false): RunRecord | null {
    this.run(
      `UPDATE runs SET config_json = ?, updated_at = ?${bumpVersion ? ', version = version + 1' : ''} WHERE id = ?`,
      JSON.stringify(config),
      this.clock.nowIso(),
      runId,
    )
    return this.getRun(runId)
  }

  openStatusInterval(runId: string, status: RunStatus, startSeq: number, startAt: string): void {
    this.run(
      'INSERT INTO run_status_intervals (run_id, status, start_seq, start_at) VALUES (?, ?, ?, ?)',
      runId,
      status,
      startSeq,
      startAt,
    )
  }

  closeOpenIntervals(runId: string, endSeq: number, endAt: string): { status: RunStatus; startAt: string; startSeq: number } | null {
    const row = this.get<{ id: number; status: RunStatus; start_at: string; start_seq: number }>(
      'SELECT id, status, start_at, start_seq FROM run_status_intervals WHERE run_id = ? AND end_at IS NULL ORDER BY id DESC LIMIT 1',
      runId,
    )
    if (!row) return null
    this.run('UPDATE run_status_intervals SET end_seq = ?, end_at = ? WHERE id = ?', endSeq, endAt, row.id)
    return { status: row.status, startAt: row.start_at, startSeq: row.start_seq }
  }

  listHistoryRuns(trashed = false): RunRecord[] {
    const match = trashed ? 'EXISTS' : 'NOT EXISTS'
    return this.all<Record<string, unknown>>(
      `SELECT * FROM runs WHERE ${match} (SELECT 1 FROM run_trash WHERE run_id = runs.id)`,
    ).map((row) => this.runRowToRecord(row))
  }

  setRunTrashed(runId: string, trashed: boolean): void {
    if (trashed) {
      this.run('INSERT INTO run_trash (run_id, trashed_at) VALUES (?, ?) ON CONFLICT(run_id) DO NOTHING', runId, this.clock.now().toISOString())
    } else {
      this.run('DELETE FROM run_trash WHERE run_id = ?', runId)
    }
  }

  listRunsRaw(): RunRecord[] {
    return this.all<Record<string, unknown>>('SELECT * FROM runs ORDER BY started_at DESC, id DESC').map((r) => this.runRowToRecord(r))
  }

  // ───────────────────────── outbox ─────────────────────────

  enqueueOutbox(runId: string, kind: string, payload: Record<string, unknown>, operationId?: string, delayMs = 0): string {
    const opId = operationId ?? `${runId}:${kind}:${this.clock.now().getTime()}:${Math.random().toString(36).slice(2, 10)}`
    const now = this.clock.now()
    const availableAt = new Date(now.getTime() + delayMs).toISOString()
    this.run(
      `INSERT OR IGNORE INTO outbox (run_id, operation_id, kind, payload_json, state, attempts, available_at, created_at)
       VALUES (?, ?, ?, ?, 'pending', 0, ?, ?)`,
      runId,
      opId,
      kind,
      JSON.stringify(payload),
      availableAt,
      now.toISOString(),
    )
    return opId
  }

  claimOutbox(limit = 1): Array<{ id: number; runId: string; operationId: string; kind: string; payload: Record<string, unknown>; attempts: number }> {
    return this.tx(() => {
      const now = this.clock.nowIso()
      const rows = this.all<{
        id: number
        run_id: string
        operation_id: string
        kind: string
        payload_json: string
        attempts: number
      }>(
        "SELECT id, run_id, operation_id, kind, payload_json, attempts FROM outbox WHERE state = 'pending' AND available_at <= ? ORDER BY id ASC LIMIT ?",
        now,
        limit,
      )
      for (const r of rows) {
        this.run("UPDATE outbox SET state = 'claimed', attempts = attempts + 1, claimed_at = ? WHERE id = ?", now, r.id)
      }
      return rows.map((r) => ({
        id: r.id,
        runId: r.run_id,
        operationId: r.operation_id,
        kind: r.kind,
        payload: parseJson<Record<string, unknown>>(r.payload_json, {}),
        attempts: r.attempts + 1,
      }))
    })
  }

  completeOutbox(id: number): void {
    this.run("UPDATE outbox SET state = 'done', finished_at = ? WHERE id = ?", this.clock.nowIso(), id)
  }

  failOutbox(id: number, error: string, retryDelayMs = 500): void {
    const row = this.get<{ attempts: number }>('SELECT attempts FROM outbox WHERE id = ?', id)
    const attempts = row?.attempts ?? 1
    if (attempts >= 5) {
      this.run("UPDATE outbox SET state = 'failed', finished_at = ?, last_error = ? WHERE id = ?", this.clock.nowIso(), error, id)
    } else {
      const availableAt = new Date(this.clock.now().getTime() + retryDelayMs).toISOString()
      this.run(
        "UPDATE outbox SET state = 'pending', available_at = ?, last_error = ? WHERE id = ?",
        availableAt,
        error.slice(0, 1000),
        id,
      )
    }
  }

  cancelOutboxForRun(runId: string): number {
    return this.run("UPDATE outbox SET state = 'cancelled', finished_at = ? WHERE run_id = ? AND state IN ('pending','claimed')", this.clock.nowIso(), runId).changes
  }

  /**
   * 精准取消某个审批对应的待执行命令 outbox：仅处理该运行中 `kind='command.run'`、
   * payload.approvalId 匹配、状态为 pending/claimed 的行，不影响该运行的其它 outbox
   * （其它审批的命令、agent.turn、schedule 等）或其它运行。返回实际取消的行数。
   */
  cancelOutboxForApproval(runId: string, approvalId: string): number {
    if (!runId || !approvalId) return 0
    return this.tx(() => {
      const now = this.clock.nowIso()
      const rows = this.all<{ id: number; payload_json: string }>(
        "SELECT id, payload_json FROM outbox WHERE run_id = ? AND kind = 'command.run' AND state IN ('pending','claimed')",
        runId,
      )
      let cancelled = 0
      for (const row of rows) {
        const payload = parseJson<Record<string, unknown>>(row.payload_json, {})
        if (payload.approvalId !== approvalId) continue
        cancelled += this.run(
          "UPDATE outbox SET state = 'cancelled', finished_at = ? WHERE id = ? AND state IN ('pending','claimed')",
          now,
          row.id,
        ).changes
      }
      return cancelled
    })
  }

  getOutboxRow(id: number): { id: number; runId: string; operationId: string; kind: string; state: string; payload: Record<string, unknown> } | null {
    const r = this.get<{ id: number; run_id: string; operation_id: string; kind: string; state: string; payload_json: string }>('SELECT * FROM outbox WHERE id = ?', id)
    if (!r) return null
    return { id: r.id, runId: r.run_id, operationId: r.operation_id, kind: r.kind, state: r.state, payload: parseJson<Record<string, unknown>>(r.payload_json, {}) }
  }

  listOutbox(runId?: string): Array<{ id: number; runId: string; operationId: string; kind: string; state: string; attempts: number; payload: Record<string, unknown> }> {
    const rows = runId
      ? this.all<{ id: number; run_id: string; operation_id: string; kind: string; state: string; attempts: number; payload_json: string }>(
          'SELECT * FROM outbox WHERE run_id = ? ORDER BY id ASC',
          runId,
        )
      : this.all<{ id: number; run_id: string; operation_id: string; kind: string; state: string; attempts: number; payload_json: string }>(
          'SELECT * FROM outbox ORDER BY id ASC',
        )
    return rows.map((r) => ({
      id: r.id,
      runId: r.run_id,
      operationId: r.operation_id,
      kind: r.kind,
      state: r.state,
      attempts: r.attempts,
      payload: parseJson<Record<string, unknown>>(r.payload_json, {}),
    }))
  }

  resetClaimedOutbox(): number {
    return this.run("UPDATE outbox SET state = 'pending', claimed_at = NULL WHERE state = 'claimed'").changes
  }

  // ───────────────────────── nodes / attempts ─────────────────────────

  startNode(
    runId: string,
    spec: {
      nodeId: string
      kind: string
      title: string
      parentId?: string
      agentId?: string
      role?: string
      taskId?: string
      topicId?: string
      threadId?: string
      cycleNo?: number
      roundNo?: number
    },
  ): { nodeId: string; attemptId: string; attemptNo: number; seq: number } {
    return this.tx(() => {
      const now = this.clock.nowIso()
      const existing = this.get<{ attempt_count: number }>('SELECT attempt_count FROM nodes WHERE run_id = ? AND node_id = ?', runId, spec.nodeId)
      const attemptNo = (existing?.attempt_count ?? 0) + 1
      const attemptId = `${spec.nodeId}-a${attemptNo}`
      if (existing) {
        this.run(
          `UPDATE nodes SET status = 'running', current_attempt_id = ?, attempt_count = ?, title = ?, kind = ?, parent_id = ?, agent_id = ?, role = ?, task_id = ?, topic_id = ?, thread_id = ?, cycle_no = ?, round_no = ?, summary = NULL, started_at = ?, finished_at = NULL, updated_at = ? WHERE run_id = ? AND node_id = ?`,
          attemptId,
          attemptNo,
          spec.title,
          spec.kind,
          spec.parentId ?? null,
          spec.agentId ?? null,
          spec.role ?? null,
          spec.taskId ?? null,
          spec.topicId ?? null,
          spec.threadId ?? null,
          spec.cycleNo ?? null,
          spec.roundNo ?? null,
          now,
          now,
          runId,
          spec.nodeId,
        )
      } else {
        this.run(
          `INSERT INTO nodes (run_id, node_id, kind, title, parent_id, status, current_attempt_id, attempt_count, agent_id, role, task_id, topic_id, thread_id, cycle_no, round_no, started_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          runId,
          spec.nodeId,
          spec.kind,
          spec.title,
          spec.parentId ?? null,
          attemptId,
          attemptNo,
          spec.agentId ?? null,
          spec.role ?? null,
          spec.taskId ?? null,
          spec.topicId ?? null,
          spec.threadId ?? null,
          spec.cycleNo ?? null,
          spec.roundNo ?? null,
          now,
          now,
          now,
        )
      }
      this.run(
        `INSERT INTO attempts (run_id, node_id, attempt_id, attempt_no, status, agent_id, role, started_at)
         VALUES (?, ?, ?, ?, 'running', ?, ?, ?)`,
        runId,
        spec.nodeId,
        attemptId,
        attemptNo,
        spec.agentId ?? null,
        spec.role ?? null,
        now,
      )
      const ev = this.appendEvent(runId, {
        kind: 'node.started',
        payload: {
          nodeId: spec.nodeId,
          kind: spec.kind as never,
          title: spec.title,
          attemptId,
          attemptNo,
          ...(spec.parentId ? { parentId: spec.parentId } : {}),
          ...(spec.agentId ? { agentId: spec.agentId } : {}),
          ...(spec.role ? { role: spec.role } : {}),
          ...(spec.taskId ? { taskId: spec.taskId } : {}),
          ...(spec.topicId ? { topicId: spec.topicId } : {}),
          ...(spec.threadId ? { threadId: spec.threadId } : {}),
          ...(spec.cycleNo != null ? { cycleNo: spec.cycleNo } : {}),
          ...(spec.roundNo != null ? { roundNo: spec.roundNo } : {}),
        },
        nodeId: spec.nodeId,
        attemptId,
        agentId: spec.agentId,
      })
      return { nodeId: spec.nodeId, attemptId, attemptNo, seq: ev.seq }
    })
  }

  finishNode(
    runId: string,
    nodeId: string,
    attemptId: string,
    status: 'done' | 'failed' | 'cancelled' | 'interrupted',
    summary?: string,
  ): number {
    return this.tx(() => {
      const now = this.clock.nowIso()
      this.run('UPDATE nodes SET status = ?, summary = ?, finished_at = ?, updated_at = ? WHERE run_id = ? AND node_id = ?', status, summary ?? null, now, now, runId, nodeId)
      this.run(
        'UPDATE attempts SET status = ?, summary = ?, finished_at = ? WHERE run_id = ? AND attempt_id = ?',
        status,
        summary ?? null,
        now,
        runId,
        attemptId,
      )
      const ev = this.appendEvent(runId, {
        kind: 'node.finished',
        payload: { nodeId, attemptId, status, ...(summary ? { summary } : {}) },
        nodeId,
        attemptId,
      })
      return ev.seq
    })
  }

  listNodeRows(runId: string): Array<{
    nodeId: string
    kind: string
    title: string
    parentId?: string
    status: string
    attemptId?: string
    attemptNo: number
    agentId?: string
    role?: string
    taskId?: string
    topicId?: string
    threadId?: string
    cycleNo?: number
    roundNo?: number
    startedAt: string
    finishedAt?: string
    summary?: string
  }> {
    const rows = this.all<{
      node_id: string
      kind: string
      title: string
      parent_id: string | null
      status: string
      current_attempt_id: string
      attempt_count: number
      started_at: string
      finished_at: string | null
      summary: string | null
      agent_id: string | null
      role: string | null
      task_id: string | null
      topic_id: string | null
      thread_id: string | null
      cycle_no: number | null
      round_no: number | null
      meta_json: string | null
    }>('SELECT * FROM nodes WHERE run_id = ? ORDER BY created_at ASC, node_id ASC', runId)
    return rows.map((r) => ({
      nodeId: r.node_id,
      kind: r.kind,
      title: r.title,
      ...(r.parent_id ? { parentId: r.parent_id } : {}),
      status: r.status,
      attemptId: r.current_attempt_id,
      attemptNo: r.attempt_count,
      ...(r.agent_id ? { agentId: r.agent_id } : {}),
      ...(r.role ? { role: r.role } : {}),
      ...(r.task_id ? { taskId: r.task_id } : {}),
      ...(r.topic_id ? { topicId: r.topic_id } : {}),
      ...(r.thread_id ? { threadId: r.thread_id } : {}),
      ...(r.cycle_no != null ? { cycleNo: r.cycle_no } : {}),
      ...(r.round_no != null ? { roundNo: r.round_no } : {}),
      startedAt: r.started_at,
      ...(r.finished_at ? { finishedAt: r.finished_at } : {}),
      ...(r.summary ? { summary: r.summary } : {}),
    }))
  }

  listAttempts(
    runId: string,
    nodeId: string,
  ): Array<{ attemptId: string; attemptNo: number; status: string; startedAt: string; finishedAt?: string; agentId?: string; role?: string; summary?: string }> {
    const rows = this.all<{
      attempt_id: string
      attempt_no: number
      status: string
      started_at: string
      finished_at: string | null
      agent_id: string | null
      role: string | null
      summary: string | null
    }>('SELECT * FROM attempts WHERE run_id = ? AND node_id = ? ORDER BY attempt_no ASC', runId, nodeId)
    return rows.map((r) => ({
      attemptId: r.attempt_id,
      attemptNo: r.attempt_no,
      status: r.status,
      startedAt: r.started_at,
      ...(r.finished_at ? { finishedAt: r.finished_at } : {}),
      ...(r.agent_id ? { agentId: r.agent_id } : {}),
      ...(r.role ? { role: r.role } : {}),
      ...(r.summary ? { summary: r.summary } : {}),
    }))
  }

  // ───────────────────────── agents / sessions / messages ─────────────────────────

  private agentRowToView(row: Record<string, unknown>): AgentRow {
    return {
      runId: row.run_id as string,
      agentId: row.agent_id as string,
      role: row.role as string,
      name: row.name as string,
      sessionId: row.session_id as string,
      ...(row.template_id ? { templateId: row.template_id as string } : {}),
      ...(row.template_revision != null ? { templateRevision: row.template_revision as number } : {}),
      ...(row.responsibility ? { responsibility: row.responsibility as string } : {}),
      focus: parseJson<string[]>(row.focus_json as string | null, []),
      ...(row.prompt ? { prompt: row.prompt as string } : {}),
      ...(row.model_ref_json ? { modelRef: parseJson<ModelRef>(row.model_ref_json as string, { providerId: '', modelId: '' }) } : {}),
      temporary: row.temporary === 1,
      ...(row.task_id ? { taskId: row.task_id as string } : {}),
      status: row.status as string,
      createdAt: row.created_at as string,
    }
  }

  createAgent(input: {
    runId: string
    agentId: string
    role: string
    name: string
    sessionId: string
    templateId?: string
    templateRevision?: number
    responsibility?: string
    focus?: string[]
    prompt?: string
    modelRef?: ModelRef
    temporary?: boolean
    taskId?: string
  }): AgentRow {
    const now = this.clock.nowIso()
    this.run(
      `INSERT INTO agents (run_id, agent_id, role, name, session_id, template_id, template_revision, responsibility, focus_json, prompt, model_ref_json, temporary, task_id, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      input.runId,
      input.agentId,
      input.role,
      input.name,
      input.sessionId,
      input.templateId ?? null,
      input.templateRevision ?? null,
      input.responsibility ?? null,
      JSON.stringify(input.focus ?? []),
      input.prompt ?? null,
      input.modelRef ? JSON.stringify(input.modelRef) : null,
      input.temporary ? 1 : 0,
      input.taskId ?? null,
      now,
      now,
    )
    this.run(
      'INSERT INTO sessions (id, run_id, agent_id, role, status, cursor, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)',
      input.sessionId,
      input.runId,
      input.agentId,
      input.role,
      'active',
      now,
      now,
    )
    return this.getAgent(input.runId, input.agentId)!
  }

  getAgent(runId: string, agentId: string): AgentRow | null {
    const row = this.get<Record<string, unknown>>('SELECT * FROM agents WHERE run_id = ? AND agent_id = ?', runId, agentId)
    return row ? this.agentRowToView(row) : null
  }

  listAgents(runId: string): AgentRow[] {
    return this.all<Record<string, unknown>>('SELECT * FROM agents WHERE run_id = ? ORDER BY id ASC', runId).map((r) => this.agentRowToView(r))
  }

  updateAgent(runId: string, agentId: string, patch: Partial<{ status: string; taskId: string | null }>): void {
    const sets: string[] = []
    const params: unknown[] = []
    if (patch.status !== undefined) {
      sets.push('status = ?')
      params.push(patch.status)
    }
    if (patch.taskId !== undefined) {
      sets.push('task_id = ?')
      params.push(patch.taskId)
    }
    if (sets.length === 0) return
    sets.push('updated_at = ?')
    params.push(this.clock.nowIso(), runId, agentId)
    this.run(`UPDATE agents SET ${sets.join(', ')} WHERE run_id = ? AND agent_id = ?`, ...params)
  }

  getSession(sessionId: string): { id: string; runId: string; agentId: string; role: string; threadId?: string; status: string; cursor: number } | null {
    const row = this.get<{ id: string; run_id: string; agent_id: string; role: string; thread_id: string | null; status: string; cursor: number }>(
      'SELECT * FROM sessions WHERE id = ?',
      sessionId,
    )
    if (!row) return null
    return {
      id: row.id,
      runId: row.run_id,
      agentId: row.agent_id,
      role: row.role,
      ...(row.thread_id ? { threadId: row.thread_id } : {}),
      status: row.status,
      cursor: row.cursor,
    }
  }

  getSessionByAgent(runId: string, agentId: string): { id: string; runId: string; agentId: string; role: string; cursor: number } | null {
    const row = this.get<{ id: string; run_id: string; agent_id: string; role: string; cursor: number }>(
      'SELECT * FROM sessions WHERE run_id = ? AND agent_id = ? ORDER BY created_at DESC LIMIT 1',
      runId,
      agentId,
    )
    if (!row) return null
    return { id: row.id, runId: row.run_id, agentId: row.agent_id, role: row.role, cursor: row.cursor }
  }

  private messageRowToRecord(row: Record<string, unknown>): MessageRow {
    return {
      id: row.id as string,
      runId: row.run_id as string,
      sessionId: row.session_id as string,
      agentId: row.agent_id as string,
      ordinal: row.ordinal as number,
      role: row.role as string,
      visibility: row.visibility as string,
      type: row.type as string,
      contentRef: row.content_ref as string,
      contentPreview: row.content_preview as string,
      ...(row.call_id ? { callId: row.call_id as string } : {}),
      ...(row.tool_calls_json ? { toolCalls: parseJson(row.tool_calls_json as string, []) } : {}),
      ...(row.private_json ? { privateData: parseJson(row.private_json as string, {}) } : {}),
      complete: row.complete === 1,
      seq: row.seq as number,
      ...(row.node_id ? { nodeId: row.node_id as string } : {}),
      ...(row.attempt_id ? { attemptId: row.attempt_id as string } : {}),
      ...(row.thread_id ? { threadId: row.thread_id as string } : {}),
      ...(row.topic_id ? { topicId: row.topic_id as string } : {}),
      ...(row.round_no != null ? { roundNo: row.round_no as number } : {}),
      ...(row.seat_position != null ? { seatPosition: row.seat_position as number } : {}),
      ...(row.task_id ? { taskId: row.task_id as string } : {}),
      createdAt: row.created_at as string,
    }
  }

  appendMessage(input: {
    id: string
    runId: string
    sessionId: string
    agentId: string
    role: 'system' | 'user' | 'assistant' | 'tool'
    visibility: 'public' | 'private' | 'internal'
    type: string
    content?: string
    contentRef?: string
    preview?: string
    callId?: string
    toolCalls?: { callId: string; name: string; arguments: string }[]
    privateData?: Record<string, unknown>
    complete?: boolean
    seq?: number
    nodeId?: string
    attemptId?: string
    threadId?: string
    topicId?: string
    roundNo?: number
    seatPosition?: number
    taskId?: string
  }): MessageRow {
    return this.tx(() => {
      const session = this.get<{ cursor: number }>('SELECT cursor FROM sessions WHERE id = ?', input.sessionId)
      if (!session) throw new Error(`session not found: ${input.sessionId}`)
      const ordinal = session.cursor
      this.run('UPDATE sessions SET cursor = ?, updated_at = ? WHERE id = ?', ordinal + 1, this.clock.nowIso(), input.sessionId)
      let contentRef = input.contentRef
      if (!contentRef) {
        contentRef = this.putObject(input.content ?? '', { reason: 'message' })
      }
      const content = input.content ?? ''
      const preview = input.preview ?? content.slice(0, 240)
      const seq = input.seq ?? this.getLastSeq(input.runId)
      const now = this.clock.nowIso()
      this.run(
        `INSERT INTO messages (id, run_id, session_id, agent_id, ordinal, role, visibility, type, content_ref, content_preview, call_id, tool_calls_json, private_json, complete, seq, node_id, attempt_id, thread_id, topic_id, round_no, seat_position, task_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        input.id,
        input.runId,
        input.sessionId,
        input.agentId,
        ordinal,
        input.role,
        input.visibility,
        input.type,
        contentRef,
        preview,
        input.callId ?? null,
        input.toolCalls ? JSON.stringify(input.toolCalls) : null,
        input.privateData ? JSON.stringify(input.privateData) : null,
        input.complete === false ? 0 : 1,
        seq,
        input.nodeId ?? null,
        input.attemptId ?? null,
        input.threadId ?? null,
        input.topicId ?? null,
        input.roundNo ?? null,
        input.seatPosition ?? null,
        input.taskId ?? null,
        now,
      )
      return this.getMessage(input.id)!
    })
  }

  getMessage(id: string): MessageRow | null {
    const row = this.get<Record<string, unknown>>('SELECT * FROM messages WHERE id = ?', id)
    return row ? this.messageRowToRecord(row) : null
  }

  listMessages(sessionId: string): MessageRow[] {
    return this.all<Record<string, unknown>>('SELECT * FROM messages WHERE session_id = ? ORDER BY ordinal ASC', sessionId).map((r) =>
      this.messageRowToRecord(r),
    )
  }

  listMessagesByNode(runId: string, nodeId: string, opts: { atSeq?: number; publicOnly?: boolean } = {}): MessageRow[] {
    const where = ['run_id = ?', 'node_id = ?']
    const params: unknown[] = [runId, nodeId]
    if (opts.atSeq != null) {
      where.push('seq <= ?')
      params.push(opts.atSeq)
    }
    if (opts.publicOnly !== false) {
      where.push("visibility = 'public'")
    }
    return this.all<Record<string, unknown>>(`SELECT * FROM messages WHERE ${where.join(' AND ')} ORDER BY ordinal ASC`, ...params).map((r) =>
      this.messageRowToRecord(r),
    )
  }

  // ───────────────────────── checkpoints / usage ─────────────────────────

  saveCheckpoint(input: {
    id: string
    runId: string
    sessionId: string
    fromOrdinal: number
    toOrdinal: number
    summary: string
    beforeTokens: number
    afterTokens: number
    modelRef?: ModelRef
    budget?: Record<string, unknown>
  }): void {
    const summaryRef = this.putObject(input.summary, { reason: 'checkpoint' })
    this.run(
      `INSERT INTO checkpoints (id, run_id, session_id, from_ordinal, to_ordinal, summary_ref, model_ref_json, budget_json, before_tokens, after_tokens, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.id,
      input.runId,
      input.sessionId,
      input.fromOrdinal,
      input.toOrdinal,
      summaryRef,
      input.modelRef ? JSON.stringify(input.modelRef) : null,
      input.budget ? JSON.stringify(input.budget) : null,
      input.beforeTokens,
      input.afterTokens,
      this.clock.nowIso(),
    )
  }

  getLatestCheckpoint(sessionId: string): {
    id: string
    fromOrdinal: number
    toOrdinal: number
    summary: string
    beforeTokens: number
    afterTokens: number
  } | null {
    const row = this.get<{ id: string; from_ordinal: number; to_ordinal: number; summary_ref: string; before_tokens: number; after_tokens: number }>(
      'SELECT * FROM checkpoints WHERE session_id = ? ORDER BY to_ordinal DESC LIMIT 1',
      sessionId,
    )
    if (!row) return null
    return {
      id: row.id,
      fromOrdinal: row.from_ordinal,
      toOrdinal: row.to_ordinal,
      summary: this.getObjectText(row.summary_ref) ?? '',
      beforeTokens: row.before_tokens,
      afterTokens: row.after_tokens,
    }
  }

  recordUsage(input: {
    runId: string
    sessionId: string
    agentId: string
    requestId: string
    modelRef: ModelRef
    inputTokens: number
    outputTokens: number
    cachedTokens?: number | null
  }): void {
    this.run(
      `INSERT INTO usage (run_id, session_id, agent_id, request_id, model_ref_json, input_tokens, output_tokens, cached_tokens, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.runId,
      input.sessionId,
      input.agentId,
      input.requestId,
      JSON.stringify(input.modelRef),
      input.inputTokens,
      input.outputTokens,
      input.cachedTokens ?? null,
      this.clock.nowIso(),
    )
  }

  aggregateUsage(runId: string): UsageSummary & { byAgent: Record<string, { inputTokens: number; outputTokens: number; cachedTokens: number; requests: number }> } {
    const rows = this.all<{ agent_id: string; input_tokens: number; output_tokens: number; cached_tokens: number | null }>(
      'SELECT agent_id, input_tokens, output_tokens, cached_tokens FROM usage WHERE run_id = ?',
      runId,
    )
    const total = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, requests: 0, byAgent: {} as Record<string, { inputTokens: number; outputTokens: number; cachedTokens: number; requests: number }> }
    for (const r of rows) {
      total.inputTokens += r.input_tokens
      total.outputTokens += r.output_tokens
      total.cachedTokens += r.cached_tokens ?? 0
      total.requests += 1
      const agent = total.byAgent[r.agent_id] ?? { inputTokens: 0, outputTokens: 0, cachedTokens: 0, requests: 0 }
      agent.inputTokens += r.input_tokens
      agent.outputTokens += r.output_tokens
      agent.cachedTokens += r.cached_tokens ?? 0
      agent.requests += 1
      total.byAgent[r.agent_id] = agent
    }
    return total
  }

  // ───────────────────────── proposals / threads / topics ─────────────────────────

  getBatches(runId: string): Array<{
    batchNo: number
    state: string
    proposals: Array<{ proposalId: string; title: string; contentRef: string; preview: string; recommended: boolean; recommendation?: string }>
  }> {
    const batches = this.all<{ batch_no: number; state: string }>('SELECT batch_no, state FROM batches WHERE run_id = ? ORDER BY batch_no ASC', runId)
    return batches.map((b) => ({
      batchNo: b.batch_no,
      state: b.state,
      proposals: this.all<{ proposal_id: string; title: string; content_ref: string; preview: string; recommended: number; recommendation: string | null }>(
        'SELECT proposal_id, title, content_ref, preview, recommended, recommendation FROM proposals WHERE run_id = ? AND batch_no = ? ORDER BY id ASC',
        runId,
        b.batch_no,
      ).map((p) => ({
        proposalId: p.proposal_id,
        title: p.title,
        contentRef: p.content_ref,
        preview: p.preview,
        recommended: p.recommended === 1,
        ...(p.recommendation != null ? { recommendation: p.recommendation } : {}),
      })),
    }))
  }

  createBatch(
    runId: string,
    batchNo: number,
    items: Array<{ proposalId: string; title: string; contentRef: string; preview: string; recommended?: boolean; recommendation?: string }>,
  ): void {
    const now = this.clock.nowIso()
    this.run("INSERT INTO batches (run_id, batch_no, state, created_at) VALUES (?, ?, 'open', ?)", runId, batchNo, now)
    for (const item of items) {
      this.run(
        'INSERT INTO proposals (run_id, batch_no, proposal_id, title, content_ref, preview, recommended, recommendation, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        runId,
        batchNo,
        item.proposalId,
        item.title,
        item.contentRef,
        item.preview,
        item.recommended ? 1 : 0,
        item.recommendation ?? null,
        now,
      )
    }
  }

  nextBatchNo(runId: string): number {
    return (this.get<{ n: number | null }>('SELECT MAX(batch_no) AS n FROM batches WHERE run_id = ?', runId)?.n ?? 0) + 1
  }

  closeBatch(runId: string, batchNo: number, state: 'closed' | 'selected'): void {
    this.run('UPDATE batches SET state = ?, closed_at = ? WHERE run_id = ? AND batch_no = ?', state, this.clock.nowIso(), runId, batchNo)
  }

  getSelectedProposal(runId: string): { batchNo: number; proposalId: string; title: string; contentRef: string; preview: string } | null {
    const batch = this.get<{ batch_no: number }>("SELECT batch_no FROM batches WHERE run_id = ? AND state = 'selected' ORDER BY batch_no DESC LIMIT 1", runId)
    if (!batch) return null
    const p = this.get<{ proposal_id: string; title: string; content_ref: string; preview: string }>(
      'SELECT proposal_id, title, content_ref, preview FROM proposals WHERE run_id = ? AND batch_no = ? LIMIT 1',
      runId,
      batch.batch_no,
    )
    if (!p) return null
    return { batchNo: batch.batch_no, proposalId: p.proposal_id, title: p.title, contentRef: p.content_ref, preview: p.preview }
  }

  createThread(runId: string, threadId: string): void {
    this.run('INSERT OR IGNORE INTO threads (run_id, thread_id, created_at) VALUES (?, ?, ?)', runId, threadId, this.clock.nowIso())
  }

  createCycle(
    runId: string,
    threadId: string,
    cycleNo: number,
    opts: { issueRefs?: string[]; previousVersion?: string; memberIds?: string[] } = {},
  ): void {
    this.run(
      `INSERT INTO cycles (run_id, thread_id, cycle_no, status, issue_refs_json, previous_version, member_ids_json, created_at)
       VALUES (?, ?, ?, 'open', ?, ?, ?, ?)`,
      runId,
      threadId,
      cycleNo,
      opts.issueRefs ? JSON.stringify(opts.issueRefs) : null,
      opts.previousVersion ?? null,
      opts.memberIds ? JSON.stringify(opts.memberIds) : null,
      this.clock.nowIso(),
    )
  }

  getLatestCycle(
    runId: string,
  ): { threadId: string; cycleNo: number; status: string; issueRefs: string[]; previousVersion?: string; memberIds: string[] } | null {
    const row = this.get<{
      thread_id: string
      cycle_no: number
      status: string
      issue_refs_json: string | null
      previous_version: string | null
      member_ids_json: string | null
    }>(
      'SELECT * FROM cycles WHERE run_id = ? ORDER BY id DESC LIMIT 1',
      runId,
    )
    if (!row) return null
    return {
      threadId: row.thread_id,
      cycleNo: row.cycle_no,
      status: row.status,
      issueRefs: parseJson<string[]>(row.issue_refs_json, []),
      memberIds: parseJson<string[]>(row.member_ids_json, []),
      ...(row.previous_version ? { previousVersion: row.previous_version } : {}),
    }
  }

  /** 更新指定运行/届次的参会者列表（按 cycleNo 定位，覆盖写入 member_ids_json）。 */
  updateCycleMembers(runId: string, cycleNo: number, memberIds: string[]): void {
    this.run('UPDATE cycles SET member_ids_json = ? WHERE run_id = ? AND cycle_no = ?', JSON.stringify(memberIds), runId, cycleNo)
  }

  closeCycle(runId: string, cycleNo: number): void {
    this.run('UPDATE cycles SET status = ?, closed_at = ? WHERE run_id = ? AND cycle_no = ?', 'closed', this.clock.nowIso(), runId, cycleNo)
  }

  createTopics(runId: string, threadId: string, cycleNo: number, agenda: Array<{ title: string; goal?: string; question?: string }>): Array<{ topicId: string; title: string; question?: string; agendaIndex: number }> {
    const now = this.clock.nowIso()
    const existing = this.get<{ n: number | null }>('SELECT MAX(agenda_index) AS n FROM topics WHERE run_id = ?', runId)?.n
    const offset = existing != null ? existing + 1 : 0
    return agenda.map((item, i) => {
      const topicId = `TP-${cycleNo}-${i + 1}`
      const agendaIndex = offset + i
      this.run(
        `INSERT INTO topics (run_id, thread_id, cycle_no, topic_id, agenda_index, title, goal, question, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'planned', ?)`,
        runId,
        threadId,
        cycleNo,
        topicId,
        agendaIndex,
        item.title,
        item.goal ?? null,
        item.question ?? null,
        now,
      )
      return { topicId, title: item.title, ...(item.question ? { question: item.question } : {}), agendaIndex }
    })
  }

  listTopics(runId: string): Array<{
    topicId: string
    threadId: string
    cycleNo: number
    agendaIndex: number
    title: string
    goal?: string
    question?: string
    status: string
    outcome?: string
    decisionId?: string
    openedAt?: string
    closedAt?: string
  }> {
    return this.all<{
      topic_id: string
      thread_id: string
      cycle_no: number
      agenda_index: number
      title: string
      goal: string | null
      question: string | null
      status: string
      outcome: string | null
      decision_id: string | null
      opened_at: string | null
      closed_at: string | null
    }>('SELECT * FROM topics WHERE run_id = ? ORDER BY agenda_index ASC', runId).map((r) => ({
      topicId: r.topic_id,
      threadId: r.thread_id,
      cycleNo: r.cycle_no,
      agendaIndex: r.agenda_index,
      title: r.title,
      ...(r.goal ? { goal: r.goal } : {}),
      ...(r.question ? { question: r.question } : {}),
      status: r.status,
      ...(r.outcome ? { outcome: r.outcome } : {}),
      ...(r.decision_id ? { decisionId: r.decision_id } : {}),
      ...(r.opened_at ? { openedAt: r.opened_at } : {}),
      ...(r.closed_at ? { closedAt: r.closed_at } : {}),
    }))
  }

  getTopics(runId: string, cycleNo?: number): ReturnType<Store['listTopics']> {
    const all = this.listTopics(runId)
    return cycleNo == null ? all : all.filter((t) => t.cycleNo === cycleNo)
  }

  getTopic(runId: string, topicId: string): ReturnType<Store['listTopics']>[number] | null {
    return this.listTopics(runId).find((t) => t.topicId === topicId) ?? null
  }

  getLatestCycleTopics(runId: string, cycleNo: number): ReturnType<Store['listTopics']> {
    return this.listTopics(runId).filter((t) => t.cycleNo === cycleNo)
  }

  updateTopic(
    runId: string,
    topicId: string,
    patch: Partial<{ question: string; status: string; outcome: string; decisionId: string; openedAt: string; closedAt: string }>,
  ): void {
    const sets: string[] = []
    const params: unknown[] = []
    if (patch.question !== undefined) {
      sets.push('question = ?')
      params.push(patch.question)
    }
    if (patch.status !== undefined) {
      sets.push('status = ?')
      params.push(patch.status)
    }
    if (patch.outcome !== undefined) {
      sets.push('outcome = ?')
      params.push(patch.outcome)
    }
    if (patch.decisionId !== undefined) {
      sets.push('decision_id = ?')
      params.push(patch.decisionId)
    }
    if (patch.openedAt !== undefined) {
      sets.push('opened_at = ?')
      params.push(patch.openedAt)
    }
    if (patch.closedAt !== undefined) {
      sets.push('closed_at = ?')
      params.push(patch.closedAt)
    }
    if (sets.length === 0) return
    params.push(runId, topicId)
    this.run(`UPDATE topics SET ${sets.join(', ')} WHERE run_id = ? AND topic_id = ?`, ...params)
  }

  openRound(runId: string, topicId: string, roundNo: number, order: ActorRef[]): Array<{ position: number; agentId: string; name: string; role: string; status: string }> {
    const now = this.clock.nowIso()
    this.run('INSERT INTO rounds (run_id, topic_id, round_no, status, order_json, created_at) VALUES (?, ?, ?, ?, ?, ?)', runId, topicId, roundNo, 'open', JSON.stringify(order), now)
    order.forEach((entry, position) => {
      this.run(
        "INSERT INTO seats (run_id, topic_id, round_no, position, agent_id, status, created_at) VALUES (?, ?, ?, ?, ?, 'pending', ?)",
        runId,
        topicId,
        roundNo,
        position,
        entry.agentId,
        now,
      )
    })
    return this.getSeats(runId, topicId, roundNo)
  }

  getSeats(
    runId: string,
    topicId: string,
    roundNo: number,
  ): Array<{ position: number; agentId: string; name: string; role: string; status: string; messageId?: string; publicSeq?: number }> {
    const order = this.getRoundOrder(runId, topicId, roundNo)
    const nameOf = (agentId: string): { name: string; role: string } => {
      const entry = order.find((o) => o.agentId === agentId)
      if (entry) return entry
      const agent = this.getAgent(runId, agentId)
      return { name: agent?.name ?? agentId, role: agent?.role ?? 'discussant' }
    }
    return this.all<{ position: number; agent_id: string; status: string; message_id: string | null; public_seq: number | null }>(
      'SELECT * FROM seats WHERE run_id = ? AND topic_id = ? AND round_no = ? ORDER BY position ASC',
      runId,
      topicId,
      roundNo,
    ).map((s) => {
      const info = nameOf(s.agent_id)
      return {
        position: s.position,
        agentId: s.agent_id,
        name: info.name,
        role: info.role,
        status: s.status,
        ...(s.message_id ? { messageId: s.message_id } : {}),
        ...(s.public_seq != null ? { publicSeq: s.public_seq } : {}),
      }
    })
  }

  allRoundsForTopic(
    runId: string,
    topicId: string,
  ): Array<{
    roundNo: number
    status: string
    order: ActorRef[]
    consensus?: string[]
    openIssues?: string[]
    outcome?: string
    summaryRef?: string
    summaryPreview?: string
  }> {
    return this.all<{
      round_no: number
      status: string
      order_json: string
      consensus_json: string | null
      open_issues_json: string | null
      outcome: string | null
      summary_ref: string | null
      summary_preview: string | null
    }>('SELECT * FROM rounds WHERE run_id = ? AND topic_id = ? ORDER BY round_no ASC', runId, topicId).map((r) => ({
      roundNo: r.round_no,
      status: r.status,
      order: parseJson<ActorRef[]>(r.order_json, []),
      ...(r.consensus_json ? { consensus: parseJson<string[]>(r.consensus_json, []) } : {}),
      ...(r.open_issues_json ? { openIssues: parseJson<string[]>(r.open_issues_json, []) } : {}),
      ...(r.outcome ? { outcome: r.outcome } : {}),
      ...(r.summary_ref ? { summaryRef: r.summary_ref } : {}),
      ...(r.summary_preview ? { summaryPreview: r.summary_preview } : {}),
    }))
  }

  getRoundOrder(runId: string, topicId: string, roundNo: number): ActorRef[] {
    const row = this.get<{ order_json: string }>('SELECT order_json FROM rounds WHERE run_id = ? AND topic_id = ? AND round_no = ?', runId, topicId, roundNo)
    return row ? parseJson<ActorRef[]>(row.order_json, []) : []
  }

  completeSeat(runId: string, topicId: string, roundNo: number, position: number, messageId: string, publicSeq: number): void {
    this.run(
      "UPDATE seats SET status = 'done', message_id = ?, public_seq = ?, finished_at = ? WHERE run_id = ? AND topic_id = ? AND round_no = ? AND position = ?",
      messageId,
      publicSeq,
      this.clock.nowIso(),
      runId,
      topicId,
      roundNo,
      position,
    )
  }

  markSeatIncomplete(runId: string, topicId: string, roundNo: number, position: number, messageId?: string): void {
    this.run(
      "UPDATE seats SET status = 'incomplete', message_id = ?, finished_at = ? WHERE run_id = ? AND topic_id = ? AND round_no = ? AND position = ?",
      messageId ?? null,
      this.clock.nowIso(),
      runId,
      topicId,
      roundNo,
      position,
    )
  }

  resetSeatPending(runId: string, topicId: string, roundNo: number, position: number): void {
    this.run(
      "UPDATE seats SET status = 'pending', message_id = NULL, finished_at = NULL WHERE run_id = ? AND topic_id = ? AND round_no = ? AND position = ?",
      runId,
      topicId,
      roundNo,
      position,
    )
  }

  closeRound(
    runId: string,
    topicId: string,
    roundNo: number,
    patch: { consensus: string[]; openIssues: string[]; outcome: string; summaryRef?: string; summaryPreview?: string },
  ): void {
    this.run(
      "UPDATE rounds SET status = 'closed', consensus_json = ?, open_issues_json = ?, outcome = ?, summary_ref = ?, summary_preview = ?, closed_at = ? WHERE run_id = ? AND topic_id = ? AND round_no = ?",
      JSON.stringify(patch.consensus),
      JSON.stringify(patch.openIssues),
      patch.outcome,
      patch.summaryRef ?? null,
      patch.summaryPreview ?? null,
      this.clock.nowIso(),
      runId,
      topicId,
      roundNo,
    )
  }

  // ───────────────────────── interactions / decisions ─────────────────────────

  private interactionRowToRecord(row: Record<string, unknown>): InteractionRow {
    return {
      interactionId: row.interaction_id as string,
      runId: row.run_id as string,
      kind: row.kind as InteractionKind,
      subjectId: row.subject_id as string,
      subjectVersion: row.subject_version as number,
      state: row.state as InteractionState,
      payload: parseJson<Record<string, unknown>>(row.payload_json as string, {}),
      version: row.version as number,
      openedSeq: row.opened_seq as number,
      openedAt: row.opened_at as string,
      ...(row.resolved_at ? { resolvedAt: row.resolved_at as string } : {}),
      ...(row.answer_json ? { answer: parseJson<Record<string, unknown>>(row.answer_json as string, {}) } : {}),
      ...(row.decision_id ? { decisionId: row.decision_id as string } : {}),
    }
  }

  openInteraction(input: {
    interactionId: string
    runId: string
    kind: InteractionKind
    subjectId: string
    subjectVersion: number
    payload: Record<string, unknown>
    openedSeq: number
  }): InteractionRow {
    const now = this.clock.nowIso()
    this.run(
      `INSERT INTO interactions (id, run_id, interaction_id, kind, subject_id, subject_version, state, payload_json, version, opened_seq, opened_at)
       VALUES (?, ?, ?, ?, ?, ?, 'open', ?, 1, ?, ?)`,
      `${input.runId}:${input.interactionId}`,
      input.runId,
      input.interactionId,
      input.kind,
      input.subjectId,
      input.subjectVersion,
      JSON.stringify(input.payload),
      input.openedSeq,
      now,
    )
    return this.getInteraction(input.runId, input.interactionId)!
  }

  getInteraction(runId: string, interactionId: string): InteractionRow | null {
    const row = this.get<Record<string, unknown>>('SELECT * FROM interactions WHERE run_id = ? AND interaction_id = ?', runId, interactionId)
    return row ? this.interactionRowToRecord(row) : null
  }

  getOpenInteraction(runId: string): InteractionRow | null {
    const row = this.get<Record<string, unknown>>("SELECT * FROM interactions WHERE run_id = ? AND state = 'open' LIMIT 1", runId)
    return row ? this.interactionRowToRecord(row) : null
  }

  listInteractions(runId: string): InteractionRow[] {
    return this.all<Record<string, unknown>>('SELECT * FROM interactions WHERE run_id = ? ORDER BY opened_seq ASC', runId).map((r) =>
      this.interactionRowToRecord(r),
    )
  }

  resolveInteraction(
    runId: string,
    interactionId: string,
    patch: { state: 'resolved' | 'stale' | 'cancelled'; answer?: Record<string, unknown>; decisionId?: string; resolvedAt?: string },
  ): InteractionRow | null {
    this.run(
      'UPDATE interactions SET state = ?, answer_json = ?, decision_id = ?, resolved_at = ? WHERE run_id = ? AND interaction_id = ? AND state = ?',
      patch.state,
      patch.answer ? JSON.stringify(patch.answer) : null,
      patch.decisionId ?? null,
      patch.resolvedAt ?? this.clock.nowIso(),
      runId,
      interactionId,
      'open',
    )
    return this.getInteraction(runId, interactionId)
  }

  nextDecisionNo(runId: string): number {
    const rows = this.all<{ decision_id: string }>('SELECT decision_id FROM decisions WHERE run_id = ?', runId)
    let max = 0
    for (const r of rows) {
      const m = /^DEC-(\d+)$/.exec(r.decision_id)
      if (m) max = Math.max(max, Number(m[1]))
    }
    return max + 1
  }

  insertDecision(input: {
    runId: string
    decisionId: string
    interactionId: string
    topicId: string
    kind: string
    optionId?: string
    text: string
    supersedes?: string[]
    atSeq: number
  }): DecisionRow {
    const now = this.clock.nowIso()
    this.run(
      `INSERT INTO decisions (run_id, decision_id, interaction_id, topic_id, kind, option_id, text, supersedes_json, at_seq, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.runId,
      input.decisionId,
      input.interactionId,
      input.topicId,
      input.kind,
      input.optionId ?? null,
      input.text,
      input.supersedes ? JSON.stringify(input.supersedes) : null,
      input.atSeq,
      now,
    )
    return this.listDecisions(input.runId).find((d) => d.decisionId === input.decisionId)!
  }

  listDecisions(runId: string): DecisionRow[] {
    return this.all<{
      decision_id: string
      interaction_id: string
      topic_id: string
      kind: string
      option_id: string | null
      text: string
      supersedes_json: string | null
      at_seq: number
      created_at: string
    }>('SELECT * FROM decisions WHERE run_id = ? ORDER BY at_seq ASC', runId).map((r) => ({
      runId,
      decisionId: r.decision_id,
      interactionId: r.interaction_id,
      topicId: r.topic_id,
      kind: r.kind,
      ...(r.option_id ? { optionId: r.option_id } : {}),
      text: r.text,
      ...(r.supersedes_json ? { supersedes: parseJson<string[]>(r.supersedes_json, []) } : {}),
      atSeq: r.at_seq,
      createdAt: r.created_at,
    }))
  }

  getDecision(runId: string, decisionId: string): DecisionRow | null {
    return this.listDecisions(runId).find((d) => d.decisionId === decisionId) ?? null
  }

  // ───────────────────────── reviews / issues ─────────────────────────

  nextReviewNo(runId: string, scope: 'requirements' | 'code'): number {
    const prefix = scope === 'requirements' ? 'REV-R' : 'REV-C'
    const rows = this.all<{ review_id: string }>('SELECT review_id FROM reviews WHERE run_id = ?', runId)
    let max = 0
    for (const r of rows) {
      const m = new RegExp(`^${prefix}-(\\d+)$`).exec(r.review_id)
      if (m) max = Math.max(max, Number(m[1]))
    }
    return max + 1
  }

  insertReview(input: {
    runId: string
    reviewId: string
    scope: 'requirements' | 'code'
    subjectVersion: string
    artifactVersionId?: string
    artifactVersionLabel?: string
    changeSetId?: string
    reviewerAgentId?: string
    state?: 'pending' | 'passed' | 'ignored' | 'revise'
  }): ReviewRow {
    this.run(
      `INSERT INTO reviews (run_id, review_id, scope, subject_version, artifact_version_id, artifact_version_label, change_set_id, reviewer_agent_id, state, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.runId,
      input.reviewId,
      input.scope,
      input.subjectVersion,
      input.artifactVersionId ?? null,
      input.artifactVersionLabel ?? null,
      input.changeSetId ?? null,
      input.reviewerAgentId ?? null,
      input.state ?? 'pending',
      this.clock.nowIso(),
    )
    return this.getReview(input.runId, input.reviewId)!
  }

  insertIssue(input: { runId: string; reviewId: string; issue: ReviewIssue }): void {
    this.run(
      `INSERT INTO issues (run_id, review_id, issue_id, location, title, impact, evidence, suggestion, severity, origin, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.runId,
      input.reviewId,
      input.issue.issueId,
      input.issue.location,
      input.issue.title,
      input.issue.impact,
      input.issue.evidence,
      input.issue.suggestion,
      input.issue.severity,
      input.issue.origin,
      this.clock.nowIso(),
    )
  }

  nextIssueNo(runId: string, prefix: 'Q' | 'C'): number {
    const rows = this.all<{ issue_id: string }>('SELECT issue_id FROM issues WHERE run_id = ?', runId)
    let max = 0
    for (const r of rows) {
      const m = new RegExp(`^${prefix}-(\\d+)$`).exec(r.issue_id)
      if (m) max = Math.max(max, Number(m[1]))
    }
    return max + 1
  }

  listIssues(runId: string, reviewId: string): ReviewIssue[] {
    return this.all<{
      issue_id: string
      location: string
      title: string
      impact: string
      evidence: string
      suggestion: string
      severity: ReviewIssue['severity']
      origin: ReviewIssue['origin']
    }>('SELECT * FROM issues WHERE run_id = ? AND review_id = ? ORDER BY id ASC', runId, reviewId).map((r) => ({
      issueId: r.issue_id,
      location: r.location,
      title: r.title,
      impact: r.impact,
      evidence: r.evidence,
      suggestion: r.suggestion,
      severity: r.severity,
      origin: r.origin,
    }))
  }

  private reviewRowToRecord(row: Record<string, unknown>): ReviewRow {
    const runId = row.run_id as string
    const reviewId = row.review_id as string
    return {
      runId,
      reviewId,
      scope: row.scope as 'requirements' | 'code',
      subjectVersion: row.subject_version as string,
      ...(row.artifact_version_id ? { artifactVersionId: row.artifact_version_id as string } : {}),
      ...(row.artifact_version_label ? { artifactVersionLabel: row.artifact_version_label as string } : {}),
      ...(row.change_set_id ? { changeSetId: row.change_set_id as string } : {}),
      ...(row.reviewer_agent_id ? { reviewerAgentId: row.reviewer_agent_id as string } : {}),
      state: row.state as ReviewRow['state'],
      issues: this.listIssues(runId, reviewId),
      ...(row.selected_issue_ids_json ? { selectedIssueIds: parseJson<string[]>(row.selected_issue_ids_json as string, []) } : {}),
      ...(row.additions_json ? { additions: parseJson<string[]>(row.additions_json as string, []) } : {}),
      ...(row.ignored_issue_ids_json ? { ignoredIssueIds: parseJson<string[]>(row.ignored_issue_ids_json as string, []) } : {}),
      createdAt: row.created_at as string,
      ...(row.resolved_at ? { resolvedAt: row.resolved_at as string } : {}),
    }
  }

  getReview(runId: string, reviewId: string): ReviewRow | null {
    const row = this.get<Record<string, unknown>>('SELECT * FROM reviews WHERE run_id = ? AND review_id = ?', runId, reviewId)
    return row ? this.reviewRowToRecord(row) : null
  }

  listReviews(runId: string): ReviewRow[] {
    return this.all<Record<string, unknown>>('SELECT * FROM reviews WHERE run_id = ? ORDER BY id ASC', runId).map((r) => this.reviewRowToRecord(r))
  }

  resolveReview(
    runId: string,
    reviewId: string,
    patch: { state: 'passed' | 'ignored' | 'revise'; selectedIssueIds?: string[]; additions?: string[]; ignoredIssueIds?: string[] },
  ): ReviewRow | null {
    this.run(
      'UPDATE reviews SET state = ?, selected_issue_ids_json = ?, additions_json = ?, ignored_issue_ids_json = ?, resolved_at = ? WHERE run_id = ? AND review_id = ?',
      patch.state,
      patch.selectedIssueIds ? JSON.stringify(patch.selectedIssueIds) : null,
      patch.additions ? JSON.stringify(patch.additions) : null,
      patch.ignoredIssueIds ? JSON.stringify(patch.ignoredIssueIds) : null,
      this.clock.nowIso(),
      runId,
      reviewId,
    )
    return this.getReview(runId, reviewId)
  }

  insertResolution(input: {
    runId: string
    reviewId: string
    interactionId?: string
    action: 'passed' | 'ignored' | 'revise'
    selectedIssueIds?: string[]
    additions?: string[]
  }): void {
    this.run(
      'INSERT INTO resolutions (run_id, review_id, interaction_id, action, selected_issue_ids_json, additions_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      input.runId,
      input.reviewId,
      input.interactionId ?? null,
      input.action,
      input.selectedIssueIds ? JSON.stringify(input.selectedIssueIds) : null,
      input.additions ? JSON.stringify(input.additions) : null,
      this.clock.nowIso(),
    )
  }

  // ───────────────────────── artifacts ─────────────────────────

  countArtifactVersions(runId: string, kind: ArtifactKind): number {
    return this.get<{ n: number }>('SELECT COUNT(*) AS n FROM artifact_versions WHERE run_id = ? AND kind = ?', runId, kind)?.n ?? 0
  }

  getLatestArtifactVersion(runId: string, kind: ArtifactKind): ArtifactVersionRow | null {
    const rows = this.listArtifactVersions(runId, kind)
    return rows.length > 0 ? rows[rows.length - 1]! : null
  }

  listArtifactVersions(runId: string, kind?: ArtifactKind): ArtifactVersionRow[] {
    const rows = kind
      ? this.all<Record<string, unknown>>('SELECT * FROM artifact_versions WHERE run_id = ? AND kind = ? ORDER BY version_no ASC', runId, kind)
      : this.all<Record<string, unknown>>('SELECT * FROM artifact_versions WHERE run_id = ? ORDER BY id ASC', runId)
    return rows.map((r) => ({
      runId: r.run_id as string,
      artifactId: r.artifact_id as string,
      kind: r.kind as ArtifactKind,
      versionNo: r.version_no as number,
      versionId: r.version_id as string,
      versionLabel: r.version_label as string,
      ...(r.source_version ? { sourceVersion: r.source_version as string } : {}),
      ...(r.parent_version_id ? { parentVersionId: r.parent_version_id as string } : {}),
      bodyRef: r.body_ref as string,
      ...(r.explanation_ref ? { explanationRef: r.explanation_ref as string } : {}),
      hash: r.hash as string,
      path: r.path as string,
      title: r.title as string,
      publishState: r.publish_state as ArtifactVersionRow['publishState'],
      publishedSeq: r.published_seq as number,
      createdAt: r.created_at as string,
    }))
  }

  getArtifactVersion(runId: string, versionId: string): ArtifactVersionRow | null {
    return this.listArtifactVersions(runId).find((v) => v.versionId === versionId) ?? null
  }

  getArtifactVersionByLabel(runId: string, versionLabel: string): ArtifactVersionRow | null {
    return this.listArtifactVersions(runId).find((v) => v.versionLabel === versionLabel) ?? null
  }

  insertArtifactVersion(input: {
    runId: string
    artifactId: string
    kind: ArtifactKind
    versionNo: number
    versionId: string
    sourceVersion?: string
    parentVersionId?: string
    body: string
    explanation?: string
    explanationRef?: string
    hash: string
    path: string
    title: string
    publishState: 'published' | 'relocated' | 'versioned'
    publishedSeq: number
  }): ArtifactVersionRow {
    return this.tx(() => {
      const now = this.clock.nowIso()
      const bodyRef = this.putObject(input.body, { reason: `artifact:${input.kind}` })
      const existing = this.get<{ id: number }>('SELECT id FROM artifacts WHERE run_id = ? AND kind = ?', input.runId, input.kind)
      if (existing) {
        this.run(
          'UPDATE artifacts SET artifact_id = ?, latest_version = ?, path = ?, updated_at = ? WHERE run_id = ? AND kind = ?',
          input.artifactId,
          input.versionNo,
          input.path,
          now,
          input.runId,
          input.kind,
        )
      } else {
        this.run(
          'INSERT INTO artifacts (run_id, artifact_id, kind, latest_version, path, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          input.runId,
          input.artifactId,
          input.kind,
          input.versionNo,
          input.path,
          now,
          now,
        )
      }
      this.run(
        `INSERT INTO artifact_versions (run_id, artifact_id, kind, version_no, version_id, version_label, source_version, parent_version_id, body_ref, explanation_ref, hash, path, title, publish_state, published_seq, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        input.runId,
        input.artifactId,
        input.kind,
        input.versionNo,
        input.versionId,
        artifactVersionLabel(input.kind, input.versionNo),
        input.sourceVersion ?? null,
        input.parentVersionId ?? null,
        bodyRef,
        input.explanationRef ?? null,
        input.hash,
        input.path,
        input.title,
        input.publishState,
        input.publishedSeq,
        now,
      )
      return this.getArtifactVersion(input.runId, input.versionId)!
    })
  }

  // ───────────────────────── changes / baselines ─────────────────────────

  replaceBaseline(
    runId: string,
    files: Array<{ relativePath: string; kind: string; mode?: string; size: number; hash: string; ref?: string; text: boolean }>,
  ): void {
    this.run('DELETE FROM baselines WHERE run_id = ?', runId)
    const now = this.clock.nowIso()
    for (const f of files) {
      this.run(
        `INSERT INTO baselines (run_id, relative_path, kind, mode, size, old_hash, old_ref, text, source, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'baseline', ?)`,
        runId,
        f.relativePath,
        f.kind,
        f.mode ?? null,
        f.size,
        f.hash,
        f.ref ?? null,
        f.text ? 1 : 0,
        now,
      )
    }
  }

  listBaseline(runId: string): Array<{ relativePath: string; kind: string; mode?: string; size: number; oldHash: string; oldRef?: string; text: boolean }> {
    return this.all<{ relative_path: string; kind: string; mode: string | null; size: number; old_hash: string; old_ref: string | null; text: number }>(
      'SELECT * FROM baselines WHERE run_id = ? ORDER BY relative_path ASC',
      runId,
    ).map((r) => ({
      relativePath: r.relative_path,
      kind: r.kind,
      ...(r.mode ? { mode: r.mode } : {}),
      size: r.size,
      oldHash: r.old_hash,
      ...(r.old_ref ? { oldRef: r.old_ref } : {}),
      text: r.text === 1,
    }))
  }

  saveBaselineMeta(input: {
    runId: string
    head: string | null
    dirty: boolean
    worktreeHash: string
    preexisting: Array<{ relativePath: string; changeType: string; oldPath?: string; oldHash?: string | null; newHash?: string | null }>
    fileCount: number
    capturedAt: string
  }): void {
    this.run(
      `INSERT INTO baseline_meta (run_id, head, dirty, worktree_hash, preexisting_json, file_count, captured_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(run_id) DO UPDATE SET head = excluded.head, dirty = excluded.dirty, worktree_hash = excluded.worktree_hash, preexisting_json = excluded.preexisting_json, file_count = excluded.file_count, captured_at = excluded.captured_at`,
      input.runId,
      input.head,
      input.dirty ? 1 : 0,
      input.worktreeHash,
      JSON.stringify(input.preexisting),
      input.fileCount,
      input.capturedAt,
    )
  }

  getBaselineMeta(runId: string): {
    head: string | null
    dirty: boolean
    worktreeHash: string
    preexisting: Array<{ relativePath: string; changeType: string; oldPath?: string; oldHash?: string | null; newHash?: string | null }>
    fileCount: number
    capturedAt: string
  } | null {
    const row = this.get<{ head: string | null; dirty: number; worktree_hash: string; preexisting_json: string; file_count: number; captured_at: string }>(
      'SELECT * FROM baseline_meta WHERE run_id = ?',
      runId,
    )
    if (!row) return null
    return {
      head: row.head,
      dirty: row.dirty === 1,
      worktreeHash: row.worktree_hash,
      preexisting: parseJson(row.preexisting_json, []),
      fileCount: row.file_count,
      capturedAt: row.captured_at,
    }
  }

  nextChangeSetNo(runId: string): number {
    return (this.get<{ n: number | null }>('SELECT MAX(version_no) AS n FROM changes WHERE run_id = ?', runId)?.n ?? 0) + 1
  }

  insertChangeSet(input: {
    runId: string
    changeSetId: string
    versionNo: number
    label?: string
    complete: boolean
    scannedAt: string
    baselineHead?: string | null
    counts: ChangeSetRow['counts']
    files: Array<ChangeFileSummary & { oldRef?: string; newRef?: string; diffRef?: string }>
  }): ChangeSetRow {
    return this.tx(() => {
      const now = this.clock.nowIso()
      this.run(
        `INSERT INTO changes (run_id, change_set_id, version_no, label, complete, scanned_at, baseline_head, counts_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        input.runId,
        input.changeSetId,
        input.versionNo,
        input.label ?? null,
        input.complete ? 1 : 0,
        input.scannedAt,
        input.baselineHead ?? null,
        JSON.stringify(input.counts),
        now,
      )
      for (const f of input.files) {
        this.run(
          `INSERT INTO change_files (run_id, change_set_id, file_id, relative_path, change_type, old_path, old_hash, new_hash, old_ref, new_ref, old_size, new_size, binary, truncated, source, diff_ref, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          input.runId,
          input.changeSetId,
          f.fileId,
          f.path,
          f.changeType,
          f.oldPath ?? null,
          f.oldHash ?? null,
          f.newHash ?? null,
          f.oldRef ?? null,
          f.newRef ?? null,
          f.oldSize ?? null,
          f.newSize ?? null,
          f.binary ? 1 : 0,
          f.truncated ? 1 : 0,
          f.source,
          f.diffRef ?? null,
          now,
        )
      }
      return this.getChangeSet(input.runId, input.changeSetId)!
    })
  }

  private changeRowToRecord(row: Record<string, unknown>): ChangeSetRow {
    const runId = row.run_id as string
    const changeSetId = row.change_set_id as string
    const files = this.all<{
      file_id: string
      relative_path: string
      change_type: string
      old_path: string | null
      old_hash: string | null
      new_hash: string | null
      old_size: number | null
      new_size: number | null
      binary: number
      truncated: number
      source: string
      diff_ref: string | null
    }>('SELECT * FROM change_files WHERE run_id = ? AND change_set_id = ? ORDER BY relative_path ASC', runId, changeSetId).map((f) => ({
      fileId: f.file_id,
      path: f.relative_path,
      changeType: f.change_type as ChangeType,
      ...(f.old_path ? { oldPath: f.old_path } : {}),
      oldHash: f.old_hash,
      newHash: f.new_hash,
      ...(f.old_size != null ? { oldSize: f.old_size } : {}),
      ...(f.new_size != null ? { newSize: f.new_size } : {}),
      binary: f.binary === 1,
      truncated: f.truncated === 1,
      source: f.source as ChangeSource,
      ...(f.diff_ref ? { diffRef: f.diff_ref } : {}),
    }))
    return {
      runId,
      changeSetId,
      versionNo: row.version_no as number,
      ...(row.label ? { label: row.label as string } : {}),
      complete: row.complete === 1,
      scannedAt: row.scanned_at as string,
      baselineHead: (row.baseline_head as string | null) ?? null,
      counts: parseJson(row.counts_json as string, { added: 0, modified: 0, deleted: 0, renamed: 0, binary: 0, unconfirmed: 0 }),
      files,
      createdAt: row.created_at as string,
    }
  }

  listChangeSets(runId: string): ChangeSetRow[] {
    return this.all<Record<string, unknown>>('SELECT * FROM changes WHERE run_id = ? ORDER BY version_no ASC', runId).map((r) => this.changeRowToRecord(r))
  }

  getChangeSet(runId: string, changeSetId: string): ChangeSetRow | null {
    const row = this.get<Record<string, unknown>>('SELECT * FROM changes WHERE run_id = ? AND change_set_id = ?', runId, changeSetId)
    return row ? this.changeRowToRecord(row) : null
  }

  getChangeFile(
    runId: string,
    changeSetId: string,
    fileId: string,
  ): (ChangeFileSummary & { oldRef?: string; newRef?: string; diffRef?: string }) | null {
    const f = this.get<{
      file_id: string
      relative_path: string
      change_type: string
      old_path: string | null
      old_hash: string | null
      new_hash: string | null
      old_ref: string | null
      new_ref: string | null
      old_size: number | null
      new_size: number | null
      binary: number
      truncated: number
      source: string
      diff_ref: string | null
    }>('SELECT * FROM change_files WHERE run_id = ? AND change_set_id = ? AND file_id = ?', runId, changeSetId, fileId)
    if (!f) return null
    return {
      fileId: f.file_id,
      path: f.relative_path,
      changeType: f.change_type as ChangeType,
      ...(f.old_path ? { oldPath: f.old_path } : {}),
      oldHash: f.old_hash,
      newHash: f.new_hash,
      ...(f.old_ref ? { oldRef: f.old_ref } : {}),
      ...(f.new_ref ? { newRef: f.new_ref } : {}),
      ...(f.old_size != null ? { oldSize: f.old_size } : {}),
      ...(f.new_size != null ? { newSize: f.new_size } : {}),
      binary: f.binary === 1,
      truncated: f.truncated === 1,
      source: f.source as ChangeSource,
      ...(f.diff_ref ? { diffRef: f.diff_ref } : {}),
    }
  }

  // ───────────────────────── tasks ─────────────────────────

  private taskRowToRecord(row: Record<string, unknown>): TaskRow {
    return {
      runId: row.run_id as string,
      taskId: row.task_id as string,
      revision: row.revision as number,
      graphVersion: row.graph_version as number,
      title: row.title as string,
      objective: row.objective as string,
      requirements: parseJson<string[]>(row.requirements_json as string, []),
      designRefs: parseJson<string[]>(row.design_refs_json as string, []),
      dependencies: parseJson<string[]>(row.dependencies_json as string, []),
      ownerAgentId: row.owner_agent_id as string,
      readPaths: parseJson<string[]>(row.read_paths_json as string, []),
      writePaths: parseJson<string[]>(row.write_paths_json as string, []),
      handoff: (row.handoff as string) ?? '',
      acceptanceNotes: (row.acceptance_notes as string) ?? '',
      priority: row.priority as number,
      status: row.status as TaskStatus,
      ...(row.node_id ? { nodeId: row.node_id as string } : {}),
      ...(row.frozen_by_message_id ? { frozenByMessageId: row.frozen_by_message_id as string } : {}),
      ...(row.acknowledged_at ? { acknowledgedAt: row.acknowledged_at as string } : {}),
      ...(row.completed_at ? { completedAt: row.completed_at as string } : {}),
      stallCount: row.stall_count as number,
    }
  }

  listTasks(runId: string): TaskRow[] {
    return this.all<Record<string, unknown>>('SELECT * FROM tasks WHERE run_id = ? ORDER BY id ASC', runId).map((r) => this.taskRowToRecord(r))
  }

  getTask(runId: string, taskId: string): TaskRow | null {
    const row = this.get<Record<string, unknown>>('SELECT * FROM tasks WHERE run_id = ? AND task_id = ?', runId, taskId)
    return row ? this.taskRowToRecord(row) : null
  }

  upsertTask(runId: string, task: TaskRow, opts: { preserveExisting?: boolean } = {}): TaskRow {
    const now = this.clock.nowIso()
    const existing = this.get<{ id: number }>('SELECT id FROM tasks WHERE run_id = ? AND task_id = ?', runId, task.taskId)
    if (existing) {
      if (opts.preserveExisting) return this.taskRowToRecord(this.get<Record<string, unknown>>('SELECT * FROM tasks WHERE run_id = ? AND task_id = ?', runId, task.taskId)!)
      this.run(
        `UPDATE tasks SET revision = ?, graph_version = ?, title = ?, objective = ?, requirements_json = ?, design_refs_json = ?, dependencies_json = ?, owner_agent_id = ?, read_paths_json = ?, write_paths_json = ?, handoff = ?, acceptance_notes = ?, priority = ?, status = ?, node_id = ?, updated_at = ? WHERE run_id = ? AND task_id = ?`,
        task.revision,
        task.graphVersion,
        task.title,
        task.objective,
        JSON.stringify(task.requirements),
        JSON.stringify(task.designRefs),
        JSON.stringify(task.dependencies),
        task.ownerAgentId,
        JSON.stringify(task.readPaths),
        JSON.stringify(task.writePaths),
        task.handoff,
        task.acceptanceNotes,
        task.priority,
        task.status,
        task.nodeId ?? null,
        now,
        runId,
        task.taskId,
      )
    } else {
      this.run(
        `INSERT INTO tasks (run_id, task_id, revision, graph_version, title, objective, requirements_json, design_refs_json, dependencies_json, owner_agent_id, read_paths_json, write_paths_json, handoff, acceptance_notes, priority, status, node_id, frozen_by_message_id, acknowledged_at, completed_at, stall_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        runId,
        task.taskId,
        task.revision,
        task.graphVersion,
        task.title,
        task.objective,
        JSON.stringify(task.requirements),
        JSON.stringify(task.designRefs),
        JSON.stringify(task.dependencies),
        task.ownerAgentId,
        JSON.stringify(task.readPaths),
        JSON.stringify(task.writePaths),
        task.handoff,
        task.acceptanceNotes,
        task.priority,
        task.status,
        task.nodeId ?? null,
        task.frozenByMessageId ?? null,
        task.acknowledgedAt ?? null,
        task.completedAt ?? null,
        task.stallCount,
        now,
        now,
      )
    }
    return this.getTask(runId, task.taskId)!
  }

  updateTask(
    runId: string,
    taskId: string,
    patch: Partial<{
      revision: number
      graphVersion: number
      title: string
      objective: string
      requirements: string[]
      designRefs: string[]
      dependencies: string[]
      ownerAgentId: string
      readPaths: string[]
      writePaths: string[]
      handoff: string
      acceptanceNotes: string
      priority: number
      status: TaskStatus
      nodeId: string | null
      frozenByMessageId: string | null
      acknowledgedAt: string | null
      completedAt: string | null
      stallCount: number
    }>,
  ): TaskRow | null {
    const sets: string[] = []
    const params: unknown[] = []
    const add = (col: string, value: unknown): void => {
      sets.push(`${col} = ?`)
      params.push(value)
    }
    if (patch.revision !== undefined) add('revision', patch.revision)
    if (patch.graphVersion !== undefined) add('graph_version', patch.graphVersion)
    if (patch.title !== undefined) add('title', patch.title)
    if (patch.objective !== undefined) add('objective', patch.objective)
    if (patch.requirements !== undefined) add('requirements_json', JSON.stringify(patch.requirements))
    if (patch.designRefs !== undefined) add('design_refs_json', JSON.stringify(patch.designRefs))
    if (patch.dependencies !== undefined) add('dependencies_json', JSON.stringify(patch.dependencies))
    if (patch.ownerAgentId !== undefined) add('owner_agent_id', patch.ownerAgentId)
    if (patch.readPaths !== undefined) add('read_paths_json', JSON.stringify(patch.readPaths))
    if (patch.writePaths !== undefined) add('write_paths_json', JSON.stringify(patch.writePaths))
    if (patch.handoff !== undefined) add('handoff', patch.handoff)
    if (patch.acceptanceNotes !== undefined) add('acceptance_notes', patch.acceptanceNotes)
    if (patch.priority !== undefined) add('priority', patch.priority)
    if (patch.status !== undefined) add('status', patch.status)
    if (patch.nodeId !== undefined) add('node_id', patch.nodeId)
    if (patch.frozenByMessageId !== undefined) add('frozen_by_message_id', patch.frozenByMessageId)
    if (patch.acknowledgedAt !== undefined) add('acknowledged_at', patch.acknowledgedAt)
    if (patch.completedAt !== undefined) add('completed_at', patch.completedAt)
    if (patch.stallCount !== undefined) add('stall_count', patch.stallCount)
    sets.push('updated_at = ?')
    params.push(this.clock.nowIso(), runId, taskId)
    this.run(`UPDATE tasks SET ${sets.join(', ')} WHERE run_id = ? AND task_id = ?`, ...params)
    return this.getTask(runId, taskId)
  }

  insertTaskRevision(runId: string, taskId: string, revision: number, spec: Record<string, unknown>, graphVersion: number): void {
    this.run(
      'INSERT OR IGNORE INTO task_revisions (run_id, task_id, revision, spec_json, graph_version, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      runId,
      taskId,
      revision,
      JSON.stringify(spec),
      graphVersion,
      this.clock.nowIso(),
    )
  }

  replaceDependencies(runId: string, tasks: Array<{ taskId: string; dependencies: string[] }>): void {
    this.run('DELETE FROM dependencies WHERE run_id = ?', runId)
    for (const t of tasks) {
      for (const dep of t.dependencies) {
        this.run('INSERT OR IGNORE INTO dependencies (run_id, task_id, depends_on) VALUES (?, ?, ?)', runId, t.taskId, dep)
      }
    }
  }

  // ───────────────────────── inbox ─────────────────────────

  nextInboxSeq(runId: string, recipient: string, sender: string): number {
    // 收件人序号按 (recipient, inbox_seq) 唯一；这里统一取运行内全局递增，保证双方视角按同一顺序可排序。
    const perRecipient = this.get<{ n: number | null }>('SELECT MAX(inbox_seq) AS n FROM inbox WHERE run_id = ? AND recipient = ?', runId, recipient)?.n ?? 0
    const global = this.get<{ n: number | null }>('SELECT MAX(inbox_seq) AS n FROM inbox WHERE run_id = ?', runId)?.n ?? 0
    return Math.max(perRecipient, global) + 1
  }

  deliverInbox(input: {
    runId: string
    messageId: string
    recipient: string
    sender: string
    taskId?: string
    taskRevision?: number
    kind: TaskMessageKind
    body: string
    replyTo?: string
    requiresReply: boolean
    refs?: string[]
    inboxSeq: number
  }): InboxRow {
    const now = this.clock.nowIso()
    this.run(
      `INSERT INTO inbox (run_id, message_id, recipient, sender, task_id, task_revision, kind, body, reply_to, requires_reply, refs_json, inbox_seq, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.runId,
      input.messageId,
      input.recipient,
      input.sender,
      input.taskId ?? null,
      input.taskRevision ?? null,
      input.kind,
      input.body,
      input.replyTo ?? null,
      input.requiresReply ? 1 : 0,
      JSON.stringify(input.refs ?? []),
      input.inboxSeq,
      now,
    )
    this.run(
      'INSERT OR IGNORE INTO receipts (run_id, message_id, recipient, created_at) VALUES (?, ?, ?, ?)',
      input.runId,
      input.messageId,
      input.recipient,
      now,
    )
    return this.getInboxMessage(input.runId, input.messageId)!
  }

  private inboxRowToRecord(row: Record<string, unknown>): InboxRow {
    return {
      runId: row.run_id as string,
      messageId: row.message_id as string,
      recipient: row.recipient as string,
      sender: row.sender as string,
      ...(row.task_id ? { taskId: row.task_id as string } : {}),
      ...(row.task_revision != null ? { taskRevision: row.task_revision as number } : {}),
      kind: row.kind as TaskMessageKind,
      body: row.body as string,
      ...(row.reply_to ? { replyTo: row.reply_to as string } : {}),
      requiresReply: row.requires_reply === 1,
      refs: parseJson<string[]>(row.refs_json as string, []),
      inboxSeq: row.inbox_seq as number,
      ...(row.read_at ? { readAt: row.read_at as string } : {}),
      ...(row.ack_at ? { ackAt: row.ack_at as string } : {}),
      createdAt: row.created_at as string,
    }
  }

  getInboxMessage(runId: string, messageId: string): InboxRow | null {
    const row = this.get<Record<string, unknown>>('SELECT * FROM inbox WHERE run_id = ? AND message_id = ?', runId, messageId)
    return row ? this.inboxRowToRecord(row) : null
  }

  listInbox(runId: string, recipient: string, opts: { includeRead?: boolean; taskId?: string } = {}): InboxRow[] {
    const where = ['run_id = ?', 'recipient = ?']
    const params: unknown[] = [runId, recipient]
    if (!opts.includeRead) where.push('read_at IS NULL')
    if (opts.taskId) {
      where.push('task_id = ?')
      params.push(opts.taskId)
    }
    return this.all<Record<string, unknown>>(`SELECT * FROM inbox WHERE ${where.join(' AND ')} ORDER BY inbox_seq ASC`, ...params).map((r) =>
      this.inboxRowToRecord(r),
    )
  }

  listInboxAll(runId: string, opts: { recipient?: string; taskId?: string } = {}): InboxRow[] {
    const where = ['run_id = ?']
    const params: unknown[] = [runId]
    if (opts.recipient) {
      where.push('recipient = ?')
      params.push(opts.recipient)
    }
    if (opts.taskId) {
      where.push('task_id = ?')
      params.push(opts.taskId)
    }
    return this.all<Record<string, unknown>>(`SELECT * FROM inbox WHERE ${where.join(' AND ')} ORDER BY id ASC`, ...params).map((r) =>
      this.inboxRowToRecord(r),
    )
  }

  markInboxRead(runId: string, recipient: string, messageIds?: string[]): void {
    const now = this.clock.nowIso()
    if (messageIds && messageIds.length > 0) {
      for (const id of messageIds) {
        this.run('UPDATE inbox SET read_at = COALESCE(read_at, ?) WHERE run_id = ? AND message_id = ? AND recipient = ?', now, runId, id, recipient)
      }
    } else {
      this.run('UPDATE inbox SET read_at = COALESCE(read_at, ?) WHERE run_id = ? AND recipient = ?', now, runId, recipient)
    }
  }

  markInboxAck(runId: string, messageId: string, recipient: string): void {
    const now = this.clock.nowIso()
    this.run('UPDATE inbox SET ack_at = ?, read_at = COALESCE(read_at, ?) WHERE run_id = ? AND message_id = ? AND recipient = ?', now, now, runId, messageId, recipient)
    this.run('UPDATE receipts SET ack_at = ?, read_at = COALESCE(read_at, ?) WHERE run_id = ? AND message_id = ? AND recipient = ?', now, now, runId, messageId, recipient)
  }

  // ───────────────────────── tool calls ─────────────────────────

  insertToolCall(input: {
    id: string
    runId: string
    sessionId: string
    agentId: string
    callId: string
    name: string
    argumentsJson: string
    argumentsPreview: string
    status: string
    messageId?: string
    nodeId?: string
    attemptId?: string
    taskId?: string
    requestedSeq: number
    createdAt?: string
  }): void {
    this.run(
      `INSERT OR REPLACE INTO tool_calls (id, run_id, session_id, agent_id, call_id, name, arguments_json, arguments_preview, status, message_id, node_id, attempt_id, task_id, requested_seq, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.id,
      input.runId,
      input.sessionId,
      input.agentId,
      input.callId,
      input.name,
      input.argumentsJson,
      input.argumentsPreview,
      input.status,
      input.messageId ?? null,
      input.nodeId ?? null,
      input.attemptId ?? null,
      input.taskId ?? null,
      input.requestedSeq,
      input.createdAt ?? this.clock.nowIso(),
    )
  }

  linkToolCall(runId: string, sessionId: string, callId: string, patch: { interactionId?: string; approvalId?: string; commandId?: string; status?: string }): void {
    const sets: string[] = []
    const params: unknown[] = []
    if (patch.interactionId !== undefined) {
      sets.push('interaction_id = ?')
      params.push(patch.interactionId)
    }
    if (patch.approvalId !== undefined) {
      sets.push('approval_id = ?')
      params.push(patch.approvalId)
    }
    if (patch.commandId !== undefined) {
      sets.push('command_id = ?')
      params.push(patch.commandId)
    }
    if (patch.status !== undefined) {
      sets.push('status = ?')
      params.push(patch.status)
    }
    if (sets.length === 0) return
    params.push(runId, sessionId, callId)
    this.run(`UPDATE tool_calls SET ${sets.join(', ')} WHERE run_id = ? AND session_id = ? AND call_id = ?`, ...params)
  }

  getToolCallByInteraction(runId: string, interactionId: string): ToolCallRow | null {
    const row = this.get<Record<string, unknown>>('SELECT * FROM tool_calls WHERE run_id = ? AND interaction_id = ? ORDER BY id DESC LIMIT 1', runId, interactionId)
    return row ? this.toolCallRowToRecord(row) : null
  }

  getToolCallByApproval(runId: string, approvalId: string): ToolCallRow | null {
    const row = this.get<Record<string, unknown>>('SELECT * FROM tool_calls WHERE run_id = ? AND approval_id = ? ORDER BY id DESC LIMIT 1', runId, approvalId)
    return row ? this.toolCallRowToRecord(row) : null
  }

  finishToolCall(
    runId: string,
    sessionId: string,
    callId: string,
    patch: {
      status: string
      resultPreview?: string
      resultJson?: string
      errorCode?: string
      errorMessage?: string
      finishedSeq?: number
    },
  ): void {
    this.run(
      'UPDATE tool_calls SET status = ?, result_preview = ?, result_json = ?, error_code = ?, error_message = ?, finished_seq = ?, finished_at = ? WHERE run_id = ? AND session_id = ? AND call_id = ?',
      patch.status,
      patch.resultPreview ?? null,
      patch.resultJson ?? null,
      patch.errorCode ?? null,
      patch.errorMessage ?? null,
      patch.finishedSeq ?? null,
      this.clock.nowIso(),
      runId,
      sessionId,
      callId,
    )
  }

  getToolCall(runId: string, sessionId: string, callId: string): ToolCallRow | null {
    const row = this.get<Record<string, unknown>>('SELECT * FROM tool_calls WHERE run_id = ? AND session_id = ? AND call_id = ?', runId, sessionId, callId)
    return row ? this.toolCallRowToRecord(row) : null
  }

  private toolCallRowToRecord(row: Record<string, unknown>): ToolCallRow {
    return {
      id: row.id as string,
      runId: row.run_id as string,
      sessionId: row.session_id as string,
      agentId: row.agent_id as string,
      callId: row.call_id as string,
      name: row.name as string,
      argumentsJson: row.arguments_json as string,
      argumentsPreview: row.arguments_preview as string,
      status: row.status as string,
      ...(row.result_preview ? { resultPreview: row.result_preview as string } : {}),
      ...(row.result_json ? { resultJson: row.result_json as string } : {}),
      ...(row.error_code ? { errorCode: row.error_code as string } : {}),
      ...(row.error_message ? { errorMessage: row.error_message as string } : {}),
      ...(row.message_id ? { messageId: row.message_id as string } : {}),
      ...(row.interaction_id ? { interactionId: row.interaction_id as string } : {}),
      ...(row.approval_id ? { approvalId: row.approval_id as string } : {}),
      ...(row.command_id ? { commandId: row.command_id as string } : {}),
      ...(row.node_id ? { nodeId: row.node_id as string } : {}),
      ...(row.attempt_id ? { attemptId: row.attempt_id as string } : {}),
      ...(row.task_id ? { taskId: row.task_id as string } : {}),
      requestedSeq: row.requested_seq as number,
      finishedSeq: (row.finished_seq as number | null) ?? null,
      createdAt: row.created_at as string,
      ...(row.finished_at ? { finishedAt: row.finished_at as string } : {}),
    }
  }

  listToolCallsByNode(runId: string, nodeId: string, atSeq?: number): ToolCallRow[] {
    const rows = atSeq != null
      ? this.all<Record<string, unknown>>('SELECT * FROM tool_calls WHERE run_id = ? AND node_id = ? AND requested_seq <= ? ORDER BY requested_seq ASC, created_at ASC', runId, nodeId, atSeq)
      : this.all<Record<string, unknown>>('SELECT * FROM tool_calls WHERE run_id = ? AND node_id = ? ORDER BY requested_seq ASC, created_at ASC', runId, nodeId)
    return rows.map((r) => this.toolCallRowToRecord(r))
  }

  listToolCallsByRun(runId: string): ToolCallRow[] {
    return this.all<Record<string, unknown>>('SELECT * FROM tool_calls WHERE run_id = ? ORDER BY requested_seq ASC, created_at ASC', runId).map((r) =>
      this.toolCallRowToRecord(r),
    )
  }

  // ───────────────────────── approvals / commands ─────────────────────────

  nextApprovalNo(): number {
    const rows = this.all<{ approval_id: string }>('SELECT approval_id FROM approvals')
    let max = 0
    for (const r of rows) {
      const m = /^AP-(\d+)$/.exec(r.approval_id)
      if (m) max = Math.max(max, Number(m[1]))
    }
    return max + 1
  }

  insertApproval(input: {
    id: string
    runId?: string
    workspaceId?: string
    approvalId: string
    kind: ApprovalKind
    agentId?: string
    taskId?: string
    taskRevision?: number
    command: string
    cwd: string
    purpose: string
    timeoutSec: number
    fingerprint: string
    state?: ApprovalState
    auto?: boolean
  }): ApprovalRow {
    const now = this.clock.nowIso()
    this.run(
      `INSERT INTO approvals (id, run_id, workspace_id, approval_id, kind, agent_id, task_id, task_revision, command, cwd, purpose, timeout_sec, fingerprint, state, auto, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.id,
      input.runId ?? null,
      input.workspaceId ?? null,
      input.approvalId,
      input.kind,
      input.agentId ?? null,
      input.taskId ?? null,
      input.taskRevision ?? null,
      input.command,
      input.cwd,
      input.purpose,
      input.timeoutSec,
      input.fingerprint,
      input.state ?? 'pending',
      input.auto ? 1 : 0,
      now,
    )
    return this.getApproval(input.approvalId)!
  }

  private approvalRowToRecord(row: Record<string, unknown>): ApprovalRow {
    return {
      approvalId: row.approval_id as string,
      ...(row.run_id ? { runId: row.run_id as string } : {}),
      ...(row.workspace_id ? { workspaceId: row.workspace_id as string } : {}),
      kind: row.kind as ApprovalKind,
      ...(row.agent_id ? { agentId: row.agent_id as string } : {}),
      ...(row.task_id ? { taskId: row.task_id as string } : {}),
      ...(row.task_revision != null ? { taskRevision: row.task_revision as number } : {}),
      command: row.command as string,
      cwd: row.cwd as string,
      purpose: row.purpose as string,
      timeoutSec: row.timeout_sec as number,
      fingerprint: row.fingerprint as string,
      state: row.state as ApprovalState,
      ...(row.decision ? { decision: row.decision as ApprovalRow['decision'] } : {}),
      auto: row.auto === 1,
      ...(row.reason ? { reason: row.reason as string } : {}),
      ...(row.command_id ? { commandId: row.command_id as string } : {}),
      createdAt: row.created_at as string,
      ...(row.resolved_at ? { resolvedAt: row.resolved_at as string } : {}),
    }
  }

  getApproval(approvalId: string): ApprovalRow | null {
    const row = this.get<Record<string, unknown>>('SELECT * FROM approvals WHERE approval_id = ?', approvalId)
    return row ? this.approvalRowToRecord(row) : null
  }

  listApprovals(opts: { runId?: string; state?: ApprovalState; workspaceId?: string } = {}): ApprovalRow[] {
    const where: string[] = ['1=1']
    const params: unknown[] = []
    if (opts.runId) {
      where.push('run_id = ?')
      params.push(opts.runId)
    }
    if (opts.state) {
      where.push('state = ?')
      params.push(opts.state)
    }
    if (opts.workspaceId) {
      where.push('workspace_id = ?')
      params.push(opts.workspaceId)
    }
    return this.all<Record<string, unknown>>(`SELECT * FROM approvals WHERE ${where.join(' AND ')} ORDER BY id ASC`, ...params).map((r) =>
      this.approvalRowToRecord(r),
    )
  }

  updateApproval(
    approvalId: string,
    patch: Partial<{
      state: ApprovalState
      /** 传 null 清空为 SQL NULL；undefined 表示不修改该字段。 */
      decision: 'once' | 'deny' | 'all_for_run' | 'auto' | null
      auto: boolean
      /** 传 null 清空为 SQL NULL；undefined 表示不修改该字段。 */
      reason: string | null
      /** 传 null 清空为 SQL NULL；undefined 表示不修改该字段。 */
      commandId: string | null
      /** 传 null 清空为 SQL NULL；undefined 表示不修改该字段。 */
      resolvedAt: string | null
    }>,
  ): ApprovalRow | null {
    const sets: string[] = []
    const params: unknown[] = []
    if (patch.state !== undefined) {
      sets.push('state = ?')
      params.push(patch.state)
    }
    if (patch.decision !== undefined) {
      sets.push('decision = ?')
      params.push(patch.decision ?? null)
    }
    if (patch.auto !== undefined) {
      sets.push('auto = ?')
      params.push(patch.auto ? 1 : 0)
    }
    if (patch.reason !== undefined) {
      sets.push('reason = ?')
      params.push(patch.reason ?? null)
    }
    if (patch.commandId !== undefined) {
      sets.push('command_id = ?')
      params.push(patch.commandId ?? null)
    }
    if (patch.resolvedAt !== undefined) {
      sets.push('resolved_at = ?')
      params.push(patch.resolvedAt ?? null)
    }
    if (sets.length === 0) return this.getApproval(approvalId)
    params.push(approvalId)
    this.run(`UPDATE approvals SET ${sets.join(', ')} WHERE approval_id = ?`, ...params)
    return this.getApproval(approvalId)
  }

  nextCommandNo(): number {
    const rows = this.all<{ command_id: string }>('SELECT command_id FROM commands')
    let max = 0
    for (const r of rows) {
      const m = /^CMD-(\d+)$/.exec(r.command_id)
      if (m) max = Math.max(max, Number(m[1]))
    }
    return max + 1
  }

  insertCommand(input: {
    id: string
    runId?: string
    commandId: string
    approvalId: string
    agentId?: string
    taskId?: string
    taskRevision?: number
    command: string
    cwd: string
    state?: string
    createdAt?: string
  }): void {
    this.run(
      `INSERT INTO commands (id, run_id, command_id, approval_id, agent_id, task_id, task_revision, command, cwd, state, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.id,
      input.runId ?? null,
      input.commandId,
      input.approvalId,
      input.agentId ?? null,
      input.taskId ?? null,
      input.taskRevision ?? null,
      input.command,
      input.cwd,
      input.state ?? 'pending',
      input.createdAt ?? this.clock.nowIso(),
    )
  }

  private commandRowToRecord(row: Record<string, unknown>): CommandRow {
    return {
      ...(row.run_id ? { runId: row.run_id as string } : {}),
      commandId: row.command_id as string,
      approvalId: row.approval_id as string,
      ...(row.agent_id ? { agentId: row.agent_id as string } : {}),
      ...(row.task_id ? { taskId: row.task_id as string } : {}),
      ...(row.task_revision != null ? { taskRevision: row.task_revision as number } : {}),
      command: row.command as string,
      cwd: row.cwd as string,
      state: row.state as string,
      ...(row.pid != null ? { pid: row.pid as number } : {}),
      ...(row.exit_code != null ? { exitCode: row.exit_code as number | null } : {}),
      ...(row.signal != null ? { signal: row.signal as string | null } : {}),
      ...(row.output_ref ? { outputRef: row.output_ref as string } : {}),
      ...(row.output_preview ? { outputPreview: row.output_preview as string } : {}),
      outputTruncated: row.output_truncated === 1,
      ...(row.duration_ms != null ? { durationMs: row.duration_ms as number } : {}),
      ...(row.started_at ? { startedAt: row.started_at as string } : {}),
      ...(row.ended_at ? { endedAt: row.ended_at as string } : {}),
      createdAt: row.created_at as string,
    }
  }

  getCommand(commandId: string): CommandRow | null {
    const row = this.get<Record<string, unknown>>('SELECT * FROM commands WHERE command_id = ?', commandId)
    return row ? this.commandRowToRecord(row) : null
  }

  listCommands(runId?: string): CommandRow[] {
    const rows = runId
      ? this.all<Record<string, unknown>>('SELECT * FROM commands WHERE run_id = ? ORDER BY id ASC', runId)
      : this.all<Record<string, unknown>>('SELECT * FROM commands ORDER BY id ASC')
    return rows.map((r) => this.commandRowToRecord(r))
  }

  updateCommand(
    commandId: string,
    patch: Partial<{
      state: string
      pid: number | null
      exitCode: number | null
      signal: string | null
      outputRef: string | null
      outputPreview: string | null
      outputTruncated: boolean
      durationMs: number | null
      startedAt: string | null
      endedAt: string | null
    }>,
  ): CommandRow | null {
    const sets: string[] = []
    const params: unknown[] = []
    const add = (col: string, value: unknown): void => {
      sets.push(`${col} = ?`)
      params.push(value)
    }
    if (patch.state !== undefined) add('state', patch.state)
    if (patch.pid !== undefined) add('pid', patch.pid)
    if (patch.exitCode !== undefined) add('exit_code', patch.exitCode)
    if (patch.signal !== undefined) add('signal', patch.signal)
    if (patch.outputRef !== undefined) add('output_ref', patch.outputRef)
    if (patch.outputPreview !== undefined) add('output_preview', patch.outputPreview)
    if (patch.outputTruncated !== undefined) add('output_truncated', patch.outputTruncated ? 1 : 0)
    if (patch.durationMs !== undefined) add('duration_ms', patch.durationMs)
    if (patch.startedAt !== undefined) add('started_at', patch.startedAt)
    if (patch.endedAt !== undefined) add('ended_at', patch.endedAt)
    if (sets.length === 0) return this.getCommand(commandId)
    params.push(commandId)
    this.run(`UPDATE commands SET ${sets.join(', ')} WHERE command_id = ?`, ...params)
    return this.getCommand(commandId)
  }

  // ───────────────────────── epochs / leases / read credentials ─────────────────────────

  getEpoch(runId: string): number {
    return this.get<{ epoch: number }>('SELECT epoch FROM workspace_epochs WHERE run_id = ?', runId)?.epoch ?? 0
  }

  bumpEpoch(runId: string): number {
    const next = this.getEpoch(runId) + 1
    this.run(
      'INSERT INTO workspace_epochs (run_id, epoch, updated_at) VALUES (?, ?, ?) ON CONFLICT(run_id) DO UPDATE SET epoch = excluded.epoch, updated_at = excluded.updated_at',
      runId,
      next,
      this.clock.nowIso(),
    )
    return next
  }

  insertLease(input: { runId: string; taskId: string; taskRevision: number; kind: 'read' | 'write'; paths: string[]; epoch: number }): void {
    this.run(
      "INSERT INTO leases (run_id, task_id, task_revision, kind, paths_json, state, epoch, created_at) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)",
      input.runId,
      input.taskId,
      input.taskRevision,
      input.kind,
      JSON.stringify(input.paths),
      input.epoch,
      this.clock.nowIso(),
    )
  }

  listActiveLeases(runId: string): Array<{ taskId: string; taskRevision: number; kind: 'read' | 'write'; paths: string[]; epoch: number }> {
    return this.all<{ task_id: string; task_revision: number; kind: string; paths_json: string; epoch: number }>(
      "SELECT * FROM leases WHERE run_id = ? AND state = 'active' ORDER BY id ASC",
      runId,
    ).map((r) => ({
      taskId: r.task_id,
      taskRevision: r.task_revision,
      kind: r.kind as 'read' | 'write',
      paths: parseJson<string[]>(r.paths_json, []),
      epoch: r.epoch,
    }))
  }

  releaseLeases(runId: string, taskId?: string): void {
    const now = this.clock.nowIso()
    if (taskId) {
      this.run("UPDATE leases SET state = 'released', released_at = ? WHERE run_id = ? AND task_id = ? AND state = 'active'", now, runId, taskId)
    } else {
      this.run("UPDATE leases SET state = 'released', released_at = ? WHERE run_id = ? AND state = 'active'", now, runId)
    }
  }

  insertReadCredential(input: { runId: string; agentId: string; taskId?: string; relativePath: string; realPath: string; hash: string; epoch: number }): void {
    this.run(
      'INSERT INTO read_credentials (run_id, agent_id, task_id, relative_path, real_path, hash, epoch, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      input.runId,
      input.agentId,
      input.taskId ?? null,
      input.relativePath,
      input.realPath,
      input.hash,
      input.epoch,
      this.clock.nowIso(),
    )
  }

  getLatestReadCredential(runId: string, agentId: string, relativePath: string): { hash: string; realPath: string; epoch: number; taskId?: string } | null {
    const row = this.get<{ hash: string; real_path: string; epoch: number; task_id: string | null }>(
      'SELECT hash, real_path, epoch, task_id FROM read_credentials WHERE run_id = ? AND agent_id = ? AND relative_path = ? ORDER BY id DESC LIMIT 1',
      runId,
      agentId,
      relativePath,
    )
    if (!row) return null
    return { hash: row.hash, realPath: row.real_path, epoch: row.epoch, ...(row.task_id ? { taskId: row.task_id } : {}) }
  }

  invalidateReadCredentials(runId: string): void {
    this.run('DELETE FROM read_credentials WHERE run_id = ?', runId)
  }

  recordWrite(runId: string, relativePath: string, source: 'agent' | 'command' | 'external' | 'unconfirmed', taskId?: string): void {
    this.run(
      'INSERT INTO write_log (run_id, relative_path, source, task_id, created_at) VALUES (?, ?, ?, ?, ?)',
      runId,
      relativePath,
      source,
      taskId ?? null,
      this.clock.nowIso(),
    )
  }

  listWrites(runId: string): Array<{ relativePath: string; source: 'agent' | 'command' | 'external' | 'unconfirmed'; taskId?: string; createdAt: string }> {
    return this.all<{ relative_path: string; source: string; task_id: string | null; created_at: string }>(
      'SELECT * FROM write_log WHERE run_id = ? ORDER BY id ASC',
      runId,
    ).map((r) => ({
      relativePath: r.relative_path,
      source: r.source as 'agent' | 'command' | 'external' | 'unconfirmed',
      ...(r.task_id ? { taskId: r.task_id } : {}),
      createdAt: r.created_at,
    }))
  }

  /** 某运行中仍处于待领取/执行中的 outbox 数量（可排除当前正在处理的行）。 */
  countActiveOutbox(runId: string, excludeId?: number): number {
    const row = excludeId != null
      ? this.get<{ n: number }>("SELECT COUNT(*) AS n FROM outbox WHERE run_id = ? AND state IN ('pending','claimed') AND id != ?", runId, excludeId)
      : this.get<{ n: number }>("SELECT COUNT(*) AS n FROM outbox WHERE run_id = ? AND state IN ('pending','claimed')", runId)
    return row?.n ?? 0
  }

  listOutboxByKind(runId: string, kind: string, states: Array<'pending' | 'claimed' | 'done' | 'failed' | 'cancelled'> = ['pending', 'claimed']): Array<{ id: number; operationId: string; kind: string; state: string; payload: Record<string, unknown> }> {
    return this.listOutbox(runId).filter((o) => o.kind === kind && states.includes(o.state as never))
  }

  hasApprovalPendingForRun(runId: string): boolean {
    return this.listApprovals({ runId, state: 'pending' }).length > 0
  }

  getApprovalsByState(runId: string, state: ApprovalState): ApprovalRow[] {
    return this.listApprovals({ runId, state })
  }

  updateTaskRevisionAndStatus(runId: string, taskId: string, patch: Parameters<Store['updateTask']>[2]): TaskRow | null {
    return this.updateTask(runId, taskId, patch)
  }

  insertRunStatusIntervalCheck(): void {
    // 占位：状态区间由 server 在状态转换事务内维护
  }

  // ───────────────────────── templates / providers / models / settings ─────────────────────────

  private seedDefaults(): void {
    this.tx(() => {
      const now = this.clock.nowIso()
      this.run(
        `INSERT OR IGNORE INTO providers (provider_id, name, base_url, protocol, credential_ref, timeout_sec, enabled, created_at, updated_at)
         VALUES ('deepseek', 'DeepSeek', 'https://api.deepseek.com', 'chat_completions', 'env:DEEPSEEK_API_KEY', 120, 1, ?, ?)`,
        now,
        now,
      )
      // model.id 与初始模型在同一事务写入。重启时保留用户主动删除的结果。
      if (this.getSetting('model.id') === undefined) {
        for (const model of [
          { id: 'deepseek-flash', window: 1_000_000, maxOutput: 65_536, thinking: 1 },
          { id: 'deepseek-chat', window: 128_000, maxOutput: 8_192, thinking: 0 },
        ]) {
          this.run(
            `INSERT OR IGNORE INTO models (model_id, provider_id, window, max_output, thinking, effort, tools, images, cache_usage, created_at, updated_at)
             VALUES (?, 'deepseek', ?, ?, ?, 'high', 1, 0, 1, ?, ?)`,
            model.id, model.window, model.maxOutput, model.thinking, now, now,
          )
        }
      }
      const defaults: Record<string, unknown> = {
        'workflow.activeLimit': 1,
        'workflow.workspaceMode': 'shared',
        'discussion.maxRounds': DEFAULT_MAX_ROUNDS,
        'run.limits': DEFAULT_RUN_LIMITS,
        'discussion.allowInterruption': false,
        'scheduler.maxWorkers': 3,
        'scheduler.replyReminderSec': 90,
        'shell.policy': 'ask',
        'shell.terminal': 'auto',
        'shell.timeoutSec': 120,
        'model.provider': 'deepseek',
        'model.protocol': 'chat_completions',
        'model.id': 'deepseek-flash',
        'model.effort': 'high',
        'context.triggerRatio': 0.8,
        'context.retainRatio': 0.16,
        'logging.level': 'info',
        'logging.retentionDays': 14,
        'history.retention': 'permanent',
        'history.pageSize': 20,
        'history.timelinePageSize': 50,
        'history.checkpointInterval': 200,
        'history.diffMaxBytes': 2097152,
        'ui.autoFollow': true,
      }
      for (const [key, value] of Object.entries(defaults)) {
        this.run('INSERT OR IGNORE INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)', key, JSON.stringify(value), now)
      }
    })
  }

  getProvider(providerId: string): {
    providerId: string
    name: string
    baseUrl: string
    protocol: 'chat_completions' | 'responses'
    credentialRef: string
    timeoutSec: number
    enabled: boolean
  } | null {
    const row = this.get<{
      provider_id: string
      name: string
      base_url: string
      protocol: 'chat_completions' | 'responses'
      credential_ref: string
      timeout_sec: number
      enabled: number
    }>('SELECT * FROM providers WHERE provider_id = ?', providerId)
    if (!row) return null
    return {
      providerId: row.provider_id,
      name: row.name,
      baseUrl: row.base_url,
      protocol: row.protocol,
      credentialRef: row.credential_ref,
      timeoutSec: row.timeout_sec,
      enabled: row.enabled === 1,
    }
  }

  listProviders(): NonNullable<ReturnType<Store['getProvider']>>[] {
    return this.all<{ provider_id: string }>('SELECT provider_id FROM providers ORDER BY created_at ASC').map((r) => this.getProvider(r.provider_id)!)
  }

  upsertProvider(input: {
    providerId: string
    name: string
    baseUrl: string
    protocol: 'chat_completions' | 'responses'
    credentialRef: string
    timeoutSec?: number
    enabled?: boolean
  }): void {
    const now = this.clock.nowIso()
    this.run(
      `INSERT INTO providers (provider_id, name, base_url, protocol, credential_ref, timeout_sec, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(provider_id) DO UPDATE SET name = excluded.name, base_url = excluded.base_url, protocol = excluded.protocol, credential_ref = excluded.credential_ref, timeout_sec = excluded.timeout_sec, enabled = excluded.enabled, updated_at = excluded.updated_at`,
      input.providerId,
      input.name,
      input.baseUrl,
      input.protocol,
      input.credentialRef,
      input.timeoutSec ?? 120,
      input.enabled === false ? 0 : 1,
      now,
      now,
    )
  }

  getModel(modelId: string): {
    modelId: string
    providerId: string
    window: number
    maxOutput: number
    thinking: boolean
    effort: 'low' | 'medium' | 'high' | 'max'
    tools: boolean
    images: boolean
    cacheUsage: boolean
  } | null {
    const row = this.get<{
      model_id: string
      provider_id: string
      window: number
      max_output: number
      thinking: number
      effort: 'low' | 'medium' | 'high' | 'max'
      tools: number
      images: number
      cache_usage: number
    }>('SELECT * FROM models WHERE model_id = ?', modelId)
    if (!row) return null
    return {
      modelId: row.model_id,
      providerId: row.provider_id,
      window: row.window,
      maxOutput: row.max_output,
      thinking: row.thinking === 1,
      effort: row.effort,
      tools: row.tools === 1,
      images: row.images === 1,
      cacheUsage: row.cache_usage === 1,
    }
  }

  listModels(): NonNullable<ReturnType<Store['getModel']>>[] {
    return this.all<{ model_id: string }>('SELECT model_id FROM models ORDER BY created_at ASC').map((r) => this.getModel(r.model_id)!)
  }

  upsertModel(input: {
    modelId: string
    providerId: string
    window: number
    maxOutput: number
    thinking: boolean
    effort: 'low' | 'medium' | 'high' | 'max'
    tools: boolean
    images: boolean
    cacheUsage: boolean
  }): void {
    const now = this.clock.nowIso()
    this.run(
      `INSERT INTO models (model_id, provider_id, window, max_output, thinking, effort, tools, images, cache_usage, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(model_id) DO UPDATE SET provider_id = excluded.provider_id, window = excluded.window, max_output = excluded.max_output, thinking = excluded.thinking, effort = excluded.effort, tools = excluded.tools, images = excluded.images, cache_usage = excluded.cache_usage, updated_at = excluded.updated_at`,
      input.modelId,
      input.providerId,
      input.window,
      input.maxOutput,
      input.thinking ? 1 : 0,
      input.effort,
      input.tools ? 1 : 0,
      input.images ? 1 : 0,
      input.cacheUsage ? 1 : 0,
      now,
      now,
    )
  }

  deleteModel(modelId: string): void {
    this.run('DELETE FROM models WHERE model_id = ?', modelId)
  }

  getSetting<T = unknown>(key: string): T | undefined {
    const row = this.get<{ value_json: string }>('SELECT value_json FROM settings WHERE key = ?', key)
    return row ? parseJson<T>(row.value_json, undefined as T) : undefined
  }

  setSetting(key: string, value: unknown): void {
    this.run(
      'INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at',
      key,
      JSON.stringify(value),
      this.clock.nowIso(),
    )
  }

  listSettings(): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    for (const row of this.all<{ key: string; value_json: string }>('SELECT * FROM settings ORDER BY key ASC')) {
      out[row.key] = parseJson(row.value_json, null)
    }
    return out
  }

  listUserTemplates(): Array<{
    templateId: string
    revision: number
    name: string
    responsibility: string
    focus: string[]
    prompt?: string
    modelRef?: ModelRef
    origin: 'user'
  }> {
    const rows = this.all<{
      template_id: string
      revision: number
      name: string
      responsibility: string
      focus_json: string
      prompt: string | null
      model_ref_json: string | null
      origin: string
    }>('SELECT * FROM templates ORDER BY id ASC')
    const latest = new Map<string, (typeof rows)[number]>()
    for (const r of rows) {
      const prev = latest.get(r.template_id)
      if (!prev || r.revision > prev.revision) latest.set(r.template_id, r)
    }
    return [...latest.values()].map((r) => ({
      templateId: r.template_id,
      revision: r.revision,
      name: r.name,
      responsibility: r.responsibility,
      focus: parseJson<string[]>(r.focus_json, []),
      ...(r.prompt ? { prompt: r.prompt } : {}),
      ...(r.model_ref_json ? { modelRef: parseJson<ModelRef>(r.model_ref_json, { providerId: '', modelId: '' }) } : {}),
      origin: 'user' as const,
    }))
  }

  createUserTemplate(input: {
    templateId: string
    revision: number
    name: string
    responsibility: string
    focus: string[]
    prompt?: string
    modelRef?: ModelRef
  }): void {
    const now = this.clock.nowIso()
    this.run(
      `INSERT INTO templates (template_id, revision, name, responsibility, focus_json, prompt, model_ref_json, origin, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'user', ?, ?)`,
      input.templateId,
      input.revision,
      input.name,
      input.responsibility,
      JSON.stringify(input.focus),
      input.prompt ?? null,
      input.modelRef ? JSON.stringify(input.modelRef) : null,
      now,
      now,
    )
  }

  deleteUserTemplate(templateId: string): void {
    this.run('DELETE FROM templates WHERE template_id = ?', templateId)
  }
}

export function openStore(options: StoreOptions): Store {
  return new Store(options)
}

export { schema }
export { MIGRATIONS }
