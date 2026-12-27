/**
 * 登录态上下文（仅体验性守卫，判定以服务端为准，DES-21）：
 * - 挂载时调用 `GET /api/auth/me` 取得当前主体（管理员 / 读者 / 匿名）；
 * - 订阅 api client 的鉴权事件：会话失效（E_SESSION_EXPIRED）→ 清空登录态；
 *   未改初始口令（E_MUST_CHANGE_PWD）→ 重新拉取 me，让路由守卫跳转改密入口；
 * - 登录页在登录成功后调用 `refresh()` 获取完整 Me（含未读通知数）；
 * - R-5 标记已读后可用 `setMe({ ...me, unreadNotificationCount })` 同步导航未读角标。
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { api, subscribeAuthEvents, type Me } from '../api/client';

export interface AuthContextValue {
  me: Me | null;
  /** 首次 `GET /api/auth/me` 是否仍在进行（进行中不做跳转，避免误跳登录页）。 */
  loading: boolean;
  isAdmin: boolean;
  isReader: boolean;
  isAnonymous: boolean;
  /** 重新拉取当前主体；失败（含未登录）时置为 null。 */
  refresh: () => Promise<Me | null>;
  setMe: (me: Me | null) => void;
  /** 退出登录：调用服务端作废会话（失败也清空本地登录态），随后由调用方跳转登录页。 */
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }): ReactElement {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async (): Promise<Me | null> => {
    try {
      const next = await api.auth.me();
      setMe(next);
      return next;
    } catch {
      // 未登录 / 会话失效：匿名态
      setMe(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const unsubscribe = subscribeAuthEvents((event) => {
      if (event === 'session-expired') {
        setMe(null);
      } else if (event === 'must-change-password') {
        void refresh();
      }
    });
    return unsubscribe;
  }, [refresh]);

  const logout = useCallback(async (): Promise<void> => {
    try {
      await api.auth.logout();
    } catch {
      // 会话已失效等：本地登录态仍需清空（服务端判定为准）
    }
    setMe(null);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      me,
      loading,
      isAdmin: me?.subjectType === 'admin',
      isReader: me?.subjectType === 'reader',
      isAnonymous: me === null,
      refresh,
      setMe,
      logout,
    }),
    [me, loading, refresh, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth 必须在 <AuthProvider> 内使用');
  return value;
}
