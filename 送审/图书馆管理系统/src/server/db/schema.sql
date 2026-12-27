-- ============================================================================
-- 图书馆管理系统 数据库结构（SQLite 3.45+，better-sqlite3 11.x）
-- 依据：DES-61 物理表结构、DES-62 约束 / 索引 / 查询口径、NFR-06 数据完整性约束
--
-- 列口径约定（各模块 repo / service 必须遵守）：
--   * 日期列（date）    ：`YYYY-MM-DD`，取 `domain/clock.ts` 的 `today()` / `domain/date.ts` 运算结果；
--   * 时间戳列（ts）    ：ISO 8601（`domain/clock.ts` 的 `now()` 输出，形如 `2026-03-10T01:02:03.456Z`；
--                         GLOB 亦兼容 SQLite `CURRENT_TIMESTAMP` 的空格分隔格式）；
--   * 金额一律以整数「分」存储（`*_fen`、`amount_fen`）；
--   * 业务记录不做物理删除（报表需全量历史口径）；重建初始状态 = 删除 data/library.db* 后重跑启动命令；
--   * 故意不建 `notification(type, reservation_id)` 唯一约束（同一预约可先后收到「预约到书」与「到书副本变更」）。
--
-- 可空时间列（按 DES-62 穷举，均为 NULL 或合法日期 / 时间戳）：
--   admin_account.locked_until、admin_account.last_login_at、
--   reader.locked_until、
--   loan.return_date、loan.closed_at、
--   reservation.ready_date、reservation.hold_deadline、reservation.terminal_at、
--   fine.paid_at、
--   session.expires_at（DES-61 标注 NOT NULL 与 DES-62 穷举冲突，按 DES-62 约束口径落为可空；会话签发时仍必填）。
-- 其余时间列（各表 created_at、session.last_active_at、loan.loan_date、loan.due_date）为 NOT NULL。
--
-- 全部语句使用 IF NOT EXISTS；由 db/connection.ts 在 WAL + foreign_keys=ON 下、于单个 BEGIN IMMEDIATE 事务内执行。
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. 管理员账号（全库有且仅有 1 条，由初始化写入：用户名 admin，must_change_pwd=1）
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS admin_account (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  username        TEXT    NOT NULL,
  password_hash   TEXT    NOT NULL,
  cred_version    INTEGER NOT NULL DEFAULT 0 CHECK (cred_version >= 0),
  must_change_pwd INTEGER NOT NULL DEFAULT 1 CHECK (must_change_pwd IN (0, 1)),
  failed_count    INTEGER NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  locked_until    TEXT    NULL,
  last_login_at   TEXT    NULL,
  CONSTRAINT uq_admin_account_username UNIQUE (username),
  CONSTRAINT chk_admin_username_not_blank CHECK (length(trim(username)) > 0),
  CONSTRAINT chk_admin_locked_until_ts CHECK (locked_until IS NULL OR locked_until GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][T ][0-9][0-9]:[0-9][0-9]:[0-9][0-9]*'),
  CONSTRAINT chk_admin_last_login_ts CHECK (last_login_at IS NULL OR last_login_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][T ][0-9][0-9]:[0-9][0-9]:[0-9][0-9]*')
);

-- ----------------------------------------------------------------------------
-- 2. 读者（登录名 = card_no_norm：去首尾空白 + 半角大写，4–32 位；唯一且创建后不可改）
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS reader (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT    NOT NULL,
  card_no_norm    TEXT    NOT NULL,
  card_no_display TEXT    NOT NULL,
  reader_type     TEXT    NOT NULL,
  contact         TEXT    NULL,
  status          TEXT    NOT NULL DEFAULT '正常',
  password_hash   TEXT    NOT NULL,
  cred_version    INTEGER NOT NULL DEFAULT 0 CHECK (cred_version >= 0),
  must_change_pwd INTEGER NOT NULL DEFAULT 1 CHECK (must_change_pwd IN (0, 1)),
  failed_count    INTEGER NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  locked_until    TEXT    NULL,
  created_at      TEXT    NOT NULL,
  CONSTRAINT uq_reader_card_no_norm UNIQUE (card_no_norm),
  CONSTRAINT chk_reader_name_not_blank CHECK (length(trim(name)) > 0),
  CONSTRAINT chk_reader_card_no_norm_len CHECK (length(card_no_norm) BETWEEN 4 AND 32),
  CONSTRAINT chk_reader_card_no_display_not_blank CHECK (length(card_no_display) > 0),
  CONSTRAINT chk_reader_type CHECK (reader_type IN ('学生', '教师', '其他读者')),
  CONSTRAINT chk_reader_status CHECK (status IN ('正常', '停用')),
  CONSTRAINT chk_reader_locked_until_ts CHECK (locked_until IS NULL OR locked_until GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][T ][0-9][0-9]:[0-9][0-9]:[0-9][0-9]*'),
  CONSTRAINT chk_reader_created_at_ts CHECK (created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][T ][0-9][0-9]:[0-9][0-9]:[0-9][0-9]*')
);

-- ----------------------------------------------------------------------------
-- 3. 读者类型规则参数（三类各 1 条，初始化写入默认值；管理员可改，改后只影响新业务）
--    默认：学生 10/30/1/30/3/3；教师 20/60/2/30/5/5；其他读者 5/15/1/15/2/3
--    （loan_limit / loan_days / max_renew / renew_days / reserve_limit / hold_days）
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS rule_param (
  reader_type   TEXT    PRIMARY KEY,
  loan_limit    INTEGER NOT NULL,
  loan_days     INTEGER NOT NULL,
  max_renew     INTEGER NOT NULL,
  renew_days    INTEGER NOT NULL,
  reserve_limit INTEGER NOT NULL,
  hold_days     INTEGER NOT NULL,
  CONSTRAINT chk_rule_param_reader_type CHECK (reader_type IN ('学生', '教师', '其他读者')),
  CONSTRAINT chk_rule_param_loan_limit CHECK (loan_limit BETWEEN 1 AND 100),
  CONSTRAINT chk_rule_param_loan_days CHECK (loan_days BETWEEN 1 AND 365),
  CONSTRAINT chk_rule_param_max_renew CHECK (max_renew BETWEEN 0 AND 10),
  CONSTRAINT chk_rule_param_renew_days CHECK (renew_days BETWEEN 1 AND 365),
  CONSTRAINT chk_rule_param_reserve_limit CHECK (reserve_limit BETWEEN 0 AND 20),
  CONSTRAINT chk_rule_param_hold_days CHECK (hold_days BETWEEN 1 AND 30)
);

-- ----------------------------------------------------------------------------
-- 4. 全局配置（全库唯一一条，id 恒为 1；逾期日罚款单价，单位：分/册/天；初始 10，下限 1）
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sys_config (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  fine_unit_fen INTEGER NOT NULL,
  CONSTRAINT chk_sys_config_fine_unit_fen CHECK (fine_unit_fen BETWEEN 1 AND 1000)
);

-- ----------------------------------------------------------------------------
-- 5. 分类字典（一级字典，名称唯一；初始化预置，可随时新建）
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS category (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  name    TEXT    NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  CONSTRAINT uq_category_name UNIQUE (name),
  CONSTRAINT chk_category_name_not_blank CHECK (length(trim(name)) > 0)
);

-- ----------------------------------------------------------------------------
-- 6. 书目（ISBN 不唯一；分类必填；已注销书目不出现在检索结果）
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS biblio (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  title       TEXT    NOT NULL,
  isbn        TEXT    NULL,
  author      TEXT    NULL,
  publisher   TEXT    NULL,
  pub_year    INTEGER NULL,
  category_id INTEGER NOT NULL,
  summary     TEXT    NULL,
  status      TEXT    NOT NULL DEFAULT '正常',
  created_at  TEXT    NOT NULL,
  CONSTRAINT fk_biblio_category FOREIGN KEY (category_id) REFERENCES category (id),
  CONSTRAINT chk_biblio_title_not_blank CHECK (length(trim(title)) > 0),
  CONSTRAINT chk_biblio_status CHECK (status IN ('正常', '已注销')),
  CONSTRAINT chk_biblio_pub_year CHECK (pub_year IS NULL OR pub_year BETWEEN 1000 AND 9999),
  CONSTRAINT chk_biblio_created_at_ts CHECK (created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][T ][0-9][0-9]:[0-9][0-9]:[0-9][0-9]*')
);

-- ----------------------------------------------------------------------------
-- 7. 副本（副本编号全局唯一；损坏标记独立于副本状态；damage_loan_id 关联登记损坏时的借阅）
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS copy (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  copy_code      TEXT    NOT NULL,
  biblio_id      INTEGER NOT NULL,
  location       TEXT    NOT NULL,
  status         TEXT    NOT NULL DEFAULT '在馆',
  damage_flag    TEXT    NOT NULL DEFAULT '无',
  damage_loan_id INTEGER NULL,
  created_at     TEXT    NOT NULL,
  CONSTRAINT uq_copy_code UNIQUE (copy_code),
  CONSTRAINT fk_copy_biblio FOREIGN KEY (biblio_id) REFERENCES biblio (id),
  CONSTRAINT fk_copy_damage_loan FOREIGN KEY (damage_loan_id) REFERENCES loan (id),
  CONSTRAINT chk_copy_code_not_blank CHECK (length(trim(copy_code)) > 0),
  CONSTRAINT chk_copy_location_not_blank CHECK (length(trim(location)) > 0),
  CONSTRAINT chk_copy_status CHECK (status IN ('在馆', '借出', '预约保留', '下架', '丢失')),
  CONSTRAINT chk_copy_damage_flag CHECK (damage_flag IN ('无', '未处理', '已处理')),
  CONSTRAINT chk_copy_created_at_ts CHECK (created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][T ][0-9][0-9]:[0-9][0-9]:[0-9][0-9]*')
);

-- ----------------------------------------------------------------------------
-- 8. 借阅记录（快照：借期天数 / 续借次数上限 / 每次续借天数；剩余与累计续借次数）
--    同一副本同一时刻至多一条未结记录（close_type='在借'）→ 部分唯一索引 ux_loan_open_copy
--    return_date / closed_at 为可空日期列；closed_at 落结案日（YYYY-MM-DD）
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS loan (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  biblio_id           INTEGER NOT NULL,
  copy_id             INTEGER NOT NULL,
  reader_id           INTEGER NOT NULL,
  loan_date           TEXT    NOT NULL,
  due_date            TEXT    NOT NULL,
  return_date         TEXT    NULL,
  close_type          TEXT    NOT NULL DEFAULT '在借',
  closed_at           TEXT    NULL,
  snap_loan_days      INTEGER NOT NULL,
  snap_max_renew      INTEGER NOT NULL,
  snap_renew_days     INTEGER NOT NULL,
  remaining_renew     INTEGER NOT NULL,
  renewed_count       INTEGER NOT NULL DEFAULT 0,
  overdue_days_closed INTEGER NULL,
  created_at          TEXT    NOT NULL,
  CONSTRAINT fk_loan_biblio FOREIGN KEY (biblio_id) REFERENCES biblio (id),
  CONSTRAINT fk_loan_copy FOREIGN KEY (copy_id) REFERENCES copy (id),
  CONSTRAINT fk_loan_reader FOREIGN KEY (reader_id) REFERENCES reader (id),
  CONSTRAINT chk_loan_close_type CHECK (close_type IN ('在借', '已归还', '丢失结案')),
  CONSTRAINT chk_loan_loan_date CHECK (loan_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  CONSTRAINT chk_loan_due_date CHECK (due_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  CONSTRAINT chk_loan_return_date CHECK (return_date IS NULL OR return_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  CONSTRAINT chk_loan_closed_at CHECK (closed_at IS NULL OR closed_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  CONSTRAINT chk_loan_snap_loan_days CHECK (snap_loan_days BETWEEN 1 AND 365),
  CONSTRAINT chk_loan_snap_max_renew CHECK (snap_max_renew BETWEEN 0 AND 10),
  CONSTRAINT chk_loan_snap_renew_days CHECK (snap_renew_days BETWEEN 1 AND 365),
  CONSTRAINT chk_loan_remaining_renew CHECK (remaining_renew >= 0),
  CONSTRAINT chk_loan_renewed_count CHECK (renewed_count >= 0),
  CONSTRAINT chk_loan_overdue_days_closed CHECK (overdue_days_closed IS NULL OR overdue_days_closed >= 0),
  CONSTRAINT chk_loan_created_at_ts CHECK (created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][T ][0-9][0-9]:[0-9][0-9]:[0-9][0-9]*')
);

-- ----------------------------------------------------------------------------
-- 9. 预约记录（状态：排队中 / 已到书待取 / 已完成 / 已取消 / 已失效）
--    有效预约 = 排队中 | 已到书待取；终态原因只在已失效 / 已取消时填写：
--      已失效 ∈ {到期未取, 锁定副本丢失}
--      已取消 ∈ {读者主动取消, 管理员取消, 读者账号停用}
--      （已完成与在途状态为空；值域约束的第一道由业务层保证，本表做枚举与非终态为空兜底）
--    ready_date / hold_deadline 为可空日期列；terminal_at 为可空时间戳列
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS reservation (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  biblio_id        INTEGER NOT NULL,
  reader_id        INTEGER NOT NULL,
  status           TEXT    NOT NULL DEFAULT '排队中',
  created_at       TEXT    NOT NULL,
  snap_hold_days   INTEGER NOT NULL,
  ready_date       TEXT    NULL,
  hold_deadline    TEXT    NULL,
  locked_copy_id   INTEGER NULL,
  terminal_reason  TEXT    NULL,
  terminal_at      TEXT    NULL,
  CONSTRAINT fk_reservation_biblio FOREIGN KEY (biblio_id) REFERENCES biblio (id),
  CONSTRAINT fk_reservation_reader FOREIGN KEY (reader_id) REFERENCES reader (id),
  CONSTRAINT fk_reservation_locked_copy FOREIGN KEY (locked_copy_id) REFERENCES copy (id),
  CONSTRAINT chk_reservation_status CHECK (status IN ('排队中', '已到书待取', '已完成', '已取消', '已失效')),
  CONSTRAINT chk_reservation_snap_hold_days CHECK (snap_hold_days BETWEEN 1 AND 30),
  CONSTRAINT chk_reservation_ready_date CHECK (ready_date IS NULL OR ready_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  CONSTRAINT chk_reservation_hold_deadline CHECK (hold_deadline IS NULL OR hold_deadline GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  CONSTRAINT chk_reservation_terminal_reason CHECK (terminal_reason IS NULL OR terminal_reason IN ('到期未取', '锁定副本丢失', '读者主动取消', '管理员取消', '读者账号停用')),
  CONSTRAINT chk_reservation_terminal_reason_state CHECK (terminal_reason IS NULL OR status IN ('已失效', '已取消')),
  CONSTRAINT chk_reservation_terminal_at_ts CHECK (terminal_at IS NULL OR terminal_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][T ][0-9][0-9]:[0-9][0-9]:[0-9][0-9]*'),
  CONSTRAINT chk_reservation_created_at_ts CHECK (created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][T ][0-9][0-9]:[0-9][0-9]:[0-9][0-9]*')
);

-- ----------------------------------------------------------------------------
-- 10. 罚款记录（每条借阅至多一条罚款：UNIQUE(loan_id)；金额整数分；单价快照 snap_unit_fen）
--     paid_at 为可空时间戳列；paid_by 记录核销管理员 id
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fine (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  loan_id       INTEGER NOT NULL,
  reader_id     INTEGER NOT NULL,
  overdue_days  INTEGER NOT NULL,
  snap_unit_fen INTEGER NOT NULL,
  amount_fen    INTEGER NOT NULL,
  status        TEXT    NOT NULL DEFAULT '待缴',
  created_at    TEXT    NOT NULL,
  paid_at       TEXT    NULL,
  paid_by       INTEGER NULL,
  CONSTRAINT uq_fine_loan_id UNIQUE (loan_id),
  CONSTRAINT fk_fine_loan FOREIGN KEY (loan_id) REFERENCES loan (id),
  CONSTRAINT fk_fine_reader FOREIGN KEY (reader_id) REFERENCES reader (id),
  CONSTRAINT chk_fine_overdue_days CHECK (overdue_days >= 1),
  CONSTRAINT chk_fine_snap_unit_fen CHECK (snap_unit_fen >= 1),
  CONSTRAINT chk_fine_amount_fen CHECK (amount_fen >= 0),
  CONSTRAINT chk_fine_status CHECK (status IN ('待缴', '已缴')),
  CONSTRAINT chk_fine_paid_at_ts CHECK (paid_at IS NULL OR paid_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][T ][0-9][0-9]:[0-9][0-9]:[0-9][0-9]*'),
  CONSTRAINT chk_fine_created_at_ts CHECK (created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][T ][0-9][0-9]:[0-9][0-9]:[0-9][0-9]*')
);

-- ----------------------------------------------------------------------------
-- 11. 站内通知（类型仅三类；明确不建 UNIQUE(type, reservation_id)：
--     同一预约可先收到「预约到书」、再收到「到书副本变更」，两者同 type+reservation_id 语义下允许并存）
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS notification (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  reader_id      INTEGER NOT NULL,
  type           TEXT    NOT NULL,
  title          TEXT    NOT NULL,
  body           TEXT    NOT NULL,
  reservation_id INTEGER NULL,
  biblio_id      INTEGER NULL,
  is_read        INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
  created_at     TEXT    NOT NULL,
  CONSTRAINT fk_notification_reader FOREIGN KEY (reader_id) REFERENCES reader (id),
  CONSTRAINT fk_notification_reservation FOREIGN KEY (reservation_id) REFERENCES reservation (id),
  CONSTRAINT fk_notification_biblio FOREIGN KEY (biblio_id) REFERENCES biblio (id),
  CONSTRAINT chk_notification_type CHECK (type IN ('预约到书', '到书副本变更', '预约失效')),
  CONSTRAINT chk_notification_title_not_blank CHECK (length(trim(title)) > 0),
  CONSTRAINT chk_notification_body_not_blank CHECK (length(trim(body)) > 0),
  CONSTRAINT chk_notification_created_at_ts CHECK (created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][T ][0-9][0-9]:[0-9][0-9]:[0-9][0-9]*')
);

-- ----------------------------------------------------------------------------
-- 12. 会话（滑动 8 小时；库内只存 sha256(token)；cred_version 为签发时账号整数版本快照）
--     expires_at 按 DES-62 可空时间列穷举落为可空（签发时仍必填）；last_active_at 为 NOT NULL
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS session (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  subject_type   TEXT    NOT NULL,
  subject_id     INTEGER NOT NULL,
  token_hash     TEXT    NOT NULL,
  cred_version   INTEGER NOT NULL,
  last_active_at TEXT    NOT NULL,
  expires_at     TEXT    NULL,
  CONSTRAINT uq_session_token_hash UNIQUE (token_hash),
  CONSTRAINT chk_session_subject_type CHECK (subject_type IN ('admin', 'reader')),
  CONSTRAINT chk_session_cred_version CHECK (cred_version >= 0),
  CONSTRAINT chk_session_last_active_at_ts CHECK (last_active_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][T ][0-9][0-9]:[0-9][0-9]:[0-9][0-9]*'),
  CONSTRAINT chk_session_expires_at_ts CHECK (expires_at IS NULL OR expires_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][T ][0-9][0-9]:[0-9][0-9]:[0-9][0-9]*')
);

-- ============================================================================
-- 部分唯一索引（DES-62 不变式；业务层校验失败后再由数据库兜底，捕获约束冲突按约束 / 索引名映射既有原因码）
-- ============================================================================

-- 同一副本同一时刻至多一条未结借阅（close_type='在借'）；冲突映射 E_INVALID_STATE（未结借阅 / 锁定冲突）
CREATE UNIQUE INDEX IF NOT EXISTS ux_loan_open_copy
  ON loan (copy_id)
  WHERE close_type = '在借';

-- 同一读者对同一书目至多一条有效预约（排队中 / 已到书待取）；冲突映射 E_RESERVATION_DUPLICATE
CREATE UNIQUE INDEX IF NOT EXISTS ux_reservation_active_reader_biblio
  ON reservation (reader_id, biblio_id)
  WHERE status IN ('排队中', '已到书待取');

-- 一个「预约保留」副本至多锁定一条「已到书待取」预约；冲突映射 E_INVALID_STATE
CREATE UNIQUE INDEX IF NOT EXISTS ux_reservation_locked_copy_ready
  ON reservation (locked_copy_id)
  WHERE locked_copy_id IS NOT NULL AND status = '已到书待取';

-- ============================================================================
-- 非唯一索引（DES-62 / DES-85：覆盖列表筛选、排序与报表聚合）
-- ============================================================================

-- 检索：status + title 排序再 id；分类过滤
CREATE INDEX IF NOT EXISTS ix_biblio_status_title_id ON biblio (status, title, id);
CREATE INDEX IF NOT EXISTS ix_biblio_category_id ON biblio (category_id);

-- 可借副本统计 / 馆藏分布：biblio_id + status + damage_flag
CREATE INDEX IF NOT EXISTS ix_copy_biblio_status_damage ON copy (biblio_id, status, damage_flag);
CREATE INDEX IF NOT EXISTS ix_copy_status ON copy (status);

-- 读者在借 / 上限判定 / 逾期判定：reader_id + close_type
CREATE INDEX IF NOT EXISTS ix_loan_reader_close ON loan (reader_id, close_type);
-- 副本未结借阅定位：copy_id + close_type
CREATE INDEX IF NOT EXISTS ix_loan_copy_close ON loan (copy_id, close_type);
-- 借阅记录列表排序：loan_date DESC, id DESC；借出日区间过滤
CREATE INDEX IF NOT EXISTS ix_loan_loan_date_id ON loan (loan_date, id);
-- 借阅量排行 / 馆藏借阅聚合
CREATE INDEX IF NOT EXISTS ix_loan_biblio_id ON loan (biblio_id);

-- 预约队列：biblio_id + status 过滤，created_at 再 id 排序（队首）
CREATE INDEX IF NOT EXISTS ix_reservation_biblio_status_queue ON reservation (biblio_id, status, created_at, id);
-- 读者有效预约计数 / 我的预约
CREATE INDEX IF NOT EXISTS ix_reservation_reader_status ON reservation (reader_id, status);
-- 每日定时扫描到期未取：status + hold_deadline
CREATE INDEX IF NOT EXISTS ix_reservation_status_hold_deadline ON reservation (status, hold_deadline);

-- 罚款：我的罚款 / 欠费冻结（reader_id + status）、列表排序（created_at, id）
CREATE INDEX IF NOT EXISTS ix_fine_reader_status ON fine (reader_id, status);
CREATE INDEX IF NOT EXISTS ix_fine_created_at_id ON fine (created_at, id);

-- 通知：读者本人列表倒序分页
CREATE INDEX IF NOT EXISTS ix_notification_reader_created ON notification (reader_id, created_at, id);

-- 会话：按主体清理（停用、重置口令）与按 token_hash 查找（token_hash 另由 uq_session_token_hash 覆盖）
CREATE INDEX IF NOT EXISTS ix_session_subject ON session (subject_type, subject_id);
