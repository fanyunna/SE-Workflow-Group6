---
title: "observability · 诊断记录"
kind: package-reference
status: decided
summary: "将 runId、nodeId、taskId 和调用 ID 注入 tslog，统一处理级别、脱敏和轮转。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# observability · 诊断记录

将 runId、nodeId、taskId 和调用 ID 注入 tslog，统一处理级别、脱敏和轮转。

## 实现位置与公开出口

- 实现：`packages/observability/src/index.ts`（单文件）——`createAppLogger`（基于 `tslog` v5 的 `Logger`，`type:'hidden'` 避免默认 stdout 重复输出；通过 `attachTransport` 把记录写入 `logs/` 下的按日文件，兼容 v5 记录形状 `{0: message, 1: data, _logMeta}`；按 `LogContext` 输出 `component`/`requestId`/`runId`/`nodeId`/`agentId`/`sessionId`/`taskId`/`callId`/`eventSeq`/`durationMs`/`errorCode`，写入时按保留天数清理旧日志）、`silentLogger`、`readLatestLog`（顶层 import 读取最近日志）、`AppLogger`/`LogContext`/`LoggerOptions` 类型。
- 公开出口：`@se-workflow/observability`（`src/index.ts`）；`scripts/check-boundaries.ts` 将其依赖限制为 `@se-workflow/contracts`、`tslog` 与 Node 内置。
- 调用方：`apps/server/src/app.ts`（创建根 logger：启动时读取设置 `logging.level`/`logging.retentionDays` 传入；测试可传 `silent`/注入 logger）、`runtime.ts`/`tool-exec.ts`/`routes.ts` 通过 `handle.logger` 派生上下文日志。
- 日志脱敏：复用 contracts 的 `redactSecrets`/`redactValue`，默认不写原始提示词、完整命令输出、授权头、环境变量值或密钥；`logs/` 位于平台数据目录，不写入目标工作区。

## 依赖与可见范围

接收业务事件的受限副本，不持有业务事实或运行生命周期。调试级别仍屏蔽密钥。实现中本包不导入其他能力包，也不读写 SQLite；日志目录由 `apps/server` 在打开 store 后传入。

## 失败与限制

日志写入故障时标记 `degraded` 且不抛异常，不能清除业务记录；**当前 UI 未展示该降级提示**（仅内部标记、日志调用不中断业务）。日志默认保留 14 天。实现限制：日志级别与保留天数在服务启动时读取设置 `logging.level`/`logging.retentionDays`（默认 `info`/`14`）传给 logger，修改后需重启；日志按日文件由 tslog transport 写入（不按 20 MiB 分片），旧日志按保留天数清理；`silentLogger` 不产生文件。A21/A28 已有自动化覆盖：`packages/observability/tests/logger.spec.ts`（日志文件/字段/脱敏/级别/清理/降级）与 `tests/integration/security.spec.ts`（SQLite 写失败返回 503 `UNAVAILABLE`、状态不变、调度保留 pending 并恢复、待批原文与历史脱敏）；脱敏规则另由 `packages/llm/tests/sse.spec.ts`、`packages/tools/tests/registry.spec.ts`、`packages/core/tests/run-agent-turn.spec.ts` 间接覆盖。

## 测试入口

- `packages/observability/tests/logger.spec.ts`（4 用例：按日日志文件与 `run`/`node`/`task` 上下文字段、敏感键与密钥模式脱敏、级别过滤、按保留天数清理旧日志、目录不可写降级不抛异常、`silentLogger` 不产生文件）。
- `tests/integration/security.spec.ts`（A21：会话/CSRF/Host/Origin/幂等键/非法 JSON/404 分流；幂等键同键同体重放、同键异体 409、异键同体重新执行、失败不缓存；SQLite `query_only` 写失败返回 503 `UNAVAILABLE` envelope、状态不变、调度保留 pending 并在恢复后继续；待批原文与历史脱敏）。
- 运行：`./node_modules/.bin/vitest run packages/observability`、`./node_modules/.bin/vitest run tests/integration/security.spec.ts`；验收映射：A21、A28。

## 验证

A21、A28。轮转日志后仍能查看命令结果与旧产物。

[能力包索引](../README.md) · [相关规范](../../docs/reference/persistence.md) · [验收矩阵](../../docs/development/acceptance.md)
