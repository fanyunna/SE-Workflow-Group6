# 参与贡献

第一次参与开发，可以先按 [README 的快速开始](README.md#快速开始)运行项目。准备修改代码时，先查[模块分工](#分层与包边界)，再根据改动选择[测试](#测试与验证)。如果只改文档，可以直接看[文档维护](#文档与工程笔记)和[提交前检查](#提交前检查)。

## 本地开发

安装 Node.js（`^24.22.3` 或 `>=26.13.1`）、pnpm 11 和 Git 后，在仓库根目录运行以下命令。版本要求以 [package.json](package.json) 为准。

```bash
pnpm install
pnpm dev
```

打开 [http://127.0.0.1:5173](http://127.0.0.1:5173) 即可查看前端。开发时，Vite 会把 `/api` 请求转发给本机服务（`127.0.0.1:3088`）。构建后，页面和接口都由本机服务提供。服务只接受来自本机的连接。

只启动前端（`pnpm dev:web`）或运行自动化测试都不需要模型密钥。要调用真实模型，请在启动前将 [.env.example](.env.example) 复制为 `.env`，填写 `DEEPSEEK_API_KEY`。如果已有 `.env`，直接编辑即可。终端中设置的同名环境变量优先。

## 分层与包边界

### 代码放在哪里？

| 模块 | 负责什么 | 依赖限制 |
|---|---|---|
| `apps/web` | 展示页面，处理用户操作 | 项目内只依赖 `contracts`，不得引入 Node、后端实现、本机文件或凭据 |
| `apps/server` | 处理 HTTP 请求，统一连接各模块的接口与实现 | 不依赖前端组件，其他包也不能反过来依赖它 |
| `contracts` | 定义共享类型、数据结构和校验规则 | 校验库须能在浏览器运行，不依赖 Node 或其他项目包 |
| `core`、`context`、`llm`、`agents`、`observability` | 分别负责 Agent 运行、上下文、模型调用、角色和诊断 | 项目内只依赖 `contracts`，不能互相引用 |
| `workflow`、`team`、`interaction` | 管理流程、分配任务、处理审批和表单 | 通过共享接口和调度服务协作，不直接依赖 UI、HTTP 框架、数据库或 Shell |
| `tools`、`workspace` | 提供工具，管理项目目录和文件改动 | 不依赖 React、Fastify、数据库驱动或 ORM |
| `storage` | 使用 SQLite 和 Drizzle 保存数据 | 不依赖 UI、HTTP 框架、工作流或团队实现 |
| `history` | 读取已保存的记录，整理成时间线和详情 | 只读。不得读取实际项目目录、投递任务、调用模型或工具、触发审批 |

例如，修改审批规则时，HTTP 层只检查调用者身份和请求格式，并转换请求与响应。能否批准由负责审批的业务包判断，判断逻辑写成纯函数。服务端在同一个 SQLite 事务中写入业务记录、事件和待发送消息（outbox）。耗时操作放在事务外。

### 如何引用其他包？

项目使用 TypeScript 严格模式和 ESM。包内使用相对路径时写上 `.js` 后缀。跨包时按包名导入，只使用对方在 `src/index.ts` 中公开的内容。不要直接引用其他包的源码路径或测试文件。

运行 `pnpm check:boundaries` 可检查跨包引用和循环依赖，`import type` 也在检查范围内。遇到报错时，按[依赖规则](scripts/check-boundaries.ts)调整代码，禁止用忽略注释绕过检查。

### 如何扩展接口？

现有字段的名称和含义保持不变。需要传递更多信息时，只能追加可选字段或新增事件。同步更新 [API 和事件文档](docs/reference/api.md)、生成的参考文档、测试数据和用例。

## 文档与工程笔记

项目文档以中文为准。修改后运行 `pnpm docs:check`。

| 这次改了什么？ | 需要同步做什么？ |
|---|---|
| 功能或交互 | 更新[设计文档](docs/README.md)和相关模块的 README。界面变化还要更新[前端规范](docs/frontend.md) |
| 工具、事件、配置默认值或数据库迁移 | 运行 `pnpm docs:generate`，不要手改 `docs/reference/generated/` |
| 需求或设计决策 | R 编号只在[需求规格](docs/requirements.md)中定义，D 编号只在[决策记录](docs/decisions/README.md)中定义，其他页面用链接引用 |
| 新增文档 | 从所在目录的 README 或文档首页链接到新页面。规范文档页首须填写 `title`、`kind`、`status` 和 `summary` |

**什么时候需要写工程笔记？** 如果要改变功能行为、架构、跨文件接口、开发流程、工具链、测试策略、数据存储方式、网络行为或配置格式，请在动手前按 [AGENTS.md](AGENTS.md) 查找同主题的[工程笔记](.agents/notes/README.md)。有就更新，没有就新建。纯排版或样式调整通常无需写笔记。

笔记要说明为什么这样改、考虑过哪些方案、各有什么代价，以及哪些情况尚未验证。有关联的设计决策时，两处互相链接。归档请运行 `pnpm run archive-note`，不要手改已归档的笔记。

## 测试与验证

改动功能时，补上覆盖新行为的测试。修复缺陷时，增加一个能复现原问题的回归用例。

| 改动范围 | 测试写在哪里 | 运行命令 |
|---|---|---|
| 包内逻辑 | `packages/<pkg>/tests/`，通过包的公开接口测试 | `pnpm test:unit` |
| 前端组件与交互 | `apps/web/tests/`（jsdom） | `pnpm test` |
| HTTP、SSE、审批、授权、重复请求与运行保护 | `tests/integration/`，需要实际监听端口时用 `tests/e2e/smoke.spec.ts` | `pnpm test:integration` |
| 数据库迁移、备份与恢复 | `packages/storage/tests/` 和 `tests/recovery/` | `pnpm test` |
| 页面布局、交互与可访问性 | `tests/e2e/browser/` | `pnpm run test:browser` |

**浏览器测试要单独运行。** `pnpm test` 运行全部 Vitest 测试，它和 `pnpm run verify` 都不包含浏览器测试。首次运行前用 `pnpm exec playwright install chromium` 安装 Chromium。调试时用 `pnpm run test:browser:headed` 查看浏览器中的操作。发布前在本地跑完浏览器测试。

自动化测试使用 `packages/test-support` 提供的模拟模型。涉及存储和文件操作时，使用真实 SQLite 和临时 Git 仓库。不要访问外网、使用真实密钥或读写用户目录。临时目录建在 `os.tmpdir()` 或仓库内的 `.tmp-*` 下，用完清理。需要验证真实模型时，单独运行并注明可能产生费用。

文件系统测试在需要时创建链接。目录链接夹具在 Windows 使用 junction，文件符号链接用例仅在 Windows 创建链接返回 `EPERM` 时明确跳过。通用 Shell 用例使用 Node 命令，POSIX 专属的信号、进程组和 FIFO 行为在支持的平台验证。

## 提交规范

每个提交只做一件可以独立审阅的事。相关代码、文档、生成文件、测试数据、用例和工程笔记一起提交。大范围移动或清理文件时，与功能修改分开提交。

提交标题采用 `type(scope) : subject` 格式，例如

```text
docs(repo) : 补充本地开发环境的配置步骤
```

- `type` 表示改动类型，可选 `feat`、`fix`、`docs`、`style`、`refactor`、`perf`、`test`、`build`、`revert`、`chore`。
- `scope` 写受影响的包、应用或领域，如 `workflow`、`web` 或 `repo`。
- `subject` 用中文概括改动，末尾不加句号。冒号前后各留一个空格。

提交正文和 [PR 说明](.github/pull_request_template.md) 都要写清为什么改、改了什么、运行了哪些命令以及结果如何。未运行的检查也要列出并说明原因。

## 提交前检查

- [ ] 运行 `pnpm run verify`，确认类型检查、构建（含包依赖检查）、Vitest、`docs:check` 和 `verify-notes` 全部通过。
- [ ] 如果涉及前端，另行运行 `pnpm run test:browser`。
- [ ] 用 `git diff --check` 检查空白错误，再用 `git status` 和 `git diff --cached` 核对将要提交的文件和内容。
- [ ] 排除无关改动、`.env`、密钥、用户数据、日志、数据库、`.data/`、安装的依赖和构建产物。草稿、截图和报告放在 Git 已忽略的 `test-results/` 中。
