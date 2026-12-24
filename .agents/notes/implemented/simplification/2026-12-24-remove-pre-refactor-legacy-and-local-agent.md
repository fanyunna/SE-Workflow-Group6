# Agent Note: 移除重构前旧代码、旧文档与本地 .agent 产物

Status: implemented

## Problem

重构完成后的仓库仍保留大量只服务于旧 Python 原型的材料：`legacy/` 下的旧源码、测试、基准、脚本、模板与旧 CI 占约 6.7 MB；`docs/archive/legacy/` 下的旧文档、截图与评测证据占约 5.3 MB；`docs/development/migration.md` 与 README、CONTRIBUTING、acceptance、release 等继续描述旧迁移、旧归档与 `pnpm check:legacy`、`legacy-tests`。这些内容不再被新系统运行使用，却持续需要文档、链接检查与测试夹具维护，也会让读者误以为维护两套实现是当前责任。

同时，本地未跟踪的 `.agent/` 目录积累约 204 MB 的旧草稿、审计日志、截图与决策过程文件；`workflow-ui.html` 单文件交互稿已被正式 React 应用取代；`.claude/skills` 兼容链接与 `.github/workflows/ci.yml` 也不再是当前交付/验证方式（仓库当前只在本地运行门禁）。开发者的测试/看板脚本却仍默认写入 `.agent/`，删除目录后会被再次创建，并留下失效的源码注释与文档路径。

## Decision

按用户指令做一次性仓库清理，只保留当前 TypeScript 实现与当前文档：

- **删除旧代码与旧文档**：整个 `legacy/`、`docs/archive/legacy/`（空 `docs/archive/` 一并移除）、`docs/development/migration.md`；保留 `docs/archive/**` 通用排除规则供未来归档使用，但当前无归档文件。Git 历史保留全部被删内容，不在仓库另存副本。
- **删除 `workflow-ui.html`**：设计规范以 `docs/frontend.md`、`apps/web` 实现、浏览器 E2E 与验收证据为准；同步清理 README、docs/README、docs/frontend.md、user/guide、user/history、frontend-e2e、acceptance、repository 与 `icons.tsx` 中的交互稿引用；D06 保留历史决定并注明交互稿已移除。
- **删除 `.claude/`、`.github/workflows/`**：DSH 通过 `.agents/skills/` 发现项目技能；根 `CLAUDE.md` 仍指向 `AGENTS.md`。托管 CI 取消后，门禁统一为本地 `pnpm run verify`（含 `docs:check` 与 `verify-notes`）、`pnpm run docs:generate --check` 与 `pnpm run test:browser`；`.github/pull_request_template.md` 保留为提交前自检清单。`verify-notes` 的归档基线本地默认对照 `HEAD`，需要时手动设置 `AGENT_NOTE_ARCHIVE_BASE_REF`。
- **退役 `.agent/` 路径**：删除 `.agent/`；E2E 默认输出与截图改到已忽略的 `test-results/e2e-artifacts/`，`notes:board` 输出到 `test-results/notes-board.html`；移除 `.gitignore` 的 `.agent/` 与旧原型规则；清理 AGENTS、CONTRIBUTING、PR 模板、文档、技能 PROVENANCE 与 `packages/core`、`apps/web/src/transport/queries.ts` 中指向已删本地笔记的引用。
- **清理旧代码专属配置与门禁**：删除 `check:legacy` 脚本、`legacy-tests` job、`vitest`/`tsconfig` 的 `legacy` 排除、`.gitattributes` 的 `.bat`/`.cmd` 规则、`check-links` 的 `legacy/README.md` 特殊处理、`docs-ci` 夹具中的 legacy/archive 复制；`tests/integration/{approvals,golden-path}.spec.ts` 的临时夹具名 `legacy` 改为 `existing`。
- **文档与治理同步**：更新 README、CONTRIBUTING、SECURITY、examples/README、task、acceptance、frontend-e2e、repository、documentation、documentation-governance、releases/1.0.0、docs/README、docs/development/README、decisions 的 D06/D12/D17/D19 与 `CHANGELOG` 新批次；在治理页阶段 1 清单登记本篇（当前 7 篇 implemented 笔记）。
- **明确保留**：`docs/frontend.md`、`docs/decisions/` 历史基线、`examples/` 当前脱敏样例、`.agents/` 治理目录、`CLAUDE.md -> AGENTS.md`、`.github/pull_request_template.md`、`test-results/` 忽略规则、数据库迁移 v2 能力（与旧原型无关）、`CHANGELOG` 历史批次与 Git 历史。

## Alternatives considered

- **保留 `legacy/` 与旧文档作为只读归档** — 保留历史查阅与旧测试参照，零删除风险；但用户明确要求移除，且它们已不再参与新系统验证，继续支付文档/链接/夹具维护成本并制造“双实现仍受支持”的误解。Git 历史已能保留完整旧代码，仓库内无需再维护副本。
- **把旧代码移到独立分支或 tag 再删除** — 可在仓内保留长期入口；但 Git 历史已经保存全部提交，额外分支只增加分支管理面，且旧代码不接收修复。选择直接删除并依赖 Git 历史。
- **只删除 `.agent/` 内容，保留目录与忽略规则** — 改动最小，不触碰 E2E/看板默认路径；但测试与看板会立刻重新生成 `.agent/`，源码与文档仍指向不存在的本地笔记，用户仍会看到残留目录。选择退役路径并把产物改道到已忽略的 `test-results/`。
- **保留 `.github/workflows/ci.yml` 与 `.claude/skills` 兼容链接** — 保留托管 CI 与 Claude Code 自动发现；但用户明确要求移除，且本地 `pnpm run verify` 已覆盖相同门禁（CI 此前还需要 `fetch-depth: 0` 与归档基线环境变量）。选择删除并在文档、PROVENANCE 与治理页如实说明当前只在本地运行。
- **把 `workflow-ui.html` 留在仓库作为设计参考** — 设计稿可离线演示；但用户要求移除，正式前端规范与实现已能独立表达基线。删除并从各页移除引用，D06 保留为历史决策。

## Consequences

- **收益**：仓库约减少 12 MB 旧代码/旧文档，本地清理约 204 MB `.agent/` 产物；活动文档、配置、脚本与测试不再引用已删除的旧实现或失效路径；`docs:check`/`verify-notes`/`check-links` 检查面与实际内容一致；测试与看板产物统一进入已忽略的 `test-results/`。
- **代价**：仓库不再提供旧原型运行与旧迁移/回退说明；无法在仓库内直接查阅旧文档/旧评测证据，只能通过 Git 历史；不再提供托管 CI，发布前必须在本地显式运行 `pnpm run verify`、`pnpm run docs:generate --check` 与 `pnpm run test:browser`；Claude Code 不再自动发现项目技能；没有单文件交互稿可直接打开。
- **边界与重访条件**：旧系统外部运行数据不在本仓库且未被触碰；D19 旧数据不导入语义不变；`CHANGELOG` 历史批次中的旧路径与旧原型叙述保留为历史，不代表当前入口。若需要旧原型或旧文档，可从 Git 历史恢复对应提交；若未来重新接入托管 CI、需要 Claude Code 技能兼容或需要设计稿，再以新变更恢复并同步门禁/文档。

## Verification

- 结构：`legacy/`、`docs/archive/legacy/`、`docs/development/migration.md`、`.agent/`、`workflow-ui.html`、`.claude/`、`.github/workflows/` 均不存在；活动文档与脚本中不再有对应链接或命令（历史 `CHANGELOG`、上游技能通用说明与传递依赖名除外）。
- `pnpm run verify`：typecheck（host + client + browser）0 错误、边界检查 156 文件 0 错误、build 成功、Vitest 60 文件/522 用例通过、`docs:check` 8/8 PASS、`verify-notes` 7 篇 implemented 笔记通过。
- `pnpm run test:browser`：8 文件/25 条用例通过（Chromium headless；截图与报告写入 `test-results/e2e-artifacts/`）；`pnpm run notes:board` 生成 `test-results/notes-board.html`；`docs:generate --check` 一致；`git diff --check` 无空白错误。
