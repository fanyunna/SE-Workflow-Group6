/**
 * 空态（C-8）：空结果显示空态，文案由页面按规范传入
 *（如「未找到符合条件的图书」/「暂无借阅数据」）。
 */
import type { ReactElement, ReactNode } from 'react';

export function EmptyState({ text, hint }: { text: string; hint?: ReactNode }): ReactElement {
  return (
    <div className="empty-state">
      <p className="empty-state-text">{text}</p>
      {hint ? <p className="empty-state-hint">{hint}</p> : null}
    </div>
  );
}
