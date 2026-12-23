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

- 实现：`src/migrations.ts`（`MIGRATIONS`、`applyMigrations`、`currentSchemaVersion`、`checksum`）、`src/schema.ts`（Drizzle 表声明，与迁移列集合由单测比对）、`src/store.ts`（`Store`：`openStore`、`tx`、事件追加/查询、outbox、对象、运行/节点/消息/会议/交互/产物/审查/任务/审批/命令/基线/变更/租约/供应商/模型/设置等读写方法）、`src/instance-lock.ts`（`acquireInstanceLock`）。
- 公开出口：`@se-workflow/storage`（`src/index.ts` 重导出 migrations/schema/store 与实例锁）。
- 依赖：`@se-workflow/contracts`、`better-sqlite3`、`drizzle-orm` 与 Node 内置；不依赖 fastify/react/workflow/team。
- 调用方：`apps/server`（`app.ts` 打开/关闭 store；`runtime.ts`/`tool-exec.ts`/`answers.ts`/`routes.ts`/`history-source.ts` 读写）、`packages/history`（通过只读端口，不直接导入 storage）。
- 生成目录：`docs/reference/generated/persistence.md` 由 `MIGRATIONS` 生成；`config.md` 的默认设置/供应商/模型由 `seedDefaults` 写入。

## 依赖与可见范围

工作区数据与平台 SQLite 分离。每次提交事件与业务行共享事务，副作用在事务结束后启动。实现中 `openStore` 在数据目录创建 `workflow.sqlite`、`objects/`、`logs/`、`backups/`；迁移前对旧版本数据库做一致备份（`backups/pre-migration-v*.sqlite`），失败回滚并保持只读；`events` 以 `(run_id, seq)` 主键严格递增；监听者在事务提交后收到事件；`runs.slot=1` 对活动状态建部分唯一索引保证全局单运行；对象按 sha256 寻址并读回校验。默认密钥只存 `credential_ref`（如 `env:DEEPSEEK_API_KEY`），不存可读密钥。

## 失败与限制

磁盘不可写停止派工，迁移前保留一致备份。不可对仍有历史引用的对象做清理。实现限制：迁移版本目前只有 `v1 initial schema`；`schema_migrations` 由 `applyMigrations` 维护（`version`/`name`/`checksum`/`applied_at`）；不提供自动对象回收；`runs`/`workspaces` 外键禁止级联删除历史（解绑只写 `unbound_at`）；敏感文件在基线表只留路径/摘要，不存内容；`baseline_meta` 未持久化 `sensitive`/`truncated` 等扩展字段（扫描时按路径兜底）；`scanChanges` 的 `mode` 不参与 modified 判定。SQLite 写入失败时的调度停止/诊断由 server 层处理（A21 集成用例待补）。

## 测试入口

- `packages/storage/tests/storage.spec.ts`（迁移与 Drizzle 列一致、重复打开幂等、全局唯一活动运行、对象寻址与校验、事件同事务与监听、outbox 领取/重试/取消、单实例锁、数据目录边界）。
- 运行：`./node_modules/.bin/vitest run packages/storage`；验收映射：A02、A16、A21、A25。
- 生成与检查：改动 `MIGRATIONS` 后运行 `pnpm docs:generate` 并同步 `docs/reference/persistence.md`（逻辑表目录/补充说明），再运行 `pnpm docs:check`。

## 验证

A02、A16、A21、A25。并发创建、异常重启及缺对象时核对恢复行为。

[能力包索引](../README.md) · [相关规范](../../docs/reference/persistence.md) · [验收矩阵](../../docs/development/acceptance.md)
