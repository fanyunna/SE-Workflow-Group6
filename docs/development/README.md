# 开发与验收

[完整目录](../README.md)

- [验收矩阵与故障演练](acceptance.md)　A01～A30 验收场景、R/T/A 追踪、自动化证据与真实缺口索引；截至 2026-12-24 已补充浏览器 E2E（8 文件 / 25 用例）与前端设计清理证据，真实模型请求、人工目测与截图敏感检查等仍为人工/未自动化项。
- [前端浏览器 E2E 与设计清理](frontend-e2e.md)　Playwright 浏览器 E2E 的 V/F 规划矩阵、8 个 spec / 25 条用例覆盖与运行方式、首页/运行/历史/设置降噪范围、P0/P1/P2 修复清单、验证数字与剩余缺口。
- [文档系统与维护规则](documentation.md)　按读者与信息归属组织文档。中文是初版权威正文。生成目录、8 项检查、CI 步骤、发布快照与人工检查项见该页。
- [文档治理方案](documentation-governance.md)　在 DSH 文档分层与 Agent Notes 制度上定义本项目的唯一归属、写作与审查规则、决策记录、自动门禁与阶段路线；阶段 0（Skill、根 `AGENTS.md`、`verify-notes`、链接扫描、PR 模板）与阶段 1（近期决策回填与互链）已落地，阶段 2–3 按触发条件推进。
- [旧项目与文档迁移对照](migration.md)　依据 SE-Workflow-Group6 的 2450af5 版本梳理的迁移对照、已完成迁移结果（`legacy/`、`docs/archive/legacy/`）与回退步骤（含数据库迁移备份的恢复）。
- [仓库目录与包边界](repository.md)　参考 DeepSeek Harness 的 apps、packages 能力分组、包内契约和独立脚本。这里描述当前仓库布局、开发入口与 `scripts/check-boundaries.ts` 检查的分层规则。
