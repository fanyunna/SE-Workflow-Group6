/**
 * R-6 修改口令（#/my/change-password，读者首次登录 / 被重置口令后的强制入口）。
 *
 * 依据：DES-20 R-6、DES-21、DES-41、REQ-33、REQ-05、NFR-12、NFR-18、AC-06、C-9。
 * 约束：
 * - 表单只有「新口令 + 确认口令」两个字段，**不含原口令**（C-9）；
 * - 口令合规性（长度 / 复杂度 / 与原口令不同等）一律由服务端判定：失败文案原样取服务端 `message`，
 *   停留本页可立即重试，输入框与按钮保持可点；
 * - 改密成功后调用 `refresh()` 同步登录态：服务端仍要求改密则停留本页，否则跳读者首页 R-2。
 */
import { useState, type FormEvent, type ReactElement } from 'react';
import { api } from '../../api/client';
import { ActionButton, NoticeBar, useAuth, useBusyAction, useNotice } from '../../components';
import { READER_HOME_HASH, type PageProps } from '../../router';
import { fieldError } from './readerShared';

export default function R6Password({ navigate }: PageProps): ReactElement {
  const { refresh } = useAuth();
  const { notice, show, showError, clear } = useNotice();
  const { busy, run } = useBusyAction();

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [lastError, setLastError] = useState<unknown>(null);

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void run(async () => {
      setLastError(null);
      clear();
      try {
        const result = await api.auth.changePassword({ newPassword, confirmPassword });
        const next = await refresh();
        const stillMustChange =
          next?.mustChangePassword === true || result?.mustChangePassword === true;
        if (stillMustChange) {
          show({ tone: 'info', message: '口令已提交：服务端仍要求修改口令。' });
          return;
        }
        setNewPassword('');
        setConfirmPassword('');
        show({ tone: 'success', message: '口令修改成功。' });
        navigate(READER_HOME_HASH, { replace: true });
      } catch (error) {
        setLastError(error);
        showError(error);
      }
    });
  };

  const newPasswordError = fieldError(lastError, 'newPassword');
  const confirmPasswordError = fieldError(lastError, 'confirmPassword');

  return (
    <div className="page page--reader-password" data-page-id="R-6">
      <h1 className="page-title">修改口令</h1>
      <p className="muted">
        请输入新口令并再次确认。口令规则（长度、复杂度等）由服务端校验，不合规时按服务端提示修改后可立即重试。
      </p>

      <NoticeBar notice={notice} onClose={clear} />

      <form className="form" onSubmit={handleSubmit} noValidate>
        <div className="form-row">
          <label className="form-label" htmlFor="r6-new-password">
            新口令
          </label>
          <input
            id="r6-new-password"
            className="input"
            type="password"
            autoComplete="new-password"
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            placeholder="请输入新口令"
          />
          {newPasswordError ? <p className="field-error">{newPasswordError}</p> : null}
        </div>

        <div className="form-row">
          <label className="form-label" htmlFor="r6-confirm-password">
            确认口令
          </label>
          <input
            id="r6-confirm-password"
            className="input"
            type="password"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
            placeholder="请再次输入新口令"
          />
          {confirmPasswordError ? <p className="field-error">{confirmPasswordError}</p> : null}
        </div>

        <div className="form-actions">
          <ActionButton type="submit" busy={busy} className="btn-primary">
            提交新口令
          </ActionButton>
        </div>
      </form>
    </div>
  );
}
