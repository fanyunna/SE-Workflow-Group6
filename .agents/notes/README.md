# Agent Notes

本目录保存工程决策记录（Agent Note）：为什么这样改、放弃了什么、怎么证明、何时重评。产品与设计基线编号决策在 [重构决策记录](../../docs/decisions/README.md)；两类记录的分工、写作判据、门禁与维护流程见 [AGENTS.md](../../AGENTS.md) 的常驻规则，原文档治理页已随后续文档精简移除（见[文档精简为当前设计文档](implemented/simplification/2026-12-24-slim-docs-to-current-design.md)）。目录、格式与校验脚本来自项目级安装的 [write-notes-like-deepseek](../skills/write-notes-like-deepseek/SKILL.md)（来源与版本见 [PROVENANCE](../skills/write-notes-like-deepseek/PROVENANCE.md)），完整写法和分类判据以该 SKILL 及其 `references/` 为准。

## 目录与命名

路径即身份：`{lifecycle}/{class}/yyyy-mm-dd-topic.md`；日期是首次提出日。

- `proposed/<class>/`：已有方案、尚未落地。落地时移到 `implemented/`、`Status: proposed` 改 `Status: implemented`、`## Proposal` 改写为现在时 `## Decision`，`## Acceptance criteria`/`## Risks` 折入 `## Consequences`。
- `implemented/<class>/`：已落地。随实现事实（路径、符号、默认值）就地更新；决定或理由翻转时新建一篇并互链，不得把旧篇改写成反面。
- `rejected/<class>/`：审慎否掉的提案，`Status: rejected — <一句话原因>`；仅当能防止重犯时保留，否则整组删除。
- `archived/`：已完成且未来参考价值低的 implemented 记录，冻结不可改。首次归档时创建 `archived/manifest.json` 并写入 SHA-256 封印，之后只增不减；用 `pnpm run archive-note` 归档，不要手工移动、修改或删除归档文件与 manifest 条目。

`class` 取值固定为 `feature`、`bug-fix`、`simplification`、`architecture`、`process`、`testing`。不建集中 `INDEX.md`；按分类树浏览或用 `rg --hidden --glob '!.agents/notes/archived/**' "<关键词>" .agents/notes/` 检索。

## 文件格式

前三行固定，正文用简体中文：

```markdown
# Agent Note: <标题>

Status: implemented
```

`implemented` 的骨架为 `## Problem` → `## Decision`（现在时）→ 可选自由小节 → `## Alternatives considered`（必填，写真实权衡过的备选与各自最强理由）→ `## Consequences`（代价与收益并写），可附 `## Verification`。`implemented` 不得出现 `## Proposal`、`## Plan`、`## Migration plan`、`## Acceptance criteria` 等提案态标题。模板见 [templates/implemented.md](../skills/write-notes-like-deepseek/templates/implemented.md)，细节见 [note-format.md](../skills/write-notes-like-deepseek/references/note-format.md)。

## 命令

```bash
pnpm run verify-notes      # 目录/命名/互链、头块/骨架/备选、归档封印三线校验
pnpm run archive-note -- .agents/notes/implemented/<class>/<file>.md [--superseded-by <新笔记>]
pnpm run notes:board       # 生成 test-results/notes-board.html 本地决策看板（自动创建 test-results/，gitignored）
pnpm run notes:anchors     # 软报告：代码里的 // Note: 锚点与笔记的双向体检（不阻塞；列出无锚点笔记只是提示，不必为此补锚点）
```

写完或改完笔记必须运行 `pnpm run verify-notes`；`pnpm run verify` 同样包含该步骤。链接检查分工：`AGENTS.md`、活跃笔记（含本 README）与 `.agents/skills/**` 的相对链接由 `docs:check` 第 2 项统一检查（代码块/行内代码中的示例链接不检查）；`verify-notes` 另查目录/命名/笔记树内互链、头块/骨架/备选与归档封印。

归档封印的 append-only 基线：本地默认对照 `HEAD`（未提交的归档改动可被发现，已提交后等同自校验）；需要与变更前提交对照时手动设置 `AGENT_NOTE_ARCHIVE_BASE_REF`（仓库当前不提供托管 CI 自动提供基线）。首次归档（基线尚无 `manifest.json`）、非 git 目录、基线 ref 不可读取时跳过 append-only，只做磁盘哈希与头布局校验；基线 manifest 内容非法会报错。因此归档后不能删除或修改归档文件/manifest 条目。
