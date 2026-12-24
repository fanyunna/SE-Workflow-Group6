---
title: "供应商、模型与协议兼容"
kind: reference
status: decided
summary: "统一模型请求和事件，协议差异限制在适配器内。默认 DeepSeek、deepseek-flash、high、流式 Chat Completions。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　reference

# 供应商、模型与协议兼容

统一模型请求和事件，协议差异限制在适配器内。默认 DeepSeek、deepseek-flash、high、流式 Chat Completions。

## 配置归属

供应商记录 providerId、展示名、baseUrl、protocol、credentialRef、超时和启用状态。模型记录 modelId、上下文窗口、最大输出、思考强度、工具、图片和缓存用量能力。运行开始时把默认供应商/模型的路由与能力冻结进 `RunConfig.routeSnapshot`（protocol、baseUrl、credentialRef、timeout、thinking/effort、tools/images/cacheUsage），运行中修改供应商或模型配置不影响既有运行；新建运行使用新配置。角色模板的 `modelRef` 在讨论者实例化时动态解析（角色覆盖），其他角色使用运行默认/冻结快照。

**凭据引用与角色模型覆盖**：

- 凭据只允许 `env:VAR` 形式的环境变量引用：`credentialRefSchema` 在创建/更新供应商时校验 `^env:[A-Za-z_][A-Za-z0-9_]*$`，明文密钥或其他形式返回 422；前端表单同样校验并即时提示。当前实现只解析 `env:VAR`（从服务端进程环境读取；系统凭据库条目未实现）。UI 只显示引用与“已配置”状态，不显示明文；历史数据中若混入非 `env:` 引用，provider 视图显示“（已隐藏：仅支持 env: 引用）”，避免经接口/界面泄露明文。
- 设置-角色模板已可配置“模型覆盖（可选）”：选择供应商、模型与思考强度（DeepSeek 低/高/最高，其他低/中/高）后，卡片显示 `模型：provider/model · 思考强度 ...`；清空供应商即清除覆盖（`PATCH /roles/:id` 传 `modelRef: null`），缺省表示保持不变。覆盖只影响该角色在讨论者实例化时的模型路由，不改变运行默认/冻结快照；运行中保存新修订不影响既有运行。思考强度在界面统一以中文展示（缺省“默认”），接口与配置仍使用 `low/medium/high/max`。

连接检查 `POST /providers/:id/check` 会：先做一次文本 ping；若该供应商首个模型 `tools=true`，再发起一次无副作用工具回合（只提供 `noop_ping` 工具定义，服务端**不执行**任何工具），返回 `toolRound`；模型未返回工具调用则检查失败（`ok=false`、`MODEL_UNAVAILABLE`）。两次检查都是真实模型请求，可能产生费用；凭据未配置时不发请求并返回 `MODEL_AUTH`，供应商下没有模型时返回 `INVALID_OPTION`。

```json
{
  "providerId": "deepseek",
  "baseUrl": "https://api.deepseek.com",
  "protocol": "chat_completions",
  "credentialRef": "env:DEEPSEEK_API_KEY",
  "modelId": "deepseek-flash",
  "thinking": true,
  "effort": "high",
  "stream": true
}
```

用户填写的基础 URL 保留已有路径前缀，避免重复追加版本段。请求按协议拼接 /chat/completions 或 /responses。仅显式配置的供应商接收该路由允许的上下文，禁用跨源转发授权头。默认 HTTPS，本机自托管地址另行标注。模型不支持工具时禁用依赖工具的角色并展示原因，禁止私自换模型或改走其他供应商。

## 双协议映射

| 语义 | Chat Completions | Responses |
|---|---|---|
| 上下文 | messages 与 system 消息 | instructions 和 input 项 |
| DeepSeek 思考参数 | thinking.type = enabled 或 disabled，开启时发送 reasoning_effort | reasoning.effort = none（关闭）或有效档位 |
| 工具定义 | tools[].function 内的 name、parameters | tools[] 直接含 type、name、parameters |
| 正文增量 | choices[].delta.content | response.output_text.delta |
| 调用拼接 | 依 choice、index、id 组装 tool_calls | 按 output_index、item_id 累积参数并保存 call_id |
| 工具回传 | role=tool 与 tool_call_id | function_call_output 与 call_id |
| 成功结束 | 解析 finish_reason、最终用量和结束标记 | response.completed，读取 response.usage |
| 中断 | length、异常断开、缺失结束原因 | response.incomplete、response.failed 或断流 |

DeepSeek Chat 携带工具时要按官方要求保留历史中的 reasoning_content，包括没有发起调用的直接回复，并将这些字段计入上下文预算。无工具时省略。运行显式强度优先于模型设置，角色显式覆盖优先于运行快照。内置 deepseek 或 api.deepseek.com 端点将旧 medium 映射到 high，支持 low、high、max。Responses 路由保留必要输出项、顺序与 call_id，本地重建 input，不依赖 previous_response_id 或 conversation。协议要求的私有字段仅限同一会话、同一适配器使用，隔离保存。非发言者的 assistant 正文（主持人开场/轮次总结、编排器执行总结、设计/审查/执行角色的分析）作为 **public** 的过程摘要（`analysis`）进入节点详情、对话与时间线；协议私有的 reasoning 只保留在会话私有字段，不进入事件、时间线或群聊。禁止将原始推理或供应商请求体写到通用日志或共享群聊。图片工具 `read_image` 当前只返回图片元数据（路径、大小、MIME），不向模型传输像素；模型 `images` 能力字段用于能力展示与后续扩展。

## 输出和异常

正常交流、发言、分析结论、规格、总结均为自然语言或 Markdown。禁止在所有请求上设置 JSON 正文模式。仅原生函数调用参数使用 JSON Schema。例：主持人连续写出两段方案正文，随后提交 present_proposals 的参数 `{"items":[{"id":"A","blockId":"b1"},{"id":"B","blockId":"b2"}]}`。若需要跨模型回合引用，正文块先登记为草稿并给出服务端分配的块引用。

正文分块与工具分块独立缓存，未接收完整结束事件的调用不执行。参数不符合 Schema 返回带字段路径的工具错误。模型返回多个调用也要经过本地调度器。供应商未提供的用量显示“未提供”，缓存命中率仅在分母已知时计算。鉴权错误提示设置，限流按提示退避，超时只重试无副作用步骤。重试失败进入可恢复暂停，不能虚构回答。

## 兼容测试

用相同的“读取一个文件后输出一段说明”场景回放两套协议，覆盖拆分 UTF-8、交错工具参数、工具拒绝、无用量、重复结束、断流、超长上下文及多轮恢复。断言正文无 JSON 包装，工具标识匹配且没有重复文件操作。第三方兼容服务按能力测试，禁止假设其支持所有 OpenAI 字段。

## 官方依据

- [DeepSeek 首次调用与模型名](https://api-docs.deepseek.com/zh-cn/)
- [DeepSeek 思考模式与回传](https://api-docs.deepseek.com/zh-cn/guides/thinking_mode/)
- [DeepSeek Responses 兼容范围](https://api-docs.deepseek.com/zh-cn/guides/responses_api/)
- [OpenAI Function Calling 双协议示例](https://developers.openai.com/api/docs/guides/function-calling/)

接口能力和模型别名会随供应商更新，以集成时能力测试为准。自动化测试未使用真实 API Key：两套协议由本地 `node:http` SSE/JSON 夹具与假适配器覆盖；只有用户显式触发 `POST /providers/:id/check` 或正式运行模型时才会按配置发起真实请求（连接检查可能发起两次请求并计费）。
