---
title: "agents · 岗位和角色库"
kind: package-reference
status: decided
summary: "内置主持、审查、设计、编排和执行策略，按模板修订实例化讨论成员。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# agents · 岗位和角色库

内置主持、审查、设计、编排和执行策略，按模板修订实例化讨论成员。

## 实现位置与公开出口

- 实现：`packages/agents/src/roles.ts`（`BUILTIN_ROLES`、`ROLE_CATEGORY_TITLES`、`SPECIAL_ROLE_PROFILES`、`PHASE_GUIDANCE`、`buildSystemPrompt`、`listBuiltinRoleTemplates`、`getBuiltinRoleTemplate`、`roleDisplayName`、`discussionAgentId`/`tempRoleAgentId`）与 `index.ts`。
- 公开出口：`@se-workflow/agents`（`src/index.ts` 重导出 `roles.ts`）。
- 依赖：仅 `@se-workflow/contracts`；提示词与角色只描述职责，不携带工具权限或审批模式。
- 调用方：`apps/server/src/routes.ts`（角色列表/模板）、`apps/server/src/tool-exec.ts`（`list_roles`/`create_discussion_role`/`select_participants` 与提示词）、`apps/server/src/runtime.ts`（讨论 agentId、提示词与角色模板 `modelRef` 解析）、`apps/server/src/turn-context.ts`。

## 依赖与可见范围

模型覆盖通过配置端口解析。临时角色只在当前运行可见，模板文本无授权能力。实现中临时角色由 `create_discussion_role` 工具创建并写入运行状态，新运行不继承；模板修订与用户模板由 `packages/storage` 的 `templates` 表维护。角色模板的 `modelRef` 在讨论者实例化时动态解析（覆盖运行默认模型），其他角色沿用运行开始时冻结的 `RunConfig.routeSnapshot`；已开会话保留模板副本。

## 失败与限制

重复角色引用合并。模板更新不追溯改变已开会的成员或历史身份。`buildSystemPrompt` 不含任何工具授权声明；实际权限始终由 `packages/tools` 的注册表与阶段/岗位矩阵决定（角色提示词不能升级权限）。

## 测试入口

- `packages/agents/tests/agents.spec.ts`（内置角色库完整性/唯一性、模板不含工具权限、固定岗位档案与阶段指引覆盖、主持人/执行者提示词要点、讨论角色 agentId 稳定）。
- 运行：`./node_modules/.bin/vitest run packages/agents`；验收映射：A04、A14。

## 验证

A04、A14。创建缺失岗位并尝试越权，确认仍为只读。

[能力包索引](../README.md) · [相关规范](../../docs/subsystems/discussion.md) · [验收矩阵](../../docs/development/acceptance.md)
