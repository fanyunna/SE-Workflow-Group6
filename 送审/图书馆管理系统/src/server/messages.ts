/**
 * 原因码与提示模板（DES-03 P3、DES-48、DEC-04、DEC-10③；上游 9.4 附录 A）。
 *
 * 唯一口径：
 * - 码名：上游表 A-1 的 25 个原因码，**不得新增、不得改名**（`ReasonCode` 联合类型在编译期约束）；
 * - 文案：上游表 A-3 的模板**逐条同文**、占位符同名，本文件是服务端唯一文案来源；
 *   第 5 章 REQ 与第 8 章 AC 中引号内的提示即本表模板的渲染结果，前端只渲染不拼接；
 * - 分支：同一原因码的多个业务分支共享同一码名，仅文案不同（如 `E_COPY_NOT_AVAILABLE` 两分支、
 *   `E_INVALID_STATE` 四分支、`E_VALIDATION` 三分支、`E_AUTH_FAILED` 两分支、`E_RESERVATION_NOT_ALLOWED` 两分支）。
 *
 * 占位符全集（表 A-3 口径）：{字段名}{违规项}{分类名}{剩余分钟}{对象名称}{副本编号}{当前状态}{操作名称}
 * {锁定副本编号}{参数名称}{约束}{金额}{上限}{原因}{次数}{保留截止日}{核销时间}。
 * 渲染规则（表 A-3 渲染规则①～⑤）：服务端按「原因码 + 业务分支」选模板并替换 `{}` 占位符后返回；
 * 缺参属编程错误，直接抛异常（不返回半成品文案）。
 */

/** 上游表 A-1 的 25 个原因码（与 app.ts 的 REASON_CODES 同值；此处为码表与文案的单一来源）。 */
export const REASON_CODES = [
  'E_VALIDATION',
  'E_PARAM_RANGE',
  'E_AUTH_FAILED',
  'E_ACCOUNT_LOCKED',
  'E_ACCOUNT_DISABLED',
  'E_SESSION_EXPIRED',
  'E_MUST_CHANGE_PWD',
  'E_FORBIDDEN',
  'E_NOT_FOUND',
  'E_DUPLICATE_CARD',
  'E_DUPLICATE_COPY',
  'E_INVALID_STATE',
  'E_FROZEN_OVERDUE',
  'E_FROZEN_FINE',
  'E_FROZEN_DAMAGE',
  'E_LOAN_LIMIT',
  'E_COPY_NOT_AVAILABLE',
  'E_RENEW_LIMIT',
  'E_RENEW_RESERVED',
  'E_RESERVATION_NOT_ALLOWED',
  'E_RESERVATION_LIMIT',
  'E_RESERVATION_DUPLICATE',
  'E_HOLD_EXPIRED',
  'E_HOLD_NOT_READY',
  'E_FINE_ALREADY_PAID',
] as const;

export type ReasonCode = (typeof REASON_CODES)[number];

/**
 * 上游表 A-3 原因码提示模板表（文案唯一来源，Q-28、Q-42、原则 E）。
 * 键 = 原因码，二级键 = 业务分支；单分支原因码的分支键统一为 `DEFAULT`。
 */
export const MESSAGE_TEMPLATES = {
  E_VALIDATION: {
    /** 字段级输入不合法 */
    FIELD_INVALID: '{字段名}填写有误：{违规项}，请修正后重新提交',
    /** 分类名称重复（REQ-09） */
    CATEGORY_NAME_DUPLICATE: '分类名称「{分类名}」已存在，请改用其他名称',
    /** 新口令不合规（REQ-01、REQ-05） */
    PASSWORD_POLICY:
      '新口令不合规：{违规项}（长度 ≥ 8 位、同时含字母与数字、不得与初始口令相同），请重新输入',
  },
  E_PARAM_RANGE: {
    /** 参数越界或非整数（REQ-13） */
    DEFAULT: '{参数名称}超出允许范围（{约束}），请修改后重新保存',
  },
  E_AUTH_FAILED: {
    /** 管理员登录 */
    ADMIN_LOGIN: '用户名或口令错误，请重新输入',
    /** 读者登录 */
    READER_LOGIN: '证件号或口令错误，请重新输入',
  },
  E_ACCOUNT_LOCKED: {
    /** 登录失败锁定（自第 5 次失败时刻起 15 分钟内） */
    DEFAULT: '账号已锁定，请 {剩余分钟} 分钟后重试',
  },
  E_ACCOUNT_DISABLED: {
    /** 停用账号登录或操作 */
    DEFAULT: '账号已停用，请联系图书馆管理员',
  },
  E_MUST_CHANGE_PWD: {
    /** 未改初始口令即访问其他功能 */
    DEFAULT: '请先修改初始口令后再继续使用',
  },
  E_SESSION_EXPIRED: {
    /** 未登录 / 超时 / 凭据版本不一致（不提示口令被重置） */
    DEFAULT: '登录已失效，请重新登录',
  },
  E_FORBIDDEN: {
    /** 越权访问资源 */
    DEFAULT: '无权访问该资源，如需帮助请联系图书馆管理员',
  },
  E_NOT_FOUND: {
    /** 按编号查不到对象：{对象名称} ∈ 读者 / 书目 / 副本 / 借阅记录 / 预约 / 罚款记录 / 通知 */
    DEFAULT: '{对象名称}不存在，请核对后重试',
  },
  E_DUPLICATE_CARD: {
    /** 证件号重复开户 */
    DEFAULT: '证件号已存在，请核对是否重复开户',
  },
  E_DUPLICATE_COPY: {
    /** 副本编号重复 */
    DEFAULT: '副本编号已存在，请改用其他编号',
  },
  E_INVALID_STATE: {
    /** 无未结借阅的还书（REQ-16） */
    NO_OPEN_LOAN: '副本 {副本编号} 没有在借记录，请核对后重试',
    /** 非法状态迁移 / 重复登记丢失 */
    ILLEGAL_TRANSITION: '{对象名称}当前状态为「{当前状态}」，不允许{操作名称}',
    /** 预约非活动状态下的取消或取书 */
    RESERVATION_NOT_ACTIVE: '该预约当前状态为「{当前状态}」，无法{操作名称}',
    /** 预约取书所指副本非该预约的锁定副本（REQ-22，DEC-09②） */
    PICKUP_COPY_MISMATCH:
      '副本 {副本编号} 不是该预约的锁定副本（锁定副本为 {锁定副本编号}），请核对后重新取书',
  },
  E_FROZEN_OVERDUE: {
    /** 存在逾期未还 */
    DEFAULT: '您有逾期未还图书，暂不能借出、续借或预约，请先归还后再试',
  },
  E_FROZEN_FINE: {
    /** 存在未核销罚款：{金额} 为元，两位小数（如 0.30） */
    DEFAULT: '您有未核销罚款 {金额} 元，暂不能借出、续借或预约，请到馆办理缴费',
  },
  E_FROZEN_DAMAGE: {
    /** 存在损坏未处理 */
    DEFAULT: '您有损坏未处理的图书，暂不能借出、续借或预约，请联系图书馆管理员',
  },
  E_LOAN_LIMIT: {
    /** 达到借阅上限 */
    DEFAULT: '已达借阅上限 {上限} 册，请先归还部分图书后再借',
  },
  E_COPY_NOT_AVAILABLE: {
    /** 被他人预约锁定（REQ-15） */
    RESERVED_BY_OTHER: '该副本已被他人预约保留，请刷新后重试',
    /** 副本非「在馆」（含借出 / 预约保留 / 下架 / 丢失）或并发占用；{原因} ∈ 已借出 / 已预约保留 / 已下架 / 已丢失 / 正在被他人操作 */
    UNAVAILABLE: '该副本当前不可借（{原因}），请刷新后重试',
  },
  E_RENEW_LIMIT: {
    /** 续借次数用尽 */
    DEFAULT: '续借次数已用尽（共可续借 {次数} 次），请到馆归还',
  },
  E_RENEW_RESERVED: {
    /** 书目存在有效预约 */
    DEFAULT: '该书目已有预约排队，暂不能续借，请按期归还',
  },
  E_RESERVATION_NOT_ALLOWED: {
    /** 尚有可借副本（REQ-20 规则④） */
    AVAILABLE_COPY_EXISTS: '该书目尚有可借副本，请直接到馆借阅',
    /** 本人已有该书未还借阅（REQ-20 规则⑥） */
    ALREADY_BORROWED: '您已借阅该书目，无需预约',
  },
  E_RESERVATION_LIMIT: {
    /** 达到预约上限 */
    DEFAULT: '已达预约上限 {上限} 册，请先取消部分预约后再试',
  },
  E_RESERVATION_DUPLICATE: {
    /** 重复预约 */
    DEFAULT: '您已预约该书目，请勿重复预约',
  },
  E_HOLD_EXPIRED: {
    /** 保留期已过仍取书 */
    DEFAULT: '该预约保留期已过（截止 {保留截止日}），请重新预约',
  },
  E_HOLD_NOT_READY: {
    /** 尚未到书即取书 */
    DEFAULT: '该预约尚未到书，请等待到书通知后再取',
  },
  E_FINE_ALREADY_PAID: {
    /** 重复核销；{核销时间} 为本地时间文本 */
    DEFAULT: '该罚款已于 {核销时间} 核销，无需重复操作',
  },
} as const satisfies Record<ReasonCode, Record<string, string>>;

/** 单分支原因码使用的默认分支键。 */
export const DEFAULT_BRANCH = 'DEFAULT';

/** 某个原因码的全部业务分支键。 */
export type BranchOf<C extends ReasonCode> = keyof (typeof MESSAGE_TEMPLATES)[C] & string;

/** 全部原因码的合法分支键（`code:branch` 形式，供测试与调试列举）。 */
export const TEMPLATE_KEYS: readonly string[] = Object.freeze(
  REASON_CODES.flatMap((code) => Object.keys(MESSAGE_TEMPLATES[code]).map((branch) => `${code}:${branch}`)),
);

/** 模板占位符参数表：键为占位符名（不含花括号），值为替换文本（字符串或数字）。 */
export type MessageParams = Readonly<Record<string, string | number>>;

/** 模板占位符（供测试校验「占位符名一律以表 A-3 为准」）。 */
export const TEMPLATE_PLACEHOLDERS: readonly string[] = Object.freeze([
  '字段名',
  '违规项',
  '分类名',
  '剩余分钟',
  '对象名称',
  '副本编号',
  '当前状态',
  '操作名称',
  '锁定副本编号',
  '参数名称',
  '约束',
  '金额',
  '上限',
  '原因',
  '次数',
  '保留截止日',
  '核销时间',
]);

const REASON_CODE_SET: ReadonlySet<string> = new Set<string>(REASON_CODES);

/** 运行时判断是否为表 A-1 的 25 个原因码之一。 */
export function isReasonCode(value: unknown): value is ReasonCode {
  return typeof value === 'string' && REASON_CODE_SET.has(value);
}

/** 某原因码是否含有指定业务分支（未给 branch 时视为 `DEFAULT`）。 */
export function hasBranch(code: ReasonCode, branch?: string): boolean {
  const table = MESSAGE_TEMPLATES[code] as Record<string, string>;
  const key = branch ?? (DEFAULT_BRANCH in table ? DEFAULT_BRANCH : undefined);
  return key !== undefined && Object.prototype.hasOwnProperty.call(table, key);
}

/**
 * 取模板原文（未渲染）。
 * - `branch` 省略时：若该码只有 `DEFAULT` 分支则取之，否则抛错要求显式指定分支；
 * - 未知码 / 未知分支抛 `Error`（避免拼错分支静默落到错误文案）。
 */
export function templateOf(code: ReasonCode, branch?: string): string {
  if (!isReasonCode(code)) {
    throw new Error(`未知原因码：${String(code)}（只允许上游表 A-1 的 25 个码）`);
  }
  const table = MESSAGE_TEMPLATES[code] as Record<string, string>;
  const key = branch ?? (DEFAULT_BRANCH in table ? DEFAULT_BRANCH : undefined);
  if (key === undefined || !Object.prototype.hasOwnProperty.call(table, key)) {
    throw new Error(
      `原因码 ${code} 不存在业务分支「${String(branch)}」；可用分支：${Object.keys(table).join(' / ')}`,
    );
  }
  return table[key];
}

const PLACEHOLDER_PATTERN = /\{([^{}]+)\}/g;

/** 提取模板中的占位符名（去重、按出现顺序）。 */
export function placeholdersOf(template: string): string[] {
  const found: string[] = [];
  for (const match of template.matchAll(PLACEHOLDER_PATTERN)) {
    if (!found.includes(match[1])) found.push(match[1]);
  }
  return found;
}

/**
 * 渲染提示文案：按「原因码 + 业务分支」取表 A-3 模板并替换 `{}` 占位符（DES-48、表 A-3 渲染规则①）。
 * 缺少占位符参数时抛 `Error`（编程错误，不返回半成品文案）。
 */
export function render(code: ReasonCode, branch?: string, params: MessageParams = {}): string {
  const template = templateOf(code, branch);
  return template.replace(PLACEHOLDER_PATTERN, (_whole, name: string) => {
    const value = params[name];
    if (value === undefined || value === null) {
      throw new Error(`渲染 ${code} 提示缺少占位符参数 {${name}}`);
    }
    return String(value);
  });
}
