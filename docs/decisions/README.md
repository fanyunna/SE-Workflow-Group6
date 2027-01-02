---
title: "重构决策记录"
kind: decision
status: decided
summary: "D01～D06、D12～D13 记录用户要求，其余为本版已定的设计选择。决定生效与代码实现进度分开记录；工程决策的为什么、备选与代价记在 .agents/notes/ 并与此页互链。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　decision

# 重构决策记录

D01～D06、D12～D13 记录用户要求，其余为本版已定的设计选择。决定生效与代码实现进度分开记录。

工程决策的动机、真实备选、代价与验证记在 [`.agents/notes/`](../../.agents/notes/README.md)（写作规则见 [AGENTS.md](../../AGENTS.md)，文档范围见 [docs/README.md](../README.md)）；有对应 Note 时本表保留 D 编号、结论与链接，不双写理由。D 编号只在本页定义，不因迁移或链接调整而重用。

| 编号 | 决策 | 原因与后果 |
|---|---|---|
| D01 已确认 | 所有执行者直接共享工作区，父子 Agent 可相互发消息 | 修改立即可见。使用任务确认、版本、写入范围和 Shell 互斥。放弃副本合并和最终写回 |
| D02 已确认 | 群聊只能旁听，主持人请求裁决时作答 | 减少轮中上下文漂移。普通发言区没有消息输入框 |
| D03 已确认 | 需求与设计可在前端查看，用户不能直接编辑 | 文档版本有唯一来源。需求意见走审查与复议，设计不新增修改或审查节点 |
| D04 已确认 | task.md 自动进入执行 | 用户不签字。有效计划仍须满足依赖、范围、任务认领和命令授权 |
| D05 已确认 | 全应用同一时刻仅有一个工作流 | 包括等待及暂停。不同工作区也互斥。运行内部允许独立任务并行 |
| D06 已确认 | 单个 HTML 文件交付界面设计稿，布局由设计者决定 | 示范静态场景与交互，正式产品仍使用 Vite、React 和 React Flow。交互稿 `workflow-ui.html` 已从仓库移除（[清理记录](../../.agents/notes/implemented/simplification/2026-12-24-remove-pre-refactor-legacy-and-local-agent.md)）；正式前端以 `docs/frontend.md` 与 `apps/web` 为准 |
| D07 已定 | 服务端显式状态机与单体装配 | 审批、轮次和回退可重放。若部署走向多主，需要重新设计分布式排他和恢复 |
| D08 已定 | Markdown 正文加原生业务工具 | 避免从散文推断状态。工具能力缺失的模型不承担流程提交角色 |
| D09 已定 | 全部批准范围为本运行，重启关闭 | 减少跨项目授权残留。Shell 仍可使用宿主权限，不能宣称沙箱隔离。恢复时按仍有效的全部批准策略放行待批 Shell 审批的取舍见[审批恢复与凭据视图修复](../../.agents/notes/implemented/bug-fix/2026-12-24-approval-recovery-and-credential-view.md) |
| D10 已定 | 需求和代码有问题才请求处理，可显式忽略全部 | 记录用户放行风险，避免空勾选误通过。无问题直接前进 |
| D11 已定 | 编排器与子 Agent 双向投递，跨子任务协调由编排器中转 | 单一任务分工来源。协调者繁忙时需要优先处理未回复信件 |
| D12 已确认 | 当前设计文档随仓库交付 | 根入口、设计分册、应用与能力包 README 由本地门禁检查（仓库不提供托管 CI），文档与代码一起发布。文档范围收敛为当前设计文档，见 [docs/README.md](../README.md) 与[将 docs 收敛为当前设计文档](../../.agents/notes/implemented/simplification/2026-12-24-slim-docs-to-current-design.md)；Agent Notes 制度见[采用 Agent Notes 与文档治理方案](../../.agents/notes/implemented/process/2026-12-24-agent-notes-and-documentation-governance.md) |
| D13 已确认 | 新版必须保存工作流运行历史 | 每次运行有唯一记录，历史入口可跨启动查阅，覆盖成功、取消、失败和活动状态 |
| D14 已定 | 运行历史由 SQLite 和本地内容对象保存 | 运行内按序列号定位。默认长期保留，诊断日志轮转不影响记录。允许将已结束的运行逐条移入回收站并恢复，不自动清除或永久删除。若需要释放空间或清除敏感内容，重新评估共享对象和备份保留。见[运行回收站](../../.agents/notes/implemented/feature/2026-12-25-history-trash.md) |
| D15 已定 | 历史采用只读时间线与节点详情 | 查阅时不触发模型、工具、审批或真实目录读取。需要继续操作时返回唯一活动运行，终态不能恢复执行。时间线目标定位与向前分页的工程取舍见[历史时间线以目标序号锚定并支持向前分页](../../.agents/notes/implemented/bug-fix/2026-12-24-history-timeline-forward-paging.md) |
| D16 已定 | 前后端同仓库、模块化单体、同源 HTTP 与 SSE | 采用总体设计列出的技术组合。工作区并行上限默认为 3 个执行者，命令独占执行 |
| D17 已定 | 中文为权威正文，首版按目录登记文档与负责人 | 源码声明生成可枚举目录，设计与接口说明手工维护，本地门禁阻止缺少文档的结构变更。文档范围见 [docs/README.md](../README.md)；Agent Notes 的目录/格式/归档由 `verify-notes` 校验 |
| D18 已定 | 展示名为 SE-Workflow | 左侧工作区和历史，中间流程图，右侧节点详情。运行页允许拖动分隔线并在本机记住比例，历史回放可独立调宽与收起时间线和详情，本机分别记忆布局。节点详情有底部操作区时允许上下拖动，工作台和历史页分别记住高度比例。若最小宽度或高度影响操作可达性则重新评估。窄屏用切换方式显示图与详情。界面降噪、控件分组与窄屏修复见[前端设计清理](../../.agents/notes/implemented/simplification/2026-12-24-frontend-design-cleanup.md)；旧展示名与旧兼容链接的移除见[移除冗余根入口与旧产品展示名](../../.agents/notes/implemented/simplification/2026-12-24-remove-redundant-root-entry-and-legacy-brand.md) |
| D19 已定 | 旧运行资料只读归档 | 旧系统代码、文档与交互稿已移除（[清理记录](../../.agents/notes/implemented/simplification/2026-12-24-remove-pre-refactor-legacy-and-local-agent.md)）；旧运行数据保留原位置，不自动导入，也不将旧审批和命令重新排队。新版历史从首次实际创建运行起记录 |
| D20 已定 | 群聊生成时保留 Markdown，分批更新并在完成时补齐正文 | 让长发言期间的切换和滚动保持响应。若生成时排版仍阻塞交互或延迟影响阅读，重新评估刷新策略。见[群聊长发言](../../.agents/notes/implemented/bug-fix/2026-12-24-discussion-stream-rendering.md) |
| D21 已定 | 联合开发入口直接使用当前 Node 启动服务端和 Vite，二者共用后端端口配置 | 避免 Windows 启动批处理文件失败。若 CLI 入口或最低 Node 版本变化，重新验证启动和退出。见[开发服务启动](../../.agents/notes/implemented/bug-fix/2026-12-24-dev-windows-spawn.md) |
| D22 已定 | 运行页与回放共用按任务切换的 Agent 对话，工具过程按会话和回合折叠 | 同一执行者可负责多个任务，按节点与尝试隔离输出。若支持同任务多人同时执行，重新评估选择粒度。见[并行输出](../../.agents/notes/implemented/bug-fix/2026-12-24-parallel-output.md) |
| D23 已定 | Windows 后台命令不创建独立控制台，取消时先终止整棵进程树 | 保留命令审批和输出捕获。若引入交互终端或更换进程宿主，重新验证可见性及子进程清理。见[后台命令](../../.agents/notes/implemented/bug-fix/2026-12-24-parallel-output.md)与[跨平台测试夹具](../../.agents/notes/implemented/testing/2026-12-24-portable-test-fixtures.md) |
| D24 已定 | 界面提供浅色、深色与跟随系统三选一，默认浅色，偏好仅保存在本机浏览器 | 白天/夜间自选并跟随系统，避免白底与深色文字冲突；全站样式收敛为语义色板，浅色采用明亮蓝（#1D5FD1）与浅蓝选中背景、深色柔和蓝，卡片采用便当网格、侧栏与顶栏局部玻璃拟态。若深色对比度或队友样式改动引发冲突，重新评估色板与合并顺序。见[深浅色自选主题与语义色板](../../.agents/notes/implemented/feature/2026-12-25-light-dark-theme.md) |
| D24 已定 | 默认终端只对新运行生效，审批与执行使用同一解释器 | 若支持自定义路径或运行中切换，需重新评估程序来源与旧授权失效条件。见[后台命令](../../.agents/notes/implemented/bug-fix/2026-12-24-parallel-output.md) |
| D25 已定 | 群聊发言和执行总结跨运行唯一，旧消息保持原 ID | 若改变消息主键范围或引入历史导入，重新检查引用和去重方式。见[群聊消息](../../.agents/notes/implemented/bug-fix/2026-12-24-discussion-stream-rendering.md) |
| D27 已定 | 每题默认最多讨论 1 轮，议题按每次议程限制，执行子 Agent 按运行累计，允许创建时覆盖默认值 | 若用户裁决过于频繁，重新评估默认轮数。若执行者允许销毁并释放配额，重新评估计数。见[运行限制](../../.agents/notes/implemented/feature/2026-12-24-run-limits.md) |
| D26 已定 | 思考行只展示 Agent 明确给出的公开摘要，和工具按事件顺序排列 | 若模型提供独立的公开摘要通道，重新评估首行约定。见[Agent 输出](../../.agents/notes/implemented/bug-fix/2026-12-24-parallel-output.md) |
| D28 已定 | 新运行采用所选模型的思考强度，允许运行和角色显式覆盖。DeepSeek 使用低、高、最高，旧中档映射为高 | 若供应商调整档位或历史推理回传规则，重新核对双协议。见[模型覆盖](../../.agents/notes/implemented/feature/2026-12-24-role-model-override.md) |
| D29 已定 | 需求复议只处理用户勾选和补充的问题，每项只归入一个议题。发言优先补充新信息，保留必要依据 | 若需要把同一问题拆成多个独立裁决，重新评估分配规则。见[复议范围](../../.agents/notes/implemented/bug-fix/2026-12-24-review-scope.md) |
| D30 已定 | 每次运行的同一表单最多产生一条裁决 | 不同运行可复用表单编号。若支持跨运行转移待答表单，重新评估裁决引用。见[议题裁决编号](../../.agents/notes/implemented/bug-fix/2026-12-24-run-scoped-decisions.md) |
| D31 已定 | Agent 回合按完成、等待、失败或中止结束，取消固定的模型请求次数上限 | 若长回合出现持续无进展或用量异常，重新评估基于实际进展或用量的终止条件。见[模型请求次数](../../.agents/notes/implemented/bug-fix/2026-12-24-remove-model-step-limit.md) |
| D32 已定 | 通用界面图标通过 `Icon` 引入 Lucide React，由 Web 构建本地打包并附完整许可证 | 若图标的许可证、离线打包能力或可访问性要求变化，则重新评估。见[通用图标选型](../../.agents/notes/implemented/architecture/2026-12-24-lucide-react-icons.md) |
| D33 已定 | 工作台通过现有白名单浏览子目录和普通文件名，选择目录后由用户确认绑定 | 真实路径按宿主平台的路径层级校验。若大目录难以定位，再评估分页。见[Windows 目录浏览与文件列表](../../.agents/notes/implemented/bug-fix/2026-12-24-windows-directory-browser.md) |
| D34 已定 | 工作台通过 Windows 系统窗口跨盘符选择项目文件夹，回填选中的这一层 | 网页目录列表仍按白名单读取。若增加远程部署或其他桌面平台，再评估窗口归属和系统适配。见[Windows 目录浏览与文件列表](../../.agents/notes/implemented/bug-fix/2026-12-24-windows-directory-browser.md) |
| D35 已定 | 删除默认模型时由用户选择替代项，活动运行和当前角色模板引用的模型不能删除 | 若支持无默认模型启动或显式迁移角色引用，再评估。见[删除本机模型配置](../../.agents/notes/implemented/feature/2026-12-25-delete-model.md) |
| D36 已定 | 首次建库时为 DeepSeek Flash 设置 1,000,000 tokens 窗口和 65,536 tokens 输出预算，保留已保存的模型设置 | 若模型容量变化或长会话输入费用过高，再评估默认预算。见[预置模型初始化与删除](../../.agents/notes/implemented/feature/2026-12-25-delete-model.md) |
| D38 已定 | 讨论者按角色修订加载技能，只调用已绑定的本机只读 MCP 工具。移除服务立即撤销后续调用 | 若要启动外部程序、访问远程凭据或允许写入，先重新评估进程隔离和逐次审批。见[角色能力](../../.agents/notes/implemented/feature/2026-12-30-role-capabilities.md) |
| D39 已定 | 连续讨论默认合并显示，流程图与列表共用展开状态。审查前后的议题分开显示 | 若需逐个议题独立展开，再评估分组方式。见[议题折叠](../../.agents/notes/implemented/feature/2026-12-30-discussion-fold.md) |

## 图书馆管理系统示例项目

| 编号 | 决定 | 重新评估条件 |
| --- | --- | --- |
| D37 已定 | 图书馆答辩使用独立演示库，显式生成和启动。重建保留上一版，不向日常库导入样例 | 若要支持多人同时演练或保留多套场景，再评估隔离和备份方式。见[演示数据与日常库隔离](../../.agents/notes/implemented/feature/2026-12-27-library-demo.md) |

## 重新评估条件

若需要跨设备多人访问、多个工作流并发、隔离未知第三方代码或强制交付验收，应重新评估凭据、宿主隔离、活动名额与审查责任。当前方案不预先引入额外流程。历史 Python 系统的设计评审、手动签收和离线演练不能自动成为新版规则。
