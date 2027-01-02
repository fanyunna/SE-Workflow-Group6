/**
 * R-3 我的借阅（#/my/loans）。
 *
 * 依据：DES-20 R-3、DES-44（读者自助续借）、REQ-17、REQ-18、NFR-12、NFR-18。
 * 约束：
 * - 只展示服务端返回的本人的借阅记录（读者范围由服务端按会话主体确定，页面不传读者 id）；
 * - 逾期天数取服务端派生字段 overdueDays；金额展示为元两位小数（服务端以分返回时用 formatYuan）；
 * - 「续借」按钮恒可点（不置灰预判）：是否允许由服务端判定，失败文案原样取服务端 `message`；
 * - 续借成功后原样展示服务端返回的结果字段，并重新拉取列表。
 */
import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { api, type PageResult, type ReaderLoanItem } from '../../api/client';
import {
  ActionButton,
    EmptyState,
  NoticeBar,
  Pagination,
  fieldText,
  formatYuan,
  pickFirstText,
  successNotice,
  useBusyAction,
  useNotice,
} from '../../components';
import { type PageProps } from '../../router';
import {
    READER_LOAN_STATUSES,
  asRecord,
  hashWith,
  numberOrSelf,
  queryPositiveInt,
  queryText,
  summaryEntries,
} from './readerShared';

const PAGE_SIZE = 20;

/** 逾期天数：优先服务端派生字段 overdueDays；缺省时退回 overdueDaysClosed / 0。 */
function overdueDaysOf(row: ReaderLoanItem): string {
  const derived = numberOrSelf(row, ['overdueDays', 'overdue_days']);
  if (derived !== null) return String(derived);
  const closed = numberOrSelf(row, ['overdueDaysClosed', 'overdue_days_closed']);
  return closed === null ? '—' : String(closed);
}

/** 罚款金额（元两位小数）：服务端给出 fineAmountYuan 时原样展示，否则由 fineAmountFen 转元。 */
function fineAmountOf(row: ReaderLoanItem): string {
  const yuan = pickFirstText(row, ['fineAmountYuan', 'fine_amount_yuan'], '');
  if (yuan !== '') return yuan;
  const fen = numberOrSelf(row, ['fineAmountFen', 'fine_amount_fen']);
  return fen === null ? '—' : formatYuan(fen);
}

export default function R3MyLoans({ query, navigate }: PageProps): ReactElement {
  const { notice, show, showError, clear } = useNotice();
  const work = useBusyAction();

  const queryKey = query.toString();
  const filterStatus = queryText(query, 'status');
  const page = queryPositiveInt(query, 'page', 1);

  const [dStatus, setDStatus] = useState(filterStatus);
  const [result, setResult] = useState<PageResult<ReaderLoanItem> | null>(null);
  const [loading, setLoading] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [outcome, setOutcome] = useState<{ title: string; data: Record<string, unknown> } | null>(null);

  useEffect(() => {
    setDStatus(filterStatus);
  }, [queryKey, filterStatus]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    api.reader.loans
      .list(
        {
          status: filterStatus === '' ? undefined : filterStatus,
          page,
          pageSize: PAGE_SIZE,
        },
        controller.signal,
      )
      .then((next) => {
        if (!controller.signal.aborted) setResult(next);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) showError(error);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [filterStatus, page, reloadTick, showError]);

  const go = (next: { status?: string; page?: number }): void => {
    const nextPage = next.page ?? 1;
    navigate(
      hashWith('/my/loans', {
        status: next.status ?? '',
        page: nextPage > 1 ? nextPage : undefined,
      }),
    );
  };

  const handleSearch = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    go({ status: dStatus, page: 1 });
  };

  const handleReset = (): void => {
    setDStatus('');
    navigate(hashWith('/my/loans', {}));
  };

  const handleRenew = (row: ReaderLoanItem, index: number): void => {
    const idText = pickFirstText(row, ['id', 'loanId'], String(index + 1));
    void work.run(async () => {
      clear();
      setOutcome(null);
      try {
        const data = await api.reader.loans.renew(idText);
        setOutcome({ title: `续借（借阅记录编号 ${idText}）`, data: asRecord(data) });
        show(successNotice('续借：服务端已受理'));
        setReloadTick((tick) => tick + 1);
      } catch (error) {
        showError(error);
      }
    });
  };

  const items = result?.items ?? [];
  const outcomeItems = outcome === null ? [] : summaryEntries(outcome.data);

  return (
    <div className="page page--wide" aria-label="我的借阅">
      <h1 className="page-title">我的借阅</h1>
      <p className="muted">仅展示本人的借阅记录；续借是否允许（在借状态、无有效预约、剩余次数、账号与冻结等）以服务端判定为准。</p>

      <NoticeBar notice={notice} onClose={clear} />

      {outcome !== null ? (
        <section className="page-section card" aria-label="续借结果">
          <div className="card-title">续借结果：{outcome.title}</div>
          {outcomeItems.length > 0 ? (
            <dl className="summary">
              {outcomeItems.map((item) => (
                <div key={item.key} className="summary-item">
                  <dt>{item.label}</dt>
                  <dd>{item.text}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="form-hint">服务端未返回需展示的明细字段。</p>
          )}
        </section>
      ) : null}

      <section className="page-section">
        <form className="form form--inline" onSubmit={handleSearch}>
          <div className="form-row">
            <label className="form-label" htmlFor="r3-status">
              借阅状态
            </label>
            <select id="r3-status" className="select" value={dStatus} onChange={(event) => setDStatus(event.target.value)}>
              <option value="">全部</option>
              {READER_LOAN_STATUSES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </div>
          <div className="form-actions">
            <ActionButton type="submit" className="btn-primary">
              查询
            </ActionButton>
            <ActionButton type="button" className="btn-ghost" onClick={handleReset}>
              重置
            </ActionButton>
          </div>
        </form>
      </section>

      <section className="page-section">
        {loading && result === null ? <p className="form-hint">加载中…</p> : null}
        {result !== null && items.length === 0 ? (
          <EmptyState text="暂无借阅记录" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th className="num">借阅编号</th>
                  <th>书名</th>
                  <th>副本编号</th>
                  <th>馆藏位置</th>
                  <th>借出日</th>
                  <th>应还日</th>
                  <th>归还日</th>
                  <th>状态</th>
                  <th className="num">逾期天数</th>
                  <th className="num">已续借次数</th>
                  <th className="num">剩余续借次数</th>
                  <th>罚款金额（元）</th>
                  <th>罚款状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map((row, index) => {
                  const idText = pickFirstText(row, ['id', 'loanId'], `#${index + 1}`);
                  return (
                    <tr key={`${idText}-${index}`}>
                      <td className="num">{idText}</td>
                      <td>{pickFirstText(row, ['title', 'bookTitle', 'biblioTitle'], '—')}</td>
                      <td>{pickFirstText(row, ['copyCode', 'copy_code'], '—')}</td>
                      <td>{pickFirstText(row, ['copyLocation', 'copy_location', 'location'], '—')}</td>
                      <td>{fieldText(row, 'loanDate', '—')}</td>
                      <td>{fieldText(row, 'dueDate', '—')}</td>
                      <td>{fieldText(row, 'returnDate', '—')}</td>
                      <td>{fieldText(row, 'closeType', '—')}</td>
                      <td className="num">{overdueDaysOf(row)}</td>
                      <td className="num">{fieldText(row, 'renewedCount', '—')}</td>
                      <td className="num">{fieldText(row, 'remainingRenew', '—')}</td>
                      <td>{fineAmountOf(row)}</td>
                      <td>{pickFirstText(row, ['fineStatus', 'fine_status'], '—')}</td>
                      <td>
                        <ActionButton
                          type="button"
                          className="btn-primary btn-sm"
                          busy={work.busy}
                          onClick={() => handleRenew(row, index)}
                        >
                          续借
                        </ActionButton>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <Pagination
          pagination={result?.pagination}
          unit="条"
          onPageChange={(nextPage) => go({ status: filterStatus, page: nextPage })}
        />
      </section>
    </div>
  );
}
