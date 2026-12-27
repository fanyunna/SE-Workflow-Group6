/**
 * R-5 我的通知（#/my/notifications）。
 *
 * 依据：DES-20 R-5、DES-37、DES-45、DES-47、REQ-28、NFR-12、NFR-18、AC-39。
 * 约束：
 * - 只展示服务端返回的本人的站内通知（读者范围由服务端按会话主体确定）；通知类型仅三类：
 *   预约到书 / 到书副本变更 / 预约失效（值域仅作提示，展示一律取服务端返回的 type 原文）；
 * - 未读条数取 `/api/auth/me` 的 `unreadNotificationCount`（与后端同口径）；未读筛选下列表分页
 *   `pagination.total` 即未读总数；
 * - 单条已读 / 全部已读后调用 `refresh()` 同步导航未读角标，再重拉列表；
 * - 失败文案原样取服务端 `message`，按钮恒可点（不置灰预判）。
 */
import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { api, type PageResult, type ReaderNotificationItem } from '../../api/client';
import {
  ActionButton,
  EmptyState,
  NoticeBar,
  Pagination,
    UnreadBadge,
  fieldBool,
  formatDateTime,
  pickFirstText,
  successNotice,
  useAuth,
  useBusyAction,
  useNotice,
} from '../../components';
import { type PageProps } from '../../router';
import {
    NOTIFICATION_TYPES,
  asRecord,
  hashWith,
  queryBool,
  queryPositiveInt,
  summaryEntries,
} from './readerShared';

const PAGE_SIZE = 20;

export default function R5Notifications({ query, navigate }: PageProps): ReactElement {
  const { me, refresh } = useAuth();
  const { notice, show, showError, clear } = useNotice();
  const work = useBusyAction();

  const queryKey = query.toString();
  const onlyUnread = queryBool(query, 'unread');
  const page = queryPositiveInt(query, 'page', 1);

  const [dOnlyUnread, setDOnlyUnread] = useState(onlyUnread);
  const [result, setResult] = useState<PageResult<ReaderNotificationItem> | null>(null);
  const [loading, setLoading] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [outcome, setOutcome] = useState<{ title: string; data: Record<string, unknown> } | null>(null);

  useEffect(() => {
    setDOnlyUnread(onlyUnread);
  }, [queryKey, onlyUnread]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    api.reader.notifications
      .list(
        {
          unreadOnly: onlyUnread ? true : undefined,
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
  }, [onlyUnread, page, reloadTick, showError]);

  const go = (next: { unread?: boolean; page?: number }): void => {
    const nextUnread = next.unread ?? onlyUnread;
    const nextPage = next.page ?? 1;
    navigate(
      hashWith('/my/notifications', {
        unread: nextUnread ? 1 : undefined,
        page: nextPage > 1 ? nextPage : undefined,
      }),
    );
  };

  const handleSearch = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    go({ unread: dOnlyUnread, page: 1 });
  };

  const handleReset = (): void => {
    setDOnlyUnread(false);
    navigate(hashWith('/my/notifications', {}));
  };

  const handleMarkRead = (row: ReaderNotificationItem, index: number): void => {
    const idText = pickFirstText(row, ['id'], String(index + 1));
    void work.run(async () => {
      clear();
      setOutcome(null);
      try {
        const data = await api.reader.notifications.markRead(idText);
        setOutcome({ title: `标记已读（通知编号 ${idText}）`, data: asRecord(data) });
        show(successNotice('标记已读：服务端已受理'));
        await refresh();
        setReloadTick((tick) => tick + 1);
      } catch (error) {
        showError(error);
      }
    });
  };

  const handleMarkAllRead = (): void => {
    void work.run(async () => {
      clear();
      setOutcome(null);
      try {
        const data = await api.reader.notifications.markAllRead();
        setOutcome({ title: '全部标为已读', data: asRecord(data) });
        show(successNotice('全部标为已读：服务端已受理'));
        await refresh();
        setReloadTick((tick) => tick + 1);
      } catch (error) {
        showError(error);
      }
    });
  };

  const items = result?.items ?? [];
  const outcomeItems = outcome === null ? [] : summaryEntries(outcome.data);
  const unreadFromMe = me?.unreadNotificationCount ?? 0;
  const unreadFromList = onlyUnread ? (result?.pagination.total ?? null) : null;

  return (
    <div className="page page--wide" aria-label="我的通知">
      <h1 className="page-title">我的通知</h1>
      <p className="muted">
        通知类型：{NOTIFICATION_TYPES.join(' / ')}（仅展示本人的通知）。
      </p>

      <p className="page-summary" aria-label="未读通知条数">
        未读通知条数：<strong>{unreadFromMe}</strong> <UnreadBadge count={unreadFromMe} />
        {unreadFromList !== null ? <span>（未读筛选下共 {unreadFromList} 条）</span> : null}
      </p>

      <NoticeBar notice={notice} onClose={clear} />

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
            <label className="form-label" htmlFor="r5-unread">
              仅看未读
            </label>
            <input
              id="r5-unread"
              type="checkbox"
              checked={dOnlyUnread}
              onChange={(event) => setDOnlyUnread(event.target.checked)}
            />
          </div>
          <div className="form-actions">
            <ActionButton type="submit" className="btn-primary">
              查询
            </ActionButton>
            <ActionButton type="button" className="btn-ghost" onClick={handleReset}>
              重置
            </ActionButton>
            <ActionButton
              type="button"
              className="btn-primary"
              busy={work.busy}
              onClick={handleMarkAllRead}
            >
              全部标为已读
            </ActionButton>
          </div>
        </form>
      </section>

      <section className="page-section">
        {loading && result === null ? <p className="form-hint">加载中…</p> : null}
        {result !== null && items.length === 0 ? (
          <EmptyState text={onlyUnread ? '暂无未读通知' : '暂无通知'} />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th className="num">通知编号</th>
                  <th>类型</th>
                  <th>标题</th>
                  <th>正文</th>
                  <th>时间</th>
                  <th>已读状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map((row, index) => {
                  const idText = pickFirstText(row, ['id'], `#${index + 1}`);
                  const isRead = fieldBool(row, 'isRead', false);
                  return (
                    <tr key={`${idText}-${index}`}>
                      <td className="num">{idText}</td>
                      <td>{pickFirstText(row, ['type'], '—')}</td>
                      <td>{pickFirstText(row, ['title'], '—')}</td>
                      <td>{pickFirstText(row, ['body'], '—')}</td>
                      <td>{formatDateTime(row.createdAt)}</td>
                      <td>{isRead ? '已读' : '未读'}</td>
                      <td>
                        <ActionButton
                          type="button"
                          className="btn-primary btn-sm"
                          busy={work.busy}
                          onClick={() => handleMarkRead(row, index)}
                        >
                          标记已读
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
          onPageChange={(nextPage) => go({ unread: onlyUnread, page: nextPage })}
        />
      </section>
    </div>
  );
}
