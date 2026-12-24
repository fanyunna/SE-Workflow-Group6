## 这次改动

- 为什么改（问题 / 触发）：
- 改了什么（主要文件与实际行为变化）：
- 怎么验证（实际运行的命令与结果；未运行的项与原因）：

## 检查

- [ ] 非平凡改动（行为、架构、跨文件契约、流程与工具链、测试策略、落盘/网络/配置格式）已写或更新 `.agents/notes/` 的 Agent Note；机械改动已说明为何免写
- [ ] Agent Note 的 `Alternatives considered` 写了真实备选与其最强理由，`Consequences` 同时写代价与收益；D 台账与 Note 已互链且未双写
- [ ] 已运行相关检查（`pnpm run verify`、涉及界面时 `pnpm run test:browser`、涉及迁移/审批/幂等/SSE/恢复时对应集成或恢复用例），未把未运行或未实现项写成通过
- [ ] 文档联动已同步：`docs/development/documentation.md` 的变更联动表、`docs/development/acceptance.md` 的“当前已运行记录”、`task.md` 与生成目录（改动声明后已运行 `pnpm docs:generate`；涉及文档规范时已运行 `pnpm run verify-notes`）
- [ ] 未手改 `docs/reference/generated/`、`docs/archive/legacy/`、`legacy/` 或 `.agents/notes/archived/`；归档走 `pnpm run archive-note`
- [ ] 未夹带 `.agent/`、截图、数据库、日志、密钥或真实用户数据
- [ ] `git diff --check` 无空白错误；已核对 `git status` 与 `git diff --cached`，只包含本次改动
