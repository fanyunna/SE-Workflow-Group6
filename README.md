# SE-Workflow

SE-Workflow 是一款在本机运行、供个人使用的 AI 开发工具。你可以先用几句话描述想做的功能。AI 会追问细节，提出方案供你选择，再组织不同角色的 AI 一起讨论、编写需求和设计文档、分工写代码并审查改动。

比如，你想做一个[实验室设备预约系统](examples/idea-appointment.md)。AI 会先问你，预约的是整间实验室还是单台设备？申请由谁审批？设备约满后能不能候补？这些回答会影响后续的设计和实现。

**AI 会直接修改你选中的项目目录。** 你可以在运行历史中回看讨论、自己的决定和每轮审查意见，了解代码为什么这样改。

## 环境要求

- **Node.js** 版本需满足 `^24.22.3` 或 `>=26.13.1`，详见 [package.json](package.json)。
- **pnpm** 使用 11.x，项目指定版本为 `11.28.5`。
- **Git** 用于初始化仓库和对比文件改动。

只有运行浏览器端到端测试时才需要安装 Chromium。

## 快速开始

### 1. 安装依赖并配置模型

在项目根目录运行以下命令。如果已有 `.env`，请跳过复制步骤。

```bash
pnpm install
cp .env.example .env
```

打开 `.env`，在 `DEEPSEEK_API_KEY=` 后填入你的 API 密钥。默认使用 DeepSeek 的 `deepseek-flash` 模型，推理强度为 `high`。请勿将密钥提交到 Git。

### 2. 选择一种方式启动

**开发时**，运行 `pnpm dev`，然后打开 [http://127.0.0.1:5173](http://127.0.0.1:5173)。Windows PowerShell 使用同一命令。按 Ctrl+C 可停止两个服务。

如果 3088 已占用，可以在项目根目录的 `.env` 中设置 `SE_WORKFLOW_PORT=3308`，再运行 `pnpm dev`。Vite 会将 `/api` 转发到同一个本机端口。5173 留给 Vite，启动前请确认它空闲。

**使用构建后的版本时**，依次运行以下命令，然后打开 [http://127.0.0.1:3088](http://127.0.0.1:3088)。此时页面和接口由同一个本机服务提供。

```bash
pnpm build
pnpm start
```

### 3. 选择项目并开始第一次开发

1. 在左侧新建工作区或绑定已有的本机目录。空 Git 仓库也可以使用，已有的未提交改动和未跟踪文件不会阻止启动。
2. 如果目录还不是 Git 仓库，系统会请求你批准 Git 初始化命令。拒绝后，本次工作流不会启动。
3. 输入你的想法，启动工作流并回答 AI 的问题。如果系统提示没有可用模型，请在「设置」中检查模型、供应商和凭据。

### 本机数据存在哪里？

| 系统 | 默认数据目录 |
|---|---|
| Linux | `$XDG_DATA_HOME/se-workflow`，未设置 `XDG_DATA_HOME` 时使用 `~/.local/share/se-workflow` |
| macOS | `~/Library/Application Support/se-workflow` |
| Windows | `%APPDATA%\se-workflow` |

如需更改数据目录，可在 `.env` 中设置 `SE_WORKFLOW_DATA_DIR`，参见 [.env.example](.env.example)。

## 常用开发命令

在仓库根目录运行。提交前用 **`pnpm run verify`** 依次检查类型、构建项目、运行 Vitest，并检查文档和工程笔记。**浏览器测试需要单独运行**，首次运行前先执行 `pnpm exec playwright install chromium`。

| 命令 | 用途 |
|---|---|
| `pnpm dev:server` / `pnpm dev:web` | 单独启动本机服务（3088）或前端开发服务器（5173） |
| `pnpm build` | 检查包之间的依赖关系，再构建前端和服务端 |
| `pnpm build:web` / `pnpm build:server` | 单独构建前端或服务端 |
| `pnpm typecheck` | 检查服务端、前端和浏览器测试的 TypeScript 类型 |
| `pnpm lint` / `pnpm check:boundaries` | 检查跨包导入是否符合约定，以及是否存在循环依赖 |
| `pnpm test` / `pnpm test:watch` | 运行全部 Vitest 测试，或在文件变化后自动重跑 |
| `pnpm test:unit` / `pnpm test:integration` | 分别运行包级单元测试或跨包测试，后者包括服务启动和故障恢复测试 |
| `pnpm test:browser` / `pnpm test:browser:headed` | 构建前端并运行 Playwright 测试，后者会显示浏览器窗口 |
| `pnpm docs:generate` | 从源码生成工具、事件、配置和数据库表的参考文档。加 `--check` 只检查差异 |
| `pnpm docs:check` / `pnpm docs:links` | 全面检查文档，或只检查相对链接和页内锚点 |
| `pnpm run verify-notes` | 检查工程笔记的格式、链接和归档完整性 |

测试范围和提交要求见[贡献指南](CONTRIBUTING.md)。笔记归档、决策看板和代码引用检查见 [Agent Notes 说明](.agents/notes/README.md)。

## 目录结构

| 目录 | 内容 |
|---|---|
| [apps/web](apps/web/README.md) | 用 React 和 React Flow 构建的操作界面和工作流画布 |
| [apps/server](apps/server/README.md) | 本机服务，负责处理请求、推送事件、保存和恢复运行状态 |
| [packages](packages/README.md) | 各功能模块，包括模型调用、工作流调度、审批、文件操作和历史查询 |
| [docs](docs/README.md) | 需求、设计、接口说明和文档模板 |
| [examples](examples/README.md) | 用于演示和测试的脱敏输入与输出示例 |
| `scripts/` | 启动开发环境、检查依赖和生成文档的脚本 |
| `tests/` | 跨模块集成、端到端和故障恢复测试，浏览器用例在 `tests/e2e/browser/` |
| `test-results/` | 本地测试截图、报告和决策看板，请勿提交 |
| `.agents/` | 工程决策笔记和编写笔记的规则 |
| `.github/` | [PR 检查清单](.github/pull_request_template.md)，仓库未配置托管 CI |

## 文档入口

| 想了解什么？ | 推荐阅读 |
|---|---|
| 项目支持哪些功能？ | [需求规格说明书](docs/requirements.md) |
| 各模块如何协作，数据如何流转？ | [设计规格说明书](docs/design.md) |
| 工作流如何组织讨论、执行任务和记录历史？ | [子系统设计](docs/subsystems/README.md) |
| 界面布局和交互有哪些约定？ | [前端交互与视觉规范](docs/frontend.md) |
| 工作流生成的文档包含哪些内容？ | [文档模板](docs/templates/artifacts.md) |
| 如何配置模型、调用接口或查询工具参数？ | [接口与配置参考](docs/reference/README.md)、[从源码生成的参考目录](docs/reference/README.md#生成目录) |
| 为什么采用当前设计？什么情况下会重新考虑？ | [设计决策记录](docs/decisions/README.md)、[工程决策笔记](.agents/notes/README.md) |
| 如何参与开发？ | [贡献指南](CONTRIBUTING.md)、[AI Agent 与协作者须知](AGENTS.md) |
