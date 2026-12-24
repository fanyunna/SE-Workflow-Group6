---
title: "文档治理方案"
kind: development
status: implemented
summary: "文档分层与唯一归属、产品决策与工程笔记双轨、Agent Notes 的写作与归档规则、本地门禁、维护责任与落地边界。"
---

[文档首页](../../README.md)　/　[完整目录](../README.md)　/　development

# 文档治理方案

本页规定本仓库文档“谁负责、写在哪里、为什么写、如何被检查、何时归档”，是 [文档系统与维护规则](documentation.md) 的上层治理约定：`documentation.md` 继续负责目录结构、front matter、生成目录与 `docs:check` 的 8 项检查细节；本页负责分层原则、两类决策记录、Agent Notes、门禁边界、维护责任与迁移落地。常驻规则见 [AGENTS.md](../../AGENTS.md)，Agent Notes 的完整写作方法见项目级安装的 [write-notes-like-deepseek SKILL](../../.agents/skills/write-notes-like-deepseek/SKILL.md) 与 [.agents/notes/README.md](../../.agents/notes/README.md)。

本方案吸收了两处外部实践：DeepSeek Harness 的文档分层与“一个事实一个归属”（参考 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 提交 `e018ed8b99` 的 `docs/AGENTS.md` 与 `.agents/notes/README.md`），以及 [write-notes-like-deepseek](https://github.com/czm15053/write-notes-like-deepseek) 的决策笔记结构与脚本门禁（安装提交与来源见 [PROVENANCE](../../.agents/skills/write-notes-like-deepseek/PROVENANCE.md)）。适配原则：保留本项目的中文权威正文、`docs/decisions/README.md` 与 `.agents/notes/` 双轨、`docs:check` 8 项规则与 GitHub PR 流程；不照搬本仓库当前不需要的插件体系、双语配对、文档字数预算与 JSDoc 门禁。

## 一　治理原则

1. **写当前状态，历史归位。** 正文只描述“现在是什么、为什么这样、怎样使用”；变更经过放 `CHANGELOG.md`，版本快照放 `docs/releases/`，决策理由放 [决策记录](../decisions/README.md) 或 `.agents/notes/`，事故与旧资料放 `docs/archive/`。不在正文里写“已实现！”“未来将……”之类的进度标记，状态只由 front matter 的 `status` 与验收证据表达。
2. **一个事实一个归属。** 同一事实只在职责所属的那一层维护；其他页面用相对链接指向归属页。同一规则、同一个枚举或同一张表不在多处复制维护。
3. **两类决策分轨。** 产品与设计基线（做什么、定了什么、何时重新评估）记在 [重构决策记录](../decisions/README.md)；工程决策的为什么、备选、代价与验证缺口记在 `.agents/notes/`。两者互链、不双写；`D` 编号只在决策记录定义。
4. **机器可查的规则接进门禁。** 能机械检查的纪律交给 `scripts/docs-check.ts`、`scripts/check-links.ts`、`scripts/docs-generate.ts` 与 `pnpm run verify-notes`；散文只负责提醒。门禁失败时修根因，不删断言、不迁就实现。
5. **改文档与改代码同一提交。** 行为、接口、状态、审批、持久化、前端交互或文档结构变化时，对应文档、生成目录、验收证据、测试与 Agent Note 随代码一起审阅，不留给“以后补”。
6. **如实记录。** 只写实际运行过的检查与真实数字；未自动化、未实现、未运行的缺口保留为“缺口/限制”，不写成已通过。验收口径以 [验收矩阵与故障演练](acceptance.md) 为准。
7. **中文是权威正文。** 代码、命令、专有名词与协议字段保留原文；当前不建双语页。若未来需要翻译，先定术语表与配对规则，再建真实对应页，不建空翻译文件。
8. **验证事实有唯一来源。** 当前验证结果与测试计数以 [验收矩阵与故障演练](acceptance.md) 的“当前已运行记录”为准；复跑后先更新该表，再同步 `README.md`、`CONTRIBUTING.md`、`task.md`、`docs/development/frontend-e2e.md` 与当前版本的发布快照等摘要页。`CHANGELOG.md` 的既有批次按历史记录不回溯改写；阶段 2 会把摘要页中重复的逐项计数收敛为引用或必要摘要。

## 二　文档分层与归属

| 层 | 位置 | 负责什么 | 不放什么 |
|---|---|---|---|
| Agent 常驻规则 | [AGENTS.md](../../AGENTS.md) | 每次会话都需要的短规则：先读什么、命令、硬约束、留笔记与提交要求；每条链接到归属页 | 大段正文、故事、操作步骤、复述下游页面内容 |
| 仓库入口 | [README.md](../../README.md)、[CONTRIBUTING.md](../../CONTRIBUTING.md)、[SECURITY.md](../../SECURITY.md) | 项目用途与首次启动、贡献与提交规范、安全边界与漏洞报告 | 机制细节、逐条接口表、历史流水账 |
| 文档导航 | [docs/README.md](../README.md)、各级 `README.md`、[apps/README.md](../../apps/README.md)、[packages/README.md](../../packages/README.md) | 目录索引、先读什么、每页用途；新页面必须从此可达 | 规范正文、复制的枚举列表 |
| 产品与设计基线 | [requirements.md](../requirements.md)、[design.md](../design.md)、[frontend.md](../frontend.md)、[决策记录](../decisions/README.md)、`docs/user/` | 业务范围 R01～R28、模块关系与边界、交互与视觉规范、D 决策与重新评估条件、用户操作路径 | 工程实现细节与测试走查；已过时的方案（移入归档） |
| 机制参考 | `docs/subsystems/`、`docs/reference/`、`apps/*/README.md`、`packages/*/README.md` | 运行机制、状态与副作用、接口/工具/持久化/配置参考、各包契约、配置、失败与限制、测试入口 | 放在这里的产品需求、跨编号决策、未实现能力冒充现状 |
| 生成目录 | `docs/reference/generated/` | 由 `pnpm docs:generate` 从工具注册表、事件定义、配置种子与迁移声明生成的目录 | 手改内容；生成器未覆盖的手写说明留在对应手写页 |
| 工程过程 | `docs/development/`、`docs/cookbook/`、`docs/templates/`、`examples/` | 仓库目录与边界、迁移、验收矩阵、E2E 与设计清理、文档治理、可复现改动步骤、模板与脱敏示例 | 产品基线、已完成的实施计划流水账 |
| 工程决策笔记 | `.agents/notes/` | 为什么这样改、放弃过什么、代价、验证与缺口；`implemented/` 与代码同步；`archived/` 冻结历史 | 产品 D 编号、迁移计划与验收清单（`implemented/` 中禁止）、机械改动的流水记录 |
| 可复用技能 | `.agents/skills/` | 上游或项目维护的 Agent 工作流与检查脚本；[PROVENANCE](../../.agents/skills/write-notes-like-deepseek/PROVENANCE.md) 记录来源与适配 | 产品契约正文、对上游脚本的静默改写 |
| 发布与历史 | [CHANGELOG.md](../../CHANGELOG.md)、`docs/releases/`、`docs/archive/` | 按交付批次的变化、版本能力与验证快照、旧资料只读归档 | 作为当前操作指南或验收证据使用旧归档 |

放置判定按问题性质走：

| 你要写的内容 | 归属 |
|---|---|
| “现在系统怎么运行/字段是什么/怎么操作” | 对应机制参考、用户指南或所属包 README；先找现有归属页就地更新 |
| “为什么选 A 不选 B、代价是什么、验证到哪” | `.agents/notes/`（新建或更新同主题笔记） |
| “产品范围/设计基线定了什么、何时重评” | [决策记录](../decisions/README.md)；工程理由链接到对应 Agent Note |
| “怎么完成一次具体改动” | `docs/cookbook/`；验收与证据在 [验收矩阵与故障演练](acceptance.md) |
| “某次交付包含什么、验证数字” | [CHANGELOG.md](../../CHANGELOG.md) 与 `docs/releases/` |
| “这个旧方案/旧文档不再有效” | 迁入 `docs/archive/`（旧文档）或 `pnpm run archive-note`（旧笔记），并在当前页留替代链接 |
| 单次审计草稿、截图、临时脚本、本机日志 | `test-results/` 等已忽略路径（不提交）；结论与证据沉淀后再写入跟踪文档 |

同一内容若已在归属页存在，其他页面只写一句上下文并链接，不复述大段规则、编号表或生成目录。`docs/development/documentation.md` 的读者/来源表与变更联动表继续有效；本页补充治理判断与责任。

单点事实归属（新增或修改时只改归属页，其他页面链接或保留必要摘要；两处冲突时以归属页为准，并在同一变更中修正另一处）：

| 事实 | 唯一归属 |
|---|---|
| 根命令、脚本与 `verify` 链 | [README.md](../../README.md) 根脚本表与 `package.json`（`AGENTS.md` 只列常用命令） |
| 贡献流程、提交格式与提交前检查 | [CONTRIBUTING.md](../../CONTRIBUTING.md) |
| 文档分层、决策双轨、Agent Notes 规则、责任与门禁边界 | 本页 |
| 文档地图、生成目录、8 项检查细节与变更联动表 | [文档系统与维护规则](documentation.md) |
| 当前验证结果与测试计数 | [验收矩阵与故障演练](acceptance.md) 的“当前已运行记录” |
| D 编号与产品/设计基线 | [决策记录](../decisions/README.md) |
| 工程决策的为什么、备选、代价与验证 | `.agents/notes/` 对应笔记 |

## 三　两类决策记录的分工

- **产品与设计基线（`docs/decisions/README.md`）**：记录 D 编号、决定、原因与后果、重新评估条件。D01～D06、D12～D13 是用户要求，其余是本版已定的设计选择；决定生效与实现进度分开记录。只有真正改变产品基线时才新增或改写 D 行；实现细节变化不改 D，改为更新对应说明页或 Agent Note。
- **工程决策笔记（`.agents/notes/`）**：记录为什么这样实现、考虑过哪些对手方案、放弃了什么、代价与验证缺口；它解释源码、工具链、测试策略与流程，不定义产品基线。笔记与代码同批更新；事实（路径、符号、默认值）就地更新，决定或理由翻转时新建一篇并互链。
- **两者同时成立**：先在决策记录写清用户可见的基线与重评条件，再用 Agent Note 记录工程取舍；两边用相对链接互指，不复制全文。`D` 编号只在决策记录定义，Agent Note 不分配 D 编号。
- **D 基线的修订与退休**：D 行只做事实性补充（证据、实现链接、重评条件澄清）；推翻或替换某条基线时新增 D 行说明新决定，旧行保留并标注“被 Dxx 取代”，不删除、不重用编号，也不把旧行改写成反面。产品基线退休后的旧文档按归档规则处理。
- D 编号的唯一性与“只在决策记录定义”目前由评审把关，未接机械校验（`docs:check` 第 4 项只查 R/A/T）；是否增加检查列入阶段 3 重评。

## 四　Agent Notes 规则

完整规则、模板与分类判据以上游 [SKILL.md](../../.agents/skills/write-notes-like-deepseek/SKILL.md) 及 `references/` 为准；本节只列本项目落地时必须遵守的部分，避免与上游双写。

### 4.1 什么时候写

非平凡改动必须留笔记：改了**行为**、**架构**、**跨文件契约**、**流程与工具链**、**测试策略**，或**落盘/网络/配置格式**，以及其他维护者日后可能重访的决定。写之前先想清楚这篇笔记守住哪个方向：往前看（立新规与不变量）、往回看（为看不见的约束做的妥协）、做减法（收窄暴露面并写清退出条件）。窄范围的纯机械改动——样式调整、格式化、错别字、无歧义重命名、不改行为的依赖补丁、常规 CRUD、单模块内看 diff 即懂的修复——不立笔记，直接改代码。

典型触发信号：拍板新路线、比较中选择其一、同一段理由被解释第二遍、事故复盘后补规则、删除或废弃能力、新增跨模块契约。判不准时从严；既有笔记已拥有该决定时，更新旧笔记而不是新建重复篇。产品基线选择走决策记录（见上一节），不拿 Agent Note 替代。

### 4.2 写之前检索

先查历史约束，再动手：

1. 按分类树直切目录（架构看 `implemented/architecture/`，避坑看 `rejected/`，门禁与流程看 `process/`，测试看 `testing/`）。
2. 关键词全局检索（带 `--hidden` 并排除冻结归档）：
   ```bash
   rg --hidden --glob '!.agents/notes/archived/**' "<机制名或关键词>" .agents/notes/
   ```
3. 代码或模块 README 中若已有 `// Note: ... 见 .agents/notes/...` 锚点，顺链接读；不要为检索专门补锚点。
4. 同步查看 [决策记录](../decisions/README.md) 与相关子系统/参考页，确认不是产品基线或已在别处记录的事实。

每篇新笔记落盘时当场审计同主题旧笔记：无关、部分重叠（互链）、完全吸收（删或归档）、过时提案（转为 rejected 或删除）四类分别处理，不把大扫除留到以后。`pnpm run notes:anchors` 可对代码锚点做双向软检查，不阻塞门禁。

### 4.3 路径、生命周期与类别

- 路径即身份：`.agents/notes/{lifecycle}/{class}/yyyy-mm-dd-topic.md`；日期是首次提出日。
- `proposed/`：已有方案、尚未落地；写清问题、提案、备选、验收标准与风险。
- `implemented/`：已落地并与实际代码同步；写现在时，`## Proposal`、`## Plan`、`## Migration plan`、`## Acceptance criteria` 等提案态标题不得出现。
- `rejected/`：审慎否掉且能防止重犯的提案；`Status: rejected — <一句话原因>`。没有防坑价值的被否记录直接删除。
- `archived/`：已完成且未来指导价值低的 implemented 记录；冻结不可改，由归档脚本维护。
- `class` 固定为 `feature`、`bug-fix`、`simplification`、`architecture`、`process`、`testing` 六类；新增类别必须同时修改检查脚本与文档。`refactor` 不单列：可观察行为变了归对应类，没变归 `simplification`。
- 不建 `.agents/notes/INDEX.md`；按目录浏览或检索。

### 4.4 文件格式

前三行固定，正文用简体中文：

```markdown
# Agent Note: <标题>

Status: implemented
```

`implemented` 骨架：`## Problem` → `## Decision`（现在时）→ 可选自由节（机制名、契约、时序）→ `## Alternatives considered` → `## Consequences`（代价与收益并写），可附 `## Verification`。`## Alternatives considered` 必填，只记录真实考虑过的对手方案，先写它最强的理由再说明为何不用；当时确实没有备选时保留节标题并写“无”，不为凑数编造。`simplification` 的后果必须写清取舍的已知上限与重新评估信号。模板见 [implemented](../../.agents/skills/write-notes-like-deepseek/templates/implemented.md)、[proposed](../../.agents/skills/write-notes-like-deepseek/templates/proposed.md)、[rejected](../../.agents/skills/write-notes-like-deepseek/templates/rejected.md)。

### 4.5 更新、取代与归档

- 事实变化（路径、符号、默认值、机制名）就地更新归属笔记，不追加变更流水账。
- 决定或理由翻转：新建一篇并互链，禁止把旧笔记的 `## Decision` 改写成反面，也不靠 git 历史当旧理由的唯一副本。
- 新方案完全取代旧方案：新笔记先承继旧篇全部独特理由、备选、后果与验证缺口，修完入站链接后再归档旧篇；部分取代则双方保留并互链。
- 归档只能用 `pnpm run archive-note -- <笔记路径> [--superseded-by <新笔记>]`，由脚本插入 `Archived:` 行、更新 `archived/manifest.json` 封印，并列出活跃笔记中的入站链接供修复（不改写 `docs/` 链接，移动后由 `docs:check` 捕获断链或人工修复）；不要手工移动或修改 `archived/`。归档笔记冻结，不再作为当前权威，只可被有意引用历史。
- 归档封印只增不减：已进入 `archived/` 的笔记不删除、不改写，也不从 `manifest.json` 移除条目（安装的 `verify-archived-agent-notes` 会把删除条目判为 `removed relative to <baseRef>`）。删除只允许发生在归档之前：确认无入站链接、无独立理由且内容只涉及小型界面调整或纯机械改动时才可删除；普通局部修复、性能、新能力或实质行为决定不因实现体量小而被删。

## 五　写作与内容标准

- **正文写当前状态**：用现在时描述机制、契约、失败、时机、所有权与安全后果；历史放 `CHANGELOG.md`、决策记录、Agent Notes 或 `docs/releases/`。不写实现步骤走查、测试过程叙述、评审对话与“后来改成……”式追述。
- **删除冗余与空话**：同一规则只写一次；不复述生成目录、源码枚举、测试清单或相邻页已经写过的完整表格；不堆“注意”“重要”等强调；保留安全、只读、不可逆后果与权限边界等必要提示，每个区域一次即可。
- **一段一个物理行**：新增或改动的正文段落采用一段一个物理行，交给编辑器软换行；列表、表格与代码块保持原格式。该规则当前由评审把关，未接自动检查。
- **链接规范**：使用仓库内相对 Markdown 链接；锚点使用目标页现有标题 slug 或显式 `{#id}`；正文引用当前文件不带行号；历史引用使用版本或提交说明。外部链接注明来源；本机只读参考目录只用于核对，不随仓库交付；正文引用上游材料时写仓库 URL 与提交说明，不写本机绝对路径或失效的外部路径链接。
- **结构要求**：`docs/**` 规范页与包/应用 README 使用 front matter（`title`、`kind`、`status`、`summary`）；`status` 取 `decided` / `implemented` / `archived`，`implemented` 须有对应验收证据；新页面加入所在目录 README 或总目录；不手改 `docs/reference/generated/`。
- **编号唯一**：R01～R28 只在 [requirements.md](../requirements.md) 定义，A01～A30 与追踪只在 [验收矩阵与故障演练](acceptance.md) 定义，T01～T18 只在 [task.md](../../task.md) 定义，D 编号只在 [决策记录](../decisions/README.md) 定义；其他页面用链接引用。
- **示例与版本**：用户示例与模板使用脱敏的实验室预约场景，任务编号与 [docs/templates/artifacts.md](../templates/artifacts.md) 保持一致；示例注明适用版本，不把示例当成实测记录。
- **文档与实现不一致时**：实现是事实来源；先确认测试与验收证据，再更新文档、生成目录与验收页；未实现的能力写成“缺口/未实现”，不按设计稿写成现状。

## 六　门禁、命令与本地验证

| 命令 | 检查什么 | 失败意味着 |
|---|---|---|
| `pnpm docs:generate` | 从工具注册表、事件定义、配置种子与迁移声明生成 `docs/reference/generated/{tools,events,config,persistence}.md` | 生成器或源码声明有问题；不要手改生成结果 |
| `pnpm run docs:check`（`pnpm docs:check`） | front matter、活动文档链接与锚点、索引覆盖、R/A/T 编号与追踪、生成目录漂移、持久化表覆盖、JSON 与 README 测试路径、包/应用 README 最低要求共 8 项 | 文档结构、链接、编号或证据口径不合规；详见 [文档系统与维护规则](documentation.md) |
| `pnpm run docs:links` | 仅活动文档的相对链接与锚点（`check-links` 可直接调用） | 出现断链、坏锚点或越界链接；修复路径或同步索引 |
| `pnpm run verify-notes` | 依次运行笔记树（目录/类别/命名/笔记间相对链接）、格式（头块/状态/必备节/备选/implemented 禁用提案标题）、归档封印（头布局/manifest 哈希/只增不改）三线校验 | 笔记结构或归档被改动；按输出修复，归档走脚本 |
| `pnpm run archive-note -- <path>` | 归档一篇 implemented 笔记：插入 `Archived:`、更新封印、列出活跃笔记中的入站链接；可配合 `--superseded-by` 在替代笔记写互链 | 归档前置条件或入站链接未处理完；入站死链另由 `docs:check` 捕获 |
| `pnpm run notes:board` / `notes:anchors` | 自动创建 `test-results/` 并生成 `test-results/notes-board.html`；软检查代码中的 `// Note:` 锚点 | 仅本地辅助，失败不阻塞门禁；`notes:anchors` 列出无锚点笔记只是提示，不必补锚点 |
| `pnpm run verify` | `typecheck`（host + client + browser）→ `build`（含边界检查）→ `test` → `docs:check` → `verify-notes` | 任一环节失败即不可声称通过；修根因后重跑 |
| `pnpm run test:browser` | Playwright Chromium 浏览器 E2E（先构建 Web，8 个 spec / 25 条用例） | 布局、交互或可访问性回归；与 `verify` 分离，见 [前端浏览器 E2E 与设计清理](frontend-e2e.md) |

`docs:check` 的链接扫描范围为根 `README.md`、`CONTRIBUTING.md`、`SECURITY.md`、`task.md`、`AGENTS.md`、`docs/**`（排除 `docs/archive/**`）、`.agents/notes/**`（排除 `archived/**`）、`.agents/skills/**`（技能说明与 `PROVENANCE.md`；行内代码/代码块中的示例链接不检查）、`apps/**/README.md`、`packages/**/README.md`、`examples/**/*.md`；不扫描 `docs/archive/**`、`.agents/notes/archived/**`、`CHANGELOG.md` 历史长文。链接统一由 `docs:check` 第 2 项检查（含活跃笔记与技能的链接）；`verify-notes` 另查笔记目录/命名、头块/骨架/备选、归档封印与笔记树内相对链接；两者互不替代。

本仓库当前**不提供托管 CI**，也不保留 `.github/workflows/`：发布前在本地干净工作区运行 `pnpm run verify`（`typecheck → check:boundaries → build → test → docs:check → verify-notes`）、`pnpm run docs:generate --check`（重新生成并比较已追踪内容、拦截多余生成文件）与 `pnpm run test:browser`（Node 24 环境，需 Chromium；可设置 `SEW_E2E_OUTPUT_DIR`/`SEW_E2E_REPORT` 隔离输出）。`verify-notes` 的归档基线本地默认对照 `HEAD`，需要与变更前提交对照时手动设置 `AGENT_NOTE_ARCHIVE_BASE_REF`（覆盖完整历史时使用完整 git 历史）；无 git、基线 ref 不可读取或基线尚无 `manifest.json` 时降级为磁盘哈希与头布局校验。若未来重新接入 CI，可复用上述命令并保持完整历史检出；当前分支保护与必需检查需在外部平台按实际配置维护。任何门禁失败都应修复后重跑，不跳过、不删除断言、不修改门禁来迁就实现。

自动检查不能替代人工判断的部分：设计是否真的按规范实现、字段语义是否与文档一致、验收证据是否对应真实行为、备选方案是否写的是真实权衡、截图是否含敏感信息、真实浏览器目测与断网重连体验。这些由 PR 评审与发布前人工检查负责，并在验收页如实标注。

## 七　维护流程与责任

### 7.1 一次非平凡改动的流程

1. **动手前**：读 [AGENTS.md](../../AGENTS.md) 与目标领域文档；按 §4.2 检索 `.agents/notes/` 和 [决策记录](../decisions/README.md)；确认归属页、需要更新的生成目录/验收证据/测试；决定是否新建或更新 Agent Note（判不准从严）。
2. **改动中**：代码、测试、文档、生成目录、验收证据、`task.md` 与 Agent Note 同步修改；新增页面加入索引；产品基线变化走决策记录；生成目录用 `pnpm docs:generate` 重算。
3. **提交前**：运行 `pnpm run docs:check`、`pnpm run verify-notes`（或完整 `pnpm run verify`）；涉及前端布局/交互/可访问性时运行 `pnpm run test:browser`；涉及迁移/审批/幂等/SSE/恢复时运行对应集成或恢复用例；核对 `git status` 与 `git diff --cached`，不夹带 `test-results/`、截图、数据库、日志或无关改动。
4. **提交**：按 `type(scope) : subject`（冒号前后空格、中文 subject、结尾不加句号）；正文写清为什么、改了什么、怎么验证，涉及界面/状态/审批附验收编号与验证命令；笔记与代码/文档同提交。
5. **评审**：按 [PR 模板](../../.github/pull_request_template.md) 核对一个事实一个归属、链接与索引、R/A/T/D 编号、证据与缺口、Agent Note 的备选与后果、D 与 Note 互链且不双写、归档是否被触发；检查未运行项是否被误写成已通过。
6. **发布时**：更新 `CHANGELOG.md` 与 `docs/releases/<version>.md`；旧文档移入 `docs/archive/` 并保留索引入口；已无当前指导价值且完成使命的 implemented 笔记用 `pnpm run archive-note` 归档；重新核对 `pnpm verify` 与浏览器 E2E 结果并如实写入。

### 7.2 责任分工

| 文档范围 | 维护责任 | 触发时机 |
|---|---|---|
| `AGENTS.md`、`README.md`、`CONTRIBUTING.md`、`SECURITY.md`、`docs/README.md` | 工程/流程维护者 | 常驻规则、入口、命令、提交与安全边界变化 |
| `docs/requirements.md`、`docs/design.md`、`docs/frontend.md`、`docs/decisions/README.md` | 产品、设计与架构负责人 | 范围、基线、视觉规范或重评条件变化 |
| `docs/subsystems/`、`docs/reference/`、`packages/*/README.md`、`apps/*/README.md` | 对应能力包与契约所有者 | 机制、接口、工具、配置、持久化、权限或测试入口变化 |
| `docs/reference/generated/` | `scripts/docs-generate.ts`（不手改） | 源码声明或迁移变化后重生成 |
| `docs/user/`、`docs/cookbook/`、`docs/templates/`、`examples/` | 产品/前端与对应能力维护者 | 操作路径、示例、模板或步骤变化 |
| `docs/development/`（含验收页与 E2E/设计清理页） | 开发与测试维护者 | 流程、测试策略、验收证据、设计清理与缺口变化 |
| `.agents/notes/` | 改动作者（Lead 与协作者），评审者复核 | 每次非平凡改动；事实就地更新，决定翻转新建 |
| `.agents/skills/` 与 `PROVENANCE.md` | 流程维护者 | 安装或更新技能副本；不静默改写上游脚本 |
| `CHANGELOG.md`、`docs/releases/` | 发布负责人 | 交付批次与版本发布 |
| `docs/archive/`、`.agents/notes/archived/` | 迁移/归档操作者（归档后只读） | 旧资料归档；仅通过归档脚本或明确的归档提交 |

`docs/development/documentation.md` 中的“变更联动与检查”表仍是代码/文档联动的唯一执行清单（`CONTRIBUTING.md` 只链接该表）；新增 `AGENTS.md`、`.agents/notes/`、`.agents/skills/` 或门禁脚本时，同步更新该表与本页。责任表中的角色由当前仓库维护者承担；人员或分工变化时更新本表或在 PR 说明，不留下无主文档。新增/修改命令或门禁时按固定清单同步：`package.json`、[README.md](../../README.md) 根脚本表、[AGENTS.md](../../AGENTS.md) 常用命令、[CONTRIBUTING.md](../../CONTRIBUTING.md) 本地开发/提交前检查、[documentation.md](documentation.md) 命令与本地验证段、本页门禁表、[frontend-e2e.md](frontend-e2e.md) 的 `verify` 关系行（若涉及浏览器）、`tests/integration/docs-ci.spec.ts` 夹具与[验收矩阵与故障演练](acceptance.md)的当前已运行记录；验证数字只按验收页事实来源同步摘要页。

## 八　落地路线与当前状态

治理按阶段推进，避免一次性引入超出文档规模的门禁。阶段 0 与阶段 1 随本方案落地；阶段 2 与阶段 3 是后续可选工作，触发条件写清，未完成前不写成已做。

### 8.1 阶段 0：治理基座（已完成）

- 项目级安装 write-notes-like-deepseek：`.agents/skills/write-notes-like-deepseek/` 与上游提交 `72573a5b179de7798bbb7c4aeacdc0df6bf62439` 一致（未改写脚本，仅新增 [PROVENANCE.md](../../.agents/skills/write-notes-like-deepseek/PROVENANCE.md) 说明来源与适配）；根 `CLAUDE.md` 指向 `AGENTS.md`，DSH 等运行时按项目技能根 `.agents/skills/` 发现该技能。
- 新增 [AGENTS.md](../../AGENTS.md) 常驻规则与 [.agents/notes/README.md](../../.agents/notes/README.md) 目录说明；`package.json` 接入 `verify-notes`、`archive-note`、`notes:board`、`notes:anchors`，并把 `verify-notes` 纳入 `pnpm run verify`；门禁在本地执行（仓库不提供托管 CI）。
- `scripts/check-links.ts` 与 `scripts/docs-check.ts` 的链接检查范围扩展到 `AGENTS.md`、`.agents/notes/**`（排除 `archived/**`）与 `.agents/skills/**`；`tests/integration/docs-ci.spec.ts` 增加对应夹具（`AGENTS.md`/活跃笔记/技能断链被拦截、归档笔记豁免、Agent Notes 的 format/tree 反例、归档流程与归档篡改检测、关键治理文件存在性守卫），证明门禁会拒绝坏输入。
- 新增 [`.github/pull_request_template.md`](../../.github/pull_request_template.md)：PR 描述需写明为什么、改了什么、实际运行的验证与未运行缺口，并勾选 Agent Note、D/Note 互链、生成目录与归档边界等检查项。
- 本方案与 [文档系统与维护规则](documentation.md) 分工：本页管分层、决策双轨、笔记规则、门禁边界、责任与落地路线；`documentation.md` 管目录、生成、8 项检查与发布检查细节；[决策记录](../decisions/README.md) 的 D 行与相关 Agent Note 互链。

### 8.2 阶段 1：决策回填与互链（近期改动已回填，早期条目按需处理）

- 为上线前已完成的非平凡改动补记 Agent Notes（首次提出日按 2026-12-24 记录）：[文档与 Agent Notes 治理](../../.agents/notes/implemented/process/2026-12-24-agent-notes-and-documentation-governance.md)、[Playwright 浏览器 E2E](../../.agents/notes/implemented/testing/2026-12-24-playwright-browser-e2e.md)、[前端设计清理](../../.agents/notes/implemented/simplification/2026-12-24-frontend-design-cleanup.md)、[时间线向前分页](../../.agents/notes/implemented/bug-fix/2026-12-24-history-timeline-forward-paging.md)、[角色模型覆盖](../../.agents/notes/implemented/feature/2026-12-24-role-model-override.md)、[审批恢复与凭据视图修复](../../.agents/notes/implemented/bug-fix/2026-12-24-approval-recovery-and-credential-view.md)、[移除重构前旧代码与本地 .agent 产物](../../.agents/notes/implemented/simplification/2026-12-24-remove-pre-refactor-legacy-and-local-agent.md)。
- 更早的 D 条目：自 2026-12-24 起，[决策记录](../decisions/README.md) 已在 D06、D09、D12、D15、D17、D18、D19 行加上相关 Note 或治理页链接，其余条目（D07/D08/D11/D14/D16 等）由现有需求、设计、子系统与验收页面承载；后续修改相关实现时若产生新的工程取舍，再写或更新对应 Agent Note 并在 D 行保留链接，不为补齐格式而批量改写旧文档。
- `docs/decisions/README.md` 与 `docs/subsystems/*.md` 的 `status` 维持原状：前者是产品基线（`decided` 表示已定设计，不代表未实现），后者待有对应验收证据时再改；本轮不改变产品基线。

### 8.3 阶段 2：验证事实与计数收敛（待做）

- 现状：测试计数与验证结果同时出现在 `README.md`、`CONTRIBUTING.md`、`task.md`、`docs/development/acceptance.md`、`docs/development/frontend-e2e.md`、`docs/development/repository.md`、`apps/server/README.md`、`docs/releases/1.0.0.md` 与 `CHANGELOG.md`，复跑后需要同步多处，存在漂移风险。
- 已生效的规则：验收页“当前已运行记录”是当前验证结果的事实来源；复跑后先更新该表，再同步摘要页；`CHANGELOG.md` 既有批次不回溯改写，当前版本的发布快照随本次发布同步验证记录。
- 待做：逐步把摘要页中的逐项计数收敛为指向验收页的引用或必要摘要（保留与验收结论直接相关的数字），减少手工同步面；本轮不做全量改写，避免把计数搬迁与治理落地混在一起。
- 触发条件：连续两次复跑出现摘要页数字不一致，或摘要页数量继续增长时，优先推进该项。

### 8.4 阶段 3：重型门禁与文档扩展（按触发条件）

| 未采用项 | 当前做法 / 理由 | 重新评估条件 |
|---|---|---|
| 双语配对与术语表门禁 | 中文为唯一权威正文；当前没有真实英文读者与维护人手 | 需要对外发布英文文档且有人持续维护时，按配对规则建真实页与术语表 |
| 文档字数预算、段落换行等自动检查 | 规模尚小，评审可控；新增段落遵循一段一行约定 | 常驻文档数量或单页篇幅明显增长、重复内容频发时，接入 `verify-doc-budgets` 类检查 |
| 文档内 TypeScript 片段编译、JSDoc 覆盖检查 | 参考页以手写说明 + 生成目录为主，类型定义归源码与契约 | 参考页开始大量粘贴类型签名并出现漂移时引入 |
| 文档子树 `AGENTS.md` 拆分、文档站点与代码准则层（core guidelines / defensive patterns） | 当前只有根 `AGENTS.md` 与 `docs/development/`；代码规范分散在 `CONTRIBUTING.md` 与各 README，没有对应体量 | 出现多个长期独立演进的子树、对外文档站点或代码评审规则堆积时，再按 DSH 分层拆分 |
| 文档责任归属门禁、`docs/postmortem/` 专层 | 责任表由评审执行；事故根因暂记入 Agent Note 与验收证据 | 事故需要独立叙事或责任人分散到外部协作者时建立 |
| 每条非平凡提交强制关联 Agent Note 的自动检查 | 目前由 AGENTS.md、提交评审与评审清单约束；脚本难判断语义上的“非平凡” | 出现多次漏记或大规模并行贡献时，评估 PR 模板/标签与变更检测辅助 |
| 上游技能脚本的仓库内自有测试 | `verify-notes` 直接运行上游脚本；`docs-ci` 夹具覆盖目录/格式、归档封印与技能断链反例；上游自带 `test-skill-install` 不在本仓库运行 | 上游脚本需要本地修改或频繁出现兼容问题时，先同步上游或记录差异再补自有测试 |
| 自动化仓库引用门禁（禁止行号/提交哈希引用）与空白门禁 | 历史引用使用版本/提交说明；`git diff --check` 已写入提交前检查与 PR 模板（手工步骤）；机械化禁止行号或 hex 引用未采用；仓库当前无托管 CI/钩子 | 需要机械化禁止行号或 hex 引用、或此类问题反复出现时，引入 `verify-repository-references` 类检查并把 `git diff --check` 接入托管检查 |

### 8.5 已知边界与缺口

- 门禁只验证结构、链接、编号、生成漂移与归档封印；是否写的是真实原因、备选是否真实、文档是否与实现语义一致，靠评审与验收证据。
- `verify-notes` 的归档只增校验依赖 git 历史：本地默认对照 `HEAD`（未提交的归档改动可发现，提交后等同自校验）；需要与变更前提交对照时手动设置 `AGENT_NOTE_ARCHIVE_BASE_REF`（当前仓库不提供托管 CI 自动提供基线）；无 git、基线 ref 不可读取或基线尚无 `manifest.json`（含首次归档）时跳过 append-only，仍做磁盘哈希与头布局校验；基线 manifest 内容不是合法 JSON 时会报错而不是降级。
- `D` 编号唯一性与“D 只出现在决策记录”目前靠评审：`docs:check` 第 4 项只校验 R/A/T；归档流程与归档正文篡改由 `docs-ci` 夹具覆盖（篡改报 `seal mismatch`），但相对 git 基线“删除已归档条目”的反例仍依赖手动设置基线的 append-only 校验与人工演练（当前无托管 CI）。`.agents/skills/**` 已纳入链接扫描，但行内代码/代码块中的示例链接不检查；`notes:anchors` 是软报告，列出无代码锚点的笔记只是提示，不阻断门禁。
- 0 篇笔记时 `verify-notes` 仍通过；`AGENTS.md`、`.agents/notes/README.md` 与技能文件的存在/可达由 `docs-ci` 夹具守卫；若全部笔记被删除且引用也被清除，目前没有最小数量门禁，需评审把关或后续在仓库脚本补最小数量检查。
- `docs:check` 不检查 `.agents/notes/` 的格式与 `archived/` 封印，`verify-notes` 不检查 `docs/` 页面；两套门禁必须都运行（`pnpm run verify` 已包含二者）。
- 本仓库当前无独立事故复盘层与双语层；真实浏览器目测、截图敏感检查、验收矩阵逐条缺口仍属人工或未自动化项，见 [验收矩阵与故障演练](acceptance.md) 与 [前端浏览器 E2E 与设计清理](frontend-e2e.md)。

## 九　参考与更新

- 上游技能：`https://github.com/czm15053/write-notes-like-deepseek`，安装提交 `72573a5b179de7798bbb7c4aeacdc0df6bf62439`；来源、安装方式与更新步骤见 [PROVENANCE.md](../../.agents/skills/write-notes-like-deepseek/PROVENANCE.md)。更新时重新克隆上游到临时目录（需要代理时先设置 `http_proxy`/`https_proxy`），同步副本内容并更新安装提交与 `PROVENANCE.md`，再运行 `pnpm run verify-notes` 与 `pnpm run docs:check`；不要静默修改副本脚本。
- 文档分层参考：[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 提交 `e018ed8b99` 的 `docs/AGENTS.md`、`.agents/notes/README.md`、`.agents/notes/implemented/AGENTS.md` 与 `.agents/notes/archived/AGENTS.md`（本地只读副本不随仓库交付）；本项目取其“当前状态写作、一个事实一个归属、分层职责、决策笔记与归档冻结”的原则，按本仓库规模与中文正文取舍。
- 本仓库执行入口：[AGENTS.md](../../AGENTS.md)、[.agents/notes/README.md](../../.agents/notes/README.md)、[文档系统与维护规则](documentation.md)、[仓库目录与包边界](repository.md)、[验收矩阵与故障演练](acceptance.md)、[CONTRIBUTING.md](../../CONTRIBUTING.md)。
