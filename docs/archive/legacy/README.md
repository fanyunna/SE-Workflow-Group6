# 旧版资料归档索引

> 状态：**archived（只读历史材料）**。这里保存重构前 Python 原型（基线 `2450af5`）的规格、决策、课程记录、证据与截图。
> 这些文件**不是当前系统的操作指南、需求依据或验收证据**。当前正文从[文档目录](../../README.md)开始，迁移对照见[旧项目与文档迁移对照](../../development/migration.md)。

## 使用边界

- 归档文件保留旧编号、标题与正文原貌，仅移动位置，不改写其中的结论。
- 旧路径（如 `docs/SPEC.md`、`docs/CHECKLIST.md`、`screenshots/`、根目录 `README.md`）在归档正文与旧根 README 里保持原样；由于文件已迁移，这些相对链接**可能失效**，属于预期。归档目录不参与活动文档的链接与索引检查。
- 截图统一移到 `assets/screenshots/`，旧文中的 `screenshots/xxx.png` 引用按原样保留。
- 归档中的“当前”“最新”“全量测试通过”等说法仅指旧 Python 原型在旧版本时的状态；新系统证据以 `docs/development/acceptance.md` 与 `tests/` 为准。
- 旧工作区数据目录 `projects/`、`data/`、`runs/` 不随仓库归档，也不自动导入新系统。旧运行记录不转换为可继续执行的命令、审批或任务。

## 归档清单

### 根入口与规格

| 原位置 | 归档位置 | 原用途 | 现归属 |
|---|---|---|---|
| `README.md` | [README-legacy.md](README-legacy.md) | 旧 Python 原型的功能、快速开始与目录说明 | [根 README](../../../README.md) 重写为“序流 · SE Workflow”产品入口；旧原型运行说明见 [legacy/README.md](../../../legacy/README.md) |
| `docs/SPEC.md` | [SPEC.md](SPEC.md) | 旧版四层形式化技术规格（以设计规格为输入的任务分解与编排） | 已被 [需求规格](../../requirements.md) 与 [设计规格](../../design.md) 取代 |
| `docs/DESIGN-ALIGNMENT.md` | [DESIGN-ALIGNMENT.md](DESIGN-ALIGNMENT.md) | 旧版“课程设计要求 ↔ 实现”对照矩阵 | 被 [验收矩阵与故障演练](../../development/acceptance.md) 的 R 编号映射取代；原检查结果不能作为新系统证据 |
| `docs/CHECKLIST.md` | [CHECKLIST.md](CHECKLIST.md) | 旧版增量交付清单（逐项验收方式与状态） | 被 [验收矩阵](../../development/acceptance.md) 与 [CHANGELOG](../../../CHANGELOG.md) 取代 |

### 旧架构决策（保留原编号）

| 原位置 | 归档位置 | 原用途 | 现归属 |
|---|---|---|---|
| `docs/adr/ADR-006-多体讨论观测事件契约.md` | [adr/ADR-006](adr/ADR-006-多体讨论观测事件契约.md) | 多体讨论观测事件契约（旧 `observability.py` / `discussion_obs.py`） | 事件协议见 [API 与 SSE 事件目录](../../reference/api.md)；新决策使用独立前缀，续用见 [重构决策记录](../../decisions/README.md) |
| `docs/adr/ADR-007-流程二判定权下沉与规模自适应.md` | [adr/ADR-007](adr/ADR-007-流程二判定权下沉与规模自适应.md) | 流程二判定权下沉与规模自适应（旧 `delivery_workflow.py`） | 新流程见 [工作流状态与人工交互](../../subsystems/workflow.md) 与 [规格文档、审查与原位交付](../../subsystems/artifacts.md) |
| `docs/adr/ADR-008-外部真值源与分层评测.md` | [adr/ADR-008](adr/ADR-008-外部真值源与分层评测.md) | 外部真值源与分层评测（旧 `benchmarks/`、`delivery_workflow.py`） | 新系统不沿用旧外部卷子与自动判分；分层策略见 [验收矩阵](../../development/acceptance.md) |

### 可观测框架与案例

| 原位置 | 归档位置 | 原用途 | 现归属 |
|---|---|---|---|
| `docs/observability-framework-design.md` | [observability-framework-design.md](observability-framework-design.md) | 旧全链路可观测框架设计、里程碑与实现路线 | 运行标识、记录与回放按新事件协议重写，见 [SQLite、诊断日志和断点恢复](../../reference/persistence.md) 与 [运行历史设计](../../subsystems/history.md) |
| `docs/assignment1-讨论环节优化案例.md` | [cases/assignment1-讨论环节优化案例.md](cases/assignment1-讨论环节优化案例.md) | 作业 1 讨论环节优化案例与观测数据分析 | 可测试示例提炼到 [贯穿示例 · 实验室设备预约](../../user/example.md) 与 [examples/](../../../examples/) |
| `docs/sample-review.md` | [cases/sample-review.md](cases/sample-review.md) | 旧“轻社区 App”运行复盘报告样例 | 只读回放与新历史入口见 [查看过去的工作流](../../user/history.md) |

### 课程交接与分工

| 原位置 | 归档位置 | 原用途 | 现归属 |
|---|---|---|---|
| `docs/交接文档.md` | [course/交接文档.md](course/交接文档.md) | 旧原型交接说明、坑点与基线状态 | [CONTRIBUTING.md](../../../CONTRIBUTING.md) 与 [目标仓库目录与包边界](../../development/repository.md) |
| `docs/最终提交记录.md` | [course/最终提交记录.md](course/最终提交记录.md) | 旧原型从初始基线到最终工作树的修改总记录 | [CHANGELOG.md](../../../CHANGELOG.md) 保留旧历史并追加新版本段 |
| `分工与文件对照表.md`（旧根目录） | [course/分工与文件对照表.md](course/分工与文件对照表.md) | 旧六人分工与文件归属边界 | 能力组归属见 [能力包索引](../../../packages/README.md) 与 [仓库目录与包边界](../../development/repository.md) |

### 评测证据与台账

| 原位置 | 归档位置 | 原用途 | 现归属 |
|---|---|---|---|
| `docs/缺陷台账与逐条核销.md` | [evidence/缺陷台账与逐条核销.md](evidence/缺陷台账与逐条核销.md) | 旧审查缺陷台账与逐条核销说明 | 新审查与问题追踪见 [规格文档、审查与原位交付](../../subsystems/artifacts.md)；可复用问题进入新回归测试 |
| `docs/评测基线.txt` | [evidence/评测基线.txt](evidence/评测基线.txt) | 旧外部卷子逐笔评测原始记录 | 旧卷子与自动判分不进入新主流程；新验收见 [验收矩阵](../../development/acceptance.md) |
| `docs/评测报告-分层.md` | [evidence/评测报告-分层.md](evidence/评测报告-分层.md) | 旧四层判据评测报告 | 同上；仅作历史参考，不能作为新系统证据 |

### 历史截图

| 原位置 | 归档位置 | 原用途 | 现归属 |
|---|---|---|---|
| `docs/screenshots/`（33 张） | [assets/screenshots/](assets/screenshots/) | 旧 Python 原型界面截图（讨论、角色、专家、流程、审查、裁决等） | 新界面按当前实现重新采集并脱敏；当前视觉规范见 [前端交互与视觉规范](../../frontend.md)与单文件交互稿 [workflow-ui.html](../../../workflow-ui.html) |

## 归档来源与版本

- 旧代码基线：`2450af5`（迁移前 `git HEAD`），旧 Python 源码、测试、脚本、基准与旧 CI 一并移入 [legacy/](../../../legacy/)。
- 旧文档移动自迁移前的 `docs/` 与根目录；未删除任何旧资料内容，仅调整存放位置。
- 迁移规则见 [旧项目与文档迁移对照](../../development/migration.md)。
