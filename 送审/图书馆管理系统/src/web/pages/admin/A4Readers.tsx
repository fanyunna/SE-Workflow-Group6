/**
 * A-4 读者管理（管理员端）。
 *
 * 依据：DES-20 A-4、DES-41 后 6 行、DES-46/78、REQ-11、REQ-12、NFR-12、NFR-13、NFR-18、C-4。
 * 范围：列表筛选 + 分页、开户、编辑（姓名/读者类型/联系方式，证件号不可改）、重置口令、启停。
 * 破坏性操作（停用读者、重置口令）先二次确认；停用/重置的结果摘要原样展示服务端返回字段。
 */
import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { api, type AdminRecord, type PageResult } from '../../api/client';
import {
  ActionButton,
  EmptyState,
  NoticeBar,
    Pagination,
  fieldBool,
  fieldNumber,
  fieldText,
  formatDateTime,
  successNotice,
  useBusyAction,
  useConfirm,
  useNotice,
} from '../../components';
import { buildHash, type PageProps } from '../../router';
import { Field, StatusTag, SummaryList } from './adminFields';
import {
  READER_STATUSES,
  READER_TYPES,
  asRecord,
  fieldError,
  queryPositiveInt,
  queryText,
  summaryEntries,
} from './adminShared';

const PAGE_SIZE = 20;

interface Outcome {
  title: string;
  data: AdminRecord;
}

export default function A4Readers({ query, navigate }: PageProps): ReactElement {
  const { notice, show, showError, clear } = useNotice();
  const { confirm, dialog } = useConfirm();

  const queryKey = query.toString();
  const cardNo = queryText(query, 'cardNo');
  const name = queryText(query, 'name');
  const readerType = queryText(query, 'readerType');
  const status = queryText(query, 'status');
  const page = queryPositiveInt(query, 'page', 1);

  const [dCardNo, setDCardNo] = useState(cardNo);
  const [dName, setDName] = useState(name);
  const [dReaderType, setDReaderType] = useState(readerType);
  const [dStatus, setDStatus] = useState(status);

  const createAction = useBusyAction();
  const editAction = useBusyAction();
  const resetAction = useBusyAction();
  const statusAction = useBusyAction();

  const [reloadTick, setReloadTick] = useState(0);
  const [list, setList] = useState<PageResult<AdminRecord> | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  // 开户表单
  const [rName, setRName] = useState('');
  const [rCardNo, setRCardNo] = useState('');
  const [rType, setRType] = useState<string>(READER_TYPES[0]);
  const [rContact, setRContact] = useState('');
  const [rPassword, setRPassword] = useState('');
  const [createError, setCreateError] = useState<unknown>(null);

  // 当前选中读者（编辑 / 重置口令共用）
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [eCardNo, setECardNo] = useState('');
  const [eName, setEName] = useState('');
  const [eType, setEType] = useState<string>(READER_TYPES[0]);
  const [eContact, setEContact] = useState('');
  const [editError, setEditError] = useState<unknown>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [resetError, setResetError] = useState<unknown>(null);

  useEffect(() => {
    setDCardNo(cardNo);
    setDName(name);
    setDReaderType(readerType);
    setDStatus(status);
  }, [queryKey, cardNo, name, readerType, status]);

  useEffect(() => {
    const controller = new AbortController();
    setListLoading(true);
    api.admin.readers
      .list(
        {
          cardNo: cardNo === '' ? undefined : cardNo,
          name: name === '' ? undefined : name,
          readerType: readerType === '' ? undefined : readerType,
          status: status === '' ? undefined : status,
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
  }, [cardNo, name, readerType, status, page, reloadTick, showError]);

  const go = (next: { cardNo?: string; name?: string; readerType?: string; status?: string; page?: number }): void => {
    const nextPage = next.page ?? 1;
    navigate(
      buildHash('/admin/readers', {
        cardNo: next.cardNo ?? '',
        name: next.name ?? '',
        readerType: next.readerType ?? '',
        status: next.status ?? '',
        page: nextPage > 1 ? nextPage : undefined,
      }),
    );
  };

  const refreshList = (): void => {
    setReloadTick((tick) => tick + 1);
  };

  const finish = (title: string, data: unknown, message: string): void => {
    setOutcome({ title, data: asRecord(data) });
    show(successNotice(message));
    refreshList();
  };

  const handleSearch = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    go({
      cardNo: dCardNo.trim(),
      name: dName.trim(),
      readerType: dReaderType,
      status: dStatus,
      page: 1,
    });
  };

  const handleResetFilters = (): void => {
    setDCardNo('');
    setDName('');
    setDReaderType('');
    setDStatus('');
    navigate(buildHash('/admin/readers', {}));
  };

  const handleCreate = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    await createAction.run(async () => {
      clear();
      setCreateError(null);
      try {
        const created = await api.admin.readers.create({
          name: rName.trim(),
          cardNo: rCardNo.trim(),
          readerType: rType,
          initialPassword: rPassword,
          contact: rContact.trim(),
        });
        setRName('');
        setRCardNo('');
        setRType(READER_TYPES[0]);
        setRContact('');
        setRPassword('');
        finish('读者开户', created, `已开户：${fieldText(created, 'name', '')}（证件号 ${fieldText(created, 'cardNo', '')}）`);
      } catch (error) {
        setCreateError(error);
        showError(error);
      }
    });
  };

    const selectReader = (reader: AdminRecord): void => {
    setSelectedId(fieldNumber(reader, 'id', 0));
    setECardNo(fieldText(reader, 'cardNo', ''));
    setEName(fieldText(reader, 'name', ''));
    setEType(fieldText(reader, 'readerType', READER_TYPES[0]));
    setEContact(fieldText(reader, 'contact', ''));
    setEditError(null);
    setResetError(null);
    setResetPassword('');
  };

  const handleEdit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (selectedId === null) return;
    await editAction.run(async () => {
      clear();
      setEditError(null);
      try {
        const updated = await api.admin.readers.update(selectedId, {
          name: eName.trim(),
          readerType: eType,
          contact: eContact,
        });
        finish('编辑读者', updated, `已保存读者：${fieldText(updated, 'name', '')}`);
        selectReader(updated);
      } catch (error) {
        setEditError(error);
        showError(error);
      }
    });
  };

  const handleResetPassword = async (reader: AdminRecord): Promise<void> => {
    selectReader(reader);
    const ok = await confirm({
      title: '重置读者口令',
      message: `确认重置读者「${fieldText(reader, 'name', '')}」（证件号 ${fieldText(reader, 'cardNo', '')}）的口令？重置后其既有会话将立即失效。`,
      confirmLabel: '确认重置',
      tone: 'danger',
    });
    if (!ok) return;
    await resetAction.run(async () => {
      clear();
      setResetError(null);
      try {
                const result = await api.admin.readers.resetPassword(fieldNumber(reader, 'id', 0), { newPassword: resetPassword });
        setResetPassword('');
        finish('重置读者口令', result, `已重置读者「${fieldText(reader, 'name', '')}」的口令`);
      } catch (error) {
        setResetError(error);
        showError(error);
      }
    });
  };

  const handleSetStatus = async (reader: AdminRecord, nextStatus: string): Promise<void> => {
    const readerName = fieldText(reader, 'name', '');
    if (nextStatus === '停用') {
      const ok = await confirm({
        title: '停用读者',
        message: `确认停用读者「${readerName}」（证件号 ${fieldText(reader, 'cardNo', '')}）？停用后其会话立即作废，预约与锁定副本按服务端规则处理。`,
        confirmLabel: '确认停用',
        tone: 'danger',
      });
      if (!ok) return;
    }
    await statusAction.run(async () => {
      clear();
      try {
                const result = await api.admin.readers.setStatus(fieldNumber(reader, 'id', 0), { status: nextStatus });
        finish(nextStatus === '停用' ? '停用读者' : '启用读者', result, `已${nextStatus === '停用' ? '停用' : '启用'}读者「${readerName}」`);
      } catch (error) {
        showError(error);
      }
    });
  };

  const items = list?.items ?? [];

  return (
    <div className="page page--wide" aria-label="读者管理">
      <h1 className="page-title">读者管理</h1>

      <NoticeBar notice={notice} onClose={clear} />

      {outcome !== null ? (
        <section className="page-section card" aria-label="最近一次操作结果">
          <div className="card-title">最近一次操作结果：{outcome.title}</div>
          <SummaryList items={summaryEntries(outcome.data)} />
        </section>
      ) : null}

      {/* ---------------------------------------------------------------- 筛选 */}
      <section className="page-section">
        <form className="form form--inline" onSubmit={handleSearch}>
          <div className="form-row">
            <label className="form-label" htmlFor="a4-cardno">
              证件号
            </label>
            <input
              id="a4-cardno"
              className="input"
              type="text"
              value={dCardNo}
              onChange={(event) => setDCardNo(event.target.value)}
            />
          </div>
          <div className="form-row">
            <label className="form-label" htmlFor="a4-name">
              姓名
            </label>
            <input
              id="a4-name"
              className="input"
              type="text"
              value={dName}
              onChange={(event) => setDName(event.target.value)}
            />
          </div>
          <div className="form-row">
            <label className="form-label" htmlFor="a4-type">
              读者类型
            </label>
            <select
              id="a4-type"
              className="select"
              value={dReaderType}
              onChange={(event) => setDReaderType(event.target.value)}
            >
              <option value="">全部类型</option>
              {READER_TYPES.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
          </div>
          <div className="form-row">
            <label className="form-label" htmlFor="a4-status">
              账号状态
            </label>
            <select
              id="a4-status"
              className="select"
              value={dStatus}
              onChange={(event) => setDStatus(event.target.value)}
            >
              <option value="">全部状态</option>
              {READER_STATUSES.map((value) => (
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
            <ActionButton type="button" className="btn-ghost" onClick={handleResetFilters}>
              重置
            </ActionButton>
          </div>
        </form>
      </section>

      {/* ---------------------------------------------------------------- 开户 */}
      <section className="page-section card">
        <h2 className="page-subtitle">读者开户</h2>
        <form className="form" onSubmit={(event) => void handleCreate(event)} noValidate>
          <div className="form-grid">
            <Field label="姓名" htmlFor="a4-c-name" required error={fieldError(createError, 'name')}>
              <input
                id="a4-c-name"
                className="input"
                type="text"
                value={rName}
                onChange={(event) => setRName(event.target.value)}
              />
            </Field>
            <Field label="证件号" htmlFor="a4-c-cardno" required error={fieldError(createError, 'cardNo')}>
              <input
                id="a4-c-cardno"
                className="input"
                type="text"
                value={rCardNo}
                onChange={(event) => setRCardNo(event.target.value)}
              />
            </Field>
            <Field label="读者类型" htmlFor="a4-c-type" required error={fieldError(createError, 'readerType')}>
              <select id="a4-c-type" className="select" value={rType} onChange={(event) => setRType(event.target.value)}>
                {READER_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {type}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="联系方式" htmlFor="a4-c-contact" error={fieldError(createError, 'contact')}>
              <input
                id="a4-c-contact"
                className="input"
                type="text"
                value={rContact}
                onChange={(event) => setRContact(event.target.value)}
              />
            </Field>
            <Field label="初始口令" htmlFor="a4-c-password" required error={fieldError(createError, 'initialPassword')}>
              <input
                id="a4-c-password"
                className="input"
                type="password"
                autoComplete="new-password"
                value={rPassword}
                onChange={(event) => setRPassword(event.target.value)}
              />
            </Field>
          </div>
          <div className="form-actions">
            <ActionButton type="submit" className="btn-primary" busy={createAction.busy}>
              开户
            </ActionButton>
          </div>
        </form>
      </section>

      {/* ---------------------------------------------------------------- 编辑 / 重置口令 */}
      {selectedId !== null ? (
        <section className="page-section card" aria-label="读者编辑与口令重置">
          <div className="row row--between">
            <h2 className="page-subtitle">编辑读者（编号 {selectedId}）</h2>
            <ActionButton type="button" className="btn-ghost btn-small" onClick={() => setSelectedId(null)}>
              关闭
            </ActionButton>
          </div>
          <form className="form" onSubmit={(event) => void handleEdit(event)} noValidate>
            <div className="form-grid">
              <Field label="证件号（创建后不可改）" htmlFor="a4-e-cardno" error={fieldError(editError, 'cardNo')}>
                <input id="a4-e-cardno" className="input" type="text" value={eCardNo} readOnly />
              </Field>
              <Field label="姓名" htmlFor="a4-e-name" required error={fieldError(editError, 'name')}>
                <input
                  id="a4-e-name"
                  className="input"
                  type="text"
                  value={eName}
                  onChange={(event) => setEName(event.target.value)}
                />
              </Field>
              <Field label="读者类型" htmlFor="a4-e-type" required error={fieldError(editError, 'readerType')}>
                <select id="a4-e-type" className="select" value={eType} onChange={(event) => setEType(event.target.value)}>
                  {READER_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {type}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="联系方式" htmlFor="a4-e-contact" error={fieldError(editError, 'contact')}>
                <input
                  id="a4-e-contact"
                  className="input"
                  type="text"
                  value={eContact}
                  onChange={(event) => setEContact(event.target.value)}
                />
              </Field>
            </div>
            <div className="form-actions">
              <ActionButton type="submit" className="btn-primary" busy={editAction.busy}>
                保存读者
              </ActionButton>
            </div>
          </form>

          <h2 className="page-subtitle">重置口令</h2>
          <form
            className="form"
            onSubmit={(event) => {
              event.preventDefault();
              const reader: AdminRecord = {
                id: selectedId,
                name: eName,
                cardNo: eCardNo,
              };
              void handleResetPassword(reader);
            }}
            noValidate
          >
            <Field label="新口令" htmlFor="a4-reset-password" required error={fieldError(resetError, 'newPassword')}>
              <input
                id="a4-reset-password"
                className="input"
                type="password"
                autoComplete="new-password"
                value={resetPassword}
                onChange={(event) => setResetPassword(event.target.value)}
              />
            </Field>
            <div className="form-actions">
              <ActionButton type="submit" className="btn-danger" busy={resetAction.busy}>
                重置口令
              </ActionButton>
            </div>
          </form>
        </section>
      ) : null}

      {/* ---------------------------------------------------------------- 列表 */}
      <section className="page-section">
        <h2 className="page-subtitle">读者列表</h2>
        {listLoading && list === null ? <p className="form-hint">加载中…</p> : null}
        {list !== null && items.length === 0 ? (
          <EmptyState text="未找到符合条件的读者" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th className="num">编号</th>
                  <th>姓名</th>
                  <th>证件号</th>
                  <th>读者类型</th>
                  <th>联系方式</th>
                  <th>状态</th>
                  <th>须改密</th>
                  <th>锁定中</th>
                  <th>开户时间</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                                {items.map((reader, index) => {
                  const readerId = fieldText(reader, 'id', String(index + 1));
                  const currentStatus = fieldText(reader, 'status', '');
                  return (
                    <tr key={readerId}>
                      <td className="num">{readerId}</td>
                      <td>{fieldText(reader, 'name')}</td>
                      <td>{fieldText(reader, 'cardNo')}</td>
                      <td>{fieldText(reader, 'readerType')}</td>
                      <td>{fieldText(reader, 'contact')}</td>
                      <td>
                        <StatusTag text={currentStatus} />
                      </td>
                      <td>{fieldBool(reader, 'mustChangePassword', false) ? '是' : '否'}</td>
                      <td>{fieldBool(reader, 'locked', false) ? '是' : '否'}</td>
                      <td>{formatDateTime(reader.createdAt)}</td>
                      <td className="actions">
                        <ActionButton type="button" className="btn-link" onClick={() => selectReader(reader)}>
                          编辑
                        </ActionButton>
                        <ActionButton
                          type="button"
                          className="btn-link"
                          busy={resetAction.busy}
                          onClick={() => void handleResetPassword(reader)}
                        >
                          重置口令
                        </ActionButton>
                        <ActionButton
                          type="button"
                          className="btn-link"
                          busy={statusAction.busy}
                          onClick={() => void handleSetStatus(reader, currentStatus === '停用' ? '正常' : '停用')}
                        >
                          {currentStatus === '停用' ? '启用' : '停用'}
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
          pagination={list?.pagination}
          unit="人"
          onPageChange={(nextPage) =>
            go({
              cardNo,
              name,
              readerType,
              status,
              page: nextPage,
            })
          }
        />
      </section>

      {dialog}
    </div>
  );
}
