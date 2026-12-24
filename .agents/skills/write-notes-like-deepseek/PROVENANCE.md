# 来源与版本

本目录是 [write-notes-like-deepseek](https://github.com/czm15053/write-notes-like-deepseek) 的项目级安装副本，安装到 `.agents/skills/` 后由 DSH 等 Agent 运行时按项目技能根自动发现；项目常驻规则见 [AGENTS.md](../../../AGENTS.md)，文档范围收敛见[文档精简为当前设计文档](../../notes/implemented/simplification/2026-12-24-slim-docs-to-current-design.md)。

| 项 | 值 |
|---|---|
| 上游仓库 | `https://github.com/czm15053/write-notes-like-deepseek` |
| 安装提交 | `72573a5b179de7798bbb7c4aeacdc0df6bf62439`（2026-12-24 克隆） |
| 安装内容 | 上游 `skills/write-notes-like-deepseek/` 下的 `SKILL.md`、`references/`、`templates/`、`scripts/` 与 `assets/agent-notes-board.html`，以及本目录的 `PROVENANCE.md`；为移除旧兼容入口做了最小本地适配，差异见下表 |
| 安装/更新命令 | 本机通过代理克隆（其他环境按实际代理设置）：`export http_proxy="http://127.0.0.1:7890"; export https_proxy="http://127.0.0.1:7890"; git clone https://github.com/czm15053/write-notes-like-deepseek.git <临时目录>`，核对提交后复制 `skills/write-notes-like-deepseek/` 内容；提交前移除临时目录 |
| 本项目适配 | 在 `package.json` 增加 `verify-notes`、`archive-note`、`notes:board`、`notes:anchors`；笔记树位于 `.agents/notes/`；仓库不提供托管 CI，`verify-notes` 由本地 `pnpm run verify` 与显式命令执行；治理规则见 [AGENTS.md](../../../AGENTS.md)（原文档治理页已随后续文档精简移除，见[文档精简为当前设计文档](../../notes/implemented/simplification/2026-12-24-slim-docs-to-current-design.md)） |
| 本地差异 | 为移除旧兼容入口，`scripts/agent-note-tree.ts` 的 `ROOT_ALLOWLIST` 只保留 `AGENTS.md`（移除旧兼容入口文件名）；`SKILL.md` 的常驻规则优先级、探测步骤与安装路径示例只提 `AGENTS.md` 与 `.agents/skills/`；仓库根目录不再提供指向 `AGENTS.md` 的兼容符号链接。除这些差异外，其余内容与上游安装提交一致 |

上游 README 声明 MIT 许可（该提交未包含单独的 `LICENSE` 文件）；再分发时以上游仓库为准。更新方式：按上面的克隆命令重新获取上游到临时目录，同步本目录内容并更新本文件的安装提交；同步时必须保留上表“本地差异”中的本地改动（或先在上游合入同义改动后再移除本地差异），并更新差异清单，不要静默修改副本。
