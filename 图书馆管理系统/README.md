# 图书馆管理系统

课程展示请看[演示指南](docs/demo.md)。首次运行 `npm run seed:demo`，保存终端显示的初始口令，再运行 `npm run start:demo`。常规 `npm start` 仍使用原有配置。

面向图书馆日常运营的本机双站点 Web 应用：统一管理图书书目与馆藏副本、读者档案与账号、按读者类型配置的借阅规则、借书 / 还书 / 续借、预约与到书保留、逾期罚款（线下核销）、站内通知与三张固定口径报表。后端 Fastify + SQLite（better-sqlite3），前端 React + Vite，同源静态托管，不依赖任何外部在线服务。

---

## 1. 环境要求

| 项目 | 要求 |
| --- | --- |
| 操作系统 | 本机单机部署（Windows / Linux / macOS 均可运行；本次实测环境为 Windows） |
| Node.js | **20.x**（`package.json` 的 `engines.node = 20.x`，推荐使用 Node 20 LTS） |
| npm | 随 Node 20 附带的 npm（使用 `package-lock.json` 锁定依赖版本） |
| 浏览器 | 桌面端 **Chrome 与 Edge 的当前主版本及其前一个主版本**（共 4 个版本），窗口分辨率不低于 **1280×800**；不做移动端适配，不做 IE 兼容 |
| 网络 | 安装依赖时需要访问 npm 源（如离线环境，可预置 `node_modules/` 后直接执行启动命令） |
| 磁盘 | 运行期数据写入项目根目录 `data/`（SQLite 数据库 `data/library.db` 与 `data/logs/`） |

---

## 2. 安装与一条命令启动

在项目根目录（`package.json` 所在目录）执行：

```bash
npm ci          # 首次部署：按 package-lock.json 精确安装依赖
npm start       # 一条命令完成构建并启动服务（= npm run build && node dist/server/index.js）
```

- `npm start` 等价于先执行 `npm run build`（`build:web` 用 Vite 构建前端到 `dist/web/`，`build:server` 用 tsc 编译服务端到 `dist/server/` 并复制 `schema.sql`），再运行 `node dist/server/index.js`。
- 启动成功后控制台会打印：

  ```
  [启动] 图书馆管理系统已启动（双站点模式）
  [启动] 用户端地址：http://127.0.0.1:8080（会话 Cookie lib_reader_sid）
  [启动] 管理端地址：http://127.0.0.1:8081（会话 Cookie lib_admin_sid）
  [启动] 数据库文件：<项目根目录>/data/library.db
  [初始化] 已写入初始数据：管理员用户名 admin；...
  [初始化] 一次性初始口令（仅本次启动打印一次，不写入日志，首次登录后必须修改）：<12 位随机口令>
  [初始化] 首次登录管理员端将强制要求修改初始口令
  ```

- 两个站点共享同一个 SQLite 数据库，但**会话 Cookie 相互独立**，可同时打开、各自登录，无需来回退出：
  - **用户端（读者端）**：`http://127.0.0.1:8080`，登录入口 `#/login`，图书检索 `#/books`（匿名可访问）；会话 Cookie 为 `lib_reader_sid`，仅放行 `/api/books*`、`/api/auth/reader/login`、`/api/reader/*` 及共用接口。
  - **管理端**：`http://127.0.0.1:8081`，登录入口 `#/admin/login`；会话 Cookie 为 `lib_admin_sid`，仅放行 `/api/auth/admin/login`、`/api/admin/*` 及共用接口。
  - 浏览器 Cookie 按域名与路径隔离、不按端口隔离，因此两端使用不同 Cookie 名避免会话互相覆盖；到期失效定时任务仅在用户端实例启动一次。
- 停止服务：在终端按 `Ctrl+C`（`SIGINT` / `SIGTERM` 会停止定时任务、关闭 HTTP 服务与数据库连接）。

### 2.1 环境变量（全部可选）

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8080` | 单端口模式监听端口（1–65535；非法值回退默认并打印告警）；`npm start` 双站点模式固定监听 8080（用户端）与 8081（管理端） |
| `HOST` | `127.0.0.1` | 监听地址，默认仅本机回环，不暴露公网 |
| `DB_PATH` | `data/library.db` | SQLite 数据库文件路径（相对路径按项目根目录解析） |
| `TZ` | 系统时区 | 本地时区（如 `Asia/Shanghai`），影响「当天日期」与每日定时任务触发时刻 |
| `LIB_FIXED_NOW` | 未设置 | **仅验收 / 测试用**固定时钟注入，生产不得设置（见第 9 节） |

示例：

```bash
set "PORT=8090" && set "DB_PATH=data\test.db" && npm start   # Windows cmd
PORT=8090 DB_PATH=data/test.db npm start                      # Linux / macOS
```

---

## 3. 初始管理员与首次登录改密

- 首次启动（数据库为初始库）时自动创建**唯一管理员账号**：
  - 用户名：`admin`
  - 初始口令：**启动时随机生成的 12 位一次性口令**（满足「长度 ≥ 8 且同时含字母与数字」，排除易混淆字符）。
  - 该口令**只在首次初始化本次启动的控制台打印一次**，不写入日志、不落库明文（库中仅存 scrypt 加盐哈希）。
  - 若未看到初始口令，可按第 8 节「删库重建」重新初始化，或用 `reset-admin-password` 脚本直接重置管理员口令。
- **首次登录强制改密**：管理员以初始口令登录后，`must_change_pwd = 1`，未改密前访问管理端业务接口一律返回 `403 E_MUST_CHANGE_PWD`，页面自动进入改密流程；新口令须满足「长度 ≥ 8 且同时含字母与数字」，且不得与当前口令相同。改密成功后 `must_change_pwd = 0`，方可进入管理端。
- 读者账号一律由管理员在「读者管理」页开户，系统不提供读者自助注册与读者口令自助找回。

---

## 4. 管理员口令重置脚本（本机命令行）

用于管理员忘记口令的场景。脚本只更新 `admin_account` 的 5 个凭据字段（口令哈希、`must_change_pwd = 1`、`failed_count = 0`、`locked_until = NULL`、`cred_version + 1`），**不写 `session` 表、不读写任何业务数据**。既有管理员会话因凭据版本不一致在下一次请求时返回 `401 E_SESSION_EXPIRED` 而失效（提示中性文案「登录已失效，请重新登录」）；重置后下次登录会再次进入强制改密流程。

脚本运行的是编译产物 `dist/server/scripts/reset-admin-password.js`，所以**先构建一次**（`npm start` 或 `npm run build`，至少 `npm run build:server`），且数据库文件需已存在（先启动过一次服务完成初始化）。在项目根目录执行：

```bash
# 方式一：命令行直接传新口令（注意 npm 传参需保留 --）
npm run reset-admin-password -- --password NewAdmin2026

# 方式二：在交互终端中隐藏回显输入新口令
npm run reset-admin-password

# 查看用法
npm run reset-admin-password -- --help
```

- 示例：`npm run reset-admin-password -- --password NewAdmin2026` 成功后退出码 `0`，并打印「管理员口令已重置（用户名：admin，凭据版本 N → N+1）…」，提示中不含新口令明文。
- 新口令规则：长度不少于 8 位，且同时包含字母与数字，且不得与当前口令相同。
- 退出码：`0` 成功；`2` 新口令不合规（**不修改数据库**）；`1` 参数缺失 / 数据库文件不存在 / 管理员账号不存在 / 其它错误。
- 指定数据库：脚本按 `DB_PATH` 定位数据库文件（默认 `data/library.db`），如 `DB_PATH=data\other.db npm run reset-admin-password -- --password NewAdmin2026`。

---

## 5. 每日定时任务（预约到期失效清扫）

- 进程内定时任务，不对外暴露接口。**服务启动（listening）后自动启用**：启动时立即补扫一次（处置停机期间已到期的预约），之后每日本地时间 **00:10** 触发一次。
- 清扫内容：将保留截止日（`hold_deadline`）早于当天日期的「已到书待取」预约置为「已失效 / 到期未取」，同事务写「预约失效」站内通知、释放锁定副本，并按预约队列顺延（或回在馆）。
- 幂等性：每条预约独立事务、条件写；重复执行不会重复通知与重复顺延；单次清扫抛错不会导致进程退出，下一次启动或次日 00:10 会再次补扫。
- 运行日志：启动输出与每次清扫记录日期及扫描 / 成功 / 跳过 / 失败条数（以 `[到期失效定时任务]` 开头），不含明文口令、会话令牌与读者证件号。
- 服务正常关闭（`Ctrl+C`）时自动停止定时器，无遗留句柄。

---

## 6. 初始数据说明

清库后首次启动会在**单个 `BEGIN IMMEDIATE` 事务**内完成「建表（`schema.sql`）+ 写初始数据」，任一步失败整体回滚，不留半初始化状态。初始状态为：

| 表 | 初始条数 | 内容 |
| --- | --- | --- |
| `admin_account` | 1 | 管理员 `admin`（`cred_version = 0`、`must_change_pwd = 1`、失败计数 0、未锁定） |
| `rule_param` | 3 | 学生：上限 10 / 借期 30 天 / 可续借 1 次 / 每次续借 30 天 / 预约上限 3 / 到书保留 3 天；教师：20 / 60 / 2 / 30 / 5 / 5；其他读者：5 / 15 / 1 / 15 / 2 / 3 |
| `sys_config` | 1 | 全局日罚款单价 `fine_unit_fen = 10`（分/册/天，即 0.10 元/册/天） |
| `category` | 6 | 文学、科技、历史、艺术、教育、其他（一级分类字典） |
| `biblio` / `copy` / `reader` / `loan` / `reservation` / `fine` / `notification` / `session` | **0** | 不写入任何示例书目、副本、读者或业务流水 |

- 重复启动幂等：库中已有管理员时不再写入初始数据，控制台提示「数据库已初始化，本次未写入初始数据」。
- 业务数据不做物理删除：借阅、预约、罚款、通知记录只做状态变更，以支撑报表的全量历史口径。

---

## 7. 功能与页面（15 个页面 / 55 条路由）

前端页面按文件名前缀自动接入路由（`src/web/router.tsx` 的 `import.meta.glob`），共 **15 个页面**：

| 管理端（9） | 文件 | 读者端（6） | 文件 |
| --- | --- | --- | --- |
| A-1 管理员登录 / 首次改密 | `A1Login.tsx` | R-1 读者登录 | `R1Login.tsx` |
| A-2 图书检索与详情 | `A2Books.tsx` | R-2 图书检索与预约（匿名可访问） | `R2Books.tsx` |
| A-3 书目 / 副本 / 分类管理 | `A3Catalog.tsx` | R-3 我的借阅（含自助续借） | `R3MyLoans.tsx` |
| A-4 读者管理 | `A4Readers.tsx` | R-4 我的预约 | `R4MyReservations.tsx` |
| A-5 借还工作台（借出/还书/续借/取书/损坏/丢失/找回） | `A5Circulation.tsx` | R-5 我的通知 | `R5Notifications.tsx` |
| A-6 预约管理 | `A6Reservations.tsx` | R-6 修改口令 | `R6Password.tsx` |
| A-7 罚款管理与核销 | `A7Fines.tsx` | | |
| A-8 借阅规则参数 | `A8RuleParams.tsx` | | |
| A-9 三张报表（借阅量排行 / 馆藏概况 / 读者活跃度） | `A9Reports.tsx` | | |

后端路由由 `src/server/routes/index.ts` 统一装配：**15 个路由模块共 54 条业务路由 + 1 条健康检查 `GET /api/health` = 55 条**。

- **匿名白名单仅四条**：`GET /api/books`、`GET /api/books/:id`、`POST /api/auth/admin/login`、`POST /api/auth/reader/login`（另有不含业务数据的 `GET /api/health`）；其余接口未登录一律 `401 E_SESSION_EXPIRED`。
- 访问控制：管理员接口需管理员会话且已改初始口令；读者接口需读者会话且已改初始口令；角色不匹配返回 `403 E_FORBIDDEN`。
- 错误兜底：业务错误统一为 `{ code, message }`（错误码 → HTTP 状态 + 中文提示模板），未知 API 404、坏 JSON 400、未捕获异常统一 500「服务器内部错误，请稍后重试」，**不泄露堆栈与 SQL**。
- 已注入的 hooks：`registerReaderAdminRoutes(app, ctx, { hooks: { advanceQueue } })` —— 停用读者时在**同一事务**内作废其会话、取消其「已到书待取」预约、释放锁定副本并顺延队首（顺延抛错则整体回滚）；同时路由装配静态导入 `services/reservation.ts`，使预约服务的队列推进器 `setQueueAdvancer(advanceQueue)` 生效。
- 定时任务：Fastify `onListen` 启动 `startExpiryScheduler`（启动补扫 + 每日 00:10），`onClose` 停止；`app.inject()` 测试不触发。

---

## 8. 删库重建（重置到初始状态）与备份

本期不提供页面化的备份 / 恢复 / 重置入口（O-08）。数据保存在单个本地 SQLite 文件中：

1. 停止正在运行的服务（`Ctrl+C`）。
2. 删除数据库文件及其 WAL / SHM 附属文件：`data/library.db`、`data/library.db-wal`、`data/library.db-shm`（如存在；若自定义了 `DB_PATH`，删除对应路径的同名文件）。
3. 重新执行同一条启动命令：

   ```bash
   npm start
   ```

   清库后首次启动即回到第 6 节的初始状态（1 管理员 / 3 条规则 / 单价 10 分 / 6 个基础分类，业务表 0 条），并打印新的一次性初始口令。

- Windows 示例：`del data\library.db data\library.db-wal data\library.db-shm`（文件不存在时忽略报错）。
- 备份：停机后复制 `data/library.db` 即可；恢复时停机放回原位再启动。WAL 模式下请确保服务已停止后再复制。

---

## 9. `LIB_FIXED_NOW` 固定时钟说明（仅验收 / 测试用）

- 服务端所有「当前时刻 / 当天日期」取自单一可注入处（`src/server/domain/clock.ts`）。设置环境变量 `LIB_FIXED_NOW` 后，该进程内的时间取固定值，用于构造跨日、跨分钟（如登录锁定 15 分钟、预约到书保留截止日）场景。
- 取值格式：`YYYY-MM-DD`、`YYYY-MM-DDTHH:mm:ss`，或带时区偏移 / `Z` 的 ISO 8601 字符串。仅给日期时，`today()` 直接返回该日期，`now()` 取该本地日历日 `00:00:00`。
- 示例：`set "LIB_FIXED_NOW=2026-03-10" && npm start`（Windows cmd）；`LIB_FIXED_NOW=2026-03-10 npm start`（Linux / macOS）。
- **生产部署不得设置该变量**；不设置时服务使用系统真实时间与本地时区（可用 `TZ` 指定时区）。合入前所有自动化测试与冒烟脚本都在受控的固定时钟下运行。

---

## 10. 技术选型与版本锁定

| 层次 | 选型 | 版本（`package.json`） | 说明 |
| --- | --- | --- | --- |
| 运行时 | Node.js | `20.x`（engines） | 单进程；内置 `crypto.scrypt` 做口令哈希 |
| 后端框架 | Fastify | `~4.28.1` | 轻量 HTTP 服务 + 同源静态托管 |
| 数据库 | SQLite via `better-sqlite3` | `^11.10.0` | 单文件本机数据库，WAL + 外键 + 事务 |
| 前端 | React / React DOM | `^18.3.1` | 15 个页面按编号自动接入 |
| 构建 | Vite + `@vitejs/plugin-react` | `~5.4.11` / `^4.3.4` | 前端构建到 `dist/web/` |
| 语言 | TypeScript | `~5.4.5` | 服务端 tsc 编译到 `dist/server/` |
| 测试 | Vitest / supertest | `~2.1.8` / `^7.0.0` | 单元 + API 测试，固定时钟与临时数据库 |

- **版本锁定**：项目根目录提交 `package-lock.json`，部署使用 `npm ci` 精确还原依赖树。
- 构建与运行脚本（`package.json`）：`build`（= `build:web` + `build:server`）、`typecheck`、`start`（= `build` + 启动）、`test`（`vitest run --passWithNoTests`）、`reset-admin-password`。
- **关于 `better-sqlite3` 原生绑定**：生产运行使用 `better-sqlite3`（`^11.10.0`，Node 20 下随 `npm ci` 安装对应预编译二进制或本机编译）。**仅测试与冒烟脚本**内置回退：若当前环境无法加载 `better-sqlite3` 原生模块且运行时提供 Node 内置 `node:sqlite`（Node ≥ 22.5），测试/冒烟会在自身进程内以最小 API 子集 shim 替代连接层（生产代码不引用该回退）。因此 API 测试与冒烟在无原生绑定的机器上也能跑通，但**数据库行为的权威验证仍应在 Node 20 + 真实 `better-sqlite3` 下复跑**。

---

## 11. 已知不做项（O-01～O-08）

| 编号 | 不做内容 | 本期处理方式 |
| --- | --- | --- |
| O-01 | 罚款金额阶梯、缓交、减免、按读者类型差异化罚款单价、罚款统计报表、欠费名单导出 | 罚款单价为全局单一参数（初始 10 分/册/天）；不提供撤销核销；罚款数据仅在罚款管理页与借阅记录内可查 |
| O-02 | 图书损坏 / 丢失的赔偿标准与赔偿金自动计算流程 | 仅登记损坏标记与丢失状态，赔偿由管理员线下处理 |
| O-03 | 批量导入、数据导出（Excel / CSV）、报表自定义时间区间、首页仪表盘；读者活跃度报表中的「读者数」「人均借出次数」「按读者类型的独立汇总区」 | 报表口径固定（全量历史 Top 10，三张表）；不提供导入导出接口 |
| O-04 | 邮件 / 短信通知通道、移动端适配、条码 / RFID 扫码硬件对接 | 通知一律为站内列表；界面为桌面浏览器端；副本编号由管理员手工键入 |
| O-05 | 角色细分（无独立馆员 / 系统管理员 / 馆长角色）与操作审计日志 | 管理员为单角色；仅保留基础运行日志 |
| O-06 | 在线支付 | 罚款一律线下收费 + 管理员登记核销 |
| O-07 | 读者自助注册、口令自助找回的页面入口 | 读者账号由管理员开户；管理员口令重置走本机命令行脚本（第 4 节） |
| O-08 | 多级分类树、书目 / 副本批量建库、备份恢复页面、借阅凭条打印 | 分类为一级字典；重置/备份走删库重启与文件复制（第 8 节）；副本状态变更不做全生命周期留痕 |

---

## 12. 验证与测试

### 12.1 一键复核命令

在项目根目录（已 `npm ci`）执行：

```bash
npm run typecheck && npm run build && npx vitest run && node tests/smoke/smoke.mjs
```

- `tests/smoke/smoke.mjs` 是启动冒烟脚本：会启动**真实 HTTP 服务**（自动选空闲端口，使用临时目录数据库，跑完即删，不触碰 `data/library.db`），并注入 `LIB_FIXED_NOW=2026-03-10`。需先完成构建（`npm run build`）。它覆盖：首启初始化状态、55 条路由装配、健康检查、同源静态托管与 15 个页面 chunk（A1..A9 / R1..R6）、匿名白名单、首次登录强制改密门槛、改密后放行、`hooks.advanceQueue` 停用读者→释放锁定副本→顺延队首、角色边界与 `data + pagination` 形状、404 / 400 / 缺失静态资源与不泄露堆栈/SQL、定时任务随启动接通、`close()` 幂等、二次启动幂等与启动补扫过期预约。

### 12.2 本次已实测项（本机，项目根目录）

实测环境：Windows，Node.js `v26.15.1`，npm `11.21.3`；本机 `better-sqlite3` 原生绑定不可用，API 测试与冒烟脚本走 `node:sqlite` 回退（脚本开头会打印实际使用的驱动）。

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 退出码 0 |
| `npm run build`（含 `build:web` + `build:server`） | 退出码 0；Vite 5.4 构建成功，`dist/web/assets/` 产出含 `A1Login-*.js` … `A9Reports-*.js`、`R1Login-*.js` … `R6Password-*.js` 共 15 个页面 chunk |
| `npx vitest run` | 退出码 0：**14 个测试文件全部通过；306 passed \| 3 skipped（共 309）**。3 个 skipped 为 `tests/api/reservation.api.test.ts` 中既有标注的跳过用例（属已知事项）；stderr 中 1 条「顺延失败（测试注入）」为 `auth.api.test.ts` 预期异常用例的日志，不影响结果 |
| `node tests/smoke/smoke.mjs` | 退出码 0：**通过 16 / 16 项**（覆盖见 12.1） |
| 组合命令 `npm run typecheck && npm run build && npx vitest run && node tests/smoke/smoke.mjs` | 退出码 0，总耗时约 35 秒 |

### 12.3 未实测 / 需在目标环境复跑项

- **Node 20 + 真实 `better-sqlite3` 原生绑定**：本次实测机为 Node 26 且原生绑定不可用，全部 DB 相关测试与冒烟走 `node:sqlite` 回退；部署前请在 Node 20.x 环境执行 `npm ci` 后复跑 `npx vitest run` 与 `node tests/smoke/smoke.mjs`。
- **真实浏览器交互 / E2E**：未进行浏览器自动化测试；15 个页面的交互（A-1～A-9、R-1～R-6）仅完成 TypeScript 类型检查与构建产物 chunk 核对，浏览器端到端验证（含 Chrome / Edge 当前与前一个主版本、1280×800 布局）需在目标环境手工或 E2E 补做。
- **干净环境 `npm ci`**：`package-lock.json` 已随项目提交，但本次未在全新目录用 `npm ci` 重装依赖验证（现有 `node_modules` 为已安装状态）。
- **跨平台与自定义时区**：仅在 Windows + 系统本地时区实测；Linux / macOS 以及 `TZ=Asia/Shanghai` 等非系统时区未实测。
- **真实浏览器下的前端与后端字段对齐**：路由路径与响应字段已按 `src/web/api/client.ts` 与后端路由逐一静态核对（`/api/admin/biblio` 单数、图书检索 `onlyAvailable` / `inLibrary`、罚款列表 `data.items + 合计`、三张报表字段），未发现不一致；运行时页面联调仍待浏览器 E2E 验证。
- **预约测试中 3 个 skipped 用例**：按上游实现现状跳过（已知，不属本次改动范围）。
