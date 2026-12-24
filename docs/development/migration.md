---
title: "旧项目与文档迁移对照"
kind: development
status: decided
summary: "依据 SE-Workflow-Group6 的 2450af5 版本梳理的迁移对照。迁移已执行：旧代码与旧测试在 legacy/，旧文档与证据在 docs/archive/legacy/；保留原映射表、历史说明与回退步骤。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　development

# 旧项目与文档迁移对照

依据 SE-Workflow-Group6 的 2450af5 版本梳理。迁移已按“先固定历史入口，再按业务能力逐段切换”执行：旧 Python 代码、测试、基准、脚本与旧 CI 归档在 `legacy/`；旧文档、旧截图与课程/评测材料归档在 `docs/archive/legacy/`。本文保留下方原有对照表与历史说明，并在「迁移结果」小节记录归档位置、旧 CI 位置与回退步骤。

> 历史说明：迁移计划阶段本文曾声明“没有移动、删除或覆盖任何仓库文件”；该表述仅描述计划阶段，迁移执行结果见下文「迁移结果」。

## 业务能力迁移

| 旧位置 | 目标归属 | 保留与变化 |
|---|---|---|
| app.py、config.py、start*.bat | apps/server、配置目录、根脚本 | 保留本机服务和绑定操作，去除旧入口对新流程的依赖 |
| web/index.html、web/spec-panel.js、预览页面 | apps/web/src/features | 重建画布、详情与只读预览，取消直接编辑规格入口 |
| idea_to_spec.py、requirements_workflow.py、discussion.py | workflow/engine、discussion | 提问和方案选择前置，替换固定角色互评和两轮上限 |
| roles.py、experts.py | agents/role-library | 清理业务假设，保留专家视角，区分模板与临时角色 |
| doc_templates.py、spec_document.py、design_spec.py、spec_parser.py | workflow/artifacts | 迁移模板、稳定编号与正文完整性，取消设计审查 |
| spec_edit.py、spec_compare.py、spec_report.py | artifacts 与前端版本差异 | 保留比较和回看，取消任意编辑写回 |
| spec_risk.py、spec_quality.py、spec_coverage.py、acceptance_items.py、traceability.py | workflow/review 与需求映射 | 保留可追踪依据，审查以独立角色的意见和用户裁决驱动 |
| graph.py、orchestrator.py、contracts.py、pm_agent.py | team/scheduler、contracts | 保留 DAG、循环检测和受阻传递，加入任务版本与信箱 |
| executor.py、delivery_workflow.py、pipeline.py | core、workflow、tools | 改为真实工具循环和原位代码交付，移除模板冒充执行成功的路径 |
| local_workspace.py、sandbox_deploy.py | workspace | 沿用路径和摘要检查，取消执行副本、等待签收写回与自动部署 |
| llm.py、chat_offline.py | llm、test-support | 供应商适配与测试假模型分离，正式运行不能离线伪造成功 |
| discussion_obs.py、observability.py、metrics.py、attention.py | observability、events | 迁移相关标识、事件和诊断，统一 tslog |
| defect_ledger.py、workflow_revision.py、word_revision_linkage.py | review、artifact_versions | 保留问题追踪和版本关系，历史文档工作流归档 |
| export.py、mini_preview.py、local_product/、product_checks.py、quality_checks.py | 历史演示与测试参考 | 发布包、固定产品技术选型和硬性检查不进入新版主流程 |
| benchmarks/、workflow_benchmark.py、scripts/、tests/、examples/ | test-support、tests、examples | 选取脱敏输入和可重现用例，剥离旧自动验收结论 |

## 文档逐类处理

| 当前资料 | 目标位置 | 处理规则 |
|---|---|---|
| README.md | 根入口 | 重写为产品范围、启动、首次运行、目录和风险说明。旧版保留在历史引用 |
| docs/SPEC.md | docs/requirements.md、docs/design.md | 原文以设计规格作为输入，只覆盖编排片段。抽取定义后标成历史规格 |
| docs/DESIGN-ALIGNMENT.md、docs/CHECKLIST.md | docs/development/acceptance.md | 重建 R 编号与验收映射。原检查结果不可当新系统证据 |
| docs/adr/ADR-006、007、008 | docs/archive/legacy/adr/ | 保留原编号、动机与适用范围，新决策采用独立前缀避免混号 |
| docs/observability-framework-design.md | docs/reference/persistence.md | 借鉴运行标识、记录与回放，按新事件协议重写 |
| docs/assignment1-讨论环节优化案例.md、sample-review.md | docs/archive/legacy/cases/ | 提炼可测试示例，删除对过期入口的当前指引 |
| docs/交接文档.md、最终提交记录.md、根分工与文件对照表.md | docs/archive/legacy/course/ | 保留课程历史，日常维护改用能力组归属 |
| 缺陷台账与逐条核销.md、评测基线.txt、评测报告-分层.md | docs/archive/legacy/evidence/ | 固定当时版本与运行条件，可复用问题进入回归测试 |
| docs/screenshots/ | docs/archive/legacy/assets/ | 历史图随原文保留，新图按当前界面重新采集并脱敏 |
| CHANGELOG.md | CHANGELOG.md | 保留时间顺序，新版明确不兼容行为与数据迁移说明 |

## 迁移结果

迁移已执行完成（基线 `2450af5`，2026-12-23）。旧资料的位置与边界如下：

| 旧资料 | 归档位置 | 说明 |
|---|---|---|
| 旧 Python 源码（`app.py`、`config.py`、`*_workflow.py`、`spec_*.py` 等 44 个 `.py`）、`start*.bat`、`benchmark-sample.json` | `legacy/` 根 | 保持旧相对布局；`ROOT` 自动指向 `legacy/`；`cd legacy && python3 app.py` 可启动旧原型（默认 `http://127.0.0.1:8000`） |
| 旧测试 `tests/test_*.py`、旧 `benchmarks/`、`templates/`、`web/`、`local_product/`、`scripts/`、`examples/` | `legacy/` 同名目录 | 只读归档，不进入新系统测试与构建 |
| 旧 CI `.github/workflows/tests.yml` | `legacy/.github/workflows/tests.yml` | 已加归档说明与 `defaults.run.working-directory: legacy`；位于子目录，GitHub 不会自动执行；新 CI 的 legacy job 只跑 `--quick` |
| 旧根 `README.md` | `docs/archive/legacy/README-legacy.md` | 正文原样保留；根 `README.md` 已重写为新产品入口 |
| 旧 `docs/SPEC.md`、`DESIGN-ALIGNMENT.md`、`CHECKLIST.md`、`observability-framework-design.md`、`adr/ADR-006/007/008`、课程文档、评测证据、旧截图 | `docs/archive/legacy/` 对应子目录 | 原编号、标题与正文保留；旧相对链接可能失效；索引见 [旧版资料归档索引](../archive/legacy/README.md) |

迁移后的新入口与边界：

- 新系统入口在仓库根：`pnpm dev` 或 `pnpm build && pnpm start`（默认 `http://127.0.0.1:3088`）；旧 Python 入口 `python3 app.py`、`start.bat`、旧 `web/` 页面不再位于根目录。
- 新根 `tests/` 只放新系统的集成/恢复/端到端用例；旧测试在 `legacy/tests/`。旧 Python 快速测试 `cd legacy && python3 -X utf8 run_tests.py --quick`（`SE_WORKFLOW_OFFLINE=1`）迁移时验证为 732 条通过，仅作回归参照，不构成新系统验收证据。
- 旧 `projects/`、`data/`、`runs/` 运行数据不随仓库移动、不导入新系统；新运行历史只从新系统实际创建的运行开始。
- 新系统文档在 `docs/` 活动目录；旧资料只在 `docs/archive/legacy/`，归档不参与 `docs:check` 的活动文档检查。
- 旧全量测试在 Linux 上有 4 条既有失败（`legacy/tests/test_suite_mount_wiring.py` 对绝对 POSIX 路径执行 `strip("/")`；旧 CI 只跑 Windows），未改旧业务逻辑；详见 [legacy/README.md](../../legacy/README.md)。

### 回退步骤

1. 停止新服务：结束 `pnpm start` 或开发进程（`pnpm dev` 的 Ctrl+C 会同时停止服务与 Vite）；确认没有遗留的本机服务进程占用 3088。
2. 备份新系统数据目录（默认 `$XDG_DATA_HOME/se-workflow` 或 `~/.local/share/se-workflow`，macOS `~/Library/Application Support/se-workflow`，Windows `%APPDATA%\se-workflow`；可用 `SE_WORKFLOW_DATA_DIR` 覆盖），其中包含 `workflow.sqlite`、`objects/`、`logs/`、`backups/`。如需回退数据库结构：停止服务后，用迁移前自动生成的 `backups/pre-migration-v{from}-{ts}.sqlite` 与同名 `.manifest.json`（对象 hash/size 清单）核对并恢复原库（迁移失败时系统会先自动恢复并拒绝启动；详见 [持久化参考](../reference/persistence.md)）；不要用删除数据库的方式解决版本冲突。
3. 如需回到旧原型：`cd legacy && python3 app.py`（Python 3.10+；依赖见 `legacy/README.md`），并恢复旧数据备份。旧版数据目录（`projects/`、`data/`、`runs/`）保留在原位置，不被新系统改写。
4. 新系统对目标项目目录已经产生的修改不会自动撤销（共享目录直接写入、取消不回滚）；回退前逐项核对这些文件，必要时用版本控制或备份恢复。
5. 旧版与新系统不要同时写同一个真实目标目录；旧运行数据不会转换为新系统可继续执行的命令、审批或任务。
6. 回退后在旧环境重新运行旧快速测试确认：`cd legacy && SE_WORKFLOW_OFFLINE=1 python3 -X utf8 run_tests.py --quick`。

## 实施与回退顺序

> 以下为迁移实施时的计划与执行顺序记录（已完成）；当前回退操作以「迁移结果」小节的步骤为准。

1. 实施前记录旧 HEAD、分支、本地修改和未跟踪资料，保留可访问的历史引用。不要使用会清除用户文件的命令。
2. 先新增 apps、packages、新文档和隔离的测试夹具。旧 Python 仍可在自己的环境运行，不让两套系统同时写同一个真实目标目录。
3. 完成一次从需求到交付的可重复测试，逐类迁移旧用例。优先覆盖 test_orchestration、test_local_workspace、test_discussion、test_experts、test_workflow_sessions、test_versioning。针对旧签收和设计审查用例明确标注被替代原因。
4. 旧 projects/、data/、runs/ 与环境配置可能包含私人数据。默认保留原位置。若后续需要导入，只读提取模板和成品文档，先预览冲突，验证数量和摘要后单独写入。禁止恢复旧任务为活动命令。
5. 新版可运行且验收记录完整后切换根入口和 CI。最后在独立变更中归档旧代码和过期启动说明。回退时停止新服务、恢复旧入口及数据备份，已经在目标目录产生的修改由用户逐项核对。

## 历史数据分界

初版保留原 Python 运行资料和原始目录，记录其对应的旧系统版本。新版运行历史只从新系统受理的运行开始。禁止把旧演练事件转换成可继续执行的命令、审批或任务。未来如需旧记录浏览，另建只读导入流程并保存来源和缺失项。本版不依赖导入即可启动。
