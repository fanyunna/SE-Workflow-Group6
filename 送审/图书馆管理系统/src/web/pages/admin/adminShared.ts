/**
 * 管理员端页面共用工具（T-12，写入范围 src/web/pages/admin）。
 *
 * 约束：只做展示层转换（哈希查询解析、服务端返回值到文本/元金额的格式化、错误字段定位），
 * 不做任何业务判定；是否放行、原因码与错误文案一律取服务端返回值。
 */
import { isApiError } from '../../api/client';
import { formatYuan, isRecord, pickFirstText } from '../../components';

export type ServerRecord = Record<string, unknown>;

/** 三元值域（与 DES/规则参数口径一致，仅作下拉选项，是否接受由服务端判定）。 */
export const READER_TYPES = ['学生', '教师', '其他读者'] as const;
export const READER_STATUSES = ['正常', '停用'] as const;
export const RESERVATION_STATUSES = ['排队中', '已到书待取', '已完成', '已取消', '已失效'] as const;
export const FINE_STATUSES = ['待缴', '已缴'] as const;
/** 借阅台账状态值域（与后端 LOAN_LIST_STATUSES 逐字一致：在借 / 已归还 / 丢失结案 / 逾期）。 */
export const LOAN_CLOSE_TYPES = ['在借', '已归还', '丢失结案', '逾期'] as const;

/** 把未知值安全收窄为普通对象。 */
export function asRecord(value: unknown): ServerRecord {
  return isRecord(value) ? value : {};
}

/** 读取哈希 query 的文本值（去首尾空白）。 */
export function queryText(query: URLSearchParams, key: string): string {
  return (query.get(key) ?? '').trim();
}

/** 读取哈希 query 的正整数（缺省或非法时返回 fallback）。 */
export function queryPositiveInt(query: URLSearchParams, key: string, fallback = 1): number {
  const raw = query.get(key);
  if (raw === null || raw.trim() === '') return fallback;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 ? value : fallback;
}

/** 读取哈希 query 的布尔开关（`1` / `true` 视为真）。 */
export function queryBool(query: URLSearchParams, key: string): boolean {
  const raw = query.get(key);
  return raw === '1' || raw === 'true';
}

/** 解析可选的整数入参（表单提交用；空串/非法返回 undefined，由服务端校验决定是否放行）。 */
export function optionalInt(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : undefined;
}

/** 字段级错误：ApiError.field 与表单字段名一致时，把服务端 message 原样显示在该字段下。 */
export function fieldError(error: unknown, field: string): string | null {
  if (!isApiError(error)) return null;
  return error.field === field ? error.message : null;
}

/**
 * 从错误中读取服务端给出的全部冻结原因（C-3：details.freezeReasons 字符串数组）。
 * 逐条原样返回，不截断、不合并、不改写。
 */
export function freezeReasonsFrom(error: unknown): string[] {
  if (!isApiError(error) || !isRecord(error.details)) return [];
  const details = error.details;
  const raw = details.freezeReasons ?? details.freeze_reasons ?? details.allFreezeReasons;
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      if (item.trim() !== '') out.push(item);
      continue;
    }
    if (isRecord(item)) {
      const text = pickFirstText(item, ['message', '原因', 'reason', 'text'], '');
      out.push(text !== '' ? text : JSON.stringify(item));
      continue;
    }
    if (item !== null && item !== undefined) out.push(String(item));
  }
  return out;
}

/** 中文字段显示名（仅展示层标签；未登记键原样显示键名，保证服务端返回内容全部可见）。 */
const SUMMARY_LABELS: Record<string, string> = {
  loanId: '借阅记录编号',
  readerId: '读者编号',
  readerName: '读者姓名',
  name: '姓名',
  cardNo: '读者证件号',
  biblioId: '书目编号',
  title: '书名',
  copyId: '副本编号（ID）',
  copyCode: '副本编号',
  copyStatus: '副本状态',
  copyDestination: '副本去向',
  nextStatus: '副本去向',
  loanDate: '借出日',
  dueDate: '应还日',
  returnDate: '归还日',
  closedAt: '结案时间',
  closeType: '结案类型',
  overdueDays: '逾期天数',
  overdue: '是否逾期',
  renewedCount: '累计续借次数',
  remainingRenew: '剩余续借次数',
  renewedDueDate: '续借后应还日',
  renewed: '是否续借',
  fineId: '罚款记录编号',
  fineUnitFen: '日罚款单价（分）',
  snapUnitFen: '快照日罚款单价（分）',
  unitFen: '日罚款单价（分）',
  amountFen: '金额（分）',
  fineAmountFen: '罚款金额（分）',
  fineFen: '罚款金额（分）',
  fineCreated: '是否生成罚款',
  fineStatus: '罚款状态',
  reservationId: '预约编号',
  reservationStatus: '预约状态',
  readyDate: '到书日',
  holdDeadline: '保留截止日',
  queuePosition: '队列位次',
  queueNotified: '是否已通知预约人',
  notified: '是否已通知预约人',
  notifiedReservationId: '已通知预约编号',
  notifiedCount: '已通知人数',
  readerFrozen: '读者是否被冻结',
  freezeReasons: '冻结原因',
  damageFlag: '损坏标记',
  damageLoanId: '关联借阅记录编号',
  damageResolved: '损坏是否已处理',
  resolved: '是否已处理',
  resolvedAt: '处理时间',
  lost: '是否丢失',
  found: '是否找回',
  releasedCopyId: '释放副本编号（ID）',
  lockedCopyId: '锁定副本编号（ID）',
  lockedCopyCode: '锁定副本编号',
  replaced: '是否已顶替',
  replacementCopyCode: '顶替副本编号',
  replacementCopyId: '顶替副本编号（ID）',
  newCopyCode: '新锁定副本编号',
  replacedCopyCode: '被顶替副本编号',
  requeuedCount: '顺延预约数',
  cancelledReservationCount: '取消预约数',
  invalidatedReservationCount: '作废预约数',
  advanceQueueCalled: '是否调用顺延',
  sessionCount: '作废会话数',
  sessionsRevoked: '作废会话数',
  mustChangePassword: '须改密',
  notificationType: '通知类型',
  message: '消息',
  note: '说明',
  location: '馆藏位置',
  readerType: '读者类型',
  status: '状态',
  loan: '借阅',
  fine: '罚款',
  copy: '副本',
  reservation: '预约',
  reader: '读者',
  biblio: '书目',
  damage: '损坏',
};

export interface SummaryItem {
  key: string;
  label: string;
  text: string;
}

/**
 * 把服务端「处置摘要 / 操作结果」对象展开为可展示的键值条目：
 * 嵌套对象递归展开（最多 4 层），键名含 Fen 的金额转为元两位小数，其余原样展示。
 */
export function summaryEntries(value: unknown): SummaryItem[] {
  const out: SummaryItem[] = [];
  collectSummary('', asRecord(value), out, 0);
  return out;
}

function collectSummary(prefix: string, record: ServerRecord, out: SummaryItem[], depth: number): void {
  for (const [key, raw] of Object.entries(record)) {
    if (raw === undefined) continue;
    const label = SUMMARY_LABELS[key] ?? key;
    const fullLabel = prefix === '' ? label : `${prefix}·${label}`;
    if (isRecord(raw) && depth < 4) {
      collectSummary(fullLabel, raw, out, depth + 1);
      continue;
    }
    out.push({ key: `${prefix}/${key}`, label: fullLabel, text: formatSummaryValue(key, raw) });
  }
}

function formatSummaryValue(key: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (typeof value === 'number') return isFenKey(key) ? formatYuan(value) : String(value);
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    if (value.length === 0) return '（空）';
    return value.map((item) => (typeof item === 'string' ? item : JSON.stringify(item))).join('；');
  }
  return JSON.stringify(value);
}

function isFenKey(key: string): boolean {
  return /fen$/i.test(key);
}

/** 状态标签配色（纯展示样式，不表达业务判定）。 */
export function statusToneClass(status: string): string {
  switch (status) {
    case '正常':
    case '在馆':
    case '已缴':
    case '已完成':
    case '启用':
      return 'tag--success';
    case '待缴':
    case '已到书待取':
    case '预约保留':
    case '借出':
    case '逾期':
    case '未处理':
      return 'tag--warning';
    case '停用':
    case '丢失':
    case '已失效':
      return 'tag--danger';
    case '下架':
    case '已取消':
    case '已注销':
    case '已关闭':
      return 'tag--muted';
    default:
      return 'tag--info';
  }
}

/** 把服务端返回的列表项按别名列表取文本（缺省 '—'）。 */
export function textOf(record: unknown, keys: string[]): string {
  return pickFirstText(record, keys, '—');
}

/** 从记录中按别名取数字（用于金额分/计数）；取不到返回 null。 */
export function numberOf(record: ServerRecord, keys: string[]): number | null {
  for (const key of keys) {
    const raw = record[key];
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    if (typeof raw === 'string' && raw.trim() !== '') {
      const value = Number(raw);
      if (Number.isFinite(value)) return value;
    }
  }
  return null;
}

/** 列表项数组收窄：仅保留对象项。 */
export function recordsOf(value: unknown): ServerRecord[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is ServerRecord => isRecord(item));
}
