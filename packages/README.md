---
title: "能力包索引"
kind: package-group
status: decided
summary: "本索引列出 14 个能力包的职责、公开出口与测试位置；具体导出名以各包 README 与 src/index.ts 为准。"
---

[文档首页](../README.md)　/　[完整目录](../docs/README.md)　/　package-group

# 能力包索引

本索引列出首版能力分组。14 个能力包均已实现：实现位于 `packages/<name>/src/`，公开出口为 `packages/<name>/src/index.ts`（导入名 `@se-workflow/<name>`），测试位于 `packages/<name>/tests/`（`contracts` 暂无独立测试、由下游测试覆盖；`observability` 有 `tests/logger.spec.ts`）。组名对应目录，公开操作用于划定职责，具体命名以 TypeScript 契约为准。

| 组 | 职责与公开动作（概述，实际导出见包 README） | 测试/说明 |
|---|---|---|
| [contracts](contracts/README.md) | 状态/消息/事件/错误/动作 Schema、视图、端口与模型接口（`EVENT_DEFS`、`TOOL_INPUT_SCHEMAS`、`routeSnapshot`、`CommandView`、`messageLimit` 等） | [HTTP 与事件](../docs/reference/api.md)；生成 `tools.md`/`events.md`；T02 兼容夹具见 `packages/history/tests/history.spec.ts` |
| [core](core/README.md) | `runAgentTurn` 回合循环、工具顺序执行、重试/取消/恢复、重复调用保护 | [Agent 生命周期](../docs/subsystems/runtime.md)；`tests/run-agent-turn*.spec.ts` |
| [llm](llm/README.md) | `ChatCompletionsAdapter`/`ResponsesAdapter`/`createLlmAdapter`、流解析、用量、错误映射与脱敏 | [供应商](../docs/reference/providers.md)；`tests/{chat,responses,sse}.spec.ts` |
| [context](context/README.md) | token 估算、预算、长输出裁剪、压缩计划、摘要请求与上下文装配 | [上下文](../docs/subsystems/runtime.md)；`tests/context.spec.ts` |
| [agents](agents/README.md) | 内置角色库、模板修订、岗位/阶段提示词（不含工具权限） | [群聊](../docs/subsystems/discussion.md)；`tests/agents.spec.ts` |
| [workflow](workflow/README.md) | 阶段状态机、文档校验、讨论/审查规则、任务文档渲染 | [状态](../docs/subsystems/workflow.md)；`tests/workflow.spec.ts` |
| [team](team/README.md) | 任务图校验/拓扑、就绪调度、范围租约、信箱与消息状态迁移 | [调度与投递](../docs/subsystems/execution.md)；`tests/{plan,schedule,messages,scopes}.spec.ts` |
| [interaction](interaction/README.md) | 表单状态与回答校验、审批指纹/决定/`allow_all`/消费/重启清理 | [工具权限](../docs/reference/tools.md)；`tests/{forms,approvals}.spec.ts` |
| [workspace](workspace/README.md) | 路径安全、Git 元数据、基线、变更扫描/差异、原子写与编辑、读取凭据、Shell | [共享目录](../docs/subsystems/execution.md)；`tests/*.spec.ts` |
| [tools](tools/README.md) | 35 个工具定义、角色/阶段权限矩阵、参数解析与脱敏摘要；执行/审批/越界/脱敏接线在 server | [工具目录](../docs/reference/tools.md)；`tests/registry.spec.ts`；生成 `tools.md` |
| [storage](storage/README.md) | SQLite 迁移 v1/v2、`VACUUM INTO` 备份与对象清单、checksum 校验、事务与事件、对象、outbox、单实例锁、设置默认值 | [持久化](../docs/reference/persistence.md)；`tests/{storage,migration-recovery}.spec.ts`；生成 `persistence.md`/`config.md` |
| [history](history/README.md) | 只读事件投影、版本定位、时间线、列表筛选/分页、缺口与 T02 兼容（schema/未知事件族→partial） | [历史与回放](../docs/subsystems/history.md)；`tests/history.spec.ts`；集成 `tests/integration/history.spec.ts` |
| [observability](observability/README.md) | tslog 上下文日志与按日文件、脱敏、级别过滤、保留天数清理、静默/最近日志读取；`degraded` 仅内部标记（UI 未展示） | [诊断](../docs/reference/persistence.md)；`tests/logger.spec.ts`；A21 集成见 `tests/integration/security.spec.ts` |
| [test-support](test-support/README.md) | 假模型脚本回放、文档/临时 Git 仓库夹具、脱敏辅助 | [验收](../docs/development/acceptance.md)；`tests/{fake-adapter,fixtures}.spec.ts` |

以服务端为唯一具体装配点。包通过公开出口依赖契约，不导入其他包的 `src/` 内部文件、`tests/` 或其他应用入口；分层、深路径导入与循环依赖由 `scripts/check-boundaries.ts` 检查。新增能力的包级说明使用[模板](../docs/templates/maintenance.md)。
