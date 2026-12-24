# 参与贡献

本文说明“序流 · SE Workflow”的本地开发、分层边界、提交与文档联动规则。产品范围见 [README.md](README.md)，设计正文见 [docs/README.md](docs/README.md)。

## 本地开发

环境要求：Node.js `^24.22.3` 或 `>=26.13.1`、pnpm 11、Git；Python 3.10+ 只在运行旧版归档 `legacy/` 时需要；Chromium 只在运行浏览器 E2E 时需要（首次 `pnpm exec playwright install chromium`）。依赖版本以 `package.json`、`pnpm-lock.yaml` 与 `packageManager` 为准。

```bash
pnpm install
pnpm dev                 # 本机服务 127.0.0.1:3088 + Vite 127.0.0.1:5173
pnpm typecheck
pnpm check:boundaries    # 包边界、深路径导入与循环依赖
pnpm test                # 全部 Vitest；test:unit 只跑各包，test:integration 跑 tests/{integration,e2e,recovery}
pnpm run test:browser    # Playwright 浏览器 E2E（先构建 Web，再运行 tests/e2e/browser；需 Chromium）
pnpm run test:browser:headed  # 有界面模式
pnpm docs:generate       # 变更工具/事件/配置/迁移声明后重新生成 docs/reference/generated/
pnpm docs:check          # 文档门禁（见下文“文档联动规则”）
pnpm run verify-notes    # Agent Notes 目录/格式/归档封印检查
pnpm run verify          # typecheck → build（含边界检查）→ test → docs:check → verify-notes
```

- 开发时不要提交 `.env`、`.data/`、`*.sqlite`、`*.log`、`node_modules/`、`.pnpm-store/`、`.tmp-*` 或任何真实用户目录内容；这些已在 `.gitignore` 中排除。
- 测试不访问外网、不使用真实用户目录，也不使用真实模型密钥。临时目录建在 `os.tmpdir()` 或仓库内 `.tmp-*`，用例结束清理；需要模型时使用 `packages/test-support` 的假适配器。
- 真实模型冒烟测试只作为单独、显式标注的检查执行，需自备密钥并明确可能产生费用；不得作为未配置密钥时的替代结果，也不进入默认 CI。
- 浏览器 E2E 使用 Playwright + Chromium 与确定性假模型，不发起真实模型请求；`tests/e2e/browser/**` 在 `vitest.config.ts` 中排除，因此与 `pnpm test` 分离。首次运行前执行 `pnpm exec playwright install chromium`；产物写入 `.agent/e2e-artifacts/`（gitignored），并行运行时可用 `SEW_E2E_OUTPUT_DIR`/`SEW_E2E_REPORT` 隔离。`_` 开头的 `*.spec.ts` 是本地临时审计脚本，不纳入套件、不要作为证据引用。
- `pnpm dev` 的 Vite 会把 `/api` 代理到 `127.0.0.1:3088`；构建后由本机服务同时提供页面与接口。服务始终只绑定回环地址，不提供多用户访问。

## 分层与包边界

| 位置 | 可依赖 | 不应依赖 |
|---|---|---|
| `packages/contracts` | 纯类型、Schema 和浏览器可用的校验库（`zod`） | Node 内置、HTTP 框架、数据库实体、其他 `@se-workflow/*` |
| `packages/core`、`packages/context`、`packages/llm`、`packages/agents` | `@se-workflow/contracts` | 其他能力包（含 `core`/`context` 互导）、具体路由、页面与供应商实现 |
| `packages/workflow`、`packages/team`、`packages/interaction` | 领域契约、Agent 端口、受控调度服务 | React、SQL 表、Shell 进程 API、fastify、better-sqlite3、drizzle-orm |
| `packages/tools`、`packages/workspace` | 已定义端口及对应基础设施 | fastify、react/react-dom、better-sqlite3、drizzle-orm |
| `packages/storage` | 契约、`better-sqlite3`、`drizzle-orm` 与 Node 内置 | fastify、react/react-dom、workflow、team |
| `packages/observability` | `@se-workflow/contracts`、`tslog` 与 Node 内置 | 其他能力包 |
| `packages/history` | 只读查询、对象读取、契约与纯投影 | 任务投递、模型、工具、team、core、workspace 写/执行实现 |
| `apps/server` | 全部 `@se-workflow/*` 公开出口与 fastify 等 | 前端组件（react/react-dom）与渲染细节 |
| `apps/web` | 公开协议（`@se-workflow/contracts`）、react/react-dom、`@xyflow/react`、`@tanstack/react-query`、`zustand`、`react-markdown`、`remark-gfm` 与自身 `src` 相对路径 | Node 内置、其他 `@se-workflow/*`、`packages/*/src` 相对路径、宿主文件与凭据 |

约定：

- 包间只从公开出口 `src/index.ts` 导入，禁止 `@se-workflow/<pkg>/src/...` 深路径、跨包相对路径进入其他包 `src/`，也禁止导入其他包的 `tests/`；能力包不得引用 `@se-workflow/server`；`apps/server` 是唯一具体装配点。
- TypeScript strict、ESM；源码相对导入带 `.js` 后缀；`tsconfig` 使用 Bundler 解析。
- 前端构建不得带入 Node 内置模块或后端实现；`history` 不触发模型、工具、审批或真实目录读取。
- 工作流动作由服务端在单个 SQLite 事务中写业务行、事件与 outbox；长时操作不占事务。业务校验放在领域包纯函数中，HTTP 层只做身份、结构校验与映射。
- 契约字段只能追加可选字段或新增事件，不修改已有字段名与语义；扩契约时同步更新 API/事件文档、生成目录、夹具与测试。
- 边界由 `pnpm run check:boundaries`（`pnpm lint` 同义）检查，CI 与 `pnpm build` 都会执行；静态读取 import（含 `import type`、`export ... from`、动态 `import()`、`require()`），type-only 依赖同样计入边界与循环检测；不要在源码里用忽略注释绕过。规则与有意放行项（如 `interaction` 的 `node:crypto`）以 `scripts/check-boundaries.ts` 文件头为准，支持 `--root <dir>` 夹具。

## 提交规范

提交信息格式：

```text
type(scope) : subject
```

- `type` 只能是：`feat`、`fix`、`docs`、`style`、`refactor`、`perf`、`test`、`build`、`revert`、`chore`。
- `scope` 用受影响的包、应用或领域，例如 `workflow`、`contracts`、`team`、`workspace`、`server`、`web`、`docs`、`legacy`、`ci`。
- `subject` 用中文说明实际变化，简洁具体，结尾不加句号；冒号前后保留空格。例：`feat(workflow) : 需求审查退回原群聊复议并保留原编号`。
- 一个提交只做一件可独立审阅的事；正文写清“为什么、改了什么、怎么验证”，涉及界面、状态或审批的改动附验收场景编号与验证命令。
- 行为变化与对应文档、生成目录、夹具放在同一提交审阅；大范围移动（如归档旧原型）与行为修改分开提交，避免混合 diff。
- 提交 PR 时按 [PR 模板](.github/pull_request_template.md) 填写为什么、改了什么、实际运行的验证与未运行缺口，并勾选 Agent Note、D/Note 互链、生成目录与归档边界检查。
- 不提交密钥、真实用户数据、本机日志、运行数据库或旧 `projects/`、`data/`、`runs/` 内容；不提交 `node_modules/` 与构建产物。

## 文档联动规则

修改工具、状态、供应商、表结构、审批/命令、UI、非平凡工程决策或破坏性行为时，必须在同一变更中更新对应文档、生成目录、测试与验收证据。**变更联动的完整对照表只维护在[文档系统与维护规则 · 变更联动与检查](docs/development/documentation.md#变更联动与检查)**，这里不再复制；提交前逐项对照该表，并按下文“决策笔记与文档治理”补写或更新 Agent Note。

文档与生成目录：

- 规范分册页首使用 front matter：`title`、`kind`、`status`、`summary` 且非空；导航型 README 可省略。`decided` 表示已定设计；`implemented` 必须有对应验收证据；历史材料使用 `archived`，放在 `docs/archive/` 下且不参与活动文档检查。`apps/<app>/README.md`、`packages/<pkg>/README.md` 与带 front matter 的生成文件同样校验。
- 需求编号只在 `docs/requirements.md` 定义（R01～R28 各一次），决策编号在 `docs/decisions/README.md`（D 编号只在该页定义），验收场景 A01～A30 与追踪在 `docs/development/acceptance.md`，实施任务 T01～T18 在 `task.md`；其他页面用相对链接解释，不复制维护大段枚举。工程决策的为什么、备选、代价与验证记在 `.agents/notes/`，与 D 台账互链、不双写。
- 从源码声明派生的工具、事件、配置与表目录用 `pnpm docs:generate` 生成到 `docs/reference/generated/`（`tools.md`、`events.md`、`config.md`、`persistence.md`）；不要手改生成文件，也不要在源码声明缺失时伪造生成结果。`--check` 只比较不写。
- `pnpm docs:check` 依次校验：front matter；活动文档相对链接与锚点（含 `AGENTS.md`、`.agents/notes/` 活跃笔记与 `.agents/skills/**`；排除 `docs/archive/**`、`.agents/notes/archived/**` 与 `legacy/**` 旧文）；索引覆盖（docs 页、apps/packages README）；R/A/T 编号与追踪；生成目录漂移；持久化表覆盖（迁移 ↔ 生成目录 ↔ `docs/reference/persistence.md`）；JSON 合法性与 README 声明的测试路径；包/应用 README 最低要求。CI 必须通过。**`docs:check` 只校验上述 8 类规则**；浏览器截图敏感信息、示例目标版本、浏览器 E2E 运行结果、生成内容之外的“设计是否已实现”等不在自动检查范围，发布前人工核对；也不要把验收页未列出的检查写成已通过。浏览器 E2E 由 `pnpm run test:browser` 与 CI 的 `browser-e2e` job 独立执行。Agent Notes 的目录/命名、头块/骨架/备选与归档封印由 `pnpm run verify-notes` 单独校验，不属于这 8 项；活跃笔记的链接仍在第 2 项统一检查，笔记树内互链两套门禁都会检查；`pnpm run verify` 为 `typecheck → build → test → docs:check → verify-notes`。
- 验收证据维护规则：`docs/development/acceptance.md` 的矩阵固定 5 列「用例 | 对应需求 | 关联任务 | 操作与预期结果 | 自动化证据」；每个 A 行必须引用 ≥1 个 R 与 ≥1 个 T，R01～R28 与 T01～T18 全部被覆盖；证据列只写**现有**测试文件/用例主题或“缺口：…”，不写不存在的测试文件，不写未实际运行的结果数字（已运行的可写入验收页“当前已运行记录”）。补齐用例后同步更新 `task.md` 的“状态与完成证据”和验收页证据列，再运行 `pnpm docs:check`。证据与缺口须如实：例如 A22/A30 只写文档夹具实际覆盖的项，T02 兼容、迁移备份/恢复/checksum、审批授权、运行保护（预算/路由冻结/越界/`DOC_DRIFT`/关闭全部批准）、A21 的 503 语义由对应新增用例覆盖；`relocated/versioned`、真实浏览器人工目测/截图敏感检查、真实浏览器断网重连、检查点折叠、`read_image` 像素、任务 revision 图展开/阶段 group node、设置“偏好”页签/`ui.autoFollow` 等未自动化或未实现项保持“缺口/限制”措辞。
- 新增页面/README 后同步更新所在目录的 README 或 `docs/README.md` / `apps/README.md` / `packages/README.md` 索引；相对链接与锚点必须可达（锚点 slug 规则见 `scripts/check-links.ts` 文件头）。
- 中文是初版权威正文。`docs/archive/legacy/` 只读，不修改旧编号、标题与正文；归档说明与新增历史入口写到 [归档索引](docs/archive/legacy/README.md)。
- 当前验证结果与测试计数以 [验收矩阵与故障演练](docs/development/acceptance.md) 的“当前已运行记录”为事实来源；复跑后先更新该表，再同步 `README.md`、`CONTRIBUTING.md`、`task.md`、`docs/development/frontend-e2e.md`、`docs/development/repository.md`、`docs/releases/<version>.md` 等摘要页；`CHANGELOG.md` 的既有批次按历史记录不回溯改写。摘要页重复计数的进一步收拢列在治理方案阶段 2。

## 决策笔记与文档治理

文档分层、唯一归属、写作与审查规则及阶段路线见[文档治理方案](docs/development/documentation-governance.md)；根目录 [`AGENTS.md`](AGENTS.md) 是 Agent 与协作者的常驻规则。

- 工程决策的为什么、真实备选、代价与验证记入 `.agents/notes/`（[说明](.agents/notes/README.md)，Skill 见 [write-notes-like-deepseek](.agents/skills/write-notes-like-deepseek/SKILL.md)）；D 编号与产品/设计基线仍在[决策记录](docs/decisions/README.md)，两者互链、不双写。
- 非平凡改动（行为、架构、跨文件契约、流程/工具链、测试策略、落盘/网络/配置格式）必须写或更新 Agent Note；纯样式、格式化、无歧义重命名、不改行为的补丁与常规 CRUD 免写。被放弃的方案先写其最强理由，再写为何不用；落地后随代码同提交转为 `implemented`。
- 写或改笔记后运行 `pnpm run verify-notes`；`pnpm run verify` 已包含该步骤，CI 的 `verify` job 同样执行。归档用 `pnpm run archive-note`，不要手工修改 `.agents/notes/archived/`，也不要新建 `.agents/notes/INDEX.md`。
- `.agent/`（单数）是本地草稿、审计证据与截图，已 gitignore；`.agents/`（复数）是跟踪的治理目录（`notes/`、`skills/`）。不要把 `.agent/` 内容提交。
- `.agents/notes/archived/` 是只增不减的冻结归档：归档后不能修改或删除文件/manifest 条目（CI 以 base ref 校验 append-only）；删除只发生在归档前。`AGENTS.md` 与 `CLAUDE.md` 是同一常驻规则的链接，`.claude/skills` 指向 `.agents/skills`；三处均需随仓库交付。

## 测试与验收

| 范围 | 命令 | 说明 |
|---|---|---|
| 全部单元与集成 | `pnpm test` | Vitest；默认 CI 门禁（含 `packages/*/tests`、`apps/*/tests`、`tests/**`） |
| 各包单元 | `pnpm test:unit` | `packages/*/tests/*.spec.ts` |
| 跨包集成/恢复 | `pnpm test:integration` | `tests/integration`、`tests/e2e`、`tests/recovery` |
| 浏览器 E2E | `pnpm run test:browser` / `test:browser:headed` | Playwright + Chromium，`tests/e2e/browser/`；先构建 Web；独立于 `pnpm test` 与 `pnpm verify`；CI 有独立 `browser-e2e` job |
| 类型与构建 | `pnpm typecheck`、`pnpm build` | `build` 先跑边界检查，再构建 Web 与服务端 |
| 文档 | `pnpm docs:check`、`pnpm docs:generate`、`pnpm docs:links` | 生成目录漂移、断链、缺索引/编号/README 即失败 |
| 边界 | `pnpm check:boundaries`（`pnpm lint`） | 静态检查 import 与包级循环依赖；`build` 与 CI 都执行 |
| 旧版归档 | `pnpm check:legacy` 或 `cd legacy && python3 -X utf8 run_tests.py --quick` | 旧 Python 测试，`SE_WORKFLOW_OFFLINE=1`，不联网 |

目录约定（截至 2026-12-24，全量复跑通过）：

- `packages/<pkg>/tests/*.spec.ts`：包级单元测试，通过 `@se-workflow/<pkg>` 公开出口导入；测试辅助文件放同目录（如 `helpers.ts`）。当前 28 个文件 / 412 用例；`packages/observability/tests/logger.spec.ts` 覆盖日志/脱敏/按日文件/清理/降级，`packages/storage/tests/migration-recovery.spec.ts` 覆盖迁移备份、失败恢复、checksum 与备份失败中止，`packages/history/tests/history.spec.ts` 覆盖时间线 `beforeSeq` 分页与审批投影去重，`contracts` 无独立测试由下游覆盖。
- `apps/web/tests/*.spec.ts(x)`：React 组件与交互、SSE/查询纯函数；测试环境为 jsdom（见 `vitest.config.ts`）。当前 20 个 spec / 66 用例（含 `commands` 停止命令/被拒审批兜底记录、`approvals-raw` 待批原文、`delivery`、`discussion`、`history-fixes`、`history-proposal`、`run-fixes`、`markdown-preview` 等）。`apps/server/tests/` 目前为空，HTTP/安全场景写在 `tests/integration`、`tests/e2e`。
- `tests/integration/*.spec.ts`：跨包 HTTP/SSE 集成场景（复用 `tests/integration/helpers.ts` 的 `startTestApp`），含 golden-path、approvals、approval-auth、history、rework、meeting-context、tasks、runtime-guards、security、docs-ci；`tests/recovery/*.spec.ts`：崩溃恢复、重启与 SSE 续读（restart）；`tests/e2e/smoke.spec.ts`：真实监听端口冒烟（静态首页/SPA 回退、无会话 401、会话+CSRF、跨源 403、幂等重放、404 envelope、安全头），不依赖浏览器；`tests/e2e/browser/*.spec.ts`：Playwright 浏览器 E2E（`layout`、`main-flow`、`home-git`、`approval-lifecycle`、`review-decision`、`history`、`settings`、`accessibility` 共 8 个 spec / 25 条用例；辅助模块 `harness.ts`、`audit.ts`、`ui.ts`；`playwright.config.ts` 与 `tsconfig.browser.json` 独立配置；`_` 开头临时脚本不纳入套件）。当前 `tests/integration` 10 文件 / 41 用例、`tests/recovery` 1 文件 / 2 用例、`tests/e2e` 1 文件 / 1 用例、浏览器 E2E 8 文件 / 25 用例；全量 Vitest 60 文件 / 522 用例通过（截至 2026-12-24；`vitest run tests/integration tests/recovery tests/e2e` 的路径过滤还会匹配 `packages/core/tests/integration-adapters.spec.ts`，该 2 用例已计入 `packages`，以全量去重数字为准）。
- 测试用确定性假模型、真实 SQLite、受控临时 Git 仓库和可记录调用的命令执行器；e2e 冒烟使用真实监听端口；不访问外网、不使用真实用户目录、不指向用户正在工作的真实目录；临时目录建在 `os.tmpdir()` 或仓库内 `.tmp-*`，用例结束清理。
- 验收用例在文件名或用例名中标注 `A01`～`A30`，并按 [验收矩阵与故障演练](docs/development/acceptance.md) 记录证据位置与已运行结果；没有证据就不要在文档里把对应能力写成已验收或 `implemented`。
- 当前 `tests/integration`、`tests/recovery`、`tests/e2e`、`tests/e2e/browser`、`packages/observability/tests`、`packages/storage/tests` 与 `apps/web/tests` 已覆盖 A01～A30 的自动化场景（含 T02 兼容夹具、迁移恢复、审批授权、运行保护、A21 的 503/幂等作用域/脱敏、停止命令 UI、浏览器级布局与主流程、历史只读/筛选/分页、设置与可访问性）；新增/调整用例后同步 `docs/development/acceptance.md` 的“自动化证据”列与缺口说明、`task.md` 完成证据，并运行 `pnpm docs:check`。验收缺口只保留真实未自动化/未实现项（真实浏览器人工目测/截图敏感检查、断网重连的真实浏览器复现、真实模型请求、历史检查点折叠、`read_image` 像素、任务 revision 图展开/阶段 group node、设置“偏好”页签/`ui.autoFollow`，以及验收页逐条列出的少量细节）。
- 浏览器 E2E 由 Chromium 自动化覆盖主要布局、窄屏/键盘/焦点与主流程（`pnpm run test:browser`）；真实浏览器人工目测、截图敏感检查与断网重连的真实浏览器复现仍未自动化。`tests/e2e/smoke.spec.ts` 不依赖浏览器，覆盖真实监听端口的静态页/会话/幂等/404。环境不具备时以自动化用例与验收页记录为准，不要用假通过代替。新增/调整浏览器用例后同步 `docs/development/frontend-e2e.md` 的覆盖表与验收页证据列。
- 改行为时同时补测试与验收记录；修缺陷时补回归用例，并把旧版评测结论仅作为历史参考，不直接当作新系统证据。

## 旧版归档（legacy/）

- `legacy/` 保存迁移前 Python 原型（基线 `2450af5`）的源码、测试、基准、脚本与启动文件，**只读归档**，不接收新功能，也不作为默认入口。
- 不修改旧业务逻辑；如遇仅与目录迁移相关的路径问题，做最小修正并在 `.agent/NOTES-legacy-docs.md` 记录原因。旧测试依赖 Python 3.10+；缺少 Selenium、Pytest、Behave 等依赖时测试可能失败，这属于归档环境限制。
- 旧 `projects/`、`data/`、`runs/` 数据不迁移、不提交，也不导入新系统；旧事件不得转换为可继续执行的命令、审批或任务。
- 旧版入口与运行方式见 [legacy/README.md](legacy/README.md)，旧文档见 [docs/archive/legacy/README.md](docs/archive/legacy/README.md)。

## 提交前检查

- [ ] `pnpm typecheck`、`pnpm run check:boundaries`、`pnpm build`、`pnpm test`、`pnpm docs:check`、`pnpm run verify-notes` 通过（或说明未执行的环境原因）；也可直接运行 `pnpm run verify`。
- [ ] 涉及前端布局、交互或可访问性的改动已运行 `pnpm run test:browser`（需已安装 Chromium）；新增/调整浏览器用例已同步 `docs/development/frontend-e2e.md` 与验收页证据，未把临时审计脚本当作永久套件。
- [ ] 改了工具/事件/配置默认值/迁移后已运行 `pnpm docs:generate`，生成目录与源码声明一致；README 声明的测试文件真实存在。
- [ ] 涉及迁移/备份/恢复、审批与命令授权、幂等、SSE、预算/越界/规格漂移的改动已跑对应 `tests/integration`、`tests/recovery` 或 `packages/storage/tests`，并同步 `docs/reference/{api,tools,persistence,configuration}.md` 与验收证据；未把未实现能力（如从检查点折叠、`read_image` 像素、relocated 自动化）写成已通过。
- [ ] 行为变化有对应测试与验收场景记录；`docs/development/acceptance.md` 证据列与 `task.md` 完成证据已同步，未把缺口写成通过。
- [ ] 非平凡改动已写或更新 `.agents/notes/` 的 Agent Note（`Alternatives considered` 写真实备选与最强理由、`Consequences` 同时写代价与收益）；D 台账与 Note 已互链且未双写；未手工修改 `archived/`。
- [ ] 未把 `.agent/` 中的草稿、截图或审计产物加入提交；验证数字与验收页“当前已运行记录”一致。
- [ ] 没有真实密钥、用户目录、运行数据、日志或构建产物进入变更。
- [ ] 没有改动 `docs/archive/legacy/` 中的旧正文，也没有改动 `legacy/` 的旧业务逻辑。
- [ ] `git diff --check` 无空白错误；提交前再次核对 `git status` 与 `git diff --cached`。
- [ ] 提交信息符合 `type(scope) : subject`，一个提交聚焦一件事。
