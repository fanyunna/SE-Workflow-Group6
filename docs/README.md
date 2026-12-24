# SE Workflow 重构文档目录

[返回首页](../README.md)　·　[打开单文件 UI 设计稿](../workflow-ui.html)

阅读业务方案时从需求规格和贯穿示例开始。准备开发时先看仓库结构、总体设计和状态表，然后根据模块查阅接口。分册的 status 表示文档状态：decided 为设计已定、implemented 为已实现并有对应证据、archived 为归档；实施与验收进展见 `task.md` 与本页所列验收矩阵。

分区导航　[用户](user/README.md) · [子系统](subsystems/README.md) · [接口](reference/README.md) · [开发](development/README.md) · [操作](cookbook/README.md) · [模板](templates/README.md) · [应用](../apps/README.md) · [能力包](../packages/README.md)

## 一　产品与操作

- [查看过去的工作流](user/history.md)　查找某次运行、停止原因和对应版本。

- [需求规格说明书](requirements.md)　描述本地单用户 AI 开发工作流的初版范围。编号用于把业务要求映射到界面、接口和验收场景。
- [从需求输入到代码交付](user/guide.md)　面向使用者的操作说明：如何选择方案、裁决、审批、处理审查与查阅运行历史。
- [贯穿示例 · 实验室设备预约](user/example.md)　展示同一次运行经过两类返工后的数据关系。示例编号用于对照验收设计，不代表实测记录。
- [重构决策记录](decisions/README.md)　D01～D06、D12～D13 记录用户要求，其余为本版已定的设计选择。设计决定与实现/验收进展分开记录；D 编号只在该页定义，工程决策的为什么、备选与代价记在 `.agents/notes/`（见文档治理方案）。
- [前端交互与视觉规范](frontend.md)　正式产品采用 Vite、React、TypeScript 和 React Flow。单文件交互稿用内联图形和本地数据示范页面布局，便于脱机评审。

## 二　架构与运行机制

- [运行历史与只读回放](subsystems/history.md)　历史存储、时间线、定位和缺失数据处理。

- [设计规格说明书](design.md)　采用 TypeScript 模块化单体，在一个本机服务内统一控制运行、工具与持久化。React 通过命令请求和有序事件与服务通信。
- [工作流状态与人工交互](subsystems/workflow.md)　主状态描述运行生命周期，阶段标记决定下一项业务工作，节点实例保留历次循环。三个维度独立保存。
- [需求探索、角色库与群聊](subsystems/discussion.md)　主持人掌握会议节奏，业务状态机保证发言顺序、轮数与用户的最后决定。公开发言和私有工具记录分开。
- [规格文档、审查与原位交付](subsystems/artifacts.md)　把长篇正文、可执行的决策和目标项目文件分开管理。每轮审查只处理绑定的版本。
- [共享工作区、任务图与双向通信](subsystems/execution.md)　所有执行者直接读写同一真实工作目录。任务计划负责分工，可靠信箱负责澄清，写权限与互斥由服务端执行。
- [Agent 运行时与上下文压缩](subsystems/runtime.md)　每个 Agent 拥有独立会话、投递游标和工具集。群聊依赖公开消息，执行协作依赖定向信件，长历史按模型预算压缩。

## 三　接口与数据参考

- [工作流工具参数与事件示例](reference/actions.md)　普通对话与长篇文档保留在文本块中。工具参数承载有类型的动作与引用。下列为约束和样例；工具注册表与参数 Schema 是模型工具定义的唯一来源，完整目录见[生成工具目录](reference/generated/tools.md)。
- [工具目录、授权与审批约定](reference/tools.md)　工具注册和实际执行都使用服务端身份。角色提示词、模型参数和收件内容不能修改当前权限。
- [供应商、模型与协议兼容](reference/providers.md)　统一模型请求和事件，协议差异限制在适配器内。默认 DeepSeek、deepseek-flash、high、流式 Chat Completions。
- [本机 API 与 SSE 事件目录](reference/api.md)　接口前缀 /api/v1。客户端提交意图，服务端计算状态。JSON 是 HTTP 数据格式，与 Agent 正文输出约定分开。
- [SQLite、诊断日志和断点恢复](reference/persistence.md)　SQLite 是业务事实来源，tslog 负责诊断。目标项目目录不存放平台数据库、日志、凭据或执行副本。实际表结构见[生成的持久化目录](reference/generated/persistence.md)。
- [设置与默认行为](reference/configuration.md)　设置项区分用户已经确认的约束和初版默认值。运行开始后固定模型、议题上限和角色快照，Shell 授权可实时撤销。

- [参考目录生成说明](reference/README.md#生成目录)　`docs/reference/generated/` 下的工具、事件、配置与表结构由 `pnpm docs:generate` 从源码声明生成；`pnpm docs:check` 拦截漂移。

## 四　仓库迁移与开发

- [仓库目录与包边界](development/repository.md)　参考 DeepSeek Harness 的 apps、packages 能力分组、包内契约和独立脚本。这里描述当前仓库布局，并提供开发入口与 `scripts/check-boundaries.ts` 的边界规则。
- [旧项目与文档迁移对照](development/migration.md)　依据 SE-Workflow-Group6 的 2450af5 版本梳理的迁移对照、迁移结果与回退步骤：旧代码在 `legacy/`，旧文档在 `docs/archive/legacy/`。
- [文档系统与维护规则](development/documentation.md)　按读者与信息归属组织文档。中文是初版权威正文。新增语言时维护术语表与对应页，当前不创建空翻译文件。生成目录、8 项检查、CI 步骤、发布快照与人工检查项见该页。
- [文档治理方案](development/documentation-governance.md)　结合 DSH 文档分层与 Agent Notes 制度，规定本项目的文档唯一归属、决策留痕、写作与审查规则、门禁与阶段路线；阶段 0（Skill 安装、根 `AGENTS.md`、`verify-notes`、链接扫描扩展、PR 模板）与阶段 1（近期决策回填与互链）已落地，阶段 2–3 按触发条件推进。
- [前端浏览器 E2E 与设计清理](development/frontend-e2e.md)　Playwright 浏览器 E2E 规划与 8 个 spec / 25 条用例，前端降噪与控件分组范围，P0/P1/P2 修复、验证数字与剩余缺口。
- [能力包索引](../packages/README.md)　本索引列出 14 个能力包的职责与公开出口；公开出口为各包 `src/index.ts`，具体命名以 TypeScript 契约为准。
- [team · 任务调度与信箱](../packages/team/README.md)　本包管理单次运行的任务图、收件箱与改派。编排器与执行者通过它分配工作和确认范围。
- [扩展角色、工具和供应商](cookbook/extend.md)　三个开发示例说明从修改位置到验证结果的最短路径；目录与命令按当前仓库实际结构给出。
- [平台重构实施任务](../task.md)　T01～T18 的完成状态与实际证据；与产品运行时为目标项目生成的 `task.md` 分开。
- [验收矩阵与故障演练](development/acceptance.md)　A01～A30 验收场景、R/T/A 追踪、自动化证据与真实缺口索引；截至 2026-12-24 已补充 Playwright 浏览器 E2E（8 文件 / 25 用例）与前端设计清理证据，真实模型请求、人工目测与截图敏感检查等为人工或未自动化项。
- [1.0.0 发布快照](releases/1.0.0.md)　固定 1.0.0 交付时的能力范围、迁移 v2 与备份/恢复、验证记录、已知限制与回退入口。
- [旧版资料归档索引](archive/legacy/README.md)　旧 Python 原型的旧文档、课程交接、评测证据与旧截图；只读归档，不作为当前操作指南或验收证据。

## 五　模板

- [运行时产物模板](templates/artifacts.md)　以下模板供 Agent 生成完整文档时使用。示例片段采用实验室预约场景，每次运行都需要按真实输入改写。
- [维护文档模板](templates/maintenance.md)　复制对应结构并替换为实际职责。公共接口与实现不一致时，文档必须注明目标状态和适用版本。

## 术语速查

| 名词 | 含义 |
|---|---|
| Workspace | 经过 Git 检查、绑定真实根路径的项目目录 |
| Run | 从输入需求到交付或取消的一次运行。全应用只有一个活动运行 |
| Node / Attempt | 画布节点及该节点的一次执行实例 |
| Thread / Cycle | 同一场持续会议及其复议批次 |
| Topic / Round / Seat | 待决定的问题、整轮讨论、单名成员的一次发言席位 |
| Session | 单个 Agent 的独立消息和工具历史 |
| Artifact / Version | 规格、任务或总结及其不可变正文版本 |
| Revision | 任务分工或模板的修订号，旧任务确认不可沿用 |
| Interaction | 明确要求用户操作且只能有效消费一次的请求 |
| Change set | 以运行前基线为参照的一组受审文件差异 |
| DAG | 不含循环的有向依赖图 |
| SSE | 后端向浏览器连续推送有序事件的通道 |
