/**
 * 管理员端页面共用展示组件（T-12，写入范围 src/web/pages/admin；文件名不以 A1..A9 开头，不会被路由接入）。
 */
import { Fragment, type ReactElement, type ReactNode } from 'react';
import { statusToneClass, type SummaryItem } from './adminShared';

export interface FieldProps {
  label: string;
  htmlFor: string;
  required?: boolean;
  error?: string | null;
  hint?: string;
  children: ReactNode;
}

/** 表单字段：标签 + 控件 + 字段级错误（服务端 message 原样展示）。 */
export function Field({ label, htmlFor, required = false, error, hint, children }: FieldProps): ReactElement {
  return (
    <div className="form-row">
      <label className={required ? 'form-label form-required' : 'form-label'} htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {hint ? <span className="form-hint">{hint}</span> : null}
      {error ? <span className="field-error">{error}</span> : null}
    </div>
  );
}

/** 状态标签（纯展示配色）。 */
export function StatusTag({ text }: { text: string }): ReactElement {
  if (text === '' || text === '—') return <span>—</span>;
  return <span className={`tag ${statusToneClass(text)}`}>{text}</span>;
}

/** 处置摘要键值表。 */
export function SummaryList({ items }: { items: SummaryItem[] }): ReactElement | null {
  if (items.length === 0) return null;
  return (
    <dl className="kv">
      {items.map((item) => (
        <Fragment key={item.key}>
          <dt>{item.label}</dt>
          <dd>{item.text}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

/** 全部冻结原因（服务端 details.freezeReasons，逐条原样展示）。 */
export function FreezeReasons({ reasons }: { reasons: string[] }): ReactElement | null {
  if (reasons.length === 0) return null;
  return (
    <div className="card" role="alert">
      <div className="card-title">全部冻结原因（服务端返回）</div>
      <ul>
        {reasons.map((reason, index) => (
          <li key={`${index}-${reason}`}>{reason}</li>
        ))}
      </ul>
    </div>
  );
}

/** 统计卡。 */
export function StatCard({ label, value }: { label: string; value: string }): ReactElement {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
    </div>
  );
}
