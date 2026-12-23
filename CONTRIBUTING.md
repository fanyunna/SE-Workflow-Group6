# 参与贡献

本文说明“序流 · SE Workflow”的本地开发、分层边界、提交与文档联动规则。产品范围见 [README.md](README.md)，设计正文见 [docs/README.md](docs/README.md)。

## 本地开发

环境要求：Node.js `^24.22.3` 或 `>=26.13.1`、pnpm 11、Git；Python 3.10+ 只在运行旧版归档 `legacy/` 时需要。依赖版本以 `package.json`、`pnpm-lock.yaml` 与 `packageManager` 为准。

```bash
pnpm install
pnpm dev                 # 本机服务 127.0.0.1:3088 + Vite 127.0.0.1:5173
pnpm typecheck
pnpm test
pnpm run verify          # typecheck → build → test → docs:check
```

- 开发时不要提交 `.env`、`.data/`、`*.sqlite`、`*.log`、`node_modules/`、`.pnpm-store/`、`.tmp-*` 或任何真实用户目录内容；这些已在 `.gitignore` 中排除。
- 测试不访问外网、不使用真实用户目录，也不使用真实模型密钥。临时目录建在 `os.tmpdir()` 或仓库内 `.tmp-*`，用例结束清理；需要模型时使用 `packages/test-support` 的假适配器。
- 真实模型冒烟测试只作为单独、显式标注的检查执行，需自备密钥并明确可能产生费用；不得作为未配置密钥时的替代结果，也不进入默认 CI。
- `pnpm dev` 的 Vite 会把 `/api` 代理到 `127.0.0.1:3088`；构建后由本机服务同时提供页面与接口。服务始终只绑定回环地址，不提供多用户访问。

## 分层与包边界

| 位置 | 可依赖 | 不应依赖 |
|---|---|---|
| `packages/contracts` | 纯类型、Schema 和浏览器可用的校验库 | Node 文件、HTTP 框架、数据库实体 |
| `packages/core`、`packages/context`、`packages/llm` | 契约、模型接口和抽象储存端口 | 具体路由、页面与供应商实现 |
| `packages/workflow`、`packages/team`、`packages/interaction` | 领域契约、Agent 端口、受控调度服务 | React、SQL 表、Shell 进程 API |
| `packages/tools`、`storage`、`workspace`、`llm` 实现 | 已定义端口及对应基础设施 | 前端应用与工作流顶层装配 |
| `packages/history` | 只读查询、对象读取、契约与纯投影 | 任务投递、模型、命令执行、实时目录 |
| `apps/server` | 各服务实现和装配函数 | 前端组件与渲染细节 |
| `apps/web` | 公开协议、UI 模块（`@se-workflow/contracts`） | 服务器内部包、宿主文件与凭据 |

约定：

- 包间只从公开出口 `src/index.ts` 导入，禁止跨包引用其他包的 `src/` 内部文件或测试资源；`apps/server` 是唯一具体装配点。
- TypeScript strict、ESM；源码相对导入带 `.js` 后缀；`tsconfig` 使用 Bundler 解析。
- 前端构建不得带入 Node 内置模块或后端实现；`history` 不触发模型、工具、审批或真实目录读取。
- 工作流动作由服务端在单个 SQLite 事务中写业务行、事件与 outbox；长时操作不占事务。业务校验放在领域包纯函数中，HTTP 层只做身份、结构校验与映射。
- 契约字段只能追加可选字段或新增事件，不修改已有字段名与语义；扩契约时同步更新 API/事件文档、生成目录、夹具与测试。
- 边界由 `pnpm run check:boundaries`（`pnpm lint` 同义）检查，CI 与 `pnpm build` 都会执行；不要在源码里用忽略注释绕过。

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
- 不提交密钥、真实用户数据、本机日志、运行数据库或旧 `projects/`、`data/`、`runs/` 内容；不提交 `node_modules/` 与构建产物。

## 文档联动规则

修改以下内容时，必须在同一变更中更新对应文档与检查：

| 修改 | 同一变更需要一起更新 |
|---|---|
| 增加或修改工具 | 工具 Schema、注册表、权限测试、[工具目录](docs/reference/tools.md)、模型可见行为、对应审批 UI |
| 状态、阶段或新裁决 | 状态机、API 事件、React Flow 状态、旧版本恢复逻辑、[用户操作指南](docs/user/guide.md)与用例 |
| 新供应商或协议能力 | 能力矩阵、协议适配、[配置目录](docs/reference/configuration.md)、流式夹具、凭据说明 |
| 表结构或迁移变化 | 迁移脚本、数据目录、升级与备份说明、旧库恢复测试、[持久化参考](docs/reference/persistence.md) |
| UI 行为变化 | [前端规范](docs/frontend.md)、交互用例、当前截图或草图标注 |
| 破坏性决定或不再兼容的行为 | [决策记录](docs/decisions/README.md)、迁移步骤、[CHANGELOG.md](CHANGELOG.md)、过期文档跳转 |
| 新增能力包或应用 | 对应 `README.md`（用途、公开接口、配置、调用方、失败与取消、模型可见行为、权限、测试与限制）、`packages/README.md` 或 `apps/README.md` 索引、[文档目录](docs/README.md) |

文档与生成目录：

- 规范分册页首使用 front matter：`title`、`kind`、`status`、`summary`；导航型 README 可省略。`decided` 表示已定设计；`implemented` 必须有对应验收证据；历史材料使用 `archived`，放在 `docs/archive/` 下且不参与活动文档检查。
- 需求编号只在 `docs/requirements.md` 定义，决策编号在 `docs/decisions/README.md`，验收场景 A01～A30 在 `docs/development/acceptance.md`；其他页面用相对链接解释，不复制维护大段枚举。
- 从源码声明派生的工具、事件、配置与表目录用 `pnpm docs:generate` 生成到 `docs/reference/generated/`；不要手改生成文件，也不要在源码声明缺失时伪造生成结果。
- `pnpm docs:check` 校验 front matter、相对链接与锚点、索引覆盖、重复编号、生成目录差异、示例与验收编号；CI 必须通过。
- 中文是初版权威正文。`docs/archive/legacy/` 只读，不修改旧编号、标题与正文；归档说明与新增历史入口写到 [归档索引](docs/archive/legacy/README.md)。

## 测试与验收

| 范围 | 命令 | 说明 |
|---|---|---|
| 全部单元与集成 | `pnpm test` | Vitest；默认 CI 门禁 |
| 各包单元 | `pnpm test:unit` | `packages/*/tests/*.spec.ts` |
| 跨包集成 | `pnpm test:integration` | `tests/integration`、`tests/e2e`、`tests/recovery` |
| 类型与构建 | `pnpm typecheck`、`pnpm build` | 构建前先跑边界检查 |
| 文档 | `pnpm docs:check`、`pnpm docs:generate` | 生成目录漂移或链接失效即失败 |
| 旧版归档 | `pnpm check:legacy` 或 `cd legacy && python3 -X utf8 run_tests.py --quick` | 旧 Python 测试，`SE_WORKFLOW_OFFLINE=1`，不联网 |

- 测试用确定性假模型、真实 SQLite、受控临时 Git 仓库和可记录调用的命令执行器；不指向用户正在工作的真实目录。
- 验收用例在文件名或用例名中标注 `A01`～`A30`，并按 [验收矩阵与故障演练](docs/development/acceptance.md) 记录证据：运行 ID、输入夹具、事件序列与脱敏结果。没有证据就不要在文档里把对应能力写成已验收或 `implemented`。
- 浏览器端到端用例依赖本机浏览器环境；环境不具备时以单元、集成与验收页记录为准，不要用假通过代替。
- 改行为时同时补测试与验收记录；修缺陷时补回归用例，并把旧版评测结论仅作为历史参考，不直接当作新系统证据。

## 旧版归档（legacy/）

- `legacy/` 保存迁移前 Python 原型（基线 `2450af5`）的源码、测试、基准、脚本与启动文件，**只读归档**，不接收新功能，也不作为默认入口。
- 不修改旧业务逻辑；如遇仅与目录迁移相关的路径问题，做最小修正并在 `.agent/NOTES-legacy-docs.md` 记录原因。旧测试依赖 Python 3.10+；缺少 Selenium、Pytest、Behave 等依赖时测试可能失败，这属于归档环境限制。
- 旧 `projects/`、`data/`、`runs/` 数据不迁移、不提交，也不导入新系统；旧事件不得转换为可继续执行的命令、审批或任务。
- 旧版入口与运行方式见 [legacy/README.md](legacy/README.md)，旧文档见 [docs/archive/legacy/README.md](docs/archive/legacy/README.md)。

## 提交前检查

- [ ] `pnpm typecheck`、`pnpm build`、`pnpm test`、`pnpm docs:check`、`pnpm run check:boundaries` 通过（或说明未执行的环境原因）。
- [ ] 行为变化有对应测试与验收场景记录；文档与生成目录已同步。
- [ ] 没有真实密钥、用户目录、运行数据、日志或构建产物进入变更。
- [ ] 没有改动 `docs/archive/legacy/` 中的旧正文，也没有改动 `legacy/` 的旧业务逻辑。
- [ ] 提交信息符合 `type(scope) : subject`，一个提交聚焦一件事。
