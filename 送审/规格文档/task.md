# task.md · 任务清单

- 图版本：v8
- 需求版本：requirements-v5
- 设计版本：design-v1
- 更新时间：2026-12-26T19:57:59.345Z

## 任务分工

| ID | 目标与负责人 | 依赖 | 写入范围 | 依据及交接 |
|---|---|---|---|---|
| T-01 | **T-01** T-01 交付骨架、依赖锁定与数据层基础（worker-core） | 无 | `图书馆管理系统/package.json`、`图书馆管理系统/package-lock.json`、`图书馆管理系统/tsconfig.json`、`图书馆管理系统/vite.config.ts`、`图书馆管理系统/.gitignore`、`图书馆管理系统/src/server/config.ts`、`图书馆管理系统/src/server/app.ts`、`图书馆管理系统/src/server/index.ts`、`图书馆管理系统/src/server/routes/index.ts`、`图书馆管理系统/src/server/db/schema.sql`、`图书馆管理系统/src/server/db/connection.ts`、`图书馆管理系统/src/server/db/seed.ts`、`图书馆管理系统/src/server/domain/clock.ts`、`图书馆管理系统/src/server/domain/date.ts` | REQ-32、REQ-33、NFR-01、NFR-02、NFR-06、NFR-14、NFR-16、NFR-19、DEC-03、DEC-05、DEC-09、DEC-10、DES-10、DES-11、DES-12、DES-13、DES-61、DES-62、DES-63、DES-64、DES-84、DES-96；交出：① 表与列名清单（供各模块 repo 直接引用）；② clock.ts（now()/today()）与 date.ts（addDays/diffDays）导出签名；③ 环境变量与启动命令说明；④ routes/index.ts 为占位，由 T-10 覆盖为完整装配。依赖锁：package-lock.json 若环境无法联网生成，在 handoff 与 README 如实记为遗留，不伪造锁文件。 |
| T-02 | **T-02** T-02 原因码、提示模板与领域纯函数（worker-core） | T-01 | `图书馆管理系统/src/server/messages.ts`、`图书馆管理系统/src/server/errors.ts`、`图书馆管理系统/src/server/domain/freeze.ts`、`图书馆管理系统/src/server/domain/rules.ts`、`图书馆管理系统/src/server/domain/states.ts`、`图书馆管理系统/src/server/domain/order.ts`、`图书馆管理系统/tests/unit/messages.test.ts`、`图书馆管理系统/tests/unit/date.test.ts`、`图书馆管理系统/tests/unit/rules.test.ts`、`图书馆管理系统/tests/unit/states.test.ts`、`图书馆管理系统/tests/unit/order.test.ts` | REQ-13、REQ-15、REQ-16、REQ-17、REQ-20、REQ-22、REQ-26、REQ-27、NFR-09、NFR-12、NFR-14、NFR-15、DEC-04、DEC-09、DEC-11、DES-03、DES-32、DES-34、DES-35、DES-36、DES-48、DES-97；交出 messages.render(code, branch, params) 与 AppError 构造签名、freeze/order/states/rules 导出清单；后续各模块 service 只允许调用这些导出，不得另写码名与文案。 |
| T-03 | **T-03** T-03 认证、会话、访问控制与读者账号管理（worker-api） | T-01、T-02 | `图书馆管理系统/src/server/guards/session.ts`、`图书馆管理系统/src/server/guards/rbac.ts`、`图书馆管理系统/src/server/guards/mustChangePwd.ts`、`图书馆管理系统/src/server/services/auth.ts`、`图书馆管理系统/src/server/repo/auth.ts`、`图书馆管理系统/src/server/routes/auth.ts`、`图书馆管理系统/src/server/routes/admin/readers.ts`、`图书馆管理系统/src/server/scripts/reset-admin-password.ts`、`图书馆管理系统/tests/api/auth.api.test.ts` | REQ-01、REQ-02、REQ-03、REQ-04、REQ-05、REQ-06、REQ-11、REQ-12、REQ-33、NFR-07、NFR-08、NFR-16、NFR-18、NFR-19、AC-02、AC-03、AC-04、AC-05、AC-06、AC-07、AC-08、DEC-03、DEC-05、DEC-09、DES-21、DES-31、DES-41、DES-78、DES-80、DES-81、DES-84、DES-13、DES-48；交出 guards 导出（requireSession/requireAdmin/requireReader/requirePwdChanged）与 auth service 抛错契约；停用读者的队列顺延约定调用 services/reservation.ts 的 advanceQueue(tx, biblioId, releasedCopyId, readyDate)，该导出由 T-07 交付：若调用时尚未存在，在 routes/admin/readers.ts 留明确待接入点并在 handoff 写明，由 T-07 补齐该单点调用。 |
| T-04 | **T-04** T-04 馆藏、分类与检索模块（worker-core） | T-01、T-02、T-03 | `图书馆管理系统/src/server/services/catalog.ts`、`图书馆管理系统/src/server/repo/catalog.ts`、`图书馆管理系统/src/server/routes/books.ts`、`图书馆管理系统/src/server/routes/admin/catalog.ts`、`图书馆管理系统/tests/api/catalog.api.test.ts` | REQ-06、REQ-07、REQ-08、REQ-09、REQ-10、NFR-06、NFR-13、NFR-15、DEC-06、DEC-09、DES-33、DES-42、DES-62、DES-79、DES-82；交出可借副本统计函数（供借出/预约复用）、副本条件写 repo 方法（markCopyBorrowed/markCopyStatus）与分类校验；匿名白名单只含 GET /api/books 与 GET /api/books/:id。 |
| T-05 | **T-05** T-05 规则参数与全局罚款单价配置（worker-core） | T-04 | `图书馆管理系统/src/server/services/rule.ts`、`图书馆管理系统/src/server/repo/rule.ts`、`图书馆管理系统/src/server/routes/admin/rule-params.ts`、`图书馆管理系统/tests/api/rule.api.test.ts` | REQ-13、REQ-14、NFR-09、NFR-15、DEC-06、DES-32、DES-46、DES-61、DES-82；导出 ruleParam(readerType)、sysConfig()、countOpenLoans(readerId) 及 existsOverdueLoan/existsUnpaidFine/existsUnhandledDamage 等冻结与上限查询，供 T-06/T-07/T-08 复用；不得在代码中写死默认值。 |
| T-06 | **T-06** T-06 借阅模块：借出、还书结案、续借与借阅查询（worker-api） | T-05 | `图书馆管理系统/src/server/services/loan.ts`、`图书馆管理系统/src/server/repo/loan.ts`、`图书馆管理系统/src/server/routes/admin/loans.ts`、`图书馆管理系统/src/server/routes/reader/loans.ts`、`图书馆管理系统/tests/api/loan.api.test.ts` | REQ-14、REQ-15、REQ-16、REQ-17、REQ-18、REQ-19、REQ-26、NFR-04、NFR-05、NFR-13、NFR-14、DEC-01、DEC-02、DEC-06、DES-34、DES-43、DES-13、DES-71、DES-72、DES-73、DES-79；导出 createLoanInTx(tx, reader, copy, rule, loanDate) 供 T-07 取书复用；还书后的队列推进约定调用 services/reservation.ts 的 advanceQueue(tx, biblioId, releasedCopyId, today)（无排队预约则副本回在馆）；该导出由 T-07 交付，本任务按此签名写调用点，若尚未存在则留待接入点并在 handoff 写明。 |
| T-07 | **T-07** T-07 预约模块：下单、排队、到书锁定、取书、取消与到期失效（worker-api） | T-06 | `图书馆管理系统/src/server/services/reservation.ts`、`图书馆管理系统/src/server/repo/reservation.ts`、`图书馆管理系统/src/server/routes/admin/reservations.ts`、`图书馆管理系统/src/server/routes/reader/reservations.ts`、`图书馆管理系统/src/server/routes/admin/pickups.ts`、`图书馆管理系统/tests/api/reservation.api.test.ts` | REQ-20、REQ-21、REQ-22、REQ-23、REQ-26、REQ-28、NFR-04、NFR-05、NFR-14、NFR-19、DEC-02、DEC-06、DEC-07、DEC-09、DEC-11、DES-35、DES-44、DES-47、DES-74、DES-75、DES-76、DES-79；导出 advanceQueue(tx,biblioId,releasedCopyId,readyDate) 与通知写入调用约定；落地后回查 T-03 停用读者与 T-06 还书两处调用点并补齐（仅限该两文件的单点调用，改动须在 handoff 说明）；通知类型只允许 预约到书/到书副本变更/预约失效。 |
| T-08 | **T-08** T-08 罚款核销、损坏丢失登记、站内通知与每日定时任务（worker-api） | T-07 | `图书馆管理系统/src/server/services/fine.ts`、`图书馆管理系统/src/server/services/notify.ts`、`图书馆管理系统/src/server/repo/fine.ts`、`图书馆管理系统/src/server/repo/notify.ts`、`图书馆管理系统/src/server/routes/admin/fines.ts`、`图书馆管理系统/src/server/routes/reader/fines.ts`、`图书馆管理系统/src/server/routes/admin/damage-lost.ts`、`图书馆管理系统/src/server/routes/reader/notifications.ts`、`图书馆管理系统/src/server/db/cron.ts`、`图书馆管理系统/tests/api/fine.api.test.ts`、`图书馆管理系统/tests/api/damage-lost.api.test.ts`、`图书馆管理系统/tests/api/notify.api.test.ts` | REQ-24、REQ-25、REQ-27、REQ-28、NFR-04、NFR-06、NFR-10、NFR-13、DEC-01、DEC-06、DEC-07、DEC-11、DES-36、DES-37、DES-45、DES-47、DES-63、DES-76、DES-77、DES-79；导出 insertNotification(tx,...)、runExpirySweep()（供定时器与测试直接调用，返回扫描/成功/失败条数）与丢失/找回处置摘要类型；接口字段已与 A-5/A-7 锁定，确需改名先回信编排器；运行日志不含明文口令与会话令牌，读者标识脱敏。 |
| T-09 | **T-09** T-09 三张固定口径统计报表（worker-core） | T-05 | `图书馆管理系统/src/server/services/report.ts`、`图书馆管理系统/src/server/repo/report.ts`、`图书馆管理系统/src/server/routes/admin/reports.ts`、`图书馆管理系统/tests/api/report.api.test.ts` | REQ-29、REQ-30、REQ-31、NFR-03、NFR-13、DEC-08、DEC-11、DES-37、DES-46、DES-62、DES-85；报表用单条聚合 SQL，Top 10 在 SQL 内排序取前 10；脱敏函数集中一处导出（格式恒为 **** 加后 4 位），供日志脱敏复用；字段名已与 A-9 锁定，如需改名先回信编排器。 |
| T-10 | **T-10** T-10 路由装配、启动集成、README 与冒烟脚本（worker-api） | T-03、T-04、T-05、T-06、T-07、T-08、T-09 | `图书馆管理系统/src/server/routes/index.ts`、`图书馆管理系统/README.md`、`图书馆管理系统/tests/smoke/smoke.mjs` | REQ-32、REQ-33、NFR-01、NFR-02、NFR-10、NFR-11、NFR-16、NFR-17、NFR-19、AC-01、AC-03、AC-39、DES-12、DES-20、DES-21、DES-40、DES-63、DES-83、DES-84、DES-86、DES-96；交出可按一条命令启动的最终交付物与 README；如实记录实际执行的检查命令与结果，以及未通过或未运行项的原因（如无网络导致 package-lock.json 未生成、本机 better-sqlite3 原生绑定不可用而走 node:sqlite 回退）；列出已注入的 hooks、已注册路由总数与前后端契约核对结论。 |
| T-11 | **T-11** T-11 前端 SPA 骨架、路由与公共组件（worker-web） | T-01 | `图书馆管理系统/src/web/index.html`、`图书馆管理系统/src/web/main.tsx`、`图书馆管理系统/src/web/App.tsx`、`图书馆管理系统/src/web/router.tsx`、`图书馆管理系统/src/web/api/client.ts`、`图书馆管理系统/src/web/components`、`图书馆管理系统/src/web/styles` | REQ-33、REQ-06、NFR-11、NFR-12、NFR-13、NFR-18、AC-08、AC-39、DEC-09、DEC-10、DES-20、DES-21、DES-22、DES-40、DES-86；交出路由常量、api client 方法签名与公共组件导出；页面任务 T-12/T-13 只写 pages/admin 与 pages/reader，不改本任务文件；如需新增公共组件在 handoff 提出或放入各自页面目录。index.html 由本任务创建（zh-CN、#root、module 载入 ./main.tsx），供 build:web 生效。router.tsx 以 import.meta.glob 懒加载 src/web/pages/admin/*.tsx 与 src/web/pages/reader/*.tsx，按文件名前缀 A1..A9 / R1..R6 匹配页面编号，约定页面默认导出 ComponentType<PageProps>；缺页显示占位页（已同步 T-12/T-13）。 |
| T-12 | **T-12** T-12 管理员端 9 个页面（A-1～A-9）（worker-web） | T-11 | `图书馆管理系统/src/web/pages/admin` | REQ-33、REQ-15、REQ-16、REQ-17、REQ-22、REQ-25、REQ-27、REQ-29、REQ-30、REQ-31、NFR-12、NFR-18、AC-02、AC-39、DEC-08、DES-20、DES-22、DES-41、DES-42、DES-43、DES-44、DES-45、DES-46、DES-48；页面只调用 api client，不写业务判定；失败以服务端 message 原样展示且表单保持可点；借阅记录展示派生逾期天数、金额展示为元两位小数。页面文件须落在 src/web/pages/admin/ 且文件名以页面编号开头（A1..A9，如 A1Login.tsx、A2Books.tsx … A9Reports.tsx），默认导出 ComponentType<PageProps>，由 T-11 的 router.tsx 通过 import.meta.glob 按文件名前缀自动接入路由；不得改 T-11 文件。 |
| T-13 | **T-13** T-13 读者端 6 个页面（R-1～R-6）（worker-web） | T-12 | `图书馆管理系统/src/web/pages/reader`、`图书馆管理系统/src/web/pages/admin/adminShared.ts` | REQ-33、REQ-05、REQ-10、REQ-17、REQ-18、REQ-20、REQ-23、REQ-28、NFR-12、NFR-18、AC-06、AC-34、AC-39、DEC-09、DES-20、DES-21、DES-22、DES-41、DES-44、DES-45；读者端不出现任何管理端入口；只读展示服务端返回的数据（证件号已脱敏）；失败按服务端 message 展示且按钮保持可点。页面文件须落在 src/web/pages/reader/ 且文件名以页面编号开头（R1..R6，如 R1Login.tsx、R2Books.tsx … R6Password.tsx），默认导出 ComponentType<PageProps>，由 T-11 的 router.tsx 通过 import.meta.glob 按文件名前缀自动接入路由；不得改 T-11 文件。另需做一处契约修正（写入范围已授予 pages/admin/adminShared.ts）：把 LOAN_CLOSE_TYPES 改为 ['在借','已归还','丢失结案','逾期']（与后端 LOAN_LIST_STATUSES 一致，原值 '丢失' 会被后端 E_VALIDATION 拒绝），A-5 台账状态筛选即随之正确；改完重跑 npx tsc 校验。 |
| T-14 | **T-14** T-14 并发、时钟注入与定时任务集成测试（worker-api） | T-10 | `图书馆管理系统/tests/api/concurrency.api.test.ts`、`图书馆管理系统/tests/api/clock.api.test.ts`、`图书馆管理系统/tests/api/cron.api.test.ts` | NFR-04、NFR-05、NFR-10、NFR-19、AC-04、AC-05、AC-06、AC-28、AC-29、AC-38、DEC-01、DEC-02、DEC-04、DEC-09、DES-13、DES-64、DES-76、DES-79、DES-86；输出实际运行的检查命令与结果（通过/失败/未运行及原因）；失败用例写清复现步骤，不通过删除断言或放宽断言让测试变绿。 |

## 依赖图

- T-01：无前置（可与其他无冲突任务并行）
- T-02 ← T-01
- T-03 ← T-01、T-02
- T-04 ← T-01、T-02、T-03
- T-05 ← T-04
- T-06 ← T-05
- T-07 ← T-06
- T-08 ← T-07
- T-09 ← T-05
- T-10 ← T-03、T-04、T-05、T-06、T-07、T-08、T-09
- T-11 ← T-01
- T-12 ← T-11
- T-13 ← T-12
- T-14 ← T-10

## 并行与顺序说明

- 无依赖且写入范围不冲突的任务可并行；默认并发上限受运行配置约束。
- 可并行参考：T-02、T-12
- 读写范围相交（共享写范围、写读相交，或未声明写范围按独占）的任务会排队；范围冲突由编排器通过新版任务协调。

## 范围与交接

### T-01 T-01 交付骨架、依赖锁定与数据层基础

- 目标：在 图书馆管理系统/ 下建立单仓库工程骨架与数据层：package.json（engines node 20.x；scripts 含 build/start/typecheck/test/reset-admin-password）、tsconfig、vite.config.ts、.gitignore；config.ts 读取 PORT/HOST/DB_PATH/TZ/LIB_FIXED_NOW（默认 127.0.0.1:8080、data/library.db）；db/schema.sql 落 DES-61 全部表与 DES-62 全部唯一约束、部分唯一索引、CHECK、NOT NULL；db/connection.ts 提供 WAL、foreign_keys=ON 与 BEGIN IMMEDIATE 事务助手；db/seed.ts 只写初始数据（1 个管理员 admin 且 must_change_pwd=1、3 条读者类型规则参数、fine_unit_fen=10、基础分类），不写示例书目/副本/读者，初始化整体原子；domain/clock.ts 为唯一时间来源（LIB_FIXED_NOW 可注入）、domain/date.ts 为自然日 +N 日期算术；app.ts/index.ts 完成静态托管、统一错误兜底与启动打印（访问地址与一次性初始口令仅打印一次且不落日志）；routes/index.ts 先放占位 registerRoutes(app)。
- 负责人：worker-core（任务修订 v1）
- 读取范围：`AGENTS.md`、`图书馆管理系统`
- 写入范围：`图书馆管理系统/package.json`、`图书馆管理系统/package-lock.json`、`图书馆管理系统/tsconfig.json`、`图书馆管理系统/vite.config.ts`、`图书馆管理系统/.gitignore`、`图书馆管理系统/src/server/config.ts`、`图书馆管理系统/src/server/app.ts`、`图书馆管理系统/src/server/index.ts`、`图书馆管理系统/src/server/routes/index.ts`、`图书馆管理系统/src/server/db/schema.sql`、`图书馆管理系统/src/server/db/connection.ts`、`图书馆管理系统/src/server/db/seed.ts`、`图书馆管理系统/src/server/domain/clock.ts`、`图书馆管理系统/src/server/domain/date.ts`
- 需求依据：REQ-32、REQ-33、NFR-01、NFR-02、NFR-06、NFR-14、NFR-16、NFR-19、DEC-03、DEC-05、DEC-09、DEC-10
- 设计依据：DES-10、DES-11、DES-12、DES-13、DES-61、DES-62、DES-63、DES-64、DES-84、DES-96
- 验收提示：schema 须含 DES-62 全部不变式：copy.copy_code、reader.card_no_norm、category.name、admin_account.username 唯一；fine.loan_id 唯一；部分唯一索引 UNIQUE(copy_id) WHERE close_type='在借'、UNIQUE(reader_id,biblio_id) WHERE status IN ('排队中','已到书待取')、UNIQUE(locked_copy_id) WHERE status='已到书待取'；notification 明确不建（type,reservation_id）唯一。可空时间列按 DES-62 穷举。业务层不得绕过 clock.ts 取时间。tsc 在 T-10 装配后须全绿（本任务允许 routes/index.ts 占位）。
- 交接要求：交出：① 表与列名清单（供各模块 repo 直接引用）；② clock.ts（now()/today()）与 date.ts（addDays/diffDays）导出签名；③ 环境变量与启动命令说明；④ routes/index.ts 为占位，由 T-10 覆盖为完整装配。依赖锁：package-lock.json 若环境无法联网生成，在 handoff 与 README 如实记为遗留，不伪造锁文件。

### T-02 T-02 原因码、提示模板与领域纯函数

- 目标：落地 src/server/messages.ts（上游表 A-1 的 25 个原因码联合枚举 + 表 A-3 全部分支中文模板与占位符渲染）与 src/server/errors.ts（AppError{code,branch,params,field} 及 HTTP 映射 401/403/404/400/409/500）；domain/freeze.ts（三冻结条件按 逾期→欠费→损坏 返回首个码并可附全部原因）；domain/order.ts（借出/续借/预约下单/取书的固定校验顺序）；domain/states.ts（副本、借阅、预约、罚款、读者账号状态迁移表与终态原因值域）；domain/rules.ts（六项参数与日罚款单价边界校验、快照取值、可借副本口径）。附单元测试覆盖 7.3 示例 1–7 与文案渲染。
- 负责人：worker-core（任务修订 v1）
- 读取范围：`图书馆管理系统/src/server`、`图书馆管理系统/tests`
- 写入范围：`图书馆管理系统/src/server/messages.ts`、`图书馆管理系统/src/server/errors.ts`、`图书馆管理系统/src/server/domain/freeze.ts`、`图书馆管理系统/src/server/domain/rules.ts`、`图书馆管理系统/src/server/domain/states.ts`、`图书馆管理系统/src/server/domain/order.ts`、`图书馆管理系统/tests/unit/messages.test.ts`、`图书馆管理系统/tests/unit/date.test.ts`、`图书馆管理系统/tests/unit/rules.test.ts`、`图书馆管理系统/tests/unit/states.test.ts`、`图书馆管理系统/tests/unit/order.test.ts`
- 需求依据：REQ-13、REQ-15、REQ-16、REQ-17、REQ-20、REQ-22、REQ-26、REQ-27、NFR-09、NFR-12、NFR-14、NFR-15、DEC-04、DEC-09、DEC-11
- 设计依据：DES-03、DES-32、DES-34、DES-35、DES-36、DES-48、DES-97
- 验收提示：码名不得超出表 A-1 的 25 个（以联合类型编译期约束）；模板与表 A-3 逐条同文、占位符同名（{剩余分钟}{次数}{保留截止日}{副本编号}{对象名称}{当前状态}{锁定副本编号}{金额}{上限}{分类名}{违规项}{字段名}{参数名称}{约束}{原因}{核销时间}）；E_COPY_NOT_AVAILABLE 两分支、E_INVALID_STATE 四分支、E_RESERVATION_NOT_ALLOWED 两分支、E_AUTH_FAILED 两分支、E_VALIDATION 三分支齐备；日期用例：01-01+30→01-31、02-20+15→03-07、01-31+30→03-02、03-10+3→03-13、12-20+15→2027-01-04。
- 交接要求：交出 messages.render(code, branch, params) 与 AppError 构造签名、freeze/order/states/rules 导出清单；后续各模块 service 只允许调用这些导出，不得另写码名与文案。

### T-03 T-03 认证、会话、访问控制与读者账号管理

- 目标：实现 DES-21 五步守卫（会话有效且凭据版本回库比对 → 入口命名空间匹配 → 未改密门槛 → 角色 → 数据归属，步 1 优先于步 3）与 DES-31、DES-41 接口：管理员/读者登录（账号不存在与口令错同码同文案；第 1–4 与第 5 次失败均 E_AUTH_FAILED，第 5 次同事务写 15 分钟锁定，锁定期 E_ACCOUNT_LOCKED 且不累加计数）、滑动 8 小时会话、退出、/api/auth/me、本人改密（仅新口令+确认口令；不合规 E_VALIDATION 不计失败次数；成功后凭据版本 +1 并同步当前会话快照）、读者开户/编辑（证件号规范化 4–32 位、唯一、不可改）/重置口令/启停（同事务作废会话、预约释放顺延、其余置已取消）、本机命令行 reset-admin-password 脚本（白名单 5 字段、不写 session、不读写业务表，退出码 0/非零/2）。
- 负责人：worker-api（任务修订 v1）
- 读取范围：`图书馆管理系统/src/server`、`图书馆管理系统/tests`
- 写入范围：`图书馆管理系统/src/server/guards/session.ts`、`图书馆管理系统/src/server/guards/rbac.ts`、`图书馆管理系统/src/server/guards/mustChangePwd.ts`、`图书馆管理系统/src/server/services/auth.ts`、`图书馆管理系统/src/server/repo/auth.ts`、`图书馆管理系统/src/server/routes/auth.ts`、`图书馆管理系统/src/server/routes/admin/readers.ts`、`图书馆管理系统/src/server/scripts/reset-admin-password.ts`、`图书馆管理系统/tests/api/auth.api.test.ts`
- 需求依据：REQ-01、REQ-02、REQ-03、REQ-04、REQ-05、REQ-06、REQ-11、REQ-12、REQ-33、NFR-07、NFR-08、NFR-16、NFR-18、NFR-19、AC-02、AC-03、AC-04、AC-05、AC-06、AC-07、AC-08、DEC-03、DEC-05、DEC-09
- 设计依据：DES-21、DES-31、DES-41、DES-78、DES-80、DES-81、DES-84、DES-13、DES-48
- 验收提示：凭据版本每次请求回库比对（不缓存）；口令 scrypt 加盐哈希，响应、日志、报表不得出现明文口令与会话令牌；reset-admin-password 脚本不复用 Web 层服务、只执行白名单 UPDATE；改密输入不含「原口令」字段；越权 E_FORBIDDEN 不泄露对象是否存在；E_SESSION_EXPIRED 优先于 E_MUST_CHANGE_PWD。
- 交接要求：交出 guards 导出（requireSession/requireAdmin/requireReader/requirePwdChanged）与 auth service 抛错契约；停用读者的队列顺延约定调用 services/reservation.ts 的 advanceQueue(tx, biblioId, releasedCopyId, readyDate)，该导出由 T-07 交付：若调用时尚未存在，在 routes/admin/readers.ts 留明确待接入点并在 handoff 写明，由 T-07 补齐该单点调用。

### T-04 T-04 馆藏、分类与检索模块

- 目标：实现 DES-33 与 DES-42 接口：书目新建/编辑/注销/恢复（ISBN 不唯一）、副本登记（copy_code 全局唯一 → E_DUPLICATE_COPY）、副本状态迁移（在馆/借出/预约保留/下架/丢失，表外迁移 E_INVALID_STATE；预约保留不得直接改在馆或下架）、分类字典（名称唯一，重名 → E_VALIDATION 分类重名分支）、检索 GET /api/books（分类、关键字 LIKE 不区分大小写并转义 %/_、在馆状态筛选、排除已注销、title ASC 再 id ASC、每页 20 与分页元信息）与详情（副本清单、in_library 展示口径与 available_copy_count 可借副本口径）。
- 负责人：worker-core（任务修订 v1）
- 读取范围：`图书馆管理系统/src/server`、`图书馆管理系统/tests`
- 写入范围：`图书馆管理系统/src/server/services/catalog.ts`、`图书馆管理系统/src/server/repo/catalog.ts`、`图书馆管理系统/src/server/routes/books.ts`、`图书馆管理系统/src/server/routes/admin/catalog.ts`、`图书馆管理系统/tests/api/catalog.api.test.ts`
- 需求依据：REQ-06、REQ-07、REQ-08、REQ-09、REQ-10、NFR-06、NFR-13、NFR-15、DEC-06、DEC-09
- 设计依据：DES-33、DES-42、DES-62、DES-79、DES-82
- 验收提示：展示口径「是否在馆」与校验口径「可借副本」二分（在馆且 damage_flag<>'未处理'）：唯一在馆副本登记损坏未处理时仍显示在馆但可借副本数为 0；下架仅限无未结借阅且无有效预约；全部 SQL 参数化，请求中传入的应还日/逾期天数/金额/状态/快照字段一律忽略。
- 交接要求：交出可借副本统计函数（供借出/预约复用）、副本条件写 repo 方法（markCopyBorrowed/markCopyStatus）与分类校验；匿名白名单只含 GET /api/books 与 GET /api/books/:id。

### T-05 T-05 规则参数与全局罚款单价配置

- 目标：实现 DES-32/DES-46 的 GET/PUT /api/admin/rule-params：三类读者六项参数与全局日罚款单价（分）读取与保存；越界或非整数一律 E_PARAM_RANGE 并拒绝保存（借阅上限 1–100、借期 1–365、可续借 0–10、每次续借 1–365、预约上限 0–20、到书保留天数 1–30、单价 1–1000，含输入 0）；保存同事务立即生效；导出 rule 读取函数供借出/续借/预约下单/取书在事务内取当前参数并写快照。
- 负责人：worker-core（任务修订 v1）
- 读取范围：`图书馆管理系统/src/server`、`图书馆管理系统/tests`
- 写入范围：`图书馆管理系统/src/server/services/rule.ts`、`图书馆管理系统/src/server/repo/rule.ts`、`图书馆管理系统/src/server/routes/admin/rule-params.ts`、`图书馆管理系统/tests/api/rule.api.test.ts`
- 需求依据：REQ-13、REQ-14、NFR-09、NFR-15、DEC-06
- 设计依据：DES-32、DES-46、DES-61、DES-82
- 验收提示：单价或借期为 0 被拒；保存后下一笔新业务立即生效；既有借阅/预约按各自快照不变（本任务只提供快照取值）；三类默认值与附录 B 一致（学生 10/30/1/30/3/3、教师 20/60/2/30/5/5、其他读者 5/15/1/15/2/3，单价 10 分）。
- 交接要求：导出 ruleParam(readerType)、sysConfig()、countOpenLoans(readerId) 及 existsOverdueLoan/existsUnpaidFine/existsUnhandledDamage 等冻结与上限查询，供 T-06/T-07/T-08 复用；不得在代码中写死默认值。

### T-06 T-06 借阅模块：借出、还书结案、续借与借阅查询

- 目标：实现 DES-34 与 DES-43：借出（固定顺序 读者存在→账号正常→冻结三序→借阅上限→该副本在馆且未损坏，条件写抢占失败 E_COPY_NOT_AVAILABLE；不设书目级占位）、还书结案（无未结借阅/重复还书 E_INVALID_STATE；逾期天数=max(0,结案日−应还日)，>0 时同事务生成唯一一条待缴罚款并冻结判定成立）、续借（记录存在→归属→在借→账号正常→冻结→书目存在排队中/已到书待取预约→剩余续借次数，+N 顺延且剩余次数 −1）、借阅记录查询（管理员按证件号/姓名/副本编号/书名/状态/借出日区间筛选，读者仅本人；派生逾期天数；状态筛选「逾期」不依赖罚款；loan_date DESC 再 id DESC；每页 20）。
- 负责人：worker-api（任务修订 v1）
- 读取范围：`图书馆管理系统/src/server`、`图书馆管理系统/tests`
- 写入范围：`图书馆管理系统/src/server/services/loan.ts`、`图书馆管理系统/src/server/repo/loan.ts`、`图书馆管理系统/src/server/routes/admin/loans.ts`、`图书馆管理系统/src/server/routes/reader/loans.ts`、`图书馆管理系统/tests/api/loan.api.test.ts`
- 需求依据：REQ-14、REQ-15、REQ-16、REQ-17、REQ-18、REQ-19、REQ-26、NFR-04、NFR-05、NFR-13、NFR-14、DEC-01、DEC-02、DEC-06
- 设计依据：DES-34、DES-43、DES-13、DES-71、DES-72、DES-73、DES-79
- 验收提示：借出与副本状态变更同事务；还书结案、罚款生成、副本去向同事务且条件写 changes===1；并发借出败者 E_COPY_NOT_AVAILABLE、并发续借败者 E_RENEW_LIMIT、并发还书败者 E_INVALID_STATE；示例 2026-01-01 借出 30 天应还 2026-01-31，续借 30 天新应还 2026-03-02。
- 交接要求：导出 createLoanInTx(tx, reader, copy, rule, loanDate) 供 T-07 取书复用；还书后的队列推进约定调用 services/reservation.ts 的 advanceQueue(tx, biblioId, releasedCopyId, today)（无排队预约则副本回在馆）；该导出由 T-07 交付，本任务按此签名写调用点，若尚未存在则留待接入点并在 handoff 写明。

### T-07 T-07 预约模块：下单、排队、到书锁定、取书、取消与到期失效

- 目标：实现 DES-35 与 DES-44：下单（账号正常→冻结→预约上限→该书目存在可借副本即拒 E_RESERVATION_NOT_ALLOWED→重复预约 E_RESERVATION_DUPLICATE→本人未还借阅 E_RESERVATION_NOT_ALLOWED，写入 snap_hold_days）、队列按 created_at 再 id 升序、导出 advanceQueue(tx,biblioId,releasedCopyId,readyDate)（队首→已到书待取、副本→预约保留、ready_date/hold_deadline 重新起算并写「预约到书」通知、无队列则副本回在馆）、取书（不查冻结 DEC-02、仍查上限 E_LOAN_LIMIT、非锁定副本 E_INVALID_STATE、超保留截止 E_HOLD_EXPIRED 并同事务失效处置、排队中 E_HOLD_NOT_READY）、取消（终态原因值域：已取消取读者主动取消/管理员取消/读者账号停用，已失效取到期未取/锁定副本丢失，已完成与在途为空）、取书成功建借阅、预约置已完成、副本置借出同事务。
- 负责人：worker-api（任务修订 v1）
- 读取范围：`图书馆管理系统/src/server`、`图书馆管理系统/tests`
- 写入范围：`图书馆管理系统/src/server/services/reservation.ts`、`图书馆管理系统/src/server/repo/reservation.ts`、`图书馆管理系统/src/server/routes/admin/reservations.ts`、`图书馆管理系统/src/server/routes/reader/reservations.ts`、`图书馆管理系统/src/server/routes/admin/pickups.ts`、`图书馆管理系统/tests/api/reservation.api.test.ts`
- 需求依据：REQ-20、REQ-21、REQ-22、REQ-23、REQ-26、REQ-28、NFR-04、NFR-05、NFR-14、NFR-19、DEC-02、DEC-06、DEC-07、DEC-09、DEC-11
- 设计依据：DES-35、DES-44、DES-47、DES-74、DES-75、DES-76、DES-79
- 验收提示：一次请求只返回首个命中码；同一读者同一书目至多一条有效预约、一个预约保留副本至多锁一条已到书待取（部分唯一索引兜底并映射 E_RESERVATION_DUPLICATE/E_INVALID_STATE）；保留截止日当天可取书、次日 E_HOLD_EXPIRED；「预约」按钮可预约性只在服务端判定；终态原因只对已失效/已取消填写。
- 交接要求：导出 advanceQueue(tx,biblioId,releasedCopyId,readyDate) 与通知写入调用约定；落地后回查 T-03 停用读者与 T-06 还书两处调用点并补齐（仅限该两文件的单点调用，改动须在 handoff 说明）；通知类型只允许 预约到书/到书副本变更/预约失效。

### T-08 T-08 罚款核销、损坏丢失登记、站内通知与每日定时任务

- 目标：实现 DES-36/DES-37/DES-45/DES-63/DES-76：罚款列表与核销、损坏登记与已处理、丢失登记（含锁定副本丢失两分支与顶替/失效处置）、找回、读者站内通知三接口与我的罚款、进程内每日定时任务（启动补扫＋每日 00:10 到期失效置已失效＋预约失效通知＋顺延，条件写幂等，导出 runExpirySweep）。接口路径与字段必须严格对齐已交付的 A-5/A-7 页面与 reader 端 client 读法，细则见 acceptanceNotes；处置类接口 data 用 camelCase 摘要对象供页面原样展示。
- 负责人：worker-api（任务修订 v2）
- 读取范围：`图书馆管理系统/src/server`、`图书馆管理系统/tests`
- 写入范围：`图书馆管理系统/src/server/services/fine.ts`、`图书馆管理系统/src/server/services/notify.ts`、`图书馆管理系统/src/server/repo/fine.ts`、`图书馆管理系统/src/server/repo/notify.ts`、`图书馆管理系统/src/server/routes/admin/fines.ts`、`图书馆管理系统/src/server/routes/reader/fines.ts`、`图书馆管理系统/src/server/routes/admin/damage-lost.ts`、`图书馆管理系统/src/server/routes/reader/notifications.ts`、`图书馆管理系统/src/server/db/cron.ts`、`图书馆管理系统/tests/api/fine.api.test.ts`、`图书馆管理系统/tests/api/damage-lost.api.test.ts`、`图书馆管理系统/tests/api/notify.api.test.ts`
- 需求依据：REQ-24、REQ-25、REQ-27、REQ-28、NFR-04、NFR-06、NFR-10、NFR-13、DEC-01、DEC-06、DEC-07、DEC-11
- 设计依据：DES-36、DES-37、DES-45、DES-47、DES-63、DES-76、DES-77、DES-79
- 验收提示：路径与字段锁（与 A-5/A-7 页面一致，camelCase，金额为整数分）：① GET /api/admin/fines?cardNo=&status=&page=&pageSize= → { data: { items, totalAmountFen, unpaidAmountFen, paidAmountFen }, pagination }；items 行 id/readerName/cardNo/title/copyCode/overdueDays/amountFen/status/createdAt/paidAt；合计按当前筛选全量、不受分页影响。② POST /api/admin/fines/:id/payoff 条件写，败者 E_FINE_ALREADY_PAID，记 paid_at 与 paid_by，无撤销。③ POST /api/admin/copies/:id/damage body {loanId?,note?}（damage_flag→未处理、不改副本状态）；POST /api/admin/damages/:id/resolve 的 :id 为副本 ID。④ POST /api/admin/copies/:id/lost 两分支与摘要写入 data；POST /api/admin/copies/:id/found（已失效预约不恢复）。⑤ GET /api/reader/notifications（unreadOnly/isRead；行 id/type/title/body/isRead/createdAt/biblioId/reservationId）、POST /:id/read、POST /read-all；GET /api/reader/fines 行 id/loanId/title/overdueDays/amountFen/status/createdAt/paidAt。⑥ 未读口径与 /api/auth/me 的 unreadNotificationCount 一致；一条借阅至多一条罚款；金额=逾期天数×结案时单价；通知与业务同事务；重复扫描不重复通知与顺延；管理员无通知入口。
- 交接要求：导出 insertNotification(tx,...)、runExpirySweep()（供定时器与测试直接调用，返回扫描/成功/失败条数）与丢失/找回处置摘要类型；接口字段已与 A-5/A-7 锁定，确需改名先回信编排器；运行日志不含明文口令与会话令牌，读者标识脱敏。

### T-09 T-09 三张固定口径统计报表

- 目标：实现 DES-37/DES-46 三张固定口径报表，严格对齐已落地 A-9 页面字段：GET /api/admin/reports/loan-rank → data = { books: [{ rank, title, totalCopyCount, loanCount }], categories: [{ rank, categoryName, loanCount }] }（书目与分类借阅量 Top 10，指标为全量历史借出次数含已归还与丢失结案，并列按名称再按编号）；GET /api/admin/reports/collection → data = { biblioTotal, copyTotal, inLibraryCopyCount, availableCopyCount, statusDistribution: [{ status, count, ratio }], categoryDistribution: [{ categoryName, biblioCount, copyCount }] }（书目总数排除已注销；副本总数；五种状态册数与占比；ratio 为一位小数百分数字符串如 "22.2%"）；GET /api/admin/reports/reader-activity → data = { items: [{ rank, name, readerType, cardNoMasked, loanCount, currentLoanCount }] }（借阅次数降序 Top 10，含已停用读者，并列按规范化证件号升序，cardNoMasked 恒为 **** 加后 4 位；不含读者数、人均借出次数、按读者类型汇总区）。
- 负责人：worker-core（任务修订 v2）
- 读取范围：`图书馆管理系统/src/server`、`图书馆管理系统/tests`
- 写入范围：`图书馆管理系统/src/server/services/report.ts`、`图书馆管理系统/src/server/repo/report.ts`、`图书馆管理系统/src/server/routes/admin/reports.ts`、`图书馆管理系统/tests/api/report.api.test.ts`
- 需求依据：REQ-29、REQ-30、REQ-31、NFR-03、NFR-13、DEC-08、DEC-11
- 设计依据：DES-37、DES-46、DES-62、DES-85
- 验收提示：字段名与 A-9 页面一致（camelCase）；无数据返回空态结构而非错误（books/categories/items 为空数组，数值为 0）；已注销书目不计入书目总数；证件号恰为 4 位时输出 ****1234；不得出现读者数、人均借出次数、按读者类型独立汇总区；不提供时间区间与导出参数。
- 交接要求：报表用单条聚合 SQL，Top 10 在 SQL 内排序取前 10；脱敏函数集中一处导出（格式恒为 **** 加后 4 位），供日志脱敏复用；字段名已与 A-9 锁定，如需改名先回信编排器。

### T-10 T-10 路由装配、启动集成、README 与冒烟脚本

- 目标：覆盖 T-01 的占位 routes/index.ts 完成全部路由装配、错误兜底与启动集成，并交付 README 与 tests/smoke/smoke.mjs。装配要点：注册 auth、books、catalog、readers、rule-params、loans(admin/reader)、reservations(admin/reader)、pickups、fines(admin/reader)、damage-lost、notifications(reader)、reports 各路由模块（导出名以各模块实际为准）；必须以 registerReaderAdminRoutes(app, ctx, { hooks: { advanceQueue } }) 显式注入 T-07 的 advanceQueue（readers.ts 有 TODO(T-07) 接入点）；必须导入预约相关路由模块使 services/reservation.ts 的 setQueueAdvancer(advanceQueue) 生效；提供 GET /api/health；匿名白名单仅 GET /api/books、GET /api/books/:id 与两个登录接口；AppError→HTTP 与表 A-3 文案兜底，500 不泄堆栈与 SQL；接通定时任务启动与初始化原子性。
- 负责人：worker-api（任务修订 v2）
- 读取范围：`图书馆管理系统`、`AGENTS.md`
- 写入范围：`图书馆管理系统/src/server/routes/index.ts`、`图书馆管理系统/README.md`、`图书馆管理系统/tests/smoke/smoke.mjs`
- 需求依据：REQ-32、REQ-33、NFR-01、NFR-02、NFR-10、NFR-11、NFR-16、NFR-17、NFR-19、AC-01、AC-03、AC-39
- 设计依据：DES-12、DES-20、DES-21、DES-40、DES-63、DES-83、DES-84、DES-86、DES-96
- 验收提示：README 需覆盖 NFR-17：环境要求与一条启动命令、初始管理员与首次改密、reset-admin-password 用法与示例、每日定时任务、浏览器 Chrome/Edge 当前与前一个主版本 + 1280×800、初始数据说明、技术选型与版本锁定、O-01～O-08 不做项、删库重建步骤、LIB_FIXED_NOW 说明、已实测与未实测项。清库首启即达初始化状态（1 管理员、3 条规则、1 条单价 10 分、基础分类，业务表 0 条）；页面共 15 个且 build:web 产出含 A1..A9/R1..R6；停用读者时注入的 hooks.advanceQueue 必须真的走通（停用→释放锁定副本→顺延队首）；核对前端 client.ts 路径与后端路由一致（/api/admin/biblio 单数、图书检索 onlyAvailable/inLibrary、fines 的 data.items＋合计、三张报表字段），不一致只写入 handoff 并回信编排器，不自行改他人已交付文件；交付前实跑 typecheck、vitest 全量、npm run build:web、启动冒烟。
- 交接要求：交出可按一条命令启动的最终交付物与 README；如实记录实际执行的检查命令与结果，以及未通过或未运行项的原因（如无网络导致 package-lock.json 未生成、本机 better-sqlite3 原生绑定不可用而走 node:sqlite 回退）；列出已注入的 hooks、已注册路由总数与前后端契约核对结论。

### T-11 T-11 前端 SPA 骨架、路由与公共组件

- 目标：搭建 src/web：Vite + React 18 + TypeScript 哈希路由骨架、App 与导航（管理员端与读者端入口互不出现）、15 页路由表（A-1～A-9、R-1～R-6）、统一 api client（同源 /api、HttpOnly Cookie、统一错误体 {code,message,field} 只展示不拼接、分页元信息）、公共组件（提示条、二次确认、分页器、空态、金额元两位小数、未读角标）、仅体验性的路由守卫（未登录跳登录页、未改密跳改密页，判定以服务端为准）、提示出现后表单与提交按钮保持可点不置灰。
- 负责人：worker-web（任务修订 v2）
- 读取范围：`图书馆管理系统/src/web`、`图书馆管理系统/src/server`
- 写入范围：`图书馆管理系统/src/web/index.html`、`图书馆管理系统/src/web/main.tsx`、`图书馆管理系统/src/web/App.tsx`、`图书馆管理系统/src/web/router.tsx`、`图书馆管理系统/src/web/api/client.ts`、`图书馆管理系统/src/web/components`、`图书馆管理系统/src/web/styles`
- 需求依据：REQ-33、REQ-06、NFR-11、NFR-12、NFR-13、NFR-18、AC-08、AC-39、DEC-09、DEC-10
- 设计依据：DES-20、DES-21、DES-22、DES-40、DES-86
- 验收提示：15 页均可路由到达且无死链；桌面 1280×800 布局不破版；前端不置灰提交按钮、不自造文案；不写移动端适配与 IE 兼容代码；匿名仅能进 R-2 与 A-1 登录表单。
- 交接要求：交出路由常量、api client 方法签名与公共组件导出；页面任务 T-12/T-13 只写 pages/admin 与 pages/reader，不改本任务文件；如需新增公共组件在 handoff 提出或放入各自页面目录。index.html 由本任务创建（zh-CN、#root、module 载入 ./main.tsx），供 build:web 生效。router.tsx 以 import.meta.glob 懒加载 src/web/pages/admin/*.tsx 与 src/web/pages/reader/*.tsx，按文件名前缀 A1..A9 / R1..R6 匹配页面编号，约定页面默认导出 ComponentType<PageProps>；缺页显示占位页（已同步 T-12/T-13）。

### T-12 T-12 管理员端 9 个页面（A-1～A-9）

- 目标：实现 src/web/pages/admin：A-1 登录与强制改密（改密仅新口令+确认口令）、A-2 图书检索与详情（展示服务端给的在馆与可借副本数）、A-3 书目与馆藏管理（书目/副本/分类）、A-4 读者管理（开户/编辑/重置口令/启停，破坏性操作二次确认）、A-5 借还工作台（一屏完成借出/还书/代办续借/预约取书/损坏与丢失登记并展示处置摘要与全部冻结原因）、A-6 预约管理（取消/释放二次确认）、A-7 罚款管理（过滤、核销二次确认、合计）、A-8 借阅规则参数（保存后刷新）、A-9 统计报表（三张表，无时间区间与导出控件）。
- 负责人：worker-web（任务修订 v2）
- 读取范围：`图书馆管理系统/src/web`、`图书馆管理系统/src/server/routes`
- 写入范围：`图书馆管理系统/src/web/pages/admin`
- 需求依据：REQ-33、REQ-15、REQ-16、REQ-17、REQ-22、REQ-25、REQ-27、REQ-29、REQ-30、REQ-31、NFR-12、NFR-18、AC-02、AC-39、DEC-08
- 设计依据：DES-20、DES-22、DES-41、DES-42、DES-43、DES-44、DES-45、DES-46、DES-48
- 验收提示：「预约」与各提交按钮不做置灰预判；破坏性操作二次确认；A-5 摘要同时展示服务端给出的全部冻结原因；无仪表盘、无导入导出、无审计日志入口。
- 交接要求：页面只调用 api client，不写业务判定；失败以服务端 message 原样展示且表单保持可点；借阅记录展示派生逾期天数、金额展示为元两位小数。页面文件须落在 src/web/pages/admin/ 且文件名以页面编号开头（A1..A9，如 A1Login.tsx、A2Books.tsx … A9Reports.tsx），默认导出 ComponentType<PageProps>，由 T-11 的 router.tsx 通过 import.meta.glob 按文件名前缀自动接入路由；不得改 T-11 文件。

### T-13 T-13 读者端 6 个页面（R-1～R-6）

- 目标：实现 src/web/pages/reader：R-1 登录、R-2 图书检索与详情（匿名可访问，预约按钮恒可点）、R-3 我的借阅（含自助续借）、R-4 我的预约（下单/取消/位次与保留截止日）、R-5 我的通知（未读角标、单条已读、全部已读、未读筛选）、R-6 读者改密页（首次登录或被重置口令后的强制入口，仅新口令+确认口令）；未改初始口令时除 R-6 与退出外其余导航项不可用并跳转 R-6。
- 负责人：worker-web（任务修订 v3）
- 读取范围：`图书馆管理系统/src/web`、`图书馆管理系统/src/server/routes`
- 写入范围：`图书馆管理系统/src/web/pages/reader`、`图书馆管理系统/src/web/pages/admin/adminShared.ts`
- 需求依据：REQ-33、REQ-05、REQ-10、REQ-17、REQ-18、REQ-20、REQ-23、REQ-28、NFR-12、NFR-18、AC-06、AC-34、AC-39、DEC-09
- 设计依据：DES-20、DES-21、DES-22、DES-41、DES-44、DES-45
- 验收提示：R-6 无「原口令」字段；新口令不合规后停留在 R-6 可立即重试；取消预约需二次确认；通知类型仅三类并展示未读条数（取 /api/auth/me 的 unreadNotificationCount 或未读筛选的 pagination.total）；读者端不得展示他人数据；adminShared.ts 的 LOAN_CLOSE_TYPES 修正后与后端值域逐字一致。
- 交接要求：读者端不出现任何管理端入口；只读展示服务端返回的数据（证件号已脱敏）；失败按服务端 message 展示且按钮保持可点。页面文件须落在 src/web/pages/reader/ 且文件名以页面编号开头（R1..R6，如 R1Login.tsx、R2Books.tsx … R6Password.tsx），默认导出 ComponentType<PageProps>，由 T-11 的 router.tsx 通过 import.meta.glob 按文件名前缀自动接入路由；不得改 T-11 文件。另需做一处契约修正（写入范围已授予 pages/admin/adminShared.ts）：把 LOAN_CLOSE_TYPES 改为 ['在借','已归还','丢失结案','逾期']（与后端 LOAN_LIST_STATUSES 一致，原值 '丢失' 会被后端 E_VALIDATION 拒绝），A-5 台账状态筛选即随之正确；改完重跑 npx tsc 校验。

### T-14 T-14 并发、时钟注入与定时任务集成测试

- 目标：在 tests/api 写接口级集成测试：同一在馆副本并发借出（败者 E_COPY_NOT_AVAILABLE）、同一预约保留副本并发两个取书（败者 E_INVALID_STATE）、同一待缴罚款并发核销（败者 E_FINE_ALREADY_PAID）、同一预约并发取书与取消（败者 E_INVALID_STATE）、同一在借记录并发续借（次数只扣一次）；用 LIB_FIXED_NOW 构造第 5 次失败后的 15 分钟锁定与解锁、保留截止日当天与次日边界、跨日跨年应还日；定时任务重复扫描幂等与启动补扫；并核对命令行重置管理员口令后旧会话失效、读者改密后当前会话有效且其他会话失效。
- 负责人：worker-api（任务修订 v1）
- 读取范围：`图书馆管理系统`、`图书馆管理系统/tests`
- 写入范围：`图书馆管理系统/tests/api/concurrency.api.test.ts`、`图书馆管理系统/tests/api/clock.api.test.ts`、`图书馆管理系统/tests/api/cron.api.test.ts`
- 需求依据：NFR-04、NFR-05、NFR-10、NFR-19、AC-04、AC-05、AC-06、AC-28、AC-29、AC-38、DEC-01、DEC-02、DEC-04、DEC-09
- 设计依据：DES-13、DES-64、DES-76、DES-79、DES-86
- 验收提示：并发用例须真实并发触发（同进程 Promise.all 打同一接口）并断言仅一笔成功；失败请求不留下部分写入；时钟注入只经 clock.ts，不绕过 NFR-14 生产口径；定时任务用例直接调用 runExpirySweep 两次验证幂等。
- 交接要求：输出实际运行的检查命令与结果（通过/失败/未运行及原因）；失败用例写清复现步骤，不通过删除断言或放宽断言让测试变绿。

---

任务状态以运行记录为准；执行总结另记任务结果、实际路径、遗留事项及已有验证证据，不补写未执行的测试结论。