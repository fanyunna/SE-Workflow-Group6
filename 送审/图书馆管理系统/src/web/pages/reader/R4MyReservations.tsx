/**
 * R-4 我的预约（#/my/reservations）。
 *
 * 依据：DES-20 R-4、DES-44（读者预约）、DES-35、DES-74、REQ-20、REQ-21、NFR-12、NFR-18、AC-34。
 * 约束：
 * - 只展示服务端返回的本人的预约（读者范围由服务端按会话主体确定，页面不传读者 id）；
 * - 展示队列位次（queuePosition）、排在前面的排队数（queuedAhead）、到书日与保留截止日、锁定副本、终态原因；
 * - 下单（biblioId）与取消：是否放行一律以服务端判定为准，失败文案原样取服务端 `message`；
 * - 取消预约前必须二次确认（C-4）；按钮恒可点（不置灰预判）。
 */
import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { api, type PageResult, type ReaderReservationItem } from '../../api/client';
import {
  ActionButton,
    EmptyState,
  NoticeBar,
  Pagination,
  fieldText,
  formatDateTime,
  pickFirstText,
  successNotice,
  useBusyAction,
  useConfirm,
  useNotice,
} from '../../components';
import { type PageProps } from '../../router';
import {
    READER_RESERVATION_STATUSES,
  asRecord,
  hashWith,
  numberOrSelf,
  queryPositiveInt,
  queryText,
  summaryEntries,
} from './readerShared';

const PAGE_SIZE = 20;

export default function R4MyReservations({ query, navigate }: PageProps): ReactElement {
  const { notice, show, showError, clear } = useNotice();
  const { confirm, dialog } = useConfirm();
  const work = useBusyAction();

  const queryKey = query.toString();
  const filterStatus = queryText(query, 'status');
  const page = queryPositiveInt(query, 'page', 1);

  const [dStatus, setDStatus] = useState(filterStatus);
  const [result, setResult] = useState<PageResult<ReaderReservationItem> | null>(null);
  const [loading, setLoading] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  const [biblioId, setBiblioId] = useState('');
  const [outcome, setOutcome] = useState<{ title: string; data: Record<string, unknown> } | null>(null);

  useEffect(() => {
    setDStatus(filterStatus);
  }, [queryKey, filterStatus]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    api.reader.reservations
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
      hashWith('/my/reservations', {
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
    navigate(hashWith('/my/reservations', {}));
  };

  const handleCreate = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void work.run(async () => {
      clear();
      setOutcome(null);
      try {
        const data = await api.reader.reservations.create(biblioId.trim());
        setOutcome({ title: '预约下单', data: asRecord(data) });
        show(successNotice('预约下单：服务端已受理'));
        setReloadTick((tick) => tick + 1);
      } catch (error) {
        showError(error);
      }
    });
  };

  const handleCancel = async (row: ReaderReservationItem, index: number): Promise<void> => {
    const idText = pickFirstText(row, ['id', 'reservationId'], String(index + 1));
    const titleText = pickFirstText(row, ['title', 'bookTitle', 'biblioTitle'], '—');
    const statusText = pullStatus(row);
    const ok = await confirm({
      title: '取消预约',
      message: `确认取消该预约（预约编号 ${idText}，书目《${titleText}》，当前状态「${statusText}」）？取消后不可恢复。`,
      confirmLabel: '确认取消预约',
      tone: 'danger',
    });
    if (!ok) return;
    await work.run(async () => {
      clear();
      setOutcome(null);
      try {
        const data = await api.reader.reservations.cancel(idText);
        setOutcome({ title: `取消预约（预约编号 ${idText}）`, data: asRecord(data) });
        show(successNotice('取消预约：服务端已受理'));
        setReloadTick((tick) => tick + 1);
      } catch (error) {
        showError(error);
      }
    });
  };

  const items = result?.items ?? [];
  const outcomeItems = outcome === null ? [] : summaryEntries(outcome.data);

  return (
    <div className="page page--wide" aria-label="我的预约">
      <h1 className="page-title">我的预约</h1>
      <p className="muted">仅展示本人的预约记录；是否可下单、位次与保留截止日以服务端返回为准。</p>

      <NoticeBar notice={notice} onClose={clear} />

      <section className="page-section card" aria-label="预约下单">
        <div className="card-title">预约下单</div>
        <form className="form form--inline" onSubmit={handleCreate} noValidate>
          <div className="form-row">
            <label className="form-label" htmlFor="r4-biblio">
              书目编号
            </label>
            <input
              id="r4-biblio"
              className="input"
              type="text"
              value={biblioId}
              onChange={(event) => setBiblioId(event.target.value)}
              placeholder="请输入书目编号（可在图书检索页查看）"
            />
          </div>
          <div className="form-actions">
            <ActionButton type="submit" className="btn-primary" busy={work.busy}>
              提交预约
            </ActionButton>
          </div>
        </form>
      </section>

      {outcome !== null ? (
        <section className="page-section card" aria-label="处置摘要">
          <div className="card-title">处置摘要：{outcome.title}</div>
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
            <label className="form-label" htmlFor="r4-status">
              预约状态
            </label>
            <select id="r4-status" className="select" value={dStatus} onChange={(event) => setDStatus(event.target.value)}>
              <option value="">全部</option>
              {READER_RESERVATION_STATUSES.map((value) => (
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
          <EmptyState text="暂无预约记录" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th className="num">预约编号</th>
                  <th>书名</th>
                  <th>状态</th>
                  <th>下单时间</th>
                  <th>到书日</th>
                  <th>保留截止日</th>
                  <th className="num">队列位次</th>
                  <th className="num">已排队人数</th>
                  <th>锁定副本</th>
                  <th>终态原因</th>
                  <th>终态时间</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map((row, index) => {
                  const idText = pickFirstText(row, ['id', 'reservationId'], `#${index + 1}`);
                  const queuePosition = numberOrSelf(row, ['queuePosition', 'queue_position']);
                  const queuedAhead = numberOrSelf(row, ['queuedAhead', 'queued_ahead']);
                  const readyDate = pickFirstText(row, ['readyDate', 'ready_date'], '—');
                  const holdDeadline = pickFirstText(row, ['holdDeadline', 'hold_deadline'], '—');
                  const terminalAt = pickFirstText(row, ['terminalAt', 'terminal_at'], '');
                  return (
                    <tr key={`${idText}-${index}`}>
                      <td className="num">{idText}</td>
                      <td>{pickFirstText(row, ['title', 'bookTitle', 'biblioTitle'], '—')}</td>
                      <td>{pullStatus(row)}</td>
                      <td>{formatDateTime(pickFirstText(row, ['createdAt', 'created_at'], ''), '—')}</td>
                      <td>{readyDate}</td>
                      <td>{holdDeadline}</td>
                      <td className="num">{queuePosition === null ? '—' : queuePosition}</td>
                      <td className="num">{queuedAhead === null ? '—' : queuedAhead}</td>
                      <td>{pickFirstText(row, ['lockedCopyCode', 'locked_copy_code'], '—')}</td>
                      <td>{pickFirstText(row, ['terminalReason', 'terminal_reason'], '—')}</td>
                      <td>{terminalAt === '' ? '—' : formatDateTime(terminalAt, terminalAt)}</td>
                      <td>
                        <ActionButton
                          type="button"
                          className="btn-danger btn-sm"
                          busy={work.busy}
                          onClick={() => void handleCancel(row, index)}
                        >
                          取消预约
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

      {dialog}
    </div>
  );
}

/** 预约状态（服务端字段 status；缺省显示「—」）。 */
function pullStatus(row: ReaderReservationItem): string {
  return fieldText(row, 'status', '—');
}
