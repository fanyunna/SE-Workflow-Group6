/**
 * 提示条（NFR-12、NFR-18、C-2、C-5）：
 * - 错误文案原样来自服务端 `message`（统一错误体），**只展示、不拼接、不自造**；
 * - 提示条出现后，表单与提交按钮保持可点（本组件不控制任何按钮状态）。
 */
import { useCallback, useState, type ReactElement } from 'react';
import { errorMessage } from '../api/client';

export type NoticeTone = 'error' | 'success' | 'info';

export interface NoticeState {
  tone: NoticeTone;
  /** 服务端 `message` 原文（或页面确认过的事实陈述）。 */
  message: string;
}

export function NoticeBar({
  notice,
  onClose,
}: {
  notice: NoticeState | null;
  onClose?: () => void;
}): ReactElement | null {
  if (!notice) return null;
  return (
    <div className={`notice notice--${notice.tone}`} role={notice.tone === 'error' ? 'alert' : 'status'}>
      <span className="notice-message">{notice.message}</span>
      {onClose ? (
        <button type="button" className="notice-close" onClick={onClose} aria-label="关闭提示">
          ×
        </button>
      ) : null}
    </div>
  );
}

/** 由错误对象构造提示：文案取 `ApiError.message`（服务端 message），兜底文案仅在无服务端响应时使用。 */
export function noticeFromError(error: unknown): NoticeState {
  return { tone: 'error', message: errorMessage(error) };
}

export function successNotice(message: string): NoticeState {
  return { tone: 'success', message };
}

export function infoNotice(message: string): NoticeState {
  return { tone: 'info', message };
}

export interface NoticeController {
  notice: NoticeState | null;
  show: (next: NoticeState) => void;
  /** 展示服务端错误文案（原样 message）。 */
  showError: (error: unknown) => void;
  clear: () => void;
}

/** 页面级提示状态控制器：`const { notice, showError, clear } = useNotice();`。 */
export function useNotice(): NoticeController {
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const show = useCallback((next: NoticeState) => setNotice(next), []);
  const showError = useCallback((error: unknown) => setNotice(noticeFromError(error)), []);
  const clear = useCallback(() => setNotice(null), []);
  return { notice, show, showError, clear };
}
