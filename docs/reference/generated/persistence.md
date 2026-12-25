---
title: "数据库表结构与迁移目录（生成）"
kind: reference
status: implemented
summary: "由迁移 SQL 自动生成的表、列、约束、索引与迁移版本目录；请勿手工编辑。"
generated: true
---

[文档首页](../../../README.md)　/　[完整目录](../../README.md)　/　reference

# 数据库表结构与迁移目录（生成）

> 本文件由 `pnpm docs:generate` 从 `MIGRATIONS` 的建表/索引 SQL 生成，请勿手工编辑。

表结构以 `packages/storage/src/migrations.ts` 的实际 SQL 为准；用途说明取自 [SQLite、诊断日志和断点恢复](../persistence.md) 的逻辑表目录与「迁移表补充说明」。全文布局、恢复与留存策略仍以手写持久化文档为准。

## 迁移版本

| 版本 | 名称 |
|---|---|
| 1 | initial schema |
| 2 | cycles member ids and proposals recommendation |
| 3 | scope decision interaction uniqueness to run |
| 4 | run history trash |

`schema_migrations` 表由 `applyMigrations` 创建（不在 `MIGRATIONS` 的建表 SQL 内），记录已应用迁移：

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `version` | `INTEGER` | PRIMARY KEY | — | — |
| `name` | `TEXT` | NOT NULL | — | — |
| `checksum` | `TEXT` | NOT NULL | — | — |
| `applied_at` | `TEXT` | NOT NULL | — | — |

## 表目录

共 50 张业务表（按表名排序），另有 1 张迁移记录表 `schema_migrations`。

### `agents`

用途：模板修订不可变，会话独立

表级约束：`UNIQUE (run_id, agent_id)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `agent_id` | `TEXT` | NOT NULL | — | — |
| `role` | `TEXT` | NOT NULL | — | — |
| `name` | `TEXT` | NOT NULL | — | — |
| `session_id` | `TEXT` | NOT NULL | — | — |
| `template_id` | `TEXT` | — | — | — |
| `template_revision` | `INTEGER` | — | — | — |
| `responsibility` | `TEXT` | — | — | — |
| `focus_json` | `TEXT` | — | — | — |
| `prompt` | `TEXT` | — | — | — |
| `model_ref_json` | `TEXT` | — | — | — |
| `temporary` | `INTEGER` | NOT NULL | `0` | — |
| `task_id` | `TEXT` | — | — | — |
| `status` | `TEXT` | NOT NULL | `'active'` | — |
| `created_at` | `TEXT` | NOT NULL | — | — |
| `updated_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `approvals`

用途：工具调用唯一，授权不可转用

表级约束：`UNIQUE (run_id, approval_id)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `TEXT` | PRIMARY KEY | — | — |
| `run_id` | `TEXT` | — | — | `runs(id)` |
| `workspace_id` | `TEXT` | — | — | — |
| `approval_id` | `TEXT` | NOT NULL | — | — |
| `kind` | `TEXT` | NOT NULL、CHECK (kind IN ('shell','init')) | — | — |
| `agent_id` | `TEXT` | — | — | — |
| `task_id` | `TEXT` | — | — | — |
| `task_revision` | `INTEGER` | — | — | — |
| `command` | `TEXT` | NOT NULL | — | — |
| `cwd` | `TEXT` | NOT NULL | — | — |
| `purpose` | `TEXT` | NOT NULL | — | — |
| `timeout_sec` | `INTEGER` | NOT NULL | `120` | — |
| `fingerprint` | `TEXT` | NOT NULL | — | — |
| `state` | `TEXT` | NOT NULL、CHECK (state IN ('pending','granted','denied','stale','consumed')) | — | — |
| `decision` | `TEXT` | — | — | — |
| `auto` | `INTEGER` | NOT NULL | `0` | — |
| `reason` | `TEXT` | — | — | — |
| `command_id` | `TEXT` | — | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |
| `resolved_at` | `TEXT` | — | — | — |

索引：

| 索引 | 列 | 唯一 | 条件（partial index） |
|---|---|---|---|
| `approvals_state` | `state` | 否 | — |

### `artifact_versions`

用途：单一产物版本号唯一，公开文件可核对

表级约束：`UNIQUE (run_id, version_id)`；`UNIQUE (run_id, kind, version_no)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `artifact_id` | `TEXT` | NOT NULL | — | — |
| `kind` | `TEXT` | NOT NULL、CHECK (kind IN ('requirements','design','tasks')) | — | — |
| `version_no` | `INTEGER` | NOT NULL | — | — |
| `version_id` | `TEXT` | NOT NULL | — | — |
| `version_label` | `TEXT` | NOT NULL | — | — |
| `source_version` | `TEXT` | — | — | — |
| `parent_version_id` | `TEXT` | — | — | — |
| `body_ref` | `TEXT` | NOT NULL | — | — |
| `explanation_ref` | `TEXT` | — | — | — |
| `hash` | `TEXT` | NOT NULL | — | — |
| `path` | `TEXT` | NOT NULL | — | — |
| `title` | `TEXT` | NOT NULL | — | — |
| `publish_state` | `TEXT` | NOT NULL、CHECK (publish_state IN ('published','relocated','versioned')) | — | — |
| `published_seq` | `INTEGER` | NOT NULL | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `artifacts`

用途：单一产物版本号唯一，公开文件可核对

表级约束：`UNIQUE (run_id, kind)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `artifact_id` | `TEXT` | NOT NULL | — | — |
| `kind` | `TEXT` | NOT NULL、CHECK (kind IN ('requirements','design','tasks')) | — | — |
| `latest_version` | `INTEGER` | NOT NULL | `0` | — |
| `path` | `TEXT` | NOT NULL | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |
| `updated_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `attempts`

用途：节点与实例分离，按节点和尝试号唯一

表级约束：`UNIQUE (run_id, attempt_id)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `node_id` | `TEXT` | NOT NULL | — | — |
| `attempt_id` | `TEXT` | NOT NULL | — | — |
| `attempt_no` | `INTEGER` | NOT NULL | — | — |
| `status` | `TEXT` | NOT NULL | `'running'` | — |
| `agent_id` | `TEXT` | — | — | — |
| `role` | `TEXT` | — | — | — |
| `summary` | `TEXT` | — | — | — |
| `started_at` | `TEXT` | NOT NULL | — | — |
| `finished_at` | `TEXT` | — | — | — |

索引：

| 索引 | 列 | 唯一 | 条件（partial index） |
|---|---|---|---|
| `attempts_node` | `run_id`、`node_id`、`attempt_no` | 否 | — |

### `baseline_meta`

用途：每次运行基线的元数据（`head`、`dirty`、`worktree_hash`、`preexisting_json`、文件数与采集时间），与 `baselines` 文件行配合

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `run_id` | `TEXT` | PRIMARY KEY | — | `runs(id)` |
| `head` | `TEXT` | — | — | — |
| `dirty` | `INTEGER` | NOT NULL | `0` | — |
| `worktree_hash` | `TEXT` | NOT NULL | — | — |
| `preexisting_json` | `TEXT` | NOT NULL | `'[]'` | — |
| `file_count` | `INTEGER` | NOT NULL | `0` | — |
| `captured_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `baselines`

用途：记录已有修改、冲突和写入身份

表级约束：`UNIQUE (run_id, relative_path)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `relative_path` | `TEXT` | NOT NULL | — | — |
| `kind` | `TEXT` | NOT NULL | — | — |
| `mode` | `TEXT` | — | — | — |
| `size` | `INTEGER` | NOT NULL | `0` | — |
| `old_hash` | `TEXT` | NOT NULL | — | — |
| `old_ref` | `TEXT` | — | — | — |
| `text` | `INTEGER` | NOT NULL | `1` | — |
| `source` | `TEXT` | NOT NULL | `'baseline'` | — |
| `created_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `batches`

用途：仅开放批次接受确认；推荐理由随方案保存并标记 recommended

表级约束：`UNIQUE (run_id, batch_no)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `batch_no` | `INTEGER` | NOT NULL | — | — |
| `state` | `TEXT` | NOT NULL、CHECK (state IN ('open','closed','selected')) | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |
| `closed_at` | `TEXT` | — | — | — |

索引：

_无显式索引_

### `change_files`

用途：变更集内每个文件的差异记录（变更类型、前后路径/摘要/大小、`binary`、`truncated`、来源、`diff_ref`）；`changes` 保存变更集头

表级约束：`UNIQUE (run_id, change_set_id, file_id)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `change_set_id` | `TEXT` | NOT NULL | — | — |
| `file_id` | `TEXT` | NOT NULL | — | — |
| `relative_path` | `TEXT` | NOT NULL | — | — |
| `change_type` | `TEXT` | NOT NULL | — | — |
| `old_path` | `TEXT` | — | — | — |
| `old_hash` | `TEXT` | — | — | — |
| `new_hash` | `TEXT` | — | — | — |
| `old_ref` | `TEXT` | — | — | — |
| `new_ref` | `TEXT` | — | — | — |
| `old_size` | `INTEGER` | — | — | — |
| `new_size` | `INTEGER` | — | — | — |
| `binary` | `INTEGER` | NOT NULL | `0` | — |
| `truncated` | `INTEGER` | NOT NULL | `0` | — |
| `source` | `TEXT` | NOT NULL | `'unconfirmed'` | — |
| `diff_ref` | `TEXT` | — | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `changes`

用途：记录已有修改、冲突和写入身份

表级约束：`UNIQUE (run_id, change_set_id)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `change_set_id` | `TEXT` | NOT NULL | — | — |
| `version_no` | `INTEGER` | NOT NULL | — | — |
| `label` | `TEXT` | — | — | — |
| `complete` | `INTEGER` | NOT NULL | `1` | — |
| `scanned_at` | `TEXT` | NOT NULL | — | — |
| `baseline_head` | `TEXT` | — | — | — |
| `counts_json` | `TEXT` | NOT NULL | `'{}'` | — |
| `created_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `checkpoints`

用途：用量按实际模型请求计数，摘要也计费

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `TEXT` | PRIMARY KEY | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `session_id` | `TEXT` | NOT NULL | — | — |
| `from_ordinal` | `INTEGER` | NOT NULL | — | — |
| `to_ordinal` | `INTEGER` | NOT NULL | — | — |
| `summary_ref` | `TEXT` | NOT NULL | — | — |
| `model_ref_json` | `TEXT` | — | — | — |
| `budget_json` | `TEXT` | — | — | — |
| `before_tokens` | `INTEGER` | NOT NULL | — | — |
| `after_tokens` | `INTEGER` | NOT NULL | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |

索引：

| 索引 | 列 | 唯一 | 条件（partial index） |
|---|---|---|---|
| `checkpoints_session` | `session_id`、`to_ordinal` | 否 | — |

### `commands`

用途：工具调用唯一，授权不可转用

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `TEXT` | PRIMARY KEY | — | — |
| `run_id` | `TEXT` | — | — | `runs(id)` |
| `command_id` | `TEXT` | NOT NULL | — | — |
| `approval_id` | `TEXT` | NOT NULL | — | — |
| `agent_id` | `TEXT` | — | — | — |
| `task_id` | `TEXT` | — | — | — |
| `task_revision` | `INTEGER` | — | — | — |
| `command` | `TEXT` | NOT NULL | — | — |
| `cwd` | `TEXT` | NOT NULL | — | — |
| `state` | `TEXT` | NOT NULL | — | — |
| `pid` | `INTEGER` | — | — | — |
| `exit_code` | `INTEGER` | — | — | — |
| `signal` | `TEXT` | — | — | — |
| `output_ref` | `TEXT` | — | — | — |
| `output_preview` | `TEXT` | — | — | — |
| `output_truncated` | `INTEGER` | NOT NULL | `0` | — |
| `duration_ms` | `INTEGER` | — | — | — |
| `started_at` | `TEXT` | — | — | — |
| `ended_at` | `TEXT` | — | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |

索引：

| 索引 | 列 | 唯一 | 条件（partial index） |
|---|---|---|---|
| `commands_run` | `run_id`、`command_id` | 否 | — |

### `cycles`

用途：复议共享 thread；`cycles.member_ids_json` 记录本届参会者集合，席位唯一且不能重复推进

表级约束：`UNIQUE (run_id, thread_id, cycle_no)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `thread_id` | `TEXT` | NOT NULL | — | — |
| `cycle_no` | `INTEGER` | NOT NULL | — | — |
| `status` | `TEXT` | NOT NULL | `'open'` | — |
| `issue_refs_json` | `TEXT` | — | — | — |
| `previous_version` | `TEXT` | — | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |
| `closed_at` | `TEXT` | — | — | — |
| `member_ids_json` | `TEXT` | — | — | — |

索引：

_无显式索引_

### `decisions`

用途：表单按运行和表单编号唯一消费，决定按引用替代

表级约束：`UNIQUE (run_id, decision_id)`；`UNIQUE (run_id, interaction_id)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `decision_id` | `TEXT` | NOT NULL | — | — |
| `interaction_id` | `TEXT` | NOT NULL | — | — |
| `topic_id` | `TEXT` | NOT NULL | — | — |
| `kind` | `TEXT` | NOT NULL | — | — |
| `option_id` | `TEXT` | — | — | — |
| `text` | `TEXT` | NOT NULL | — | — |
| `supersedes_json` | `TEXT` | — | — | — |
| `at_seq` | `INTEGER` | NOT NULL | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `dependencies`

用途：依赖在同一运行，任务修订不可变

表级约束：`PRIMARY KEY (run_id, task_id, depends_on)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `task_id` | `TEXT` | NOT NULL | — | — |
| `depends_on` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `events`

用途：事件按运行和序号唯一，指令按操作 ID 去重

表级约束：`PRIMARY KEY (run_id, seq)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `seq` | `INTEGER` | NOT NULL | — | — |
| `kind` | `TEXT` | NOT NULL | — | — |
| `schema_version` | `INTEGER` | NOT NULL | `1` | — |
| `payload_json` | `TEXT` | NOT NULL | — | — |
| `occurred_at` | `TEXT` | NOT NULL | — | — |
| `node_id` | `TEXT` | — | — | — |
| `attempt_id` | `TEXT` | — | — | — |
| `agent_id` | `TEXT` | — | — | — |
| `operation_id` | `TEXT` | — | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |

索引：

| 索引 | 列 | 唯一 | 条件（partial index） |
|---|---|---|---|
| `timeline_kind` | `run_id`、`kind`、`seq` | 否 | — |
| `timeline_node` | `run_id`、`node_id`、`seq` | 否 | — |

### `history_checkpoints`

用途：历史视图检查点（`through_seq`、`schema_version`、`projection_ref`、`hash`）；在阶段切换与每 N 条事件（`history.checkpointInterval`，默认 200）写入轻量记录，`hash` 为截至该序号的确定性事件摘要；当前回放仍从事件流重放，检查点用于定位/诊断，未实现从检查点折叠，禁止引用未来修订

表级约束：`UNIQUE (run_id, through_seq)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `through_seq` | `INTEGER` | NOT NULL | — | — |
| `schema_version` | `INTEGER` | NOT NULL | `1` | — |
| `projection_ref` | `TEXT` | — | — | — |
| `hash` | `TEXT` | NOT NULL | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `idempotency`

用途：同键异体冲突

表级约束：`PRIMARY KEY (scope, key)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `scope` | `TEXT` | NOT NULL | — | — |
| `key` | `TEXT` | NOT NULL | — | — |
| `body_hash` | `TEXT` | NOT NULL | — | — |
| `status` | `INTEGER` | NOT NULL | — | — |
| `result_json` | `TEXT` | NOT NULL | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `inbox`

用途：收件人序号有序，阅读和业务确认分开

表级约束：`UNIQUE (run_id, message_id)`；`UNIQUE (run_id, recipient, inbox_seq)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `message_id` | `TEXT` | NOT NULL | — | — |
| `recipient` | `TEXT` | NOT NULL | — | — |
| `sender` | `TEXT` | NOT NULL | — | — |
| `task_id` | `TEXT` | — | — | — |
| `task_revision` | `INTEGER` | — | — | — |
| `kind` | `TEXT` | NOT NULL | — | — |
| `body` | `TEXT` | NOT NULL | — | — |
| `reply_to` | `TEXT` | — | — | — |
| `requires_reply` | `INTEGER` | NOT NULL | `0` | — |
| `refs_json` | `TEXT` | NOT NULL | `'[]'` | — |
| `inbox_seq` | `INTEGER` | NOT NULL | — | — |
| `read_at` | `TEXT` | — | — | — |
| `ack_at` | `TEXT` | — | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `interactions`

用途：表单按运行和表单编号唯一消费，决定按引用替代

表级约束：`UNIQUE (run_id, interaction_id)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `TEXT` | PRIMARY KEY | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `interaction_id` | `TEXT` | NOT NULL | — | — |
| `kind` | `TEXT` | NOT NULL | — | — |
| `subject_id` | `TEXT` | NOT NULL | — | — |
| `subject_version` | `INTEGER` | NOT NULL | — | — |
| `state` | `TEXT` | NOT NULL、CHECK (state IN ('open','resolved','stale','cancelled')) | — | — |
| `payload_json` | `TEXT` | NOT NULL | — | — |
| `version` | `INTEGER` | NOT NULL | `1` | — |
| `opened_seq` | `INTEGER` | NOT NULL | `0` | — |
| `opened_at` | `TEXT` | NOT NULL | — | — |
| `resolved_at` | `TEXT` | — | — | — |
| `answer_json` | `TEXT` | — | — | — |
| `decision_id` | `TEXT` | — | — | — |

索引：

| 索引 | 列 | 唯一 | 条件（partial index） |
|---|---|---|---|
| `interaction_one_open` | `run_id` | 是 | `state = 'open' AND kind != 'approval'` |
| `interactions_run` | `run_id`、`state` | 否 | — |

### `issues`

用途：绑定实际受审版本，保留用户补充

表级约束：`UNIQUE (run_id, review_id, issue_id)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `review_id` | `TEXT` | NOT NULL | — | — |
| `issue_id` | `TEXT` | NOT NULL | — | — |
| `location` | `TEXT` | NOT NULL | — | — |
| `title` | `TEXT` | NOT NULL | — | — |
| `impact` | `TEXT` | NOT NULL | — | — |
| `evidence` | `TEXT` | NOT NULL | — | — |
| `suggestion` | `TEXT` | NOT NULL | — | — |
| `severity` | `TEXT` | NOT NULL | — | — |
| `origin` | `TEXT` | NOT NULL | `'reviewer'` | — |
| `created_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `leases`

用途：记录已有修改、冲突和写入身份

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `task_id` | `TEXT` | NOT NULL | — | — |
| `task_revision` | `INTEGER` | NOT NULL | — | — |
| `kind` | `TEXT` | NOT NULL | — | — |
| `paths_json` | `TEXT` | NOT NULL | — | — |
| `state` | `TEXT` | NOT NULL | `'active'` | — |
| `epoch` | `INTEGER` | NOT NULL | `0` | — |
| `created_at` | `TEXT` | NOT NULL | — | — |
| `released_at` | `TEXT` | — | — | — |

索引：

_无显式索引_

### `messages`

用途：公开发言需完成，协议私有字段不进公开投影

表级约束：`UNIQUE (session_id, ordinal)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `TEXT` | PRIMARY KEY | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `session_id` | `TEXT` | NOT NULL | — | `sessions(id)` |
| `agent_id` | `TEXT` | NOT NULL | — | — |
| `ordinal` | `INTEGER` | NOT NULL | — | — |
| `role` | `TEXT` | NOT NULL | — | — |
| `visibility` | `TEXT` | NOT NULL | — | — |
| `type` | `TEXT` | NOT NULL | — | — |
| `content_ref` | `TEXT` | NOT NULL | — | — |
| `content_preview` | `TEXT` | NOT NULL | `''` | — |
| `call_id` | `TEXT` | — | — | — |
| `tool_calls_json` | `TEXT` | — | — | — |
| `private_json` | `TEXT` | — | — | — |
| `complete` | `INTEGER` | NOT NULL | `1` | — |
| `seq` | `INTEGER` | NOT NULL | `0` | — |
| `node_id` | `TEXT` | — | — | — |
| `attempt_id` | `TEXT` | — | — | — |
| `thread_id` | `TEXT` | — | — | — |
| `topic_id` | `TEXT` | — | — | — |
| `round_no` | `INTEGER` | — | — | — |
| `seat_position` | `INTEGER` | — | — | — |
| `task_id` | `TEXT` | — | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |

索引：

| 索引 | 列 | 唯一 | 条件（partial index） |
|---|---|---|---|
| `messages_node` | `run_id`、`node_id`、`seq` | 否 | — |
| `messages_seq` | `run_id`、`seq` | 否 | — |
| `messages_session` | `session_id`、`ordinal` | 否 | — |

### `models`

用途：只存密钥引用及能力，不保存可读密钥

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `model_id` | `TEXT` | PRIMARY KEY | — | — |
| `provider_id` | `TEXT` | NOT NULL | — | `providers(provider_id)` |
| `window` | `INTEGER` | NOT NULL | — | — |
| `max_output` | `INTEGER` | NOT NULL | — | — |
| `thinking` | `INTEGER` | NOT NULL | `1` | — |
| `effort` | `TEXT` | NOT NULL | `'high'` | — |
| `tools` | `INTEGER` | NOT NULL | `1` | — |
| `images` | `INTEGER` | NOT NULL | `0` | — |
| `cache_usage` | `INTEGER` | NOT NULL | `0` | — |
| `created_at` | `TEXT` | NOT NULL | — | — |
| `updated_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `nodes`

用途：节点与实例分离，按节点和尝试号唯一

表级约束：`PRIMARY KEY (run_id, node_id)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `node_id` | `TEXT` | NOT NULL | — | — |
| `kind` | `TEXT` | NOT NULL | — | — |
| `title` | `TEXT` | NOT NULL | — | — |
| `parent_id` | `TEXT` | — | — | — |
| `status` | `TEXT` | NOT NULL | `'running'` | — |
| `current_attempt_id` | `TEXT` | — | — | — |
| `attempt_count` | `INTEGER` | NOT NULL | `0` | — |
| `agent_id` | `TEXT` | — | — | — |
| `role` | `TEXT` | — | — | — |
| `task_id` | `TEXT` | — | — | — |
| `topic_id` | `TEXT` | — | — | — |
| `thread_id` | `TEXT` | — | — | — |
| `cycle_no` | `INTEGER` | — | — | — |
| `round_no` | `INTEGER` | — | — | — |
| `summary` | `TEXT` | — | — | — |
| `started_at` | `TEXT` | — | — | — |
| `finished_at` | `TEXT` | — | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |
| `updated_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `objects`

用途：内容对象元数据（`hash`、`length`、`content_type`、`reason`）；对象文件存于 `objects/`，业务表只持有引用

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `hash` | `TEXT` | PRIMARY KEY | — | — |
| `length` | `INTEGER` | NOT NULL | — | — |
| `content_type` | `TEXT` | NOT NULL | `'text/plain; charset=utf-8'` | — |
| `reason` | `TEXT` | — | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `outbox`

用途：事件按运行和序号唯一，指令按操作 ID 去重

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `operation_id` | `TEXT` | NOT NULL、UNIQUE | — | — |
| `kind` | `TEXT` | NOT NULL | — | — |
| `payload_json` | `TEXT` | NOT NULL | — | — |
| `state` | `TEXT` | NOT NULL、CHECK (state IN ('pending','claimed','done','failed','cancelled')) | — | — |
| `attempts` | `INTEGER` | NOT NULL | `0` | — |
| `available_at` | `TEXT` | NOT NULL | — | — |
| `claimed_at` | `TEXT` | — | — | — |
| `finished_at` | `TEXT` | — | — | — |
| `last_error` | `TEXT` | — | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |

索引：

| 索引 | 列 | 唯一 | 条件（partial index） |
|---|---|---|---|
| `outbox_pending` | `state`、`available_at`、`id` | 否 | — |

### `proposals`

用途：仅开放批次接受确认；推荐理由随方案保存并标记 recommended

表级约束：`UNIQUE (run_id, batch_no, proposal_id)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `batch_no` | `INTEGER` | NOT NULL | — | — |
| `proposal_id` | `TEXT` | NOT NULL | — | — |
| `title` | `TEXT` | NOT NULL | — | — |
| `content_ref` | `TEXT` | NOT NULL | — | — |
| `preview` | `TEXT` | NOT NULL | `''` | — |
| `recommended` | `INTEGER` | NOT NULL | `0` | — |
| `created_at` | `TEXT` | NOT NULL | — | — |
| `recommendation` | `TEXT` | — | — | — |

索引：

_无显式索引_

### `providers`

用途：只存密钥引用及能力，不保存可读密钥

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `provider_id` | `TEXT` | PRIMARY KEY | — | — |
| `name` | `TEXT` | NOT NULL | — | — |
| `base_url` | `TEXT` | NOT NULL | — | — |
| `protocol` | `TEXT` | NOT NULL、CHECK (protocol IN ('chat_completions','responses')) | — | — |
| `credential_ref` | `TEXT` | NOT NULL | — | — |
| `timeout_sec` | `INTEGER` | NOT NULL | `120` | — |
| `enabled` | `INTEGER` | NOT NULL | `1` | — |
| `created_at` | `TEXT` | NOT NULL | — | — |
| `updated_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `read_credentials`

用途：Agent 读取凭据（相对路径、真实路径、整文件摘要与 `epoch`）；写入前校验凭据是否仍匹配当前文件

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `agent_id` | `TEXT` | NOT NULL | — | — |
| `task_id` | `TEXT` | — | — | — |
| `relative_path` | `TEXT` | NOT NULL | — | — |
| `real_path` | `TEXT` | NOT NULL | — | — |
| `hash` | `TEXT` | NOT NULL | — | — |
| `epoch` | `INTEGER` | NOT NULL | `0` | — |
| `created_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `receipts`

用途：收件人序号有序，阅读和业务确认分开

表级约束：`UNIQUE (run_id, message_id, recipient)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `message_id` | `TEXT` | NOT NULL | — | — |
| `recipient` | `TEXT` | NOT NULL | — | — |
| `read_at` | `TEXT` | — | — | — |
| `ack_at` | `TEXT` | — | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `resolutions`

用途：绑定实际受审版本，保留用户补充

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `review_id` | `TEXT` | NOT NULL | — | — |
| `interaction_id` | `TEXT` | — | — | — |
| `action` | `TEXT` | NOT NULL | — | — |
| `selected_issue_ids_json` | `TEXT` | — | — | — |
| `additions_json` | `TEXT` | — | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `reviews`

用途：绑定实际受审版本，保留用户补充

表级约束：`UNIQUE (run_id, review_id)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `review_id` | `TEXT` | NOT NULL | — | — |
| `scope` | `TEXT` | NOT NULL、CHECK (scope IN ('requirements','code')) | — | — |
| `subject_version` | `TEXT` | NOT NULL | — | — |
| `artifact_version_id` | `TEXT` | — | — | — |
| `artifact_version_label` | `TEXT` | — | — | — |
| `change_set_id` | `TEXT` | — | — | — |
| `reviewer_agent_id` | `TEXT` | — | — | — |
| `state` | `TEXT` | NOT NULL | `'pending'` | — |
| `selected_issue_ids_json` | `TEXT` | — | — | — |
| `additions_json` | `TEXT` | — | — | — |
| `ignored_issue_ids_json` | `TEXT` | — | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |
| `resolved_at` | `TEXT` | — | — | — |

索引：

_无显式索引_

### `rounds`

用途：复议共享 thread；`cycles.member_ids_json` 记录本届参会者集合，席位唯一且不能重复推进

表级约束：`UNIQUE (run_id, topic_id, round_no)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `topic_id` | `TEXT` | NOT NULL | — | — |
| `round_no` | `INTEGER` | NOT NULL | — | — |
| `status` | `TEXT` | NOT NULL | `'open'` | — |
| `order_json` | `TEXT` | NOT NULL | — | — |
| `consensus_json` | `TEXT` | — | — | — |
| `open_issues_json` | `TEXT` | — | — | — |
| `outcome` | `TEXT` | — | — | — |
| `summary_ref` | `TEXT` | — | — | — |
| `summary_preview` | `TEXT` | — | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |
| `closed_at` | `TEXT` | — | — | — |

索引：

_无显式索引_

### `run_status_intervals`

用途：运行状态区间（`run_id`、`start_seq`、`end_seq`、`status`、起止时间）；同一运行最多一条开放区间，用于计算各状态耗时

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `status` | `TEXT` | NOT NULL | — | — |
| `start_seq` | `INTEGER` | NOT NULL | — | — |
| `end_seq` | `INTEGER` | — | — | — |
| `start_at` | `TEXT` | NOT NULL | — | — |
| `end_at` | `TEXT` | — | — | — |

索引：

| 索引 | 列 | 唯一 | 条件（partial index） |
|---|---|---|---|
| `run_intervals_open` | `run_id`、`end_at` | 否 | — |

### `run_trash`

用途：运行回收站。每条已移入的运行保存一个编号和移入时间，恢复时移除标记

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `run_id` | `TEXT` | PRIMARY KEY、NOT NULL | — | `runs(id)` |
| `trashed_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `runs`

用途：全局单活动运行，配置冻结

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `TEXT` | PRIMARY KEY | — | — |
| `workspace_id` | `TEXT` | NOT NULL | — | `workspaces(id)` |
| `title` | `TEXT` | NOT NULL | — | — |
| `workspace_label` | `TEXT` | NOT NULL | — | — |
| `idea` | `TEXT` | NOT NULL | — | — |
| `status` | `TEXT` | NOT NULL、CHECK (status IN ('active','waiting','pausing','paused','recovering','cancelling','completed','cancelled','failed')) | — | — |
| `phase` | `TEXT` | NOT NULL、CHECK (phase IN ('preflight','clarify','propose','choose','roster','open_topic','speak','summarize_round','decide','next_topic','requirements','review_req','resolve_req','design','plan','execute','summarize_execution','review_code','resolve_code','deliver')) | — | — |
| `config_json` | `TEXT` | NOT NULL | — | — |
| `model_ref_json` | `TEXT` | NOT NULL | — | — |
| `max_rounds` | `INTEGER` | NOT NULL | — | — |
| `last_seq` | `INTEGER` | NOT NULL | `0` | — |
| `slot` | `INTEGER` | NOT NULL、CHECK (slot = 1) | `1` | — |
| `version` | `INTEGER` | NOT NULL | `1` | — |
| `started_at` | `TEXT` | NOT NULL | — | — |
| `ended_at` | `TEXT` | — | — | — |
| `stop_reason` | `TEXT` | — | — | — |
| `final_seq` | `INTEGER` | — | — | — |
| `last_change_set_id` | `TEXT` | — | — | — |
| `active_ms` | `INTEGER` | NOT NULL | `0` | — |
| `created_at` | `TEXT` | NOT NULL | — | — |
| `updated_at` | `TEXT` | NOT NULL | — | — |

索引：

| 索引 | 列 | 唯一 | 条件（partial index） |
|---|---|---|---|
| `runs_active_slot` | `slot` | 是 | `status IN ('active','waiting','pausing','paused','recovering','cancelling')` |
| `runs_by_status` | `status`、`started_at DESC`、`id DESC` | 否 | — |
| `runs_by_workspace` | `workspace_id`、`started_at DESC`、`id DESC` | 否 | — |
| `runs_recent` | `started_at DESC`、`id DESC` | 否 | — |

### `seats`

用途：复议共享 thread；`cycles.member_ids_json` 记录本届参会者集合，席位唯一且不能重复推进

表级约束：`UNIQUE (run_id, topic_id, round_no, position)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `topic_id` | `TEXT` | NOT NULL | — | — |
| `round_no` | `INTEGER` | NOT NULL | — | — |
| `position` | `INTEGER` | NOT NULL | — | — |
| `agent_id` | `TEXT` | NOT NULL | — | — |
| `public_seq` | `INTEGER` | — | — | — |
| `status` | `TEXT` | NOT NULL | `'pending'` | — |
| `message_id` | `TEXT` | — | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |
| `finished_at` | `TEXT` | — | — | — |

索引：

_无显式索引_

### `sessions`

用途：模板修订不可变，会话独立

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `TEXT` | PRIMARY KEY | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `agent_id` | `TEXT` | NOT NULL | — | — |
| `role` | `TEXT` | NOT NULL | — | — |
| `thread_id` | `TEXT` | — | — | — |
| `status` | `TEXT` | NOT NULL | `'active'` | — |
| `cursor` | `INTEGER` | NOT NULL | `0` | — |
| `created_at` | `TEXT` | NOT NULL | — | — |
| `updated_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `settings`

用途：只存密钥引用及能力，不保存可读密钥

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `key` | `TEXT` | PRIMARY KEY | — | — |
| `value_json` | `TEXT` | NOT NULL | — | — |
| `updated_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `task_revisions`

用途：依赖在同一运行，任务修订不可变

表级约束：`UNIQUE (run_id, task_id, revision)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `task_id` | `TEXT` | NOT NULL | — | — |
| `revision` | `INTEGER` | NOT NULL | — | — |
| `spec_json` | `TEXT` | NOT NULL | — | — |
| `graph_version` | `INTEGER` | NOT NULL | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `tasks`

用途：依赖在同一运行，任务修订不可变

表级约束：`UNIQUE (run_id, task_id)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `task_id` | `TEXT` | NOT NULL | — | — |
| `revision` | `INTEGER` | NOT NULL | `1` | — |
| `graph_version` | `INTEGER` | NOT NULL | `1` | — |
| `title` | `TEXT` | NOT NULL | — | — |
| `objective` | `TEXT` | NOT NULL | — | — |
| `requirements_json` | `TEXT` | NOT NULL | `'[]'` | — |
| `design_refs_json` | `TEXT` | NOT NULL | `'[]'` | — |
| `dependencies_json` | `TEXT` | NOT NULL | `'[]'` | — |
| `owner_agent_id` | `TEXT` | NOT NULL | — | — |
| `read_paths_json` | `TEXT` | NOT NULL | `'[]'` | — |
| `write_paths_json` | `TEXT` | NOT NULL | `'[]'` | — |
| `handoff` | `TEXT` | NOT NULL | `''` | — |
| `acceptance_notes` | `TEXT` | NOT NULL | `''` | — |
| `priority` | `INTEGER` | NOT NULL | `50` | — |
| `status` | `TEXT` | NOT NULL | `'planned'` | — |
| `node_id` | `TEXT` | — | — | — |
| `frozen_by_message_id` | `TEXT` | — | — | — |
| `acknowledged_at` | `TEXT` | — | — | — |
| `completed_at` | `TEXT` | — | — | — |
| `stall_count` | `INTEGER` | NOT NULL | `0` | — |
| `created_at` | `TEXT` | NOT NULL | — | — |
| `updated_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `templates`

用途：模板修订不可变，会话独立

表级约束：`UNIQUE (template_id, revision)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `template_id` | `TEXT` | NOT NULL | — | — |
| `revision` | `INTEGER` | NOT NULL | — | — |
| `name` | `TEXT` | NOT NULL | — | — |
| `responsibility` | `TEXT` | NOT NULL | — | — |
| `focus_json` | `TEXT` | NOT NULL | `'[]'` | — |
| `prompt` | `TEXT` | — | — | — |
| `model_ref_json` | `TEXT` | — | — | — |
| `origin` | `TEXT` | NOT NULL、CHECK (origin IN ('builtin','user')) | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |
| `updated_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `threads`

用途：复议共享 thread；`cycles.member_ids_json` 记录本届参会者集合，席位唯一且不能重复推进

表级约束：`UNIQUE (run_id, thread_id)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `thread_id` | `TEXT` | NOT NULL | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `tool_calls`

用途：工具调用唯一，授权不可转用

表级约束：`UNIQUE (session_id, call_id)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `TEXT` | PRIMARY KEY | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `session_id` | `TEXT` | NOT NULL | — | — |
| `agent_id` | `TEXT` | NOT NULL | — | — |
| `call_id` | `TEXT` | NOT NULL | — | — |
| `name` | `TEXT` | NOT NULL | — | — |
| `arguments_json` | `TEXT` | NOT NULL | — | — |
| `arguments_preview` | `TEXT` | NOT NULL | `''` | — |
| `status` | `TEXT` | NOT NULL | `'running'` | — |
| `result_preview` | `TEXT` | — | — | — |
| `result_json` | `TEXT` | — | — | — |
| `error_code` | `TEXT` | — | — | — |
| `error_message` | `TEXT` | — | — | — |
| `message_id` | `TEXT` | — | — | — |
| `interaction_id` | `TEXT` | — | — | — |
| `approval_id` | `TEXT` | — | — | — |
| `command_id` | `TEXT` | — | — | — |
| `node_id` | `TEXT` | — | — | — |
| `attempt_id` | `TEXT` | — | — | — |
| `task_id` | `TEXT` | — | — | — |
| `requested_seq` | `INTEGER` | NOT NULL | `0` | — |
| `finished_seq` | `INTEGER` | — | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |
| `finished_at` | `TEXT` | — | — | — |

索引：

| 索引 | 列 | 唯一 | 条件（partial index） |
|---|---|---|---|
| `tool_calls_node` | `run_id`、`node_id`、`requested_seq` | 否 | — |

### `topics`

用途：复议共享 thread；`cycles.member_ids_json` 记录本届参会者集合，席位唯一且不能重复推进

表级约束：`UNIQUE (run_id, topic_id)`

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `thread_id` | `TEXT` | NOT NULL | — | — |
| `cycle_no` | `INTEGER` | NOT NULL | — | — |
| `topic_id` | `TEXT` | NOT NULL | — | — |
| `agenda_index` | `INTEGER` | NOT NULL | — | — |
| `title` | `TEXT` | NOT NULL | — | — |
| `goal` | `TEXT` | — | — | — |
| `question` | `TEXT` | — | — | — |
| `status` | `TEXT` | NOT NULL | `'planned'` | — |
| `outcome` | `TEXT` | — | — | — |
| `decision_id` | `TEXT` | — | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |
| `opened_at` | `TEXT` | — | — | — |
| `closed_at` | `TEXT` | — | — | — |

索引：

_无显式索引_

### `usage`

用途：用量按实际模型请求计数，摘要也计费

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `session_id` | `TEXT` | NOT NULL | — | — |
| `agent_id` | `TEXT` | NOT NULL | — | — |
| `request_id` | `TEXT` | NOT NULL | — | — |
| `model_ref_json` | `TEXT` | NOT NULL | — | — |
| `input_tokens` | `INTEGER` | NOT NULL | `0` | — |
| `output_tokens` | `INTEGER` | NOT NULL | `0` | — |
| `cached_tokens` | `INTEGER` | — | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |

索引：

| 索引 | 列 | 唯一 | 条件（partial index） |
|---|---|---|---|
| `usage_run` | `run_id` | 否 | — |

### `workspace_epochs`

用途：每个运行的写入纪元（`epoch`）；外部修改、命令执行或重新绑定后递增，使旧凭据与租约失效

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `run_id` | `TEXT` | PRIMARY KEY | — | `runs(id)` |
| `epoch` | `INTEGER` | NOT NULL | `0` | — |
| `updated_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `workspaces`

用途：真实根唯一，重新绑定不污染旧运行

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `TEXT` | PRIMARY KEY | — | — |
| `name` | `TEXT` | NOT NULL | — | — |
| `real_root` | `TEXT` | NOT NULL、UNIQUE | — | — |
| `identity` | `TEXT` | NOT NULL | — | — |
| `git_state` | `TEXT` | NOT NULL、CHECK (git_state IN ('ready','not_repo','missing')) | — | — |
| `head` | `TEXT` | — | — | — |
| `dirty` | `INTEGER` | NOT NULL | `0` | — |
| `unbound_at` | `TEXT` | — | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |
| `updated_at` | `TEXT` | NOT NULL | — | — |

索引：

_无显式索引_

### `write_log`

用途：写入来源流水（`agent` / `command` / `external` / `unconfirmed`），用于变更归因与冲突说明

| 列名 | 类型 | 约束 | 默认值 | 引用 |
|---|---|---|---|---|
| `id` | `INTEGER` | PRIMARY KEY、AUTOINCREMENT | — | — |
| `run_id` | `TEXT` | NOT NULL | — | `runs(id)` |
| `relative_path` | `TEXT` | NOT NULL | — | — |
| `source` | `TEXT` | NOT NULL、CHECK (source IN ('agent','command','external','unconfirmed')) | — | — |
| `task_id` | `TEXT` | — | — | — |
| `created_at` | `TEXT` | NOT NULL | — | — |

索引：

| 索引 | 列 | 唯一 | 条件（partial index） |
|---|---|---|---|
| `write_log_run` | `run_id`、`relative_path` | 否 | — |

---

来源：`packages/storage/src/migrations.ts`（`MIGRATIONS`）与 `docs/reference/persistence.md`（用途说明）；再生成命令：pnpm docs:generate；请勿手工编辑。
