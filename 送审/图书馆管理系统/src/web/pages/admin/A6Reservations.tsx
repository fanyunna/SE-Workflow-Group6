/**
 * A-6 预约管理（管理员端）。
 *
 * 依据：DES-20 A-6、DES-46 预约、REQ-22、REQ-29、NFR-12、NFR-18。
 * 范围：预约记录筛选（状态 / 证件号 / 分页）与列表展示（队列位次、到书日、保留截止日、终态原因、锁定副本编号），
 * 提供「取消 / 释放」动作，调用前二次确认，调用后原样展示服务端返回的处置摘要。
 * 页面不做任何可取消判定：按钮不置灰预判，失败文案原样取服务端 `message`。
 */
import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { api, type AdminRecord, type PageResult } from '../../api/client';
import {
  ActionButton,
  EmptyState,
  NoticeBar,
  Pagination,
  formatDateTime,
  pickFirstText,
  successNotice,
  useBusyAction,
  useConfirm,
  useNotice,
  fieldText,
} from '../../components';
import { buildHash, type PageProps } from '../../router';
import { StatusTag, SummaryList } from './adminFields';
import {
  RESERVATION_STATUSES,
  asRecord,
  numberOf,
  queryPositiveInt,
  queryText,
  summaryEntries,
} from './adminShared';

const PAGE_SIZE = 20;

interface Outcome {
  title: string;
  data: AdminRecord;
}

export default function A6Reservations({ query, navigate }: PageProps): ReactElement {
  const { notice, show, showError, clear } = useNotice();
  const { confirm, dialog } = useConfirm();
  const work = useBusyAction();

  const queryKey = query.toString();
  const filterStatus = queryText(query, 'status');
  const filterCardNo = queryText(query, 'cardNo');
  const page = queryPositiveInt(query, 'page', 1);

  const [dStatus, setDStatus] = useState(filterStatus);
  const [dCardNo, setDCardNo] = useState(filterCardNo);

  const [result, setResult] = useState<PageResult<AdminRecord> | null>(null);
  const [loading, setLoading] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  const [outcome, setOutcome] = useState<Outcome | null>(null);

  useEffect(() => {
    setDStatus(filterStatus);
    setDCardNo(filterCardNo);
  }, [queryKey, filterStatus, filterCardNo]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    api.admin.reservations
      .list(
        {
          status: filterStatus === '' ? undefined : filterStatus,
          cardNo: filterCardNo === '' ? undefined : filterCardNo,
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
  }, [filterStatus, filterCardNo, page, reloadTick, showError]);

  const go = (next: { status?: string; cardNo?: string; page?: number }): void => {
    const nextPage = next.page ?? 1;
    navigate(
      buildHash('/admin/reservations', {
        status: next.status ?? '',
        cardNo: next.cardNo ?? '',
        page: nextPage > 1 ? nextPage : undefined,
      }),
    );
  };

  const handleSearch = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    go({ status: dStatus, cardNo: dCardNo.trim(), page: 1 });
  };

  const handleReset = (): void => {
    setDStatus('');
    setDCardNo('');
    navigate(buildHash('/admin/reservations', {}));
  };

  const handleCancel = async (row: AdminRecord): Promise<void> => {
    const idText = pickFirstText(row, ['id', 'reservationId'], '');
    const titleText = pickFirstText(row, ['title', 'bookTitle', 'biblioTitle'], '—');
    const ok = await confirm({
      title: '取消 / 释放预约',
      message: `确认取消该预约（预约编号 ${idText === '' ? '—' : idText}，书目《${titleText}》）？服务端将按规则顺延队列。`,
      confirmLabel: '确认取消预约',
      tone: 'danger',
    });
    if (!ok) return;
    await work.run(async () => {
      clear();
      setOutcome(null);
      try {
        const data = await api.admin.reservations.cancel(idText);
        setOutcome({ title: '取消 / 释放预约', data: asRecord(data) });
        show(successNotice('取消 / 释放预约：服务端已受理'));
        setReloadTick((tick) => tick + 1);
      } catch (error) {
        showError(error);
      }
    });
  };

  const items = result?.items ?? [];
  const outcomeItems = outcome === null ? [] : summaryEntries(outcome.data);

  return (
    <div className="page page--wide" aria-label="预约管理">
      <h1 className="page-title">预约管理</h1>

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
            <label className="form-label" htmlFor="a6-status">
              预约状态
            </label>
            <select
              id="a6-status"
              className="select"
              value={dStatus}
              onChange={(event) => setDStatus(event.target.value)}
            >
              <option value="">全部</option>
              {RESERVATION_STATUSES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </div>
          <div className="form-row">
            <label className="form-label" htmlFor="a6-cardno">
              读者证件号
            </label>
            <input
              id="a6-cardno"
              className="input"
              type="text"
              value={dCardNo}
              onChange={(event) => setDCardNo(event.target.value)}
            />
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
          <EmptyState text="暂无预约记录" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th className="num">预约编号</th>
                  <th>书名</th>
                  <th>读者</th>
                  <th>证件号</th>
                  <th>状态</th>
                  <th>下单时间</th>
                  <th>到书日</th>
                  <th>保留截止日</th>
                  <th className="num">队列位次</th>
                  <th>锁定副本</th>
                  <th>终态原因</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map((row, index) => {
                  const idText = pickFirstText(row, ['id', 'reservationId'], `#${index + 1}`);
                  const statusText = fieldText(row, 'status', '—');
                  const queuePosition = numberOf(row, ['queuePosition', 'queue_position']);
                  return (
                    <tr key={`${idText}-${index}`}>
                      <td className="num">{pickFirstText(row, ['id', 'reservationId'], '—')}</td>
                      <td>{pickFirstText(row, ['title', 'bookTitle', 'biblioTitle'], '—')}</td>
                      <td>{pickFirstText(row, ['readerName', 'name'], '—')}</td>
                      <td>{pickFirstText(row, ['cardNo', 'cardNoMasked'], '—')}</td>
                      <td>
                        <StatusTag text={statusText} />
                      </td>
                      <td>{formatDateTime(row.createdAt)}</td>
                      <td>{fieldText(row, 'readyDate', '—')}</td>
                      <td>{fieldText(row, 'holdDeadline', '—')}</td>
                      <td className="num">{queuePosition === null ? '—' : queuePosition}</td>
                      <td>{pickFirstText(row, ['copyCode', 'lockedCopyCode'], '—')}</td>
                      <td>{pickFirstText(row, ['terminalReason', 'terminal_reason'], '—')}</td>
                      <td>
                        <ActionButton
                          type="button"
                          className="btn-danger btn-sm"
                          busy={work.busy}
                          onClick={() => void handleCancel(row)}
                        >
                          取消 / 释放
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
          onPageChange={(nextPage) =>
            go({ status: filterStatus, cardNo: filterCardNo, page: nextPage })
          }
        />
      </section>

      {dialog}
    </div>
  );
}
