/**
 * A-2 图书检索与详情（管理员端）。
 *
 * 依据：DES-20 A-2、DES-42 公开两行、DES-44、REQ-06、REQ-10、NFR-12、NFR-13、NFR-15。
 * - 检索条件：分类、关键字（书名/作者/ISBN）、在馆状态；结果分页；
 * - 在馆与可借副本数一律展示服务端返回的 `inLibraryCopyCount` / `availableCopyCount`，页面不自行计算；
 * - 详情含副本清单与简介，不展示任何读者信息。
 */
import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { api, type BookDetail, type BookItem, type PageResult } from '../../api/client';
import { ActionButton, EmptyState, NoticeBar, Pagination, fieldBool, fieldNumber, fieldText, formatDateTime, useNotice } from '../../components';
import { buildHash, type PageProps } from '../../router';
import { queryBool, queryPositiveInt, queryText } from './adminShared';

const PAGE_SIZE = 20;

export default function A2Books({ query, navigate }: PageProps): ReactElement {
  const { notice, showError, clear } = useNotice();
  const queryKey = query.toString();
  const keyword = queryText(query, 'keyword');
  const categoryId = queryText(query, 'categoryId');
  const onlyAvailable = queryBool(query, 'onlyAvailable');
  const page = queryPositiveInt(query, 'page', 1);
  const detailId = queryText(query, 'id');

  const [draftKeyword, setDraftKeyword] = useState(keyword);
  const [draftCategoryId, setDraftCategoryId] = useState(categoryId);
  const [draftOnlyAvailable, setDraftOnlyAvailable] = useState(onlyAvailable);

  const [categories, setCategories] = useState<Record<string, unknown>[]>([]);
  const [list, setList] = useState<PageResult<BookItem> | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [detail, setDetail] = useState<BookDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  useEffect(() => {
    setDraftKeyword(keyword);
    setDraftCategoryId(categoryId);
    setDraftOnlyAvailable(onlyAvailable);
  }, [queryKey, keyword, categoryId, onlyAvailable]);

  // 分类下拉（仅作筛选项；失败不影响检索，错误提示由检索请求承担）
  useEffect(() => {
    let cancelled = false;
    api.admin.categories
      .list()
      .then((items) => {
        if (!cancelled) setCategories(items);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  // 检索列表：条件来自哈希 query（用户输入只在本页生效，不写业务判定）
  useEffect(() => {
    const controller = new AbortController();
    setListLoading(true);
    clear();
    api.books
      .list(
        {
          keyword: keyword === '' ? undefined : keyword,
          categoryId: categoryId === '' ? undefined : categoryId,
          onlyAvailable: onlyAvailable ? 'true' : undefined,
          page,
          pageSize: PAGE_SIZE,
        },
        controller.signal,
      )
      .then((result) => {
        if (!controller.signal.aborted) setList(result);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) showError(error);
      })
      .finally(() => {
        if (!controller.signal.aborted) setListLoading(false);
      });
    return () => controller.abort();
  }, [queryKey, keyword, categoryId, onlyAvailable, page, clear, showError]);

  // 详情（含副本清单）
  useEffect(() => {
    if (detailId === '') {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    api.books
      .get(detailId)
      .then((data) => {
        if (!cancelled) setDetail(data);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setDetail(null);
          showError(error);
        }
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [detailId, showError]);

  const go = (next: {
    keyword?: string;
    categoryId?: string;
    onlyAvailable?: boolean;
    page?: number;
    id?: string;
  }): void => {
    const nextPage = next.page ?? 1;
    navigate(
      buildHash('/admin/books', {
        keyword: next.keyword ?? '',
        categoryId: next.categoryId ?? '',
        onlyAvailable: next.onlyAvailable ? 'true' : undefined,
        page: nextPage > 1 ? nextPage : undefined,
        id: next.id,
      }),
    );
  };

  const handleSearch = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    go({
      keyword: draftKeyword.trim(),
      categoryId: draftCategoryId,
      onlyAvailable: draftOnlyAvailable,
      page: 1,
      id: detailId === '' ? undefined : detailId,
    });
  };

  const handleReset = (): void => {
    setDraftKeyword('');
    setDraftCategoryId('');
    setDraftOnlyAvailable(false);
    navigate(buildHash('/admin/books', {}));
  };

  const items = list?.items ?? [];
  const current = { keyword, categoryId, onlyAvailable };

  return (
    <div className="page page--wide" aria-label="图书检索与详情">
      <h1 className="page-title">图书检索与详情</h1>

      <NoticeBar notice={notice} onClose={clear} />

      <section className="page-section">
        <form className="form form--inline" onSubmit={handleSearch}>
          <div className="form-row">
            <label className="form-label" htmlFor="a2-keyword">
              关键字（书名 / 作者 / ISBN）
            </label>
            <input
              id="a2-keyword"
              className="input"
              type="text"
              value={draftKeyword}
              onChange={(event) => setDraftKeyword(event.target.value)}
            />
          </div>
          <div className="form-row">
            <label className="form-label" htmlFor="a2-category">
              分类
            </label>
            <select
              id="a2-category"
              className="select"
              value={draftCategoryId}
              onChange={(event) => setDraftCategoryId(event.target.value)}
            >
              <option value="">全部分类</option>
              {categories.map((category) => {
                const id = fieldText(category, 'id', '');
                return (
                  <option key={id} value={id}>
                    {fieldText(category, 'name')}
                  </option>
                );
              })}
            </select>
          </div>
          <div className="form-row">
            <span className="form-label">在馆状态</span>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={draftOnlyAvailable}
                onChange={(event) => setDraftOnlyAvailable(event.target.checked)}
              />
              仅看有可借副本
            </label>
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

      {detailId !== '' ? (
        <section className="page-section card" aria-label="图书详情">
          <div className="row row--between">
            <h2 className="page-subtitle">图书详情</h2>
            <ActionButton type="button" className="btn-ghost btn-small" onClick={() => go({ ...current, page, id: undefined })}>
              关闭详情
            </ActionButton>
          </div>
          {detailLoading && detail === null ? <p className="form-hint">加载中…</p> : null}
          {detail !== null ? (
            <>
              <dl className="kv">
                <dt>书名</dt>
                <dd>{fieldText(detail, 'title')}</dd>
                <dt>作者</dt>
                <dd>{fieldText(detail, 'author')}</dd>
                <dt>ISBN</dt>
                <dd>{fieldText(detail, 'isbn')}</dd>
                <dt>分类</dt>
                <dd>{fieldText(detail, 'categoryName')}</dd>
                <dt>出版社</dt>
                <dd>{fieldText(detail, 'publisher')}</dd>
                <dt>出版年</dt>
                <dd>{fieldText(detail, 'pubYear')}</dd>
                <dt>书目状态</dt>
                <dd>{fieldText(detail, 'status')}</dd>
                <dt>是否在馆</dt>
                <dd>{fieldBool(detail, 'inLibrary', false) ? '是' : '否'}</dd>
                <dt>在馆副本数</dt>
                <dd>{fieldNumber(detail, 'inLibraryCopyCount', 0)}</dd>
                <dt>可借副本数</dt>
                <dd>{fieldNumber(detail, 'availableCopyCount', 0)}</dd>
                <dt>副本总数</dt>
                <dd>{fieldNumber(detail, 'totalCopyCount', 0)}</dd>
                <dt>简介</dt>
                <dd>{fieldText(detail, 'summary')}</dd>
                <dt>建档时间</dt>
                <dd>{formatDateTime(detail.createdAt)}</dd>
              </dl>

              <h2 className="page-subtitle">副本清单</h2>
              {(detail.copies ?? []).length === 0 ? (
                <EmptyState text="该图书暂无副本" />
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>副本编号</th>
                        <th>馆藏位置</th>
                        <th>状态</th>
                        <th>损坏标记</th>
                        <th>入库时间</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(detail.copies ?? []).map((copy) => (
                        <tr key={copy.id}>
                          <td>{fieldText(copy, 'copyCode')}</td>
                          <td>{fieldText(copy, 'location')}</td>
                          <td>{fieldText(copy, 'status')}</td>
                          <td>{fieldText(copy, 'damageFlag')}</td>
                          <td>{formatDateTime(copy.createdAt)}</td>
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

      <section className="page-section">
        {listLoading && list === null ? <p className="form-hint">加载中…</p> : null}
        {list !== null && items.length === 0 ? (
          <EmptyState text="未找到符合条件的图书" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>书名</th>
                  <th>作者</th>
                  <th>ISBN</th>
                  <th>分类</th>
                  <th>在馆</th>
                  <th className="num">在馆副本数</th>
                  <th className="num">可借副本数</th>
                  <th className="num">副本总数</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map((book) => (
                  <tr key={book.id}>
                    <td>{fieldText(book, 'title')}</td>
                    <td>{fieldText(book, 'author')}</td>
                    <td>{fieldText(book, 'isbn')}</td>
                    <td>{fieldText(book, 'categoryName')}</td>
                    <td>{fieldBool(book, 'inLibrary', false) ? '是' : '否'}</td>
                    <td className="num">{fieldNumber(book, 'inLibraryCopyCount', 0)}</td>
                    <td className="num">{fieldNumber(book, 'availableCopyCount', 0)}</td>
                    <td className="num">{fieldNumber(book, 'totalCopyCount', 0)}</td>
                    <td className="actions">
                      <ActionButton
                        type="button"
                        className="btn-link"
                        onClick={() => go({ ...current, page, id: String(book.id) })}
                      >
                        查看详情
                      </ActionButton>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pagination
          pagination={list?.pagination}
          unit="种"
          onPageChange={(nextPage) => go({ ...current, page: nextPage, id: detailId === '' ? undefined : detailId })}
        />
      </section>
    </div>
  );
}
