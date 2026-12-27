/**
 * A-7 罚款管理（管理员端）。
 *
 * 依据：DES-20 A-7、DES-43 罚款、REQ-27、REQ-29、NFR-12、NFR-18。
 * 范围：罚款记录筛选（证件号 / 状态 / 分页）、合计展示（金额一律分转元两位小数）、
 * 「核销」动作调用前二次确认，调用后原样展示服务端返回的处置摘要。
 * 页面不做任何可核销判定：按钮不置灰预判，失败文案原样取服务端 `message`。
 */
import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { api, type AdminRecord, type ApiSuccess } from '../../api/client';
import {
  ActionButton,
  EmptyState,
  NoticeBar,
  Pagination,
  formatDateTime,
  formatYuan,
  pickFirstText,
  successNotice,
  useBusyAction,
  useConfirm,
  useNotice,
  fieldText,
} from '../../components';
import { buildHash, type PageProps } from '../../router';
import { StatCard, StatusTag, SummaryList } from './adminFields';
import {
  FINE_STATUSES,
  asRecord,
  numberOf,
  queryPositiveInt,
  queryText,
  recordsOf,
  summaryEntries,
} from './adminShared';

const PAGE_SIZE = 20;

interface Outcome {
  title: string;
  data: AdminRecord;
}

export default function A7Fines({ query, navigate }: PageProps): ReactElement {
  const { notice, show, showError, clear } = useNotice();
  const { confirm, dialog } = useConfirm();
  const work = useBusyAction();

  const queryKey = query.toString();
  const filterCardNo = queryText(query, 'cardNo');
  const filterStatus = queryText(query, 'status');
  const page = queryPositiveInt(query, 'page', 1);

  const [dCardNo, setDCardNo] = useState(filterCardNo);
  const [dStatus, setDStatus] = useState(filterStatus);

  const [envelope, setEnvelope] = useState<ApiSuccess<unknown> | null>(null);
  const [loading, setLoading] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  useEffect(() => {
    setDCardNo(filterCardNo);
    setDStatus(filterStatus);
  }, [queryKey, filterCardNo, filterStatus]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    api.admin.fines
      .listEnvelope(
        {
          cardNo: filterCardNo === '' ? undefined : filterCardNo,
          status: filterStatus === '' ? undefined : filterStatus,
          page,
          pageSize: PAGE_SIZE,
        },
        controller.signal,
      )
      .then((next) => {
        if (!controller.signal.aborted) setEnvelope(next);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) showError(error);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [filterCardNo, filterStatus, page, reloadTick, showError]);

  const go = (next: { cardNo?: string; status?: string; page?: number }): void => {
    const nextPage = next.page ?? 1;
    navigate(
      buildHash('/admin/fines', {
        cardNo: next.cardNo ?? '',
        status: next.status ?? '',
        page: nextPage > 1 ? nextPage : undefined,
      }),
    );
  };

  const handleSearch = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    go({ cardNo: dCardNo.trim(), status: dStatus, page: 1 });
  };

  const handleReset = (): void => {
    setDCardNo('');
    setDStatus('');
    navigate(buildHash('/admin/fines', {}));
  };

  const handlePayoff = async (row: AdminRecord): Promise<void> => {
    const idText = pickFirstText(row, ['id', 'fineId'], '');
    const amountFen = numberOf(row, ['amountFen', 'amount_fen', 'fineAmountFen']);
    const amountText = amountFen === null ? '—' : formatYuan(amountFen);
    const readerText = pickFirstText(row, ['readerName', 'name'], '—');
    const ok = await confirm({
      title: '核销罚款',
      message: `确认核销该罚款（编号 ${idText === '' ? '—' : idText}，读者 ${readerText}，金额 ${amountText}）？核销后不可撤销。`,
      confirmLabel: '确认核销',
      tone: 'danger',
    });
    if (!ok) return;
    await work.run(async () => {
      clear();
      setOutcome(null);
      try {
        const data = await api.admin.fines.payoff(idText);
        setOutcome({ title: '核销罚款', data: asRecord(data) });
        show(successNotice('核销罚款：服务端已受理'));
        setReloadTick((tick) => tick + 1);
      } catch (error) {
        showError(error);
      }
    });
  };

  // 兼容两种 data 形状：数组（本页列表）或对象 { items, totalAmountFen, unpaidAmountFen, paidAmountFen }。
  const rawData = envelope?.data;
  const dataObject = asRecord(rawData);
  const items: AdminRecord[] = Array.isArray(rawData)
    ? recordsOf(rawData)
    : recordsOf(dataObject.items ?? dataObject.records ?? dataObject.list);

  const serverTotalFen = numberOf(dataObject, [
    'totalAmountFen',
    'totalAmount',
    'totalFen',
    'total_fen',
    'sumAmountFen',
  ]);
  const serverUnpaidFen = numberOf(dataObject, [
    'unpaidAmountFen',
    'unpaidFen',
    'unpaidTotalFen',
    'pendingAmountFen',
  ]);
  const serverPaidFen = numberOf(dataObject, ['paidAmountFen', 'paidFen', 'paidTotalFen']);

  const pageTotalFen = items.reduce((sum, row) => {
    const fen = numberOf(row, ['amountFen', 'amount_fen', 'fineAmountFen']);
    return sum + (fen ?? 0);
  }, 0);

  const outcomeItems = outcome === null ? [] : summaryEntries(outcome.data);

  return (
    <div className="page page--wide" aria-label="罚款管理">
      <h1 className="page-title">罚款管理</h1>

      <NoticeBar notice={notice} onClose={clear} />

      {outcome !== null ? (
        <section className="page-section card" aria-label="处置摘要">
          <div className="card-title">处置摘要：{outcome.title}</div>
          {outcomeItems.length > 0 ? (
            <SummaryList items={outcomeItems} />
          ) : (
            <p className="form-hint">服务端未返回需展示的明细字段。</p>
          )}
        </section>
      ) : null}

      <section className="page-section">
        <form className="form form--inline" onSubmit={handleSearch}>
          <div className="form-row">
            <label className="form-label" htmlFor="a7-cardno">
              读者证件号
            </label>
            <input
              id="a7-cardno"
              className="input"
              type="text"
              value={dCardNo}
              onChange={(event) => setDCardNo(event.target.value)}
            />
          </div>
          <div className="form-row">
            <label className="form-label" htmlFor="a7-status">
              罚款状态
            </label>
            <select
              id="a7-status"
              className="select"
              value={dStatus}
              onChange={(event) => setDStatus(event.target.value)}
            >
              <option value="">全部</option>
              {FINE_STATUSES.map((value) => (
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

      <section className="page-section stats" aria-label="罚款合计">
        {serverTotalFen !== null ? (
          <StatCard label="合计金额（筛选结果）" value={formatYuan(serverTotalFen)} />
        ) : null}
        {serverUnpaidFen !== null ? (
          <StatCard label="待缴金额（筛选结果）" value={formatYuan(serverUnpaidFen)} />
        ) : null}
        {serverPaidFen !== null ? (
          <StatCard label="已缴金额（筛选结果）" value={formatYuan(serverPaidFen)} />
        ) : null}
        {serverTotalFen === null ? (
          <StatCard label="本页合计（按本页金额相加）" value={formatYuan(pageTotalFen)} />
        ) : null}
      </section>

      <section className="page-section">
        {loading && envelope === null ? <p className="form-hint">加载中…</p> : null}
        {envelope !== null && items.length === 0 ? (
          <EmptyState text="暂无罚款记录" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th className="num">罚款编号</th>
                  <th>读者</th>
                  <th>证件号</th>
                  <th>书名</th>
                  <th>副本编号</th>
                  <th className="num">逾期天数</th>
                  <th className="num">金额</th>
                  <th>状态</th>
                  <th>生成时间</th>
                  <th>核销时间</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map((row, index) => {
                  const idText = pickFirstText(row, ['id', 'fineId'], `#${index + 1}`);
                  const amountFen = numberOf(row, ['amountFen', 'amount_fen', 'fineAmountFen']);
                  const overdueDays = numberOf(row, ['overdueDays', 'overdue_days']);
                  const statusText = fieldText(row, 'status', '—');
                  const paidAt = row.paidAt ?? row.paid_at ?? row.paidDate;
                  return (
                    <tr key={`${idText}-${index}`}>
                      <td className="num">{pickFirstText(row, ['id', 'fineId'], '—')}</td>
                      <td>{pickFirstText(row, ['readerName', 'name'], '—')}</td>
                      <td>{pickFirstText(row, ['cardNo', 'cardNoDisplay', 'cardNoMasked'], '—')}</td>
                      <td>{pickFirstText(row, ['title', 'bookTitle', 'biblioTitle'], '—')}</td>
                      <td>{fieldText(row, 'copyCode')}</td>
                      <td className="num">{overdueDays === null ? '—' : overdueDays}</td>
                      <td className="num">{amountFen === null ? '—' : formatYuan(amountFen)}</td>
                      <td>
                        <StatusTag text={statusText} />
                      </td>
                      <td>{formatDateTime(row.createdAt ?? row.created_at)}</td>
                      <td>{formatDateTime(paidAt)}</td>
                      <td>
                        <ActionButton
                          type="button"
                          className="btn-primary btn-sm"
                          busy={work.busy}
                          onClick={() => void handlePayoff(row)}
                        >
                          核销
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
          pagination={envelope?.pagination}
          unit="条"
          onPageChange={(nextPage) =>
            go({ cardNo: filterCardNo, status: filterStatus, page: nextPage })
          }
        />
      </section>

      {dialog}
    </div>
  );
}
