# Agent Note: 从项目 .env 加载本机配置

Status: implemented

## Problem

README 的“快速开始”原先用 `export DEEPSEEK_API_KEY=...` 设置凭据。用户希望把本机配置放进项目根目录的 `.env`，并提供可提交的模板文件，避免每次打开终端重复导出，也避免把真实密钥写入文档或命令历史。项目已有 `.gitignore` 忽略 `.env` 并放行 `.env.example`，但启动脚本此前没有读取项目 `.env`。

## Decision

- 新增根目录 `.env.example`，提供 `DEEPSEEK_API_KEY` 空白模板与可选的 `SE_WORKFLOW_PORT`、`SE_WORKFLOW_DATA_DIR` 注释示例；不包含任何真实密钥。`.env` 继续由 `.gitignore` 忽略，`.env.example` 可提交。
- `package.json` 的三个根启动脚本使用 Node 原生的环境文件选项：
  - `dev`：`tsx --env-file-if-exists=.env scripts/dev.ts`
  - `dev:server`：`tsx --env-file-if-exists=.env apps/server/src/index.ts`
  - `start`：`node --env-file-if-exists=.env apps/server/dist/index.js`
- 选择 `--env-file-if-exists` 而非 `--env-file`：未创建 `.env` 时仍可启动，不强制每个环境都准备文件；Node 已存在同名环境变量时优先保留 shell 值，避免 `.env` 覆盖外部注入。
- `pnpm dev` 由 `scripts/dev.ts` 继承已加载的 `process.env` 再启动子进程，因此服务端和 Vite 代理端口都读取同一份配置；`pnpm dev:web` 不需要凭据，不加载 `.env`。
- README 的“快速开始”改为 `cp .env.example .env` 后编辑 `.env`，并保留“shell 环境变量优先于 `.env`”的说明；`docs/reference/configuration.md` 增加“环境变量与项目 `.env`”一节，`apps/server/README.md` 补充加载行为。文档只描述通过根脚本启动的契约，直接执行 `node apps/server/dist/index.js` 不自动读取 `.env`。

## Alternatives considered

- **引入 `dotenv` 或自写 `.env` 解析器**：可以在任意入口和任意 Node 版本工作，也能自定义覆盖顺序；但项目要求 Node 24/26，原生 `--env-file-if-exists` 已覆盖需求，新增依赖与解析器只会增加维护面。选择 Node 原生选项。
- **在 `apps/server/src/index.ts` 内调用加载函数**：直接执行构建产物时也能读取 `.env`，但会让 `createApp` 入口与进程环境耦合，且需要自己处理文件缺失、解析错误与覆盖顺序；根脚本统一注入更透明。
- **使用必须存在的 `--env-file`**：配置缺失时立即失败，能避免忘记填 Key；但用户可能只通过 shell 注入凭据或使用默认数据目录，强制文件会让 `pnpm dev` 无谓失败。选择 `if-exists`，由首次模型调用前的配置校验提示缺少凭据。
- **把密钥直接写入 `.env.example` 或文档**：最省步骤，但会把真实凭据暴露给仓库和提交历史；明确不接受。

## Consequences

- **收益**：本机配置集中在一个被忽略的 `.env`，快捷启动保持一致；不新增依赖；`.env.example` 给出可复制的完整模板；shell 注入仍可覆盖文件值，适合 CI 或临时测试。
- **代价**：直接运行 `node apps/server/dist/index.js` 或自行调用 `createApp` 的路径不保证读取 `.env`，必须通过根脚本或自行导出环境变量；`.env.example` 中的空 Key 需要用户填写后才可用；`--env-file-if-exists` 依赖 Node 版本（项目 `engines` 已要求 `^24.22.3` 或 `>=26.13.1`）。
- **安全边界**：`.env` 明文保存在本机，仍需按 600 权限或等效方式保护；不要提交 `.env`。测试与默认验证不使用真实 Key，`.env.example` 不包含任何真实凭据。

## Verification

- 在项目根目录临时放置 `.env`（`SE_WORKFLOW_PORT=3299`、`SE_WORKFLOW_DATA_DIR` 指向临时目录、`DEEPSEEK_API_KEY=sk-test-dotenv`）后执行 `pnpm start`，服务监听 3299 端口；确认 `/api/v1/health` 返回 200、`/` 返回 200 且标题为 `SE-Workflow`，启动日志显示临时数据目录，`SIGTERM` 干净退出，随后删除临时 `.env` 与数据目录。
- 使用 `SE_WORKFLOW_PORT=3300 pnpm exec tsx --env-file-if-exists=.env -e ...` 确认 shell 中已存在的同名变量不被 `.env` 覆盖，同时 `DEEPSEEK_API_KEY` 从 `.env` 读入；`pnpm run verify` 全量通过。
