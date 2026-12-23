# 旧版 Python 原型（只读归档）

本目录保存重构前 Python 原型（迁移基线 `2450af5`）的源码、测试、基准、脚本、模板、示例与旧 CI。**它只用于查阅、对照和回归参考，不再作为仓库默认入口，也不再接收新功能。**

新系统是 TypeScript 模块化单体 + React 前端，入口在仓库根（[README.md](../README.md)）；新系统的需求、设计与验收见 [docs/README.md](../docs/README.md) 与 [验收矩阵](../docs/development/acceptance.md)。旧文档（`docs/SPEC.md`、`docs/CHECKLIST.md`、课程交接、评测证据、旧截图等）归档在 [docs/archive/legacy/](../docs/archive/legacy/README.md)，旧版根 README 见 [README-legacy.md](../docs/archive/legacy/README-legacy.md)。

## 旧原型是什么

旧版是课堂作业阶段的 Python 标准库原型，跑通“想法 → 多体讨论 → 需求规格 → 设计规格 → 任务分解 → 编排 → 执行 → 审查 → 交付”的演示链路，并带有本地 Web 成品模式、外部卷子判分、运行复盘、模板与原型代码生成等能力。它使用扁平目录：`app.py` 提供本机服务与页面，`web/` 是单页前端，`*_workflow.py`、`spec_*.py`、`execution` 相关模块承载流程，`tests/` 是单元测试，`benchmarks/` 与 `examples/` 是外部卷子和规格示例。

## 如何运行

环境：**Python 3.10 或更高版本**（3.8/3.9 不受支持）。平台本体只用标准库，不需要 `pip install`；外部卷子与浏览器相关测试可能额外需要 `pytest`、`behave`、`selenium` 及本机浏览器（旧 CI 通过 `pip install pytest behave selenium` 安装）。

```bash
cd legacy

# 启动旧原型本机服务（默认 http://127.0.0.1:8000；--port/--host 可调）
python3 app.py

# 离线快速测试（跳过最慢的流程层；不联网、不需要 API Key）
SE_WORKFLOW_OFFLINE=1 python3 -X utf8 run_tests.py --quick

# 全量测试（在 Windows 上为旧 CI 口径；见下方平台说明）
SE_WORKFLOW_OFFLINE=1 python3 -X utf8 run_tests.py

# 只跑某层或按名字过滤
python3 -X utf8 run_tests.py --layer 讨论层
python3 -X utf8 run_tests.py -k trace
python3 -X utf8 run_tests.py --list
```

Windows 下也可双击 `start.bat`（旧入口脚本随归档保留）。旧文档中的 `py -3`、`python` 等写法按本机解释器替换即可。AI 模型能力需要旧版 `.env` 中的 `DEEPSEEK_API_KEY`；离线模式下仍可演练需求与编排，但结果不代表真实模型质量。

迁移验证（Linux、Python 3.14、`SE_WORKFLOW_OFFLINE=1`）：

- `python3 -m py_compile app.py` 通过；`import app` 可用且 `app.ROOT` 指向 `legacy/`；`python3 app.py --help` 正常。
- `python3 -X utf8 run_tests.py --quick`：**732 条通过，0 失败**（约 5 秒）。
- 全量 `run_tests.py`：1177 条中 4 条失败，均在流程层 `tests/test_suite_mount_wiring.py`，原因是旧代码对绝对 POSIX 路径执行 `strip("/")` 后丢失前导斜杠（旧 CI 只跑 Windows，该问题此前即存在，不是本次移动引入）。迁移不修改旧业务逻辑，因此保留原状；新 CI 只运行 `--quick`，全量仍以 Windows 口径为准。

## 目录说明

| 路径 | 内容 |
|---|---|
| `app.py`、`config.py`、`contracts.py` | 旧本机服务入口、配置与契约 |
| `discussion*.py`、`idea_to_spec.py`、`requirements_workflow.py`、`design_spec.py`、`spec_*.py` | 讨论、需求与设计规格 |
| `delivery_workflow.py`、`executor.py`、`pipeline.py`、`orchestrator.py`、`graph.py`、`pm_agent.py`、`contracts.py` | 任务分解、编排、执行与交付 |
| `local_workspace.py`、`sandbox_deploy.py`、`local_product/`、`product_checks.py`、`quality_checks.py` | 工作区、沙盒预览、本地成品与检查 |
| `llm.py`、`chat_offline.py`、`roles.py`、`experts.py`、`doc_templates.py`、`templates.py` | 模型、离线与角色/模板 |
| `observability.py`、`metrics.py`、`attention.py`、`defect_ledger.py`、`workflow_revision.py`、`word_revision_linkage.py`、`traceability.py`、`acceptance_items.py` | 观测、复盘、缺陷台账、版本与追溯 |
| `export.py`、`mini_preview.py` | 导出与离线小程序预览 |
| `tests/`、`run_tests.py` | 旧 Python 测试（57 个测试文件）与分层测试入口 |
| `benchmarks/`、`examples/`、`templates/`、`web/` | 旧外部卷子/玩具基准、规格示例、模板与单页前端 |
| `scripts/` | 旧辅助脚本（预览检查、编排对比、缺陷回放、Word 验收等） |
| `.github/workflows/tests.yml` | 旧 CI 归档（windows-latest，全量 unittest；位于子目录，GitHub 不直接运行） |

## 与新系统的关系

| 旧原型能力 | 新系统归属 |
|---|---|
| 旧 `app.py` + `web/` 单页 | `apps/server` + `apps/web`（TypeScript + React + React Flow） |
| 想法 → 讨论 → 需求 | 主持人提问、方案批次、逐题群聊与用户裁决（[讨论子系统](../docs/subsystems/discussion.md)） |
| 规格 → 任务 → 编排 | 需求/设计/`task.md` 版本、任务图、派工确认与改派（[工作流](../docs/subsystems/workflow.md)、[执行](../docs/subsystems/execution.md)） |
| 执行、审查、签收写回 | 共享目录直接执行、需求与代码两次审查、原位交付；**取消执行副本、签收写回、设计审查、强制验收批次** |
| 外部卷子、离线模拟、固定栈脚手架 | 不进入新主流程；新系统用假模型做测试、用验收场景 A01～A30 记录证据 |
| 运行复盘/观测 | SQLite 运行历史、只读回放与 tslog 诊断（[运行历史](../docs/subsystems/history.md)、[持久化](../docs/reference/persistence.md)） |

完整逐项对照见 [旧项目与文档迁移对照](../docs/development/migration.md)。

## 数据与迁移边界

- 旧原型运行产生的 `projects/`、`data/`、`runs/`、`.env`、`server*.log` 以及 `__pycache__/` 都是本机运行数据，**不随仓库迁移、不提交、不导入新系统**；根 `.gitignore` 已覆盖这些目录/文件。旧原型的 `data/experts.json` 等私人状态不在归档中。
- 新系统不读取、不转换旧事件，不把旧审批、旧暂停状态或旧命令重新排队；新运行历史只从新系统实际创建运行开始。
- 旧工作区（`projects/`）如含私人数据，请保留在原位置并自行保管；不要复制进 `legacy/` 或提交到 Git。
- 旧文档已整体迁入 [docs/archive/legacy/](../docs/archive/legacy/README.md)，旧文中的 `docs/...`、`screenshots/...` 等路径按原样保留，链接可能失效，属预期。
- 旧 `.gitignore` 中的部分规则（如 `.venv/`、`_ppt/`、`/example/`、`_shot*` 等）未带入新根 `.gitignore`；如在本目录重建旧环境，请把虚拟环境建在仓库外，避免产生未跟踪文件。

## 维护约定

- 本目录为只读归档：不新增功能、不改旧业务逻辑、不把旧测试结论当作新系统证据。若仅因目录迁移出现路径问题，做最小修正并在项目内部笔记（`.agent/NOTES-legacy-docs.md`）记录。
- 新系统改动与旧原型无关；需要参考旧实现时，优先看新系统的 [设计规格](../docs/design.md) 与对应能力包 README，而不是旧代码。
- 旧测试的依赖与稳定性限制见 [CONTRIBUTING.md](../CONTRIBUTING.md) 与 `legacy/README.md` 上方“迁移验证”。
