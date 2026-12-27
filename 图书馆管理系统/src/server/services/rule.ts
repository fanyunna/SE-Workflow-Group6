/**
 * 规则参数与全局配置模块业务层（DES-32、DES-46、DES-61、DES-82；REQ-13、REQ-14、NFR-09、NFR-15）。
 *
 * 两条管理端用例（路由见 `routes/admin/rule-params.ts`）：
 * - GET  `/api/admin/rule-params` → `getRuleParams(db)`：三类读者规则参数 + 全局逾期日罚款单价（分）；
 * - PUT  `/api/admin/rule-params` → `saveRuleParams(db, body)`：整批校验 → 同事务写入 → 返回保存后的最新值。
 *
 * 校验口径（唯一来源 `domain/rules.ts`，本文件不重复定义边界）：
 * - 六项参数：借阅上限 1–100 册 / 借期 1–365 天 / 可续借 0–10 次 / 每次续借 1–365 天 / 预约上限 0–20 册 /
 *   到书保留 1–30 天；全局日罚款单价 1–1000 分/册/天；
 * - 越界或非整数（含 0、小数、字符串、缺省）一律 `E_PARAM_RANGE`（400，`field` 为 snake_case 参数名，
 *   文案按表 A-3 模板渲染），**任一非法即整批拒绝保存**（先全部校验、后写入，不会部分落库）；
 * - 读者类型仅 `学生 / 教师 / 其他读者`；`readerType` 缺失 / 非法 / 重复提交 → `E_VALIDATION / FIELD_INVALID`（400）；
 * - 请求体兼容 camelCase 与 snake_case 别名；`params` / `rules` / `items` 任一键均可承载行数组（前端 A8 用 `params`）；
 *   未识别的多余字段一律忽略（NFR-15）。
 *
 * 立即生效（NFR-09）：GET / PUT 均直接读库、不缓存；本模块不写死任何默认值（三类初始值与单价由 `db/seed.ts`
 * 在初始化时写入，读不到即视为未初始化并抛内部错误，而不是回退到常量）。
 *
 * 供 T-06（借出 / 续借）、T-07（预约下单 / 取书）、T-08（还书 / 损坏 / 罚款）在事务内复用的读取函数
 * （全部接收 `db` 作为第一参数，事务内的连接即同一个 `db`，可直接在 `withImmediateTransaction(db, () => …)` 内调用）：
 * - `ruleParam(db, readerType)` → `RuleParamView`（camelCase，当前值）；
 * - `ruleParamValues(db, readerType)` → `RuleParamValues`（snake_case，直接喂 `domain/rules.ts`）；
 * - `currentLoanSnapshot(db, readerType)` → `LoanSnapshot`（`loanSnapshot(ruleParamValues(...))`）；
 * - `currentReservationSnapshot(db, readerType)` → `ReservationSnapshot`（`reservationSnapshot(ruleParamValues(...))`）；
 * - `sysConfig(db)` → `{ fineUnitFen }`、`fineUnitFen(db)` → 当前日罚款单价（分）；
 * - 上限 / 冻结查询：`countOpenLoans`、`existsOverdueLoan`、`unpaidFineFen`、`existsUnpaidFine`、
 *   `existsUnhandledDamage`、`countActiveReservations`、`loadFreezeFacts`、`assertReaderNotFrozen`。
 * 快照一经写入不再随参数变化：本模块只提供取值，历史借阅 / 预约按各自 `snap_*` 列显示。
 */

import { withImmediateTransaction, type Database } from '../db/connection';
import { today } from '../domain/clock';
import { assertNotFrozen, type FreezeFacts } from '../domain/freeze';
import {
  checkFineUnitFen,
  loanSnapshot,
  reservationSnapshot,
  RULE_PARAM_FIELDS,
  validateRuleParamInput,
  type LoanSnapshot,
  type ReservationSnapshot,
  type RuleParamField,
  type RuleParamValues,
} from '../domain/rules';
import { READER_TYPES, type ReaderType } from '../domain/states';
import { fieldValidationError } from '../errors';
import {
  countActiveReservationsByReader,
  countOpenLoansByReader,
  countOverdueOpenLoansByReader,
  countUnhandledDamageByReader,
  findRuleParamRow,
  findSysConfigRow,
  listRuleParamRows,
  sumUnpaidFineFenByReader,
  updateFineUnitFen,
  updateRuleParamRow,
  type RuleParamRow,
} from '../repo/rule';

/* ------------------------------------------------------------------ *
 * 返回类型
 * ------------------------------------------------------------------ */

/** 某读者类型的规则参数（camelCase，与前端 A8 页面字段一致）。 */
export interface RuleParamView {
  readerType: ReaderType;
  loanLimit: number;
  loanDays: number;
  maxRenew: number;
  renewDays: number;
  reserveLimit: number;
  holdDays: number;
}

/** 全局配置视图。 */
export interface SysConfigView {
  /** 逾期日罚款单价（分/册/天） */
  fineUnitFen: number;
}

/** GET / PUT `/api/admin/rule-params` 的 `data`。 */
export interface RuleParamsResult extends SysConfigView {
  /** 三类读者规则参数，顺序固定：学生 → 教师 → 其他读者 */
  params: RuleParamView[];
}

/** 写接口请求体（未识别字段忽略）。 */
export type RuleParamsInput = Record<string, unknown>;

/* ------------------------------------------------------------------ *
 * 事务助手（复用外层事务，不嵌套 BEGIN，DES-13）
 * ------------------------------------------------------------------ */

function runInTransaction<T>(db: Database, fn: () => T): T {
  if (db.inTransaction) return fn();
  return withImmediateTransaction(db, fn);
}

/* ------------------------------------------------------------------ *
 * 通用解析
 * ------------------------------------------------------------------ */

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> {
  return isPlainRecord(value) ? value : {};
}

function hasKey(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function pick(record: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (hasKey(record, key)) return record[key];
  }
  return undefined;
}

function hasAnyKey(record: Record<string, unknown>, ...keys: string[]): boolean {
  return keys.some((key) => hasKey(record, key));
}

/** 六项参数在请求体中的 camelCase ↔ snake_case 别名。 */
const PARAM_ALIASES: Readonly<Record<RuleParamField, readonly [string, string]>> = Object.freeze({
  loan_limit: ['loanLimit', 'loan_limit'],
  loan_days: ['loanDays', 'loan_days'],
  max_renew: ['maxRenew', 'max_renew'],
  renew_days: ['renewDays', 'renew_days'],
  reserve_limit: ['reserveLimit', 'reserve_limit'],
  hold_days: ['holdDays', 'hold_days'],
});

/** 承载规则参数行数组的请求体键（前端 A8 用 `params`；其余为兼容别名）。 */
const PARAMS_KEYS = ['params', 'rules', 'items'] as const;
/** 全局日罚款单价在请求体中的键。 */
const FINE_KEYS = ['fineUnitFen', 'fine_unit_fen'] as const;

/* ------------------------------------------------------------------ *
 * 行 → 视图
 * ------------------------------------------------------------------ */

function toView(row: RuleParamRow): RuleParamView {
  return {
    readerType: row.reader_type,
    loanLimit: row.loan_limit,
    loanDays: row.loan_days,
    maxRenew: row.max_renew,
    renewDays: row.renew_days,
    reserveLimit: row.reserve_limit,
    holdDays: row.hold_days,
  };
}

function toValues(row: RuleParamRow): RuleParamValues {
  return {
    loan_limit: row.loan_limit,
    loan_days: row.loan_days,
    max_renew: row.max_renew,
    renew_days: row.renew_days,
    reserve_limit: row.reserve_limit,
    hold_days: row.hold_days,
  };
}

/* ------------------------------------------------------------------ *
 * 读取
 * ------------------------------------------------------------------ */

/** 读取全局罚款单价行；缺失（未初始化）抛内部错误，不回退到默认值。 */
function requireFineUnitFenRow(db: Database): number {
  const row = findSysConfigRow(db);
  if (row === undefined) {
    throw new Error('sys_config 缺少唯一配置行（id = 1）：数据库尚未初始化（init 未执行）');
  }
  return Number(row.fine_unit_fen);
}

/** 读取某读者类型的规则参数行；缺失（未初始化）抛内部错误，不回退到默认值。 */
function requireRuleParamRow(db: Database, readerType: ReaderType): RuleParamRow {
  const row = findRuleParamRow(db, readerType);
  if (row === undefined) {
    throw new Error(`rule_param 缺少读者类型「${readerType}」的初始行：数据库尚未初始化（init 未执行）`);
  }
  return row;
}

/**
 * 读取三类读者规则参数与全局日罚款单价（GET `/api/admin/rule-params`）。
 * 行缺失（未初始化）抛内部错误；不写死 / 不回退默认值。
 */
export function getRuleParams(db: Database): RuleParamsResult {
  const fineUnitFen = requireFineUnitFenRow(db);
  const rows = listRuleParamRows(db);
  const byType = new Map<string, RuleParamRow>(rows.map((row) => [row.reader_type, row]));
  const params: RuleParamView[] = [];
  for (const readerType of READER_TYPES) {
    const row = byType.get(readerType) ?? requireRuleParamRow(db, readerType);
    params.push(toView(row));
  }
  return { fineUnitFen, params };
}

/** 全局配置（当前日罚款单价，分/册/天）。 */
export function sysConfig(db: Database): SysConfigView {
  return { fineUnitFen: requireFineUnitFenRow(db) };
}

/** 当前逾期日罚款单价（分/册/天）；罚款生成时写入 `fine.snap_unit_fen`（T-08）。 */
export function fineUnitFen(db: Database): number {
  return requireFineUnitFenRow(db);
}

/** 某读者类型的当前规则参数（camelCase）。借出 / 续借 / 预约下单 / 取书在事务内调用取当前值。 */
export function ruleParam(db: Database, readerType: ReaderType): RuleParamView {
  return toView(requireRuleParamRow(db, readerType));
}

/** 某读者类型的当前规则参数（snake_case，`domain/rules.ts` 的快照 / 判定函数直接可用）。 */
export function ruleParamValues(db: Database, readerType: ReaderType): RuleParamValues {
  return toValues(requireRuleParamRow(db, readerType));
}

/** 当前规则参数生成的借阅快照（借出瞬间写入 `loan.snap_loan_days / snap_max_renew / snap_renew_days / remaining_renew`）。 */
export function currentLoanSnapshot(db: Database, readerType: ReaderType): LoanSnapshot {
  return loanSnapshot(ruleParamValues(db, readerType));
}

/** 当前规则参数生成的预约快照（预约创建瞬间写入 `reservation.snap_hold_days`）。 */
export function currentReservationSnapshot(db: Database, readerType: ReaderType): ReservationSnapshot {
  return reservationSnapshot(ruleParamValues(db, readerType));
}

/* ------------------------------------------------------------------ *
 * 保存（整批校验 → 同事务写入 → 返回最新值）
 * ------------------------------------------------------------------ */

interface ParamUpdate {
  readerType: ReaderType;
  values: RuleParamValues;
}

function parseReaderType(raw: unknown): ReaderType {
  if (typeof raw !== 'string' || !(READER_TYPES as readonly string[]).includes(raw)) {
    throw fieldValidationError('读者类型', `须为 ${READER_TYPES.join(' / ')} 之一`, { field: 'readerType' });
  }
  return raw as ReaderType;
}

function pickParamRows(record: Record<string, unknown>): unknown[] | undefined {
  for (const key of PARAMS_KEYS) {
    if (!hasKey(record, key)) continue;
    const value = record[key];
    if (value === undefined || value === null) continue;
    if (!Array.isArray(value)) {
      throw fieldValidationError('规则参数列表', '格式不正确（须为数组）', { field: key });
    }
    return value;
  }
  return undefined;
}

/**
 * 校验并保存规则参数与全局日罚款单价（PUT `/api/admin/rule-params`）。
 *
 * 整批语义：先把请求体里的全部取值校验完（单价 → 各行 → 各行六项），任一非法立即抛错且**不写入任何行**；
 * 全部合法后在同一 `BEGIN IMMEDIATE` 事务内逐行 UPDATE，随后在同一事务内读回最新值返回。
 * 缺省字段 / 缺省读者类型视为「不修改」（支持只提交单价或只提交部分读者类型的行）。
 */
export function saveRuleParams(db: Database, input: RuleParamsInput): RuleParamsResult {
  const record = asRecord(input);

  const hasFine = hasAnyKey(record, ...FINE_KEYS);
  const rawRows = pickParamRows(record) ?? [];
  if (!hasFine && rawRows.length === 0) {
    throw fieldValidationError('规则参数', '没有可保存的内容', { field: 'params' });
  }

  // 1) 全局日罚款单价（越界 / 非整数 / 字符串 → E_PARAM_RANGE，field = fine_unit_fen）
  let fineValue: number | undefined;
  if (hasFine) {
    const check = checkFineUnitFen(pick(record, ...FINE_KEYS));
    if (!check.ok) throw check.error;
    fineValue = check.value;
  }

  // 2) 各行：读者类型合法性 / 去重 → 六项参数逐项校验（首个非法即整批拒绝）
  const updates: ParamUpdate[] = [];
  const seen = new Set<string>();
  for (const item of rawRows) {
    if (!isPlainRecord(item)) {
      throw fieldValidationError('规则参数', '每行须为对象', { field: 'params' });
    }
    const readerType = parseReaderType(pick(item, 'readerType', 'reader_type'));
    if (seen.has(readerType)) {
      throw fieldValidationError('读者类型', `重复提交：${readerType}`, { field: 'readerType' });
    }
    seen.add(readerType);

    const rawValues: Partial<Record<RuleParamField, unknown>> = {};
    for (const field of RULE_PARAM_FIELDS) {
      rawValues[field] = pick(item, ...PARAM_ALIASES[field]);
    }
    const check = validateRuleParamInput(rawValues);
    if (!check.ok) throw check.errors[0];
    updates.push({ readerType, values: check.value });
  }

  // 3) 同事务写入（任一 UPDATE 未命中行 → 抛错回滚整批，保证原子性）
  return runInTransaction(db, () => {
    if (fineValue !== undefined) {
      const changed = updateFineUnitFen(db, fineValue);
      if (changed === 0) {
        throw new Error('sys_config 缺少唯一配置行（id = 1）：数据库尚未初始化（init 未执行）');
      }
    }
    for (const update of updates) {
      const changed = updateRuleParamRow(db, update.readerType, update.values);
      if (changed === 0) {
        throw new Error(`rule_param 缺少读者类型「${update.readerType}」的初始行：数据库尚未初始化（init 未执行）`);
      }
    }
    return getRuleParams(db);
  });
}

/* ------------------------------------------------------------------ *
 * 上限 / 冻结 / 在途查询（供 T-06 / T-07 / T-08 复用）
 * ------------------------------------------------------------------ */

/** 读者当前未结借阅笔数（`在借`）；与 `ruleParam(db, readerType).loanLimit` 比对判定借阅上限。 */
export function countOpenLoans(db: Database, readerId: number): number {
  return countOpenLoansByReader(db, readerId);
}

/** 读者是否存在逾期未还（`today() > due_date`；应还日当天不算逾期）。 */
export function existsOverdueLoan(db: Database, readerId: number, refDate: string = today()): boolean {
  return countOverdueOpenLoansByReader(db, readerId, refDate) > 0;
}

/** 读者未核销（`待缴`）罚款金额合计，单位：分。 */
export function unpaidFineFen(db: Database, readerId: number): number {
  return sumUnpaidFineFenByReader(db, readerId);
}

/** 读者是否存在未核销罚款（`待缴` 金额合计 > 0）。 */
export function existsUnpaidFine(db: Database, readerId: number): boolean {
  return sumUnpaidFineFenByReader(db, readerId) > 0;
}

/** 读者是否存在损坏未处理（`copy.damage_flag = '未处理'` 且损坏登记在其借阅上）。 */
export function existsUnhandledDamage(db: Database, readerId: number): boolean {
  return countUnhandledDamageByReader(db, readerId) > 0;
}

/** 读者有效预约数（`排队中` + `已到书待取`）；与 `reserve_limit` 比对判定预约上限。 */
export function countActiveReservations(db: Database, readerId: number): number {
  return countActiveReservationsByReader(db, readerId);
}

/** 收集冻结三条件所需事实（逾期笔数 → 欠费金额 → 损坏未处理数），可直接喂 `domain/freeze.ts`。 */
export function loadFreezeFacts(db: Database, readerId: number, refDate: string = today()): FreezeFacts {
  return {
    overdueLoanCount: countOverdueOpenLoansByReader(db, readerId, refDate),
    unpaidFineFen: sumUnpaidFineFenByReader(db, readerId),
    unhandledDamageCount: countUnhandledDamageByReader(db, readerId),
  };
}

/**
 * 冻结拦截：借出 / 续借 / 预约下单前调用（顺序固定 逾期 → 欠费 → 损坏；首个码 + `details.freezeReasons`）。
 * **预约取书不得调用**（DES-34 取书校验顺序不含冻结）。
 */
export function assertReaderNotFrozen(db: Database, readerId: number, refDate: string = today()): void {
  assertNotFrozen(loadFreezeFacts(db, readerId, refDate));
}
