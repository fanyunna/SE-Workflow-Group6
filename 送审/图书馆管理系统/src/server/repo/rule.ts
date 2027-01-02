/**
 * 规则参数 / 全局配置 / 冻结与上限查询数据访问层（DES-11 L5、DES-32、DES-46、DES-62、DES-82；REQ-13、REQ-14）。
 *
 * 约定：
 * - 全部 SQL 使用 prepared statement + 占位符，不拼接用户输入（DES-82）；
 * - 写函数返回 `changes`（受影响行数），由 L3 service 判定缺行等异常；
 * - 本文件不做业务校验、不抛业务原因码（原因码选择在 `services/rule.ts` / `domain/rules.ts`）；
 * - 规则参数与单价一律实时读库（不缓存、不写死默认值），保存后下一笔业务立即生效（NFR-09）。
 *
 * 取数口径（与 domain/rules.ts、domain/freeze.ts 一致）：
 * - 上限判定「在借数」= `loan.close_type = '在借'` 的笔数；
 * - 逾期判定 = `close_type = '在借'` 且 `due_date < refDate`（应还日当天不算逾期）；
 * - 欠费 = `fine.status = '待缴'` 的 `amount_fen` 合计（分）；
 * - 损坏未处理 = `copy.damage_flag = '未处理'` 且其 `damage_loan_id` 指向本读者的借阅；
 * - 有效预约 = `reservation.status IN ('排队中', '已到书待取')`。
 */

import type { Database } from '../db/connection';
import type { ReaderType } from '../domain/states';

/* ------------------------------------------------------------------ *
 * 行类型
 * ------------------------------------------------------------------ */

/** `rule_param` 行（三类读者各 1 条）。 */
export interface RuleParamRow {
  reader_type: ReaderType;
  loan_limit: number;
  loan_days: number;
  max_renew: number;
  renew_days: number;
  reserve_limit: number;
  hold_days: number;
}

/** `rule_param` 六项参数写值（列名键）。 */
export interface RuleParamWriteValues {
  loan_limit: number;
  loan_days: number;
  max_renew: number;
  renew_days: number;
  reserve_limit: number;
  hold_days: number;
}

/** `sys_config` 行（全库唯一一条，`id = 1`）。 */
export interface SysConfigRow {
  id: number;
  fine_unit_fen: number;
}

/* ------------------------------------------------------------------ *
 * 规则参数（rule_param）
 * ------------------------------------------------------------------ */

/** 读取三类读者的规则参数行（排序固定：学生 → 教师 → 其他读者）。 */
export function listRuleParamRows(db: Database): RuleParamRow[] {
  return db
    .prepare(
      `SELECT reader_type, loan_limit, loan_days, max_renew, renew_days, reserve_limit, hold_days
         FROM rule_param
        ORDER BY CASE reader_type WHEN '学生' THEN 1 WHEN '教师' THEN 2 WHEN '其他读者' THEN 3 ELSE 9 END`,
    )
    .all() as RuleParamRow[];
}

/** 按读者类型读取 1 条规则参数行；不存在返回 `undefined`。 */
export function findRuleParamRow(db: Database, readerType: ReaderType): RuleParamRow | undefined {
  return db
    .prepare(
      `SELECT reader_type, loan_limit, loan_days, max_renew, renew_days, reserve_limit, hold_days
         FROM rule_param
        WHERE reader_type = ?`,
    )
    .get(readerType) as RuleParamRow | undefined;
}

/** 更新某读者类型的六项规则参数；返回受影响行数（0 表示该行不存在）。 */
export function updateRuleParamRow(db: Database, readerType: ReaderType, values: RuleParamWriteValues): number {
  const info = db
    .prepare(
      `UPDATE rule_param
          SET loan_limit = ?, loan_days = ?, max_renew = ?, renew_days = ?, reserve_limit = ?, hold_days = ?
        WHERE reader_type = ?`,
    )
    .run(
      values.loan_limit,
      values.loan_days,
      values.max_renew,
      values.renew_days,
      values.reserve_limit,
      values.hold_days,
      readerType,
    );
  return info.changes;
}

/* ------------------------------------------------------------------ *
 * 全局配置（sys_config，id 恒为 1）
 * ------------------------------------------------------------------ */

/** 读取唯一一条全局配置行；不存在返回 `undefined`。 */
export function findSysConfigRow(db: Database): SysConfigRow | undefined {
  return db.prepare('SELECT id, fine_unit_fen FROM sys_config WHERE id = 1').get() as SysConfigRow | undefined;
}

/** 更新全局逾期日罚款单价（分/册/天）；返回受影响行数（0 表示配置行不存在）。 */
export function updateFineUnitFen(db: Database, fineUnitFen: number): number {
  const info = db.prepare('UPDATE sys_config SET fine_unit_fen = ? WHERE id = 1').run(fineUnitFen);
  return info.changes;
}

/* ------------------------------------------------------------------ *
 * 上限 / 冻结 / 在途查询（供 T-06 借出·续借、T-07 预约、T-08 还书·损坏·罚款复用）
 * ------------------------------------------------------------------ */

/** 读者当前未结借阅笔数（`close_type = '在借'`，借阅上限判定用）。 */
export function countOpenLoansByReader(db: Database, readerId: number): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS c FROM loan WHERE reader_id = ? AND close_type = '在借'`)
    .get(readerId) as { c: number } | undefined;
  return Number(row?.c ?? 0);
}

/** 读者未结且已逾期的借阅笔数（`due_date < refDate`，应还日当天不算逾期）。 */
export function countOverdueOpenLoansByReader(db: Database, readerId: number, refDate: string): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS c FROM loan WHERE reader_id = ? AND close_type = '在借' AND due_date < ?`)
    .get(readerId, refDate) as { c: number } | undefined;
  return Number(row?.c ?? 0);
}

/** 读者未核销（`待缴`）罚款金额合计，单位：分。 */
export function sumUnpaidFineFenByReader(db: Database, readerId: number): number {
  const row = db
    .prepare(`SELECT COALESCE(SUM(amount_fen), 0) AS total FROM fine WHERE reader_id = ? AND status = '待缴'`)
    .get(readerId) as { total: number } | undefined;
  return Number(row?.total ?? 0);
}

/** 读者经手的损坏未处理副本数（`copy.damage_flag = '未处理'` 且 `damage_loan_id` 属该读者）。 */
export function countUnhandledDamageByReader(db: Database, readerId: number): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS c
         FROM copy c
         JOIN loan l ON l.id = c.damage_loan_id
        WHERE c.damage_flag = '未处理' AND l.reader_id = ?`,
    )
    .get(readerId) as { c: number } | undefined;
  return Number(row?.c ?? 0);
}

/** 读者有效预约数（`排队中` + `已到书待取`，预约上限判定用）。 */
export function countActiveReservationsByReader(db: Database, readerId: number): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS c FROM reservation WHERE reader_id = ? AND status IN ('排队中', '已到书待取')`,
    )
    .get(readerId) as { c: number } | undefined;
  return Number(row?.c ?? 0);
}
