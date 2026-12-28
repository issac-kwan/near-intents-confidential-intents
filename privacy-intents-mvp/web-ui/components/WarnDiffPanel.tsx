"use client";

import {
  CheckCircle2,
  Loader2,
  Minus,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Wrench,
  XCircle,
} from "lucide-react";
import { StatusBadge } from "@/components/StatusBadge";
import { cx } from "@/lib/cn";
import { displayValue } from "@/lib/format";
import type { RunPayload, WarnDiffRow } from "@/lib/types";

function buildRows(review: NonNullable<RunPayload["warn_review"]>): WarnDiffRow[] {
  if (Array.isArray(review.diff) && review.diff.length > 0) return review.diff;
  const original: Record<string, unknown> = { ...(review.original_intent ?? {}) };
  const sanitized: Record<string, unknown> = { ...(review.sanitized_intent ?? {}) };
  const fields = Array.from(new Set([...Object.keys(original), ...Object.keys(sanitized)]));
  return fields.map((field) => ({
    field,
    original: original[field],
    sanitized: sanitized[field],
    changed: original[field] !== sanitized[field],
  }));
}

export function WarnDiffPanel({
  result,
  busyAction,
  onApprove,
  onCancel,
}: {
  result: RunPayload;
  busyAction: "sanitize" | "cancel" | null;
  onApprove: () => void;
  onCancel: () => void;
}) {
  const review = result.warn_review;
  if (!review) return null;

  const rows = buildRows(review);
  const busy = busyAction !== null;

  return (
    <section
      aria-labelledby="warn-review-heading"
      aria-live="polite"
      className="relative overflow-hidden rounded-2xl border border-amber-400/25 bg-gradient-to-br from-amber-500/[0.07] via-zinc-950/75 to-zinc-950/70 p-4 shadow-2xl shadow-black/35 backdrop-blur-sm sm:p-5"
    >
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-amber-300/60 to-transparent"
        aria-hidden="true"
      />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-amber-400/25 bg-amber-500/10">
            <ShieldAlert className="h-4 w-4 text-amber-300" aria-hidden="true" />
          </div>
          <div>
            <h2
              id="warn-review-heading"
              className="text-sm font-semibold tracking-tight text-amber-100"
            >
              Firewall WARN — Human Review Required
            </h2>
            <p className="mt-0.5 text-xs text-amber-100/60">
              Compare the original intent with the auto-sanitized version, then approve or cancel.
            </p>
          </div>
        </div>
        <StatusBadge tone="amber">
          WARN · risk {review.risk_score ?? "—"}/100
        </StatusBadge>
      </div>

      <div className="mt-4 grid gap-3 lg:grid-cols-2">
        {review.reasons?.length ? (
          <div className="rounded-xl border border-amber-400/15 bg-amber-500/[0.04] p-3">
            <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-amber-200/80">
              Triggered reasons
            </p>
            <ul className="mt-1.5 space-y-1.5">
              {review.reasons.map((reason, index) => (
                <li
                  key={index}
                  className="flex gap-2 text-[11px] leading-relaxed text-amber-50/85"
                >
                  <span
                    aria-hidden="true"
                    className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-amber-300"
                  />
                  <span className="min-w-0 break-words">{reason}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {review.suggested_fix ? (
          <div className="rounded-xl border border-amber-400/15 bg-amber-500/[0.04] p-3">
            <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-amber-200/80">
              <Wrench className="h-3 w-3" aria-hidden="true" />
              Suggested fix
            </p>
            <p className="mt-1.5 text-[11px] leading-relaxed break-words text-amber-50/85">
              {review.suggested_fix}
            </p>
            {review.changes?.length ? (
              <ul className="mt-2 space-y-1">
                {review.changes.map((change, index) => (
                  <li
                    key={index}
                    className="flex items-start gap-1.5 text-[11px] leading-relaxed text-emerald-200/85"
                  >
                    <CheckCircle2
                      className="mt-0.5 h-3 w-3 shrink-0 text-emerald-400"
                      aria-hidden="true"
                    />
                    <span className="min-w-0 break-words">{change}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="mt-4 grid gap-3 lg:grid-cols-2">
        <div className="rounded-xl border border-rose-400/20 bg-rose-500/[0.03] p-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-rose-100">Original Intent</h3>
            <StatusBadge tone="amber">Unsanitized</StatusBadge>
          </div>
          <dl className="mt-3 space-y-2.5">
            {rows.map((row) => (
              <div key={row.field}>
                <dt className="font-mono text-[10px] uppercase tracking-[0.1em] text-zinc-500">
                  {row.field}
                </dt>
                <dd
                  className={cx(
                    "mt-1 rounded-md px-2 py-1.5 font-mono text-[11px] leading-relaxed break-words",
                    row.changed
                      ? "border border-rose-400/20 bg-rose-500/10 text-rose-100"
                      : "text-zinc-300",
                  )}
                >
                  {row.changed ? (
                    <span className="flex items-start gap-1.5">
                      <Minus
                        className="mt-0.5 h-3 w-3 shrink-0 text-rose-300"
                        aria-hidden="true"
                      />
                      <span className="line-through decoration-rose-400/50">
                        {displayValue(row.original)}
                      </span>
                    </span>
                  ) : (
                    displayValue(row.original)
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </div>

        <div className="rounded-xl border border-emerald-400/25 bg-emerald-500/[0.04] p-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-emerald-100">Auto-Sanitized Intent</h3>
            <StatusBadge tone="emerald">Safe Version</StatusBadge>
          </div>
          <dl className="mt-3 space-y-2.5">
            {rows.map((row) => (
              <div key={row.field}>
                <dt className="font-mono text-[10px] uppercase tracking-[0.1em] text-zinc-500">
                  {row.field}
                </dt>
                <dd
                  className={cx(
                    "mt-1 rounded-md px-2 py-1.5 font-mono text-[11px] leading-relaxed break-words",
                    row.changed
                      ? "border border-emerald-400/20 bg-emerald-500/10 text-emerald-100"
                      : "text-zinc-300",
                  )}
                >
                  {row.changed ? (
                    <span className="flex items-start gap-1.5">
                      <Plus
                        className="mt-0.5 h-3 w-3 shrink-0 text-emerald-300"
                        aria-hidden="true"
                      />
                      <span>{displayValue(row.sanitized)}</span>
                    </span>
                  ) : (
                    displayValue(row.sanitized)
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={onApprove}
          disabled={busy}
          className="focus-ring inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-400/35 bg-emerald-500/15 px-4 py-2.5 text-sm font-semibold text-emerald-50 shadow-[0_0_24px_rgba(16,185,129,0.10)] transition-colors hover:border-emerald-300/50 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-55"
        >
          {busyAction === "sanitize" ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          )}
          Approve Safe Version
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="focus-ring inline-flex items-center justify-center gap-2 rounded-xl border border-rose-400/25 bg-rose-500/[0.07] px-4 py-2.5 text-sm font-semibold text-rose-100 transition-colors hover:border-rose-300/40 hover:bg-rose-500/15 disabled:cursor-not-allowed disabled:opacity-55"
        >
          {busyAction === "cancel" ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <XCircle className="h-4 w-4" aria-hidden="true" />
          )}
          Cancel
        </button>
        <p className="text-[11px] leading-relaxed text-zinc-500">
          Approving sends <code className="font-mono text-zinc-400">warn_action: &quot;sanitize&quot;</code>{" "}
          to the backend; cancelling sends{" "}
          <code className="font-mono text-zinc-400">warn_action: &quot;cancel&quot;</code>. Nothing is
          submitted without your decision.
        </p>
      </div>
    </section>
  );
}
