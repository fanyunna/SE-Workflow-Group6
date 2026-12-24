---
title: "tools · 受控工具"
kind: package-reference
status: decided
summary: "根据 Agent 身份与阶段暴露读取、编辑、Shell 和协作工具。执行前二次校验权限及参数。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# tools · 受控工具

根据 Agent 身份与阶段暴露读取、编辑、Shell 和协作工具。执行前二次校验权限及参数。

## 实现位置与公开出口

- 实现：`packages/tools/src/registry.ts`——`TOOL_REGISTRY`（35 个工具的 `name`/`title`/`category`/`description`/`detail`/`roles`/`phases`/`phaseRoles`）、`TOOL_NAMES`/`TOOL_TITLES` 再导出、`roleAllowedForTool`/`phaseAllowedForTool`/`allowedToolNamesFor`/`checkToolPermission`、`getModelToolDefs`、`schemaForTool`/`parseToolArguments`、`summarizeToolArguments`/`truncatePreview`。
- 公开出口：`@se-workflow/tools`（`src/index.ts` 重导出 `registry.ts`）。
- 依赖：`@se-workflow/contracts`（`TOOL_INPUT_SCHEMAS`/`TOOL_TITLES`/`redactSecrets` 等）与 `zod`；**不直接导入 workspace/interaction/team**。实际执行由 `apps/server/src/tool-exec.ts` 组合 `@se-workflow/workspace`（路径/文件/Shell）、`@se-workflow/interaction`（审批/表单）与 `@se-workflow/team`（消息/调度）完成；工具定义与权限矩阵只在本包。
- 调用方：`apps/server/src/runtime.ts`（`getModelToolDefs` 生成模型工具定义）、`tool-exec.ts`（`parseToolArguments`/`checkToolPermission`/`summarizeToolArguments`）、`packages/core`（执行器注入 `ToolDef`）。
- 生成目录：`docs/reference/generated/tools.md` 由 `TOOL_REGISTRY` 与 `TOOL_INPUT_SCHEMAS` 生成。

## 依赖与可见范围

通过 workspace 访问路径，通过 interaction 取得授权，通过 team 投递定向消息。实现中本包不含 I/O；权限来自工具定义时的服务端身份（`AgentRole` + `Phase`），模型参数、角色提示词和收件内容不能修改权限；`ToolDef` 的 JSON Schema 由 `TOOL_INPUT_SCHEMAS` 导出，供 `packages/llm` 的请求体使用。

## 失败与限制

每项工具结果与调用 ID 对应。Shell 结果未知时禁止自动重发，读取错误不能升级成命令权限。实现细节：`parseToolArguments` 对非法 JSON/缺字段/未知字段返回 `TOOL_INVALID_ARGS`（不执行）；`checkToolPermission` 对不存在或越权工具返回 `TOOL_FORBIDDEN` 并列出允许工具；`summarizeToolArguments` 脱敏敏感键（`apiKey`/`token`/`secret`/`password` 等）并限长（摘要 240/预览 600）；`phaseRoles` 可覆盖同阶段岗位（如 `publish_artifact` 在需求阶段仅主持人、设计阶段仅设计作者）；非执行阶段不暴露编辑与 Shell；审批、路径租约、未知命令重放由 server 与 interaction/workspace 执行，本包只提供定义与校验。工具语义补充：`read_image` 仅返回图片元数据（不传像素）；`ask_user` 可在 `clarify` 或 `propose` 发布首批方案前多轮追问且 key 唯一；`present_proposals` 保存 `recommendation` 并置 `recommended=true`；`request_decision` 选项 2～4 并保留 `evidenceRefs`；`publish_artifact` 校验并记录 `sourceRefs`；`open_topic`/`finish_round` 仅限本届 cycle 成员；`submit_task_plan`/`revise_task` 负责人仅限 orchestrator 或执行者，`ack_assignment`/`handoff` 允许 orchestrator 作为负责人；`send_message` 的执行者不能挂他人 taskId；`approval-auth` 场景中改派/修订使旧审批及旧负责人授权失效（由 server 执行，本包提供工具描述与 Schema）。

## 测试入口

- `packages/tools/tests/registry.spec.ts`（注册表完整性、A14 权限矩阵、阶段/岗位组合生成合法 JSON Schema、参数校验、摘要脱敏限长）。
- 运行：`./node_modules/.bin/vitest run packages/tools`；集成场景：`tests/integration/{approval-auth,runtime-guards,security,approvals,meeting-context}.spec.ts`；验收映射：A11、A12、A14、A15、A18、A21、A24。
- 生成与检查：改动工具声明后运行 `pnpm docs:generate`，并运行 `pnpm docs:check`。

## 验证

A14～A16、A24。覆盖拒绝、改派、互斥和中断。

[能力包索引](../README.md) · [相关规范](../../docs/reference/tools.md) · [验收矩阵](../../docs/development/acceptance.md)
