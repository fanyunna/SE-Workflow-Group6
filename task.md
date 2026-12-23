---
title: "平台重构实施任务"
kind: roadmap
status: implemented
summary: "平台重构实施任务 T01～T18 的完成状态与实际证据；与产品运行时为目标项目生成的 task.md 分开。"
---

[文档首页](README.md)　/　[完整目录](docs/README.md)　/　roadmap

# 平台重构实施任务

本表记录重构实施任务 T01～T18 的完成状态与实际证据（T 编号各出现一次）。任务源于设计阶段的实施计划；当前 TypeScript 模块化单体（Fastify + SQLite + React）主要能力已落地，验收场景 A01～A30 的追踪、自动化证据与真实缺口见 [验收矩阵与故障演练](docs/development/acceptance.md)。2026-12-23 本机最终验证：`typecheck` 0 错误、`check:boundaries` 145 文件 0 错误、`build` 成功、`test` 48 文件 / 454 用例全部通过、`start` 冒烟通过、`docs:check` 8 项 PASS、`legacy --quick` 732 条通过。真实浏览器目测/窄屏键盘 E2E 与真实模型付费请求不在自动化范围；少量未自动化细节逐条列在验收页。与产品运行时为目标项目生成的 `task.md` 分开。

| 任务 | 前置 | 主责与工作范围 | 状态与完成证据 |
|---|---|---|---|
| T01 固定现状与工程骨架 | 无 | 工程维护，根配置、apps、packages、CI | 已完成；证据：根配置（`package.json`、`pnpm-workspace.yaml`、`tsconfig.*`、`vitest.config.ts`）、`apps/`、`packages/` 14 个能力包、`scripts/check-boundaries.ts`（边界与循环检查 0 错误）、`.github/workflows/ci.yml`；旧入口仅归档于 `legacy/`（`--quick` 732 通过，作回归参照） |
| T02 公共契约 | T01 | contracts，状态、消息、事件、错误和动作 Schema | 已完成；证据：`packages/contracts/src/`（`domain/{status,common,events,actions,views,errors,api,ports,redact}.ts`、`llm.ts`）；关键非法动作与兼容夹具由 `packages/interaction/tests/forms.spec.ts`、`packages/tools/tests/registry.spec.ts`、`packages/workflow/tests/workflow.spec.ts`、`packages/storage/tests/storage.spec.ts`（列集合一致）覆盖；`contracts` 包内无独立 `tests/` 目录 |
| T03 数据与诊断 | T02 | storage、observability，实例锁、迁移、日志和 outbox | 已完成；证据：`packages/storage/src/{migrations,schema,store,instance-lock}.ts`、`packages/storage/tests/storage.spec.ts`（迁移与列一致、唯一活动运行、对象/事件/outbox、单实例锁、数据目录边界）、`packages/observability/src/index.ts`（tslog 按日文件、脱敏、级别过滤与保留天数清理）、`packages/observability/tests/logger.spec.ts`（4 用例，A21/A28：日志文件/字段/脱敏/级别/清理/降级）、`tests/integration/security.spec.ts`（A21：会话/CSRF/幂等与 SQLite 写失败返回 500 envelope、状态不变、调度恢复）；A21 已覆盖 |
| T04 本机基础服务 | T03 | apps/server、workspace，绑定、Git 和事件重放 | 已完成；证据：`apps/server/src/{app,routes,runtime,tool-exec,history-source,answers,turn-context,security,sse,errors}.ts`、`tests/integration/{golden-path,approvals,history,rework,meeting-context,tasks,security}.spec.ts`（真实 SQLite + `createApp` + SSE/HTTP）、`tests/recovery/restart.spec.ts`（A16/A02/A20）、`tests/e2e/smoke.spec.ts`（真实监听端口：静态页/会话/幂等/404/安全头）、`packages/workspace/tests/{git-baseline,path,files}.spec.ts`；`apps/server/tests/` 当前为空，HTTP 场景由上述集成/恢复/e2e 用例覆盖 |
| T05 模型适配 | T02 | llm、test-support，双协议、默认模型、用量 | 已完成；证据：`packages/llm/src/{chat,responses,factory,sse,transport,errors,credentials,url,value}.ts`、`packages/llm/tests/{chat,responses,sse}.spec.ts`、`packages/core/tests/integration-adapters.spec.ts`（真实适配器 + core 联合回放）、`packages/test-support/src/`（`FakeLlmAdapter` 与夹具）；`docs/reference/generated/config.md`（默认模型/供应商） |
| T06 页面框架 | T02 | apps/web，布局、React Flow、历史与详情 | 已完成；证据：`apps/web/src/{app,components,features,transport}/`、`apps/web/tests/`（11 个 spec、25 用例通过：`run-page`、`flow-layout`、`forms-*`、`history-*`、`sse`、`approvals`、`home`、`settings`）、`tests/e2e/smoke.spec.ts`（真实监听端口静态首页与 SPA 回退）、`apps/web/README.md`；`pnpm build`（含 `build:web`）与 `pnpm start` 冒烟本机验证通过 |
| T07 运行时与角色 | T03、T05 | core、context、agents，会话、摘要和角色库 | 已完成；证据：`packages/core/src/{run,preview,types}.ts`（`runAgentTurn`）、`packages/context/src/`、`packages/agents/src/roles.ts`；测试：`packages/core/tests/*`、`packages/context/tests/context.spec.ts`、`packages/agents/tests/agents.spec.ts` |
| T08 工具权限与 Shell | T04、T07 | tools、interaction、workspace，路径租约和审批 | 已完成；证据：`packages/tools/src/registry.ts`、`packages/interaction/src/{forms,approvals}.ts`、`packages/workspace/src/{path,files,credentials,shell}.ts`；测试：`packages/tools/tests/registry.spec.ts`、`packages/interaction/tests/{forms,approvals}.spec.ts`、`packages/workspace/tests/*`、`tests/integration/approvals.spec.ts`（A14/A15/A24：逐条审批/拒绝不启动/全部批准/命令后重扫/凭据失效）、`tests/integration/security.spec.ts`（A21）；`docs/reference/generated/tools.md` |
| T09 流程引擎与恢复 | T03、T07 | workflow/engine，单运行及命令消费 | 已完成；证据：`packages/workflow/src/{state,discussion,artifacts,review}.ts`、`apps/server/src/{runtime,answers,tool-exec}.ts`、`packages/storage/src/store.ts`（单运行事务/事件/outbox）；测试：`packages/workflow/tests/workflow.spec.ts`、`packages/storage/tests/storage.spec.ts`、`tests/integration/golden-path.spec.ts`（主线推进与恢复）、`tests/recovery/restart.spec.ts`（A16：命令启动后被杀→unknown、不自动重放、核对后继续交付；A20：SSE 续读/取消） |
| T10 探索与群聊 | T08、T09 | workflow/discussion、角色策略 | 已完成；证据：`packages/workflow/src/discussion.ts`、`packages/agents/src/roles.ts`、`apps/server/src/answers.ts`；测试：`packages/workflow/tests/workflow.spec.ts`（方案/参会者/轮次/裁决）、`packages/interaction/tests/forms.spec.ts`、`tests/integration/golden-path.spec.ts`（澄清→方案→群聊→裁决）、`tests/integration/rework.spec.ts`（A06 三轮未收敛强制裁决）、`tests/integration/meeting-context.spec.ts`（A04/A05：临时角色、断流重试、权限边界） |
| T11 规格与审查 | T10 | workflow/artifacts、review，双规格和版本 | 已完成；证据：`packages/workflow/src/{artifacts,review}.ts`、`apps/server/src/tool-exec.ts`（`publish_artifact`/`submit_review`）、`packages/workspace/src/files.ts`（规格路径保护）；测试：`packages/workflow/tests/workflow.spec.ts`、`packages/test-support/tests/fixtures.spec.ts`、`tests/integration/golden-path.spec.ts`（需求→审查→设计→计划）、`tests/integration/rework.spec.ts`（A07 需求复议 v2、A13 增量修复）、`tests/integration/tasks.spec.ts`（A08 全部忽略放行、A23 审查后对象变化重审） |
| T12 任务调度与信箱 | T08、T09 | team，DAG、派工确认、改派与唤醒 | 已完成；证据：`packages/team/src/{plan,schedule,messages,scopes}.ts`、`packages/workspace/src/{path,baseline,credentials}.ts`、`apps/server/src/tool-exec.ts`；测试：`packages/team/tests/{plan,schedule,messages,scopes}.spec.ts`、`packages/workspace/tests/{git-baseline,credentials,path}.spec.ts`、`tests/integration/golden-path.spec.ts`（派工/并行/消息/修复）、`tests/integration/tasks.spec.ts`（A10 改派/旧确认失效、A11 写范围冲突排队/外部修改/越界符号链接）；缺口：重启后未读信件仍在的恢复用例尚未自动化（见验收页） |
| T13 代码审查和交付 | T11、T12 | workflow/review、workspace/changes | 已完成；证据：`packages/workflow/src/review.ts`、`packages/workspace/src/{baseline,diff}.ts`、`apps/server/src/{runtime,tool-exec}.ts`（审查/修复/交付）；测试：`packages/workspace/tests/{git-baseline,diff}.spec.ts`、`packages/team/tests/plan.spec.ts`（fix 轮）、`tests/integration/golden-path.spec.ts`（代码审查→修复→交付）、`tests/integration/rework.spec.ts`（累计差异重审、交付不自动提交、用户原有改动仍在工作树） |
| T14 页面接入 | T06、T10、T11、T12、T13 | apps/web，按节点分批替换固定数据 | 已完成；证据：`apps/web/src/features/{runs,flow,timeline,execution,discussion,approvals,artifacts,settings,workspaces}/`、`apps/web/src/transport/`、`apps/web/tests/`（11 个 spec、25 用例通过：表单/审批/历史/SSE/运行页/设置）、`tests/e2e/smoke.spec.ts`（真实监听端口：静态页/SPA 回退、无会话 401、会话+CSRF、跨源 403、幂等重放、404、安全头）、`tests/integration/{golden-path,approvals,history,rework,meeting-context,tasks,security}.spec.ts`；缺口：真实浏览器目测/窄屏键盘 E2E 未自动化（人工项） |
| T15 运行历史查询与投影 | T03、T09 | history、storage、server，运行索引、事件投影、版本与差异 | 已完成；证据：`packages/history/src/{project,reader}.ts`、`packages/storage/src/store.ts`（历史查询/对象读取）、`apps/server/src/history-source.ts`；测试：`packages/history/tests/history.spec.ts`（纯投影、版本定位、列表筛选/分页、A26/A27）、`tests/integration/history.spec.ts`（A25～A29：跨重启、41 条记录筛选分页、v1/v2 回放、移走项目/缺失对象、活动/历史切换、回放零调用）、`apps/web/tests/history-*.spec.*` |
| T16 运行历史页面 | T06、T15 | web/history，列表筛选、序号定位、只读回放与活动入口 | 已完成；证据：`apps/web/src/features/history/{HistoryListPage,HistoryDetailPage,TimelinePanel,historyQuery}.tsx/ts`、`apps/web/src/transport/queries.ts`；测试：`apps/web/tests/{history-list,history-detail,history-query,sse,approvals}.spec.*`（历史只读回放、筛选/翻页、审批历史只读）、`tests/integration/history.spec.ts`（A25～A29）、`tests/e2e/smoke.spec.ts`（静态页/SPA 回退）；缺口：活动/历史切换的真实浏览器 E2E 未自动化（A29 接口侧已由 history.spec 覆盖） |
| T17 仓库文档系统 | T01、T02 | 应用与包说明、目录、生成器、链接与覆盖检查 | 已完成；证据：`scripts/{docs-generate,docs-check,check-links,check-boundaries}.ts`、`docs/reference/generated/{tools,events,config,persistence}.md`、`docs/reference/README.md`、`tests/integration/docs-ci.spec.ts`（9 个 A30 夹具用例）、`CONTRIBUTING.md` 文档系统命令；2026-12-23 验证：`tsx scripts/docs-check.ts`（8/8 PASS）、`tsx scripts/docs-generate.ts --check`（一致）、`tsx scripts/check-links.ts`（66 文件/383 链接/0 错误）、`tsx scripts/check-boundaries.ts`（145 文件/0 错误）；14 个能力包与 2 个应用的 README 已按实现更新 |
| T18 文档切换与发布准备 | T14、T16、T17 | scripts、docs、tests、根导航 | 已完成；证据：`docs/` 活动文档与生成目录、`docs/development/{repository,documentation,migration,acceptance}.md`、`.github/workflows/ci.yml`（typecheck → check:boundaries → build → test → 生成目录无漂移 → docs:check，另有 legacy job）、`legacy/` 与 `docs/archive/legacy/` 归档、`README.md`、`CONTRIBUTING.md`、`CHANGELOG.md`；当前测试：`tests/integration`（golden-path/approvals/history/rework/meeting-context/tasks/security/docs-ci）、`tests/recovery/restart.spec.ts`、`tests/e2e/smoke.spec.ts`、`packages/observability/tests/logger.spec.ts`、`apps/web/tests`（25 用例）；2026-12-23 本机验证：`typecheck` 0 错误、`check:boundaries` 0 错误、`build` 成功、`test` 48 文件/454 用例通过、`start` 冒烟通过、`docs:check` 8 项 PASS、`legacy --quick` 732 条通过；真实浏览器目测/窄屏键盘 E2E 与真实模型请求不在自动化范围，少量真实缺口见验收页 |

## 可并行开发

T02 后 T03、T05、T06 的目录独立。T08 与 T09 共享 T07 接口，约定接口后可并行。T10 与 T12 各自维护独立逻辑，T11 和 T13 分阶段共用 review 包。跨目录改动先指定单一负责人，并将接口变动发给依赖方。页面可在后端契约稳定后提前接入各个节点。

## 里程碑

以下为原计划里程碑口径；当前完成状态以上表证据与 [验收矩阵](docs/development/acceptance.md) 为准。

1. 完成 T01～T09 时，能在临时 Git 仓库执行一次可中断、可审计、可恢复的审批工具调用。
2. 完成 T10～T11 时，能够从模糊输入得到可读的完整需求和设计，至少一次复议成功回原会话。
3. 完成 T12～T14 时，能够并行执行、双向澄清、修复并原位交付。
4. T17 在工程骨架完成后并行建设。T15～T16 覆盖运行历史，完成 T18 后才切换默认启动入口和日常文档。保留原版资料和单独回退说明。

---

继续阅读　[验收矩阵](docs/development/acceptance.md)　·　[迁移策略](docs/development/migration.md)
