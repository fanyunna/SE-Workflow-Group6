/**
 * 提交/操作按钮与「进行中」包装（NFR-18、C-2、DEC-09④）：
 * - 提交按钮**永不置灰、永不禁用**：提示出现后仍可点，是否放行一律由服务端判定；
 * - 并发保护由 `useBusyAction` 在回调侧做（同一动作进行中忽略重复触发），不通过 disabled 实现；
 * - `aria-busy` 只用于可访问性提示，不影响可点性。
 */
import {
  useCallback,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactElement,
  type ReactNode,
} from 'react';

export interface ActionButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'disabled'> {
  /** 该动作是否正在进行（仅影响样式与 aria-busy，按钮保持可点）。 */
  busy?: boolean;
  children: ReactNode;
}

export function ActionButton({ busy = false, className, children, type, ...rest }: ActionButtonProps): ReactElement {
  const classes = ['btn', 'action-btn', busy ? 'is-busy' : '', className ?? ''].filter(Boolean).join(' ');
  return (
    <button {...rest} type={type ?? 'button'} className={classes} aria-busy={busy ? 'true' : undefined}>
      {children}
    </button>
  );
}

export interface BusyAction {
  busy: boolean;
  /** 执行动作：进行中重复调用会被忽略（返回 undefined）；结果与异常原样返回/抛出。 */
  run: <T>(action: () => Promise<T>) => Promise<T | undefined>;
}

export function useBusyAction(): BusyAction {
  const [busy, setBusy] = useState(false);
  const inflightRef = useRef(false);
  const run = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    if (inflightRef.current) return undefined;
    inflightRef.current = true;
    setBusy(true);
    try {
      return await action();
    } finally {
      inflightRef.current = false;
      setBusy(false);
    }
  }, []);
  return { busy, run };
}
