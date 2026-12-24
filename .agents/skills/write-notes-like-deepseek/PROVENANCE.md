# 来源与版本

本目录是 [write-notes-like-deepseek](https://github.com/czm15053/write-notes-like-deepseek) 的项目级安装副本，安装到 `.agents/skills/` 后由 DSH 等 Agent 运行时按项目技能根自动发现；`.claude/skills` 指向同一目录以兼容 Claude Code 的技能发现，根 `CLAUDE.md` 指向 `AGENTS.md`（详见 [文档治理方案](../../../docs/development/documentation-governance.md)）。

| 项 | 值 |
|---|---|
| 上游仓库 | `https://github.com/czm15053/write-notes-like-deepseek` |
| 安装提交 | `72573a5b179de7798bbb7c4aeacdc0df6bf62439`（2026-12-24 克隆） |
| 安装内容 | 上游 `skills/write-notes-like-deepseek/` 下的 `SKILL.md`、`references/`、`templates/`、`scripts/` 与 `assets/agent-notes-board.html`，原样复制、未改写脚本（本目录另有 `PROVENANCE.md`） |
| 安装/更新命令 | 本机通过代理克隆（其他环境按实际代理设置）：`export http_proxy="http://127.0.0.1:7890"; export https_proxy="http://127.0.0.1:7890"; git clone https://github.com/czm15053/write-notes-like-deepseek.git <临时目录>`，核对提交后复制 `skills/write-notes-like-deepseek/` 内容；提交前移除临时目录（不提交 `.agent/`） |
| 本项目适配 | 在 `package.json` 增加 `verify-notes`、`archive-note`、`notes:board`、`notes:anchors`；在 `.github/workflows/ci.yml` 的 `verify` job 运行 `verify-notes` 并提供归档基线；笔记树位于 `.agents/notes/`；`.claude/skills` 指向本目录以兼容 Claude Code 技能发现，根 `CLAUDE.md` 指向 `AGENTS.md`；治理规则见 [文档治理方案](../../../docs/development/documentation-governance.md) |

上游 README 声明 MIT 许可（该提交未包含单独的 `LICENSE` 文件）；再分发时以上游仓库为准。更新方式：按上面的克隆命令重新获取上游到临时目录，同步本目录内容并更新本文件的安装提交；需要改脚本时先同步到上游，或在上游与项目副本之间明确记录差异，不要静默修改副本。`.claude/skills` 与 `CLAUDE.md` 是符号链接：支持 symlink 的平台按链接检出；不支持 symlink 的 Windows 检出可能得到文本文件，此时以 `.agents/skills/` 与 `AGENTS.md` 为准手动复制或启用开发者模式。
