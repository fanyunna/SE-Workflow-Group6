/**
 * 二次确认对话框（NFR-18、C-4）：停用读者、登记丢失、取消/释放预约、罚款核销等破坏性操作前必须确认。
 *
 * 用法：
 *   const { confirm, dialog } = useConfirm();
 *   const ok = await confirm({ title: '取消预约', message: '确认取消该预约？', tone: 'danger', confirmLabel: '确认取消' });
 *   if (!ok) return;
 *   ...
 *   return <>{dialog}...页面内容...</>;
 */
import { useCallback, useRef, useState, type ReactElement, type ReactNode } from 'react';

export interface ConfirmOptions {
  title: string;
  message: ReactNode;
  /** 确认按钮文案（默认「确认」）。 */
  confirmLabel?: string;
  /** 取消按钮文案（默认「取消」）。 */
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
}

export function ConfirmDialog({
  options,
  onResult,
}: {
  options: ConfirmOptions | null;
  onResult: (ok: boolean) => void;
}): ReactElement | null {
  if (!options) return null;
  const { title, message, confirmLabel = '确认', cancelLabel = '取消', tone = 'primary' } = options;
  return (
    <div className="modal-overlay" role="presentation">
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <h2 className="modal-title">{title}</h2>
        <div className="modal-body">{message}</div>
        <div className="modal-actions">
          <button type="button" className="btn" onClick={() => onResult(false)}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`btn ${tone === 'danger' ? 'btn-danger' : 'btn-primary'}`}
            onClick={() => onResult(true)}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export interface ConfirmController {
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  /** 需要渲染到页面 JSX 中的对话框节点。 */
  dialog: ReactElement | null;
}

export function useConfirm(): ConfirmController {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const resolverRef = useRef<((ok: boolean) => void) | null>(null);

  const confirm = useCallback((next: ConfirmOptions): Promise<boolean> => {
    return new Promise<boolean>((resolve) => {
      // 若上一个确认框尚未结束，按「取消」结束它，避免悬空 Promise
      const previous = resolverRef.current;
      resolverRef.current = resolve;
      setOptions(next);
      if (previous) previous(false);
    });
  }, []);

  const finish = useCallback((ok: boolean) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setOptions(null);
    if (resolve) resolve(ok);
  }, []);

  const dialog = options ? <ConfirmDialog options={options} onResult={finish} /> : null;
  return { confirm, dialog };
}
