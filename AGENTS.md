# AGENTS.md

本文件是面向 AI Agent 与协作者的常驻规则（standing orders）。项目背景与设计见 [README.md](README.md)、[docs/README.md](docs/README.md)；开发、提交、测试与验收约定见 [CONTRIBUTING.md](CONTRIBUTING.md)；文档分层与决策记录治理见 [文档治理方案](docs/development/documentation-governance.md)。

## 先读什么

- 改代码前：读 [仓库目录与包边界](docs/development/repository.md)、[设计规格](docs/design.md)、[需求规格](docs/requirements.md) 与目标应用/能力包的 README。
- 改文档或做决策前：读 [文档系统与维护规则](docs/development/documentation.md)、[文档治理方案](docs/development/documentation-governance.md)，并检索 `.agents/notes/` 与 [决策记录](docs/decisions/README.md)。
- 改前端或交互前：读 [前端交互与视觉规范](docs/frontend.md)、[前端浏览器 E2E 与设计清理](docs/development/frontend-e2e.md)；界面变化同步 `tests/e2e/browser/` 与验收证据。

## 常用命令

```bash
pnpm install
pnpm dev
pnpm typecheck
pnpm test
pnpm run test:browser
pnpm run check:boundaries
pnpm run docs:generate
pnpm run docs:check
pnpm run verify-notes
pnpm run verify
```

测试分层、验收证据与发布前人工项见 [CONTRIBUTING.md](CONTRIBUTING.md)；不要用假通过或未运行的检查结果代替真实验证。

## 硬约束

- 不提交密钥、真实用户数据、本机日志、数据库、`test-results/`、`.data/`、`*.sqlite` 内容；真实模型请求不属于默认测试。
- 包间只经公开出口 `src/index.ts`；`check:boundaries` 与 `build` 都会检查，不要用忽略注释绕过。
- 契约字段只追加可选字段或新增事件，不改已有字段名与语义；同步 API/事件文档、生成目录与夹具。
- 中文是权威正文；`docs/reference/generated/` 由 `pnpm docs:generate` 生成，不手改；新文档页必须从目录 README 或 `docs/README.md` 可达。
- 行为、接口、状态、审批、持久化、前端交互或文档结构变化时，同一提交更新对应文档、验收证据与测试；未覆盖的缺口如实保留，不写成已通过。
- 时间线/历史只读、审批授权、凭据引用与运行保护的现有语义不要顺手改弱；安全、只读、不可逆后果的必要提示必须保留。
- 不绕过门禁（`verify`、`verify-notes`、`docs:check`）；失败时修根因，不删断言、不改门禁来迁就实现。
- 提交前核对 `git status` 与 `git diff --cached`：不夹带 `test-results/`、截图、数据库、日志或无关改动。

## 重要改动必须留笔记

1. 非平凡改动（改了行为、架构、跨文件契约、流程与工具链、测试策略、落盘/网络/配置格式）前，遵循 [write-notes-like-deepseek](.agents/skills/write-notes-like-deepseek/SKILL.md) 写或更新 [`.agents/notes/`](.agents/notes/README.md) 中的笔记；纯机械或局部改动（样式、格式化、打标、不改行为的补丁、单模块内看 diff 即懂的修复）直接提交。
2. 写之前先检索同主题旧笔记：有归属就地更新事实；新想法先放 `proposed/`，落地随同代码转 `implemented/`；新方案彻底取代旧决策时同批归档旧篇并标明被谁取代；被放弃的方案先写最强理由再写为何不用。
3. 产品与设计基线（是什么、定了什么、重新评估条件）记在 [docs/decisions/README.md](docs/decisions/README.md)；工程决策的为什么、备选、代价与验证缺口记在 `.agents/notes/`。两者互链、不双写；D 编号只在 decisions 定义。
4. 本地草稿、审计证据与截图放到 `test-results/` 等已忽略路径，不作为交付物；`.agents/` 是跟踪的治理目录（`notes/`、`skills/`），不要与本地产物混淆，不要把本地产物提交。
5. 不新增 `.agents/notes/INDEX.md`，不改 `archived/` 笔记；归档用 `pnpm run archive-note`。
6. 提交前运行 `pnpm run verify-notes`；红了先修再交。

## 提交

- 格式 `type(scope) : subject`（冒号前后空格、中文 subject、结尾不加句号），类型与 scope 示例见 [CONTRIBUTING.md](CONTRIBUTING.md)。
- 一个提交只做一件可独立审阅的事；行为变化与文档、生成目录、夹具、验收证据与 Agent Note 同提交。
- 正文写清为什么、改了什么、怎么验证；涉及界面、状态或审批附验收场景编号与验证命令。
