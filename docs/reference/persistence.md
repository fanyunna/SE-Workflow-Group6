---
title: "SQLite、诊断日志和断点恢复"
kind: reference
status: decided
summary: "SQLite 是业务事实来源，tslog 负责诊断。目标项目目录不存放平台数据库、日志、凭据或执行副本。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　reference

# SQLite、诊断日志和断点恢复

SQLite 是业务事实来源，tslog 负责诊断。目标项目目录不存放平台数据库、日志、凭据或执行副本。

## 数据布局

本地应用数据根目录使用系统应用数据目录下的 se-workflow，允许显式覆盖。包含 `workflow.sqlite`、`objects/`、`logs/`、`backups/` 和实例锁。对象按摘要存储，引用由数据库持有。`backups/` 保存数据库迁移前的备份：`pre-migration-v{from}-{timestamp}.sqlite`（`VACUUM INTO` 生成的一致性副本，含已提交内容与 WAL 中尚未 checkpoint 的部分）与同名 `.manifest.json`（对象 hash/size 清单、迁移版本与时间）；有旧库升级时才会生成。保护目录为当前用户可读写。文件体积上限、保留时长可配置，清理不得删除活动请求的证据。

## 逻辑表目录

每张业务表使用不重复的 id。下表列出关键字段，通用字段 created_at、updated_at 与必要的 version 从略。时间统一 UTC 存储，前端按系统时区呈现。

| 表组 | 关键字段 | 约束与读取用途 |
|---|---|---|
| workspaces | real_root、identity、git_state、head | 真实根唯一，重新绑定不污染旧运行 |
| runs | workspace_id、status、phase、config_json、last_seq、slot | 全局单活动运行，配置冻结 |
| nodes / attempts | run_id、kind、parent_id、attempt_no、cursor | 节点与实例分离，按节点和尝试号唯一 |
| events / outbox | run_id、seq、kind、payload、operation_id、state | 事件按运行和序号唯一，指令按操作 ID 去重 |
| idempotency | scope、key、body_hash、result_ref | 同键异体冲突 |
| templates / agents / sessions | template_rev、role_snapshot、parent_id、model_ref、cursor | 模板修订不可变，会话独立 |
| messages | session_id、ordinal、visibility、type、content_ref、call_id、complete | 公开发言需完成，协议私有字段不进公开投影 |
| checkpoints / usage | session_id、from_seq、to_seq、summary_ref、budget、request_id | 用量按实际模型请求计数，摘要也计费 |
| batches / proposals | run_id、batch_no、proposal_id、block_refs、feedback、recommendation | 仅开放批次接受确认；推荐理由随方案保存并标记 recommended |
| threads / cycles / topics / rounds / seats | thread_id、cycle_no、topic_id、round_no、position、agent_id、member_ids_json | 复议共享 thread；`cycles.member_ids_json` 记录本届参会者集合，席位唯一且不能重复推进 |
| interactions / decisions | run_id、interaction_id、subject_id、kind、state、version、answer、supersedes | 表单按运行和表单编号唯一消费，决定按引用替代 |
| artifacts / artifact_versions | kind、number、source_version、hash、body_ref、path、publish_state | 单一产物版本号唯一，公开文件可核对 |
| reviews / issues / resolutions | subject_version、scope、issue_id、location、origin、decision | 绑定实际受审版本，保留用户补充 |
| tasks / task_revisions / dependencies | owner、revision、scope、graph_version、from_id、to_id | 依赖在同一运行，任务修订不可变 |
| inbox / receipts | recipient、inbox_seq、message_id、reply_to、task_rev、read_at、ack_at | 收件人序号有序，阅读和业务确认分开 |
| tool_calls / approvals / commands | attempt_id、call_id、fingerprint、decision、exit_code、state | 工具调用唯一，授权不可转用 |
| baselines / changes / leases | relative_path、old_hash、new_hash、source、task_rev、epoch | 记录已有修改、冲突和写入身份 |
| providers / models / settings | protocol、url、credential_ref、capabilities、defaults | 只存密钥引用及能力，不保存可读密钥 |

消息分块（旧称 parts）首版并入 `messages` 行（`content_ref`、`content_preview` 等字段），不单独建表。表结构、列约束与索引的实际定义由迁移 SQL 生成到 [数据库表结构与迁移目录（生成）](generated/persistence.md)；下表目录中的用途说明同时用于生成该页的“用途”列。

### 迁移表补充说明

逻辑表目录按业务域归纳；以下表同样在 `MIGRATIONS` 中创建，补充用途说明，确保生成目录中的每张表都能在本页找到归属：

| 表 | 用途 |
|---|---|
| run_status_intervals | 运行状态区间（`run_id`、`start_seq`、`end_seq`、`status`、起止时间）；同一运行最多一条开放区间，用于计算各状态耗时 |
| baseline_meta | 每次运行基线的元数据（`head`、`dirty`、`worktree_hash`、`preexisting_json`、文件数与采集时间），与 `baselines` 文件行配合 |
| change_files | 变更集内每个文件的差异记录（变更类型、前后路径/摘要/大小、`binary`、`truncated`、来源、`diff_ref`）；`changes` 保存变更集头 |
| read_credentials | Agent 读取凭据（相对路径、真实路径、整文件摘要与 `epoch`）；写入前校验凭据是否仍匹配当前文件 |
| workspace_epochs | 每个运行的写入纪元（`epoch`）；外部修改、命令执行或重新绑定后递增，使旧凭据与租约失效 |
| write_log | 写入来源流水（`agent` / `command` / `external` / `unconfirmed`），用于变更归因与冲突说明 |
| run_trash | 运行回收站。每条已移入的运行保存一个编号和移入时间，恢复时移除标记 |
| history_checkpoints | 历史视图检查点（`through_seq`、`schema_version`、`projection_ref`、`hash`）；在阶段切换与每 N 条事件（`history.checkpointInterval`，默认 200）写入轻量记录，`hash` 为截至该序号的确定性事件摘要；当前回放仍从事件流重放，检查点用于定位/诊断，未实现从检查点折叠，禁止引用未来修订 |
| objects | 内容对象元数据（`hash`、`length`、`content_type`、`reason`）；对象文件存于 `objects/`，业务表只持有引用 |
| schema_migrations | 迁移记录（`version`、`name`、`checksum`、`applied_at`）；由 `applyMigrations` 创建并维护，不在 `MIGRATIONS` 的建表 SQL 内 |

## 全局唯一运行

在 runs 中使用固定值为 1 的 slot，活动状态建立部分唯一索引，插入和状态变更通过短写事务进行。以下为迁移约束的示意（实际索引名与定义见 [生成目录](generated/persistence.md) 与 `packages/storage/src/migrations.ts`）。

```sql
CREATE UNIQUE INDEX runs_active_slot ON runs(slot)
WHERE status IN ('active','waiting','pausing','paused','recovering','cancelling');
CREATE UNIQUE INDEX events_sequence ON events(run_id, seq);
CREATE UNIQUE INDEX inbox_order ON inbox(recipient, inbox_seq);
CREATE UNIQUE INDEX answer_once ON decisions(run_id, interaction_id);
```

slot 定义为 INTEGER NOT NULL DEFAULT 1 CHECK(slot = 1)，status 有完整枚举检查。不能用 workspace_id 做唯一键。启动前展示的 Git 请求应在全局已占用且会造成第二次启动时延后。实例使用统一数据根和单实例锁，其他进程只连接已运行服务，禁止各进程独立调度。

## 崩溃恢复

| 中断位置 | 恢复判断 | 后续动作 |
|---|---|---|
| 问题已创建，SSE 未发送 | 已有 pending 行 | 重放同一个请求 |
| 用户回答已提交，模型未启动 | outbox 未领取 | 继续原任务且不重复裁决 |
| 模型输出了一半 | 消息 complete=false | 标记中断，重试当前未完成步骤 |
| 收件未确认 | 有消息无 ack | 重新投递同一 ID，旧版本不能写 |
| 文件替换后未写结果 | 对比发布意图、前后摘要 | 一致则补记，不符则暂停 |
| 已批准但未启动的审批 | 命令未启动（pending/等锁） | 退回 pending 重新审批，不标 unknown |
| 命令已启动后崩溃 | 无可信结束证据 | 标记 unknown 并暂停运行，保留差异现场，禁用自动重跑 |
| 审查结束后文件变化 | 变更集摘要不同 | 重新计算并审查，保留过期版本 |

启用外键、WAL 与有界忙等待。v1 创建初始结构。v2 添加 `cycles.member_ids_json` 和 `proposals.recommendation`。v3 重建裁决表，将表单唯一约束改为 `(run_id, interaction_id)`，保留已有裁决及其编号。v4 新增空表 `run_trash`，升级前的记录仍在正常列表中。

启动时先校验 `schema_migrations` 中已应用迁移的 checksum。发现定义不一致时拒绝启动。升级旧库前停止派工，用 `VACUUM INTO` 写入 `backups/pre-migration-v{from}-{ts}.sqlite` 并生成同名 `.manifest.json` 对象清单。任一备份失败都中止启动。迁移逐版本在事务内执行，失败时关闭连接、用备份恢复原库、清理 `-wal`/`-shm` 并拒绝启动。修复迁移或数据后重启。禁止通过删除数据库解决版本冲突。

## tslog 与留存

服务端创建根 Logger，按模块派生子日志。字段为 timestamp、level、component、requestId、runId、nodeId、agentId、sessionId、taskId、callId、eventSeq、durationMs、errorCode。INFO 记录转换、耗时和结论，WARN 记录重试、冲突与审批拒绝，ERROR 记录失败及可恢复状态。DEBUG 显式启用仍需脱敏。

诊断日志按日写入 `logs/` 下的单个文件（按日滚动，不按 20 MiB 分片），默认保留 14 天；启动时读取设置 `logging.level`/`logging.retentionDays` 传给 logger。默认不记原始提示词、完整命令输出、授权头、环境变量值与密钥。大对象只保存受限引用。会话内的历史命令、审批/命令事件与时间线按敏感信息策略脱敏；待批审批通过 `GET /approvals?state=pending` 返回原始命令供当次弹窗核对，已处理/历史记录脱敏。错误响应提供可复制的 requestId；当前不提供按运行导出事件的接口（事件、时间线、SSE 与历史投影均为脱敏/公开字段，不含明文密钥）。日志不可写时标记 `degraded` 且不抛异常（当前 UI 未展示该降级提示）；业务库不可写时返回 503 `UNAVAILABLE` 并停止新的副作用。

## 运行历史的数据归属

runs 增加 title、workspace_label、started_at、ended_at、stop_reason、final_seq 和 last_change_set_id。历史展示名和基线信息在运行创建时固定。工作区解绑仅设置 unbound_at，外键禁止级联删除历史。失败与取消同样写入终态及结束时间。

| 存储 | 字段及行为 |
|---|---|
| events | 附 schema_version、occurred_at、node_id、attempt_id、agent_id、公开 payload_ref。按运行序号追加。SSE 重连缓存可以清理，已归档业务事件不得随之删除 |
| run_status_intervals | run_id、start_seq、end_seq、status、start_at、end_at。同一运行最多一条开放区间，用于计算各状态耗时 |
| history_checkpoints | run_id、through_seq、schema_version、projection_ref、hash。`hash` 为截至该序号的事件摘要；当前回放仍从事件流重放，检查点仅作轻量定位/诊断（未实现从检查点折叠）；只存不可变 ID 与进度，禁止引用未来修订 |
| artifact_versions / changes | 记录发布序号或扫描序号、前后摘要及不可变内容引用。按 run_id 和序号过滤 |
| objects | 含摘要、长度、类型、保留理由和引用关系。只回收没有业务引用的临时对象，保留历史引用 |

```sql
CREATE INDEX runs_recent ON runs(started_at DESC, id DESC);
CREATE INDEX runs_by_workspace ON runs(workspace_id, started_at DESC, id DESC);
CREATE INDEX runs_by_status ON runs(status, started_at DESC, id DESC);
CREATE INDEX timeline_node ON events(run_id, node_id, seq);
CREATE UNIQUE INDEX history_point ON history_checkpoints(run_id, through_seq);
```

上述 SQL 为设计示意；实际哈希/唯一约束与索引名称以 [生成目录](generated/persistence.md) 与 `packages/storage/src/migrations.ts` 为准（例如 `events` 以主键 `(run_id, seq)` 保证唯一，`history_checkpoints` 以 `UNIQUE (run_id, through_seq)` 保证检查点唯一）。事件与领域修改同事务完成。大对象先在受限目录写完并检查摘要，再让事务登记引用。事务失败可回收孤立对象。重建历史视图不重建工具执行队列。旧记录缺少时间、状态或内容时标为未知，不从当前目录反推。

每个可审查文本文件每个版本最多保存 2 MiB 的差异材料，超限或二进制内容保留元数据和原因。文档全文、裁决、公开消息和任务交接不按差异大小裁剪。大工具输出超过 1 MiB 展示头尾和受限原文引用。受保护内容先过滤后入库。每次备份需要同一高水位的 SQLite 一致性副本与对应对象清单。恢复检查对象摘要与事件连续性，损坏部分显示不完整，其他运行仍可读取。
