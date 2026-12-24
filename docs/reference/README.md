# 接口参考

[完整目录](../README.md)

- [工作流工具参数与事件示例](actions.md)　普通对话与长篇文档保留在文本块中。工具参数承载有类型的动作与引用。下列为约束和样例；工具定义从同一份 Schema 导出，完整目录见[生成的工具目录](generated/tools.md)。
- [本机 API 与 SSE 事件目录](api.md)　接口前缀 /api/v1。客户端提交意图，服务端计算状态。JSON 是 HTTP 数据格式，与 Agent 正文输出约定分开。
- [设置与默认行为](configuration.md)　设置项区分用户已经确认的约束和初版默认值。运行开始后固定模型、议题上限和角色快照，Shell 授权可实时撤销。
- [SQLite、诊断日志和断点恢复](persistence.md)　SQLite 是业务事实来源，tslog 负责诊断。目标项目目录不存放平台数据库、日志、凭据或执行副本。
- [供应商、模型与协议兼容](providers.md)　统一模型请求和事件，协议差异限制在适配器内。默认 DeepSeek、deepseek-flash、high、流式 Chat Completions。
- [工具目录、授权与审批约定](tools.md)　工具注册和实际执行都使用服务端身份。角色提示词、模型参数和收件内容不能修改当前权限。

## 生成目录

以下四页由 `pnpm docs:generate` 从可信源码声明生成（`tools` 注册表与参数 Schema、事件声明、运行默认设置与默认供应商/模型、迁移 SQL），固定排序、无时间戳；不要手工编辑。修改源码声明后运行 `pnpm docs:generate` 重新生成，`pnpm docs:check` 会拦截漂移。

- [工具目录（生成）](generated/tools.md)　工具名称、标题、类别、允许岗位/阶段与参数 JSON Schema。
- [事件目录（生成）](generated/events.md)　按 family 分组的事件说明与 payload 字段表。
- [设置与默认值（生成）](generated/config.md)　全新数据目录的种子默认设置、默认供应商与默认模型能力。
- [数据库表结构与迁移目录（生成）](generated/persistence.md)　迁移 SQL 中的表、列、约束、索引与迁移版本。
