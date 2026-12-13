import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { Button } from './Button';

interface ErrorBoundaryProps {
  readonly children: ReactNode;
}

interface ErrorBoundaryState {
  readonly hasError: boolean;
  readonly message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || 'An unexpected interface error occurred.',
    };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error state is rendered directly to the user with a safe reload path.
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex min-h-screen items-center justify-center bg-arena-bg px-4 py-12">
        <div className="surface-panel w-full max-w-md rounded-2xl p-8 text-center">
          <div className="mx-auto grid h-12 w-12 place-items-center rounded-xl bg-rose-500/15 text-rose-300">
            <AlertTriangle className="h-6 w-6" />
          </div>
          <h1 className="mt-5 font-display text-2xl font-bold text-white">Something went wrong</h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-300">{this.state.message}</p>
          <div className="mt-6 flex justify-center">
            <Button
              onClick={() => window.location.reload()}
              leftIcon={<RotateCcw className="h-4 w-4" />}
            >
              Reload application
            </Button>
          </div>
        </div>
      </div>
    );
  }
}
