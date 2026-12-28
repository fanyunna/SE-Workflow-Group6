/**
 * 前端统一 API client（DES-40、DES-86、NFR-12、NFR-13、DEC-09）。
 *
 * 约定（与后端 src/server/routes、src/server/app.ts 对齐）：
 * - 同源请求 `/api/*`，凭据走 HttpOnly Cookie（双站点部署：8080 用 `lib_reader_sid`、8081 用 `lib_admin_sid`；
 *   单端口/开发模式沿用 `lib_sid`；`credentials: 'same-origin'`，前端不接触令牌）；
 * - 成功响应 `{ data, pagination?: { total, page, pageSize } }`；
 * - 失败响应 `{ code, message, field?, details? }`：`message` 是表 A-3 服务端渲染结果，
 *   前端**只原样展示 `message`，不做拼接、不自造业务文案**（NFR-12）；
 * - 列表默认每页 20 条、上限 100（`page` 默认 1）；
 * - 金额一律整数「分」传输，页面用 `components/Money.tsx` 统一展示为元（两位小数）。
 *
 * 说明：
 * - 各业务实体（图书、借阅、预约、罚款、通知、管理端实体）在后续任务陆续交付，
 *   这里的类型字段以 camelCase 命名（与已交付的 auth service 一致），并保留 `[key: string]: unknown`
 *   以便后端新增字段时不被类型卡住；页面可用 `components/data.ts` 的 `fieldText/fieldNumber/...` 兜底读取。
 * - 请求路径与设计 DES-42～DES-47 的接口清单一一对应。
 */

// ---------------------------------------------------------------------------
// 基础类型
// ---------------------------------------------------------------------------

/** 列表分页元信息（DES-40）。 */
export interface Pagination {
  total: number;
  page: number;
  pageSize: number;
}

/** 成功响应外层结构（DES-40）。 */
export interface ApiSuccess<T> {
  data: T;
  pagination?: Pagination;
}

/** 失败响应体（DES-40）。 */
export interface ApiFailure {
  code: string;
  message: string;
  field?: string;
  details?: Record<string, unknown>;
}

/** 列表结果：把 `data[] + pagination` 合并为一个对象，便于页面直接使用。 */
export interface PageResult<T> {
  items: T[];
  pagination: Pagination;
}

/** 变更类接口（下单、续借、取消、改密等）返回的数据；字段由服务端决定。 */
export interface CommandResult {
  [key: string]: unknown;
}

/** 查询参数值（undefined / null / '' 会被忽略，不拼进 query string）。 */
export type QueryValue = string | number | boolean | null | undefined;
export type QueryParams = Record<string, QueryValue>;

/** 通用查询参数：`page` 默认 1，`pageSize` 默认 20、上限 100。 */
export interface PageQuery extends QueryParams {
  page?: number;
  pageSize?: number;
}

/** 默认分页大小（DES-40、C-8）。 */
export const DEFAULT_PAGE_SIZE = 20;

/** 前端网络/解析异常时的兜底文案（仅用于无法取得服务端 `message` 的极端情况）。 */
export const NETWORK_FAILURE_MESSAGE = '网络异常，请检查网络后重试';
export const BAD_RESPONSE_MESSAGE = '服务响应异常，请稍后重试';

/** 统一错误对象：`message` 原样来自服务端（或兜底文案），页面只展示不拼接。 */
export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly field?: string;
  readonly details?: Record<string, unknown>;

  constructor(status: number, failure: ApiFailure) {
    super(failure.message);
    this.name = 'ApiError';
    this.code = failure.code;
    this.status = status;
    this.field = failure.field;
    this.details = failure.details;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

/** 取可展示的错误文案：ApiError 用服务端 `message`；其余用兜底文案。 */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return NETWORK_FAILURE_MESSAGE;
}

/** 取错误码（非 ApiError → undefined）。 */
export function errorCode(error: unknown): string | undefined {
  return error instanceof ApiError ? error.code : undefined;
}

// ---------------------------------------------------------------------------
// 鉴权事件（体验性提示：会话失效 / 未改初始口令）
// ---------------------------------------------------------------------------

export type AuthEvent = 'session-expired' | 'must-change-password';

const authEventListeners = new Set<(event: AuthEvent) => void>();

/** 订阅鉴权事件；返回取消订阅函数（AuthProvider 使用）。 */
export function subscribeAuthEvents(listener: (event: AuthEvent) => void): () => void {
  authEventListeners.add(listener);
  return () => {
    authEventListeners.delete(listener);
  };
}

function emitAuthEvent(event: AuthEvent): void {
  for (const listener of authEventListeners) {
    try {
      listener(event);
    } catch {
      /* 监听者异常不影响请求结果 */
    }
  }
}

// ---------------------------------------------------------------------------
// 请求核心
// ---------------------------------------------------------------------------

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  query?: QueryParams;
  body?: unknown;
  signal?: AbortSignal;
}

function buildQuery(query?: QueryParams): string {
  if (!query) return '';
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    search.append(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

function asFailure(payload: unknown, status: number): ApiFailure {
  if (payload !== null && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;
    const code = typeof record.code === 'string' && record.code !== '' ? record.code : 'E_UNKNOWN';
    const message = typeof record.message === 'string' && record.message !== '' ? record.message : BAD_RESPONSE_MESSAGE;
    const failure: ApiFailure = { code, message };
    if (typeof record.field === 'string' && record.field !== '') failure.field = record.field;
    if (record.details !== null && typeof record.details === 'object') {
      failure.details = record.details as Record<string, unknown>;
    }
    return failure;
  }
  return { code: 'E_UNKNOWN', message: status >= 500 ? BAD_RESPONSE_MESSAGE : NETWORK_FAILURE_MESSAGE };
}

/** 发起一次 `/api/*` 请求，返回完整成功包（含分页元信息）。失败抛 `ApiError`。 */
export async function request<T>(path: string, options: RequestOptions = {}): Promise<ApiSuccess<T>> {
  const { method = 'GET', query, body, signal } = options;
  const url = `/api${path.startsWith('/') ? path : `/${path}`}${buildQuery(query)}`;
  const headers: Record<string, string> = { Accept: 'application/json' };
  const init: RequestInit = {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers,
    signal,
  };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let response: Response;
  try {
    response = await fetch(url, init);
  } catch {
    throw new ApiError(0, { code: 'E_NETWORK', message: NETWORK_FAILURE_MESSAGE });
  }

  let text = '';
  try {
    text = await response.text();
  } catch {
    text = '';
  }
  let payload: unknown = null;
  if (text !== '') {
    try {
      payload = JSON.parse(text) as unknown;
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const failure = asFailure(payload, response.status);
    if (failure.code === 'E_SESSION_EXPIRED' || response.status === 401) {
      // 步 1 失败：会话失效（登录接口的 E_AUTH_FAILED 也是 401，但那不是会话失效 —— 仅按原因码区分）
      if (failure.code === 'E_SESSION_EXPIRED') emitAuthEvent('session-expired');
    }
    if (failure.code === 'E_MUST_CHANGE_PWD') emitAuthEvent('must-change-password');
    throw new ApiError(response.status, failure);
  }

  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ApiError(response.status, { code: 'E_UNKNOWN', message: BAD_RESPONSE_MESSAGE });
  }
  const envelope = payload as { data?: unknown; pagination?: unknown };
  return {
    data: envelope.data as T,
    pagination: normalizePagination(envelope.pagination),
  };
}

function normalizePagination(raw: unknown): Pagination | undefined {
  if (raw === null || typeof raw !== 'object') return undefined;
  const record = raw as Record<string, unknown>;
  const total = typeof record.total === 'number' ? record.total : Number(record.total);
  const page = typeof record.page === 'number' ? record.page : Number(record.page);
  const pageSize = typeof record.pageSize === 'number' ? record.pageSize : Number(record.pageSize);
  if (!Number.isFinite(total) || !Number.isFinite(page) || !Number.isFinite(pageSize)) return undefined;
  return { total, page, pageSize };
}

/** 解析列表响应：`data` 为数组、顶层 `pagination` 为分页元信息。 */
async function requestPage<T>(path: string, options: RequestOptions = {}): Promise<PageResult<T>> {
  const envelope = await request<T[]>(path, options);
  const items = Array.isArray(envelope.data) ? envelope.data : [];
  const pagination: Pagination = envelope.pagination ?? {
    total: items.length,
    page: 1,
    pageSize: items.length > 0 ? items.length : DEFAULT_PAGE_SIZE,
  };
  return { items, pagination };
}

/** 底层请求方法（供页面在尚未封装为具名方法时直接调用；同样受统一错误体与鉴权事件约束）。 */
export const http = {
  get<T>(path: string, query?: QueryParams, signal?: AbortSignal): Promise<ApiSuccess<T>> {
    return request<T>(path, { method: 'GET', query, signal });
  },
  post<T>(path: string, body?: unknown): Promise<ApiSuccess<T>> {
    return request<T>(path, { method: 'POST', body: body === undefined ? {} : body });
  },
  put<T>(path: string, body?: unknown): Promise<ApiSuccess<T>> {
    return request<T>(path, { method: 'PUT', body: body === undefined ? {} : body });
  },
  patch<T>(path: string, body?: unknown): Promise<ApiSuccess<T>> {
    return request<T>(path, { method: 'PATCH', body: body === undefined ? {} : body });
  },
  del<T>(path: string, body?: unknown): Promise<ApiSuccess<T>> {
    return request<T>(path, { method: 'DELETE', body });
  },
  /** 列表查询：返回 `{ items, pagination }`。 */
  page<T>(path: string, query?: QueryParams, signal?: AbortSignal): Promise<PageResult<T>> {
    return requestPage<T>(path, { method: 'GET', query, signal });
  },
};

// ---------------------------------------------------------------------------
// 领域类型（字段以服务端实际返回为准；保留索引签名以兼容后续新增字段）
// ---------------------------------------------------------------------------

/** 登录响应主体（PublicSubject，见 src/server/services/auth.ts）。 */
export interface PublicSubject {
  subjectType: 'admin' | 'reader';
  subjectId: number;
  username?: string;
  name?: string;
  cardNo?: string;
  readerType?: string;
  mustChangePassword: boolean;
}

/** `GET /api/auth/me` 返回（MeResult）：主体信息 + 改密标记 + 未读通知数。 */
export interface Me extends PublicSubject {
  status?: string;
  unreadNotificationCount: number;
}

export interface AdminLoginBody {
  username: string;
  password: string;
}

export interface ReaderLoginBody {
  cardNo: string;
  password: string;
}

/** 本人改密入参：只有新口令 + 确认口令（C-9，无原口令字段）。 */
export interface ChangePasswordBody {
  newPassword: string;
  confirmPassword: string;
}

export interface ChangePasswordResult {
  subjectType: 'admin' | 'reader';
  subjectId: number;
  mustChangePassword: boolean;
  [key: string]: unknown;
}

/** 图书检索条件（DES-44：分类可空、关键字匹配书名/作者/ISBN、在馆状态）。 */
export interface BooksQuery extends PageQuery {
  categoryId?: number | string;
  keyword?: string;
  /** 在馆状态筛选：按后端约定的参数名透传（如 onlyAvailable / inLibrary 等）。 */
  onlyAvailable?: boolean | string;
  inLibrary?: boolean | string;
  [key: string]: QueryValue;
}

/** 图书检索列表项 / 详情（字段名以 T-04 后端实际返回为准）。 */
export interface BookItem {
  id: number;
  title: string;
  isbn?: string | null;
  author?: string | null;
  publisher?: string | null;
  pubYear?: number | null;
  categoryId?: number | null;
  categoryName?: string | null;
  inLibrary?: boolean;
  availableCopyCount?: number;
  totalCopyCount?: number;
  status?: string;
  [key: string]: unknown;
}

export interface BookCopyItem {
  id: number;
  copyCode?: string;
  location?: string | null;
  status?: string;
  damageFlag?: string;
  [key: string]: unknown;
}

export interface BookDetail extends BookItem {
  summary?: string | null;
  copies?: BookCopyItem[];
  [key: string]: unknown;
}

/** 读者：我的借阅（GET /api/reader/loans、GET /api/reader/loans/:id）。 */
export interface ReaderLoanItem {
  id: number;
  biblioId?: number;
  copyId?: number;
  title?: string;
  copyCode?: string;
  loanDate?: string;
  dueDate?: string;
  returnDate?: string | null;
  closeType?: string;
  renewedCount?: number;
  remainingRenew?: number;
  overdueDays?: number;
  [key: string]: unknown;
}

/** 读者：我的预约（GET /api/reader/reservations）。 */
export interface ReaderReservationItem {
  id: number;
  biblioId?: number;
  title?: string;
  status?: string;
  createdAt?: string;
  readyDate?: string | null;
  holdDeadline?: string | null;
  queuePosition?: number | null;
  terminalReason?: string | null;
  [key: string]: unknown;
}

/** 读者：我的罚款（GET /api/reader/fines）。 */
export interface ReaderFineItem {
  id: number;
  loanId?: number;
  title?: string;
  overdueDays?: number;
  amountFen?: number;
  status?: string;
  createdAt?: string;
  paidAt?: string | null;
  [key: string]: unknown;
}

/** 读者：站内通知（GET /api/reader/notifications）。 */
export interface ReaderNotificationItem {
  id: number;
  type?: string;
  title?: string;
  body?: string;
  reservationId?: number | null;
  biblioId?: number | null;
  isRead?: boolean;
  createdAt?: string;
  [key: string]: unknown;
}

export interface ReaderLoansQuery extends PageQuery {
  status?: string;
}

export interface ReaderReservationsQuery extends PageQuery {
  status?: string;
}

export interface ReaderFinesQuery extends PageQuery {
  status?: string;
}

export interface ReaderNotificationsQuery extends PageQuery {
  unreadOnly?: boolean | string;
  isRead?: boolean | string;
  [key: string]: QueryValue;
}

/** 管理端通用行（字段由各后端服务决定，页面用 data.ts 兜底读取）。 */
export type AdminRecord = Record<string, unknown>;

function idPath(id: number | string): string {
  return encodeURIComponent(String(id));
}

// ---------------------------------------------------------------------------
// 对外 API
// ---------------------------------------------------------------------------

export const api = {
  auth: {
    /** POST /api/auth/admin/login（匿名）：成功写 HttpOnly Cookie，返回主体信息。 */
    async adminLogin(body: AdminLoginBody): Promise<PublicSubject> {
      const res = await request<PublicSubject>('/auth/admin/login', { method: 'POST', body });
      return res.data;
    },
    /** POST /api/auth/reader/login（匿名）。 */
    async readerLogin(body: ReaderLoginBody): Promise<PublicSubject> {
      const res = await request<PublicSubject>('/auth/reader/login', { method: 'POST', body });
      return res.data;
    },
    /** POST /api/auth/logout：作废当前会话并清 Cookie。 */
    async logout(): Promise<{ loggedOut: boolean }> {
      const res = await request<{ loggedOut: boolean }>('/auth/logout', { method: 'POST', body: {} });
      return res.data;
    },
    /** GET /api/auth/me：主体信息 + 改密标记 + 未读通知数。 */
    async me(): Promise<Me> {
      const res = await request<Me>('/auth/me', { method: 'GET' });
      return res.data;
    },
    /** POST /api/auth/password/change：本人改密（仅新口令 + 确认口令）。 */
    async changePassword(body: ChangePasswordBody): Promise<ChangePasswordResult> {
      const res = await request<ChangePasswordResult>('/auth/password/change', { method: 'POST', body });
      return res.data;
    },
  },

  books: {
    /** GET /api/books（匿名/读者/管理员）：检索 + 分页（默认 20）。 */
    list(query?: BooksQuery, signal?: AbortSignal): Promise<PageResult<BookItem>> {
      return http.page<BookItem>('/books', query, signal);
    },
    /** GET /api/books/:id（匿名/读者/管理员）：详情（含副本清单）。 */
    async get(id: number | string): Promise<BookDetail> {
      const res = await http.get<BookDetail>(`/books/${idPath(id)}`);
      return res.data;
    },
  },

  reader: {
    loans: {
      /** GET /api/reader/loans：我的借阅（仅本人，倒序分页 20）。 */
      list(query?: ReaderLoansQuery, signal?: AbortSignal): Promise<PageResult<ReaderLoanItem>> {
        return http.page<ReaderLoanItem>('/reader/loans', query, signal);
      },
      /** GET /api/reader/loans/:id：我的借阅详情（他人 → E_FORBIDDEN）。 */
      async get(id: number | string): Promise<ReaderLoanItem> {
        const res = await http.get<ReaderLoanItem>(`/reader/loans/${idPath(id)}`);
        return res.data;
      },
      /** POST /api/reader/loans/:id/renew：自助续借（本人）。 */
      async renew(id: number | string): Promise<CommandResult> {
        const res = await http.post<CommandResult>(`/reader/loans/${idPath(id)}/renew`, {});
        return res.data;
      },
    },
    reservations: {
      /** GET /api/reader/reservations：我的预约（含位次与保留截止日）。 */
      list(query?: ReaderReservationsQuery, signal?: AbortSignal): Promise<PageResult<ReaderReservationItem>> {
        return http.page<ReaderReservationItem>('/reader/reservations', query, signal);
      },
      /** POST /api/reader/reservations：下单（biblioId）。 */
      async create(biblioId: number | string): Promise<CommandResult> {
        const res = await http.post<CommandResult>('/reader/reservations', { biblioId: Number(biblioId) });
        return res.data;
      },
      /** POST /api/reader/reservations/:id/cancel：取消本人预约。 */
      async cancel(id: number | string): Promise<CommandResult> {
        const res = await http.post<CommandResult>(`/reader/reservations/${idPath(id)}/cancel`, {});
        return res.data;
      },
    },
    fines: {
      /** GET /api/reader/fines：我的罚款（仅本人）。 */
      list(query?: ReaderFinesQuery, signal?: AbortSignal): Promise<PageResult<ReaderFineItem>> {
        return http.page<ReaderFineItem>('/reader/fines', query, signal);
      },
    },
    notifications: {
      /** GET /api/reader/notifications：通知列表（未读筛选、分页）。 */
      list(query?: ReaderNotificationsQuery, signal?: AbortSignal): Promise<PageResult<ReaderNotificationItem>> {
        return http.page<ReaderNotificationItem>('/reader/notifications', query, signal);
      },
      /** POST /api/reader/notifications/:id/read：标记单条已读。 */
      async markRead(id: number | string): Promise<CommandResult> {
        const res = await http.post<CommandResult>(`/reader/notifications/${idPath(id)}/read`, {});
        return res.data;
      },
      /** POST /api/reader/notifications/read-all：全部标为已读。 */
      async markAllRead(): Promise<CommandResult> {
        const res = await http.post<CommandResult>('/reader/notifications/read-all', {});
        return res.data;
      },
    },
  },

  admin: {
    readers: {
      /** GET /api/admin/readers：列表（证件号/姓名/类型/状态筛选）+ 分页。 */
      list(query?: PageQuery, signal?: AbortSignal): Promise<PageResult<AdminRecord>> {
        return http.page<AdminRecord>('/admin/readers', query, signal);
      },
      /** GET /api/admin/readers/:id：详情。 */
      async get(id: number | string): Promise<AdminRecord> {
        const res = await http.get<AdminRecord>(`/admin/readers/${idPath(id)}`);
        return res.data;
      },
      /** POST /api/admin/readers：开户。 */
      async create(body: AdminRecord): Promise<AdminRecord> {
        const res = await http.post<AdminRecord>('/admin/readers', body);
        return res.data;
      },
      /** PATCH /api/admin/readers/:id：编辑（证件号不可改）。 */
      async update(id: number | string, body: AdminRecord): Promise<AdminRecord> {
        const res = await http.patch<AdminRecord>(`/admin/readers/${idPath(id)}`, body);
        return res.data;
      },
      /** POST /api/admin/readers/:id/reset-password：重置口令。 */
      async resetPassword(id: number | string, body?: AdminRecord): Promise<CommandResult> {
        const res = await http.post<CommandResult>(`/admin/readers/${idPath(id)}/reset-password`, body ?? {});
        return res.data;
      },
      /** POST /api/admin/readers/:id/status：启停（停用含会话作废与预约释放）。 */
      async setStatus(id: number | string, body: AdminRecord): Promise<CommandResult> {
        const res = await http.post<CommandResult>(`/admin/readers/${idPath(id)}/status`, body);
        return res.data;
      },
    },

    biblio: {
      /** POST /api/admin/biblio：新建书目。 */
      async create(body: AdminRecord): Promise<AdminRecord> {
        const res = await http.post<AdminRecord>('/admin/biblio', body);
        return res.data;
      },
      /** PATCH /api/admin/biblio/:id：编辑书目。 */
      async update(id: number | string, body: AdminRecord): Promise<AdminRecord> {
        const res = await http.patch<AdminRecord>(`/admin/biblio/${idPath(id)}`, body);
        return res.data;
      },
      /** POST /api/admin/biblio/:id/deregister：注销。 */
      async deregister(id: number | string, body?: AdminRecord): Promise<CommandResult> {
        const res = await http.post<CommandResult>(`/admin/biblio/${idPath(id)}/deregister`, body ?? {});
        return res.data;
      },
      /** POST /api/admin/biblio/:id/restore：恢复注销。 */
      async restore(id: number | string, body?: AdminRecord): Promise<CommandResult> {
        const res = await http.post<CommandResult>(`/admin/biblio/${idPath(id)}/restore`, body ?? {});
        return res.data;
      },
      /** POST /api/admin/biblio/:id/copies：登记副本。 */
      async addCopy(id: number | string, body: AdminRecord): Promise<AdminRecord> {
        const res = await http.post<AdminRecord>(`/admin/biblio/${idPath(id)}/copies`, body);
        return res.data;
      },
      /** PATCH /api/admin/copies/:id：修改馆藏位置。 */
      async updateCopy(id: number | string, body: AdminRecord): Promise<AdminRecord> {
        const res = await http.patch<AdminRecord>(`/admin/copies/${idPath(id)}`, body);
        return res.data;
      },
      /** POST /api/admin/copies/:id/status：下架/上架/找回（状态迁移校验）。 */
      async setCopyStatus(id: number | string, body: AdminRecord): Promise<CommandResult> {
        const res = await http.post<CommandResult>(`/admin/copies/${idPath(id)}/status`, body);
        return res.data;
      },
      /** POST /api/admin/copies/:id/damage：登记损坏（关联借阅可空）。 */
      async registerDamage(id: number | string, body?: AdminRecord): Promise<CommandResult> {
        const res = await http.post<CommandResult>(`/admin/copies/${idPath(id)}/damage`, body ?? {});
        return res.data;
      },
      /** POST /api/admin/damages/:id/resolve：损坏标记置已处理。 */
      async resolveDamage(id: number | string, body?: AdminRecord): Promise<CommandResult> {
        const res = await http.post<CommandResult>(`/admin/damages/${idPath(id)}/resolve`, body ?? {});
        return res.data;
      },
      /** POST /api/admin/copies/:id/lost：登记丢失。 */
      async registerLost(id: number | string, body?: AdminRecord): Promise<CommandResult> {
        const res = await http.post<CommandResult>(`/admin/copies/${idPath(id)}/lost`, body ?? {});
        return res.data;
      },
      /** POST /api/admin/copies/:id/found：找回。 */
      async registerFound(id: number | string, body?: AdminRecord): Promise<CommandResult> {
        const res = await http.post<CommandResult>(`/admin/copies/${idPath(id)}/found`, body ?? {});
        return res.data;
      },
    },

    categories: {
      /** GET /api/admin/categories：分类列表。 */
      async list(query?: QueryParams, signal?: AbortSignal): Promise<AdminRecord[]> {
        const res = await http.get<AdminRecord[]>('/admin/categories', query, signal);
        return Array.isArray(res.data) ? res.data : [];
      },
      /** POST /api/admin/categories：新建分类。 */
      async create(body: AdminRecord): Promise<AdminRecord> {
        const res = await http.post<AdminRecord>('/admin/categories', body);
        return res.data;
      },
      /** PATCH /api/admin/categories：改名/启停（具体入参以 T-04 后端为准）。 */
      async update(body: AdminRecord): Promise<AdminRecord> {
        const res = await http.patch<AdminRecord>('/admin/categories', body);
        return res.data;
      },
    },

    loans: {
      /** GET /api/admin/loans：借阅记录筛选与分页。 */
      list(query?: PageQuery, signal?: AbortSignal): Promise<PageResult<AdminRecord>> {
        return http.page<AdminRecord>('/admin/loans', query, signal);
      },
      /** GET /api/admin/loans/:id：借阅详情（含快照）。 */
      async get(id: number | string): Promise<AdminRecord> {
        const res = await http.get<AdminRecord>(`/admin/loans/${idPath(id)}`);
        return res.data;
      },
      /** POST /api/admin/loans：借出（cardNo + copyCode）。 */
      async create(body: AdminRecord): Promise<CommandResult> {
        const res = await http.post<CommandResult>('/admin/loans', body);
        return res.data;
      },
      /** POST /api/admin/loans/return：还书结案（copyCode）。 */
      async returnBook(body: AdminRecord): Promise<CommandResult> {
        const res = await http.post<CommandResult>('/admin/loans/return', body);
        return res.data;
      },
      /** POST /api/admin/loans/renew：代办续借（copyCode）。 */
      async renew(body: AdminRecord): Promise<CommandResult> {
        const res = await http.post<CommandResult>('/admin/loans/renew', body);
        return res.data;
      },
    },

    reservations: {
      /** GET /api/admin/reservations：预约管理列表。 */
      list(query?: PageQuery, signal?: AbortSignal): Promise<PageResult<AdminRecord>> {
        return http.page<AdminRecord>('/admin/reservations', query, signal);
      },
      /** POST /api/admin/reservations：代读者下单。 */
      async create(body: AdminRecord): Promise<CommandResult> {
        const res = await http.post<CommandResult>('/admin/reservations', body);
        return res.data;
      },
      /** POST /api/admin/reservations/:id/cancel：取消/释放（含顺延）。 */
      async cancel(id: number | string, body?: AdminRecord): Promise<CommandResult> {
        const res = await http.post<CommandResult>(`/admin/reservations/${idPath(id)}/cancel`, body ?? {});
        return res.data;
      },
    },

    pickups: {
      /** POST /api/admin/pickups：预约取书（reservationId 或 copyCode + cardNo）。 */
      async create(body: AdminRecord): Promise<CommandResult> {
        const res = await http.post<CommandResult>('/admin/pickups', body);
        return res.data;
      },
    },

    fines: {
      /** GET /api/admin/fines：罚款列表 + 合计。 */
      list(query?: PageQuery, signal?: AbortSignal): Promise<PageResult<AdminRecord>> {
        return http.page<AdminRecord>('/admin/fines', query, signal);
      },
      /** GET /api/admin/fines 的原始包（需要读取合计等附加字段时使用）。 */
      async listEnvelope(query?: QueryParams, signal?: AbortSignal): Promise<ApiSuccess<unknown>> {
        return http.get<unknown>('/admin/fines', query, signal);
      },
      /** POST /api/admin/fines/:id/payoff：核销。 */
      async payoff(id: number | string, body?: AdminRecord): Promise<CommandResult> {
        const res = await http.post<CommandResult>(`/admin/fines/${idPath(id)}/payoff`, body ?? {});
        return res.data;
      },
    },

    ruleParams: {
      /** GET /api/admin/rule-params：三类读者规则 + 日罚款单价。 */
      async get(): Promise<AdminRecord> {
        const res = await http.get<AdminRecord>('/admin/rule-params');
        return res.data;
      },
      /** PUT /api/admin/rule-params：保存（立即生效）。 */
      async update(body: AdminRecord): Promise<AdminRecord> {
        const res = await http.put<AdminRecord>('/admin/rule-params', body);
        return res.data;
      },
    },

    reports: {
      /** GET /api/admin/reports/loan-rank：借阅量排行。 */
      async loanRank(query?: QueryParams): Promise<unknown> {
        const res = await http.get<unknown>('/admin/reports/loan-rank', query);
        return res.data;
      },
      /** GET /api/admin/reports/collection：馆藏概况与分类分布。 */
      async collection(): Promise<unknown> {
        const res = await http.get<unknown>('/admin/reports/collection');
        return res.data;
      },
      /** GET /api/admin/reports/reader-activity：读者活跃度 Top 10（脱敏证件号）。 */
      async readerActivity(query?: QueryParams): Promise<unknown> {
        const res = await http.get<unknown>('/admin/reports/reader-activity', query);
        return res.data;
      },
    },
  },
};

export default api;
