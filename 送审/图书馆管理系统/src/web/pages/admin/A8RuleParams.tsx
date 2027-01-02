/**
 * A-8 借阅规则参数（管理员端）。
 *
 * 依据：DES-20 A-8、DES-48 规则参数、REQ-29、REQ-30、REQ-31、NFR-12、NFR-18。
 * 范围：日罚款单价（元展示，提交转分）与三类读者规则（借阅上限、借期、续借上限、续借天数、预约上限、保留天数）；
 * 保存后重新 GET 规则参数刷新表单（展示服务端生效值）。页面不做任何数值范围判定，越界文案原样取服务端 `message`。
 */
import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { api, type AdminRecord } from '../../api/client';
import {
  ActionButton,
  EmptyState,
  NoticeBar,
  fieldText,
  formatYuan,
  successNotice,
  useBusyAction,
  useNotice,
} from '../../components';
import type { PageProps } from '../../router';
import { Field, SummaryList } from './adminFields';
import { asRecord, fieldError, recordsOf, summaryEntries } from './adminShared';

interface RuleRow {
  readerType: string;
  loanLimit: string;
  loanDays: string;
  maxRenew: string;
  renewDays: string;
  reserveLimit: string;
  holdDays: string;
}

const RULE_FIELDS: Array<{ key: keyof Omit<RuleRow, 'readerType'>; label: string }> = [
  { key: 'loanLimit', label: '借阅上限' },
  { key: 'loanDays', label: '借期（天）' },
  { key: 'maxRenew', label: '续借上限' },
  { key: 'renewDays', label: '续借天数' },
  { key: 'reserveLimit', label: '预约上限' },
  { key: 'holdDays', label: '保留天数' },
];

/** 取规则数组：兼容 params / rules / items 三个键名。 */
function readRuleRecords(data: AdminRecord): AdminRecord[] {
  for (const key of ['params', 'rules', 'items']) {
    const list = recordsOf(data[key]);
    if (list.length > 0) return list;
  }
  return [];
}

/** 分 → 编辑框的可读文本（元两位小数）。 */
function fenToInput(fen: number | null): string {
  if (fen === null) return '';
  return formatYuan(fen);
}

/** 元文本 → 分（非法输入原样返回字符串，交由服务端校验并回显 message）。 */
function yuanInputToFen(text: string): number | string {
  const trimmed = text.trim();
  if (trimmed === '') return '';
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return trimmed;
  return Math.round(value * 100);
}

/** 计数字段：合法数字转 number，其余原样交给服务端校验。 */
function countInput(text: string): number | string {
  const trimmed = text.trim();
  if (trimmed === '') return '';
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return trimmed;
  return value;
}

export default function A8RuleParams({}: PageProps): ReactElement {
  const { notice, show, showError, clear } = useNotice();
  const work = useBusyAction();

  const [fineInput, setFineInput] = useState('');
  const [rows, setRows] = useState<RuleRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [outcomeData, setOutcomeData] = useState<AdminRecord | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api.admin.ruleParams
      .get()
      .then((data) => {
        if (controller.signal.aborted) return;
        const record = asRecord(data);
        const fineRaw = record.fineUnitFen ?? record.fine_unit_fen;
        setFineInput(fenToInput(typeof fineRaw === 'number' ? fineRaw : Number.isFinite(Number(fineRaw)) && fineRaw !== '' && fineRaw !== undefined && fineRaw !== null ? Number(fineRaw) : null));
        const list = readRuleRecords(record);
        setRows(
          list.map((item) => ({
            readerType: fieldText(item, 'readerType', '—'),
            loanLimit: fieldText(item, 'loanLimit', ''),
            loanDays: fieldText(item, 'loanDays', ''),
            maxRenew: fieldText(item, 'maxRenew', ''),
            renewDays: fieldText(item, 'renewDays', ''),
            reserveLimit: fieldText(item, 'reserveLimit', ''),
            holdDays: fieldText(item, 'holdDays', ''),
          })),
        );
        setLoaded(true);
        setLoadError(false);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setLoaded(true);
        setLoadError(true);
        showError(error);
      });
    return () => controller.abort();
  }, [reloadTick, showError]);

  const updateRow = (index: number, key: keyof Omit<RuleRow, 'readerType'>, value: string): void => {
    setRows((prev) => prev.map((row, i) => (i === index ? { ...row, [key]: value } : row)));
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    await work.run(async () => {
      clear();
      setOutcomeData(null);
      try {
        const payload: AdminRecord = {
          fineUnitFen: yuanInputToFen(fineInput),
          params: rows.map((row) => ({
            readerType: row.readerType,
            loanLimit: countInput(row.loanLimit),
            loanDays: countInput(row.loanDays),
            maxRenew: countInput(row.maxRenew),
            renewDays: countInput(row.renewDays),
            reserveLimit: countInput(row.reserveLimit),
            holdDays: countInput(row.holdDays),
          })),
        };
        const data = await api.admin.ruleParams.update(payload);
        setOutcomeData(asRecord(data));
        show(successNotice('借阅规则参数已保存，正在刷新生效值'));
        // 保存后重新拉取（刷新），表单展示服务端当前生效值。
        setReloadTick((tick) => tick + 1);
      } catch (error) {
        showError(error);
      }
    });
  };

  const reload = (): void => {
    setLoaded(false);
    setReloadTick((tick) => tick + 1);
  };

  const outcomeItems = outcomeData === null ? [] : summaryEntries(outcomeData);
  const fineError = fieldError(null, 'fineUnitFen');

  return (
    <div className="page" aria-label="借阅规则参数">
      <h1 className="page-title">借阅规则参数</h1>

      <NoticeBar notice={notice} onClose={clear} />

      {outcomeData !== null ? (
        <section className="page-section card" aria-label="保存结果">
          <div className="card-title">保存结果（服务端返回）</div>
          {outcomeItems.length > 0 ? (
            <SummaryList items={outcomeItems} />
          ) : (
            <p className="form-hint">服务端未返回需展示的明细字段。</p>
          )}
        </section>
      ) : null}

      <section className="page-section">
        {!loaded ? <p className="form-hint">加载中…</p> : null}

        {loaded && loadError ? (
          <div className="page-section">
            <EmptyState
              text="规则参数加载失败"
              hint="请根据上方提示重试；页面不做本地推断。"
            />
            <div className="form-actions">
              <ActionButton type="button" className="btn-ghost" onClick={reload}>
                重新加载
              </ActionButton>
            </div>
          </div>
        ) : null}

        {loaded && !loadError ? (
          <form className="form" onSubmit={(event) => void handleSubmit(event)} noValidate>
            <div className="card">
              <div className="card-title">日罚款单价</div>
              <Field
                label="日罚款单价（元）"
                htmlFor="a8-fine-unit"
                required
                error={fineError}
                hint="以元展示，最多两位小数；保存时转换为分提交。"
              >
                <input
                  id="a8-fine-unit"
                  className="input input--short"
                  type="text"
                  inputMode="decimal"
                  value={fineInput}
                  onChange={(event) => setFineInput(event.target.value)}
                />
              </Field>
            </div>

            <div className="card">
              <div className="card-title">三类读者借阅规则</div>
              {rows.length === 0 ? (
                <EmptyState text="服务端未返回读者规则行" />
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>读者类型</th>
                        {RULE_FIELDS.map((field) => (
                          <th key={field.key}>{field.label}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row, index) => (
                        <tr key={`${row.readerType}-${index}`}>
                          <td>{row.readerType}</td>
                          {RULE_FIELDS.map((field) => (
                            <td key={field.key}>
                              <label className="visually-hidden" htmlFor={`a8-${index}-${field.key}`}>
                                {`${row.readerType} ${field.label}`}
                              </label>
                              <input
                                id={`a8-${index}-${field.key}`}
                                className="input input--cell"
                                type="text"
                                inputMode="numeric"
                                value={row[field.key]}
                                onChange={(event) => updateRow(index, field.key, event.target.value)}
                              />
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="form-actions">
              <ActionButton type="submit" className="btn-primary" busy={work.busy}>
                保存并刷新生效值
              </ActionButton>
              <ActionButton type="button" className="btn-ghost" busy={work.busy} onClick={reload}>
                放弃修改并重新加载
              </ActionButton>
            </div>
          </form>
        ) : null}
      </section>
    </div>
  );
}
