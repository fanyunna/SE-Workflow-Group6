---
title: "仓库目录与包边界"
kind: development
status: decided
summary: "当前仓库布局、包分层规则与开发入口。能力包通过公开出口和 contracts 协作，由 scripts/check-boundaries.ts 静态检查边界与循环依赖。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　development

# 仓库目录与包边界

参考 DeepSeek Harness 的 apps、packages 能力分组、包内契约和独立脚本。本页描述当前仓库的实际布局：TypeScript 模块化单体（Fastify + SQLite + React），14 个能力包与 2 个应用。旧 Python 原型已归档到 `legacy/`，旧文档在 `docs/archive/legacy/`。

## 目录树

```text
SE-Workflow-Group6/
├── README.md                         用户入口与当前能力
├── CONTRIBUTING.md                   本地开发、提交和文档检查
├── CHANGELOG.md                      面向使用者的发布变化
├── SECURITY.md                       本地服务、密钥与命令权限说明
├── AGENTS.md / CLAUDE.md             Agent 与协作者常驻规则（CLAUDE.md 为链接；治理方案见 docs/development/documentation-governance.md）
├── task.md                           平台重构实施任务（T01～T18 状态与证据）
├── workflow-ui.html                  单文件交互设计稿（脱机演示）
├── .agents/                          跟踪的治理目录：notes/（工程决策笔记）与 skills/（write-notes-like-deepseek）
├── .claude/skills                    指向 .agents/skills 的兼容链接
├── .github/workflows/ci.yml          自动检查（verify + browser-e2e + legacy quick tests）；.github/pull_request_template.md 为 PR 清单
├── package.json / pnpm-workspace.yaml / pnpm-lock.yaml
├── tsconfig.json / tsconfig.base.json / tsconfig.client.json / tsconfig.host.json / tsconfig.browser.json
├── vitest.config.ts / playwright.config.ts / tsup.config.ts
├── apps/
│   ├── README.md                      应用索引
│   ├── web/
│   │   ├── README.md                  页面入口、实现位置与测试说明
│   │   ├── index.html / vite.config.ts
│   │   ├── src/app/                   路由、布局、主题、会话
│   │   ├── src/features/              workspaces、history、flow、timeline、
│   │   │                              discussion、execution、approvals、artifacts、runs、reviews、settings、commands、delivery、files
│   │   ├── src/components/            通用控件
│   │   ├── src/transport/             请求、SSE 续读和缓存更新
│   │   └── tests/                     组件与交互（Vitest + Testing Library）
│   └── server/
│       ├── README.md                  装配、生命周期及安全边界
│       ├── src/app.ts                 服务装配（createApp）
│       ├── src/routes.ts              路由、鉴权、输入输出映射
│       ├── src/runtime.ts             回合执行、压缩、恢复与事件
│       ├── src/tool-exec.ts           工具执行、审批与命令消费
│       ├── src/answers.ts            交互回答与裁决落库
│       ├── src/history-source.ts      只读历史端口实现
│       ├── src/turn-context.ts        模型上下文装配
│       ├── src/security.ts / sse.ts / errors.ts
│       └── tests/                     当前为空；HTTP/安全/恢复场景由 tests/integration、tests/recovery、tests/e2e 覆盖
├── packages/
│   ├── README.md                      能力包索引
│   ├── contracts/src/{domain/,index.ts,llm.ts}   纯类型、Schema、事件、工具与 API 契约
│   ├── core/src/{run,types,preview,index}.ts     Agent 回合循环 runAgentTurn
│   ├── llm/src/{chat,responses,factory,sse,transport,errors,credentials,url,value,index}.ts
│   ├── context/src/{estimate,budget,trim,compaction,prompts,index}.ts
│   ├── agents/src/{roles,index}.ts             内置角色库与岗位/阶段提示词
│   ├── workflow/src/{state,discussion,artifacts,review,index}.ts
│   ├── team/src/{plan,schedule,messages,scopes,index}.ts
│   ├── history/src/{project,reader,index}.ts   只读投影与历史查询
│   ├── interaction/src/{forms,approvals,index}.ts
│   ├── workspace/src/{path,glob,git,baseline,files,credentials,shell,diff,fsutil,errors,index}.ts
│   ├── tools/src/{registry,index}.ts           工具注册表与权限矩阵
│   ├── storage/src/{migrations,schema,store,instance-lock,index}.ts
│   ├── observability/src/index.ts              tslog 日志、脱敏与按日文件（degraded 仅内部标记）
│   ├── observability/tests/logger.spec.ts      A21/A28 日志与脱敏
│   ├── storage/tests/migration-recovery.spec.ts 迁移备份/失败恢复/checksum（4 用例）
│   └── test-support/src/{fake-adapter,fixtures,fs,sanitize,index}.ts
├── docs/
│   ├── README.md                       阅读路径与总目录
│   ├── requirements.md / design.md / frontend.md
│   ├── user/                           首次使用、审批与运行历史
│   ├── subsystems/                     工作流、讨论、历史与执行
│   ├── reference/                      手写接口说明；generated/ 为生成目录
│   │   └── generated/                  tools.md、events.md、config.md、persistence.md
│   ├── development/                    结构、迁移、文档维护、验收与前端浏览器 E2E
│   ├── cookbook/                       扩展与排障操作
│   ├── decisions/                      决策编号和替代关系
│   ├── templates/                      维护和产物模板
│   ├── releases/                       1.0.0 发布快照与后续版本快照
│   └── archive/legacy/                 迁移后保存的历史材料（不参与活动文档检查）
├── examples/                          脱敏输入和规格样例
├── scripts/
│   ├── dev.ts                          同时启动本机服务与 Vite
│   ├── check-boundaries.ts             包边界、深路径导入与循环依赖检查
│   ├── docs-generate.ts                生成 docs/reference/generated/（--check 只比较）
│   ├── docs-check.ts                   文档总检查（front matter/链接/索引/编号/漂移/表覆盖/README）
│   └── check-links.ts                  活动文档相对链接与锚点检查
├── tests/
│   ├── integration/                    跨包集成（golden-path、审批、审批授权、历史、复议返工、任务、运行保护、安全、文档夹具等）
│   ├── recovery/                       崩溃恢复与 SSE 续读（restart.spec.ts）
│   └── e2e/                            真实监听端口冒烟（smoke.spec.ts）与浏览器 E2E（browser/*.spec.ts：8 个 spec / 25 条用例 + 辅助模块）
├── legacy/                             旧 Python 原型的只读归档
└── .github/workflows/ci.yml            自动检查（verify + browser-e2e + legacy quick tests）
```

花括号是同级文件的简写。apps 只有可运行入口。每个能力组对应一个 workspace 包并自带 README.md，在 `src` 内按职责拆文件；只有存在独立消费者、可替换实现或依赖隔离需求时再拆成叶子包。pnpm 匹配 `apps/*` 与 `packages/*`。包的公开出口是各包 `src/index.ts`，`package.json` 的 `exports` 指向 `./src/index.ts`。

## 分层规则

| 位置 | 可依赖 | 不应依赖 |
|---|---|---|
| `contracts` | 纯类型、Schema 和浏览器可用的校验库（`zod`）与包内相对导入 | Node 内置、HTTP 框架、数据库驱动、其他 `@se-workflow/*` |
| `core`、`context`、`llm`、`agents` | `@se-workflow/contracts` 与包内相对导入 | 其他能力包（含 `core`/`context` 互导）、路由、页面、数据库 |
| `workflow`、`team`、`interaction` | 领域契约、纯逻辑与注入端口；可导入其他能力包公开出口 | React、SQL 表、Shell 进程 API、fastify、better-sqlite3、drizzle-orm |
| `history` | 只读查询端口、契约与纯投影；`@se-workflow/contracts` | 任务投递、模型、工具、团队、核心、工作区写/执行实现 |
| `tools`、`workspace` | 已定义端口及对应基础设施 | fastify、react/react-dom、better-sqlite3、drizzle-orm |
| `storage` | 契约、`better-sqlite3`、`drizzle-orm` 与 Node 内置 | fastify、react/react-dom、workflow、team |
| `observability` | `@se-workflow/contracts`、`tslog` 与 Node 内置 | 其他能力包 |
| `test-support` | 契约、`@se-workflow/llm`、`isomorphic-git` 与测试夹具 | 生产服务端路径（仅测试使用） |
| `apps/server` | 全部 `@se-workflow/*` 公开出口、fastify 等 | `react`/`react-dom`、前端组件与渲染细节 |
| `apps/web` | `@se-workflow/contracts`、react/react-dom、`@xyflow/react`、`@tanstack/react-query`、`zustand`、`react-markdown`、`remark-gfm` 与自身 `src` 相对路径 | Node 内置、其他 `@se-workflow/*`、任何 `packages/*/src` 相对路径、宿主文件与凭据 |

将跨层调用表示为端口。例如 engine 提交 DispatchTask，scheduler 产出可运行任务，agent-loop 从注入的 ToolRegistry 执行调用。mailbox 只发事件，不导入 engine；server 将事件投递给协调者。包间只从公开 exports 导入，禁止跨包深路径（`@se-workflow/<pkg>/src/...`、`../../packages/<pkg>/src/...`）或导入其他包的 `tests/`；能力包不得引用 `@se-workflow/server`。`history` 只读，不触发模型、工具、审批或真实目录读取。

### 边界检查

`scripts/check-boundaries.ts`（`pnpm lint` / `pnpm check:boundaries`，`pnpm build` 前置步骤，CI 执行）用 TypeScript AST 读取 `packages/*/src` 与 `apps/*/src` 的 import（含 `import type`、`export ... from`、动态 `import()`、`require()`），按上表与 task 的规则报告 `文件:行` 与修复提示；同时根据包级 import 图检测循环依赖并打印环路径。支持 `--root <dir>` 以便夹具测试；当前仓库检查通过。规则细节与有意放行项（例如 `interaction` 允许 `node:crypto`）以脚本文件头注释为准。

## 包内部约定

```text
packages/team/
├── README.md
├── package.json
├── src/
│   ├── index.ts          公开导出
│   ├── plan.ts           任务图校验与拓扑排序
│   ├── schedule.ts       就绪队列、资源冲突与暂停
│   ├── messages.ts       信箱序号、消息路由与任务状态迁移
│   └── scopes.ts         范围规范化、重叠判定与租约
└── tests/
    ├── plan.spec.ts
    ├── schedule.spec.ts
    ├── messages.spec.ts
    └── scopes.spec.ts
```

角色模板单一来源放在 `agents/src/roles.ts` 的内置角色库，用户模板在 SQLite。提示词放在 agents 的岗位/阶段提示词；业务动作和转换保留在 workflow。数据库迁移随 `storage/src/migrations.ts` 管理。公共组件不感知具体角色，节点只消费投影视图。运行时数据、密钥、构建结果、依赖目录不进仓库。

## 开发入口与脚本

根脚本与 `scripts/` 已落地；命令与实现一致（完整列表见 `package.json`）：

| 命令 | 实际行为 |
|---|---|
| `pnpm dev` | `scripts/dev.ts` 同时启动本机服务（默认 `127.0.0.1:3088`）与 Vite（`127.0.0.1:5173`，代理 `/api`） |
| `pnpm dev:server` / `pnpm dev:web` | 只启动服务端入口或 Vite |
| `pnpm build` | 先 `check:boundaries`，再 `build:web`（Vite）与 `build:server`（tsup） |
| `pnpm start` | 运行 `apps/server/dist/index.js`，由服务端统一提供页面与接口 |
| `pnpm typecheck` | `tsc -p tsconfig.host.json --noEmit && tsc -p tsconfig.client.json --noEmit && tsc -p tsconfig.browser.json --noEmit`（host + client + browser 三段） |
| `pnpm lint` / `pnpm check:boundaries` | `scripts/check-boundaries.ts`（同义） |
| `pnpm test` | 全部 Vitest 测试（`packages/*/tests`、`apps/*/tests`、`tests/**`） |
| `pnpm test:unit` / `test:integration` | 只跑各包 / 跑 `tests/integration`、`tests/e2e`、`tests/recovery` |
| `pnpm test:browser` / `test:browser:headed` | 先 `build:web`，再用 Playwright + Chromium 运行 `tests/e2e/browser/`（8 个 spec / 25 条用例）；`headed` 为有界面模式；首次需 `pnpm exec playwright install chromium`；与 `pnpm test` 分离 |
| `pnpm docs:generate` / `docs:check` / `docs:links` | 生成参考目录 / 文档总检查 / 仅链接与锚点检查 |
| `pnpm check:legacy` | `cd legacy` 语义下运行旧 Python 快速测试（`python3 legacy/run_tests.py --quick`） |
| `pnpm verify` | `typecheck → build → test → docs:check → verify-notes`（`build` 内含边界检查） |

版本通过 `packageManager`（`pnpm@11.28.5`）、`engines`（Node `^24.22.3 || >=26.13.1`）与锁文件固定。CI（`.github/workflows/ci.yml`）在 Node 24/26 以上完整历史检出（`fetch-depth: 0`）执行 `typecheck`、`check:boundaries`、`build`、`test`、生成目录无漂移检查、`docs:check` 与 `verify-notes`（归档基线取 `AGENT_NOTE_ARCHIVE_BASE_REF`）；独立 `browser-e2e` job（Node 24）安装 Chromium 并执行 `pnpm run test:browser`；另单独运行 legacy 快速测试。`pnpm verify` 不包含浏览器 E2E 运行。文档分层、决策双轨与笔记规则见[文档治理方案](documentation-governance.md)。

### 测试分层与目录

| 目录 | 内容 | 运行 |
|---|---|---|
| `packages/<pkg>/tests/*.spec.ts` | 包级单元测试（当前 28 个文件、412 用例；含 `observability/tests/logger.spec.ts`、`storage/tests/migration-recovery.spec.ts`、`history/tests/history.spec.ts` 的 T02 兼容夹具、时间线 `beforeSeq` 分页与审批投影去重；`contracts` 无独立测试由下游覆盖；全量 Vitest 为 60 文件 / 522 用例） | `pnpm test:unit` / `vitest run packages` |
| `apps/web/tests/*.spec.ts(x)` | 组件、交互、SSE/查询纯函数（当前 20 个文件、66 用例；jsdom） | `vitest run apps/web` |
| `tests/integration/*.spec.ts` | 跨包 HTTP/SSE 集成（golden-path、approvals、approval-auth、history、rework、meeting-context、tasks、runtime-guards、security、docs-ci） | `pnpm test:integration` |
| `tests/recovery/*.spec.ts` | 崩溃恢复、重启、SSE 续读（restart） | 同上 |
| `tests/e2e/*.spec.ts` | 真实监听端口冒烟（smoke：静态首页/SPA 回退、无会话 401、会话+CSRF、跨源 403、幂等重放、404 envelope、安全头） | 同上 |
| `tests/e2e/browser/*.spec.ts` | Playwright 浏览器 E2E：`layout`、`main-flow`、`home-git`、`approval-lifecycle`、`review-decision`、`history`、`settings`、`accessibility` 共 8 个 spec / 25 条用例；辅助模块 `harness.ts`、`audit.ts`、`ui.ts`；`_` 开头临时脚本不纳入套件；配置 `playwright.config.ts`、`tsconfig.browser.json` | `pnpm test:browser`（先构建 Web） |
| `apps/server/tests/` | 当前为空；HTTP/安全场景由 `tests/integration`、`tests/recovery`、`tests/e2e` 覆盖 | — |

测试用确定性假模型、真实 SQLite、受控临时 Git 仓库与真实监听端口（e2e 冒烟与浏览器 E2E 均由真实本机服务提供页面/接口）；浏览器 E2E 用 Chromium headless 与构建后的前端，不访问外网、不使用真实用户目录、不指向用户真实项目目录。`tests/e2e/browser/**` 在 `vitest.config.ts` 中排除，浏览器套件与 `pnpm test` 分离。验收证据与缺口见 [验收矩阵](acceptance.md)；浏览器 E2E 规划、覆盖与运行见[前端浏览器 E2E 与设计清理](frontend-e2e.md)。

---

继续阅读　[迁移对照](../../docs/development/migration.md)　·　[能力组清单](../../packages/README.md)
