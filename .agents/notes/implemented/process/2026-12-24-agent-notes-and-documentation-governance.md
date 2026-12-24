# Agent Note: 采用 Agent Notes 与文档治理方案

Status: implemented

## Problem

仓库已完成 TypeScript 模块化单体与 React 前端的重构，但非平凡改动的工程理由大多只留在 git 提交和本地未跟踪的 NOTES 草稿里：前者不解释被否方案与代价，后者被 `.gitignore` 排除，协作者与后续会话都看不到。产品与设计基线已有 [重构决策记录](../../../../docs/decisions/README.md)，工程决策缺少对应的跟踪层，导致“为什么这样实现、放弃了什么、验证缺口在哪”无法稳定复用。

用户要求根据 [write-notes-like-deepseek](https://github.com/czm15053/write-notes-like-deepseek) 安装项目级 SKILL，并结合 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的文档管理方案规划本项目文档治理。若只写散文约定而不接门禁，笔记目录、格式、归档与链接很快会漂移，重演“写了没人守”的问题。

## Decision

项目级安装上游技能（`.agents/skills/write-notes-like-deepseek/`，提交 `72573a5b179de7798bbb7c4aeacdc0df6bf62439`；上游技能副本存在已记录的本地适配——为移除旧兼容入口调整根白名单与常驻规则/安装路径说明，差异清单见 [PROVENANCE](../../../skills/write-notes-like-deepseek/PROVENANCE.md)），并建立本项目文档治理：

- [AGENTS.md](../../../../AGENTS.md) 作为常驻规则，写明先读什么、命令、硬约束、重要改动留笔记与提交要求；[.agents/notes/README.md](../../README.md) 说明笔记目录、格式与命令。
- 当时新增文档治理方案与文档系统维护页（覆盖文档分层与唯一归属、产品决策与工程笔记双轨、Agent Notes 规则摘要、写作标准、门禁与本地验证、维护责任、目录/生成目录/8 项检查机制、落地状态与未采用项）；这两页随后续文档精简移除（见[文档精简为当前设计文档](../simplification/2026-12-24-slim-docs-to-current-design.md)），当前文档范围收敛为当前设计文档，常驻规则见 [AGENTS.md](../../../../AGENTS.md)，笔记体制与命令见 [.agents/notes/README.md](../../README.md)。
- `package.json` 接入 `verify-notes`、`archive-note`、`notes:board`、`notes:anchors`，并把 `verify-notes` 加入 `pnpm run verify`；当前仓库不提供托管 CI，门禁在本地执行（需要归档基线时手动设置 `AGENT_NOTE_ARCHIVE_BASE_REF`）。
- [check-links.ts](../../../../scripts/check-links.ts) 与 `docs:check` 的链接扫描纳入 `AGENTS.md`、`.agents/notes/**`（排除 `archived/**`）与 `.agents/skills/**`（行内代码/代码块示例不检查）；[docs-ci.spec.ts](../../../../tests/integration/docs-ci.spec.ts) 增加夹具，验证 `AGENTS.md`/活跃笔记/技能断链被拦截、归档笔记断链被豁免、关键文件存在性守卫，以及笔记门禁拒绝坏输入、归档写入封印并拒绝被篡改的归档正文。
- 产品基线（[决策记录](../../../../docs/decisions/README.md)）维持单轨：D 编号只定义产品/设计决定；工程取舍、备选、代价与验证缺口写 Agent Notes，两者互链（本轮在 D09/D12/D15/D17/D18 行补了指向相关笔记或当时治理页的链接；治理页随后续文档精简移除，见[文档精简为当前设计文档](../simplification/2026-12-24-slim-docs-to-current-design.md)）。
- 为已落地的非平凡改动补记笔记（首次提出日按 2026-12-24 记录），见本笔记的 [Playwright 浏览器 E2E](../testing/2026-12-24-playwright-browser-e2e.md)、[前端设计清理](../simplification/2026-12-24-frontend-design-cleanup.md)、[时间线向前分页](../bug-fix/2026-12-24-history-timeline-forward-paging.md)、[角色模型覆盖](../feature/2026-12-24-role-model-override.md)、[审批恢复与凭据视图修复](../bug-fix/2026-12-24-approval-recovery-and-credential-view.md)、[移除冗余根入口与旧产品展示名](../simplification/2026-12-24-remove-redundant-root-entry-and-legacy-brand.md)。
- 当时规定当前验证结果与测试计数以验收矩阵与故障演练页的“当前已运行记录”为事实来源，复跑后先更新该表，再同步摘要页；变更历史由发布快照与 Git 提交承载，不另设独立变更日志，既有发布快照不回溯改写；摘要页逐项计数的进一步收敛列为治理方案阶段 2。原验收矩阵、发布快照与治理方案随后续文档精简移除（见[文档精简为当前设计文档](../simplification/2026-12-24-slim-docs-to-current-design.md)），当前验证记录以实际门禁运行结果与相关笔记的 Verification 为准，变更历史由 Git 提交承载。
- 暂不采用 DSH 的双语配对、文档字数预算、段落换行门禁、文档内 TypeScript 编译、JSDoc 覆盖、子树 `AGENTS.md` 拆分与责任归属门禁；原因与重新评估条件原写在治理方案阶段 3（§8.4），该页随后续文档精简移除（见[文档精简为当前设计文档](../simplification/2026-12-24-slim-docs-to-current-design.md)），避免把没有对应内容的规则硬搬进来。

## Alternatives considered

- **维持本地未跟踪 NOTES 草稿与散文约定，不接工具链** — 最省事，不增加脚本、校验时间与评审负担，现有 `docs:check` 已覆盖文档链接与结构；但本地草稿不随仓库交付，新协作者与后续会话看不到，且散文约定没有非零退出码兜底。选择把工程理由变成跟踪内容并接机械门禁。
- **把工程决策全部并入 `docs/decisions/README.md` 单轨** — 只有一处决策入口，读者不必区分两类记录；但 D 表是产品与设计基线（决定、重评条件），工程笔记需要生命周期流转、归档封印、备选长文与验证缺口，继续塞进同一张表会让基线被实现细节淹没，也无法满足“决定翻转新建、旧篇归档”的机制。保留双轨并用相对链接互指。
- **直接照搬 DSH 全套文档门禁** — DSH 用字数预算、段落换行、双语配对、文档类型检查与责任门禁约束大规模文档；但本项目是中文单语、常驻文档数量有限、当前没有对应双语与预算内容，整体迁移成本高且缺少可维护的翻译人力。先采用当前有效的分层、笔记结构与链接/归档门禁，其余列为待条件成熟再评估。
- **在项目内改写上游脚本，或另写一套笔记校验** — 可以按本仓库目录与中文习惯定制输出；但会与上游分叉，更新技能时需长期维护差异。保持副本主体与上游一致，只在移除旧兼容入口所必需的白名单与说明处做已记录的最小本地适配，由 npm scripts、`PROVENANCE.md` 与本仓库 `scripts/` 负责集成。
- **把每条 D 决策拆成独立 ADR 文件替代 D 台账** — 比单页台账更能承载理由，也保留 D 编号；但没有 proposed/rejected/archived 生命周期、没有备选必填与归档封印等机械门禁，且需要重排现有决策表与大量引用；与本技能能力重叠。保留 D 台账为产品基线，工程理由走 `.agents/notes/`。

## Consequences

- **收益**：非平凡改动有可检索的“为什么、放弃了什么、代价与验证缺口”；笔记目录、格式、归档封印有机械门禁；文档链接范围覆盖新常驻规则与笔记；治理责任、维护流程与未采用项有明确归属，后续 Agent 能按同一套规则工作。
- **代价**：每次非平凡改动需要维护笔记并在评审中检查语义质量；`verify` 增加一次笔记校验，归档只增校验在本地默认对照 `HEAD`、需要完整基线时需手动设置 ref；笔记事实随代码演进需就地更新；门禁只保证结构和链接，不保证理由真实或备选充分。
- **已知上限与重访信号**：若笔记数量增长导致检索变慢、出现大量跨篇重复，或文档规模与协作者数量达到需要预算/责任门禁时，按原治理方案阶段 3（§8.4，该页随后续文档精简移除，见[文档精简为当前设计文档](../simplification/2026-12-24-slim-docs-to-current-design.md)）重新评估；技能副本相对上游的本地差异记录在 `PROVENANCE.md`，上游更新时需复核并重放这些差异，若差异扩大到影响脚本行为再评估是否派生本地版本。

## Verification

- `pnpm run verify-notes`：笔记树、格式与归档封印三线校验通过（当时 8 篇 implemented 笔记含本篇）。
- `pnpm run docs:check`：8 项全 PASS，链接扫描覆盖 `AGENTS.md`、`.agents/notes/**` 与 `.agents/skills/**`；`pnpm run docs:generate --check` 一致。
- `vitest run tests/integration/docs-ci.spec.ts`：覆盖 `AGENTS.md`/活跃笔记/技能断链拦截、归档笔记断链豁免、关键文件存在性守卫、Agent Notes 门禁反例以及归档封印/篡改检测。
- `pnpm run verify`：typecheck、build、test、docs:check、verify-notes 整体通过；仓库不提供托管 CI，提交前在本地执行同一链。
