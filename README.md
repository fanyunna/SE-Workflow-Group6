# 序流 · SE Workflow

本地单用户的 AI 开发工作流：在一个已经存在、可初始化为 Git 仓库的真实工作目录里，从一句还没成形的想法出发，经过澄清、方案选择、专家群聊、需求与设计、任务分工和代码执行，最后把代码直接写在原目录里，并保留方案、讨论、裁决、审查与每一轮修改的依据。

- **本地单用户**：本机服务只监听回环地址，数据存在本机应用数据目录，不需要账号或远程服务。
- **同一工作区**：绑定后所有执行者直接读写同一个 Git 工作根目录，不产生的执行副本，也没有“签收后写回”。
- **全程可追溯**：方案批次、群聊发言、用户裁决、两份规格、任务修订、审批与文件差异都有版本和序号；运行历史可跨重启只读回放（公开过程摘要可见，协议私有推理不进入事件/历史）。
- **用户保留控制权**：每次 Shell 命令默认都要批准，可随时暂停、取消、拒绝命令、停止运行中的命令或查看文件变更；不自动提交、合并或发布。
- **审批与权限边界**：Shell 审批与任务版本、负责人、命令、目录和指纹绑定；改派/修订会使旧授权失效，旧负责人不能继续写文件或执行命令；待批原文只在当次审批 API 出现，运行快照、历史与事件一律脱敏；关闭“全部批准”会撤回未启动的自动授权并停止已启动的自动批准命令。
- **可恢复与可核对**：重启后已批准未启动的审批退回待审重新确认，运行中的命令标 `unknown` 并暂停、保留差异现场；运行页提供命令读模型与停止操作；Shell 改写任务范围外文件会冻结任务并通知编排器，改写已发布规格会暂停并提示 `DOC_DRIFT`；数据库只读/满/忙时返回 503 `UNAVAILABLE` 而不假成功。

## 一次运行

```text
绑定 Git 工作区 → 输入想法 → 主持人提问 → 用户答复 → 提交 1～3 个方案
                                ↑              │
                                └─ 反馈后重新提案 ┘
确认方案 → 选角色或创建临时角色 → 逐题轮流发言 → 主持人总结
                             未收敛并到达上限 → 用户裁决
需求全文 → 需求审查 ── 需要处理 → 原会议复议 → 新版需求 → 再审
  放行后 → 设计全文 → task.md → 自动派工 → 共享目录并行执行
编排器总结 → 代码审查 ── 需要处理 → 增量任务 → 执行 → 总结 → 再审
  放行后 → 原位交付与记录
```

全应用同一时刻只允许一个活动运行（等待、暂停、恢复仍占用名额）；运行内部允许多名执行者并行。需求审查回到原群聊，代码审查回到编排器；设计规格和 `task.md` 生成后直接进入下一步，没有额外确认或设计审查。设计没有单独的强制验证批次，是否运行测试由任务需要和用户对命令的批准决定。

## 环境要求

| 组件 | 要求 |
|---|---|
| Node.js | `^24.22.3` 或 `>=26.13.1`（见 `package.json` 的 `engines`） |
| pnpm | 11（`packageManager` 固定为 `pnpm@11.28.5`） |
| Git | 已安装，用于工作区绑定、初始化与变更对照 |
| Chromium（Playwright） | **仅浏览器 E2E 需要**：首次运行 `pnpm exec playwright install chromium`；`pnpm test` 与 `pnpm verify` 不依赖浏览器 |
| Python | **仅旧版归档需要**：Python 3.10+，用于 `legacy/` 下的原型与测试；新系统不依赖 Python |

## 快速开始

```bash
pnpm install

# 默认模型 deepseek / deepseek-flash / high，凭据引用为 env:DEEPSEEK_API_KEY
export DEEPSEEK_API_KEY=sk-...

# 开发模式：本机服务 127.0.0.1:3088 + Vite 127.0.0.1:5173（代理 /api 到 3088）
pnpm dev
# 打开 http://127.0.0.1:5173

# 或构建后由本机服务统一提供页面与接口
pnpm build
pnpm start
# 打开 http://127.0.0.1:3088
```

首次打开后，在左侧新建或绑定一个本机目录。目标目录需要是 Git 仓库；不是仓库时会提示初始化并生成一次 Git 命令审批，拒绝则不启动。允许目录里已有未提交的改动和未跟踪文件，也允许空仓库（无首次提交）。模型、供应商与凭据在“设置”中管理；没有配置可用模型时无法启动依赖模型的运行。

常用环境变量：

| 变量 | 作用 |
|---|---|
| `SE_WORKFLOW_PORT` | 本机服务监听端口，默认 `3088`；始终只绑定 `127.0.0.1` |
| `SE_WORKFLOW_DATA_DIR` | 覆盖数据目录 |
| `DEEPSEEK_API_KEY` | 默认 DeepSeek 供应商的凭据引用 `env:DEEPSEEK_API_KEY`；也可在设置中改用其他 `env:VAR` 引用（当前仅解析环境变量引用，不读取系统凭据库） |

数据目录默认位置：Linux 为 `$XDG_DATA_HOME/se-workflow` 或 `~/.local/share/se-workflow`，macOS 为 `~/Library/Application Support/se-workflow`，Windows 为 `%APPDATA%\se-workflow`。其中包含 `workflow.sqlite`、`objects/`、`logs/`、`backups/` 与实例锁。`backups/` 保存数据库迁移前自动生成的 `pre-migration-v{from}-{ts}.sqlite` 一致性副本与 `.manifest.json`（对象 hash/size 清单）；打开数据库时校验已应用迁移 checksum，迁移失败会恢复备份并**拒绝启动**（不继续写入），修复后重启。运行历史与日志也在这里；升级、回退或重装前请先备份，详见 [SECURITY.md](SECURITY.md)。

## 根脚本

| 命令 | 作用 |
|---|---|
| `pnpm dev` | 同时启动本机服务与 Vite 开发服务器 |
| `pnpm dev:server` / `pnpm dev:web` | 只启动本机服务（3088）或 Vite（5173） |
| `pnpm build` | 先执行边界检查（`check:boundaries`），再 `build:web`（Vite）与 `build:server`（tsup） |
| `pnpm build:web` / `pnpm build:server` | 只构建 Web 产物（`apps/web/dist`）或服务端入口（`apps/server/dist`） |
| `pnpm start` | 运行构建后的本机服务（`apps/server/dist/index.js`，默认 `http://127.0.0.1:3088`） |
| `pnpm typecheck` | 对服务端（host）、浏览器（client）与浏览器 E2E（browser）三套 tsconfig 做 `tsc --noEmit` |
| `pnpm lint` / `pnpm check:boundaries` | 静态检查包边界、公开出口/深路径导入与循环依赖；支持 `--root <dir>` 夹具 |
| `pnpm test` | 运行全部 Vitest 测试（`packages/*/tests`、`apps/*/tests`、`tests/**`）；`test:unit` 只跑各包，`test:integration` 跑 `tests/integration`、`tests/e2e`、`tests/recovery`；`test:watch` 为监听模式 |
| `pnpm test:browser` / `test:browser:headed` | Playwright 浏览器 E2E（Chromium）：先构建 Web 再运行 `tests/e2e/browser/` 的 8 个 spec / 25 条用例；`headed` 为有界面模式；与 `pnpm test` 分离，首次需安装 Chromium；详见[前端浏览器 E2E 与设计清理](docs/development/frontend-e2e.md) |
| `pnpm docs:generate` | 从可信源码声明生成 `docs/reference/generated/` 的 `tools.md`、`events.md`、`config.md`、`persistence.md`（`--check` 只比较不写） |
| `pnpm docs:check` | 依次检查 front matter、相对链接与锚点（含 `AGENTS.md`、`.agents/notes/` 活跃笔记与 `.agents/skills/**`）、索引覆盖、R/A/T 编号与追踪、生成目录漂移、持久化表覆盖、JSON 与 README 测试路径、包/应用 README 最低要求 |
| `pnpm docs:links` | 只检查活动文档的相对链接与锚点 |
| `pnpm run verify-notes` | 校验 `.agents/notes/` 的目录/命名/互链、头块/骨架/备选与归档封印；规则与阶段见[文档治理方案](docs/development/documentation-governance.md) |
| `pnpm run archive-note` / `notes:board` / `notes:anchors` | 归档笔记并更新封印 / 生成 `.agent/notes-board.html` 决策看板 / 软检查代码中的 `// Note:` 锚点；用法见 [Agent Notes 说明](.agents/notes/README.md) |
| `pnpm check:legacy` | 运行旧 Python 原型归档的快速测试（`python3 legacy/run_tests.py --quick`，离线） |
| `pnpm verify` | 依次执行 `typecheck`、`build`（含边界检查）、`test`、`docs:check`、`verify-notes` |

验收场景 A01～A30、R/T/A 追踪与证据位置见 [验收矩阵与故障演练](docs/development/acceptance.md)；文档分层、决策记录（Agent Notes）与门禁见[文档治理方案](docs/development/documentation-governance.md)，Agent 常驻规则见 [AGENTS.md](AGENTS.md)。本仓库不把旧 Python 原型的测试结论当作新系统的验收证据。

当前本机已运行并记录的结果（2026-12-24 全量复跑结果）：`pnpm run typecheck`（host + client + browser）0 错误、`pnpm run check:boundaries`（156 文件）0 错误、`pnpm run build` 成功（Vite 产出 `apps/web/dist`、tsup 产出 `apps/server/dist/index.js`）、`pnpm run test` 全量 60 文件 / 522 用例全部通过（`packages` 28 文件 / 412 用例、`apps/web` 20 文件 / 66 用例、`tests/integration` 10 文件 / 41 用例、`tests/recovery` 1 文件 / 2 用例、`tests/e2e` 1 文件 / 1 用例；含 `approval-auth`、`runtime-guards`、`migration-recovery`、`security` 5 例、`commands` 等前端用例）；`pnpm run test:browser` 浏览器 E2E **8 文件 / 25 条用例全部通过**（Chromium headless；`layout` 9、`main-flow` 2、`home-git` 1、`approval-lifecycle` 6、`review-decision` 1、`history` 3、`settings` 1、`accessibility` 2）；`pnpm start` 以构建产物与临时数据目录在 3199 端口复核（`/api/v1/health` 200、`/` 200 且返回 `<title>序流 · SE Workflow</title>`、`/api/v1/session` 设置 HttpOnly/SameSite=Strict 的 `sew_session` Cookie、SIGTERM 干净退出码 0）、`pnpm docs:check` 8 项 PASS 且 `docs:generate --check` 一致、`pnpm run verify-notes` 通过（6 篇 implemented 笔记、0 篇归档）；`legacy` 快速测试 732 条通过（仅旧归档回归参照）。验收场景 A01～A30 的自动化证据与真实缺口见验收页；真实模型付费请求、真实浏览器人工目测/截图敏感检查、历史检查点折叠、`read_image` 像素、任务 revision 图展开/阶段 group node、设置“偏好”页签与 `ui.autoFollow` 等不在自动化范围或尚未实现。以上为 2026-12-24 全量复跑结果。

## 目录结构

```text
apps/
  server/            本机服务入口：装配、HTTP、SSE、持久化、恢复
  web/               Vite + React + React Flow 前端
packages/
  contracts/         纯类型、Schema、事件、工具与 API 契约
  core/ llm/ context/ agents/         Agent 循环、双协议模型、上下文压缩、角色
  workflow/ team/ interaction/       状态机、讨论与审查、任务调度与信箱、审批与表单
  workspace/ tools/                  路径安全、基线、变更、Shell 与工具定义
  storage/ history/ observability/   SQLite/对象、只读历史投影、tslog 诊断
  test-support/      假模型、临时仓库、夹具
docs/                需求、设计、用户指南、接口、开发、模板、决策、发布快照与归档
examples/            脱敏输入与产物样例（测试/演示用，非真实数据）
scripts/             开发、边界检查、文档生成与检查等仓库脚本
AGENTS.md / CLAUDE.md  Agent 与协作者常驻规则（CLAUDE.md 为链接；治理方案见 docs/development/documentation-governance.md）
.agents/             跟踪的治理目录：notes/（决策笔记）与 skills/（write-notes-like-deepseek）
.claude/skills       指向 .agents/skills 的兼容链接
.github/             CI（verify / browser-e2e / legacy）与 PR 检查清单模板
tests/               integration / e2e / recovery 跨包场景（e2e 为真实监听端口冒烟）
  e2e/browser/       Playwright 浏览器 E2E（8 个 spec / 25 条用例；真实服务 + 假模型 + Chromium）
legacy/              旧 Python 原型的只读归档（含旧测试、基准、脚本与启动文件）
workflow-ui.html     单文件交互设计稿（静态离线演示，不连接模型或改写文件）
task.md              平台重构实施任务（T01～T18 状态与证据；非运行时产物）
playwright.config.ts 浏览器 E2E 配置（testDir、产物目录、Chromium/zh-CN、单 worker）
tsconfig.browser.json 浏览器 E2E 与 playwright.config.ts 的类型检查配置
```

## 文档入口

| 想了解 | 从这里开始 |
|---|---|
| 全部文档与阅读路径 | [docs/README.md](docs/README.md) |
| 当前业务范围与 R01～R28 | [需求规格说明书](docs/requirements.md) |
| 模块、边界、数据与关键时序 | [设计规格说明书](docs/design.md) |
| 怎么用：澄清、裁决、审查、审批、交付 | [从需求输入到代码交付](docs/user/guide.md) |
| 贯穿示例 · 实验室设备预约 | [user/example.md](docs/user/example.md) |
| 查看过去的工作流与只读回放 | [user/history.md](docs/user/history.md) |
| 接口、工具、持久化、配置、模型兼容 | [docs/reference/README.md](docs/reference/README.md) |
| 工具/事件/配置/表目录（由源码生成） | [docs/reference/generated/](docs/reference/README.md#生成目录) |
| 状态机、讨论、执行、运行历史 | [docs/subsystems/README.md](docs/subsystems/README.md) |
| 验收矩阵、故障演练与证据 | [验收矩阵与故障演练](docs/development/acceptance.md) |
| 浏览器 E2E、设计清理与修复清单 | [前端浏览器 E2E 与设计清理](docs/development/frontend-e2e.md) |
| 旧原型迁移对照与数据分界 | [旧项目与文档迁移对照](docs/development/migration.md) |
| 目录、包边界与文档维护规则 | [仓库目录与包边界](docs/development/repository.md)、[文档系统与维护规则](docs/development/documentation.md) |
| 文档治理、决策记录与 Agent Notes | [文档治理方案](docs/development/documentation-governance.md)、[AGENTS.md](AGENTS.md)、[Agent Notes 说明](.agents/notes/README.md) |
| 参与开发 | [CONTRIBUTING.md](CONTRIBUTING.md) |
| 安全边界与漏洞报告 | [SECURITY.md](SECURITY.md) |
| 发布变化 | [CHANGELOG.md](CHANGELOG.md) |
| 1.0.0 发布快照 | [docs/releases/1.0.0.md](docs/releases/1.0.0.md) |
| 旧 Python 原型与归档材料 | [legacy/README.md](legacy/README.md)、[旧版资料归档索引](docs/archive/legacy/README.md) |

单文件交互稿可直接用浏览器打开 [workflow-ui.html](workflow-ui.html)：它使用本地示例数据与内联图形演示页面布局，刷新后复位，不连接模型、不启动进程、不改写工作区。

## 与旧 Python 原型的关系

- 迁移基线为 `2450af5` 的 Python 原型；旧代码、旧测试、旧基准、旧脚本与旧 CI 已整体移入 [legacy/](legacy/README.md)，**只读归档，不再作为默认入口**，也不再接收新功能。
- 旧根目录入口（`python3 app.py`）、旧 `web/` 页面、`examples/` 中的旧规格样本与旧 `tests/` 都不在新根路径；如需运行旧原型，见 [legacy/README.md](legacy/README.md)。
- 旧 `projects/`、`data/`、`runs/` 等本机运行数据不随仓库迁移，也不导入新系统。新运行历史只从新系统实际创建的运行开始；旧事件不会转换成可继续执行的命令、审批或任务。
- 旧文档（`docs/SPEC.md`、`DESIGN-ALIGNMENT.md`、`CHECKLIST.md`、ADR-006/007/008、课程交接与评测证据、旧截图等）归档在 [docs/archive/legacy/](docs/archive/legacy/README.md)，保留原编号与正文，不作为当前操作指南或验收证据。
- 旧原型中的执行副本与签收写回、设计审查、强制验收批次、外部卷子判分与离线模拟成功路径不进入新版主流程；旧 Python 的“想法 → 多体讨论 → 规格 → 编排”需求被保留并重构为上面的单机流程。完整对照见 [旧项目与文档迁移对照](docs/development/migration.md)。

## 已知限制

- **本地单用户**：只绑定本机回环地址，没有登录、多用户、远程协同或公网部署；不要把服务暴露到局域网或公网。
- **全应用单运行**：等待、暂停、恢复中的运行仍占用唯一名额；需要同时处理其他工作区时只能查看历史，不能另起运行。
- **共享目录直接写入**：执行者的文件修改立即生效，取消运行或拒绝后续命令**不会回滚已写文件**；平台不提供执行副本、自动提交、合并、发布或整目录覆盖。重要工作请提前自行保存版本。
- **Shell 不是沙箱**：命令以当前系统用户权限运行，可访问宿主允许的其他路径与网络；应用层路径校验和审批不能替代操作系统隔离。“全部批准”只影响当前运行，重启、取消或结束即复位。
- **初版不覆盖**：多用户远程协同、同时多个运行、在线任意编辑规格、拖动节点改业务顺序、固定技术栈脚手架、强制验收批次，以及把模拟模型当作正式执行结果。
- **端到端/恢复测试**：`tests/integration` 覆盖主线、审批、审批授权、运行保护、历史、复议返工、任务、安全、会话与文档夹具；`tests/recovery` 覆盖崩溃恢复与 SSE 续读；`tests/e2e/smoke.spec.ts` 以真实监听端口验证静态页/会话/幂等/404；`tests/e2e/browser/` 以 Playwright + Chromium 覆盖布局/视觉审计、真实 UI 主流程、审批生命周期、历史只读与分页、设置、键盘与焦点（8 文件 / 25 用例，独立命令 `pnpm run test:browser`，CI 有独立 `browser-e2e` job）。真实浏览器人工目测与截图敏感信息检查仍未自动化；A03/A06/A09/A10/A12/A14/A16/A23 另有少量未自动化细节，断网/重连的真实浏览器复现仍由接口/单测覆盖；历史检查点折叠、`read_image` 像素传输、任务 revision 图展开/阶段 group node、设置“偏好”页签与 `ui.autoFollow` 等尚未实现（见验收页“缺口”与“已知限制”）。
- **旧原型仅归档**：`legacy/` 依赖 Python 3.10+ 与 Selenium/Pytest/Behave 等旧测试依赖，只保证归档可查阅与旧测试可尝试运行，不再随新系统演进；其旧测试结论不代表新系统状态。
