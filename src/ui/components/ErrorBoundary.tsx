import { Component, type ErrorInfo, type ReactNode } from 'react';

/**
 * 全局错误边界
 * ---------------------------------------------------------------------------
 * 之前没有 ErrorBoundary：任何面板里一次 `undefined.lat` 都会让整棵
 * React 树卸载，用户看到纯白页面，连"出错了"都没有 —— 而 LoadingScreen
 * 明明已经准备了 error 分支。
 *
 * 这里接管渲染期异常，给出可操作的恢复路径（重试 / 刷新 / 清缓存），
 * 并把原始错误留在详情里供排查。
 */

type Props = { children: ReactNode };
type State = { error: Error | null; info: ErrorInfo | null };

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, info: null };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    this.setState({ info });
    // 保留到 console 以便线上排查（生产没有 sourcemap，但至少能看到调用栈形状）
    console.error('[aeroflow] 渲染期异常', error, info.componentStack);
  }

  private reset = (): void => {
    this.setState({ error: null, info: null });
  };

  private hardReload = (): void => {
    // 清掉可能已经写坏的本地状态再刷新
    try {
      localStorage.removeItem('aeroflow.state.v1');
    } catch {
      /* 隐私模式下 localStorage 会抛 */
    }
    location.reload();
  };

  render(): ReactNode {
    const { error, info } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="crash">
        <div className="crash-card">
          <div className="crash-mark" aria-hidden>
            <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
              <path d="M12 8v5M12 16.5h.01" strokeLinecap="round" />
              <circle cx="12" cy="12" r="9" />
            </svg>
          </div>
          <h1 className="crash-title">界面渲染出错</h1>
          <p className="crash-sub">
            地球视图本身可能仍然可用。可以先试「重新加载界面」；若反复出现，用「清缓存并刷新」。
          </p>

          <div className="crash-actions">
            <button type="button" className="crash-btn crash-btn-primary" onClick={this.reset}>
              重新加载界面
            </button>
            <button type="button" className="crash-btn" onClick={this.hardReload}>
              清缓存并刷新
            </button>
          </div>

          <details className="crash-detail">
            <summary>错误详情</summary>
            <pre className="mono">
              {error.name}: {error.message}
              {info?.componentStack ?? ''}
            </pre>
          </details>
        </div>
      </div>
    );
  }
}
