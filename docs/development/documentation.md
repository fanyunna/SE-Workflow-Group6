---
title: "文档系统与维护规则"
kind: development
status: implemented
summary: "按读者与信息归属组织文档；tools/events/config/persistence 参考页由源码声明生成，docs:check 校验 front matter、链接、索引、编号、漂移与 README 最低要求；工程决策理由记入 .agents/notes/ 并由 verify-notes 校验，治理总纲见文档治理方案。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　development

# 文档系统与维护规则

按读者与信息归属组织文档。中文是初版权威正文。新增语言时维护术语表与对应页，当前不创建空翻译文件。文档分层、唯一归属、决策留痕与阶段路线以[文档治理方案](documentation-governance.md)为总纲；本页记录现有文档地图、生成目录与检查的维护规则。

## 读者与来源

| 入口 | 主要问题 | 内容维护者 |
|---|---|---|
| 根 README.md | 项目用途、怎么开始、哪里找帮助 | 应用维护者 |
| 根 `AGENTS.md` | 每次会话的常驻规则与入口（硬约束、笔记规则、检查命令） | 文档维护者与各负责人 |
| docs/README.md | 全部文档在哪里、先读什么 | 文档维护者 |
| docs/user/ | 用户如何选择方案、裁决、查看记录、停止命令 | 产品与前端 |
| docs/requirements.md | 当前业务契约及可观察结果 | 需求负责人 |
| docs/design.md | 模块关系、关键时序和系统边界 | 架构负责人 |
| docs/subsystems/ | 运行机制、状态、副作用、失败与恢复 | 能力包维护者 |
| docs/reference/ | 接口、工具、持久化、配置与模型兼容目录 | 对应公开契约所有者 |
| docs/reference/generated/ | 由源码声明生成的工具、事件、配置与表目录 | `scripts/docs-generate.ts`（不手改） |
| packages/README.md 与各包 README | 包职责、入口、依赖、限制、模型可见行为 | 包维护者 |
| docs/development/ | 目录、迁移、测试和实施规范 | 开发与测试 |
| docs/cookbook/ | 可复现的小型改动步骤与检查结果 | 对应能力维护者 |
| docs/decisions/ | 选择原因、代价、何时重新评估 | 作决定的人 |
| docs/templates/ | 可复用的正文和记录结构 | 文档与产物服务 |
| docs/releases/ | 按版本固定的交付快照（范围、迁移、验证、已知限制） | 发布负责人 |
| `.agents/notes/` | 工程决策的为什么、备选、代价与验证（Agent Note） | 作决定/实现的人；`verify-notes` |
| `.agents/skills/` | 可复用的 Agent 工作流与专项标准（当前含 write-notes-like-deepseek） | 文档维护者；按来源记录更新 |
| docs/archive/、docs/postmortem/ | 过往证据与事故分析 | 迁移或事故负责人 |

最后一行的目录在有真实内容时建立；当前已有真实历史材料：`docs/archive/legacy/`（旧原型文档与证据，索引见 [旧版资料归档索引](../archive/legacy/README.md)）。文档目录只引用可访问文件。初版采用 decided 状态；功能有对应验收证据后才更新为 implemented；弃用时附替代页面和迁移版本。文档中描述平台的 `requirements.md` 与运行时为用户项目生成的同名文件处于不同仓库，应用数据和设计资料不能互相覆盖。决策编号与基线结论只在[重构决策记录](../decisions/README.md)定义；工程决策的为什么、备选、代价与验证记在 `.agents/notes/`，两者互链、不双写。

## 唯一归属

需求编号只在需求规格定义（`docs/requirements.md`）；状态/阶段/岗位等枚举与标题归 `packages/contracts/src/domain/status.ts`；具体 API 字段与视图归 `packages/contracts/src/domain/{api,views}.ts` 及服务端路由；调用权限归 `packages/tools/src/registry.ts` 的工具注册表（服务端执行时二次校验）；实际表结构归 `packages/storage/src/migrations.ts` 的 `MIGRATIONS`；配置默认值归 `packages/storage/src/store.ts` 的 `SeedDefaults`（生成 `config.md` 对照）；运行/阶段/审批/命令语义以 `apps/server/src/runtime.ts`、`tool-exec.ts` 与各子系统页为准。实现前这些分册是评审基准；已实现的枚举由脚本从对应源码声明生成到 `docs/reference/generated/`，手写解释与生成段分离。

## 生成目录与检查

| 生成文件 | 来源（源码声明） | 手写解释 |
|---|---|---|
| `docs/reference/generated/tools.md` | `packages/tools/src/registry.ts` 的 `TOOL_REGISTRY`/`TOOL_NAMES` 与 `packages/contracts/src/domain/actions.ts` 的 `TOOL_INPUT_SCHEMAS` | [工具目录与审批约定](../reference/tools.md) |
| `docs/reference/generated/events.md` | `packages/contracts/src/domain/events.ts` 的 `EVENT_DEFS`/`EVENT_DEF_MAP` | [事件示例](../reference/actions.md)、[API 与 SSE 目录](../reference/api.md) |
| `docs/reference/generated/config.md` | `packages/storage/src/store.ts` 的 `Store.seedDefaults`：在 `node:os` 临时数据目录 `openStore` 后读取 `listSettings()`/`listProviders()`/`listModels()`（生成后关闭并清理，不写仓库） | [设置与默认行为](../reference/configuration.md) |
| `docs/reference/generated/persistence.md` | `packages/storage/src/migrations.ts` 的 `MIGRATIONS`（建表/索引 SQL 与 `ALTER TABLE ADD COLUMN`，当前 v1→v2）；用途取自 [持久化文档](../reference/persistence.md) 的逻辑表目录与「迁移表补充说明」 | [SQLite、诊断日志和断点恢复](../reference/persistence.md) |

生成与检查命令：

- `pnpm docs:generate`：先计算再写，内容未变不写；固定排序、无时间戳、无本机绝对路径；每个生成文件末尾注明“来源：<源码相对路径>；再生成命令：pnpm docs:generate；请勿手工编辑”，并带 `generated: true` 的 front matter。
- `pnpm docs:generate --check` 或 `tsx scripts/docs-generate.ts --check`：只比较不写；缺文件、内容漂移或生成目录出现多余 `.md` 时非零退出并输出首个差异行。
- `pnpm docs:links`（`scripts/check-links.ts`）：只检查活动文档的相对链接与锚点；`pnpm docs:check`（`scripts/docs-check.ts`）复用同一逻辑并依次执行 8 项检查：
  1. front matter：`docs/**` 规范页（排除 `docs/archive/**`、README 导航页）与 `apps/*/README.md`、`packages/*/README.md` 必填 `title`/`kind`/`status`/`summary` 且非空，`status ∈ decided/implemented/archived`；生成目录带 front matter 时同样校验。
  2. 链接与锚点：扫描根 `README.md`、`CONTRIBUTING.md`、`SECURITY.md`、`task.md`、`AGENTS.md`、`docs/**`（排除 `docs/archive/**`，含生成目录）、`.agents/notes/**`（排除 `.agents/notes/archived/**`，含 `README.md`）、`.agents/skills/**`（随仓库交付的技能说明与 `PROVENANCE.md`；行内代码/代码块中的示例链接不检查）、`apps/**/README.md`、`packages/**/README.md`、`examples/**/*.md`、`legacy/README.md`；忽略代码块、外部 URL 与纯锚点；锚点校验目标 Markdown 的标题 slug、显式 `{#id}` 与 HTML `id`/`name`（slug 规则见 `scripts/check-links.ts` 文件头：中文保留、去标点转小写、空白→`-`）。
  3. 索引覆盖：`docs/<topic>/` 下每个 Markdown 页（除 README）可由所在目录/上级 README 或 `docs/README.md` 链接到达；`docs/` 顶层页由 `docs/README.md` 列出；`apps/<app>/README.md`、`packages/<pkg>/README.md` 存在并被 `apps/README.md`、`packages/README.md` 列出。
  4. 编号与追踪：`docs/requirements.md` 定义 R01～R28 各一次；`docs/development/acceptance.md` 定义 A01～A30 各一次，矩阵固定 5 列且 R/T 覆盖完整（规则见验收页顶部）；`task.md` 定义 T01～T18 各一次且完成证据非空。
  5. 生成目录漂移：重新计算 4 个文件并与 `docs/reference/generated/` 比较；修复命令 `pnpm docs:generate`。
  6. 持久化表覆盖：迁移里的表全部出现在生成文件；生成文件的表（含 `schema_migrations`）都出现在手写持久化文档；逻辑表目录/补充说明列出的表必须是真实迁移表。
  7. JSON 与测试路径：`examples/**/*.json`、根 `package.json`、根 `tsconfig*.json` 合法；包/应用 README 以 `packages|apps|tests/...spec.ts(x)` 声明的测试文件存在。
  8. 包/应用 README 最低要求：存在、非空、带 front matter、含 `## ` 小节，并包含“失败/限制”与“测试/验证”说明（导航页 `apps/README.md`、`packages/README.md` 豁免 front matter）。
- 归档与排除：`docs/archive/**`、`.agents/notes/archived/**` 与 `legacy/**` 旧文不参与活动文档链接/索引检查（旧相对链接可能失效，已在归档 README 注明；归档笔记由 `verify-notes` 单独校验封印）；`CHANGELOG.md` 历史长文不在链接扫描范围内（其当前版本段仍由维护者同步）。

上述检查全部实现于 `scripts/`，`--root <dir>` 可对夹具运行（生成内容仍从当前仓库源码计算后与 `<root>/docs/reference/generated` 比较）；A30 夹具测试见 `tests/integration/docs-ci.spec.ts`。**`docs:check` 只校验上述 8 类规则**；浏览器截图敏感信息检查、示例目标版本、浏览器 E2E 运行结果、设计/实现一致性判断不在自动检查范围，属发布前人工项。浏览器 E2E 由 `pnpm run test:browser`（Playwright + Chromium）与 CI `browser-e2e` job 独立执行，其规划、覆盖与缺口见[前端浏览器 E2E 与设计清理](frontend-e2e.md)。**Agent Notes 的目录/命名、头块/骨架/备选与归档封印不属于上述 8 项**，由 `pnpm run verify-notes` 单独检查（脚本在 `.agents/skills/write-notes-like-deepseek/scripts/`）；活跃笔记的链接仍在第 2 项统一检查，笔记树内互链两套门禁都会检查。`pnpm run verify` 在 `docs:check` 之后执行 `verify-notes`；CI 的 `verify` job 以 `fetch-depth: 0` 检出并设置 `AGENT_NOTE_ARCHIVE_BASE_REF`。治理分工与阶段路线见[文档治理方案](documentation-governance.md)。

## 包与子系统说明

包 README 至少覆盖用途、实现位置/公开接口、配置、谁调用、失败与取消、模型可见行为、权限、测试和限制。当前 14 个能力包与 `apps/server`、`apps/web` 的 README 已按实际实现补充公开出口（`src/index.ts` 导出）、调用方、失败与限制、测试入口；应用与包索引分别由 `apps/README.md`、`packages/README.md` 维护。子系统页说明多个包如何合作，列出状态与异常恢复。操作指南按目标、准备、步骤、可见结果、常见故障编写。决策记录说明动因、备选、后果和反转条件；工程决策写在 `.agents/notes/`，D 编号与基线决策在[重构决策记录](../decisions/README.md)。示例见[维护模板](../templates/maintenance.md)。

## 变更联动与检查

| 修改 | 同一变更需要一起更新 |
|---|---|
| 增加工具 | 工具 Schema、注册表、权限测试、再生工具目录（`pnpm docs:generate`）、模型体验、对应审批 UI |
| 状态或新裁决 | 状态机、API 事件、React Flow 状态、旧版本恢复、用户操作指南和用例 |
| 新供应商 | 能力矩阵、协议适配、配置目录（`config.md` 会随种子默认值变化）、流式夹具、凭据说明 |
| 表结构变化 | 迁移、数据目录、升级与备份说明、旧库恢复测试；重生成 `persistence.md` 并同步持久化文档的逻辑表目录/补充说明 |
| 审批、命令、幂等或 SSE 语义变化 | 接口/持久化/安全说明、恢复步骤、用户指南与验收证据（`approval-auth`、`runtime-guards`、`security`、`recovery`）；待批原文与脱敏边界保持一致 |
| UI 行为变化 | 状态规范、交互用例、当前截图或草图标注；前端布局/交互/可访问性变化同步 `tests/e2e/browser/` 与[前端浏览器 E2E 与设计清理](frontend-e2e.md) |
| 非平凡工程决策 | `.agents/notes/` 的 Agent Note（`proposed` 或 `implemented`）；D 基线被细化或取代时同步[重构决策记录](../decisions/README.md)互链；详见[文档治理方案](documentation-governance.md) |
| 文档治理规则、门禁或目录结构 | `AGENTS.md`、本页、[文档治理方案](documentation-governance.md)、脚本与 `docs-ci` 夹具 |
| 破坏性决定 | 决策记录、迁移步骤、变更日志、过期文档跳转；工程取舍写 Agent Note |

CI（`.github/workflows/ci.yml`）在 Node 24/26 上以完整历史检出（`fetch-depth: 0`）执行 `typecheck → check:boundaries → build → test`，随后重新生成参考目录并校验工作区无漂移（`docs:generate` + `git diff --exit-code` + 工作区状态），执行 `docs:check` 与 `pnpm run verify-notes`（归档基线取 `AGENT_NOTE_ARCHIVE_BASE_REF`）；独立 `browser-e2e` job（Node 24）安装 Chromium 并运行 `pnpm run test:browser`；另单独运行 legacy 快速测试。`build` 内部也会先执行边界检查；`pnpm verify` 为 `typecheck → build → test → docs:check → verify-notes`，本身不含浏览器 E2E。发布前检查的自动化部分由 `pnpm docs:check`、`pnpm run verify-notes` 与浏览器 E2E 覆盖；浏览器截图敏感信息检查、示例目标版本与真实浏览器人工目测尚未自动化，发布时人工核对。文档示例注明目标版本，开发计划与已完成事实分开。将一次性的修复经过放入可复现的故障记录，常设资料只保留仍然有效的行为。

## 本地参考定位

设计比对参考 DeepSeek Harness 提交 `9e7a095561`；文档治理部分另参考提交 `e018ed8b99` 的 `docs/AGENTS.md`、`.agents/notes/README.md` 与 `.agents/notes/implemented/AGENTS.md`，详见[文档治理方案](documentation-governance.md)。上游仓库为 `https://github.com/deepseek-ai/deepseek-harness`；本地只读参考目录不随仓库交付。

| 相对路径 | 借鉴内容 | 本项目的适配 |
|---|---|---|
| packages/README.zh.md | 能力组索引、包级 README | 小型能力先以模块组织，保持边界 |
| docs/AGENTS.md、docs/subsystems/README.zh.md | 文档职责分离、子系统导航 | 中文优先，保留领域分册与决策记录 |
| docs/AGENTS.md、.agents/notes/README.md、.agents/notes/implemented/AGENTS.md | 一个事实一个归属、Agent Notes 生命周期与归档 | 保留 D 台账与 Agent Notes 双轨、中文权威正文；见[文档治理方案](documentation-governance.md) |
| docs/architecture.zh.md、docs/agent-lifecycle.zh.md | 服务装配和循环生命周期 | 单一服务入口加明确端口，初版不引入插件宿主 |
| docs/tool-execution-pipeline.zh.md、packages/core/tool-registry-native/ | 作用域、执行流水线和事件 | 阶段与身份双校验，Shell 全部进入可审计流程 |
| packages/team/、packages/subagent/ | 分离任务归属与消息能力 | 引入任务版本、问题回复和确认派工 |
| packages/compaction/、packages/fs/fs-observation-policy/ | 压缩与写前观察 | 保留裁决、临时角色和共享目录冲突检测 |
| scripts/gen-tool-catalog.ts、gen-config-catalog.ts、gen-persistence-catalog.ts | 从声明派生参考目录 | 本仓库由 `scripts/docs-generate.ts` 与 `scripts/docs-check.ts` 实现；手写解释独立维护 |

## 随仓库交付的最低要求

根 README 只列实际已可用的能力、首次启动和文档入口。docs/README.md 是跨目录索引，apps/README.md 和 packages/README.md 分别负责可执行应用与能力包。每个应用和每个能力包都有自己的 README，且已按实际实现补充实现位置、公开出口、调用方、失败与限制、测试入口。每个主题目录的 README 列出相关页面及用途。使用者从总目录至目标规则最多经过两级导航。

| 资料 | 生命周期 | 责任位置 |
|---|---|---|
| 源码和仓库文档 | 随 Git 版本演进，发布时对齐同一提交 | README、apps、packages、docs |
| 目标项目公开交付物 | 按业务运行创建和修订 | 绑定项目中的需求、设计和任务文件 |
| 运行历史 | 本机长期保留，解除绑定仍可读 | SQLite 与受限对象目录 |
| 诊断记录 | 默认 14 天，按天或体积轮转 | tslog 日志目录 |

### 文档变更示例

增加“按运行状态筛选”时，先在需求表查 R26，再更新对应接口、history 查询契约、历史使用指南、前端规范和验收场景。若过滤字段来自新枚举，还要更新协议声明并重新生成目录。新增字段不得凭空填充旧数据。PR 应给出样例请求、空状态和旧记录验证结果。

### 发布检查

1. `pnpm docs:generate` 仅读取可信源码声明和迁移元数据，输出工具、事件、配置与数据库参考；排序固定，不带时间和用户路径。已生成文件提交在 `docs/reference/generated/`。
2. `pnpm docs:check` 对照工作区清单逐一检查 apps/* 和 packages/* 的包说明及索引，排除构建产物、外部依赖与归档目录；校验 Markdown 链接、锚点、结构、编号、示例和生成内容；报告文件、行号与修复提示。
3. 除导航页与历史材料外，规范分册页首使用 title、kind、status、summary。decided 表示已定设计，implemented 需附对应验收证据，历史文档使用 archived。根目录与主题 README 作为导航页可省略页首；包/应用 README 已带 front matter。
4. CI 用干净检出重新生成/比较生成目录，比较已追踪内容并拦截多余生成文件。存在差异、活动模块孤立、验收编号缺失或链接无效时停止发布。文档调整与功能变更同一提交审阅。
5. 发布时按版本保留文档快照入口和变更说明（当前快照：[1.0.0 发布快照](../releases/1.0.0.md)）。旧规格迁入 archive 后，当前索引保留历史入口（见 [旧版资料归档索引](../archive/legacy/README.md)），旧文案不能作为当前操作指南。
