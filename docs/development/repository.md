---
title: "目标仓库目录与包边界"
kind: development
status: decided
summary: "参考 DeepSeek Harness 的 apps、packages 能力分组、包内契约和独立脚本。这里描述未来仓库布局，交付物本身只有文档与界面设计稿。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　development

# 目标仓库目录与包边界

参考 DeepSeek Harness 的 apps、packages 能力分组、包内契约和独立脚本。这里描述未来仓库布局，交付物本身只有文档与界面设计稿。

## 目录树

```text
SE-Workflow-Group6/
├── README.md                         用户入口与当前能力
├── CONTRIBUTING.md                   本地开发、提交和文档检查
├── CHANGELOG.md                      面向使用者的发布变化
├── SECURITY.md                       本地服务、密钥与命令权限说明
├── package.json / pnpm-workspace.yaml / pnpm-lock.yaml
├── tsconfig.base.json / tsconfig.client.json / tsconfig.host.json
├── apps/
│   ├── web/
│   │   ├── README.md                  页面入口与运行历史导航
│   │   ├── src/app/                  路由、布局、主题、会话
│   │   ├── src/features/
│   │   │   ├── workspaces/           绑定、Git 初始化、历史
│   │   │   ├── history/              历史筛选、详情与时间线
│   │   │   ├── flow/                 React Flow、节点和布局
│   │   │   ├── timeline/             对话、轨迹、工具输出
│   │   │   ├── discussion/           方案、席位、用户裁决
│   │   │   ├── execution/            任务图、父子消息、差异
│   │   │   ├── approvals/            全局命令审批
│   │   │   ├── artifacts/            只读文档与版本
│   │   │   └── settings/             模型、供应商、模板
│   │   ├── src/components/            通用控件
│   │   ├── src/transport/             请求、SSE 续读和缓存更新
│   │   └── tests/                     组件与交互
│   └── server/
│       ├── README.md                  装配、生命周期及安全边界
│       ├── src/bootstrap/             实例锁、迁移、服务装配
│       ├── src/http/                  路由、鉴权、输入输出映射
│       ├── src/events/                SSE 回补与订阅
│       ├── src/workers/               outbox、进程生命周期
│       └── tests/                     HTTP 与重启场景
├── packages/
│   ├── README.md                      能力组索引
│   ├── contracts/{protocol,domain}/    传输结构、值对象、端口
│   ├── core/{agent-loop,session,tool-registry}/
│   ├── llm/{adapter,chat-completions,responses,token-meter}/
│   ├── context/{projection,compaction}/
│   ├── agents/{profiles,role-library}/
│   ├── workflow/{engine,discussion,artifacts,review}/
│   ├── team/{scheduler,mailbox}/
│   ├── history/{queries,projection}/    只读投影、版本定位和归档查询
│   ├── interaction/{questions,approvals}/
│   ├── workspace/{binding,changes,leases}/
│   ├── tools/{read,edit,shell,coordination}/
│   ├── storage/{sqlite,objects,credentials}/
│   ├── observability/{logging,events}/
│   └── test-support/{fake-provider,fixtures}/
├── docs/
│   ├── README.md                       阅读路径与总目录
│   ├── requirements.md / design.md / frontend.md
│   ├── user/                           首次使用、审批与运行历史
│   ├── subsystems/                     工作流、讨论、历史与执行
│   ├── reference/                      手写接口说明与配置
│   │   └── generated/                  从实现生成的工具、事件、配置与表目录
│   ├── development/                    结构、迁移、文档维护和验收
│   ├── cookbook/                       扩展与排障操作
│   ├── decisions/                      决策编号和替代关系
│   ├── templates/                      维护和产物模板
│   └── archive/legacy/                 迁移后保存的历史材料
├── examples/                          脱敏输入和规格样例
├── scripts/                           生成目录、边界检查、发布
├── tests/{integration,e2e,recovery}/  跨包场景
└── .github/workflows/                 自动检查
```

花括号是同级目录的简写。apps 只有可运行入口。每个能力组在首版对应一个 workspace 包并自带 README.md，在 src 内划分上面的子模块。只有存在独立消费者、可替换实现或依赖隔离需求时再拆成叶子包。避免首版创建大量没有独立职责的 npm 包。pnpm 初期匹配 apps/* 与 packages/*，叶子包拆出时追加 packages/*/* 并检查重复命名。

## 分层规则

| 位置 | 可依赖 | 不应依赖 |
|---|---|---|
| contracts | 纯类型、Schema 和浏览器可用的校验库 | Node 文件、HTTP 框架、数据库实体 |
| core、context | 契约、模型接口和抽象储存端口 | 具体路由、页面与供应商实现 |
| workflow、team | 领域契约、Agent 端口、受控调度服务 | React、SQL 表、Shell 进程 API |
| tools、storage、workspace、llm 实现 | 已定义端口及对应基础设施 | 前端应用与工作流顶层装配 |
| history | 只读查询、对象读取、契约与纯投影 | 任务投递、模型、命令执行、实时目录 |
| apps/server | 各服务实现和装配函数 | 前端组件与渲染细节 |
| apps/web | 公开协议、UI 模块 | 服务器内部包、宿主文件与凭据 |

将跨层调用表示为端口。例如 engine 提交 DispatchTask，scheduler 产出可运行任务，agent-loop 从注入的 ToolRegistry 执行调用。mailbox 只发事件，不导入 engine。server 将事件投递给协调者。包间只从公开 exports 导入，禁止跨包直接引用 src/private。CI 检查循环依赖和浏览器构建中的 Node 引用。

## 包内部约定

```text
packages/team/
├── README.md
├── package.json
├── tsconfig.json
├── src/
│   ├── index.ts          公开导出
│   ├── mailbox/          信件、回执和投递游标
│   ├── scheduler/        拓扑排序、就绪队列与改派
│   └── errors.ts
└── tests/
    ├── mailbox.spec.ts
    └── scheduler.spec.ts
```

角色模板单一来源放在 agents/role-library 的内置资源目录，用户模板在 SQLite。提示词放在 agents/profiles，业务动作和转换保留在 workflow。数据库迁移随 storage/sqlite 管理。公共组件不感知具体角色，节点只消费投影视图。运行时数据、密钥、构建结果、依赖目录不进仓库。

## 开发入口规划

未来根脚本包含 dev、build、typecheck、lint、test、test:integration、test:e2e、docs:generate、docs:check。dev 同时启动本地服务和 Vite，build 先验证边界再生成浏览器产物与服务端入口。版本通过 packageManager、运行时版本文件和锁文件固定。本次文档交付没有创建脚本，不能直接在现有 Python 仓库中运行这些命令。

---

继续阅读　[迁移对照](../../docs/development/migration.md)　·　[能力组清单](../../packages/README.md)
