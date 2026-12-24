---
title: "storage · 本机数据"
kind: package-reference
status: decided
summary: "提供事务、运行版本、事件排序、内容寻址、迁移及凭据引用。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# storage · 本机数据

提供事务、运行版本、事件排序、内容寻址、迁移及凭据引用。

## 实现位置与公开出口

- 实现：`src/migrations.ts`（`MIGRATIONS`：v1 `initial schema`、v2 `cycles.member_ids_json` 与 `proposals.recommendation`；`applyMigrations`、`currentSchemaVersion`、checksum 校验与 `checksum()`）、`src/schema.ts`（Drizzle 表声明，与迁移列集合由单测比对）、`src/store.ts`（`Store`：`openStore`、`tx`、事件追加/查询、outbox、对象、运行/节点/消息/会议/交互/产物/审查/任务/审批/命令/基线/变更/租约/供应商/模型/设置等读写方法；迁移前 `VACUUM INTO` 备份 + `.manifest.json` 对象清单；迁移失败关闭连接/恢复备份/清理 `-wal`/`-shm` 后拒绝启动；`StoreOptions.migrations` 可注入迁移供测试）、`src/instance-lock.ts`（`acquireInstanceLock`）。
- 公开出口：`@se-workflow/storage`（`src/index.ts` 重导出 migrations/schema/store 与实例锁）。
- 依赖：`@se-workflow/contracts`、`better-sqlite3`、`drizzle-orm` 与 Node 内置；不依赖 fastify/react/workflow/team。
- 调用方：`apps/server`（`app.ts` 打开/关闭 store；`runtime.ts`/`tool-exec.ts`/`answers.ts`/`routes.ts`/`history-source.ts` 读写）、`packages/history`（通过只读端口，不直接导入 storage）。
- 生成目录：`docs/reference/generated/persistence.md` 由 `MIGRATIONS` 生成；`config.md` 的默认设置/供应商/模型由 `seedDefaults` 写入。

## 依赖与可见范围

工作区数据与平台 SQLite 分离。每次提交事件与业务行共享事务，副作用在事务结束后启动。实现中 `openStore` 在数据目录创建 `workflow.sqlite`、`objects/`、`logs/`、`backups/`；打开旧库升级前先校验已应用迁移 checksum，再用 `VACUUM INTO` 生成 `backups/pre-migration-v{from}-{ts}.sqlite` 并写 `.manifest.json`（对象 hash/size 清单）；备份失败中止启动；迁移失败关闭连接、用备份恢复原库、清理 `-wal`/`-shm` 后拒绝启动（不继续写入，修复后重启）；`events` 以 `(run_id, seq)` 主键严格递增；监听者在事务提交后收到事件；`runs.slot=1` 对活动状态建部分唯一索引保证全局单运行；对象按 sha256 寻址并读回校验。默认密钥只存 `credential_ref`（如 `env:DEEPSEEK_API_KEY`），不存可读密钥。

## 失败与限制

磁盘不可写或存储错误时由 server 映射为 503 `UNAVAILABLE`（不假成功）；迁移前保留一致备份，备份失败中止启动、迁移失败恢复后拒绝启动；不可对仍有历史引用的对象做清理。实现限制：迁移版本为 v1/v2；`schema_migrations` 由 `applyMigrations` 维护（`version`/`name`/`checksum`/`applied_at`）；不提供自动对象回收；`runs`/`workspaces` 外键禁止级联删除历史（解绑只写 `unbound_at`）；敏感文件在基线表只留路径/摘要，不存内容；`baseline_meta` 未持久化 `sensitive`/`truncated` 等扩展字段（扫描时按路径兜底）；`scanChanges` 的 `mode` 不参与 modified 判定。SQLite 只读/满/忙/IO 错误的 503 映射与调度恢复由 `apps/server` 处理（`tests/integration/security.spec.ts` 覆盖）；迁移备份/失败恢复/checksum 见 `packages/storage/tests/migration-recovery.spec.ts`。

## 测试入口

- `packages/storage/tests/storage.spec.ts`（迁移与 Drizzle 列一致、重复打开幂等、全局唯一活动运行、对象寻址与校验、事件同事务与监听、outbox 领取/重试/取消、单实例锁、数据目录边界）。
- `packages/storage/tests/migration-recovery.spec.ts`（4 用例：v1→v2 迁移前 `VACUUM INTO` 备份与对象清单、迁移失败关闭连接并恢复 v1 原库/清理 `-wal`/`-shm`、已应用迁移 checksum 不一致拒绝启动、备份失败中止启动）。
- 运行：`./node_modules/.bin/vitest run packages/storage`；验收映射：A02、A16、A21、A25、T02。
- 生成与检查：改动 `MIGRATIONS` 后运行 `pnpm docs:generate`（生成器支持 `CREATE TABLE` 与 `ALTER TABLE ADD COLUMN`）并同步 `docs/reference/persistence.md`（逻辑表目录/补充说明），再运行 `pnpm docs:check`。

## 验证

A02、A16、A21、A25。并发创建、异常重启及缺对象时核对恢复行为。

[能力包索引](../README.md) · [相关规范](../../docs/reference/persistence.md) · [验收矩阵](../../docs/development/acceptance.md)
