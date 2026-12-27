/**
 * A-5 借还工作台（管理员端）。
 *
 * 依据：DES-20 A-5、DES-44 借还、DES-45 损坏与丢失、REQ-16/REQ-17/REQ-25/REQ-27、NFR-12、NFR-18。
 * 范围（一屏完成）：借出、还书、代办续借、预约取书、损坏登记与置已处理、丢失登记、找回登记；
 * 每次操作后原样展示服务端返回的「处置摘要」键值，并把服务端给出的**全部冻结原因**逐条展示；
 * 借阅记录台账展示服务端派生的逾期天数。
 * 页面不做任何放行判定：按钮不置灰预判，失败文案原样取服务端 `message`，表单保持可点。
 */
import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { api, type AdminRecord, type PageResult } from '../../api/client';
import {
  ActionButton,
  EmptyState,
  NoticeBar,
  Pagination,
  successNotice,
    useBusyAction,
  useConfirm,
  useNotice,
  fieldText,
  pickFirstText,
} from '../../components';
import { buildHash, type PageProps } from '../../router';
import { Field, FreezeReasons, StatusTag, SummaryList } from './adminFields';
import {
  LOAN_CLOSE_TYPES,
  asRecord,
  freezeReasonsFrom,
  numberOf,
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

function textOrUndefined(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

export default function A5Circulation({ query, navigate }: PageProps): ReactElement {
  const { notice, show, showError, clear } = useNotice();
  const { confirm, dialog } = useConfirm();
  const work = useBusyAction();

  const queryKey = query.toString();
  const ledgerCardNo = queryText(query, 'cardNo');
  const ledgerCopyCode = queryText(query, 'copyCode');
  const ledgerStatus = queryText(query, 'status');
  const ledgerPage = queryPositiveInt(query, 'page', 1);

  const [dCardNo, setDCardNo] = useState(ledgerCardNo);
  const [dCopyCode, setDCopyCode] = useState(ledgerCopyCode);
  const [dStatus, setDStatus] = useState(ledgerStatus);

  const [reloadTick, setReloadTick] = useState(0);
  const [ledger, setLedger] = useState<PageResult<AdminRecord> | null>(null);
  const [ledgerLoading, setLedgerLoading] = useState(false);

  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [freezeReasons, setFreezeReasons] = useState<string[]>([]);

  // 借出
  const [loanCardNo, setLoanCardNo] = useState('');
  const [loanCopyCode, setLoanCopyCode] = useState('');
  // 还书
  const [returnCopyCode, setReturnCopyCode] = useState('');
  // 代办续借
  const [renewCopyCode, setRenewCopyCode] = useState('');
  // 预约取书
  const [pickupReservationId, setPickupReservationId] = useState('');
  const [pickupCopyCode, setPickupCopyCode] = useState('');
  const [pickupCardNo, setPickupCardNo] = useState('');
  // 损坏登记 / 置已处理
  const [damageCopyId, setDamageCopyId] = useState('');
  const [damageLoanId, setDamageLoanId] = useState('');
  const [damageNote, setDamageNote] = useState('');
  const [resolveDamageId, setResolveDamageId] = useState('');
  // 丢失 / 找回
  const [lostCopyId, setLostCopyId] = useState('');
  const [lostNote, setLostNote] = useState('');
  const [foundCopyId, setFoundCopyId] = useState('');

  useEffect(() => {
    setDCardNo(ledgerCardNo);
    setDCopyCode(ledgerCopyCode);
    setDStatus(ledgerStatus);
  }, [queryKey, ledgerCardNo, ledgerCopyCode, ledgerStatus]);

  useEffect(() => {
    const controller = new AbortController();
    setLedgerLoading(true);
    api.admin.loans
      .list(
        {
          cardNo: ledgerCardNo === '' ? undefined : ledgerCardNo,
          copyCode: ledgerCopyCode === '' ? undefined : ledgerCopyCode,
          status: ledgerStatus === '' ? undefined : ledgerStatus,
          page: ledgerPage,
          pageSize: PAGE_SIZE,
        },
        controller.signal,
      )
      .then((result) => {
        if (!controller.signal.aborted) setLedger(result);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) showError(error);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLedgerLoading(false);
      });
    return () => controller.abort();
  }, [ledgerCardNo, ledgerCopyCode, ledgerStatus, ledgerPage, reloadTick, showError]);

  /**
   * 执行一次处置动作：
   * - 成功：原样展示服务端返回的处置摘要（键值对，金额分转元两位小数）；
   * - 失败：原样展示服务端 message，并把 details.freezeReasons 的全部冻结原因逐条展示。
   */
  const runAction = async (title: string, action: () => Promise<unknown>): Promise<void> => {
    await work.run(async () => {
      clear();
      setOutcome(null);
      setFreezeReasons([]);
      try {
        const data = await action();
        setOutcome({ title, data: asRecord(data) });
        show(successNotice(`${title}：服务端已受理`));
        setReloadTick((tick) => tick + 1);
      } catch (error) {
        showError(error);
        setFreezeReasons(freezeReasonsFrom(error));
      }
    });
  };

  const goLedger = (next: {
    cardNo?: string;
    copyCode?: string;
    status?: string;
    page?: number;
  }): void => {
    const nextPage = next.page ?? 1;
    navigate(
      buildHash('/admin/circulation', {
        cardNo: next.cardNo ?? '',
        copyCode: next.copyCode ?? '',
        status: next.status ?? '',
        page: nextPage > 1 ? nextPage : undefined,
      }),
    );
  };

  // ------------------------------------------------------------------ 各动作提交

  const handleLoan = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void runAction('借出登记', () =>
      api.admin.loans.create({ cardNo: loanCardNo.trim(), copyCode: loanCopyCode.trim() }),
    );
  };

  const handleReturn = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void runAction('还书登记', () => api.admin.loans.returnBook({ copyCode: returnCopyCode.trim() }));
  };

  const handleRenew = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void runAction('代办续借', () => api.admin.loans.renew({ copyCode: renewCopyCode.trim() }));
  };

  const handlePickup = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void runAction('预约取书', () =>
      api.admin.pickups.create({
        reservationId: optionalInt(pickupReservationId),
        copyCode: textOrUndefined(pickupCopyCode),
        cardNo: textOrUndefined(pickupCardNo),
      }),
    );
  };

  const handleDamage = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void runAction('损坏登记', () =>
      api.admin.biblio.registerDamage(damageCopyId.trim(), {
        loanId: optionalInt(damageLoanId),
        note: textOrUndefined(damageNote),
      }),
    );
  };

  const handleResolveDamage = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void runAction('损坏置已处理', () => api.admin.biblio.resolveDamage(resolveDamageId.trim()));
  };

  const handleLost = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const ok = await confirm({
      title: '登记丢失',
      message: `确认把副本（ID：${lostCopyId.trim()}）登记为丢失？`,
      confirmLabel: '确认登记丢失',
      tone: 'danger',
    });
    if (!ok) return;
    void runAction('丢失登记', () =>
      api.admin.biblio.registerLost(lostCopyId.trim(), { note: textOrUndefined(lostNote) }),
    );
  };

  const handleFound = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void runAction('找回登记', () => api.admin.biblio.registerFound(foundCopyId.trim()));
  };

  const handleLedgerSearch = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    goLedger({ cardNo: dCardNo.trim(), copyCode: dCopyCode.trim(), status: dStatus, page: 1 });
  };

  const handleLedgerReset = (): void => {
    setDCardNo('');
    setDCopyCode('');
    setDStatus('');
    navigate(buildHash('/admin/circulation', {}));
  };

  const ledgerItems = ledger?.items ?? [];
  const outcomeItems = outcome === null ? [] : summaryEntries(outcome.data);

  return (
    <div className="page page--wide" aria-label="借还工作台">
      <h1 className="page-title">借还工作台</h1>

      <NoticeBar notice={notice} onClose={clear} />

      {freezeReasons.length > 0 ? (
        <section className="page-section" aria-label="全部冻结原因">
          <FreezeReasons reasons={freezeReasons} />
        </section>
      ) : null}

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

      {/* ---------------------------------------------------------------- 借出 / 还书 / 续借 */}
      <section className="page-section">
        <h2 className="page-subtitle">借出 · 还书 · 代办续借</h2>
        <div className="form-grid form-grid--three">
          <form className="card" onSubmit={handleLoan} noValidate>
            <div className="card-title">借出登记</div>
            <div className="stack stack--tight">
              <Field label="读者证件号" htmlFor="a5-loan-cardno" required>
                <input
                  id="a5-loan-cardno"
                  className="input"
                  type="text"
                  value={loanCardNo}
                  onChange={(event) => setLoanCardNo(event.target.value)}
                />
              </Field>
              <Field label="副本编号" htmlFor="a5-loan-copy" required>
                <input
                  id="a5-loan-copy"
                  className="input"
                  type="text"
                  value={loanCopyCode}
                  onChange={(event) => setLoanCopyCode(event.target.value)}
                />
              </Field>
              <div className="form-actions">
                <ActionButton type="submit" className="btn-primary" busy={work.busy}>
                  借出
                </ActionButton>
              </div>
            </div>
          </form>

          <form className="card" onSubmit={handleReturn} noValidate>
            <div className="card-title">还书登记</div>
            <div className="stack stack--tight">
              <Field label="副本编号" htmlFor="a5-return-copy" required>
                <input
                  id="a5-return-copy"
                  className="input"
                  type="text"
                  value={returnCopyCode}
                  onChange={(event) => setReturnCopyCode(event.target.value)}
                />
              </Field>
              <div className="form-actions">
                <ActionButton type="submit" className="btn-primary" busy={work.busy}>
                  还书
                </ActionButton>
              </div>
            </div>
          </form>

          <form className="card" onSubmit={handleRenew} noValidate>
            <div className="card-title">代办续借</div>
            <div className="stack stack--tight">
              <Field label="副本编号" htmlFor="a5-renew-copy" required>
                <input
                  id="a5-renew-copy"
                  className="input"
                  type="text"
                  value={renewCopyCode}
                  onChange={(event) => setRenewCopyCode(event.target.value)}
                />
              </Field>
              <div className="form-actions">
                <ActionButton type="submit" className="btn-primary" busy={work.busy}>
                  续借
                </ActionButton>
              </div>
            </div>
          </form>
        </div>
      </section>

      {/* ---------------------------------------------------------------- 预约取书 */}
      <section className="page-section">
        <h2 className="page-subtitle">预约取书</h2>
        <form className="form form--inline card" onSubmit={handlePickup} noValidate>
          <Field label="预约编号（reservationId）" htmlFor="a5-pickup-resid">
            <input
              id="a5-pickup-resid"
              className="input"
              type="text"
              inputMode="numeric"
              value={pickupReservationId}
              onChange={(event) => setPickupReservationId(event.target.value)}
            />
          </Field>
          <Field label="副本编号" htmlFor="a5-pickup-copy">
            <input
              id="a5-pickup-copy"
              className="input"
              type="text"
              value={pickupCopyCode}
              onChange={(event) => setPickupCopyCode(event.target.value)}
            />
          </Field>
          <Field label="读者证件号" htmlFor="a5-pickup-cardno">
            <input
              id="a5-pickup-cardno"
              className="input"
              type="text"
              value={pickupCardNo}
              onChange={(event) => setPickupCardNo(event.target.value)}
            />
          </Field>
          <div className="form-actions">
            <ActionButton type="submit" className="btn-primary" busy={work.busy}>
              确认取书
            </ActionButton>
          </div>
        </form>
        <p className="form-hint">可填预约编号，或同时填副本编号与读者证件号（具体以服务端受理为准）。</p>
      </section>

      {/* ---------------------------------------------------------------- 损坏 / 丢失 / 找回 */}
      <section className="page-section">
        <h2 className="page-subtitle">损坏登记 · 丢失登记 · 找回登记</h2>
        <div className="form-grid">
          <form className="card" onSubmit={handleDamage} noValidate>
            <div className="card-title">损坏登记</div>
            <div className="stack stack--tight">
              <Field label="副本 ID" htmlFor="a5-damage-copyid" required>
                <input
                  id="a5-damage-copyid"
                  className="input"
                  type="text"
                  inputMode="numeric"
                  value={damageCopyId}
                  onChange={(event) => setDamageCopyId(event.target.value)}
                />
              </Field>
              <Field label="关联借阅记录 ID（可空）" htmlFor="a5-damage-loanid">
                <input
                  id="a5-damage-loanid"
                  className="input"
                  type="text"
                  inputMode="numeric"
                  value={damageLoanId}
                  onChange={(event) => setDamageLoanId(event.target.value)}
                />
              </Field>
              <Field label="说明（可空）" htmlFor="a5-damage-note">
                <input
                  id="a5-damage-note"
                  className="input"
                  type="text"
                  value={damageNote}
                  onChange={(event) => setDamageNote(event.target.value)}
                />
              </Field>
              <div className="form-actions">
                <ActionButton type="submit" className="btn-primary" busy={work.busy}>
                  登记损坏
                </ActionButton>
              </div>
            </div>
          </form>

          <form className="card" onSubmit={handleResolveDamage} noValidate>
            <div className="card-title">损坏置已处理</div>
            <div className="stack stack--tight">
              <Field label="损坏记录 ID" htmlFor="a5-resolve-id" required>
                <input
                  id="a5-resolve-id"
                  className="input"
                  type="text"
                  inputMode="numeric"
                  value={resolveDamageId}
                  onChange={(event) => setResolveDamageId(event.target.value)}
                />
              </Field>
              <div className="form-actions">
                <ActionButton type="submit" className="btn-primary" busy={work.busy}>
                  置为已处理
                </ActionButton>
              </div>
            </div>
          </form>

          <form className="card" onSubmit={(event) => void handleLost(event)} noValidate>
            <div className="card-title">丢失登记</div>
            <div className="stack stack--tight">
              <Field label="副本 ID" htmlFor="a5-lost-copyid" required>
                <input
                  id="a5-lost-copyid"
                  className="input"
                  type="text"
                  inputMode="numeric"
                  value={lostCopyId}
                  onChange={(event) => setLostCopyId(event.target.value)}
                />
              </Field>
              <Field label="说明（可空）" htmlFor="a5-lost-note">
                <input
                  id="a5-lost-note"
                  className="input"
                  type="text"
                  value={lostNote}
                  onChange={(event) => setLostNote(event.target.value)}
                />
              </Field>
              <div className="form-actions">
                <ActionButton type="submit" className="btn-danger" busy={work.busy}>
                  登记丢失
                </ActionButton>
              </div>
            </div>
          </form>

          <form className="card" onSubmit={handleFound} noValidate>
            <div className="card-title">找回登记</div>
            <div className="stack stack--tight">
              <Field label="副本 ID" htmlFor="a5-found-copyid" required>
                <input
                  id="a5-found-copyid"
                  className="input"
                  type="text"
                  inputMode="numeric"
                  value={foundCopyId}
                  onChange={(event) => setFoundCopyId(event.target.value)}
                />
              </Field>
              <div className="form-actions">
                <ActionButton type="submit" className="btn-primary" busy={work.busy}>
                  登记找回
                </ActionButton>
              </div>
            </div>
          </form>
        </div>
      </section>

      {/* ---------------------------------------------------------------- 借阅记录台账 */}
      <section className="page-section">
        <h2 className="page-subtitle">借阅记录台账</h2>
        <form className="form form--inline" onSubmit={handleLedgerSearch}>
          <div className="form-row">
            <label className="form-label" htmlFor="a5-ledger-cardno">
              读者证件号
            </label>
            <input
              id="a5-ledger-cardno"
              className="input"
              type="text"
              value={dCardNo}
              onChange={(event) => setDCardNo(event.target.value)}
            />
          </div>
          <div className="form-row">
            <label className="form-label" htmlFor="a5-ledger-copy">
              副本编号
            </label>
            <input
              id="a5-ledger-copy"
              className="input"
              type="text"
              value={dCopyCode}
              onChange={(event) => setDCopyCode(event.target.value)}
            />
          </div>
          <div className="form-row">
            <label className="form-label" htmlFor="a5-ledger-status">
              结案类型
            </label>
            <select
              id="a5-ledger-status"
              className="select"
              value={dStatus}
              onChange={(event) => setDStatus(event.target.value)}
            >
              <option value="">全部</option>
              {LOAN_CLOSE_TYPES.map((value) => (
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
            <ActionButton type="button" className="btn-ghost" onClick={handleLedgerReset}>
              重置
            </ActionButton>
          </div>
        </form>

        {ledgerLoading && ledger === null ? <p className="form-hint">加载中…</p> : null}
        {ledger !== null && ledgerItems.length === 0 ? (
          <EmptyState text="暂无借阅记录" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th className="num">记录编号</th>
                  <th>书名</th>
                  <th>副本编号</th>
                  <th>读者</th>
                  <th>证件号</th>
                  <th>借出日</th>
                  <th>应还日</th>
                  <th>归还日</th>
                  <th>结案类型</th>
                  <th className="num">逾期天数（派生）</th>
                  <th className="num">累计续借</th>
                  <th className="num">剩余续借</th>
                </tr>
              </thead>
              <tbody>
                {ledgerItems.map((row, index) => {
                  const closeType = fieldText(row, 'closeType', '') || fieldText(row, 'status', '—');
                  const overdueDays = numberOf(row, ['overdueDays', 'overdue_days', 'overdueDaysDerived']);
                  return (
                    <tr key={`${fieldText(row, 'id', String(index))}-${index}`}>
                      <td className="num">{fieldText(row, 'id')}</td>
                                            <td>{pickFirstText(row, ['title', 'bookTitle', 'biblioTitle'], '—')}</td>
                      <td>{fieldText(row, 'copyCode')}</td>
                      <td>{pickFirstText(row, ['readerName', 'name'], '—')}</td>
                      <td>{fieldText(row, 'cardNo')}</td>
                      <td>{fieldText(row, 'loanDate')}</td>
                      <td>{fieldText(row, 'dueDate')}</td>
                      <td>{fieldText(row, 'returnDate')}</td>
                      <td>
                        <StatusTag text={closeType} />
                      </td>
                      <td className="num">{overdueDays === null ? '—' : overdueDays}</td>
                      <td className="num">{fieldText(row, 'renewedCount')}</td>
                      <td className="num">{fieldText(row, 'remainingRenew')}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <Pagination
          pagination={ledger?.pagination}
          unit="条"
          onPageChange={(nextPage) =>
            goLedger({ cardNo: ledgerCardNo, copyCode: ledgerCopyCode, status: ledgerStatus, page: nextPage })
          }
        />
      </section>

      {dialog}
    </div>
  );
}
