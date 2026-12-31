import { AlertTriangle, RefreshCw } from "lucide-react";
import type { UiError } from "@/lib/client-api";

export function ErrorBanner({
  error,
  onRetry,
  retryLabel = "Retry",
}: {
  error: UiError;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  return (
    <div
      role="alert"
      className="flex flex-col gap-3 rounded-xl border border-danger/25 bg-danger/10 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <AlertTriangle
          className="mt-0.5 h-4 w-4 shrink-0 text-danger"
          aria-hidden="true"
        />
        <div className="min-w-0">
          <p className="font-semibold text-danger">{error.title}</p>
          <p className="mt-0.5 break-words text-[13px] leading-relaxed text-danger">
            {error.message}
          </p>
        </div>
      </div>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="focus-ring inline-flex shrink-0 items-center justify-center gap-1.5 self-start rounded-lg border border-danger/25 bg-danger/10 px-3 py-1.5 text-xs font-semibold text-danger transition-colors hover:bg-danger/10 sm:self-auto"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          {retryLabel}
        </button>
      ) : null}
    </div>
  );
}
