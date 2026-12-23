# 实验室设备预约 · 设计规格（v1）

| 项目 | 内容 |
|---|---|
| 项目 | 实验室设备预约（示例） |
| 版本 | v1 |
| 上游需求 | [requirements-v2.md](requirements-v2.md)（v2，已放行） |
| 变更摘要 | 首版设计：模块边界、审批互斥事务、候补与超时、页面与接口、需求映射 |
| 范围限制 | 本机单用户；本地 SQLite；站内通知记录，不接短信/邮件；不做登录与支付 |

## 设计目标和上游版本

设计覆盖需求 v2 的 REQ-01～REQ-08 与 AC-01～AC-07。目标是让“多人申请同一时段”在并发下仍然只有一条获准记录，并让候补、取消与 24 小时超时在进程重启后仍可继续计算。

## 系统结构

```text
浏览器（预约页 / 审批页 / 我的申请）
        │ 同源 HTTP + JSON
本机服务（路由 → 应用服务 → 存储）
        ├── 预约服务        提交、取消、查询
        ├── 审批服务        批准/拒绝、时段互斥
        ├── 候补服务        队列排序、递补
        ├── 超时检查        24 小时超时关闭与递补
        ├── 通知服务        站内通知记录与未送达标记
        └── SQLite（devices / bookings / waitlist / notifications / approval_log）
```

单进程本机服务，无独立前端构建或跨机部署；所有业务写入在一个 SQLite 事务内完成，定时检查与请求共享同一数据库。

## 页面与操作

| 页面 | 内容 | 操作与状态 |
|---|---|---|
| 预约页 | 设备列表、日期选择、时段网格（空闲/待审批/已批准/候补人数） | 选择时段后提交申请；已有获准记录的时段置灰并给出冲突原因；提交后显示申请编号与状态 |
| 审批页 | 待审批、候补队列、超时释放记录、未送达通知 | 批准（有冲突时显示“该时段已有获准记录”，并保留先到结果）、拒绝（填原因）；重复点击显示“已处理” |
| 我的申请 | 按联系方式筛选的申请与通知记录 | 查看状态、候补位置、审批/超时原因与通知历史；取消待审批或已获准申请 |

空态：无设备时提示管理员先初始化设备；无申请时显示引导文案。失败恢复：请求失败保留输入并可重试；冲突后刷新该时段最新状态。

## 业务模块

| 模块 | 输入 | 处理 | 输出 |
|---|---|---|---|
| 预约服务 | 设备、时段、用途、联系方式 | 校验时段与冲突；决定初始状态（待审批或候补） | 申请记录、初始状态与候补位置 |
| 审批服务 | 申请编号、动作、拒绝原因 | 事务内锁定设备/时段并保证唯一获准；写入审批日志 | 新状态、冲突结果与通知 |
| 候补服务 | 设备、时段 | 按提交时间排序；释放时取队首递补并重新计时 | 候补顺序、递补结果与通知 |
| 超时检查 | 当前时间 | 查找超过 24 小时的待审批申请，关闭并释放，再触发递补 | 超时关闭记录、候补递补与通知 |
| 通知服务 | 接收人、事件类型、正文 | 写入站内通知；失败只标记未送达 | 通知记录 |

## API 与事件

| 方法与路径 | 用途 | 关键输入/输出 |
|---|---|---|
| `GET /api/devices?date=` | 设备与时段占用 | 各时段状态、待审批数、候补数 |
| `POST /api/bookings` | 提交申请 | 设备、时段、用途、联系方式；成功返回申请编号与状态；冲突返回 409 `TIME_SLOT_TAKEN` |
| `GET /api/bookings?contact=` | 我的申请 | 状态、候补位置、通知记录 |
| `POST /api/bookings/:id/cancel` | 取消申请 | 待审批/已获准可取消；已拒绝/已过期/已超时返回 409 `BOOKING_CLOSED` |
| `POST /api/bookings/:id/approve` | 批准 | 并发冲突返回 409 `TIME_SLOT_CONFLICT` 与当前获准记录；已处理返回 409 `ALREADY_PROCESSED` |
| `POST /api/bookings/:id/reject` | 拒绝 | 必填原因；已处理/已超时返回 409 |
| `GET /api/admin/queue?device=&date=` | 审批队列 | 待审批、候补、超时释放记录与未送达通知 |

事件（本地通知/审计用，不对外推送）：`booking.created`、`booking.approved`、`booking.rejected`、`booking.cancelled`、`waitlist.promoted`、`booking.expired`、`notification.failed`。

## 数据设计

| 表 | 关键字段 | 约束与索引 |
|---|---|---|
| `devices` | `id`、`name`、`slot_minutes`、`enabled` | `id` 主键；仅启用设备可预约 |
| `bookings` | `id`、`device_id`、`slot_start`、`slot_end`、`contact`、`purpose`、`status`、`created_at`、`deadline_at`、`decided_at`、`decided_by`、`reason`、`waitlist_pos` | `status` ∈ `pending / approved / rejected / cancelled / expired / waitlisted`；`deadline_at` 仅在 `pending` 有意义 |
| `approval_log` | `id`、`booking_id`、`action`、`actor`、`reason`、`created_at` | 每个申请每次处理一条，重复处理由状态检查拦住 |
| `notifications` | `id`、`booking_id`、`recipient_role`、`event_type`、`body`、`delivery_state`、`created_at` | `delivery_state` ∈ `delivered / failed` |
| `waitlist` | `id`、`device_id`、`slot_start`、`booking_id`、`enqueued_at` | 按 `(device_id, slot_start, enqueued_at, id)` 排序；一个申请在同一时段至多一条候补记录 |

**DES-07（对应 REQ-04）**：批准在单个事务内完成——先读取并校验申请仍为 `pending` 且未超时，再以 `(device_id, slot_start)` 上“仅 `approved` 有效”的部分唯一索引抢占时段（等价于 `CREATE UNIQUE INDEX booking_approved_slot ON bookings(device_id, slot_start) WHERE status = 'approved'`），写入 `approved` 与 `approval_log`，并更新冲突申请为候补。唯一约束冲突时回滚，返回 409 与当前获准记录。前端重新读取该时段状态，保留用户原申请信息。

**候补与递补**：批准失败或选择候补的申请写入 `waitlist`，状态置 `waitlisted`。取消或超时释放时在同一事务内删除占用、取队首、把队首置为 `pending` 并设新的 `deadline_at`（当前时间 + 24 小时），其余候补位置重排。已超时申请不可再审批或取消。

**超时检查**：服务启动时立即扫描一次，之后每 60 秒扫描 `status = 'pending' AND deadline_at <= now`；每笔在独立事务内关闭、释放、递补并写通知。应用未运行期间错过的超时在下次启动后补算，结果与运行期间一致。

## 核心时序

```text
管理员 A 批准申请 X（时段 10:00）          管理员 B 批准申请 Y（同一设备 10:00）
  BEGIN IMMEDIATE
  校验 X 为 pending、未超时
  INSERT/UPSERT approved → 唯一索引占用 10:00
  写 approval_log、通知
  COMMIT → 返回成功
                                            BEGIN IMMEDIATE（等待 A 提交）
                                            校验 Y 为 pending、未超时
                                            尝试写入 approved → 唯一索引冲突
                                            ROLLBACK；把 Y 置 waitlisted、写通知
                                            返回 409 TIME_SLOT_CONFLICT
```

失败路径：事务内任一步失败整体回滚，不留下半条审批；通知在事务内写入，写入失败只把 `delivery_state` 标为 `failed`，不回滚审批。进程在批准事务提交前崩溃，则没有获准记录；提交后崩溃则结果已持久化，重启后不重复批准。

## 安全与运维

- 本机单用户，服务只绑定回环地址；不提供登录与远程访问；输入长度与时段格式在接口层校验。
- 审批与取消以状态机和事务保证幂等；重复请求返回“已处理”，不产生第二条审批日志。
- 数据保存在本地 SQLite；备份数据库文件即可保留申请、审批、通知与候补顺序。日志只记录申请编号、动作与结果，不写联系方式全文。
- 超时检查失败时保留 `pending` 并记录错误，下次扫描重试；不静默把申请标成已处理。

## 需求映射

| 需求 | 设计 | 页面/接口/数据 | 验收依据 |
|---|---|---|---|
| REQ-01 | DES-01 设备与时段查询 | 预约页；`GET /api/devices`；`devices`、`bookings` | AC-01 |
| REQ-02 | DES-02 提交与冲突校验 | 预约页；`POST /api/bookings`；`bookings` | AC-01 |
| REQ-03 | DES-03 审批状态机 | 审批页；approve/reject；`approval_log` | AC-04、AC-05 |
| REQ-04 | DES-07 事务与部分唯一索引 | 审批服务；`POST /api/bookings/:id/approve`；`booking_approved_slot` | AC-02 |
| REQ-05 | DES-04 候补队列与递补 | 审批页、我的申请；`waitlist`；`waitlist.promoted` | AC-03 |
| REQ-06 | DES-05 我的申请与取消 | 我的申请页；`GET/POST /api/bookings`；`bookings` | AC-03 |
| REQ-07 | DES-06 站内通知 | 通知服务；`notifications`；`notification.failed` | AC-04、AC-07 |
| REQ-08 | DES-08 超时检查 | 服务启动与定时扫描；`deadline_at`；`booking.expired` | AC-06 |

## 版本附录

- 相对于 v1 需求，本设计基于需求 v2：超时为 24 小时，候补递补后转待审批并重新计时，通知对象包含申请人与管理员。
- 已知限制：不提供外部通知渠道；管理员身份由本机页面切换，不做登录鉴权；跨午夜长时段与多设备联合预约不在本版范围。
- 未执行任何真实浏览器检查；测试证据以实际运行记录为准，不从本设计推断通过。
