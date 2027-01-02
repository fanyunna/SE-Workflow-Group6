/**
 * A-1 管理员登录（含首次登录强制改密）。
 *
 * 依据：DES-20 A-1、DES-41 登录、DES-22（C-5、C-9）、REQ-01、REQ-05、REQ-33、NFR-12、NFR-18。
 * - 登录仅用户名 + 口令；强制改密**仅新口令 + 确认口令**（C-9：无原口令字段）；
 * - 是否需要改密以服务端 `me.mustChangePassword` 为准，页面不自行判定口令策略；
 * - 失败文案原样取服务端 `message`（表 A-3），提示出现后表单与提交按钮保持可点。
 */
import { useState, type FormEvent, type ReactElement } from 'react';
import { api } from '../../api/client';
import { ActionButton, NoticeBar, useAuth, useBusyAction, useNotice } from '../../components';
import { ADMIN_HOME_HASH, ADMIN_LOGIN_HASH, type PageProps } from '../../router';
import { Field } from './adminFields';
import { fieldError } from './adminShared';

export default function A1Login({ navigate }: PageProps): ReactElement {
  const { me, refresh, logout } = useAuth();
  const { notice, showError, clear } = useNotice();
  const loginAction = useBusyAction();
  const passwordAction = useBusyAction();
  const logoutAction = useBusyAction();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState<unknown>(null);

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordError, setPasswordError] = useState<unknown>(null);

  const mustChangePassword = me?.subjectType === 'admin' && me.mustChangePassword === true;

  const handleLogin = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    await loginAction.run(async () => {
      clear();
      setLoginError(null);
      try {
        await api.auth.adminLogin({ username: username.trim(), password });
        const next = await refresh();
        if (next && next.subjectType === 'admin' && !next.mustChangePassword) {
          navigate(ADMIN_HOME_HASH, { replace: true });
        }
        // 未改初始口令：停留本页，页面按 me.mustChangePassword 呈现改密表单（由守卫与服务端判定）
      } catch (error) {
        setLoginError(error);
        showError(error);
      }
    });
  };

  const handleChangePassword = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    await passwordAction.run(async () => {
      clear();
      setPasswordError(null);
      try {
        await api.auth.changePassword({ newPassword, confirmPassword });
        setNewPassword('');
        setConfirmPassword('');
        const next = await refresh();
        if (next && next.subjectType === 'admin' && !next.mustChangePassword) {
          navigate(ADMIN_HOME_HASH, { replace: true });
        }
      } catch (error) {
        setPasswordError(error);
        showError(error);
      }
    });
  };

  const handleLogout = async (): Promise<void> => {
    await logoutAction.run(async () => {
      clear();
      await logout();
      navigate(ADMIN_LOGIN_HASH, { replace: true });
    });
  };

  if (mustChangePassword) {
    return (
            <div className="page" aria-label="管理员首次登录改密">
        <div className="row row--between">
          <h1 className="page-title">修改初始口令</h1>
          <ActionButton busy={logoutAction.busy} className="btn-ghost" onClick={() => void handleLogout()}>
            退出登录
          </ActionButton>
        </div>
        <p className="form-hint">
          当前账号 {me?.username ?? '—'}：首次登录须修改初始口令后才能进入管理端。
        </p>

        <NoticeBar notice={notice} onClose={clear} />

        <form className="form card" onSubmit={(event) => void handleChangePassword(event)} noValidate>
          <Field label="新口令" htmlFor="admin-new-password" required error={fieldError(passwordError, 'newPassword')}>
            <input
              id="admin-new-password"
              className={fieldError(passwordError, 'newPassword') ? 'input input--invalid' : 'input'}
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
            />
          </Field>
          <Field
            label="确认口令"
            htmlFor="admin-confirm-password"
            required
            error={fieldError(passwordError, 'confirmPassword')}
          >
            <input
              id="admin-confirm-password"
              className={fieldError(passwordError, 'confirmPassword') ? 'input input--invalid' : 'input'}
              type="password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
            />
          </Field>
          <div className="form-actions">
            <ActionButton type="submit" className="btn-primary" busy={passwordAction.busy}>
              提交新口令
            </ActionButton>
          </div>
                </form>
      </div>
    );
  }

  return (
    <div className="page" aria-label="管理员登录">
      <h1 className="page-title">管理员登录</h1>

      <NoticeBar notice={notice} onClose={clear} />

      <form className="form card" onSubmit={(event) => void handleLogin(event)} noValidate>
        <Field label="用户名" htmlFor="admin-username" required error={fieldError(loginError, 'username')}>
          <input
            id="admin-username"
            className="input"
            type="text"
            autoComplete="username"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
        </Field>
        <Field label="口令" htmlFor="admin-password" required error={fieldError(loginError, 'password')}>
          <input
            id="admin-password"
            className="input"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </Field>
        <div className="form-actions">
          <ActionButton type="submit" className="btn-primary" busy={loginAction.busy}>
            登录
          </ActionButton>
        </div>
            </form>
    </div>
  );
}
