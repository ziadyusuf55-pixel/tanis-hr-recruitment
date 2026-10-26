import { cn } from "@/lib/utils";
import { AlertTriangle, RotateCcw, ArrowLeft } from "lucide-react";
import { Component, ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

/**
 * Per-page error boundary — catches render crashes in individual pages
 * without taking down the whole app. The sidebar, header, and navigation
 * remain functional so the user can navigate away.
 */
class PageErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex items-center justify-center min-h-[50vh] p-8">
          <div className="flex flex-col items-center w-full max-w-xl p-6">
            <AlertTriangle
              size={40}
              className="text-destructive mb-4 flex-shrink-0"
            />

            <h2 className="text-lg font-semibold mb-2">
              Something went wrong on this page
            </h2>
            <p className="text-sm text-muted-foreground mb-4 text-center">
              The rest of the application is still working. You can navigate to
              another page or try reloading this one.
            </p>

            <div className="p-3 w-full rounded bg-muted overflow-auto mb-4 max-h-40">
              <pre className="text-xs text-muted-foreground whitespace-break-spaces">
                {this.state.error?.message}
              </pre>
            </div>

            <div className="flex gap-3">
              <button
                onClick={() => window.history.back()}
                className={cn(
                  "flex items-center gap-2 px-4 py-2 rounded-lg text-sm",
                  "border border-border",
                  "hover:bg-muted cursor-pointer",
                )}
              >
                <ArrowLeft size={14} />
                Go Back
              </button>
              <button
                onClick={() => this.setState({ hasError: false, error: null })}
                className={cn(
                  "flex items-center gap-2 px-4 py-2 rounded-lg text-sm",
                  "bg-primary text-primary-foreground",
                  "hover:opacity-90 cursor-pointer",
                )}
              >
                <RotateCcw size={14} />
                Try Again
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default PageErrorBoundary;
