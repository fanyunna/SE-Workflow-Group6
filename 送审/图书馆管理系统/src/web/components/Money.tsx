/**
 * 金额展示（C-6、REQ-24、NFR-12）：后端以整数「分」传输，页面统一展示为「元」、两位小数。
 * 不参与任何计算，只做格式化。
 */
import type { ReactElement } from 'react';

/** 整数「分」→「元」两位小数字符串（如 1230 → "12.30"；空值按 0.00）。 */
export function formatYuan(fen: number | null | undefined): string {
  const value = typeof fen === 'number' && Number.isFinite(fen) ? Math.trunc(fen) : 0;
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  const yuan = Math.floor(abs / 100);
  const cents = abs % 100;
  return `${sign}${yuan}.${String(cents).padStart(2, '0')}`;
}

export function Money({
  fen,
  unit = true,
}: {
  fen: number | null | undefined;
  unit?: boolean;
}): ReactElement {
  return (
    <span className="money">
      {formatYuan(fen)}
      {unit ? ' 元' : ''}
    </span>
  );
}
