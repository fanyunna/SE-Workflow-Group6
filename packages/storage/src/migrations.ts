import type Database from 'better-sqlite3'

/**
 * SQLite 迁移。每个版本只增不改；迁移前由 openStore 做一致备份，失败回滚并保持只读。
 * 逻辑表目录与 docs/reference/generated/persistence.md 由这些 SQL 解析生成。
 */

export interface Migration {
  version: number
  name: string
  sql: string
}

const RUN_STATUS_CHECK = `CHECK (status IN ('active','waiting','pausing','paused','recovering','cancelling','completed','cancelled','failed'))`
const PHASE_CHECK = `CHECK (phase IN ('preflight','clarify','propose','choose','roster','open_topic','speak','summarize_round','decide','next_topic','requirements','review_req','resolve_req','design','plan','execute','summarize_execution','review_code','resolve_code','deliver'))`

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial schema',
    sql: `
CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  real_root TEXT NOT NULL UNIQUE,
  identity TEXT NOT NULL,
  git_state TEXT NOT NULL CHECK (git_state IN ('ready','not_repo','missing')),
  head TEXT,
  dirty INTEGER NOT NULL DEFAULT 0,
  unbound_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  title TEXT NOT NULL,
  workspace_label TEXT NOT NULL,
  idea TEXT NOT NULL,
  status TEXT NOT NULL ${RUN_STATUS_CHECK},
  phase TEXT NOT NULL ${PHASE_CHECK},
  config_json TEXT NOT NULL,
  model_ref_json TEXT NOT NULL,
  max_rounds INTEGER NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  slot INTEGER NOT NULL DEFAULT 1 CHECK (slot = 1),
  version INTEGER NOT NULL DEFAULT 1,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  stop_reason TEXT,
  final_seq INTEGER,
  last_change_set_id TEXT,
  active_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX runs_active_slot ON runs(slot) WHERE status IN ('active','waiting','pausing','paused','recovering','cancelling');
CREATE INDEX runs_recent ON runs(started_at DESC, id DESC);
CREATE INDEX runs_by_workspace ON runs(workspace_id, started_at DESC, id DESC);
CREATE INDEX runs_by_status ON runs(status, started_at DESC, id DESC);

CREATE TABLE run_status_intervals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  status TEXT NOT NULL,
  start_seq INTEGER NOT NULL,
  end_seq INTEGER,
  start_at TEXT NOT NULL,
  end_at TEXT
);
CREATE INDEX run_intervals_open ON run_status_intervals(run_id, end_at);

CREATE TABLE nodes (
  run_id TEXT NOT NULL REFERENCES runs(id),
  node_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  parent_id TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  current_attempt_id TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  agent_id TEXT,
  role TEXT,
  task_id TEXT,
  topic_id TEXT,
  thread_id TEXT,
  cycle_no INTEGER,
  round_no INTEGER,
  summary TEXT,
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (run_id, node_id)
);

CREATE TABLE attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  node_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  attempt_no INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  agent_id TEXT,
  role TEXT,
  summary TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  UNIQUE (run_id, attempt_id)
);
CREATE INDEX attempts_node ON attempts(run_id, node_id, attempt_no);

CREATE TABLE events (
  run_id TEXT NOT NULL REFERENCES runs(id),
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  payload_json TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  node_id TEXT,
  attempt_id TEXT,
  agent_id TEXT,
  operation_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (run_id, seq)
);
CREATE INDEX timeline_node ON events(run_id, node_id, seq);
CREATE INDEX timeline_kind ON events(run_id, kind, seq);

CREATE TABLE outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  operation_id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','claimed','done','failed','cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at TEXT NOT NULL,
  claimed_at TEXT,
  finished_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX outbox_pending ON outbox(state, available_at, id);

CREATE TABLE idempotency (
  scope TEXT NOT NULL,
  key TEXT NOT NULL,
  body_hash TEXT NOT NULL,
  status INTEGER NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (scope, key)
);

CREATE TABLE templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  template_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  name TEXT NOT NULL,
  responsibility TEXT NOT NULL,
  focus_json TEXT NOT NULL DEFAULT '[]',
  prompt TEXT,
  model_ref_json TEXT,
  origin TEXT NOT NULL CHECK (origin IN ('builtin','user')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (template_id, revision)
);

CREATE TABLE agents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  agent_id TEXT NOT NULL,
  role TEXT NOT NULL,
  name TEXT NOT NULL,
  session_id TEXT NOT NULL,
  template_id TEXT,
  template_revision INTEGER,
  responsibility TEXT,
  focus_json TEXT,
  prompt TEXT,
  model_ref_json TEXT,
  temporary INTEGER NOT NULL DEFAULT 0,
  task_id TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (run_id, agent_id)
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id),
  agent_id TEXT NOT NULL,
  role TEXT NOT NULL,
  thread_id TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  cursor INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id),
  session_id TEXT NOT NULL REFERENCES sessions(id),
  agent_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  role TEXT NOT NULL,
  visibility TEXT NOT NULL,
  type TEXT NOT NULL,
  content_ref TEXT NOT NULL,
  content_preview TEXT NOT NULL DEFAULT '',
  call_id TEXT,
  tool_calls_json TEXT,
  private_json TEXT,
  complete INTEGER NOT NULL DEFAULT 1,
  seq INTEGER NOT NULL DEFAULT 0,
  node_id TEXT,
  attempt_id TEXT,
  thread_id TEXT,
  topic_id TEXT,
  round_no INTEGER,
  seat_position INTEGER,
  task_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (session_id, ordinal)
);
CREATE INDEX messages_session ON messages(session_id, ordinal);
CREATE INDEX messages_node ON messages(run_id, node_id, seq);
CREATE INDEX messages_seq ON messages(run_id, seq);

CREATE TABLE checkpoints (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id),
  session_id TEXT NOT NULL,
  from_ordinal INTEGER NOT NULL,
  to_ordinal INTEGER NOT NULL,
  summary_ref TEXT NOT NULL,
  model_ref_json TEXT,
  budget_json TEXT,
  before_tokens INTEGER NOT NULL,
  after_tokens INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX checkpoints_session ON checkpoints(session_id, to_ordinal);

CREATE TABLE usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  session_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  model_ref_json TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX usage_run ON usage(run_id);

CREATE TABLE batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  batch_no INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open','closed','selected')),
  created_at TEXT NOT NULL,
  closed_at TEXT,
  UNIQUE (run_id, batch_no)
);

CREATE TABLE proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  batch_no INTEGER NOT NULL,
  proposal_id TEXT NOT NULL,
  title TEXT NOT NULL,
  content_ref TEXT NOT NULL,
  preview TEXT NOT NULL DEFAULT '',
  recommended INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (run_id, batch_no, proposal_id)
);

CREATE TABLE threads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  thread_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (run_id, thread_id)
);

CREATE TABLE cycles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  thread_id TEXT NOT NULL,
  cycle_no INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  issue_refs_json TEXT,
  previous_version TEXT,
  created_at TEXT NOT NULL,
  closed_at TEXT,
  UNIQUE (run_id, thread_id, cycle_no)
);

CREATE TABLE topics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  thread_id TEXT NOT NULL,
  cycle_no INTEGER NOT NULL,
  topic_id TEXT NOT NULL,
  agenda_index INTEGER NOT NULL,
  title TEXT NOT NULL,
  goal TEXT,
  question TEXT,
  status TEXT NOT NULL DEFAULT 'planned',
  outcome TEXT,
  decision_id TEXT,
  created_at TEXT NOT NULL,
  opened_at TEXT,
  closed_at TEXT,
  UNIQUE (run_id, topic_id)
);

CREATE TABLE rounds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  topic_id TEXT NOT NULL,
  round_no INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  order_json TEXT NOT NULL,
  consensus_json TEXT,
  open_issues_json TEXT,
  outcome TEXT,
  summary_ref TEXT,
  summary_preview TEXT,
  created_at TEXT NOT NULL,
  closed_at TEXT,
  UNIQUE (run_id, topic_id, round_no)
);

CREATE TABLE seats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  topic_id TEXT NOT NULL,
  round_no INTEGER NOT NULL,
  position INTEGER NOT NULL,
  agent_id TEXT NOT NULL,
  public_seq INTEGER,
  status TEXT NOT NULL DEFAULT 'pending',
  message_id TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT,
  UNIQUE (run_id, topic_id, round_no, position)
);

CREATE TABLE interactions (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id),
  interaction_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  subject_version INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open','resolved','stale','cancelled')),
  payload_json TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  opened_seq INTEGER NOT NULL DEFAULT 0,
  opened_at TEXT NOT NULL,
  resolved_at TEXT,
  answer_json TEXT,
  decision_id TEXT,
  UNIQUE (run_id, interaction_id)
);
CREATE INDEX interactions_run ON interactions(run_id, state);
CREATE UNIQUE INDEX interaction_one_open ON interactions(run_id) WHERE state = 'open' AND kind != 'approval';

CREATE TABLE decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  decision_id TEXT NOT NULL,
  interaction_id TEXT NOT NULL,
  topic_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  option_id TEXT,
  text TEXT NOT NULL,
  supersedes_json TEXT,
  at_seq INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (run_id, decision_id),
  UNIQUE (interaction_id)
);

CREATE TABLE artifacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  artifact_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('requirements','design','tasks')),
  latest_version INTEGER NOT NULL DEFAULT 0,
  path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (run_id, kind)
);

CREATE TABLE artifact_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  artifact_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('requirements','design','tasks')),
  version_no INTEGER NOT NULL,
  version_id TEXT NOT NULL,
  version_label TEXT NOT NULL,
  source_version TEXT,
  parent_version_id TEXT,
  body_ref TEXT NOT NULL,
  explanation_ref TEXT,
  hash TEXT NOT NULL,
  path TEXT NOT NULL,
  title TEXT NOT NULL,
  publish_state TEXT NOT NULL CHECK (publish_state IN ('published','relocated','versioned')),
  published_seq INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (run_id, version_id),
  UNIQUE (run_id, kind, version_no)
);

CREATE TABLE reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  review_id TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('requirements','code')),
  subject_version TEXT NOT NULL,
  artifact_version_id TEXT,
  artifact_version_label TEXT,
  change_set_id TEXT,
  reviewer_agent_id TEXT,
  state TEXT NOT NULL DEFAULT 'pending',
  selected_issue_ids_json TEXT,
  additions_json TEXT,
  ignored_issue_ids_json TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  UNIQUE (run_id, review_id)
);

CREATE TABLE issues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  review_id TEXT NOT NULL,
  issue_id TEXT NOT NULL,
  location TEXT NOT NULL,
  title TEXT NOT NULL,
  impact TEXT NOT NULL,
  evidence TEXT NOT NULL,
  suggestion TEXT NOT NULL,
  severity TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'reviewer',
  created_at TEXT NOT NULL,
  UNIQUE (run_id, review_id, issue_id)
);

CREATE TABLE resolutions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  review_id TEXT NOT NULL,
  interaction_id TEXT,
  action TEXT NOT NULL,
  selected_issue_ids_json TEXT,
  additions_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  task_id TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  graph_version INTEGER NOT NULL DEFAULT 1,
  title TEXT NOT NULL,
  objective TEXT NOT NULL,
  requirements_json TEXT NOT NULL DEFAULT '[]',
  design_refs_json TEXT NOT NULL DEFAULT '[]',
  dependencies_json TEXT NOT NULL DEFAULT '[]',
  owner_agent_id TEXT NOT NULL,
  read_paths_json TEXT NOT NULL DEFAULT '[]',
  write_paths_json TEXT NOT NULL DEFAULT '[]',
  handoff TEXT NOT NULL DEFAULT '',
  acceptance_notes TEXT NOT NULL DEFAULT '',
  priority INTEGER NOT NULL DEFAULT 50,
  status TEXT NOT NULL DEFAULT 'planned',
  node_id TEXT,
  frozen_by_message_id TEXT,
  acknowledged_at TEXT,
  completed_at TEXT,
  stall_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (run_id, task_id)
);

CREATE TABLE task_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  task_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  spec_json TEXT NOT NULL,
  graph_version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (run_id, task_id, revision)
);

CREATE TABLE dependencies (
  run_id TEXT NOT NULL REFERENCES runs(id),
  task_id TEXT NOT NULL,
  depends_on TEXT NOT NULL,
  PRIMARY KEY (run_id, task_id, depends_on)
);

CREATE TABLE inbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  message_id TEXT NOT NULL,
  recipient TEXT NOT NULL,
  sender TEXT NOT NULL,
  task_id TEXT,
  task_revision INTEGER,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  reply_to TEXT,
  requires_reply INTEGER NOT NULL DEFAULT 0,
  refs_json TEXT NOT NULL DEFAULT '[]',
  inbox_seq INTEGER NOT NULL,
  read_at TEXT,
  ack_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (run_id, message_id),
  UNIQUE (run_id, recipient, inbox_seq)
);

CREATE TABLE receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  message_id TEXT NOT NULL,
  recipient TEXT NOT NULL,
  read_at TEXT,
  ack_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (run_id, message_id, recipient)
);

CREATE TABLE tool_calls (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id),
  session_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  call_id TEXT NOT NULL,
  name TEXT NOT NULL,
  arguments_json TEXT NOT NULL,
  arguments_preview TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'running',
  result_preview TEXT,
  result_json TEXT,
  error_code TEXT,
  error_message TEXT,
  message_id TEXT,
  interaction_id TEXT,
  approval_id TEXT,
  command_id TEXT,
  node_id TEXT,
  attempt_id TEXT,
  task_id TEXT,
  requested_seq INTEGER NOT NULL DEFAULT 0,
  finished_seq INTEGER,
  created_at TEXT NOT NULL,
  finished_at TEXT,
  UNIQUE (session_id, call_id)
);
CREATE INDEX tool_calls_node ON tool_calls(run_id, node_id, requested_seq);

CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  run_id TEXT REFERENCES runs(id),
  workspace_id TEXT,
  approval_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('shell','init')),
  agent_id TEXT,
  task_id TEXT,
  task_revision INTEGER,
  command TEXT NOT NULL,
  cwd TEXT NOT NULL,
  purpose TEXT NOT NULL,
  timeout_sec INTEGER NOT NULL DEFAULT 120,
  fingerprint TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','granted','denied','stale','consumed')),
  decision TEXT,
  auto INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  command_id TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  UNIQUE (run_id, approval_id)
);
CREATE INDEX approvals_state ON approvals(state);

CREATE TABLE commands (
  id TEXT PRIMARY KEY,
  run_id TEXT REFERENCES runs(id),
  command_id TEXT NOT NULL,
  approval_id TEXT NOT NULL,
  agent_id TEXT,
  task_id TEXT,
  task_revision INTEGER,
  command TEXT NOT NULL,
  cwd TEXT NOT NULL,
  state TEXT NOT NULL,
  pid INTEGER,
  exit_code INTEGER,
  signal TEXT,
  output_ref TEXT,
  output_preview TEXT,
  output_truncated INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER,
  started_at TEXT,
  ended_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX commands_run ON commands(run_id, command_id);

CREATE TABLE baselines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  relative_path TEXT NOT NULL,
  kind TEXT NOT NULL,
  mode TEXT,
  size INTEGER NOT NULL DEFAULT 0,
  old_hash TEXT NOT NULL,
  old_ref TEXT,
  text INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT 'baseline',
  created_at TEXT NOT NULL,
  UNIQUE (run_id, relative_path)
);

CREATE TABLE baseline_meta (
  run_id TEXT PRIMARY KEY REFERENCES runs(id),
  head TEXT,
  dirty INTEGER NOT NULL DEFAULT 0,
  worktree_hash TEXT NOT NULL,
  preexisting_json TEXT NOT NULL DEFAULT '[]',
  file_count INTEGER NOT NULL DEFAULT 0,
  captured_at TEXT NOT NULL
);

CREATE TABLE changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  change_set_id TEXT NOT NULL,
  version_no INTEGER NOT NULL,
  label TEXT,
  complete INTEGER NOT NULL DEFAULT 1,
  scanned_at TEXT NOT NULL,
  baseline_head TEXT,
  counts_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  UNIQUE (run_id, change_set_id)
);

CREATE TABLE change_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  change_set_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  change_type TEXT NOT NULL,
  old_path TEXT,
  old_hash TEXT,
  new_hash TEXT,
  old_ref TEXT,
  new_ref TEXT,
  old_size INTEGER,
  new_size INTEGER,
  binary INTEGER NOT NULL DEFAULT 0,
  truncated INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'unconfirmed',
  diff_ref TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (run_id, change_set_id, file_id)
);

CREATE TABLE read_credentials (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  agent_id TEXT NOT NULL,
  task_id TEXT,
  relative_path TEXT NOT NULL,
  real_path TEXT NOT NULL,
  hash TEXT NOT NULL,
  epoch INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE leases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  task_id TEXT NOT NULL,
  task_revision INTEGER NOT NULL,
  kind TEXT NOT NULL,
  paths_json TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'active',
  epoch INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  released_at TEXT
);

CREATE TABLE workspace_epochs (
  run_id TEXT PRIMARY KEY REFERENCES runs(id),
  epoch INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE write_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  relative_path TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('agent','command','external','unconfirmed')),
  task_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX write_log_run ON write_log(run_id, relative_path);

CREATE TABLE providers (
  provider_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  protocol TEXT NOT NULL CHECK (protocol IN ('chat_completions','responses')),
  credential_ref TEXT NOT NULL,
  timeout_sec INTEGER NOT NULL DEFAULT 120,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE models (
  model_id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL REFERENCES providers(provider_id),
  window INTEGER NOT NULL,
  max_output INTEGER NOT NULL,
  thinking INTEGER NOT NULL DEFAULT 1,
  effort TEXT NOT NULL DEFAULT 'high',
  tools INTEGER NOT NULL DEFAULT 1,
  images INTEGER NOT NULL DEFAULT 0,
  cache_usage INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE history_checkpoints (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  through_seq INTEGER NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  projection_ref TEXT,
  hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (run_id, through_seq)
);

CREATE TABLE objects (
  hash TEXT PRIMARY KEY,
  length INTEGER NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'text/plain; charset=utf-8',
  reason TEXT,
  created_at TEXT NOT NULL
);
`,
  },
  {
    version: 2,
    name: 'cycles member ids and proposals recommendation',
    sql: `
ALTER TABLE cycles ADD COLUMN member_ids_json TEXT;
ALTER TABLE proposals ADD COLUMN recommendation TEXT;
`,
  },
  {
    version: 3,
    name: 'scope decision interaction uniqueness to run',
    sql: `
CREATE TABLE decisions_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  decision_id TEXT NOT NULL,
  interaction_id TEXT NOT NULL,
  topic_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  option_id TEXT,
  text TEXT NOT NULL,
  supersedes_json TEXT,
  at_seq INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (run_id, decision_id),
  UNIQUE (run_id, interaction_id)
);
INSERT INTO decisions_new (id, run_id, decision_id, interaction_id, topic_id, kind, option_id, text, supersedes_json, at_seq, created_at)
SELECT id, run_id, decision_id, interaction_id, topic_id, kind, option_id, text, supersedes_json, at_seq, created_at
FROM decisions;
DROP TABLE decisions;
ALTER TABLE decisions_new RENAME TO decisions;
`,
  },
  {
    version: 4,
    name: 'run history trash',
    sql: `
CREATE TABLE run_trash (
  run_id TEXT PRIMARY KEY NOT NULL REFERENCES runs(id),
  trashed_at TEXT NOT NULL
);
`,
  },
]

export interface MigrationResult {
  from: number
  to: number
  applied: number[]
}

function hasSchemaMigrationsTable(db: Database.Database): boolean {
  const row = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get() as
    | { name: string }
    | undefined
  return row != null
}

export function currentSchemaVersion(db: Database.Database): number {
  if (!hasSchemaMigrationsTable(db)) return 0
  const r = db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations').get() as { v: number }
  return r.v
}

/**
 * 校验已应用迁移的 checksum 是否与当前迁移定义一致。
 * 迁移 SQL 被改动或 `schema_migrations` 被篡改时抛出明确错误，拒绝继续运行，避免在定义漂移的库上继续写入。
 * 数据库中版本不在给定迁移列表内（如更高版本）时不在此处报错，由调用方决定如何处理。
 */
export function verifyAppliedMigrationChecksums(db: Database.Database, migrations: Migration[] = MIGRATIONS): void {
  if (!hasSchemaMigrationsTable(db)) return
  const applied = db.prepare('SELECT version, name, checksum FROM schema_migrations ORDER BY version ASC').all() as Array<{
    version: number
    name: string
    checksum: string
  }>
  if (applied.length === 0) return
  const byVersion = new Map(migrations.map((m) => [m.version, m]))
  for (const row of applied) {
    const migration = byVersion.get(row.version)
    if (!migration) continue
    const expected = checksum(migration.sql)
    if (row.checksum !== expected) {
      throw new Error(
        `迁移校验和不一致：schema_migrations 中 v${row.version}（${row.name}）的 checksum=${row.checksum}，` +
          `当前 MIGRATIONS 中 v${migration.version}（${migration.name}）的 checksum=${expected}；` +
          '迁移定义可能已被修改或数据库被篡改，拒绝继续运行',
      )
    }
  }
}

export function applyMigrations(
  db: Database.Database,
  onMigration?: (m: Migration) => void,
  migrations: Migration[] = MIGRATIONS,
): MigrationResult {
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    checksum TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`)
  const list = [...migrations].sort((a, b) => a.version - b.version)
  verifyAppliedMigrationChecksums(db, list)
  const from = currentSchemaVersion(db)
  const applied: number[] = []
  for (const m of list) {
    if (m.version <= from) continue
    const run = db.transaction(() => {
      db.exec(m.sql)
      db.prepare('INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)').run(
        m.version,
        m.name,
        checksum(m.sql),
        new Date().toISOString(),
      )
    })
    run()
    applied.push(m.version)
    onMigration?.(m)
  }
  const to = currentSchemaVersion(db)
  return { from, to, applied }
}

export function checksum(text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return ((h2 >>> 0) * 4294967296 + (h1 >>> 0)).toString(16).padStart(8, '0')
}
