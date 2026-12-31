// Full-screen message outside the app shell (update required, an unexpected error): one card like the login card,
// with the logo mark, a sentence-case heading, plain text and the one action.
import { Component, type ErrorInfo, type ReactNode } from 'react';

interface SystemScreenProps {
  title: string;
  children: ReactNode;
  /** Extra class of the card. */
  className?: string;
}

export function SystemScreen({ title, children, className }: SystemScreenProps) {
  return (
    <div className="center-screen">
      <main className={`panel ${className ?? ''}`.trim()}>
        <img className="panel-mark" src="/logo.svg" alt="" width={44} height={20} />
        <h1>{title}</h1>
        {children}
      </main>
    </div>
  );
}

/** Catches a crash of the app and shows a calm screen with Reload instead of a blank page. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('WealthView crashed', error, info.componentStack);
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <SystemScreen title="Something went wrong">
        <p className="muted">WealthView hit an error it did not expect. Your data is safe on the server. Reload to continue.</p>
        <p className="mono panel-detail">{this.state.error.message}</p>
        <button type="button" className="primary panel-action" onClick={() => window.location.reload()}>
          Reload
        </button>
      </SystemScreen>
    );
  }
}
