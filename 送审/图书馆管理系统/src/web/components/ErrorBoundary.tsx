/**
 * 渲染/加载错误边界：**不吞错**。
 * - 页面组件懒加载失败（chunk 载入异常）或渲染抛错时，向上冒泡到这里统一展示技术错误信息并提供重试；
 * - 与「缺页占位」区分：缺页占位只在「确实没有对应页面模块」时由 router.tsx 显式渲染，
 *   真实页面模块的加载/渲染错误一律经本组件呈现，不会被占位页掩盖。
 */
import { Component, type ErrorInfo, type ReactNode } from 'react';

export interface ErrorBoundaryProps {
  children: ReactNode;
  title?: string;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
    override state: ErrorBoundaryState = { error: null };

    // React 基类未声明该静态方法（仅为可选约定），故不加 override 修饰符
  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // 仅记录到控制台便于排查；不向页面伪造业务提示文案
    console.error('[ui-error]', error, info.componentStack);
  }

  private handleRetry = (): void => {
    this.setState({ error: null });
  };

    override render(): ReactNode {
    const { error } = this.state;
    if (error) {
      return (
        <div className="page error-boundary" role="alert">
          <h1 className="page-title">{this.props.title ?? '页面加载失败'}</h1>
          <p className="error-boundary-message">{error.message}</p>
          <button type="button" className="btn" onClick={this.handleRetry}>
            重试
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
