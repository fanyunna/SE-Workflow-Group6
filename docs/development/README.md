# 开发与验收

[完整目录](../README.md)

- [验收矩阵与故障演练](acceptance.md)　A01～A30 验收场景、R/T/A 追踪、自动化证据与真实缺口索引；截至 2026-12-24 后端/存储/流程加固证据已更新，frontend 收尾中，全量以 lead 复跑为准。
- [文档系统与维护规则](documentation.md)　按读者与信息归属组织文档。中文是初版权威正文。生成目录、8 项检查、CI 步骤、发布快照与人工检查项见该页。
- [旧项目与文档迁移对照](migration.md)　依据 SE-Workflow-Group6 的 2450af5 版本梳理的迁移对照、已完成迁移结果（`legacy/`、`docs/archive/legacy/`）与回退步骤（含数据库迁移备份的恢复）。
- [仓库目录与包边界](repository.md)　参考 DeepSeek Harness 的 apps、packages 能力分组、包内契约和独立脚本。这里描述当前仓库布局、开发入口与 `scripts/check-boundaries.ts` 检查的分层规则。
