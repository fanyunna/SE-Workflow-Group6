---
title: "前端浏览器 E2E 与设计清理"
kind: development
status: implemented
summary: "Playwright 浏览器 E2E 的规划矩阵、8 文件 25 用例套件与运行方式，前端设计降噪范围、P0/P1/P2 修复清单、验证数字与剩余缺口。"
---

[文档首页](../../README.md)　/　[完整目录](../README.md)　/　development

# 前端浏览器 E2E 与设计清理

本页记录 2026-12-24 一轮以同源设计资料（`requirements.md`、`frontend.md`、`workflow-ui.html`、`acceptance.md`、`user/history.md`、`subsystems/history.md`；设计资料由用户在本机提供，不随仓库交付）与本仓库现有文档为基线的前端验证工作：Playwright 浏览器 E2E 的规划与套件、界面信息架构清理、缺陷修复、验证数字与剩余缺口。验收场景 A01～A30 的追踪与证据索引仍以[验收矩阵与故障演练](acceptance.md)为准；接口与历史实现口径分别见[本机 API 与 SSE 事件目录](../reference/api.md)与[运行历史与只读回放](../subsystems/history.md)。

本轮结论：累计 8 个永久 spec / 25 条浏览器用例（Chromium headless；前批 24 条，本批新增 390 长命令审批第 25 条），覆盖布局审计、真实 UI 主流程、Git 初始化与互斥、审批生命周期、议题裁决与审查、历史只读回放、设置、键盘与焦点；同时完成首页/运行/历史/设置/全局的降噪与控件分组，修复 5 项 P0、布局/文档对照 P1 7 项、功能/安全审计 P1 4 项、独立验证发现的去重/390 toast/窄屏画布控制台错误及一批 P2，后端/契约补充 `beforeSeq` 时间线向前分页、等待原因中文化、凭据引用仅 `env:VAR` 与角色模型覆盖可清除。`pnpm test` 为 60 文件 / 522 用例，浏览器套件独立运行。

## 一　测试规划

### 1.1 依据与目标

| 来源 | 关注点 |
|---|---|
| 设计资料 `requirements.md` | R01～R28、N01～N05 的可观察行为与成功条件 |
| 设计资料 `frontend.md` | 信息架构、218px 侧栏、45%/55% 画布/详情、≤1050 抽屉、≤760 画布/详情切换、最小字号 12px、状态图标+文字、Markdown/轨迹/产物阅读、历史界面 |
| 设计资料 `workflow-ui.html` | 交互稿的布局层次、顶栏控件顺序、待办 Dock、弹窗 |
| 设计资料 `acceptance.md` | A01～A30 验收场景与预期结果 |
| 设计资料 `user/history.md`、`subsystems/history.md` | 历史只读语义、默认最新定位、缺失数据与窄屏行为 |
| 本仓库文档 | 现有接口契约、历史分页、缺口与证据口径 |
| `apps/web/src/**` | 实际 DOM 结构、可访问名称与视觉样式 |

目标是用真实浏览器（Chromium headless）验证正式前端（Vite + React + React Flow）的**设计/布局质量**与**功能正确性**，逐条对照设计资料与仓库文档；发现可修复问题即修复并回归，稳定的场景沉淀为永久套件。

### 1.2 V 系列：布局与视觉

| 编号 | 页面/状态 | 视口 | 主要检查点 | 自动化落点 |
|---|---|---|---|---|
| V-01 | 工作台（空态、已绑定、活动运行） | 1440/1280/1040/760/390 | 无横向滚动；桌面侧栏 218px；≤1050 变抽屉且无残留占位；卡片/按钮不重叠不越界；空态提示完整 | `layout.spec.ts`（五档视口 × 首页三状态审计与几何断言） |
| V-02 | 绑定表单、目录浏览、Git 初始化提示、确认弹窗 | 1440/390 | 表单标签与输入对齐；浏览面板/弹窗在视口内；主按钮可点；错误提示不遮挡 | `home-git.spec.ts`（空路径/不存在路径错误、非 Git 提示与初始化审批、解绑确认）；`accessibility.spec.ts`（弹窗焦点陷阱/Esc 归还）；目录浏览与 `关闭浏览` 错误态仅在本地临时审计中核对，未沉淀为永久用例；表单标签对齐未接自动规则（见 V-08） |
| V-03 | 运行页：澄清/方案/群聊/审查/审批/交付 | 1440/1280/1040/760/390 | 顶栏控件不重叠不溢出；45%/55% 分栏（≤1050 为 44/56）；画布与详情可滚动；Dock 不与详情重叠；长 Markdown/命令输出不撑破容器 | `layout.spec.ts`（运行页澄清/方案/待批/交付四态审计 + 分栏比例 + 顶栏 360～1440 扫描）；`review-decision.spec.ts`（390 裁决/审查表单与时序审计、弹窗 1440/390 审计）；`approval-lifecycle.spec.ts`（390 长命令审批操作区吸底与布局审计）；`main-flow.spec.ts`（主链）；`accessibility.spec.ts`（390 顶栏文字）；群聊节点与长 Markdown 另由单测/人工覆盖 |
| V-04 | 运行页窄屏：画布/详情切换 | 760/390 | 默认显示图；选中节点自动进详情；“流程/详情”切换可用；列表视图键盘可达 | `layout.spec.ts`（≤760 切换、画布节点点击、列表键盘、390↔1440 缩放后当前节点仍在视口内） |
| V-05 | 历史列表、历史详情（atSeq 定位、长事件列表） | 1440/1280/1040/760/390 | 筛选区换行不溢出；标题截断不撑破；只读标记/时间/工作区可见；事件列表可滚动；窄屏可用 | `layout.spec.ts`（历史列表/详情两状态审计、时间线列表高度 >110px、目标事件高亮、≥1280 时间线 260px 与画布/详情 40/60 列宽、1040 时间线上置、≤760 状态/阶段移到标题下方）；`history.spec.ts`（390 时间线可见、点事件切详情、未知 runId 错误态） |
| V-06 | 模型与设置（角色/供应商/模型） | 1440/1040/390 | 表单/卡片网格对齐；长 URL/凭据引用不撑破；保存按钮可见；窄屏单列 | `layout.spec.ts`（设置三状态审计）；`settings.spec.ts`（弹窗表单、校验、持久化、凭据只显示引用） |
| V-07 | 弹窗、确认对话框、错误与加载状态 | 1440/390 | 弹窗居中且在视口内、内容可滚动、按钮不被裁切；遮罩层级正确；焦点陷阱与 Esc 归还 | `review-decision.spec.ts`（忽略确认弹窗在 1440 与 390 的布局审计与“返回”往返）；`accessibility.spec.ts`（取消确认弹窗/审批方式弹窗/抽屉焦点陷阱与 Esc 归还）；`settings.spec.ts`（新建/编辑弹窗）；`layout.spec.ts` 不打开弹窗，弹窗作用域规则由 `audit.ts` 实现并由上述用例使用；弹窗居中/内容可滚动未单独做几何断言 |
| V-08 | 全局视觉约束 | 全部 | 组件最小字号 ≥12px；状态含图标+文字；主色/语义色一致；焦点可见；无内容被横向裁切 | `audit.ts` 检查字号、横向文本裁切、交互控件越界/裁切/遮挡/重叠（规则边界见 §2.3）；`accessibility.spec.ts` 检查 `:focus-visible` 轮廓与 `.run-status-tag` 的 `<svg>`+文字；`history.spec.ts`、`settings.spec.ts` 等检查文案与只读提示；主色/语义色一致、状态标签全量图标检查、标签对齐为人工/未自动化项 |

### 1.3 F 系列：功能与文档对照

| 编号 | 对照 | 主要自动化落点与边界 |
|---|---|---|
| F-01 | R01、A01 | `home-git.spec.ts`：空路径校验、不存在路径错误、非 Git 目录提示与初始化审批、批准一次后 Git 就绪、拒绝保持未初始化、解绑确认；`tests/integration/approvals.spec.ts` 覆盖接口级同场景 |
| F-02 | R02、A02 | `home-git.spec.ts`：UI 新建运行可选工作区/轮次/模型并冻结；活动运行卡片、禁用新建、全局互斥说明与“继续运行”入口；并发创建 `RUN_BUSY` 仍由集成/恢复用例覆盖 |
| F-03 | R03、A03 | `main-flow.spec.ts`：主持人先提问、必答未填时提交禁用并提示、填写后进入方案；重复/过期表单 409 与 0/4 方案、选旧批次不在浏览器范围（见集成/单测与缺口） |
| F-04 | R04、A03 | `main-flow.spec.ts` 两条：方案卡、选择与反馈互斥、显式确认；反馈生成第 2 批、旧批次折叠可读、来源显示、未显式选择最新批前不进入讨论；提交反馈前把 Dock 滚到底，断言新批次打开后 `scrollTop=0` 且批次标题在视口内；单批 1～3 个方案、0/4 方案与“选旧版批次”未逐项断言 |
| F-05 | R05～R08、A04～A06 | `review-decision.spec.ts`：三轮未收敛 → 用户裁决（3 选项、推荐、自定义互斥）→ 推进；临时角色、断流重试由 `tests/integration/meeting-context.spec.ts` 等覆盖；`maxRounds=1` 首轮裁决仍缺独立断言 |
| F-06 | R09、A07 | `main-flow.spec.ts`：产物只读、无编辑/保存/重写按钮、下载入口、完整正文与版本标签；复制/目录定位未单独断言；需求全文阅读与审查由 `review-decision.spec.ts` 走通 |
| F-07 | R10、A08 | `review-decision.spec.ts`：需求审查两条问题、勾选/补充/全部忽略二次确认、忽略后进入设计/执行/交付并回看忽略项；旧表单失效由集成/单测覆盖 |
| F-08 | R11、R12、A08/A09 | `review-decision.spec.ts`（全部忽略后自动设计、排程与执行）、`main-flow.spec.ts`（`tasks-v1` 产物只读、无确认按钮路径）；无效任务图经工具通道被拒的 HTTP 级断言仍缺（纯函数校验由 `packages/team/tests/plan.spec.ts` 覆盖） |
| F-09 | R13、A10/A11 | 浏览器套件未单独覆盖任务派工/确认/消息/改派/修订；由 `tests/integration/tasks.spec.ts`、`tests/integration/approval-auth.spec.ts`、`packages/team/tests/**` 覆盖；重启未读信件仍缺恢复用例 |
| F-10 | R14、R16、A12/A13 | `main-flow.spec.ts` 走通并行执行、执行总结、代码审查与交付；`review-decision.spec.ts` 覆盖审查后放行；代码审查勾选问题 → 增量修复 → 累计差异重审由 `tests/integration/rework.spec.ts` 覆盖；汇总节点无 Shell/测试轨迹断言仍缺 |
| F-11 | R15、R17、A13 | `main-flow.spec.ts`：交付记录、产物版本、命令记录、未执行测试、无发布/合并/提交按钮、成功交付不显示“结束原因”；`history.spec.ts` 复核历史交付只读 |
| F-12 | R19、A15/A16 | `approval-lifecycle.spec.ts`：拒绝不执行且可完成其余交接、命令记录与实际文件一致（被拒审批也生成“审批被拒绝，命令未执行”记录）；审批模式切换“本次全部批准/逐条审批”、全部批准后自动执行并交付；暂停中开启“本次全部批准”后恢复，待批 Shell 审批自动放行并交付、快照审批不重复；运行中命令停止；390 窄屏 26 行长命令审批操作区吸底可见、布局审计通过并批准交付；`main-flow.spec.ts` 核对 Shell 审批原文/目录/发起者/理由/批准一次；待批原文只当次可见与脱敏由 `tests/integration/security.spec.ts` 覆盖；granted 未启动审批重启回退仍缺独立断言；“关闭全部批准→未启动自动批准退回待审”仅集成覆盖，UI 未独立覆盖 |
| F-13 | R24、A02/A20 | `approval-lifecycle.spec.ts`：暂停 → 表单输入保留但提交按钮禁用（服务端仍 409，直连 API 断言）→ 恢复 → 刷新仍定位待办 → 取消确认 → 终态只读；`main-flow.spec.ts` 终态无暂停/取消并提供历史入口；断网/重连/丢事件由 `tests/recovery/restart.spec.ts` 与 `apps/web/tests/sse.spec.ts` 覆盖 |
| F-14 | R22、R23 | `main-flow.spec.ts`：SSE 实时更新（审批后无需刷新到“已交付”）；`history.spec.ts`：回放不请求 `/files/preview`、只读无动作；回放零模型/工具/审批调用由 `tests/integration/history.spec.ts` 覆盖 |
| F-15 | R26、R27、A25～A29 | `history.spec.ts` 三条：列表筛选/空态/清空、只读不占名额、atSeq 深链与步进、刷新保持、点击事件、回到最新、事件族筛选（“审批”从最早事件检索，不出现假空态）、加载更早事件、390 窄屏时间线与自动切详情、未知 runId 错误态、活动运行等待时返回当前运行；`layout.spec.ts` 补充历史详情宽屏三栏/详情列宽于画布、≤1270 时间线上置、≤760 列表状态行位于标题下方；41 条记录分页/跨重启由 `tests/integration/history.spec.ts` 覆盖 |
| F-16 | R20、R05、设置 | `settings.spec.ts`：角色模板新建/校验/修正即时清错/编辑生成新修订/刷新持久化/模型覆盖（provider/model/effort）设置与清空；供应商非法 URL 校验、明文凭据引用被 UI 与服务端同时拒绝（仅 `env:VAR`）、凭据只显示引用、被拒明文（`sk-live-…`）在表单/列表/接口中均不出现；模型新增/校验/持久化；未开放“设为默认”按钮不占用界面；`apps/web/tests/settings.spec.tsx` 覆盖其余组件行为 |
| F-17 | R28 | SPA 回退与未知 API 404 由 `tests/e2e/smoke.spec.ts` 覆盖；浏览器内 404 页面、导航高亮与前进/后退未独立断言（`home-git.spec.ts`、`layout.spec.ts` 有导航跳转与历史返回入口断言） |
| F-18 | N02、N04 | `accessibility.spec.ts`：Tab 焦点可见、Enter 完成澄清/打开待办/批准、弹窗焦点陷阱与 Esc 归还、1040 抽屉焦点进入/循环/Esc 归还/点当前导航关闭、390 顶栏保留文字且不溢出 |
| F-19 | 输出阅读 | `main-flow.spec.ts`：用户消息/工具行折叠与展开、折叠态不显示原始工具名、只读产物与下载、无通用聊天输入；待确认方案页提示可见而对话流不含方案正文、确认后对话流恢复完整正文；`apps/web/tests/discussion.spec.tsx` 覆盖待确认期间隐藏 `role:'host', kind:'analysis'` 草稿但保留 `speech` 发言、确认后恢复；Markdown 表格/代码/文件引用预览由 `apps/web/tests/markdown-preview.spec.tsx` 等覆盖；公开过程摘要与私有推理解耦由 `packages/core`、`apps/web/tests/discussion.spec.tsx` 与安全集成用例覆盖 |
| F-20 | 安全 | `settings.spec.ts`：凭据只显示引用、页面无明文、明文引用被 UI/服务端拒绝；被拒 `sk-live-…` 输入后页面与接口均不再出现；`history.spec.ts`：历史页无审批/恢复/取消/提交/发布动作、不请求工作区文件；`harness.ts` 收集页面异常、控制台错误与失败请求，测试仅对预期 404 做白名单；待批原文与脱敏边界由 `tests/integration/security.spec.ts` 覆盖；截图敏感信息人工检查仍未自动化 |

### 1.4 环境与夹具

- **被测对象**：`apps/web/dist`（每次 `test:browser` 先执行 `build:web`）由真实 `createApp` Fastify 服务托管；后端在测试进程内启动（随机回环端口 + 临时数据目录 + 临时 Git 仓库，见 `tests/e2e/browser/harness.ts`）。
- **模型**：`FakeLlmAdapter`（`packages/test-support`）确定性脚本回放，不发起真实付费请求；覆盖澄清、方案、群聊、需求/设计、编排、执行、审查与交付。
- **浏览器**：Playwright Chromium headless，`locale=zh-CN`、`timezoneId=UTC`，单 worker、`retries=0`；测试视口 1440×900、1280×800、1040×800、760×900、390×844，顶栏扫描另取 360～1440 共 16 档宽度。
- **数据布置**：UI 操作走真实浏览器交互；状态布置与断言可通过 `handle.app.inject` 直连 API（独立会话，不干扰浏览器 CSRF Cookie）；用例之间独立临时数据目录、临时仓库与端口，结束清理。
- **异常收集**：每个用例跟踪未捕获页面异常、控制台错误与失败请求；仅对预期 404（未知 runId、非法绑定路径）做白名单，其余失败即判失败。暂停中提交的 409 由直连 API 断言、不经过浏览器网络；页面交互本身在暂停中会禁用提交按钮。
- **截图与产物**：关键状态截图写入 `.agent/e2e-artifacts/`（gitignored）；布局审计截图位于其下 `layout/` 等子目录，供人工复核。
- **审计工具**：`tests/e2e/browser/audit.ts` 在浏览器内执行布局审计；`ui.ts` 提供 UI 操作助手；`_` 开头的 `*.spec.ts` 是本地临时审计脚本，由 `playwright.config.ts` 的 `testIgnore` 与 `tsconfig.browser.json` 的 `exclude` 排除，不属于永久套件，也不在文档中作为证据引用。

## 二　测试套件与运行

### 2.1 文件与用例覆盖（8 个 spec / 25 条）

| 文件 | 用例数 | 覆盖主题 |
|---|---|---|
| `tests/e2e/browser/layout.spec.ts` | 9 | 五档视口 × 首页（空/已绑定/活动运行）、运行页（澄清/方案/待批/交付）、历史（列表/详情）、设置（角色/供应商/模型）的布局审计；侧栏收起/展开与 ≤1050 抽屉；≤760 画布/详情切换、画布节点点击与列表键盘；顶栏 360～1440 多宽度不溢出且窄屏保留文字；画布 390↔1440 缩放后当前节点仍在视口内；历史时间线列表高度与目标高亮、≥1280 时间线 260px/画布详情 40/60、≤1270 时间线上置、≤760 历史列表状态行下移 |
| `tests/e2e/browser/main-flow.spec.ts` | 2 | 真实 UI 全流程：绑定 → 创建运行 → 澄清必答 → 方案选择/反馈互斥 → 群聊/需求/设计/编排/执行 → Shell 审批原文/目录/发起者/理由 → 批准一次 → 交付/只读产物/工具折叠/下载入口 → 历史入口；待确认方案页提示与去重、确认后恢复正文、无忽略项时不渲染空汇总；方案反馈生成第 2 批、旧批次折叠、来源显示、必须显式选择最新批、Dock 滚回顶部与批次标题在视口内 |
| `tests/e2e/browser/home-git.spec.ts` | 1 | 空路径/不存在路径错误；非 Git 目录绑定 → 初始化审批 → 批准一次 → Git 就绪，拒绝保持未初始化；解绑确认；UI 新建运行选工作区/轮次/模型并冻结进运行；活动运行全局互斥与返回入口 |
| `tests/e2e/browser/approval-lifecycle.spec.ts` | 6 | 拒绝不执行且可完成其余交接、命令记录与实际文件一致（被拒审批生成未执行记录）；审批方式弹窗切换、“本次运行全部批准”自动执行并交付；暂停 → 表单输入保留但提交禁用（直连 API 仍 409）→ 恢复 → 刷新定位待办 → 取消确认 → 终态只读；运行中命令可停止，停止后不再显示停止按钮；暂停中开启“本次运行全部批准”→ 恢复后待批自动放行并交付、快照审批不重复；390 窄屏 26 行长命令审批操作区吸底可见、布局审计通过并批准交付 |
| `tests/e2e/browser/review-decision.spec.ts` | 1 | 群聊三轮未收敛 → 用户裁决（3 选项/推荐/自定义互斥）→ 需求审查（勾选/补充/全部忽略二次确认）→ 忽略后设计/执行/交付与忽略项回看；裁决/审查表单 1440 与 390 布局审计、提交后 toast 显示期间审计审查操作栏、忽略确认弹窗 1440 与 390 审计 |
| `tests/e2e/browser/history.spec.ts` | 3 | 历史列表关键词/状态/空态/清空；只读查询不占运行名额；历史详情只读、默认最新窗口、atSeq 步进/刷新保持/点击事件/回到最新、事件族筛选“审批”从最早事件检索（不出现假空态）、加载更早事件；不请求 `/files/preview`；390 时间线可见与点事件自动切详情；未知 runId 错误态；活动运行等待时“返回当前运行”入口 |
| `tests/e2e/browser/settings.spec.ts` | 1 | 角色模板新建/空校验/修正即时清错/编辑生成新修订/刷新持久化/模型覆盖设置与清空；供应商非法 URL 校验、明文凭据引用被 UI 与服务端拒绝（仅 `env:VAR`）、凭据只显示引用、明文不出现；模型新增到新供应商、校验、刷新持久化；未开放“设为默认”不再占界面 |
| `tests/e2e/browser/accessibility.spec.ts` | 2 | Tab 焦点可见；状态图标+文字；键盘 Enter 完成澄清/打开待办/批准；弹窗焦点陷阱与 Esc 关闭后焦点归还；1040 抽屉焦点进入/循环/Esc 关闭归还/点当前导航关闭；390 顶栏保留待办/审批模式/暂停/取消文字且不溢出 |

补充说明：`layout.spec.ts` 的 5 条视口用例由循环生成（1440/1280/1040/760/390），加 4 条专项用例共 9 条；`grep -c "^test("` 不会展开循环，核对数量以 Playwright 运行结果（25 条）为准。`harness.ts`、`audit.ts`、`ui.ts` 为永久辅助模块，不单独计入 spec；`_` 开头的临时脚本不纳入永久套件。独立验证新增的 390 长命令审批用例计入 `approval-lifecycle`（5→6），因此总数从 24 增至 25。

### 2.2 命令与配置

```bash
# 首次使用准备 Chromium（本机已安装）
pnpm exec playwright install chromium

# 构建 Web 后运行浏览器 E2E（Chromium headless，单 worker）
pnpm run test:browser

# 有界面模式（同样会先构建 Web）
pnpm run test:browser:headed

# 只跑单个文件（先确保 apps/web/dist 已构建）
pnpm exec playwright test tests/e2e/browser/history.spec.ts
```

- `playwright.config.ts`：`testDir` 为 `tests/e2e/browser`、`testIgnore: '**/_*.spec.ts'`、输出目录 `.agent/e2e-artifacts/test-results`（可用 `SEW_E2E_OUTPUT_DIR` 覆盖）、JSON 报告 `.agent/e2e-artifacts/report.json`（可用 `SEW_E2E_REPORT` 覆盖）；这两个环境变量只隔离 `test-results` 与报告，各 spec 的关键截图仍固定写入 `.agent/e2e-artifacts/<spec>/`，并行运行浏览器 E2E 时请串行或使用独立工作区；Chromium headless、zh-CN、UTC、默认视口 1440×900；失败保留 trace 与截图，不录视频。
- `tsconfig.browser.json`：类型检查 `tests/e2e/browser/**/*.ts` 与 `playwright.config.ts`（排除 `_*.spec.ts`）；`pnpm typecheck` 已追加为 host + client + browser 三段。
- 与 `pnpm test` 的关系：`vitest.config.ts` 的 `exclude` 保留 `tests/e2e/browser/**`，`pnpm test` 不运行浏览器套件；`tests/e2e/smoke.spec.ts` 仍属于 Vitest 的真实监听端口冒烟（不依赖浏览器）。全量 `pnpm test` 仍为 60 文件 / 522 用例。
- 与 `pnpm verify` 的关系：`verify` = `typecheck`（含 browser 段）→ `build` → `test` → `docs:check` → `verify-notes`，**不包含**浏览器 E2E 运行。
- 与 CI 的关系：`.github/workflows/ci.yml` 新增独立 `browser-e2e` job（仅 Node 24），执行 `pnpm install --frozen-lockfile`、`pnpm exec playwright install --with-deps chromium`、`pnpm run test:browser`；原 `verify`（Node 24/26）与 `legacy-tests` job 保留。浏览器 E2E 失败会使 CI 失败，但不改变 `verify` 的步骤组成。
- 产物：截图、trace、JSON 报告与测试输出位于 `.agent/e2e-artifacts/`（`test-results/`、`layout/`、`main-flow/`、`history/`、`settings/`、`accessibility/`、`approval/`、`review-decision/` 等）；`.gitignore` 已忽略 `.agent/`、`test-results/`、`playwright-report/`、`blob-report/`，不提交。

### 2.3 布局审计规则与忽略项

`audit.ts` 在浏览器内对当前文档或最上层弹窗做检查，规则范围如下（独立验证用注入 DOM 的探针核对过盲区）：

- **问题类型与边界**：文档级横向溢出（`doc-overflow`）；交互控件**横向**越出视口（`control-offscreen`，滚动容器内可滚动到达不判越界）；交互控件被不可滚动祖先横向或纵向裁切（`control-clipped`）；交互控件之间或与浮层在 3×3 采样点上重叠/遮挡（`control-overlap`/`control-covered`）；元素**自身直接文本**被不可滚动容器横向裁切（`text-clipped`，省略号截断不算）；可见文本字号 `<12px`（`small-text`，React Flow 署名按 12px 处理）；交互目标 `<20px`（`small-target`，仅提示级，布局断言时过滤）。
- **未覆盖项**：不检查控件对齐/错位（只能由越界/裁切/重叠间接暴露）；不检查交互控件的纵向越出视口（纵向裁切仍会报 `control-clipped`）；不检查非交互元素之间的重叠；不检查纵向文本裁切、`line-clamp` 或子元素文本被祖先裁切；`warnings` 字段不存在，只有被调用方过滤的 `small-target` 提示。
- **弹窗作用域**：存在 `[role="dialog"]` 时只审计最上层弹窗内部，背景被遮罩覆盖属于预期；该分支由 `review-decision.spec.ts`（1440/390）等实际使用。
- **有意的忽略项**：React Flow 画布节点位于可平移/缩放视口内，滚出视口或被画布视口裁切属预期，不参与越界/裁切检查；React Flow 第三方署名水印固定贴画布右下角，接受其可能与可平移节点重叠；待办 Dock 的 `.form-actions` 吸底操作栏会覆盖滚动内容底部，这是为避免主操作沉到首屏外而采用的设计（输入聚焦时通过 `scroll-padding` 滚到操作栏上方），仅忽略同一 Dock 内吸底操作栏造成的遮挡；`sr-only`、SVG 内部与脚本/样式标签不参与文本检查；有 `text-overflow: ellipsis` 的截断视为有意省略。
- **断言口径**：`layout.spec.ts`、`review-decision.spec.ts`、`history.spec.ts` 与 `approval-lifecycle.spec.ts`（390 长命令）过滤 `small-target` 后要求问题列表为空，并辅以几何断言（文档/顶栏不溢出、侧栏 218px、≤1050 隐藏、分栏比例、历史列宽与窄屏排布、时间线列表高度）；`review-decision.spec.ts` 在提交裁决后 toast 仍显示时对 390 审查表单做审计，验证 toast 不会覆盖/吞掉操作按钮。

## 三　设计与信息架构清理

用户反馈集中在“前端太杂乱、大量无意义灰色小字、控件排布乱”。本轮按页面压缩文案、合并重复信息、把主操作固定在可达位置；**没有降低功能、可访问性或安全提示**：只读回放、全局单运行、不可逆写入、凭据引用、待批原文仅当次可见、终态只读、全部批准仅限本次运行等关键提示仍保留（每个区域一次），状态仍为图标+文字，焦点环、弹窗/抽屉焦点陷阱、窄屏文字标签与最小 12px 字号均保留。

- **首页**：空态头部去掉长段与重复提示；活动运行卡片去掉底部解释；新运行表单每字段只保留一句必要提示、移除 preflight 说明；工作区卡去掉 HEAD 标签/禁用“已选择”按钮/ID 时间行；删除整块“使用提示”长列表；解绑确认文案精简为必要后果说明。
- **运行页**：顶栏去掉阶段小字与成功后黄色“运行结束原因”横幅；画布底部只留状态图例；节点元信息去掉重复“尝试”；底部状态条改为阶段 + 模型·强度 + 用量（仅真实数据，无数据标“用量未记录”）+ 已用时，去掉重复工作区/`seq #`；工具行折叠态不显示原始工具名，目标与操作同名时不重复，原始名/参数移到展开详情；审批卡去掉重复 Agent 行与请求时间、发起者不重复、说明压缩，元信息列最小宽 260px 避免“超时”孤立换行；交付/命令/审查去掉开发字段名与实现说明；产物版本不重复 `vN`；方案正文在待确认期间去重（对话流只保留“方案正文见下方待办卡片”提示与工具行，按“非用户、非发言”的公开分析消息过滤，确认后恢复全文），卡片内去掉与标题重复的首行标题；无问题审查不再渲染空的三列处置；无已处理/命令记录时不渲染空分区；无忽略项时不渲染“用户忽略项汇总”；历史时间线隐藏原始 `kind` 代码；390 窄屏切到详情时卸载隐藏的画布，避免 React Flow 零尺寸产生 SVG `NaN` 控制台错误。
- **历史**：列表删除“最近开始/游标解释/长只读说明”，保留一句只读说明与必要筛选；详情顶部只读说明压缩为一句；时间线底部说明删除；成功交付不显示“等待/停止原因”（等待/取消/失败按语义显示等待原因/暂停原因/停止原因）；三栏比例调整（≥1280 详情列加宽、≥1700 时间线 300px 与 42/58），≤1270 时间线在详情上方并保证列表可浏览高度；历史列表窄屏把状态/阶段/耗时移到标题下方一行。
- **设置**：删除“本机配置”三 bullet 卡片，改一行说明；角色/供应商/模型三节说明压缩；角色卡去掉模板原始 ID、重复“内置只读”与 description 行，关注点改为文本，宽屏两列网格；供应商卡去重复协议/ID 标签与凭据状态括号小字；模型去掉未开放“设为默认”按钮与重复说明；三类表单输入时即时清除校验错误。
- **全局**：侧栏删除重复“活动运行子项”、底部两行合并一行；去掉顶栏装饰性 tag（“序流 · SE Workflow / 仅本机配置”）；toast 限宽、不拦截点击并避开底部状态条（窄屏抬到待办 Dock 操作栏上方，避免覆盖提交/批准按钮）；最小字号 12px（React Flow 署名按 12px 处理）；待办 Dock 表单操作栏吸底；输入控件加 `scroll-margin-bottom`/`scroll-padding` 使聚焦时不被吸底栏遮挡。

## 四　发现并修复的问题

以下按最终实现描述，逐项给出永久回归落点；仅由本地临时审计/独立探针核对而尚未沉淀为永久断言的项目在条目或 §六 中注明，不写成“已有永久回归”。问题来自浏览器审计、独立验证探针、临时审计脚本与人工复核（审计报告保存在本地未提交的 `.agent/`，不随仓库交付，此处不做链接）。

### P0（阻断/整页不可用/关键交互失效）

1. **≤1050px 或收起侧栏时整页空白**：`.main` 缺少 `grid-column: 2`，侧栏变抽屉或 `--left: 0` 后主区域落到 0px 第一列。修复：`.main { grid-column: 2 }`；回归：`layout.spec.ts` 断言 1040 主区域 1040 宽、收起后 1440 宽。
2. **画布节点点击无效**：React Flow 在 `nodesDraggable/elementsSelectable=false` 且无 `onNodeClick` 时给节点容器内联 `pointer-events:none`，点击落到画布背景。修复：`.flow-node { pointer-events: all }`；回归：`layout.spec.ts` 点击画布节点自动进详情、`main-flow.spec.ts` 节点选择与工具折叠、`accessibility.spec.ts` 待办/审批键盘路径。
3. **窄屏顶栏控件被挤出视口**：≤~540px 时“详情/流程”按钮右越界、标题被压成 0，点击后整页横向滚动。修复：`RunTopBar` 操作组 `.topbar-actions`，≤760 顶栏换行、操作组右对齐，≤480 收紧间距；回归：顶栏 360～1440 共 16 档宽度 × 5 个页面扫描。
4. **历史时间线默认最新视图定位不到当前事件，≤1050 时间线几乎不可见**：首批只取 #1～#50，目标事件不在窗口即显示“未定位到当前事件”；≤1050 时时间线列表被筛选头挤到 25px/12px。修复：前端以目标序号（`atSeq` 或最新 `asOfSeq`）为锚点回看 40 个序号作为首批窗口；契约与 `packages/history` 新增 `beforeSeq` 向前分页与 `hasMoreBefore/nextBeforeSeq`，提供“加载更早事件”；时间线 ≤1270 上置并提高高度、列表 `min-height` 保证可浏览；目标事件自动滚入可视区；回归：`packages/history/tests/history.spec.ts`、`apps/web/tests/history-fixes.spec.tsx`、`tests/e2e/browser/history.spec.ts`、`layout.spec.ts` 历史列表高度断言。
5. **侧栏切换在跨断点 resize 后语义错乱**：`SidebarToggle` 只在渲染时读 `window.innerWidth`，从 1440 缩到 1040 后仍按桌面语义切换。修复：订阅 `matchMedia('(max-width:1050px)')`；回归：`layout.spec.ts` 侧栏/抽屉用例、`accessibility.spec.ts` 抽屉焦点用例。

### P1（明显错位/遮挡/文档要求，以及功能/安全审计补充）

1. **反馈后新批次不滚回顶部**：Dock 保留旧滚动位置，新方案开头/批次标题在可视区外。修复：`InteractionDock` 在打开表单/版本变化时 `scrollTop=0`；回归：`main-flow.spec.ts` 变体用例在 1440×620 可滚动视口下先滚到底，再断言提交后 `scrollTop=0`、批次标题在视口内。
2. **长命令审批操作按钮在 390 首屏外**：审批卡操作区被长命令/元信息推到折叠以下。修复：`.approval-card.actionable .approval-actions` 吸底，并加 `scroll-padding` 让输入聚焦时滚到操作栏上方；回归：`approval-lifecycle.spec.ts` 新增 390 窄屏 26 行长命令用例，断言三个操作按钮在视口内、布局审计为空并批准交付；`layout.spec.ts` 仍有待批态五档审计。
3. **≤480 顶栏只靠图标+颜色**：待办数量、审批模式、暂停/取消文字被隐藏。修复：保留“待办 1”“逐条审批/本次全部批准”“暂停/恢复”“取消”等文字标签，仅收紧 padding/gap；回归：`accessibility.spec.ts` 390 顶栏文字与不溢出断言、顶栏多宽度扫描。
4. **审查/裁决/方案按钮被长表单埋没**：待办 Dock `.form-actions` 吸底，输入控件加 `scroll-margin-bottom`；回归：`review-decision.spec.ts` 在 1440 与 390 对裁决/审查表单做布局审计并断言操作按钮在视口内。
5. **审查/裁决表单在窄屏溢出/错位**：方案卡、审查卡在 390 自适应；回归：`review-decision.spec.ts` 在 390 做裁决表单、审查表单与忽略确认弹窗审计（含提交后 toast 仍显示期间的时序审计）；方案卡在五档视口循环中审计。
6. **历史详情宽屏阅读列过窄**：三栏下详情列在 1280/1440 仅 419/507px。修复：三栏比例调整（时间线 260px、画布/详情 40/60；≥1700 为 300px/42/58）；≤1270 时间线上置；回归：`layout.spec.ts` 断言 ≥1280 时间线列宽 260px 且详情列宽于画布列、1040 时时间线在画布/详情上方，并保留历史列表/详情审计；`history.spec.ts` 覆盖 390 时间线可见与自动切详情。
7. **历史列表窄屏右列挤压**：≤760 状态/阶段/耗时移到标题下方一行，标题占满宽；回归：`layout.spec.ts` 在 760/390 断言 `.hitem-side` 顶部不低于 `.hitem-main` 底部且标题区占主要宽度。
8. **时间线“默认最新窗口 + 筛选假空”**（功能审计 P1-1）：默认最新窗口只取目标序号回看 40 条，筛选（如“审批”）在窗口内无命中时误报“没有符合筛选的事件”。修复：有筛选条件时从最早事件开始检索（不带初始 `afterSeq`，按 `hasMore`/`nextAfterSeq` 继续），无筛选才用目标回看窗口；`history.spec.ts` 增加按“审批”筛选断言，`apps/web/tests/history-fixes.spec.tsx` 覆盖查询参数；回归：`history.spec.ts`。
9. **暂停中开启“本次全部批准”恢复后仍待逐条审批**（功能审计 P1-2）：恢复时若策略仍为 `allow_all`，应自动放行暂停期间退回待审的 Shell 审批并执行；修复：`resumeRun` 按策略自动批准、重新入队并执行，失效审批标 `stale` 并回传错误；新增 `approval-lifecycle.spec.ts` 第 5 条用例断言“暂停中不执行 → 恢复后自动放行并交付、审批不重复”。
10. **快照 `approvals` 重复 `approvalId`**（功能审计 P1-3）：暂停中开启/关闭全部批准会重发 `approval.requested`，投影按事件追加导致同一审批重复。修复：`packages/history/src/project.ts` 的 `approvalOrder` 按 `approvalId` 去重，重复 `requested` 覆盖视图但不重复登记；新增 `packages/history/tests/history.spec.ts` 单测。
11. **凭据明文引用**（功能审计 P1-4）：供应商 `credentialRef` 原先接受任意字符串，可能把明文密钥写入数据库/界面。修复：`credentialRefSchema` 仅接受 `env:[A-Za-z_][A-Za-z0-9_]*`（创建/更新均校验，非法返回 422），前端表单同样校验并即时提示；服务端 provider 视图对历史非 `env:` 引用隐藏明文（`（已隐藏：仅支持 env: 引用）`）；`settings.spec.ts` 增加 UI 拒绝与直连 API 拒绝断言。
12. **方案待确认期间正文仍重复显示**（独立验证 P1-1）：HEAD 的过滤条件写 `message.role === 'assistant'`，但公开消息的 `role` 是 Agent 角色（如 `host`）、`kind` 为 `analysis`，过滤永不命中，导致提示与完整正文并存、待办卡片再显示一次；原 `main-flow.spec.ts` 只断言卡片正文不含标题。修复：`ConversationTab.tsx` 改为隐藏“非用户、非发言（`speech`）”的公开分析消息，用户消息与发言保留；回归：`discussion.spec.tsx` 覆盖 `role:'host', kind:'analysis'` 草稿隐藏、`speech` 仍显示、确认后恢复；`main-flow.spec.ts` 断言待确认时公开对话含“提交方案”但不含方案正文，确认后恢复完整正文并隐藏提示。
13. **390 窄屏提交裁决后的 toast 遮挡审查操作按钮**（独立验证 P1-2）：`#toast` 固定在底部且无 `pointer-events:none`，在 390 下覆盖“全部忽略并继续/提交并返回群聊复议”约 2.8 秒，点击会被吞掉。修复：`#toast` 不拦截点击；≤760 时抬高到待办 Dock 操作栏上方；回归：`review-decision.spec.ts` 在 390 提交裁决后先断言 toast 仍显示，再审计审查表单并要求无 `control-covered` 等问题、操作按钮在视口内。
14. **390 切换详情时隐藏画布触发 React Flow SVG NaN 控制台错误**（独立验证回归中发现）：窄屏详情态画布以 `display:none` 隐藏但 React Flow 仍测量出 0 尺寸，控制台持续报 `<pattern>`/`<circle>` 属性 `NaN`。修复：`RunPage` 在 ≤760 详情态卸载 `FlowCanvas`（切回流程时重新挂载并定位当前节点）；回归：`review-decision.spec.ts` 的 390 切换与控制台错误断言、`layout.spec.ts` 窄屏切换/缩放用例。

### P2（细节/一致性/可访问性/噪声）

- **弹窗**：焦点陷阱 + 初始焦点优先输入控件/操作按钮 + Esc 关闭后焦点归还触发控件；修复 `onClose` 每次渲染重建监听导致输入时焦点被抢回的隐患。
- **抽屉**：打开聚焦侧栏、Tab 循环、Esc 关闭并归还焦点、点击当前导航项也关闭。
- **历史时间线**：点击事件（含 `atSeq` 深链）在窄屏自动切详情，与“选中节点自动回详情”一致；目标事件滚入可视区；旧批次/忽略项回看保留。
- **目录浏览错误态**：保留“关闭浏览”入口（本地临时审计核对，未沉淀为永久用例）。
- **表单校验**：设置三类表单与新建运行表单在输入时即时清除校验错误。
- **空分区/噪声**：无问题审查不再渲染“勾选问题/补充问题/忽略项：无”；审批标签无记录时不渲染空分区；交付页无忽略项时不渲染“用户忽略项汇总 0 项/无用户忽略项”；时间线隐藏原始 `kind`。
- **时间线内容过滤**：默认隐藏零值 `usage.updated` 与流式增量 `message.delta`（显式按 `kind` 查询仍可读），避免刷屏；历史回放语义不变。
- **文案与本地化**：等待原因由内部 `clarification` 等改为中文（“等待用户处理：需求澄清/方案选择/议题裁决/需求审查/代码审查”）；状态/停止原因文案本地化；成功交付运行页不再显示黄色“运行结束原因”横幅；暂停横幅去掉冗长固定后缀。
- **审批卡**：去掉重复 Agent 行与请求时间；发起者显示姓名/ID 不重复；说明压缩；元信息列最小宽 260px（1440 按 2×2 排布，避免“超时 120 秒”孤立成第二行；窄屏自动单列）。
- **交付/命令/审查**：去掉开发字段名与实现说明（如 `selectedIssueIds/additions/ignoredIssueIds` → “勾选问题/补充问题/忽略项”；`argumentsSummary/resultPreview/error/seq` → “参数摘要/结果摘要/错误/事件序号”）；验证结论不重复“未执行测试”；产物版本不重复 `vN`；审查元信息去重受审版本/对象版本；交付命令记录元信息合并为一行。
- **角色模板/设置**：去掉模板原始 ID、重复“内置只读”与 description 行；关注点改为文本；宽屏两列网格；提示词摘要增加触控高度；`issue-check` 18px。
- **角色模型覆盖**（功能审计 P2-2）：设置-角色模板表单新增“模型覆盖（可选）”的供应商/模型/思考强度选择，保存后卡片显示 `模型：provider/model · 思考强度 ...`；清空供应商即清除覆盖（`PATCH /roles/:id` 传 `modelRef: null` 或保存时省略）；`settings.spec.ts` 覆盖保存、展示与清空。
- **被拒/失效审批进入命令记录与交付兜底**（功能审计 P2-3）：`commandsFromApprovals` 允许无 `commandId` 的 `denied`/`stale` 审批生成“审批被拒绝/已过期，命令未执行”记录（`consumed` 仍须真实 `commandId`）；拒绝场景的交付页与命令记录保留未执行证据；`apps/web/tests/commands.spec.tsx`、`approval-lifecycle.spec.ts` 覆盖。
- **凭据明文断言加强**（独立验证 P2-3）：`settings.spec.ts` 在输入 `sk-live-…` 被拒绝后，再次断言页面与 `/api/v1/providers` 响应均不含该明文，并保留页面无 `sk-` 明文的正则断言。
- **历史列表提示与默认标签**（功能审计 P2-4/P2-5）：列表提示改为“默认跟随活动运行的工作区；无活动运行时为全部。同名记录看短 ID 与开始时间。”；详情默认按选中节点选标签（交付节点且有交付→“交付”，其余→“对话”），用户手动切换后不再自动切。
- **暂停中表单与图例**（功能审计 P2-6/P2-7）：图例补充“已中断”；暂停中保留表单输入但提交按钮禁用（服务端仍返回 409，直连 API 断言），避免提交后才看到失败。
- **路由切换与思考强度**（功能审计 P2-8/P2-10）：`shell.tsx` 监听 `pathname` 清空 toast，避免跨页残留；思考强度统一中文展示（低/中/高，缺省“默认”），运行状态条、角色卡与模型卡一致，接口与配置仍使用 `low/medium/high`。
- **错误态与空态**：历史列表/详情空态与错误态保留明确返回入口；未知 runId 仍产生浏览器默认 404 console（测试按路径白名单）；非法绑定路径的 404 同理。

## 五　验证结果与证据

2026-12-24 本机复跑（最终数字以 lead 复跑记录为准；文档数字与本表保持一致）：

| 检查 | 结果 |
|---|---|
| `pnpm run test` | **60 文件 / 522 用例全部通过**：`packages` 28 文件 / 412 用例、`apps/web` 20 文件 / 66 用例、`tests/integration` 10 文件 / 41 用例、`tests/recovery` 1 文件 / 2 用例、`tests/e2e` 1 文件 / 1 用例（`smoke.spec.ts`） |
| `pnpm run test:browser` | **8 文件 / 25 条用例通过**（`layout` 9、`main-flow` 2、`home-git` 1、`approval-lifecycle` 6、`review-decision` 1、`history` 3、`settings` 1、`accessibility` 2；Chromium headless；`build:web` 后运行；1 worker） |
| `pnpm run verify` | 通过：`typecheck`（host + client + browser）0 错误、边界检查 156 文件 0 错误、Vite + tsup 构建成功、Vitest 522 用例通过、`docs:check` 8/8 PASS、`verify-notes` 通过（6 篇 implemented 笔记） |
| `tsx scripts/docs-generate.ts --check` | 生成目录一致（4 个生成文件；本轮未改事件/工具/持久化结构） |
| `tsx scripts/docs-check.ts` | 8 项检查全部 PASS（含新增页面索引覆盖、R/T/A 追踪、README 测试路径） |
| `tsx scripts/check-links.ts` | 90 个活动文档、611 个相对链接、0 错误（含 `AGENTS.md`、`.agents/notes/**` 与 `.agents/skills/**` 的 Markdown；行内代码/代码块中的示例链接不检查） |
| `npx vitest run tests/integration/docs-ci.spec.ts` | 9 个用例通过（A30 文档夹具与边界夹具；夹具只写 `os.tmpdir()`，不改真实仓库） |
| 布局审计 | 1440/1280/1040/760/390 五档 × 12 个状态（≤760 另加画布态，共 13 个）无文档横向溢出、交互控件横向越界/裁切/遮挡/重叠、非可滚动容器文本横向裁切与 `<12px` 字号；顶栏 360～1440 共 16 档 × 5 页面无溢出；历史时间线列表高度 >110px（`layout.spec.ts`）且 390 下 >120px（`history.spec.ts`）；≥1280 历史时间线 260px + 画布/详情 40/60、详情列宽于画布列；≤760 历史列表状态行下移；画布 390↔1440 缩放后当前节点仍在视口内；390 裁决/审查表单与弹窗审计、toast 显示期间审计、390 长命令审批操作区审计无阻塞问题 |
| `legacy/run_tests.py --quick` | 732 条通过（仅旧归档回归参照） |

证据索引：`tests/e2e/browser/*.spec.ts`（8 个永久 spec，覆盖表见 §2.1；新增/更新回归包括暂停中开启全部批准恢复自动放行、凭据明文拒绝、角色模型覆盖、历史事件族筛选、被拒审批命令记录、方案正文去重、390 toast/表单/弹窗/长命令、Dock 滚回顶部、历史列宽与窄屏排布）；`packages/history/tests/history.spec.ts` 的时间线分页用例（`beforeSeq`/`hasMoreBefore`/`nextBeforeSeq`/排除规则）与审批投影去重；`apps/web/tests/history-fixes.spec.tsx`（默认最新窗口、`atSeq` 步进、加载更早事件、筛选检索）；`apps/web/tests/discussion.spec.tsx`（方案草稿隐藏/发言保留/确认后恢复）；`tests/integration/docs-ci.spec.ts`（文档门禁夹具，含 `AGENTS.md`/活跃笔记/技能断链、归档豁免、Agent Notes 反例、归档封印与关键文件守卫）。

## 六　已知缺口与未自动化项

- **真实模型付费请求**：自动化全部使用 `FakeLlmAdapter`；`POST /providers/:id/check` 与正式运行按用户配置发起真实请求并可能计费。
- **真实浏览器目测与截图敏感检查**：Chromium 自动化已覆盖主要布局/交互路径，但真实浏览器人工目测、截图中的敏感信息人工检查仍为发布前人工项（`docs:check` 不检查）。
- **布局审计规则边界**：`audit.ts` 不检查控件对齐/错位、交互控件纵向越出视口（纵向被裁切仍报 `control-clipped`）、非交互元素重叠、纵向文本裁切/`line-clamp`/子元素文本裁切；主色/语义色一致、状态标签全量图标检查、弹窗居中/内容可滚动为人工或未自动化项；`small-target` 仅为提示级。
- **浏览器 E2E 产物隔离**：`SEW_E2E_OUTPUT_DIR`/`SEW_E2E_REPORT` 只隔离 `test-results` 与报告，截图为各 spec 硬编码的 `.agent/e2e-artifacts/<spec>/`；并行运行浏览器套件时需串行或使用独立工作区。
- **历史检查点折叠**：`history_checkpoints` 仅用于定位/诊断，回放仍从事件流重放。
- **`read_image` 像素**：仅返回元数据（路径/大小/MIME），不向模型传输像素。
- **任务 revision 图展开、阶段 group node**：尚未实现，列为前端展示缺口。
- **`scheduler.replyReminderSec`**：仅随运行冻结，未实现超时提醒。
- **设置“偏好”页签与 `ui.autoFollow`**（功能审计 P2-1 剩余）：当前没有“偏好”页签，`ui.autoFollow` 未读取；`history.pageSize`/`timelinePageSize` 也未从设置动态读取。前端时间线首批窗口固定回看 40 个序号、每页 50 条，列表每页 20 条。
- **验收矩阵逐条缺口**：A03（0/4 方案与选旧版批次）、A06（`maxRounds=1` 首轮裁决）、A09（无效任务图工具通道）、A10（重启后未读信件）、A12（汇总节点工具轨迹）、A14（任意目标路径发布）、A16（granted 未启动审批重启回退）、A23（`versioned` 分支）等仍缺独立自动化断言；A19/A20 的真实浏览器路径已由本轮 Chromium E2E 覆盖主要场景，但断网重连、鼠标/触屏与人工目测仍以接口/单测与人工为准。
- **目录浏览面板与错误态**：仅在本地临时审计脚本中核对，未沉淀为永久浏览器用例；永久套件覆盖绑定/校验/初始化审批/解绑/弹窗/抽屉。
- **关闭全部批准与失败细节**：关闭全部批准后“未启动的自动批准退回待审、已启动的自动批准命令停止”仅由 `tests/integration/runtime-guards.spec.ts` 覆盖，浏览器 UI 未独立覆盖；拒绝/失效审批命令记录等 P2 的其余细节以验收页与对应测试为准。
- **设计原文与示例任务命名**：`docs/frontend.md` 与 `workflow-ui.html` 仍保留设计稿的 `T1/T2/T3` 示例命名，`examples/`（`task-plan.md` 等）与运行时任务统一使用 `T-01`～`T-04`；两者属设计材料与示例/运行时的口径差异，本轮未改设计原文，阅读时以示例与运行时产物为准。
- **浏览器 E2E 与 CI**：`browser-e2e` 为独立 job（Node 24，需下载 Chromium 与系统依赖）；无浏览器缓存时首次安装耗时较长。`pnpm verify` 本身不含浏览器 E2E。

## 七　相关文档

[验收矩阵与故障演练](acceptance.md) · [仓库目录与包边界](repository.md) · [文档系统与维护规则](documentation.md) · [接口与分页](../reference/api.md) · [运行历史与只读回放](../subsystems/history.md) · [查看历史](../user/history.md) · [前端交互与视觉规范](../frontend.md) · [Web 应用入口](../../apps/web/README.md) · [1.0.0 发布快照](../releases/1.0.0.md)
