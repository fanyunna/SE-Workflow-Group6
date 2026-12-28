# SE-Workflow 设计文档

[返回首页](../README.md)

本目录只保留当前项目的设计文档。建议先读需求规格与总体设计，再按子系统与接口参考深入；产品与设计基线见[重构决策记录](decisions/README.md)，工程决策的动机、备选与代价见 [Agent Notes](../.agents/notes/README.md)。

## 一　设计基线

- [需求规格说明书](requirements.md)　本地单用户 AI 开发工作流的业务范围与可观察结果，R 编号用于需求追踪。
- [设计规格说明书](design.md)　TypeScript 模块化单体、模块边界、关键时序与数据流。React 通过命令请求和有序事件与本机服务通信。
- [前端交互与视觉规范](frontend.md)　信息架构、布局、视觉与交互约束；正式前端采用 Vite、React、TypeScript 和 React Flow。
- [重构决策记录](decisions/README.md)　D01～D06、D12～D13 记录用户要求，其余为本版已定的设计选择与重新评估条件。
- [运行时产物模板](templates/artifacts.md)　需求、设计与任务文档的章节约束和示例；模板中的内容按真实运行改写。

## 二　子系统设计

- [子系统索引](subsystems/README.md)　各子系统分册的阅读入口。
- [工作流状态与人工交互](subsystems/workflow.md)　主状态、阶段与节点实例三个维度；运行生命周期、人工交互与轮次。
- [需求探索、角色库与群聊](subsystems/discussion.md)　主持人节奏、发言顺序、轮数与用户最后决定；公开发言与私有工具记录分开。
- [规格文档、审查与原位交付](subsystems/artifacts.md)　长篇正文、审查与目标项目文件分开管理，每轮审查绑定版本。
- [共享工作区、任务图与双向通信](subsystems/execution.md)　执行者直接读写同一真实工作目录；任务计划、可靠信箱、写权限与互斥由服务端执行。
- [Agent 运行时与上下文压缩](subsystems/runtime.md)　独立会话、投递游标、工具集与按模型预算压缩。
- [运行历史与只读回放](subsystems/history.md)　历史存储、时间线、定位、缺失数据处理与只读约束。

## 三　接口与数据参考

- [参考目录说明](reference/README.md)　接口、工具、持久化、配置与生成目录的入口。
- [工作流工具参数与事件示例](reference/actions.md)　普通对话与长篇文档保留在文本块中；工具参数承载有类型的动作与引用。
- [工具目录、授权与审批约定](reference/tools.md)　工具注册和实际执行都使用服务端身份；角色提示词、模型参数和收件内容不能修改当前权限。
- [本机 API 与 SSE 事件目录](reference/api.md)　接口前缀 `/api/v1`；客户端提交意图，服务端计算状态。JSON 是 HTTP 数据格式，与 Agent 正文输出约定分开。
- [供应商、模型与协议兼容](reference/providers.md)　统一模型请求和事件，协议差异限制在适配器内；默认 DeepSeek、deepseek-flash、high、流式 Chat Completions。
- [SQLite、诊断日志和断点恢复](reference/persistence.md)　SQLite 是业务事实来源，tslog 负责诊断；目标项目目录不存放平台数据库、日志、凭据或执行副本。
- [设置与默认行为](reference/configuration.md)　设置项区分用户已经确认的约束和初版默认值。
- [生成目录](reference/README.md#生成目录)　`docs/reference/generated/` 下的工具、事件、配置与表结构由 `pnpm docs:generate` 从源码声明生成；`pnpm docs:check` 拦截漂移。

## 工作流历史材料

- W-1 本地书签管理[需求复议稿](workflow/W-1/requirements.md)
- W-3 图书馆管理系统[需求规格](workflow/W-3/requirements.md)与[技术设计](workflow/W-3/design.md)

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
