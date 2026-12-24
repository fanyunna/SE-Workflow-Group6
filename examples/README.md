# 脱敏样例

本目录提供脱敏的输入与产物样例，供测试夹具、演示和文档示例使用。内容与 [贯穿示例 · 实验室设备预约](../docs/user/example.md) 及 [运行时产物模板](../docs/templates/artifacts.md) 保持一致，但**不是任何真实项目的数据，也不是平台的实测记录**。

| 文件 | 内容 | 用途 |
|---|---|---|
| [idea-appointment.md](idea-appointment.md) | 用户想法、主持人澄清问答与方案批次 | 澄清/提案阶段的输入夹具 |
| [requirements-v1.md](requirements-v1.md) | 需求规格 v1（含后续审查会发现的两处缺口） | 需求审查与复议的起点夹具 |
| [requirements-v2.md](requirements-v2.md) | 需求规格 v2（处理 Q-12、Q-13 后） | 复议后的新版需求；设计的上游版本 |
| [design-v1.md](design-v1.md) | 设计规格 v1（基于需求 v2） | 设计生成/只读展示夹具 |
| [task-plan.md](task-plan.md) | `task.md` v1：T-01～T-04 任务分工、写入范围与交接要求（与 `docs/user/example.md` 的任务分工一致） | 任务调度与并行执行夹具 |

使用约定：

- 样例中的人名、设备、时段、路径与编号均为虚构；不含真实密钥、真实用户目录或真实业务数据。
- 样例只作输入/展示夹具；不要把它们当作已经通过验收的证据。验收证据位置见 [验收矩阵与故障演练](../docs/development/acceptance.md)。样例中的 `W-1`、`P2-A`、`DEC-*`、`Q-*`、`C-07`、`FIX-01`、`T-01`～`T-04` 与贯穿示例一致；它们不是任何真实运行记录。
- 运行时为目标项目生成的 `requirements.md`、`design.md`、`task.md` 与平台仓库自身的 `docs/requirements.md` 等文件属于不同仓库，不要互相覆盖。
- 如需新增样例，保持脱敏并说明覆盖的流程阶段；旧版 `examples/spec_case_*.md` 已随旧原型归档到 `legacy/examples/`，不要复制其中内容。
