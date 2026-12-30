import React from 'react';
import { ErrorRetryCard } from './ErrorRetryCard';

interface RouteErrorBoundaryProps {
  children: React.ReactNode;
  resetKey?: string;
  title?: string;
}

interface RouteErrorBoundaryState {
  error: Error | null;
}

function isChunkLoadError(err: Error | null): boolean {
  if (!err) return false;
  const msg = `${err.name} ${err.message}`.toLowerCase();
  return (
    msg.includes('chunkloaderror') ||
    msg.includes('loading chunk') ||
    msg.includes('failed to fetch dynamically imported module') ||
    msg.includes('importing a module script failed')
  );
}

function isDevOrStagingRuntime(): boolean {
  if (import.meta.env?.DEV) return true;
  if (typeof window === 'undefined') return false;
  const host = (window.location?.hostname || '').toLowerCase();
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host.includes('staging') ||
    host.endsWith('.onrender.com')
  );
}

export class RouteErrorBoundary extends React.Component<
  RouteErrorBoundaryProps,
  RouteErrorBoundaryState
> {
  state: RouteErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): RouteErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[PGMantra RouteErrorBoundary]', error, info.componentStack);
  }

  componentDidUpdate(prevProps: Readonly<RouteErrorBoundaryProps>): void {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  private handleRetry = () => {
    if (isChunkLoadError(this.state.error) && typeof window !== 'undefined') {
      window.location.reload();
      return;
    }
    this.setState({ error: null });
  };

  render(): React.ReactNode {
    if (!this.state.error) {
      return this.props.children;
    }

    const showDetails = isDevOrStagingRuntime();
    const detailMessage = showDetails
      ? `Runtime error: ${this.state.error.message || this.state.error.name || 'Unexpected error'}`
      : 'Something went wrong while loading this page. Please try again.';

    return (
      <div className="pg-canvas-grid flex min-h-dvh items-center justify-center px-4 py-12 text-slate-900 dark:text-slate-100">
        <div className="w-full max-w-lg">
          <ErrorRetryCard
            title={this.props.title || 'Unable to load this page'}
            message={detailMessage}
            onRetry={this.handleRetry}
            retryLabel={isChunkLoadError(this.state.error) ? 'Reload Page' : 'Try Again'}
            secondaryAction={
              <a
                href="/"
                className="pg-btn-secondary inline-flex min-h-[42px] items-center px-4 py-2 text-sm"
              >
                Back to Home
              </a>
            }
          />
        </div>
      </div>
    );
  }
}
