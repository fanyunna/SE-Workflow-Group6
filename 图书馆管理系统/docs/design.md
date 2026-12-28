# 图书馆管理系统 技术设计规格（design v1）

演示环境沿用同一套表结构、业务服务及首次改密规则。生成命令按本地日期在临时库重放借还事件，校验后备份并替换演示库。服务和生成命令在独立锁文件上持有 SQLite 写事务，进程退出时自动释放。路径、操作和限制见[演示指南](demo.md)。

## 1. 设计目标和上游版本

### DES-01 文档信息与上游基线

| 项 | 内容 |
| --- | --- |
| 文档名称 | 图书馆管理系统 技术设计规格 |
| 版本 | design v1（依据 requirements-v5 发布，不可变） |
| 上游基线 | requirements-v5（W-3:requirements:v5，不可变；发布本文时 `baseVersion = requirements-v5`） |
| 上游条款全集 | REQ-01～REQ-33、NFR-01～NFR-19、AC-01～AC-41、DEC-01～DEC-11、O-01～O-08 |
| 编写者 | 设计规格 Agent（design_author） |
| 适用阶段 | 设计 → 研发 → 测试验收 |
| 变更规则 | 本文不修改上游需求语义；需求编号、原因码、提示模板一律引用上游，不另立口径。本文设计编号 DES-xx 不重排、不复用 |

### DES-02 设计目标与约束承接

| 上游目标 / 约束 | 设计承接 |
| --- | --- |
| G1 借还闭环（REQ-07～REQ-27） | DES-31～DES-36 业务模块；DES-71～DES-77 核心时序 |
| G2 规则按读者类型可配（REQ-13、REQ-14） | DES-32 参数与快照；DES-46 参数接口；DES-61 `rule_param` / `sys_config` |
| G3 自动校验与冻结（REQ-15、REQ-17、REQ-20、REQ-26） | DES-70 校验顺序通则；DES-34 / DES-35；DES-48 原因码落地 |
| G4 读者自助（REQ-10、REQ-17、REQ-18、REQ-20、REQ-28） | DES-20 页面；DES-43 / DES-44 / DES-45 读者端接口 |
| G5 三张报表（REQ-29～REQ-31） | DES-37、DES-46、DES-85 |
| G6 一条命令可启动（REQ-32、REQ-33、NFR-01、NFR-02） | DES-12、DES-63、DES-84、DES-10 |
| NFR-01 单机 Web 全栈、无外网依赖 | DES-10、DES-12、DES-84（不引入队列、对象存储、外部支付/通知） |
| NFR-02 主流稳妥选型 + 版本锁定 | DES-10、DES-96（`package-lock.json` + `npm ci`） |
| O-01～O-08 不做项 | DES-94 逐条给出设计处置（不建表、不留入口、不预留接口） |

### DES-03 设计原则与关键取舍

| 编号 | 原则 | 落地 |
| --- | --- | --- |
| P1 | 单一可运行交付物 | 单仓库、单进程、单端口，静态资源与 API 同源同进程（DES-12） |
| P2 | 服务端唯一判定 | 前端不预判可借性、不置灰按钮，一律由服务端返回原因码（DEC-09④、DES-22） |
| P3 | 最小码表 + 服务端渲染提示 | 只使用上游 9.4 表 A-1 的 25 个码；提示取表 A-3 模板由服务端渲染（DEC-04、DES-48） |
| P4 | 事务即边界 | 每个写动作 = 一个 `BEGIN IMMEDIATE` 事务，不跨请求、不拆两段（NFR-04、DES-13） |
| P5 | 快照不追溯 | 借出/预约写入规则快照，改参数只影响新业务（REQ-14、DES-32） |
| P6 | 派生优于落库标记 | 冻结三条件、在借逾期天数实时重算；不落「冻结」字段（DEC-01、DES-64） |
| P7 | 时钟单点可注入 | 全部「当天日期 / 当前时刻」集中一处，测试可注入（NFR-19、DES-64） |
| P8 | 不设事件总线、不建事件表 | 域事件在业务事务内直接写通知（DES-47），失败即回滚 |
| P9 | 原因码不新增 | 并发、重复提交、副本归属等语义复用既有码，靠业务分支选文案（DEC-04、DEC-09②） |

### DES-04 设计编号与文档约定

- DES 编号分段：`01–04` 目标与约定、`10–13` 系统结构、`20–22` 页面与操作、`30–37` 业务模块、`40–48` API 与事件、`60–64` 数据设计、`70–79` 核心时序、`80–86` 安全与运维、`90–94` 需求映射、`95–97` 版本附录。
- 原因码一律写成上游表 A-1 的码名（如 `E_COPY_NOT_AVAILABLE`），不新增、不改名；HTTP 状态映射沿用上游 7.4 第 4 条。
- 日期口径沿用上游 7.3：`应还日 = 借出日 + 借期天数`、`保留截止日 = 到书日 + 到书保留天数`、`逾期天数 = max(0, 参考日 − 应还日)`，自然日 +N 口径。
- 「可借副本」= 状态为「在馆」且损坏标记不为「未处理」；「是否在馆」（展示）与「可借副本」（校验）二分，前端只展示服务端给出的两个数。

## 2. 系统结构

### DES-10 技术选型与取舍

| 层 | 选型 | 版本锁定 | 理由 | 取舍与失败路径 |
| --- | --- | --- | --- | --- |
| 运行时 | Node.js LTS | 20.x（`engines` 固定主版本） | 单进程、零外部服务，满足 NFR-01 | 不用集群/多副本，天然单写者 |
| 语言 | TypeScript | 5.4.x | 类型约束快照字段与原因码枚举 | 编译期产物 `dist/`，启动前 `tsc -b` |
| Web 框架 | Fastify | 4.28.x | 轻量、内置 schema 校验与日志钩子，同源托管静态资源 | 不用 Nest/Express 全家桶，减少依赖面 |
| 数据库 | SQLite 3（`better-sqlite3`） | 11.x + SQLite 3.45 | 本地单文件、同步 API 便于单事务原子写，WAL 支持读并发 | 单写者；写事务串行，报忙即转 `E_INVALID_STATE`/`E_COPY_NOT_AVAILABLE` 类既有码（DES-79） |
| 前端 | React 18 + Vite 5 + TypeScript，哈希路由 | 5.4.x | 桌面浏览器 SPA，静态资源由后端同源下发，无 SSR 复杂度 | 不做移动端（NFR-11）；路由守卫仅展示性，服务端必须复判（DES-21） |
| 口令 | Node 内置 `crypto.scrypt`（N=16384, r=8, p=1，16 字节随机盐） | 内置，无第三方 | 加盐慢哈希，无外网依赖（NFR-07） | 校验用 `timingSafeEqual`；不引入 bcrypt/argon2 原生依赖 |
| 会话 | 自建 `session` 表 + HttpOnly Cookie | 自研 | 必须每请求回库比对整数凭据版本（DEC-05），自建表最直接 | 不用 JWT：吊销与版本回库比对无法保真 |
| 定时任务 | 进程内调度（启动时补扫 + 每日一次） | 自研 | 到期失效扫描无需外部调度器（NFR-10） | 多实例会重复扫描 → 本期单进程，靠状态条件写幂等兜底 |
| 测试 | Vitest + Supertest | 2.x / 7.x | 纯函数规则与接口级回归 | 时钟可注入以构造跨日/跨分钟（DES-64） |
| 依赖锁定 | `package-lock.json` + `npm ci` | 锁定提交入库 | 满足 NFR-02 / NFR-17 | 离线环境可预置 `node_modules` 后 `npm run start` |

### DES-11 分层结构

单进程内一次请求固定走五层，禁止跨层直连：

| 层 | 内容 | 约束 |
| --- | --- | --- |
| L1 route | Fastify 路由与入参 schema | 只做路由与参数解析，不含业务判断 |
| L2 guard | 会话解析、凭据版本比对、入口/角色/改密门槛 | 统一出口抛 `AppError`（DES-21、DES-48） |
| L3 service | 业务编排 + 事务边界 + 原因码选择 | 唯一允许 `BEGIN IMMEDIATE` 的层（DES-13） |
| L4 domain | 纯函数：日期口径、冻结判定、状态迁移表、校验顺序 | 不导入数据库模块，可单测 |
| L5 repo | 参数化 SQL（`better-sqlite3` prepared statements） | 条件写必须返回 `changes` 供 L3 判定（DES-13） |

### DES-12 部署形态与仓库结构

- 部署：单机本机双站点（同一进程启动两份 Fastify 实例，共享一个 SQLite 数据库），用户端监听 `127.0.0.1:8080`、管理端监听 `127.0.0.1:8081`；`HOST` 默认仅本机回环，**不暴露公网**（NFR-16）。
  - 浏览器 Cookie 按域名+路径隔离、不按端口隔离，因此两端使用不同会话 Cookie：用户端 `lib_reader_sid`、管理端 `lib_admin_sid`（单端口模式与测试仍沿用 `lib_sid`）；
  - 端口级 API 隔离：8080 仅放行 `/api/books*`、`/api/auth/reader/login`、`/api/reader/*` 及共用接口（健康检查、会话、本人改密），8081 仅放行 `/api/auth/admin/login`、`/api/admin/*` 及共用接口；跨端请求返回 `403 E_FORBIDDEN`；
  - 前端按 `location.port` 限定站点侧别与落地页，到期失效定时任务仅由 8080 实例启动一次；`PORT` 仅作用于单端口模式（测试/兼容）。
- 一条启动命令：`npm ci && npm run start`（先构建前端与后端，再启动服务）；清库重建 = 删除 `data/library.db*` 后重跑同一条命令（REQ-32、NFR-19）。
- 仓库结构（单仓库）：

```
package.json / package-lock.json / tsconfig*.json / vite.config.ts / README.md
src/server/        index.ts（启动、静态托管、错误兜底）
src/server/routes/ admin/*.ts reader/*.ts public/*.ts
src/server/guards/ session.ts rbac.ts mustChangePwd.ts
src/server/services/ auth.ts rule.ts catalog.ts loan.ts reservation.ts fine.ts notify.ts report.ts
src/server/domain/ clock.ts date.ts freeze.ts rules.ts states.ts order.ts
src/server/repo/   *.ts（prepared SQL）
src/server/db/     schema.sql migrate.ts seed.ts cron.ts
src/server/messages.ts（表 A-3 模板与分支选择）
src/server/scripts/reset-admin-password.ts（DES-84）
src/web/           pages/(A-1..A-9, R-1..R-6) components/ api/ router.tsx
data/library.db、data/logs/app.log（运行期生成）
tests/             unit/ api/ smoke/
```

### DES-13 事务与并发控制

- 所有写动作在 L3 以 `BEGIN IMMEDIATE` 开启事务，结束时 `COMMIT`；抛错即 `ROLLBACK`（NFR-04）。
- 状态推进使用条件写：`UPDATE ... WHERE id=? AND status=?` 并要求 `changes === 1`；`changes === 0` 视为竞争失败，按所属场景返回既有码（借出 → `E_COPY_NOT_AVAILABLE`；取书/取消 → `E_INVALID_STATE`；核销 → `E_FINE_ALREADY_PAID`），**不新增并发专用码**（DEC-04）。
- 数据库唯一约束与部分唯一索引为兜底（DES-62）；捕获 `SQLITE_CONSTRAINT_UNIQUE` 时按约束名映射到对应既有码（如副本编号 → `E_DUPLICATE_COPY`）。
- 不做自动重试：竞争失败直接返回错误与「请刷新后重试」类文案（表 A-3），避免重复副作用。
- 读操作走只读语句，不加显式事务；WAL 下读不阻塞写。

## 3. 页面与操作

### DES-20 页面清单与路由（15 页，REQ-33、NFR-11）

| 页面 | 路由（哈希） | 访问者 | 主要操作 | 页面 | 路由 |
| --- | --- | --- | --- | --- | --- |
| A-1 | `#/admin/login`（含强制改密步骤） | 管理员 | 登录、强制改密、退出 | R-1 | `#/login` |
| A-2 | `#/admin/books` | 管理员 | 检索、详情、发起借出/预约 | R-2 | `#/books`（匿名可访问） |
| A-3 | `#/admin/catalog` | 管理员 | 书目与副本、分类字典 | R-3 | `#/my/loans` |
| A-4 | `#/admin/readers` | 管理员 | 开户、编辑、重置口令、启停 | R-4 | `#/my/reservations` |
| A-5 | `#/admin/circulation` | 管理员 | 借出、还书、代办续借、取书、损坏/丢失登记 | R-5 | `#/my/notifications` |
| A-6 | `#/admin/reservations` | 管理员 | 预约列表、取消/释放 | R-6 | `#/my/change-password`（强制改密入口） |
| A-7 | `#/admin/fines` | 管理员 | 罚款列表、核销 | | |
| A-8 | `#/admin/rule-params` | 管理员 | 三类读者规则 + 日罚款单价 | | |
| A-9 | `#/admin/reports` | 管理员 | 借阅量排行、馆藏概况、读者活跃度 | | |

- 读者端 6 页（R-1～R-6）与管理员端 9 页（A-1～A-9）合计 15 页，导航互不出现对方入口（REQ-33）。
- 匿名仅可访问 R-2 及 A-1 的登录表单；管理员改密为 A-1 内的强制步骤页（页面计数仍为 15 页，与上游 DEC-05③ 一致）。

### DES-21 路由守卫与访问控制

服务端五步守卫，顺序固定，命中即返回唯一码：

| 步 | 判定 | 失败码 | 前端行为 |
| --- | --- | --- | --- |
| 1 | 会话存在、未过 8 小时滑动期、会话内整数凭据版本 = 账号当前版本 | `E_SESSION_EXPIRED`（401） | 跳对应登录入口，文案「登录已失效，请重新登录」 |
| 2 | 路由命名空间与会话主体类型匹配（`/api/admin/*` 仅管理员，`/api/reader/*` 仅读者） | `E_FORBIDDEN`（403） | 留在原页，展示服务端文案 |
| 3 | 「未改初始口令」门槛：除改密接口与退出外一律拒绝 | `E_MUST_CHANGE_PWD`（403） | 管理员跳 A-1 改密；读者跳 R-6 |
| 4 | 角色（读者不得触达管理端；管理员不代读读者通知） | `E_FORBIDDEN`（403） | 同上 |
| 5 | 数据归属（读者仅本人借阅/预约/罚款/通知） | `E_FORBIDDEN`（403） | 同上 |

- 步 1 优先于步 3：同一请求同时满足「凭据版本不一致」与「未改初始口令」时返回 `E_SESSION_EXPIRED`（上游 REQ-04 失败反馈优先级）。
- 匿名白名单只有 `GET /api/books`、`GET /api/books/:id` 与两个登录接口（REQ-06）。
- 前端守卫仅做跳转体验（未登录直接跳登录页），**不代替**服务端判定。

### DES-22 关键交互约定

| 编号 | 约定 | 依据 |
| --- | --- | --- |
| C-1 | 借出、还书、取书在 A-5 一屏内完成：键入编号 → 提交 → 同屏结果摘要 | NFR-18 |
| C-2 | **提示出现后表单与提交按钮保持可点**（不置灰、不禁用），是否放行一律由服务端判定 | NFR-18、DEC-09④ |
| C-3 | 冻结提示：服务端只返回首个命中的码，同时以附加字段给出全部冻结原因列表，页面全部展示 | REQ-26、AC-21 |
| C-4 | 破坏性操作二次确认：停用读者、登记丢失、取消/释放预约、罚款核销 | NFR-18 |
| C-5 | 文案一律取服务端 `message`（表 A-3 模板渲染结果），前端不拼接、不自造 | NFR-12、DES-48 |
| C-6 | 金额后端以整数「分」传输，页面统一展示为元、两位小数 | REQ-24、NFR-12 |
| C-7 | 读者活跃度中的证件号恒为 `****` + 后 4 位（全站唯一格式） | REQ-31、DEC-08 |
| C-8 | 列表默认每页 20 条并展示总数与页码；空结果显示空态（「未找到符合条件的图书」/「暂无借阅数据」） | NFR-13、REQ-10、REQ-29 |
| C-9 | 改密输入只有「新口令 + 确认口令」，不设原口令字段；不合规停留原页并展示具体违规项 | REQ-01、REQ-05 |
| C-10 | 「预约」按钮不对可借副本数做置灰判断，恒可点 | REQ-20 规则⑦、DEC-09 |

## 4. 业务模块

### DES-30 模块总表与依赖方向

| 模块 | DES | 职责 | 主要写入 | 承接条款 |
| --- | --- | --- | --- | --- |
| auth | DES-31 | 登录、锁定、会话、凭据版本、开户/重置/启停 | `admin_account`、`reader`、`session` | REQ-01～REQ-06、REQ-11、REQ-12 |
| rule | DES-32 | 参数读写、快照取值、冻结与上限判定所需规则 | `rule_param`、`sys_config` | REQ-13、REQ-14、REQ-26 |
| catalog | DES-33 | 书目、副本、分类、检索 | `biblio`、`copy`、`category` | REQ-07～REQ-10 |
| loan | DES-34 | 借出、还书结案、续借、借阅查询 | `loan`、`copy` | REQ-15～REQ-19、REQ-26 |
| reservation | DES-35 | 下单、排队、锁定、取书、取消/失效、顺延 | `reservation`、`copy` | REQ-20～REQ-23 |
| fine | DES-36 | 罚款生成与核销、损坏标记、丢失登记、找回 | `fine`、`copy`、`loan` | REQ-24～REQ-27 |
| notify | DES-37 | 通知写入与查询、三张报表读模型 | `notification`、只读聚合 | REQ-28～REQ-31 |
| ops | DES-63 | 初始化、定时扫描、口令重置脚本入口 | 初始化数据 | REQ-02、REQ-23、REQ-32 |

- 依赖方向单向向下：`route → guard → service → domain → repo`；跨模块调用只经由 service（如 loan 调 reservation 的「归还后推进队列」），domain 层不互相调用，禁止循环依赖。
- 不设事件总线与事件表：跨模块副作用由唯一编排者（发起动作的 service）在同一事务内顺序调用（DES-47）。

### DES-31 认证与账号模块

- 管理员：全库唯一一条 `admin_account`（初始化写入）；不提供注册入口（O-07）。
- 登录：按入口区分主体；口令 `scrypt` 校验；失败计数按账号累计。
  - 第 1～4 次失败：`count+1`，返回 `E_AUTH_FAILED`（HTTP 401）。
  - **第 5 次失败仍返回 `E_AUTH_FAILED`**，并在同一事务内写 `locked_until = now + 15 分钟`、`count = 5`；此后锁定期内的口令请求一律返回 `E_ACCOUNT_LOCKED`（HTTP 403），不再累加计数（REQ-03、DEC-09③）。
  - 锁定到期后自动解锁并清零；成功登录清零；管理员/脚本重置口令同时清零并解锁。
  - 「用户名是否存在」不泄露：账号不存在与口令错误同返回 `E_AUTH_FAILED` 与同一文案。
- 会话：登录签发 32 字节随机令牌（base64url），写 `session`（`subject_type`、`subject_id`、`token_hash`、`cred_version` 快照、`last_active_at`、`expires_at`）；滑动 8 小时，每次请求顺延。
- 凭据版本：账号表整数 `cred_version`（初始 0）；凡口令变更（本人改密、管理员重置读者口令、脚本重置管理员口令）在同一事务内 `+1`；会话保存签发时快照，服务端每次请求回库比对（不缓存），不一致 → `E_SESSION_EXPIRED`（DEC-05）。本人改密成功时同步把当前会话快照更新为新值，当前会话继续有效，其他会话下次请求失效。
- 首登强制改密：`admin_account.must_change_pwd` / `reader.must_change_pwd = 1`；改密成功清零。
- 读者停用（同事务）：`status='停用'` → 删除该读者全部会话 → 其「已到书待取」预约置「已取消」（终态原因＝读者账号停用）并对副本顺延 → 其余「排队中」预约置「已取消」（同一终态原因）（REQ-12）。已启用的重复操作按幂等成功返回。
- 管理员口令重置脚本：只更新管理员账号 5 个字段（`password_hash`、`must_change_pwd=1`、`failed_count=0`、`locked_until=NULL`、`cred_version=cred_version+1`），不写 `session`、不读写任何业务表；脚本内不复用 Web 层服务（独立 DB 连接与 SQL 白名单）（DES-84）。

### DES-32 规则参数与快照模块

- 读取：每次**新发生**业务（借出、续借、预约下单、到书锁定）在事务内读取当前参数：`rule_param`（按读者类型）与 `sys_config.fine_unit_fen`。
- 校验范围（越界/非整数 → `E_PARAM_RANGE`，保存不生效）：借阅上限 1–100、借期 1–365、可续借次数 0–10、每次续借天数 1–365、预约上限 0–20、到书保留天数 1–30、日罚款单价 1–1000（分）。
- 快照写入点：
  - 借出/取书建 `loan`：`snap_loan_days`、`snap_max_renew`、`snap_renew_days`、`remaining_renew = snap_max_renew`；`due_date = loan_date + snap_loan_days`。
  - 预约下单建 `reservation`：`snap_hold_days`；到书锁定时 `hold_deadline = ready_date + snap_hold_days`。
- 改参数只影响之后的新借出/续借/预约（REQ-14）；**禁止**用当前参数反推或重算已有记录。
- 冻结与上限判定（DES-34 用）：`count_open_loans(reader)`、`exists_overdue_loan(reader, today)`、`exists_unpaid_fine(reader)`、`exists_unhandled_damage(reader)`；三冻结条件顺序固定：`E_FROZEN_OVERDUE` → `E_FROZEN_FINE` → `E_FROZEN_DAMAGE`（REQ-26）。

### DES-33 馆藏与检索模块

- 副本状态机（其他迁移一律 `E_INVALID_STATE`）：在馆→{借出、预约保留、下架、丢失}；借出→{在馆、预约保留、丢失}；预约保留→{借出、在馆、丢失}；下架→{在馆}；丢失→{在馆}（找回）。
- 损坏标记为独立列（无/未处理/已处理），**不改变副本状态**；`可借副本 = status='在馆' AND damage_flag <> '未处理'`。
- 管理员不得直接把「预约保留」副本改为「在馆」或「下架」，须先在预约管理页取消/释放（REQ-08 规则④）。
- 下架：仅当无未结借阅、无有效预约；下架/丢失副本提交借出一律 `E_COPY_NOT_AVAILABLE`；重复登记丢失 → `E_INVALID_STATE`（DEC-09②）。
- 检索（`GET /api/books`）：条件 = 分类（可空）、关键字（书名/作者/ISBN，`LIKE` 不区分大小写）、在馆状态（全部 / 仅有可借副本）；排除 `status='已注销'`；排序 `title ASC, id ASC`；分页 20；返回 `in_library`（该书目是否存在 ≥1 个 `status='在馆'` 副本）与 `available_copy_count / total_copy_count`（`available_copy_count` 按「可借副本」口径）。
- 详情返回书目信息与副本清单（副本编号、馆藏位置、状态），不返回任何读者信息。
- 分类：一级字典，名称唯一（重复 → `E_VALIDATION`，取表 A-3「分类名称重复」分支）；停用后不可分配给新书目，既有归属保留并可被检索命中。

### DES-34 借阅模块

**借出校验顺序（唯一出口码）**

| 步 | 判定 | 失败码 |
| --- | --- | --- |
| 1 | 读者存在（按规范化证件号） | `E_NOT_FOUND` |
| 2 | 读者 `status='正常'` | `E_ACCOUNT_DISABLED` |
| 3 | 冻结：逾期 → 欠费 → 损坏未处理 | `E_FROZEN_OVERDUE` / `E_FROZEN_FINE` / `E_FROZEN_DAMAGE` |
| 4 | 在借册数 < 借阅上限 | `E_LOAN_LIMIT` |
| 5 | 该副本 `status='在馆'` 且 `damage_flag <> '未处理'`；条件写抢占成功 | `E_COPY_NOT_AVAILABLE` |

- **不设书目级占位**：同书目其他在馆副本仍可借出（DEC-06②）；只拦截被借副本本身。
- 通过：写 `loan`（含快照，`due_date = today + snap_loan_days`）并把 `copy.status` 置「借出」，同事务（DES-71）。

**还书结案**

| 步 | 动作 |
| --- | --- |
| 1 | 副本不存在 → `E_NOT_FOUND`；无「在借」记录 → `E_INVALID_STATE`（表 A-3「无未结借阅的还书」） |
| 2 | 条件写关闭借阅（`status='在借'` → `'已归还'`，`changes===1`；败者 `E_INVALID_STATE`） |
| 3 | `overdue_days = max(0, today − due_date)`；`>0` 时一次性生成 1 条 `fine`（`amount_fen = overdue_days × sys_config.fine_unit_fen`，`status='待缴'`）→ 读者即满足 `E_FROZEN_FINE` 条件（DEC-01） |
| 4 | 副本去向：该书目存在「排队中」预约 → 副本「预约保留」并锁定队首（`ready_date=today`、`hold_deadline=today+snap_hold_days`）、预约「已到书待取」、写「预约到书」通知；否则副本「在馆」 |
| 5 | 以上同一事务（DES-72） |

**续借校验顺序**：记录存在（`E_NOT_FOUND`）→ 归属（读者仅本人，`E_FORBIDDEN`）→ 记录「在借」（`E_INVALID_STATE`）→ 账号正常（`E_ACCOUNT_DISABLED`）→ 冻结三条件顺序 → 该书目无「排队中」/「已到书待取」预约（`E_RENEW_RESERVED`）→ `remaining_renew > 0`（`E_RENEW_LIMIT`）。通过：`due_date = due_date + snap_renew_days`、`remaining_renew − 1`、`renewed_count + 1`（DES-73）。

**借阅记录查询**：管理员按证件号/姓名、副本编号、书名关键字、状态（在借/已归还/逾期）、借出日区间过滤；读者仅本人。`overdue_days` 为派生值：在借 = `max(0, today − due_date)`，已结案 = 结案时落库值；状态筛选「逾期」不依赖罚款是否存在。排序 `loan_date DESC, id DESC`，分页 20（REQ-18、REQ-19）。

### DES-35 预约模块

**下单校验顺序**：账号正常（`E_ACCOUNT_DISABLED`）→ 冻结三条件顺序 → 有效预约数（排队中 + 已到书待取）≥ 预约上限（`E_RESERVATION_LIMIT`）→ 该书目存在「可借副本」即拒绝（`E_RESERVATION_NOT_ALLOWED`，文案「该书目尚有可借副本…」）→ 该书目已有有效预约（`E_RESERVATION_DUPLICATE`）→ 本人有该书目未还借阅（`E_RESERVATION_NOT_ALLOWED`，文案「您已借阅该书目…」）。通过：写「排队中」预约与 `snap_hold_days`，队列按 `created_at ASC, id ASC`（DES-74）。

**到书锁定**：一个「预约保留」副本只锁一条「已到书待取」预约；一条预约只锁一个副本（部分唯一索引兜底，DES-62）；锁定、状态变更与通知同事务。

**取书校验顺序**：读者存在（`E_NOT_FOUND`）→ 账号正常（`E_ACCOUNT_DISABLED`）→ 预约存在（`E_NOT_FOUND`）→ 预约为「已到书待取」（否则「排队中」→ `E_HOLD_NOT_READY`；终态 → `E_INVALID_STATE`）→ `today <= hold_deadline`（否则 `E_HOLD_EXPIRED`，并同事务按到期失效处置）→ 所指副本 = 该预约 `locked_copy_id`（否则 `E_INVALID_STATE`，表 A-3「取书所指副本非锁定副本」）→ **不查冻结**（DEC-02）→ 在借册数 < 借阅上限（`E_LOAN_LIMIT`）。通过：建 `loan`（快照取取书时参数）、预约「已完成」（终态原因为空）、副本「借出」（DES-75）。

**取消/失效与终态原因**：仅「排队中」「已到书待取」可取消，终态再操作 → `E_INVALID_STATE`；取消「排队中」不改动副本；取消「已到书待取」→ 副本顺延（下一位重新起算保留期并发「预约到书」通知；无人则回「在馆」）。每日定时扫描 `status='已到书待取' AND hold_deadline < today` → 「已失效」（终态原因＝到期未取）+「预约失效」通知 + 顺延，条件写保证幂等（DES-76）。终态原因值域：已失效 ∈ {到期未取, 锁定副本丢失}；已取消 ∈ {读者主动取消, 管理员取消, 读者账号停用}；已完成与在途状态为空。

### DES-36 罚款与损坏丢失模块

- 罚款：仅结案时一次性生成（还书 / 丢失结案），一条借阅至多一条（`UNIQUE(loan_id)`）；金额整数分；`snap_unit_fen` 记录结案时单价；状态仅「待缴 → 已缴」。
- 核销：条件写 `status='待缴'` → `'已缴'`，写 `paid_at`、`paid_by_admin_id`；`changes===0` → `E_FINE_ALREADY_PAID`（含并发败者）；不存在 → `E_NOT_FOUND`；不提供撤销（O-01）。核销后冻结按三条件实时重算，自然解冻（REQ-26 规则④）。
- 损坏：登记生成 `damage_flag='未处理'` + 关联借阅/读者（副本状态不变）→ 该读者进入 `E_FROZEN_DAMAGE` 判定；「已处理」清除冻结条件；不做免责与赔偿（O-02）。
- 丢失：副本 →「丢失」，同事务对该副本未结借阅做丢失结案（结案日 = today）并按逾期天数生成罚款；重复登记 → `E_INVALID_STATE`；找回 → 副本「在馆」，已失效预约不恢复。
- 锁定副本丢失的预约处置（同事务两分支，DEC-06/DEC-07）：
  - A 可顶替（同类可借副本存在）：取 `copy_code` 升序最小的副本置「预约保留」并**只替换** `locked_copy_id`；预约保持「已到书待取」，`ready_date`/`hold_deadline` **不变**；写 1 条「到书副本变更」通知（**不写**「预约到书」）。
  - B 不可顶替：预约 →「已失效」（终态原因＝锁定副本丢失）+「预约失效」通知；其余「排队中」预约保持排队（DEC-07）。
  - 返回处置摘要文本供 A-5 展示。

### DES-37 通知与报表模块

- 通知类型枚举仅三类：`预约到书`、`到书副本变更`、`预约失效`；写通知与业务动作同事务（DES-47）；**不设（类型，关联预约 ID）唯一约束**。
- 查询：读者仅本人，倒序分页 20，支持标记单条已读与全部已读，返回未读总数；管理员无通知入口。
- 报表（只读、实时计算、口径固定、无时间区间、无导出）：
  - 借阅量排行：图书 Top 10 与分类排行，指标 = `COUNT(loan)` 全量历史（含已归还与丢失结案），并列按名称升序、再按编号升序。
  - 馆藏概况：书目总数（排除已注销）、副本总数、5 种状态册数与占比、按分类的书目数/副本数分布。
  - 读者活跃度：按 `COUNT(loan)`（含在借与丢失结案、含已停用读者）降序 Top 10，并列按规范化证件号升序；字段 = 姓名、读者类型、借阅次数、当前在借册数、脱敏证件号（恒 `****` + 后 4 位）；不含读者数/人均/按类型汇总区（DEC-08）。

## 5. API 与事件

### DES-40 通用约定

| 项 | 约定 |
| --- | --- |
| 形态 | 本机 HTTP/JSON，前缀 `/api`；页面为同源 SPA 静态资源 |
| 鉴权 | 登录写 HttpOnly Cookie（双站点：8080 写 `lib_reader_sid`、8081 写 `lib_admin_sid`；单端口模式 `lib_sid`；`SameSite=Lax`、`Path=/`、8 小时滑动）；每请求由 guard 回库比对凭据版本 |
| 成功响应 | `{ "data": ..., "pagination"?: { "total", "page", "pageSize" } }` |
| 失败响应 | `{ "code": "<表 A-1 码名>", "message": "<表 A-3 模板渲染结果>", "field"?: "<字段名>", "details"?: {...} }`，`code` 只取表 A-1 的 25 个 |
| HTTP 映射 | 401：`E_SESSION_EXPIRED`、`E_AUTH_FAILED`；403：`E_FORBIDDEN`、`E_ACCOUNT_LOCKED`、`E_ACCOUNT_DISABLED`、`E_MUST_CHANGE_PWD`；404：`E_NOT_FOUND`；400：`E_VALIDATION`、`E_PARAM_RANGE`；409：其余业务冲突码；500：未捕获异常，通用文案，不泄露堆栈与 SQL |
| 分页 | `page`（默认 1）、`pageSize`（默认 20，上限 100）；响应带分页元信息 |
| 计算字段 | 应还日、逾期天数、罚款金额、状态、快照值一律服务端计算；请求中出现即忽略 |
| 日期格式 | 日期 `YYYY-MM-DD`（服务端本地日历日）；时间戳 ISO 8601 |

### DES-41 认证与账号接口

| 方法 | 路径 | 调用者 | 说明 | 可能原因码 |
| --- | --- | --- | --- | --- |
| POST | `/api/auth/admin/login` | 匿名 | 管理员登录，返回 `mustChangePassword` | `E_VALIDATION`、`E_AUTH_FAILED`、`E_ACCOUNT_LOCKED` |
| POST | `/api/auth/reader/login` | 匿名 | 读者登录 | `E_VALIDATION`、`E_AUTH_FAILED`、`E_ACCOUNT_LOCKED`、`E_ACCOUNT_DISABLED` |
| POST | `/api/auth/logout` | 已登录 | 作废当前会话 | `E_SESSION_EXPIRED` |
| GET | `/api/auth/me` | 已登录 | 主体信息、改密标记、未读通知数 | `E_SESSION_EXPIRED` |
| POST | `/api/auth/password/change` | 已登录（含未改密状态） | 本人改密（仅新口令 + 确认口令） | `E_SESSION_EXPIRED`、`E_VALIDATION` |
| POST | `/api/admin/readers` | 管理员 | 开户 | `E_VALIDATION`、`E_DUPLICATE_CARD` |
| GET | `/api/admin/readers` | 管理员 | 列表（证件号/姓名/类型/状态筛选） | `E_VALIDATION` |
| GET | `/api/admin/readers/:id` | 管理员 | 详情 | `E_NOT_FOUND` |
| PATCH | `/api/admin/readers/:id` | 管理员 | 编辑（证件号不可改） | `E_VALIDATION`、`E_NOT_FOUND` |
| POST | `/api/admin/readers/:id/reset-password` | 管理员 | 重置口令（清零、解锁、作废会话、凭据版本 +1、置未改初始口令） | `E_VALIDATION`、`E_NOT_FOUND` |
| POST | `/api/admin/readers/:id/status` | 管理员 | 启停（停用含会话作废与预约释放，同事务） | `E_NOT_FOUND`、`E_INVALID_STATE` |

### DES-42 馆藏与检索接口

| 方法 | 路径 | 调用者 | 说明 | 可能原因码 |
| --- | --- | --- | --- | --- |
| GET | `/api/books` | 匿名/读者/管理员 | 检索（分类、关键字、在馆状态、分页） | `E_VALIDATION` |
| GET | `/api/books/:id` | 匿名/读者/管理员 | 详情（含副本清单、是否在馆、可借副本数） | `E_NOT_FOUND` |
| POST | `/api/admin/biblio` | 管理员 | 新建书目 | `E_VALIDATION` |
| PATCH | `/api/admin/biblio/:id` | 管理员 | 编辑书目 | `E_VALIDATION`、`E_NOT_FOUND` |
| POST | `/api/admin/biblio/:id/deregister` | 管理员 | 注销（全部副本下架时） | `E_NOT_FOUND`、`E_INVALID_STATE` |
| POST | `/api/admin/biblio/:id/restore` | 管理员 | 恢复注销 | `E_NOT_FOUND` |
| POST | `/api/admin/biblio/:id/copies` | 管理员 | 登记副本 | `E_VALIDATION`、`E_DUPLICATE_COPY`、`E_NOT_FOUND` |
| PATCH | `/api/admin/copies/:id` | 管理员 | 修改馆藏位置 | `E_VALIDATION`、`E_NOT_FOUND` |
| POST | `/api/admin/copies/:id/status` | 管理员 | 下架/上架/找回（状态迁移校验） | `E_NOT_FOUND`、`E_INVALID_STATE` |
| GET/POST/PATCH | `/api/admin/categories` | 管理员 | 分类列表/新建/改名/启停 | `E_VALIDATION`、`E_NOT_FOUND` |

### DES-43 借阅与借阅记录接口

| 方法 | 路径 | 调用者 | 说明 | 可能原因码 |
| --- | --- | --- | --- | --- |
| POST | `/api/admin/loans` | 管理员 | 借出（`cardNo` + `copyCode`） | `E_NOT_FOUND`、`E_ACCOUNT_DISABLED`、`E_FROZEN_OVERDUE`、`E_FROZEN_FINE`、`E_FROZEN_DAMAGE`、`E_LOAN_LIMIT`、`E_COPY_NOT_AVAILABLE` |
| POST | `/api/admin/loans/return` | 管理员 | 还书结案（`copyCode`） | `E_NOT_FOUND`、`E_INVALID_STATE` |
| POST | `/api/admin/loans/renew` | 管理员 | 代办续借（`copyCode`） | `E_NOT_FOUND`、`E_INVALID_STATE`、`E_ACCOUNT_DISABLED`、三个冻结码、`E_RENEW_RESERVED`、`E_RENEW_LIMIT` |
| POST | `/api/reader/loans/:id/renew` | 读者 | 自助续借（本人） | `E_NOT_FOUND`、`E_FORBIDDEN`、`E_INVALID_STATE`、`E_ACCOUNT_DISABLED`、三个冻结码、`E_RENEW_RESERVED`、`E_RENEW_LIMIT` |
| GET | `/api/admin/loans` | 管理员 | 借阅记录筛选与分页 | `E_VALIDATION` |
| GET | `/api/admin/loans/:id` | 管理员 | 借阅详情（含快照） | `E_NOT_FOUND` |
| GET | `/api/reader/loans` | 读者 | 我的借阅（仅本人） | `E_FORBIDDEN` |
| GET | `/api/reader/loans/:id` | 读者 | 我的借阅详情（他人 → 越权） | `E_NOT_FOUND`、`E_FORBIDDEN` |

### DES-44 预约与取书接口

| 方法 | 路径 | 调用者 | 说明 | 可能原因码 |
| --- | --- | --- | --- | --- |
| POST | `/api/reader/reservations` | 读者 | 下单（`biblioId`） | `E_NOT_FOUND`、`E_ACCOUNT_DISABLED`、三个冻结码、`E_RESERVATION_LIMIT`、`E_RESERVATION_NOT_ALLOWED`、`E_RESERVATION_DUPLICATE` |
| POST | `/api/admin/reservations` | 管理员 | 代读者下单 | 同上 + `E_NOT_FOUND` |
| GET | `/api/reader/reservations` | 读者 | 我的预约（含位次与截止日） | `E_FORBIDDEN` |
| POST | `/api/reader/reservations/:id/cancel` | 读者 | 取消本人预约 | `E_NOT_FOUND`、`E_FORBIDDEN`、`E_INVALID_STATE` |
| GET | `/api/admin/reservations` | 管理员 | 预约管理列表 | `E_VALIDATION` |
| POST | `/api/admin/reservations/:id/cancel` | 管理员 | 取消/释放（含顺延） | `E_NOT_FOUND`、`E_INVALID_STATE` |
| POST | `/api/admin/pickups` | 管理员 | 预约取书（`reservationId` 或 `copyCode` + `cardNo`） | `E_NOT_FOUND`、`E_ACCOUNT_DISABLED`、`E_HOLD_NOT_READY`、`E_HOLD_EXPIRED`、`E_INVALID_STATE`、`E_LOAN_LIMIT`、`E_FORBIDDEN` |

### DES-45 罚款、损坏丢失与通知接口

| 方法 | 路径 | 调用者 | 说明 | 可能原因码 |
| --- | --- | --- | --- | --- |
| GET | `/api/admin/fines` | 管理员 | 罚款列表（证件号、状态筛选）+ 合计 | `E_VALIDATION` |
| POST | `/api/admin/fines/:id/payoff` | 管理员 | 核销 | `E_NOT_FOUND`、`E_FINE_ALREADY_PAID` |
| GET | `/api/reader/fines` | 读者 | 我的罚款 | `E_FORBIDDEN` |
| POST | `/api/admin/copies/:id/damage` | 管理员 | 登记损坏（关联借阅可空） | `E_NOT_FOUND`、`E_INVALID_STATE` |
| POST | `/api/admin/damages/:id/resolve` | 管理员 | 损坏标记置已处理 | `E_NOT_FOUND`、`E_INVALID_STATE` |
| POST | `/api/admin/copies/:id/lost` | 管理员 | 登记丢失（含预约两分支与处置摘要） | `E_NOT_FOUND`、`E_INVALID_STATE` |
| POST | `/api/admin/copies/:id/found` | 管理员 | 找回 | `E_NOT_FOUND`、`E_INVALID_STATE` |
| GET | `/api/reader/notifications` | 读者 | 通知列表（未读筛选、分页） | `E_FORBIDDEN` |
| POST | `/api/reader/notifications/:id/read` | 读者 | 标记单条已读 | `E_NOT_FOUND`、`E_FORBIDDEN` |
| POST | `/api/reader/notifications/read-all` | 读者 | 全部标为已读 | `E_FORBIDDEN` |

### DES-46 规则参数与统计报表接口

| 方法 | 路径 | 调用者 | 说明 | 可能原因码 |
| --- | --- | --- | --- | --- |
| GET | `/api/admin/rule-params` | 管理员 | 三类读者规则 + 日罚款单价 | `E_SESSION_EXPIRED` |
| PUT | `/api/admin/rule-params` | 管理员 | 保存（立即生效；单事务覆盖 7 项参数） | `E_PARAM_RANGE`、`E_VALIDATION` |
| GET | `/api/admin/reports/loan-rank` | 管理员 | 借阅量排行（图书 / 分类） | — |
| GET | `/api/admin/reports/collection` | 管理员 | 馆藏概况与分类分布 | — |
| GET | `/api/admin/reports/reader-activity` | 管理员 | 读者活跃度 Top 10（脱敏证件号） | — |

### DES-47 域事件与站内通知生成

| 事件 | 触发动作 | 通知类型 | 写入时机 | 关联 |
| --- | --- | --- | --- | --- |
| E1 预约到书 | 还书/顺延锁定队首 | 预约到书 | 与锁定同事务 | 预约 + 副本 + 保留截止日 |
| E2 到书副本变更 | 锁定副本丢失、可顶替改挂 | 到书副本变更 | 与丢失登记同事务 | 预约 + 新副本编号 + 馆藏位置 + 原截止日 |
| E3 预约失效 | 到期未取 / 锁定副本丢失不可顶替 | 预约失效 | 与状态变更同事务 | 预约 + 书目 |

- **取舍**：不引入消息队列、outbox 或事件表。理由：通知必须与业务动作同事务（NFR-04），单机无外部消费者，进程内函数调用即可满足；失败路径是「业务回滚 → 通知不产生」，与上游 REQ-28 规则⑤一致。
- 通知正文由 `messages.ts` 的固定模板 + 业务参数生成，不含用户自由文本；E2 与 E1 可针对同一预约先后产生，因此 `notification` 不设（类型，预约 ID）唯一约束。

### DES-48 原因码与提示模板落地

- 统一异常类型 `AppError { code, branch, params, field? }`；`code` 类型为联合枚举，取值即上游表 A-1 的 25 个码（编译期阻止自造码）。
- `messages.ts` 按「码 + 分支」映射表 A-3 模板（如 `E_COPY_NOT_AVAILABLE` 分「被他人预约锁定」与「副本非在馆/并发占用」两分支；`E_INVALID_STATE` 分「无未结借阅的还书」「非法迁移/重复丢失」「预约非活动状态」「取书所指副本非锁定副本」四分支；`E_NOT_FOUND` 用 `{对象名称}` 参数区分对象）。模板与上游表 A-3 逐条同文，不在前端复制文案。
- 一次请求只返回第一个命中的码；冻结场景可另在 `details.freezeReasons` 附全部原因供页面展示，但 `code` 仍为顺序首个。
- 未捕获异常：统一 500，写运行日志（含堆栈，仅日志文件，不回响应）。
- 日志脱敏：不写口令、会话令牌、Cookie；证件号在日志中以 `****` + 后 4 位出现。

## 6. 数据设计

### DES-60 数据模型总览

```
admin_account(1)           sys_config(1)        rule_param(3)
reader(1) ──< session(n)                         category(1) ──< biblio(n)
biblio(1) ──< copy(n) ──< loan(n) ── 0..1 fine
reader(1) ──< loan(n)  ;  reader(1) ──< reservation(n) ── 0..1 locked copy
reader(1) ──< notification(n) ; biblio(1) ──< reservation(n)
```

全部数据落单文件 SQLite（`data/library.db`，WAL 模式，`foreign_keys=ON`）；业务记录不做物理删除（报表需全量历史口径）。

### DES-61 物理表结构

| 表 | 关键列（类型，约束） |
| --- | --- |
| `admin_account` | `id` PK、`username` TEXT UNIQUE NOT NULL、`password_hash` TEXT NOT NULL、`cred_version` INTEGER NOT NULL DEFAULT 0、`must_change_pwd` INTEGER NOT NULL DEFAULT 1、`failed_count` INTEGER NOT NULL DEFAULT 0、`locked_until` TEXT NULL、`last_login_at` TEXT NULL |
| `reader` | `id` PK、`name` TEXT NOT NULL、`card_no_norm` TEXT UNIQUE NOT NULL（去首尾空白 + 半角大写，4–32 位）、`card_no_display` TEXT NOT NULL、`reader_type` TEXT NOT NULL CHECK ∈ {学生,教师,其他读者}、`contact` TEXT NULL、`status` TEXT NOT NULL CHECK ∈ {正常,停用}、`password_hash` TEXT NOT NULL、`cred_version` INTEGER NOT NULL DEFAULT 0、`must_change_pwd` INTEGER NOT NULL DEFAULT 1、`failed_count` INTEGER NOT NULL DEFAULT 0、`locked_until` TEXT NULL、`created_at` TEXT NOT NULL |
| `rule_param` | `reader_type` PK、`loan_limit` INTEGER NOT NULL、`loan_days` INTEGER NOT NULL、`max_renew` INTEGER NOT NULL、`renew_days` INTEGER NOT NULL、`reserve_limit` INTEGER NOT NULL、`hold_days` INTEGER NOT NULL |
| `sys_config` | `id` PK CHECK(id=1)、`fine_unit_fen` INTEGER NOT NULL（初始 10，下限 1） |
| `category` | `id` PK、`name` TEXT UNIQUE NOT NULL、`enabled` INTEGER NOT NULL DEFAULT 1 |
| `biblio` | `id` PK、`title` TEXT NOT NULL、`isbn` TEXT NULL（不唯一）、`author` TEXT NULL、`publisher` TEXT NULL、`pub_year` INTEGER NULL、`category_id` INTEGER NOT NULL REFERENCES category、`summary` TEXT NULL、`status` TEXT NOT NULL CHECK ∈ {正常,已注销}、`created_at` TEXT NOT NULL |
| `copy` | `id` PK、`copy_code` TEXT UNIQUE NOT NULL、`biblio_id` INTEGER NOT NULL REFERENCES biblio、`location` TEXT NOT NULL、`status` TEXT NOT NULL CHECK ∈ {在馆,借出,预约保留,下架,丢失}、`damage_flag` TEXT NOT NULL DEFAULT '无' CHECK ∈ {无,未处理,已处理}、`damage_loan_id` INTEGER NULL REFERENCES loan、`created_at` TEXT NOT NULL |
| `loan` | `id` PK、`biblio_id` NOT NULL、`copy_id` NOT NULL REFERENCES copy、`reader_id` NOT NULL REFERENCES reader、`loan_date` TEXT NOT NULL、`due_date` TEXT NOT NULL、`return_date` TEXT NULL、`close_type` TEXT NOT NULL CHECK ∈ {在借,已归还,丢失结案}、`closed_at` TEXT NULL、`snap_loan_days` INTEGER NOT NULL、`snap_max_renew` INTEGER NOT NULL、`snap_renew_days` INTEGER NOT NULL、`remaining_renew` INTEGER NOT NULL、`renewed_count` INTEGER NOT NULL DEFAULT 0、`overdue_days_closed` INTEGER NULL、`created_at` TEXT NOT NULL |
| `reservation` | `id` PK、`biblio_id` NOT NULL、`reader_id` NOT NULL、`status` TEXT NOT NULL CHECK ∈ {排队中,已到书待取,已完成,已取消,已失效}、`created_at` TEXT NOT NULL、`snap_hold_days` INTEGER NOT NULL、`ready_date` TEXT NULL、`hold_deadline` TEXT NULL、`locked_copy_id` INTEGER NULL REFERENCES copy、`terminal_reason` TEXT NULL CHECK ∈ {到期未取,锁定副本丢失,读者主动取消,管理员取消,读者账号停用}、`terminal_at` TEXT NULL |
| `fine` | `id` PK、`loan_id` INTEGER UNIQUE NOT NULL REFERENCES loan、`reader_id` NOT NULL、`overdue_days` INTEGER NOT NULL、`snap_unit_fen` INTEGER NOT NULL、`amount_fen` INTEGER NOT NULL、`status` TEXT NOT NULL CHECK ∈ {待缴,已缴}、`created_at` TEXT NOT NULL、`paid_at` TEXT NULL、`paid_by` INTEGER NULL |
| `notification` | `id` PK、`reader_id` NOT NULL、`type` TEXT NOT NULL CHECK ∈ {预约到书,到书副本变更,预约失效}、`title` TEXT NOT NULL、`body` TEXT NOT NULL、`reservation_id` INTEGER NULL、`biblio_id` INTEGER NULL、`is_read` INTEGER NOT NULL DEFAULT 0、`created_at` TEXT NOT NULL |
| `session` | `id` PK、`subject_type` TEXT NOT NULL CHECK ∈ {admin,reader}、`subject_id` INTEGER NOT NULL、`token_hash` TEXT UNIQUE NOT NULL、`cred_version` INTEGER NOT NULL、`last_active_at` TEXT NOT NULL、`expires_at` TEXT NOT NULL |

### DES-62 约束、索引与查询口径

**唯一与不变式（NFR-06、NFR-05）**

| 不变式 | 落地 |
| --- | --- |
| 副本编号全局唯一、登录名唯一、分类名唯一、管理员用户名唯一 | 表级 `UNIQUE` |
| 一条借阅至多一条罚款 | `fine.loan_id UNIQUE` |
| 同一副本同一时刻至多一条未结借阅 | 部分唯一索引 `UNIQUE(copy_id) WHERE close_type='在借'` |
| 同一读者对同一书目至多一条有效预约 | 部分唯一索引 `UNIQUE(reader_id, biblio_id) WHERE status IN ('排队中','已到书待取')` |
| 一个「预约保留」副本至多锁一条「已到书待取」预约 | 部分唯一索引 `UNIQUE(locked_copy_id) WHERE locked_copy_id IS NOT NULL AND status='已到书待取'` |
| 非空约束 | 上游 7.1 标注「必有」的字段一律 `NOT NULL`；可空时间列穷举：`loan.return_date`/`closed_at`、`reservation.ready_date`/`hold_deadline`/`terminal_at`、`fine.paid_at`、账号 `locked_until`、`session.expires_at`；有值即合法日期/时间戳（写入前统一格式化） |
| 通知不设（类型，关联预约）唯一约束 | 显式不建该索引 |

**索引（DES-85 性能支撑）**：`biblio(status, title, id)`、`copy(biblio_id, status, damage_flag)`、`loan(reader_id, close_type)`、`loan(copy_id, close_type)`、`loan(loan_date, id)`、`reservation(biblio_id, status, created_at, id)`、`reservation(reader_id, status)`、`fine(reader_id, status)`、`notification(reader_id, created_at)`、`session(subject_type, subject_id)`。

**查询口径**：检索用 `LIKE` 参数化 + 索引覆盖排序字段；`in_library` 与 `available_copy_count` 用同一聚合子查询统计；冻结判定用三条 `EXISTS`（`loan` 未结且 `due_date < today`；`fine` 待缴；`copy.damage_flag='未处理'` 且关联读者）；报表用单条聚合 SQL，避免逐行查询。

### DES-63 初始化、启动与定时任务

| 项 | 约定 |
| --- | --- |
| 启动 | `npm run start`：建目录与库文件 → 执行 `schema.sql`（`CREATE TABLE IF NOT EXISTS`）→ 若为初始库则 `seed.ts` 事务内写初始化数据 → 构建用户端与管理端两份实例 → 分别监听 `127.0.0.1:8080`（用户端，启动定时任务）与 `127.0.0.1:8081`（管理端）→ 控制台打印两端访问地址、初始管理员用户名与一次性初始口令 |
| 初始化数据（REQ-32） | 1 条 `admin_account`（`username=admin`，`cred_version=0`，`must_change_pwd=1`）；3 条 `rule_param`（学生 10/30/1/30/3/3、教师 20/60/2/30/5/5、其他读者 5/15/1/15/2/3）；1 条 `sys_config`（`fine_unit_fen=10`）；预置基础分类字典（文学、科技、历史、艺术、教育、其他）。**不写任何示例书目/副本/读者** |
| 初始化原子性 | 全部建表与初始化在同一事务；任一步失败即回滚并无初始状态残留（REQ-32 失败反馈） |
| 初始口令 | 启动时随机生成一次性口令，仅打印一次，不写日志文件（NFR-16）；口令为初始状态 → 首次登录强制改密 |
| 定时任务 | 每日一次（本地时区 00:10）扫描 `reservation.status='已到书待取' AND hold_deadline < today`；进程启动时先补扫一次以覆盖停机期间的漏扫（NFR-10 补扫）；处理逻辑与手工失效共用同一 service，条件写保证幂等 |
| 并发防重 | 进程内单飞标志 + 预约状态条件写（`status='已到书待取'` → `'已失效'` 且 `changes===1`），重复扫描不重复发通知、不重复顺延 |
| 留存 | 业务表不物理删除；重置方式仅「删除 `data/library.db*` 后重跑同一条命令」（O-08 不做页面化备份） |

### DES-64 时钟与日期口径

- `domain/clock.ts` 是系统唯一时间来源，导出 `now()`（时间戳）与 `today()`（本地日历日 `YYYY-MM-DD`）；业务层不得直接调用 `Date`。
- 生产实现取系统本地时区日历日；验收环境可通过环境变量 `LIB_FIXED_NOW` 注入固定时刻（NFR-19、DEC-09⑤），仅用于构造锁定 15 分钟、保留截止日、跨日与跨年场景。
- 日期运算全部走 `domain/date.ts` 的日期字符串算术（自然日 +N，不作月/30 天折算）：`due = loan_date + loan_days`、`new_due = due + renew_days`、`hold_deadline = ready_date + hold_days`、`overdue = max(0, ref − due)`；`ref` 在借取 `today()`，结案取结案日。
- 边界：`today() <= hold_deadline` 可取书（截止日当天 24:00 前有效），`today() > hold_deadline` 判 `E_HOLD_EXPIRED`；`today() > due_date` 即逾期（应还日当天归还不算逾期）。

## 7. 核心时序

### DES-70 时序通则

1. guard 完成鉴权与授权后调用 service；service 内部固定执行「开启 `BEGIN IMMEDIATE` → 按条款顺序校验（先读后写）→ 条件写状态 → 写关联记录/通知 → `COMMIT`」。
2. 任一校验失败或条件写 `changes !== 1` 即抛 `AppError` 并在 `finally` 回滚；失败不留下部分写入（NFR-04）。
3. 顺序片段（借出/续借/预约下单/取书）一律「先冻结、后上限」，冻结内部「逾期 → 欠费 → 损坏」；取书是唯一不查冻结的动作（DEC-02）。
4. 所有状态推进使用 `WHERE id=? AND status='<期望状态>'`；并发败者返回该场景既有码（DES-79）。

### DES-71 借出时序（REQ-15）

```
route → guard(admin)
service.checkout(cardNo, copyCode):
  BEGIN IMMEDIATE
   reader = repo.findByCardNo(norm(cardNo))        -- 无 → E_NOT_FOUND
   reader.status != '正常'                          -- → E_ACCOUNT_DISABLED
   freeze = domain.freezeOf(reader, today())        -- 逾期/欠费/损坏 顺序取首个
   if freeze != null → E_FROZEN_*（details 附全部原因）
   rule = repo.ruleParam(reader.reader_type)
   open = repo.countOpenLoans(reader.id); open >= rule.loan_limit → E_LOAN_LIMIT
   copy = repo.findCopyByCode(copyCode)             -- 无 → E_NOT_FOUND
   copy.status != '在馆' 或 copy.damage_flag='未处理' → E_COPY_NOT_AVAILABLE
   n = repo.markCopyBorrowed(copy.id)               -- WHERE status='在馆' AND damage_flag<>'未处理'
   n != 1 → E_COPY_NOT_AVAILABLE
   repo.insertLoan(snapshot=rule, due=today()+rule.loan_days, remaining=rule.max_renew)
  COMMIT
```

### DES-72 还书结案时序（REQ-16、REQ-21、REQ-24、DEC-01）

```
service.returnBook(copyCode):
  BEGIN IMMEDIATE
   copy = findByCode(copyCode)                      -- 无 → E_NOT_FOUND
   loan = findOpenLoanByCopy(copy.id)               -- 无 → E_INVALID_STATE（无未结借阅/重复还书）
   n = closeLoan(loan.id, return_date=today())      -- WHERE close_type='在借'
   n != 1 → E_INVALID_STATE
   od = max(0, today() - loan.due_date)
   if od > 0: unit = sysConfig().fine_unit_fen
              insertFine(loan.id, od, unit, od*unit)  -- UNIQUE(loan_id) 兜底
   queue = findReservations(biblio, '排队中', orderBy created_at,id)
   if queue 非空:
       r = queue[0]; ready = today(); deadline = ready + r.snap_hold_days
       markCopy(copy, '预约保留'); lockReservation(r, copy, ready, deadline)
       insertNotification(r.reader_id, '预约到书', ...)
   else: markCopy(copy, '在馆')
  COMMIT
```

### DES-73 续借时序（REQ-17）

```
service.renew(actor, loanId | copyCode):
  BEGIN IMMEDIATE
   loan = 定位记录                                  -- 无 → E_NOT_FOUND
   读者自助且 loan.reader_id != actor.id → E_FORBIDDEN
   loan.close_type != '在借' → E_INVALID_STATE
   reader.status != '正常' → E_ACCOUNT_DISABLED
   freeze(reader, today()) → E_FROZEN_*（首个）
   exists reservation(biblio, IN ('排队中','已到书待取')) → E_RENEW_RESERVED
   loan.remaining_renew <= 0 → E_RENEW_LIMIT
   n = repo.extendDue(loan.id, loan.due_date + loan.snap_renew_days,
                      remaining_renew = remaining_renew - 1)
        -- WHERE id=? AND close_type='在借' AND remaining_renew > 0
   n != 1 → E_RENEW_LIMIT
  COMMIT
```

### DES-74 预约下单时序（REQ-20）

```
service.reserve(readerId, biblioId):
  BEGIN IMMEDIATE
   reader / biblio 存在                              -- 无 → E_NOT_FOUND
   reader.status != '正常' → E_ACCOUNT_DISABLED
   freeze(reader, today()) → E_FROZEN_*
   rule = ruleParam(reader.type)
   countActiveReservations(reader) >= rule.reserve_limit → E_RESERVATION_LIMIT
   exists 可借副本(biblio: status='在馆' AND damage_flag<>'未处理') → E_RESERVATION_NOT_ALLOWED
   exists 有效预约(reader,biblio) → E_RESERVATION_DUPLICATE
   exists 未还借阅(reader,biblio) → E_RESERVATION_NOT_ALLOWED（分支=本人已借阅）
   insertReservation(status='排队中', snap_hold_days=rule.hold_days, created_at=now())
     -- 部分唯一索引兜底并发重复
  COMMIT
```

### DES-75 预约取书时序（REQ-22、DEC-02）

```
service.pickup(copyCode? , reservationId?, cardNo?):
  BEGIN IMMEDIATE
   r = 定位预约（按 id 或 copy 的锁定关系 + 读者）    -- 无 → E_NOT_FOUND
   reader.status != '正常' → E_ACCOUNT_DISABLED
   r.status = '排队中' → E_HOLD_NOT_READY
   r.status 终态 → E_INVALID_STATE
   today() > r.hold_deadline → 事务内执行到期失效处置后返回 E_HOLD_EXPIRED
   copy.id != r.locked_copy_id → E_INVALID_STATE（分支=非锁定副本）
   -- 不校验冻结（DEC-02）
   rule = ruleParam(reader.type); open = countOpenLoans(reader)
   open >= rule.loan_limit → E_LOAN_LIMIT
   n = markCopyBorrowed(copy.id); n != 1 → E_INVALID_STATE
   m = closeReservation(r.id, '已完成', terminal_reason=NULL)  -- WHERE status='已到书待取'
   m != 1 → E_INVALID_STATE
   insertLoan(snapshot=rule, due=today()+rule.loan_days)
  COMMIT
```

### DES-76 到期失效与顺延时序（REQ-23、NFR-10）

```
cron.dailySweep():
  for r in findReservations(status='已到书待取', hold_deadline < today()):
     BEGIN IMMEDIATE
       n = setReservationStatus(r.id, '已失效', reason='到期未取')
       if n != 1: ROLLBACK; continue        -- 已被取书/取消长驱动器抢先，跳过
       insertNotification(r.reader_id, '预约失效', ...)
       advanceQueue(r.biblio_id, releasedCopy=r.locked_copy_id, ready=today())
           -- 有下一位：锁定副本改挂该预约、重新起算 hold_deadline、写「预约到书」
           -- 无人：副本回「在馆」
     COMMIT
  写运行日志（扫描条数、成功条数、失败条数）
```

### DES-77 丢失登记与预约两分支时序（REQ-27、DEC-06、DEC-07）

```
service.registerLost(copyId):
  BEGIN IMMEDIATE
   copy = findById(copyId)                           -- 无 → E_NOT_FOUND
   copy.status = '丢失' → E_INVALID_STATE（重复登记）
   若存在未结借阅: closeLoan('丢失结案', closed_at=today())
                    od=max(0, today()-due); od>0 → insertFine(od, 当前单价)
   若 copy.status='预约保留' 且锁定 r（status='已到书待取'）:
       alt = 同书目 status='在馆' AND damage_flag<>'未处理' 中 copy_code 最小者
       if alt 存在: markCopy(alt,'预约保留'); updateReservationLock(r, alt.id)  -- 日期不变
                    insertNotification(reader,'到书副本变更', 含新副本/位置/原截止日)
       else: setReservationStatus(r,'已失效', reason='锁定副本丢失')
             insertNotification(reader,'预约失效', ...)
             -- 其余「排队中」保持排队
   setCopyStatus(copy, '丢失')
  返回处置摘要
  COMMIT
```

### DES-78 账号停用与凭据版本时序（REQ-02、REQ-04、REQ-12、DEC-05）

```
停用：BEGIN IMMEDIATE
        updateReaderStatus('停用'); deleteSessions(reader)
        for r in 该读者「已到书待取」: setReservationStatus(r,'已取消', reason='读者账号停用');
                                       advanceQueue(releasedCopy=r.locked_copy_id, ready=today())
        setReservationsStatus('已取消', reason='读者账号停用') for 其余「排队中」
      COMMIT
改密（本人）：BEGIN IMMEDIATE
        update password_hash, must_change_pwd=0, cred_version=cred_version+1
        update 当前 session.cred_version = 新值（当前会话继续有效）
      COMMIT
管理员重置读者口令 / 命令行重置管理员口令：同事务 cred_version+1、清零失败与锁定、
        must_change_pwd=1；（读者口令重置时）删除该读者全部会话；脚本不触碰 session 与业务表
```

### DES-79 失败路径与回滚通则

| 场景 | 处置 |
| --- | --- |
| 校验失败（业务规则） | 抛 `AppError`，回滚，返回对应码与表 A-3 文案 |
| 条件写 `changes !== 1`（并发败者） | 回滚，按场景返回既有码：借出 `E_COPY_NOT_AVAILABLE`；取书/取消/预约状态冲突 `E_INVALID_STATE`；核销 `E_FINE_ALREADY_PAID` |
| 唯一约束冲突 | 捕获约束名映射既有码：`E_DUPLICATE_COPY`、`E_DUPLICATE_CARD`、`E_VALIDATION`（分类重名）、`E_RESERVATION_DUPLICATE`、`E_INVALID_STATE`（未结借阅/锁定冲突） |
| 数据库忙或不可写 | 写操作不重试，返回 409 类既有码并提示刷新；启动期不可写则启动失败并在控制台打印原因 |
| 未捕获异常 | 回滚，返回 500 通用文案；堆栈仅入运行日志 |

## 8. 安全与运维

### DES-80 口令与会话安全

- 口令：`crypto.scrypt`（N=16384、r=8、p=1、16 字节盐），存储格式 `scrypt$N$r$p$salt$hash`；校验用 `timingSafeEqual`；任何响应、日志、报表不出现明文口令（NFR-07）。
- 口令策略：长度 ≥ 8、同时含字母与数字、不得与当前口令相同；不合规返回 `E_VALIDATION`（表 A-3「新口令不合规」分支），**不计入登录失败次数**（REQ-03 规则⑤）。
- 会话：32 字节随机令牌（`crypto.randomBytes(32).toString('base64url')`），库内只存 `sha256(token)`；双站点按接收端口分别使用 Cookie `lib_reader_sid`（8080）与 `lib_admin_sid`（8081），单端口模式沿用 `lib_sid`（均 `HttpOnly`、`SameSite=Lax`、`Path=/`）；滑动 8 小时；退出、停用、口令变更按 DES-78 处理。
- 凭据版本：每次请求由 guard 以一次联表查询回库比对（`session.cred_version = account.cred_version`，不缓存），不一致返回 401 `E_SESSION_EXPIRED` 与中性文案「登录已失效，请重新登录」，不提示口令被重置。
- 失败锁定：按账号计数，5 次 / 15 分钟；第 5 次仍 `E_AUTH_FAILED`，锁定由同一事务写入；锁定期内即使口令正确也返回 `E_ACCOUNT_LOCKED`，不累加计数，不影响已登录会话。
- 管理员口令重置只经部署主机上的命令行脚本完成；Web 端不提供找回入口与接口（O-07、NFR-16）。

### DES-81 访问控制与数据隔离

- 入口分离：`/api/admin/*` 仅接受 `subject_type='admin'` 会话，`/api/reader/*` 仅接受 `reader`；不匹配 → `E_FORBIDDEN`。
- 数据归属：所有读者端查询在 SQL 层强制 `reader_id = session.subject_id`；按 id 访问时先归属校验再返回，越权统一 `E_FORBIDDEN`（不泄露对象是否存在）。
- 管理员不代读读者通知；读者不得调用任何管理端接口；匿名白名单仅检索与详情（DES-21）。
- 越权、未登录、未改密的判定顺序固定为 DES-21 的五步。

### DES-82 输入校验与注入防护

- 所有写接口以 JSON Schema（Fastify schema）定义必填、类型、长度、枚举与数值范围；失败返回 400 + `E_VALIDATION`（字段级 `field`），不写库；参数范围为 `E_PARAM_RANGE`（REQ-13）。
- 全部 SQL 使用 prepared statement 与占位符，禁止字符串拼接；`LIKE` 关键字转义 `%`、`_`。
- 输出以 React 默认转义渲染，不使用 `dangerouslySetInnerHTML`。
- 请求体中的 `due_date`、`overdue_days`、`amount_fen`、`status`、快照字段一律忽略（NFR-15）。
- 无文件上传、无数据导出、无批量导入接口（O-03）。

### DES-83 运行日志与隐私

- 日志写入 `data/logs/app.log`（按日文件）；字段：时间、级别、动作、主体类型与编号（管理员记用户名、读者记掩码证件号）、对象编号、结果码、耗时；不写口令、令牌、Cookie（NFR-10）。
- 必记动作：启动与初始化结果、登录失败与锁定、借出/还书/续借/取书、罚款生成与核销、损坏与丢失登记（含预约分支）、规则参数变更、定时任务执行结果、500 异常（含堆栈）。
- 初始管理员口令仅在启动控制台打印一次，不落日志。
- 不实现操作审计日志（O-05），仅保留上述运行日志。

### DES-84 部署、启动与运维

| 项 | 约定 |
| --- | --- |
| 启动 | `npm ci && npm run start`；控制台输出用户端 `http://127.0.0.1:8080` 与管理端 `http://127.0.0.1:8081` 地址、初始管理员用户名与一次性初始口令、首次登录须改密的提示 |
| 环境变量 | `PORT`（单端口模式监听端口，默认 8080；双站点模式固定 8080/8081）、`HOST`（默认 127.0.0.1）、`DB_PATH`（默认 `data/library.db`）、`TZ`（本地时区）、`LIB_FIXED_NOW`（仅验收注入时钟） |
| 口令重置脚本 | `npm run reset-admin-password -- --password <新口令>`（或交互输入）；独立连接 DB；白名单 SQL 只更新 `admin_account` 的 `password_hash`、`must_change_pwd=1`、`failed_count=0`、`locked_until=NULL`、`cred_version=cred_version+1`；不写 `session`、不读写业务表；口令不合规则规则拒绝修改并返回退出码 2；连接失败或参数缺失返回非零退出码并打印原因 |
| 定时任务 | 进程内每日 00:10 + 启动补扫；结果写运行日志；README 说明 |
| 重建/备份 | 重置 = 删除 `data/library.db*` 后重跑启动命令；备份 = 停机复制 `data/library.db`（不提供页面化备份恢复，O-08） |
| README 必含 | 环境要求、一条启动命令、初始管理员账号与首次改密说明、口令重置脚本用法与示例、每日定时任务说明、支持的浏览器版本、初始数据说明、已知不做项（O-01～O-08） |

### DES-85 性能与容量工程措施

- 容量前提：书目 5 万、副本 20 万、读者 5 千、借阅记录 50 万（NFR-03）；阈值：检索与借阅记录列表 ≤ 3 秒、报表 ≤ 10 秒、借出/还书/续借/取书 ≤ 1 秒（服务端接口响应）。
- 措施：索引覆盖筛选与排序（DES-62）；分页 `LIMIT/OFFSET` 且先做 `EXISTS`/计数聚合；写动作单事务只涉及少量行与 2～4 条辅助写；报表以单条聚合 SQL 计算（`GROUP BY biblio_id` / `category_id` / `reader_id` + `COUNT`），Top 10 在 SQL 内排序取前 10。
- 备选路径：若 50 万借阅量下报表超过 10 秒，则新增每日统计汇总表（不改接口契约、不新增原因码）；本期先不建，作为可切换的降级方案记录于此。
- 冷启动首轮单独记录、不计入判定（NFR-03）。

### DES-86 兼容性、易用性与可交付文档

- 浏览器：桌面 Chrome 与 Edge 的当前主版本及其前一主版本，分辨率不低于 1280×800；15 页布局不破版；不做移动端适配与 IE 兼容（NFR-11）。
- 分页与排序：全部列表默认 20 条并返回分页元信息；排序在各接口约定中明确，未明确按 `id ASC`（NFR-13）。
- 易用性：一屏完成借还取、提示后按钮保持可点、破坏性操作二次确认、提示为「原因 + 下一步建议」（NFR-18）。
- 测试：Vitest 覆盖 domain（日期口径、冻结顺序、状态迁移、校验顺序）；Supertest 覆盖 AC 关键路径与并发场景（同一副本并发借出、同一预约并发取书/取消、同一罚款并发核销、同一借阅并发续借）；smoke 脚本在固定数据集上计时并跑定时任务幂等校验；时钟注入覆盖跨日、锁定 15 分钟、保留截止日边界。

## 9. 需求映射

### DES-90 REQ → DES 映射总表

| REQ | DES | REQ | DES |
| --- | --- | --- | --- |
| REQ-01 | DES-31、DES-41、DES-80、DES-21 | REQ-18 | DES-34、DES-43、DES-62、DES-81 |
| REQ-02 | DES-31、DES-78、DES-80、DES-84 | REQ-19 | DES-34、DES-64、DES-61 |
| REQ-03 | DES-31、DES-41、DES-80、DES-64 | REQ-20 | DES-35、DES-44、DES-74、DES-22 |
| REQ-04 | DES-31、DES-78、DES-80、DES-81 | REQ-21 | DES-35、DES-47、DES-72、DES-76 |
| REQ-05 | DES-31、DES-41、DES-22、DES-80 | REQ-22 | DES-35、DES-44、DES-75、DES-79 |
| REQ-06 | DES-21、DES-81、DES-42 | REQ-23 | DES-35、DES-44、DES-76、DES-63 |
| REQ-07 | DES-33、DES-42、DES-61 | REQ-24 | DES-36、DES-72、DES-77、DES-61 |
| REQ-08 | DES-33、DES-42、DES-36、DES-77 | REQ-25 | DES-36、DES-45、DES-13 |
| REQ-09 | DES-33、DES-42、DES-48 | REQ-26 | DES-32、DES-34、DES-36、DES-70 |
| REQ-10 | DES-33、DES-42、DES-20、DES-62 | REQ-27 | DES-36、DES-45、DES-77、DES-79 |
| REQ-11 | DES-31、DES-41、DES-78、DES-80 | REQ-28 | DES-37、DES-45、DES-47 |
| REQ-12 | DES-31、DES-78、DES-35、DES-13 | REQ-29 | DES-37、DES-46、DES-85 |
| REQ-13 | DES-32、DES-46、DES-48、DES-82 | REQ-30 | DES-37、DES-46、DES-85 |
| REQ-14 | DES-32、DES-61、DES-71、DES-74 | REQ-31 | DES-37、DES-46、DES-85 |
| REQ-15 | DES-34、DES-43、DES-71、DES-13 | REQ-32 | DES-12、DES-63、DES-84、DES-10 |
| REQ-16 | DES-34、DES-43、DES-72、DES-13 | REQ-33 | DES-20、DES-21、DES-22 |
| REQ-17 | DES-34、DES-43、DES-73、DES-79 | | |

### DES-91 DES 全量索引（覆盖条款）

| DES | 名称 | 覆盖条款 |
| --- | --- | --- |
| DES-01 | 文档信息与上游基线 | 全文基线（REQ-01～REQ-33、NFR-01～NFR-19） |
| DES-02 | 设计目标与约束承接 | NFR-01、NFR-02、REQ-32、O-01～O-08 |
| DES-03 | 设计原则与关键取舍 | DEC-01～DEC-11、NFR-04、NFR-09、NFR-18 |
| DES-04 | 设计编号与文档约定 | 全文 |
| DES-10 | 技术选型与取舍 | NFR-01、NFR-02、NFR-17、REQ-32 |
| DES-11 | 分层结构 | NFR-02、NFR-08 |
| DES-12 | 部署形态与仓库结构 | REQ-32、NFR-01、NFR-16 |
| DES-13 | 事务与并发控制 | NFR-04、NFR-05、DEC-04 |
| DES-20 | 页面清单与路由 | REQ-33、NFR-11、DEC-05 |
| DES-21 | 路由守卫与访问控制 | REQ-06、REQ-33、NFR-08、REQ-04 |
| DES-22 | 关键交互约定 | NFR-12、NFR-13、NFR-18、DEC-09、DEC-11 |
| DES-30 | 模块总表与依赖方向 | REQ-01～REQ-33（结构）、NFR-04 |
| DES-31 | 认证与账号模块 | REQ-01～REQ-06、REQ-11、REQ-12 |
| DES-32 | 规则参数与快照模块 | REQ-13、REQ-14、REQ-26、NFR-09 |
| DES-33 | 馆藏与检索模块 | REQ-07～REQ-10 |
| DES-34 | 借阅模块 | REQ-15～REQ-19、REQ-26 |
| DES-35 | 预约模块 | REQ-20～REQ-23 |
| DES-36 | 罚款与损坏丢失模块 | REQ-24～REQ-27 |
| DES-37 | 通知与报表模块 | REQ-28～REQ-31 |
| DES-40 | API 通用约定 | NFR-08、NFR-12、NFR-13、NFR-15 |
| DES-41 | 认证与账号接口 | REQ-01～REQ-06、REQ-11、REQ-12 |
| DES-42 | 馆藏与检索接口 | REQ-06～REQ-10 |
| DES-43 | 借阅与借阅记录接口 | REQ-15～REQ-19 |
| DES-44 | 预约与取书接口 | REQ-20～REQ-23 |
| DES-45 | 罚款、损坏丢失与通知接口 | REQ-24～REQ-28 |
| DES-46 | 规则参数与统计报表接口 | REQ-13、REQ-14、REQ-29～REQ-31 |
| DES-47 | 域事件与站内通知生成 | REQ-21、REQ-23、REQ-27、REQ-28、NFR-04 |
| DES-48 | 原因码与提示模板落地 | DEC-04、DEC-09、NFR-12、NFR-18、REQ-16、REQ-22 |
| DES-60 | 数据模型总览 | REQ-07～REQ-31、NFR-06 |
| DES-61 | 物理表结构 | REQ-14、REQ-24、REQ-31、NFR-06、NFR-07 |
| DES-62 | 约束、索引与查询口径 | NFR-05、NFR-06、NFR-13、NFR-03 |
| DES-63 | 初始化、启动与定时任务 | REQ-32、REQ-23、NFR-10、NFR-19 |
| DES-64 | 时钟与日期口径 | NFR-14、NFR-19、DEC-06、DEC-09 |
| DES-70 | 时序通则 | NFR-04、NFR-05、REQ-26 |
| DES-71 | 借出时序 | REQ-15、NFR-05、REQ-14 |
| DES-72 | 还书结案时序 | REQ-16、REQ-21、REQ-24、DEC-01 |
| DES-73 | 续借时序 | REQ-17、NFR-14 |
| DES-74 | 预约下单时序 | REQ-20、REQ-14 |
| DES-75 | 预约取书时序 | REQ-22、DEC-02 |
| DES-76 | 到期失效与顺延时序 | REQ-23、NFR-10 |
| DES-77 | 丢失登记与预约两分支时序 | REQ-27、DEC-06、DEC-07 |
| DES-78 | 账号停用与凭据版本时序 | REQ-02、REQ-04、REQ-11、REQ-12、DEC-05 |
| DES-79 | 失败路径与回滚通则 | NFR-04、NFR-05、NFR-15、DEC-04 |
| DES-80 | 口令与会话安全 | NFR-07、REQ-03、DEC-03、DEC-05 |
| DES-81 | 访问控制与数据隔离 | NFR-08、REQ-06 |
| DES-82 | 输入校验与注入防护 | NFR-15、REQ-13、REQ-09 |
| DES-83 | 运行日志与隐私 | NFR-10、NFR-16、O-05 |
| DES-84 | 部署、启动与运维 | REQ-02、REQ-32、NFR-16、NFR-17、NFR-19、O-08 |
| DES-85 | 性能与容量工程措施 | NFR-03、NFR-13 |
| DES-86 | 兼容性、易用性与可交付文档 | NFR-11、NFR-17、NFR-18 |
| DES-90 | REQ → DES 映射总表 | REQ-01～REQ-33 |
| DES-91 | DES 全量索引 | 全文 |
| DES-92 | NFR → DES 映射 | NFR-01～NFR-19 |
| DES-93 | DEC → DES 落实索引 | DEC-01～DEC-11 |
| DES-94 | 不做项与范围边界索引 | O-01～O-08 |
| DES-95 | 版本与修订记录 | 全文 |
| DES-96 | 上游版本对照与依赖锁清单 | NFR-02、NFR-17 |
| DES-97 | 附录：原因码落地、默认参数与术语 | REQ-13、REQ-24、DEC-04 |

### DES-92 NFR → DES 映射

| NFR | DES | NFR | DES |
| --- | --- | --- | --- |
| NFR-01 | DES-10、DES-12、DES-84 | NFR-11 | DES-20、DES-86 |
| NFR-02 | DES-10、DES-11、DES-96 | NFR-12 | DES-22、DES-48、DES-40 |
| NFR-03 | DES-62、DES-85 | NFR-13 | DES-22、DES-40、DES-86 |
| NFR-04 | DES-13、DES-70、DES-79 | NFR-14 | DES-64、DES-73 |
| NFR-05 | DES-13、DES-62、DES-79 | NFR-15 | DES-40、DES-82 |
| NFR-06 | DES-60、DES-61、DES-62 | NFR-16 | DES-12、DES-83、DES-84 |
| NFR-07 | DES-61、DES-80、DES-78 | NFR-17 | DES-10、DES-84、DES-86、DES-96 |
| NFR-08 | DES-11、DES-21、DES-81 | NFR-18 | DES-22、DES-48、DES-86 |
| NFR-09 | DES-32、DES-46 | NFR-19 | DES-63、DES-64、DES-84 |
| NFR-10 | DES-63、DES-76、DES-83 | | |

### DES-93 DEC → DES 落实索引

| DEC | 结论要点 | 落实位置 |
| --- | --- | --- |
| DEC-01 | 罚款只在结案时一次性生成；冻结三条件实时重算、借期内只派生逾期天数 | DES-03(P6)、DES-32、DES-34、DES-36、DES-61、DES-64、DES-72、DES-77、DES-79 |
| DEC-02 | 取书不查冻结、仍查上限 | DES-34、DES-35、DES-70、DES-75、DES-81 |
| DEC-03 | 保留首登强制改密 + 本机命令行口令重置脚本 | DES-31、DES-80、DES-84、DES-94 |
| DEC-04 | 最小码表 + 映射表路线，不新增并发专用码 | DES-03(P3/P9)、DES-13、DES-48、DES-79、DES-97 |
| DEC-05 | 整数凭据版本 + 每次请求回库比对；读者首登与重置后强制改密；15 页含 R-6 | DES-20、DES-21、DES-31、DES-78、DES-80、DES-61 |
| DEC-06 | 丢失两分支 + 删除书目级占位 + 维持 +N 口径 | DES-33、DES-34、DES-36、DES-64、DES-71、DES-77 |
| DEC-07 | 不可顶替分支置「已失效」+ 预约失效通知，不退回排队 | DES-35、DES-36、DES-61、DES-77 |
| DEC-08 | 读者活跃度以 REQ-31 为基线，仅增证件号脱敏，排除汇总指标 | DES-22(C-7)、DES-37、DES-46 |
| DEC-09 | 排除损坏未处理 + 副本归属走 `E_INVALID_STATE` + 二分文案 + 按钮可点 + 时钟可注入 | DES-03(P2)、DES-22、DES-31、DES-33、DES-48、DES-64、DES-75 |
| DEC-10 | NFR 载体与提示模板单一来源、非空约束与可空时间穷举、保留 1280×800 | DES-22、DES-48、DES-61、DES-62、DES-84、DES-86、DES-97 |
| DEC-11 | 终态原因单一字段与值域、预约与并发用例前提可构造、脱敏掩码恒 4 个 `*` | DES-22(C-7)、DES-35、DES-37、DES-61、DES-75、DES-79 |

### DES-94 不做项与范围边界索引

| 不做项 | 设计处置 |
| --- | --- |
| O-01 罚款阶梯/减免/撤销核销/差异化单价/罚款报表/欠费导出 | 罚款无减免与撤销接口；单价单一全局参数；不建台账报表与导出接口（DES-36、DES-46） |
| O-02 损坏丢失赔偿金计算 | 仅登记损坏标记与丢失状态（DES-36、DES-61） |
| O-03 批量导入/导出/自定义时间区间/首页仪表盘/活跃度汇总指标 | 无导入导出接口、无上传能力；报表口径固定（DES-37、DES-82） |
| O-04 邮件短信/移动端/条码 RFID | 仅站内通知；桌面布局；副本编号手工键入（DES-37、DES-86） |
| O-05 角色细分与审计日志 | 管理员单角色；仅运行日志（DES-31、DES-83） |
| O-06 在线支付 | 罚款线下收费 + 管理员核销（DES-36） |
| O-07 读者自助注册、Web 端口令找回 | 无注册与找回路由/接口；管理员口令走本机脚本（DES-31、DES-84） |
| O-08 多级分类树/页面化备份恢复/凭条打印 | 一级分类字典；重置靠删库重启（DES-33、DES-63、DES-84） |

## 10. 版本附录

### DES-95 版本与修订记录

| 版本 | 依据 | 内容 |
| --- | --- | --- |
| design v1 | requirements-v5（W-3:requirements:v5，不可变） | 首版设计：10 章齐全；DES-01～DES-97（57 个编号，无重复定义）；全部 DES 均在 DES-91 索引与 DES-90/92/93 映射中登记；原因码仅引用上游表 A-1 的 25 个码，未新增；仅引用上游存在的 REQ-01～REQ-33 |

- 本文范围限定为上游 requirements-v5 已放行条款与 DEC-01～DEC-11；后续若需求发布新版本，设计以新版本整体更新，DES 编号不重排、不复用。

### DES-96 上游版本对照与依赖锁清单

| 项 | 内容 |
| --- | --- |
| 上游版本 | requirements-v5（含 DEC-01～DEC-11、O-01～O-08、AC-01～AC-41、NFR-01～NFR-19） |
| 依赖清单（版本锁定） | Node.js 20.x；TypeScript 5.4.x；Fastify 4.28.x；better-sqlite3 11.x（SQLite 3.45）；React 18.3.x；Vite 5.4.x；Vitest 2.x；Supertest 7.x；全部以 `package-lock.json` 锁定并以 `npm ci` 安装 |
| 无外部服务 | 无在线支付、无邮件/短信网关、无对象存储、无外部图书数据源、无外部调度器（NFR-01、NFR-02） |
| 运输入口 | Web 界面 + 本机命令行口令重置脚本 + 进程内每日定时任务（DES-84） |

### DES-97 附录：原因码落地、默认参数与术语

**原因码落地（仅引用上游表 A-1，不新增）**：25 个码全部在 `messages.ts` 枚举中定义并由服务端渲染上游表 A-3 模板。借出/续借/预约下单的冻结码顺序为 `E_FROZEN_OVERDUE` → `E_FROZEN_FINE` → `E_FROZEN_DAMAGE`；`E_COPY_NOT_AVAILABLE` 只用于副本不可借与并发借出败者（**不用于取书所指副本非锁定副本**）；取书所指副本非锁定副本、预约非活动状态、无未结借阅的还书、非法迁移与重复登记丢失统一 `E_INVALID_STATE`（分四类分支文案）；分类重名与口令不合规为 `E_VALIDATION`（分支文案）；并发败者复用既有码（DEC-04、DEC-09②）。

**默认参数（与上游附录 B 同值）**：学生 10 册 / 30 天 / 续借 1 次每次 30 天 / 预约 3 册 / 保留 3 天；教师 20 册 / 60 天 / 续借 2 次每次 30 天 / 预约 5 册 / 保留 5 天；其他读者 5 册 / 15 天 / 续借 1 次每次 15 天 / 预约 2 册 / 保留 3 天；全局日罚款单价 10 分（0.10 元）。

**术语**：可借副本 = 在馆且损坏标记不为「未处理」；是否在馆 = 存在 ≥1 个在馆副本（展示口径）；有效预约 = 排队中或已到书待取；凭据版本 = 账号表整数字段，会话保存签发时快照；终态原因 = 仅已失效/已取消填写（`到期未取`、`锁定副本丢失`、`读者主动取消`、`管理员取消`、`读者账号停用`）；+N 口径 = 起始日计第 0 天、到期日当天 24:00 前有效。
