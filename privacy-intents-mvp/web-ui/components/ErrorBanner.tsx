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
      className="flex flex-col gap-3 rounded-xl border border-rose-400/25 bg-rose-500/[0.07] px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <AlertTriangle
          className="mt-0.5 h-4 w-4 shrink-0 text-rose-300"
          aria-hidden="true"
        />
        <div className="min-w-0">
          <p className="font-semibold text-rose-100">{error.title}</p>
          <p className="mt-0.5 break-words text-[13px] leading-relaxed text-rose-200/75">
            {error.message}
          </p>
        </div>
      </div>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="focus-ring inline-flex shrink-0 items-center justify-center gap-1.5 self-start rounded-lg border border-rose-300/25 bg-rose-400/10 px-3 py-1.5 text-xs font-semibold text-rose-100 transition-colors hover:bg-rose-400/20 sm:self-auto"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          {retryLabel}
        </button>
      ) : null}
    </div>
  );
}
