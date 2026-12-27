/**
 * R-2 图书检索（#/books，匿名可访问）与图书详情 / 预约入口。
 *
 * 依据：DES-20 R-2、DES-41、DES-44（检索）、REQ-05、REQ-10、REQ-20、NFR-12、NFR-18。
 * 约束：
 * - 查询条件（keyword / categoryId / onlyAvailable / page）与详情（id）放在哈希 query 里，刷新保留；
 * - 只展示服务端返回值（字段用兜底读取，缺字段显示「—」）；不展示任何管理端入口；
 * - 「预约本书」按钮恒可点（不置灰预判）：是否放行由服务端判定，失败文案原样取服务端 `message`；
 * - 匿名点击预约会收到服务端错误（如未登录提示），原样展示并保持按钮可点。
 */
import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { api, type BookDetail, type BookItem, type PageResult } from '../../api/client';
import {
  ActionButton,
  EmptyState,
  NoticeBar,
    Pagination,
  pickFirstText,
  successNotice,
  useBusyAction,
  useNotice,
} from '../../components';
import { READER_LOGIN_HASH, type PageProps } from '../../router';
import {
  asRecord,
  hashWith,
  queryBool,
  queryPositiveInt,
  queryText,
  summaryEntries,
} from './readerShared';

const PAGE_SIZE = 20;

export default function R2Books({ query, navigate }: PageProps): ReactElement {
  const { notice, show, showError, clear } = useNotice();
  const reserveWork = useBusyAction();

  const queryKey = query.toString();
  const keyword = queryText(query, 'keyword');
  const categoryId = queryText(query, 'categoryId');
  const onlyAvailable = queryBool(query, 'onlyAvailable');
  const page = queryPositiveInt(query, 'page', 1);
  const detailId = queryText(query, 'id');

  const [dKeyword, setDKeyword] = useState(keyword);
  const [dCategoryId, setDCategoryId] = useState(categoryId);
  const [dOnlyAvailable, setDOnlyAvailable] = useState(onlyAvailable);

  const [result, setResult] = useState<PageResult<BookItem> | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  const [detail, setDetail] = useState<BookDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<unknown>(null);

  const [reserveOutcome, setReserveOutcome] = useState<Record<string, unknown> | null>(null);

  useEffect(() => {
    setDKeyword(keyword);
    setDCategoryId(categoryId);
    setDOnlyAvailable(onlyAvailable);
  }, [queryKey, keyword, categoryId, onlyAvailable]);

  useEffect(() => {
    const controller = new AbortController();
    setListLoading(true);
    api.books
      .list(
        {
          keyword: keyword === '' ? undefined : keyword,
          categoryId: categoryId === '' ? undefined : categoryId,
          onlyAvailable: onlyAvailable ? true : undefined,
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
        if (!controller.signal.aborted) setListLoading(false);
      });
    return () => controller.abort();
  }, [keyword, categoryId, onlyAvailable, page, reloadTick, showError]);

  useEffect(() => {
    if (detailId === '') {
      setDetail(null);
      setDetailError(null);
      setReserveOutcome(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    setDetailError(null);
    setReserveOutcome(null);
    api.books
      .get(detailId)
      .then((next) => {
        if (!cancelled) setDetail(next);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setDetail(null);
          setDetailError(error);
          showError(error);
        }
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [detailId, reloadTick, showError]);

  const go = (next: {
    keyword?: string;
    categoryId?: string;
    onlyAvailable?: boolean;
    page?: number;
    id?: string;
  }): void => {
    const nextPage = next.page ?? 1;
    navigate(
      hashWith('/books', {
        keyword: next.keyword ?? keyword,
        categoryId: next.categoryId ?? categoryId,
        onlyAvailable: (next.onlyAvailable ?? onlyAvailable) ? 1 : undefined,
        page: nextPage > 1 ? nextPage : undefined,
        id: next.id ?? detailId,
      }),
    );
  };

  const handleSearch = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    go({
      keyword: dKeyword.trim(),
      categoryId: dCategoryId.trim(),
      onlyAvailable: dOnlyAvailable,
      page: 1,
      id: '',
    });
  };

  const handleReset = (): void => {
    setDKeyword('');
    setDCategoryId('');
    setDOnlyAvailable(false);
    navigate(hashWith('/books', {}));
  };

  const handleReserve = (biblioId: string): void => {
    void reserveWork.run(async () => {
      clear();
      setReserveOutcome(null);
      try {
        const data = await api.reader.reservations.create(biblioId);
        setReserveOutcome(asRecord(data));
        show(successNotice('预约：服务端已受理'));
        setReloadTick((tick) => tick + 1);
      } catch (error) {
        showError(error);
      }
    });
  };

  const items = result?.items ?? [];
  const copies = detail?.copies ?? [];
  const outcomeItems = reserveOutcome === null ? [] : summaryEntries(reserveOutcome);

  return (
    <div className="page page--wide" aria-label="图书检索">
      <h1 className="page-title">图书检索</h1>
      <p className="muted">
        匿名即可检索与查看馆藏；预约、续借等操作需先<button type="button" className="btn btn-small" onClick={() => navigate(READER_LOGIN_HASH)}>读者登录</button>。
      </p>

      <NoticeBar notice={notice} onClose={clear} />

      <section className="page-section">
        <form className="form form--inline" onSubmit={handleSearch}>
          <div className="form-row">
            <label className="form-label" htmlFor="r2-keyword">
              关键字
            </label>
            <input
              id="r2-keyword"
              className="input"
              type="text"
              value={dKeyword}
              onChange={(event) => setDKeyword(event.target.value)}
              placeholder="书名 / 作者 / ISBN"
            />
          </div>
          <div className="form-row">
            <label className="form-label" htmlFor="r2-category">
              分类编号
            </label>
            <input
              id="r2-category"
              className="input"
              type="text"
              value={dCategoryId}
              onChange={(event) => setDCategoryId(event.target.value)}
              placeholder="可留空"
            />
          </div>
          <div className="form-row">
            <label className="form-label" htmlFor="r2-available">
              仅有可借副本
            </label>
            <input
              id="r2-available"
              type="checkbox"
              checked={dOnlyAvailable}
              onChange={(event) => setDOnlyAvailable(event.target.checked)}
            />
          </div>
          <div className="form-actions">
            <ActionButton type="submit" className="btn-primary">
              检索
            </ActionButton>
            <ActionButton type="button" className="btn-ghost" onClick={handleReset}>
              重置
            </ActionButton>
          </div>
        </form>
      </section>

      <section className="page-section" aria-label="检索结果">
        {listLoading && result === null ? <p className="form-hint">加载中…</p> : null}
        {result !== null && items.length === 0 ? (
          <EmptyState text="未检索到符合条件的图书" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th className="num">书目编号</th>
                  <th>书名</th>
                  <th>作者</th>
                  <th>ISBN</th>
                  <th>分类</th>
                  <th>出版社</th>
                  <th className="num">在馆可借 / 总副本</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map((row, index) => {
                  const idText = pickFirstText(row, ['id'], `${index + 1}`);
                  const available = pickFirstText(row, ['availableCopyCount'], '—');
                  const total = pickFirstText(row, ['totalCopyCount'], '—');
                  return (
                    <tr key={`${idText}-${index}`}>
                      <td className="num">{idText}</td>
                      <td>{pickFirstText(row, ['title'], '—')}</td>
                      <td>{pickFirstText(row, ['author'], '—')}</td>
                      <td>{pickFirstText(row, ['isbn'], '—')}</td>
                      <td>{pickFirstText(row, ['categoryName', 'categoryId'], '—')}</td>
                      <td>{pickFirstText(row, ['publisher'], '—')}</td>
                      <td className="num">
                        {available} / {total}
                      </td>
                      <td>{pickFirstText(row, ['status', 'inLibrary'], '—')}</td>
                      <td>
                        <button type="button" className="btn btn-small" onClick={() => go({ id: idText })}>
                          查看详情
                        </button>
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
          onPageChange={(nextPage) => go({ page: nextPage })}
        />
      </section>

      {detailId !== '' ? (
        <section className="page-section card" aria-label="图书详情">
          <div className="card-title">
            图书详情（书目编号 {detailId}）
            <button type="button" className="btn btn-small" onClick={() => go({ id: '' })}>
              收起详情
            </button>
          </div>
          {detailLoading && detail === null ? <p className="form-hint">加载中…</p> : null}
          {detailError !== null && detail === null ? (
            <p className="form-hint">详情加载失败，错误信息见上方提示。</p>
          ) : null}
          {detail !== null ? (
            <>
              <dl className="summary">
                <dt>书名</dt>
                <dd>{pickFirstText(detail, ['title'], '—')}</dd>
                <dt>作者</dt>
                <dd>{pickFirstText(detail, ['author'], '—')}</dd>
                <dt>ISBN</dt>
                <dd>{pickFirstText(detail, ['isbn'], '—')}</dd>
                <dt>出版社</dt>
                <dd>{pickFirstText(detail, ['publisher'], '—')}</dd>
                <dt>出版年</dt>
                <dd>{pickFirstText(detail, ['pubYear', 'pub_year'], '—')}</dd>
                <dt>分类</dt>
                <dd>{pickFirstText(detail, ['categoryName', 'categoryId'], '—')}</dd>
                <dt>在馆状态</dt>
                <dd>{pickFirstText(detail, ['inLibrary'], '—')}</dd>
                <dt>在馆可借副本数</dt>
                <dd>{pickFirstText(detail, ['availableCopyCount'], '—')}</dd>
                <dt>总副本数</dt>
                <dd>{pickFirstText(detail, ['totalCopyCount'], '—')}</dd>
                <dt>简介</dt>
                <dd>{pickFirstText(detail, ['summary'], '—')}</dd>
              </dl>

              <div className="form-actions">
                <ActionButton
                  type="button"
                  className="btn-primary"
                  busy={reserveWork.busy}
                  onClick={() => handleReserve(detailId)}
                >
                  预约本书
                </ActionButton>
              </div>

              <h2 className="section-title">副本清单</h2>
              {copies.length === 0 ? (
                <EmptyState text="服务端未返回副本清单" />
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th className="num">副本编号（ID）</th>
                        <th>副本编号</th>
                        <th>馆藏位置</th>
                        <th>状态</th>
                        <th>损坏标记</th>
                      </tr>
                    </thead>
                    <tbody>
                      {copies.map((copy, index) => (
                        <tr key={`${pickFirstText(copy, ['id'], String(index))}-${index}`}>
                          <td className="num">{pickFirstText(copy, ['id'], '—')}</td>
                          <td>{pickFirstText(copy, ['copyCode', 'copy_code'], '—')}</td>
                          <td>{pickFirstText(copy, ['location', 'copyLocation'], '—')}</td>
                          <td>{pickFirstText(copy, ['status'], '—')}</td>
                          <td>{pickFirstText(copy, ['damageFlag', 'damage_flag'], '—')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          ) : null}
        </section>
      ) : null}

      {reserveOutcome !== null ? (
        <section className="page-section card" aria-label="预约结果">
          <div className="card-title">预约结果（服务端返回）</div>
          {outcomeItems.length === 0 ? (
            <p className="form-hint">服务端未返回需展示的明细字段。</p>
          ) : (
            <dl className="summary">
              {outcomeItems.map((item) => (
                <div key={item.key} className="summary-item">
                  <dt>{item.label}</dt>
                  <dd>{item.text}</dd>
                </div>
              ))}
            </dl>
          )}
        </section>
      ) : null}

          </div>
  );
}
