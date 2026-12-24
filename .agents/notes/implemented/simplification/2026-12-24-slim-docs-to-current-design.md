# Agent Note: 将 docs 收敛为当前项目设计文档

Status: implemented

## Problem

仓库的 `docs/` 同时维护设计文档、文档治理、验收矩阵、实施任务、用户指南、扩展步骤、文档模板与发布快照，根目录还保留安全说明与实施任务表。设计更新时，同一组测试数字、实现进度和验收证据要在多个位置同步，且 `pnpm docs:check` 强制 R/A/T 追踪与任务完成证据，使文档门禁反过来依赖过程文档；读者打开文档目录时也难以先找到当前项目“怎么设计”的正文。

用户要求删除 `SECURITY.md`、`task.md`，精简 `docs/` 并让其中的文档专注于当前项目设计。需要在不留下断链、不破坏文档门禁和不丢失安全限制说明的前提下完成收拢。

## Decision

- **删除过程、历史与操作类文档**：移除根目录 `SECURITY.md`、`task.md`，以及 `docs/development/`、`docs/user/`、`docs/cookbook/`、`docs/releases/`、`docs/templates/maintenance.md`。安全边界中必须保留的限制保留在 README 的“已知限制”；实施与验收历史由 Git 提交记录承载。
- **保留并组织当前设计文档**：`docs/` 保留 `README.md`、`requirements.md`、`design.md`、`frontend.md`、`decisions/README.md`、`subsystems/*`、`reference/*`、`templates/artifacts.md` 与 `templates/README.md`。`docs/README.md` 按设计基线、子系统、接口与数据参考、术语速查重新组织；应用与能力包 README 继续承载实现、失败与测试入口。
- **同步根入口与贡献规则**：README 的文档入口只列当前设计文档；AGENTS.md 指向设计文档、CONTRIBUTING 与 Agent Notes，不再指向过程文档；CONTRIBUTING 收敛为本地开发、分层边界、文档与笔记规则、提交和测试检查，不再要求维护验收矩阵、实施任务或发布快照。PR 模板同步改为检查当前设计文档与生成目录。
- **同步所有引用方**：更新包/应用 README、examples、`.github/pull_request_template.md`、相关旧 Agent Notes、`.agents/notes/README.md` 与技能副本的 `PROVENANCE.md` 中的失效链接；`docs/decisions/README.md` 的 D12/D17 改述为当前设计文档范围，并链接本篇。
- **收敛机械门禁**：`scripts/check-links.ts` 的活动根文件只保留 `README.md`、`CONTRIBUTING.md`、`AGENTS.md`；`scripts/docs-check.ts` 的第 4 项改为只校验 `docs/requirements.md` 的 R01～R28 各定义一次，删除 A/T 与验收矩阵/任务表规则。`tests/integration/docs-ci.spec.ts` 同步移除已删根文件的夹具与 A 编号用例，坏锚点夹具改指向保留的 `docs/design.md`。
- **保持文档门禁的其余约束**：front matter、相对链接与锚点、索引覆盖、生成目录漂移、持久化表覆盖、JSON 与 README 测试路径、包/应用 README 最低要求，以及 Agent Notes 的目录/格式/归档校验继续保留。

## Alternatives considered

- **只删除根目录两个文件，保留 docs 下的过程文档并逐页改写**：改动面最小，也能保留验收与实施记录；但这些页面仍需要持续同步测试数字与实现进度，且与“docs 专注于当前项目设计”的目标冲突，最终仍会反复漂移。选择整类移除。
- **把验收矩阵与实施任务迁入 `.agents/notes/`**：能保留验收追踪并让 docs 只放设计；但脚本与文档仍需维护 R/A/T 追踪和任务完成证据，且验收记录属于测试与提交历史，不应变成另一套常驻设计文档。选择删除并让 Git 保存历史。
- **继续保留 `SECURITY.md`，仅从文档索引移除**：可以保留完整安全边界与漏洞报告流程；但用户明确要求删除该文件，且本地单用户边界、Shell 权限与共享目录风险已在 README 的已知限制中说明。选择删除，必要限制留在 README。
- **将过程文档整体移动到 `docs/archive/`**：能让旧链接继续可达；但会留下大量只读历史页面与索引维护工作，与精简目标相反。Git 历史已经保存可追溯版本。

## Consequences

- **收益**：`docs/` 只描述当前设计，读者入口更短；设计变更只需同步对应设计页与生成目录；文档门禁不再要求维护实施任务与验收矩阵；失效链接在门禁与测试夹具中被显式清理。
- **代价**：仓库内不再有验收矩阵、实施任务表、用户指南、发布快照、文档治理页和维护模板的当前副本，需要从 Git 历史查看；`docs:check` 不再机械校验验收追踪与任务完成证据，测试覆盖与证据纪律改由 CONTRIBUTING 和代码评审约束。
- **边界**：产品运行时为目标项目生成的 `task.md` 仍存在，删除的是仓库自身的实施任务表；Agent Notes 与设计决策仍保留。已删除文档的名称只出现在历史提交与本篇说明中，不再作为活动文档链接存在。

## Verification

- `pnpm run verify`：typecheck（host/client/browser）、边界检查、构建、Vitest 60 文件 / 521 用例（含调整后的 `tests/integration/docs-ci.spec.ts`）、`docs:check` 8 项 PASS 与 `verify-notes`（10 篇 implemented）全部通过。
- `pnpm run docs:links`：76 个活动文档、394 个相对链接、0 错误（含 `docs/`、`AGENTS.md`、活跃笔记、技能副本、应用/能力包 README 与 examples）。
- 本次只改文档、脚本与测试夹具，未改动前端行为，因此未在这次改动中重复运行 `pnpm run test:browser`；`git diff --check` 无空白错误。
