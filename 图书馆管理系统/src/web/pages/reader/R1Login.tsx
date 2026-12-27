/**
 * R-1 读者登录（#/login，匿名可访问）。
 *
 * 依据：DES-20 R-1、DES-21、DES-41、REQ-33、REQ-05、NFR-12、NFR-18、AC-06。
 * 约束：
 * - 字段仅「读者证件号 + 口令」；读者端不出现任何管理端入口；
 * - 登录成功后调用 `refresh()` 拉取完整 Me：未改初始口令（服务端 mustChangePassword）→ R-6，否则 → R-2；
 * - 失败文案原样取服务端 `message`（不拼接），提示出现后表单与按钮保持可点（C-2）。
 */
import { useState, type FormEvent, type ReactElement } from 'react';
import { api } from '../../api/client';
import { ActionButton, NoticeBar, useAuth, useBusyAction, useNotice } from '../../components';
import { READER_CHANGE_PASSWORD_HASH, READER_HOME_HASH, type PageProps } from '../../router';
import { fieldError } from './readerShared';

export default function R1Login({ navigate }: PageProps): ReactElement {
  const { refresh } = useAuth();
  const { notice, show, showError, clear } = useNotice();
  const { busy, run } = useBusyAction();

  const [cardNo, setCardNo] = useState('');
  const [password, setPassword] = useState('');
  const [lastError, setLastError] = useState<unknown>(null);

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void run(async () => {
      setLastError(null);
      clear();
      try {
        await api.auth.readerLogin({ cardNo, password });
        const next = await refresh();
        if (next?.mustChangePassword === true) {
          show({ tone: 'info', message: '登录成功：请先修改初始口令。' });
          navigate(READER_CHANGE_PASSWORD_HASH, { replace: true });
          return;
        }
        navigate(READER_HOME_HASH, { replace: true });
      } catch (error) {
        setLastError(error);
        showError(error);
      }
    });
  };

  const cardNoError = fieldError(lastError, 'cardNo');
  const passwordError = fieldError(lastError, 'password');

  return (
    <div className="page page--reader-login" data-page-id="R-1">
      <h1 className="page-title">读者登录</h1>
      <p className="muted">使用读者证件号与口令登录。首次登录或被重置口令后，需先修改口令才能使用其他功能。</p>

      <NoticeBar notice={notice} onClose={clear} />

      <form className="form" onSubmit={handleSubmit} noValidate>
        <div className="form-row">
          <label className="form-label" htmlFor="r1-card-no">
            读者证件号
          </label>
          <input
            id="r1-card-no"
            className="input"
            type="text"
            autoComplete="username"
            value={cardNo}
            onChange={(event) => setCardNo(event.target.value)}
            placeholder="请输入读者证件号"
          />
          {cardNoError ? <p className="field-error">{cardNoError}</p> : null}
        </div>

        <div className="form-row">
          <label className="form-label" htmlFor="r1-password">
            口令
          </label>
          <input
            id="r1-password"
            className="input"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="请输入口令"
          />
          {passwordError ? <p className="field-error">{passwordError}</p> : null}
        </div>

        <div className="form-actions">
          <ActionButton type="submit" busy={busy} className="btn-primary">
            登录
          </ActionButton>
          <button type="button" className="btn" onClick={() => navigate(READER_HOME_HASH)}>
            先逛逛图书检索
          </button>
        </div>
      </form>
    </div>
  );
}
