/**
 * A-3 书目与馆藏管理（管理员端）。
 *
 * 依据：DES-20 A-3、DES-42 管理端、DES-43（C-10 二次确认）、REQ-07、REQ-08、REQ-09、NFR-12、NFR-13、NFR-15、NFR-18。
 * 范围：书目（新建 / 编辑 / 注销 / 恢复）、副本（登记 / 修改馆藏位置 / 下架 / 上架 / 找回）、分类字典（新建 / 改名 / 启停）。
 * 页面不做任何业务判定：状态迁移、唯一性、被引用提示一律以服务端返回为准（错误文案原样展示 `message`）。
 */
import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import {
  api,
  type AdminRecord,
  type BookDetail,
  type BookItem,
  type PageResult,
} from '../../api/client';
import {
  ActionButton,
  EmptyState,
    NoticeBar,
  Pagination,
  successNotice,
  useBusyAction,
  useConfirm,
  useNotice,
  formatDateTime,
  fieldBool,
  fieldNumber,
  fieldText,
} from '../../components';
import { buildHash, type PageProps } from '../../router';
import { Field, StatusTag, SummaryList } from './adminFields';
import {
  asRecord,
  fieldError,
  optionalInt,
  queryPositiveInt,
  queryText,
  summaryEntries,
} from './adminShared';

const PAGE_SIZE = 20;

interface Outcome {
  title: string;
  data: AdminRecord;
}

function publishYearOf(text: string): number | null | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  return optionalInt(trimmed) ?? Number.NaN;
}

export default function A3Catalog({ query, navigate }: PageProps): ReactElement {
  const { notice, show, showError, clear } = useNotice();
  const { confirm, dialog } = useConfirm();

  const queryKey = query.toString();
  const keyword = queryText(query, 'keyword');
  const page = queryPositiveInt(query, 'page', 1);
  const biblioIdRaw = queryText(query, 'biblioId');
  const biblioId = /^[1-9]\d*$/.test(biblioIdRaw) ? biblioIdRaw : '';

  const createAction = useBusyAction();
  const editAction = useBusyAction();
  const biblioStatusAction = useBusyAction();
  const copyAction = useBusyAction();
  const addCopyAction = useBusyAction();
  const categoryAction = useBusyAction();

  const [reloadTick, setReloadTick] = useState(0);
  const [keywordDraft, setKeywordDraft] = useState(keyword);
  const [list, setList] = useState<PageResult<BookItem> | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [categories, setCategories] = useState<AdminRecord[]>([]);
  const [detail, setDetail] = useState<BookDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  // 新建书目表单
  const [showCreate, setShowCreate] = useState(false);
  const [cTitle, setCTitle] = useState('');
  const [cIsbn, setCIsbn] = useState('');
  const [cAuthor, setCAuthor] = useState('');
  const [cPublisher, setCPublisher] = useState('');
  const [cPubYear, setCPubYear] = useState('');
  const [cCategoryId, setCCategoryId] = useState('');
  const [cSummary, setCSummary] = useState('');
  const [createError, setCreateError] = useState<unknown>(null);

  // 编辑书目表单（打开详情时用服务端详情回填）
  const [eTitle, setETitle] = useState('');
  const [eIsbn, setEIsbn] = useState('');
  const [eAuthor, setEAuthor] = useState('');
  const [ePublisher, setEPublisher] = useState('');
  const [ePubYear, setEPubYear] = useState('');
  const [eCategoryId, setECategoryId] = useState('');
  const [eSummary, setESummary] = useState('');
  const [editError, setEditError] = useState<unknown>(null);

  // 登记副本表单 + 每个副本的位置草稿
  const [nCopyCode, setNCopyCode] = useState('');
  const [nLocation, setNLocation] = useState('');
  const [addCopyError, setAddCopyError] = useState<unknown>(null);
  const [copyLocations, setCopyLocations] = useState<Record<number, string>>({});

  // 分类字典
  const [newCategoryName, setNewCategoryName] = useState('');
  const [newCategoryError, setNewCategoryError] = useState<unknown>(null);
  const [editingCategoryId, setEditingCategoryId] = useState<number | null>(null);
  const [editingCategoryName, setEditingCategoryName] = useState('');
  const [categoryRowError, setCategoryRowError] = useState<unknown>(null);

  useEffect(() => {
    setKeywordDraft(keyword);
  }, [keyword, queryKey]);

  // 书目列表
  useEffect(() => {
    const controller = new AbortController();
    setListLoading(true);
    api.books
      .list(
        { keyword: keyword === '' ? undefined : keyword, page, pageSize: PAGE_SIZE },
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
  }, [keyword, page, reloadTick, showError]);

  // 分类列表
  useEffect(() => {
    let cancelled = false;
    api.admin.categories
      .list()
      .then((items) => {
        if (!cancelled) setCategories(items);
      })
      .catch((error: unknown) => {
        if (!cancelled) showError(error);
      });
    return () => {
      cancelled = true;
    };
  }, [reloadTick, showError]);

  // 书目详情
  useEffect(() => {
    if (biblioId === '') {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    api.books
      .get(biblioId)
      .then((data) => {
        if (cancelled) return;
        setDetail(data);
        setETitle(fieldText(data, 'title', ''));
        setEIsbn(fieldText(data, 'isbn', ''));
        setEAuthor(fieldText(data, 'author', ''));
        setEPublisher(fieldText(data, 'publisher', ''));
        setEPubYear(fieldText(data, 'pubYear', ''));
        setECategoryId(fieldText(data, 'categoryId', ''));
        setESummary(fieldText(data, 'summary', ''));
        const locations: Record<number, string> = {};
        for (const copy of data.copies ?? []) locations[copy.id] = fieldText(copy, 'location', '');
        setCopyLocations(locations);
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
  }, [biblioId, reloadTick, showError]);

  const go = (next: { keyword?: string; page?: number; biblioId?: string }): void => {
    const nextPage = next.page ?? 1;
    navigate(
      buildHash('/admin/catalog', {
        keyword: next.keyword ?? '',
        page: nextPage > 1 ? nextPage : undefined,
        biblioId: next.biblioId,
      }),
    );
  };

  const refreshAll = (): void => {
    setReloadTick((tick) => tick + 1);
  };

  const finish = (title: string, data: unknown, message: string): void => {
    setOutcome({ title, data: asRecord(data) });
    show(successNotice(message));
    refreshAll();
  };

  // ------------------------------------------------------------------ 书目动作

  const handleSearch = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    go({ keyword: keywordDraft.trim(), page: 1, biblioId: biblioId === '' ? undefined : biblioId });
  };

  const handleCreateBiblio = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    await createAction.run(async () => {
      clear();
      setCreateError(null);
      try {
        const created = await api.admin.biblio.create({
          title: cTitle.trim(),
          isbn: cIsbn.trim(),
          author: cAuthor.trim(),
          publisher: cPublisher.trim(),
          pubYear: publishYearOf(cPubYear),
          categoryId: cCategoryId === '' ? undefined : Number(cCategoryId),
          summary: cSummary,
        });
        const createdId = fieldText(created, 'id', '');
        setCTitle('');
        setCIsbn('');
        setCAuthor('');
        setCPublisher('');
        setCPubYear('');
        setCCategoryId('');
        setCSummary('');
        setShowCreate(false);
        setOutcome({ title: '新建书目', data: asRecord(created) });
        show(successNotice(`已新建书目《${fieldText(created, 'title', '')}》（编号 ${createdId}）`));
        refreshAll();
        if (createdId !== '') go({ keyword, page, biblioId: createdId });
      } catch (error) {
        setCreateError(error);
        showError(error);
      }
    });
  };

  const handleEditBiblio = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (biblioId === '') return;
    await editAction.run(async () => {
      clear();
      setEditError(null);
      try {
        const updated = await api.admin.biblio.update(biblioId, {
          title: eTitle.trim(),
          isbn: eIsbn,
          author: eAuthor,
          publisher: ePublisher,
          pubYear: publishYearOf(ePubYear),
          categoryId: Number(eCategoryId),
          summary: eSummary,
        });
        finish('编辑书目', updated, `已保存书目《${fieldText(updated, 'title', '')}》`);
      } catch (error) {
        setEditError(error);
        showError(error);
      }
    });
  };

  const handleDeregister = async (): Promise<void> => {
    if (detail === null) return;
    const title = fieldText(detail, 'title', '');
    const ok = await confirm({
      title: '注销书目',
      message: `确认注销书目《${title}》（编号 ${detail.id}）？`,
      confirmLabel: '确认注销',
      tone: 'danger',
    });
    if (!ok) return;
    await biblioStatusAction.run(async () => {
      clear();
      try {
        const result = await api.admin.biblio.deregister(detail.id);
        finish('注销书目', result, `已注销书目《${title}》`);
      } catch (error) {
        showError(error);
      }
    });
  };

  const handleRestore = async (): Promise<void> => {
    if (detail === null) return;
    const title = fieldText(detail, 'title', '');
    await biblioStatusAction.run(async () => {
      clear();
      try {
        const result = await api.admin.biblio.restore(detail.id);
        finish('恢复书目', result, `已恢复书目《${title}》`);
      } catch (error) {
        showError(error);
      }
    });
  };

  // ------------------------------------------------------------------ 副本动作

  const handleAddCopy = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (biblioId === '') return;
    await addCopyAction.run(async () => {
      clear();
      setAddCopyError(null);
      try {
        const created = await api.admin.biblio.addCopy(biblioId, {
          copyCode: nCopyCode.trim(),
          location: nLocation.trim(),
        });
        setNCopyCode('');
        finish('登记副本', created, `已登记副本 ${fieldText(created, 'copyCode', '')}`);
      } catch (error) {
        setAddCopyError(error);
        showError(error);
      }
    });
  };

  const handleCopyLocation = async (copyId: number): Promise<void> => {
    await copyAction.run(async () => {
      clear();
      try {
        const updated = await api.admin.biblio.updateCopy(copyId, { location: copyLocations[copyId] ?? '' });
        finish('修改馆藏位置', updated, `已保存副本 ${fieldText(updated, 'copyCode', '')} 的馆藏位置`);
      } catch (error) {
        showError(error);
      }
    });
  };

  const handleCopyStatus = async (copyId: number, status: string): Promise<void> => {
    await copyAction.run(async () => {
      clear();
      try {
        const result = await api.admin.biblio.setCopyStatus(copyId, { status });
        finish('设定副本状态', result, `已将副本 ${fieldText(result, 'copyCode', '')} 设为「${status}」`);
      } catch (error) {
        showError(error);
      }
    });
  };

  // ------------------------------------------------------------------ 分类动作

  const handleCreateCategory = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    await categoryAction.run(async () => {
      clear();
      setNewCategoryError(null);
      try {
        const created = await api.admin.categories.create({ name: newCategoryName.trim() });
        setNewCategoryName('');
        finish('新建分类', created, `已新建分类「${fieldText(created, 'name', '')}」`);
      } catch (error) {
        setNewCategoryError(error);
        showError(error);
      }
    });
  };

  const handleRenameCategory = async (categoryId: number): Promise<void> => {
    await categoryAction.run(async () => {
      clear();
      setCategoryRowError(null);
      try {
        const updated = await api.admin.categories.update({ id: categoryId, name: editingCategoryName.trim() });
        setEditingCategoryId(null);
        setEditingCategoryName('');
        finish('分类改名', updated, `已保存分类「${fieldText(updated, 'name', '')}」`);
      } catch (error) {
        setCategoryRowError(error);
        showError(error);
      }
    });
  };

  const handleToggleCategory = async (category: AdminRecord): Promise<void> => {
    const id = fieldNumber(category, 'id', 0);
    const name = fieldText(category, 'name', '');
    const enabled = fieldBool(category, 'enabled', false);
    const nextEnabled = !enabled;
    const ok = await confirm({
      title: nextEnabled ? '启用分类' : '停用分类',
      message: nextEnabled ? `确认启用分类「${name}」？` : `确认停用分类「${name}」？`,
      confirmLabel: nextEnabled ? '确认启用' : '确认停用',
      tone: nextEnabled ? 'primary' : 'danger',
    });
    if (!ok) return;
    await categoryAction.run(async () => {
      clear();
      setCategoryRowError(null);
      try {
        const updated = await api.admin.categories.update({ id, enabled: nextEnabled });
        const activeCount = fieldNumber(updated, 'activeBiblioCount', 0);
        finish(
          nextEnabled ? '启用分类' : '停用分类',
          updated,
          `已${nextEnabled ? '启用' : '停用'}分类「${fieldText(updated, 'name', name)}」（引用该分类的正常书目：${activeCount} 种）`,
        );
      } catch (error) {
        showError(error);
      }
    });
  };

  const items = list?.items ?? [];
  const copies = detail?.copies ?? [];

  return (
    <div className="page page--wide" aria-label="书目与馆藏管理">
      <h1 className="page-title">书目与馆藏管理</h1>

      <NoticeBar notice={notice} onClose={clear} />

      {outcome !== null ? (
        <section className="page-section card" aria-label="最近一次操作结果">
          <div className="card-title">最近一次操作结果：{outcome.title}</div>
          <SummaryList items={summaryEntries(outcome.data)} />
        </section>
      ) : null}

      {/* ---------------------------------------------------------------- 书目列表 */}
      <section className="page-section">
        <h2 className="page-subtitle">书目</h2>
        <div className="row row--between">
          <form className="form form--inline" onSubmit={handleSearch}>
            <div className="form-row">
              <label className="form-label" htmlFor="a3-keyword">
                关键字（书名 / 作者 / ISBN）
              </label>
              <input
                id="a3-keyword"
                className="input"
                type="text"
                value={keywordDraft}
                onChange={(event) => setKeywordDraft(event.target.value)}
              />
            </div>
            <div className="form-actions">
              <ActionButton type="submit" className="btn-primary">
                查询
              </ActionButton>
              <ActionButton
                type="button"
                className="btn-ghost"
                onClick={() => {
                  setKeywordDraft('');
                  go({ keyword: '', page: 1, biblioId: biblioId === '' ? undefined : biblioId });
                }}
              >
                重置
              </ActionButton>
            </div>
          </form>
          <ActionButton type="button" className="btn-primary" onClick={() => setShowCreate((open) => !open)}>
            {showCreate ? '收起新建书目' : '新建书目'}
          </ActionButton>
        </div>

        {showCreate ? (
          <form className="form card" onSubmit={(event) => void handleCreateBiblio(event)} noValidate>
            <div className="card-title">新建书目</div>
            <div className="form-grid">
              <Field label="书名" htmlFor="a3-c-title" required error={fieldError(createError, 'title')}>
                <input
                  id="a3-c-title"
                  className="input"
                  type="text"
                  value={cTitle}
                  onChange={(event) => setCTitle(event.target.value)}
                />
              </Field>
              <Field label="分类" htmlFor="a3-c-category" required error={fieldError(createError, 'categoryId')}>
                <select
                  id="a3-c-category"
                  className="select"
                  value={cCategoryId}
                  onChange={(event) => setCCategoryId(event.target.value)}
                >
                  <option value="">请选择分类</option>
                  {categories.map((category) => (
                    <option key={fieldText(category, 'id', '')} value={fieldText(category, 'id', '')}>
                      {fieldText(category, 'name')}
                      {fieldBool(category, 'enabled', true) ? '' : '（已停用）'}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="作者" htmlFor="a3-c-author" error={fieldError(createError, 'author')}>
                <input
                  id="a3-c-author"
                  className="input"
                  type="text"
                  value={cAuthor}
                  onChange={(event) => setCAuthor(event.target.value)}
                />
              </Field>
              <Field label="ISBN" htmlFor="a3-c-isbn" error={fieldError(createError, 'isbn')}>
                <input
                  id="a3-c-isbn"
                  className="input"
                  type="text"
                  value={cIsbn}
                  onChange={(event) => setCIsbn(event.target.value)}
                />
              </Field>
              <Field label="出版社" htmlFor="a3-c-publisher" error={fieldError(createError, 'publisher')}>
                <input
                  id="a3-c-publisher"
                  className="input"
                  type="text"
                  value={cPublisher}
                  onChange={(event) => setCPublisher(event.target.value)}
                />
              </Field>
              <Field label="出版年" htmlFor="a3-c-pubyear" error={fieldError(createError, 'pubYear')}>
                <input
                  id="a3-c-pubyear"
                  className="input"
                  type="text"
                  inputMode="numeric"
                  value={cPubYear}
                  onChange={(event) => setCPubYear(event.target.value)}
                />
              </Field>
            </div>
            <Field label="简介" htmlFor="a3-c-summary" error={fieldError(createError, 'summary')}>
              <textarea
                id="a3-c-summary"
                className="textarea"
                value={cSummary}
                onChange={(event) => setCSummary(event.target.value)}
              />
            </Field>
            <div className="form-actions">
              <ActionButton type="submit" className="btn-primary" busy={createAction.busy}>
                保存书目
              </ActionButton>
              <ActionButton type="button" className="btn-ghost" onClick={() => setShowCreate(false)}>
                取消
              </ActionButton>
            </div>
          </form>
        ) : null}

        {listLoading && list === null ? <p className="form-hint">加载中…</p> : null}
        {list !== null && items.length === 0 ? (
          <EmptyState text="未找到符合条件的书目" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th className="num">编号</th>
                  <th>书名</th>
                  <th>作者</th>
                  <th>ISBN</th>
                  <th>分类</th>
                  <th>状态</th>
                  <th className="num">在馆副本数</th>
                  <th className="num">可借副本数</th>
                  <th className="num">副本总数</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map((book) => (
                  <tr key={book.id}>
                    <td className="num">{book.id}</td>
                    <td>{fieldText(book, 'title')}</td>
                    <td>{fieldText(book, 'author')}</td>
                    <td>{fieldText(book, 'isbn')}</td>
                    <td>{fieldText(book, 'categoryName')}</td>
                    <td>
                      <StatusTag text={fieldText(book, 'status')} />
                    </td>
                    <td className="num">{fieldNumber(book, 'inLibraryCopyCount', 0)}</td>
                    <td className="num">{fieldNumber(book, 'availableCopyCount', 0)}</td>
                    <td className="num">{fieldNumber(book, 'totalCopyCount', 0)}</td>
                    <td className="actions">
                      <ActionButton
                        type="button"
                        className="btn-link"
                        onClick={() => go({ keyword, page, biblioId: String(book.id) })}
                      >
                        管理书目与副本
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
          onPageChange={(nextPage) => go({ keyword, page: nextPage, biblioId: biblioId === '' ? undefined : biblioId })}
        />
      </section>

      {/* ---------------------------------------------------------------- 书目详情 / 副本 / 编辑 */}
      {biblioId !== '' ? (
        <section className="page-section card" aria-label="书目详情与副本管理">
          <div className="row row--between">
            <h2 className="page-subtitle">书目详情（编号 {biblioId}）</h2>
            <ActionButton type="button" className="btn-ghost btn-small" onClick={() => go({ keyword, page })}>
              关闭详情
            </ActionButton>
          </div>
          {detailLoading && detail === null ? <p className="form-hint">加载中…</p> : null}
          {detail !== null ? (
            <>
              <dl className="kv">
                <dt>书名</dt>
                <dd>{fieldText(detail, 'title')}</dd>
                <dt>书目状态</dt>
                <dd>
                  <StatusTag text={fieldText(detail, 'status')} />
                </dd>
                <dt>分类</dt>
                <dd>{fieldText(detail, 'categoryName')}</dd>
                <dt>作者</dt>
                <dd>{fieldText(detail, 'author')}</dd>
                <dt>ISBN</dt>
                <dd>{fieldText(detail, 'isbn')}</dd>
                <dt>出版社</dt>
                <dd>{fieldText(detail, 'publisher')}</dd>
                <dt>出版年</dt>
                <dd>{fieldText(detail, 'pubYear')}</dd>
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

              <div className="row row--between">
                <h2 className="page-subtitle">编辑书目</h2>
                <div className="row">
                  <ActionButton
                    type="button"
                    className="btn-danger btn-small"
                    busy={biblioStatusAction.busy}
                    onClick={() => void handleDeregister()}
                  >
                    注销书目
                  </ActionButton>
                  <ActionButton
                    type="button"
                    className="btn-small"
                    busy={biblioStatusAction.busy}
                    onClick={() => void handleRestore()}
                  >
                    恢复注销
                  </ActionButton>
                </div>
              </div>
              <form className="form" onSubmit={(event) => void handleEditBiblio(event)} noValidate>
                <div className="form-grid">
                  <Field label="书名" htmlFor="a3-e-title" required error={fieldError(editError, 'title')}>
                    <input
                      id="a3-e-title"
                      className="input"
                      type="text"
                      value={eTitle}
                      onChange={(event) => setETitle(event.target.value)}
                    />
                  </Field>
                  <Field label="分类" htmlFor="a3-e-category" required error={fieldError(editError, 'categoryId')}>
                    <select
                      id="a3-e-category"
                      className="select"
                      value={eCategoryId}
                      onChange={(event) => setECategoryId(event.target.value)}
                    >
                      <option value="">请选择分类</option>
                      {categories.map((category) => (
                        <option key={fieldText(category, 'id', '')} value={fieldText(category, 'id', '')}>
                          {fieldText(category, 'name')}
                          {fieldBool(category, 'enabled', true) ? '' : '（已停用）'}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="作者" htmlFor="a3-e-author" error={fieldError(editError, 'author')}>
                    <input
                      id="a3-e-author"
                      className="input"
                      type="text"
                      value={eAuthor}
                      onChange={(event) => setEAuthor(event.target.value)}
                    />
                  </Field>
                  <Field label="ISBN" htmlFor="a3-e-isbn" error={fieldError(editError, 'isbn')}>
                    <input
                      id="a3-e-isbn"
                      className="input"
                      type="text"
                      value={eIsbn}
                      onChange={(event) => setEIsbn(event.target.value)}
                    />
                  </Field>
                  <Field label="出版社" htmlFor="a3-e-publisher" error={fieldError(editError, 'publisher')}>
                    <input
                      id="a3-e-publisher"
                      className="input"
                      type="text"
                      value={ePublisher}
                      onChange={(event) => setEPublisher(event.target.value)}
                    />
                  </Field>
                  <Field label="出版年" htmlFor="a3-e-pubyear" error={fieldError(editError, 'pubYear')}>
                    <input
                      id="a3-e-pubyear"
                      className="input"
                      type="text"
                      inputMode="numeric"
                      value={ePubYear}
                      onChange={(event) => setEPubYear(event.target.value)}
                    />
                  </Field>
                </div>
                <Field label="简介" htmlFor="a3-e-summary" error={fieldError(editError, 'summary')}>
                  <textarea
                    id="a3-e-summary"
                    className="textarea"
                    value={eSummary}
                    onChange={(event) => setESummary(event.target.value)}
                  />
                </Field>
                <div className="form-actions">
                  <ActionButton type="submit" className="btn-primary" busy={editAction.busy}>
                    保存书目
                  </ActionButton>
                </div>
              </form>

              <h2 className="page-subtitle">副本清单</h2>
              {copies.length === 0 ? (
                <EmptyState text="该图书暂无副本" />
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th className="num">副本 ID</th>
                        <th>副本编号</th>
                        <th>馆藏位置</th>
                        <th>状态</th>
                        <th>损坏标记</th>
                        <th>入库时间</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {copies.map((copy) => (
                        <tr key={copy.id}>
                          <td className="num">{copy.id}</td>
                          <td>{fieldText(copy, 'copyCode')}</td>
                          <td>
                            <input
                              className="input"
                              type="text"
                              aria-label={`副本 ${fieldText(copy, 'copyCode')} 的馆藏位置`}
                              value={copyLocations[copy.id] ?? ''}
                              onChange={(event) =>
                                setCopyLocations((prev) => ({ ...prev, [copy.id]: event.target.value }))
                              }
                            />
                          </td>
                          <td>
                            <StatusTag text={fieldText(copy, 'status')} />
                          </td>
                          <td>{fieldText(copy, 'damageFlag')}</td>
                          <td>{formatDateTime(copy.createdAt)}</td>
                          <td className="actions">
                            <ActionButton
                              type="button"
                              className="btn-link"
                              busy={copyAction.busy}
                              onClick={() => void handleCopyLocation(copy.id)}
                            >
                              保存位置
                            </ActionButton>
                            <ActionButton
                              type="button"
                              className="btn-link"
                              busy={copyAction.busy}
                              onClick={() => void handleCopyStatus(copy.id, '下架')}
                            >
                              下架
                            </ActionButton>
                            <ActionButton
                              type="button"
                              className="btn-link"
                              busy={copyAction.busy}
                              onClick={() => void handleCopyStatus(copy.id, '在馆')}
                            >
                              上架 / 找回（改为在馆）
                            </ActionButton>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <h2 className="page-subtitle">登记副本</h2>
              <form className="form form--inline" onSubmit={(event) => void handleAddCopy(event)} noValidate>
                <Field label="副本编号" htmlFor="a3-n-code" required error={fieldError(addCopyError, 'copyCode')}>
                  <input
                    id="a3-n-code"
                    className="input"
                    type="text"
                    value={nCopyCode}
                    onChange={(event) => setNCopyCode(event.target.value)}
                  />
                </Field>
                <Field label="馆藏位置" htmlFor="a3-n-location" required error={fieldError(addCopyError, 'location')}>
                  <input
                    id="a3-n-location"
                    className="input"
                    type="text"
                    value={nLocation}
                    onChange={(event) => setNLocation(event.target.value)}
                  />
                </Field>
                <div className="form-actions">
                  <ActionButton type="submit" className="btn-primary" busy={addCopyAction.busy}>
                    登记副本
                  </ActionButton>
                </div>
              </form>
            </>
          ) : null}
        </section>
      ) : null}

      {/* ---------------------------------------------------------------- 分类字典 */}
      <section className="page-section">
        <h2 className="page-subtitle">分类字典</h2>
        <form className="form form--inline" onSubmit={(event) => void handleCreateCategory(event)} noValidate>
          <Field label="新分类名称" htmlFor="a3-new-category" required error={fieldError(newCategoryError, 'name')}>
            <input
              id="a3-new-category"
              className="input"
              type="text"
              value={newCategoryName}
              onChange={(event) => setNewCategoryName(event.target.value)}
            />
          </Field>
          <div className="form-actions">
            <ActionButton type="submit" className="btn-primary" busy={categoryAction.busy}>
              新建分类
            </ActionButton>
          </div>
        </form>

        {categories.length === 0 ? (
          <EmptyState text="暂无分类" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th className="num">编号</th>
                  <th>分类名称</th>
                  <th>状态</th>
                  <th className="num">引用书目数（全部）</th>
                  <th className="num">引用书目数（正常）</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {categories.map((category) => {
                  const id = fieldNumber(category, 'id', 0);
                  const enabled = fieldBool(category, 'enabled', false);
                  const editing = editingCategoryId === id;
                  return (
                    <tr key={id}>
                      <td className="num">{id}</td>
                      <td>
                        {editing ? (
                          <input
                            className="input"
                            type="text"
                            aria-label="分类名称"
                            value={editingCategoryName}
                            onChange={(event) => setEditingCategoryName(event.target.value)}
                          />
                        ) : (
                          fieldText(category, 'name')
                        )}
                      </td>
                      <td>
                        <StatusTag text={enabled ? '启用' : '停用'} />
                      </td>
                      <td className="num">{fieldNumber(category, 'biblioCount', 0)}</td>
                      <td className="num">{fieldNumber(category, 'activeBiblioCount', 0)}</td>
                      <td className="actions">
                        {editing ? (
                          <>
                            <ActionButton
                              type="button"
                              className="btn-link"
                              busy={categoryAction.busy}
                              onClick={() => void handleRenameCategory(id)}
                            >
                              保存名称
                            </ActionButton>
                            <ActionButton
                              type="button"
                              className="btn-link"
                              onClick={() => {
                                setEditingCategoryId(null);
                                setEditingCategoryName('');
                                setCategoryRowError(null);
                              }}
                            >
                              取消
                            </ActionButton>
                            {fieldError(categoryRowError, 'name') ? (
                              <span className="field-error">{fieldError(categoryRowError, 'name')}</span>
                            ) : null}
                          </>
                        ) : (
                          <ActionButton
                            type="button"
                            className="btn-link"
                            onClick={() => {
                              setEditingCategoryId(id);
                              setEditingCategoryName(fieldText(category, 'name', ''));
                              setCategoryRowError(null);
                            }}
                          >
                            改名
                          </ActionButton>
                        )}
                        <ActionButton
                          type="button"
                          className="btn-link"
                          busy={categoryAction.busy}
                          onClick={() => void handleToggleCategory(category)}
                        >
                          {enabled ? '停用' : '启用'}
                        </ActionButton>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {dialog}
    </div>
  );
}
