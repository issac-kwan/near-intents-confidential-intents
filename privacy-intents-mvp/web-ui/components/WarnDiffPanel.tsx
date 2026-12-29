"use client";

import {
  CheckCircle2,
  GitCompareArrows,
  Loader2,
  Minus,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Wrench,
  XCircle,
} from "lucide-react";
import { StatusBadge } from "@/components/StatusBadge";
import { chainLabel } from "@/lib/chains";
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

function fieldValue(field: string, value: unknown): string {
  if ((field === "from_chain" || field === "to_chain") && typeof value === "string" && value) {
    const label = chainLabel(value);
    return label && label !== value.toUpperCase() ? `${value} · ${label}` : value;
  }
  return displayValue(value);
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
  const changedRows = rows.filter((row) => row.changed);
  const busy = busyAction !== null;

  return (
    <section
      aria-labelledby="warn-review-heading"
      aria-live="polite"
      className="drawer-rail animate-fade-up relative overflow-hidden rounded-xl border border-amber-400/25 bg-[linear-gradient(135deg,rgba(245,158,11,0.07),rgba(7,10,17,0.88)_42%,rgba(7,10,17,0.94))] shadow-[0_30px_70px_-40px_rgba(0,0,0,0.95)] backdrop-blur-sm"
    >
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-amber-300/70 to-transparent"
        aria-hidden="true"
      />
      <div className="p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 pl-2">
            <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-amber-400/25 bg-amber-500/10">
              <ShieldAlert className="h-4 w-4 text-amber-300" aria-hidden="true" />
            </div>
            <div>
              <p className="font-mono text-[9px] tracking-[0.16em] text-amber-300/80 uppercase">
                Human approval gate · WARN
              </p>
              <h2
                id="warn-review-heading"
                className="mt-0.5 text-sm font-semibold tracking-tight text-amber-50"
              >
                Review the diff before any quote is fetched
              </h2>
              <p className="mt-0.5 text-[11px] text-amber-100/55">
                Compare the original intent with the auto-sanitized version, then approve or cancel.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="route-chip mono-num rounded-md px-2 py-1 text-[10px] text-zinc-300">
              {changedRows.length} field{changedRows.length === 1 ? "" : "s"} changed
            </span>
            <StatusBadge tone="amber">
              WARN · risk {review.risk_score ?? "—"}/100
            </StatusBadge>
          </div>
        </div>

        <div className="mt-4 grid gap-3 lg:grid-cols-2">
          {review.reasons?.length ? (
            <div className="rounded-lg border border-amber-400/15 bg-amber-500/[0.04] p-3">
              <p className="font-mono text-[10px] font-semibold tracking-[0.12em] text-amber-200/80 uppercase">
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
            <div className="rounded-lg border border-amber-400/15 bg-amber-500/[0.04] p-3">
              <p className="flex items-center gap-1.5 font-mono text-[10px] font-semibold tracking-[0.12em] text-amber-200/80 uppercase">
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
          <div className="rounded-lg border border-rose-400/20 bg-rose-500/[0.025] p-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold text-rose-100">
                <GitCompareArrows className="h-3.5 w-3.5 text-rose-300/80" aria-hidden="true" />
                Original Intent
              </h3>
              <StatusBadge tone="rose">Unsanitized</StatusBadge>
            </div>
            <dl className="mt-3 space-y-2">
              {rows.map((row) => (
                <div key={row.field}>
                  <dt className="flex items-center justify-between gap-2 font-mono text-[9px] tracking-[0.1em] text-zinc-500 uppercase">
                    {row.field}
                    {row.changed ? (
                      <span className="rounded border border-rose-400/20 bg-rose-500/10 px-1 py-px font-mono text-[8px] tracking-normal text-rose-300 normal-case">
                        removed
                      </span>
                    ) : null}
                  </dt>
                  <dd
                    className={cx(
                      "mt-1 rounded-md px-2 py-1.5 font-mono text-[11px] leading-relaxed break-words",
                      row.changed
                        ? "border border-rose-400/20 bg-rose-500/[0.09] text-rose-100"
                        : "border border-transparent text-zinc-500",
                    )}
                  >
                    {row.changed ? (
                      <span className="flex items-start gap-1.5">
                        <Minus
                          className="mt-0.5 h-3 w-3 shrink-0 text-rose-300"
                          aria-hidden="true"
                        />
                        <span className="line-through decoration-rose-400/50">
                          {fieldValue(row.field, row.original)}
                        </span>
                      </span>
                    ) : (
                      fieldValue(row.field, row.original)
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </div>

          <div className="rounded-lg border border-emerald-400/25 bg-emerald-500/[0.035] p-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold text-emerald-100">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-300/80" aria-hidden="true" />
                Auto-Sanitized Intent
              </h3>
              <StatusBadge tone="emerald">Safe version</StatusBadge>
            </div>
            <dl className="mt-3 space-y-2">
              {rows.map((row) => (
                <div key={row.field}>
                  <dt className="flex items-center justify-between gap-2 font-mono text-[9px] tracking-[0.1em] text-zinc-500 uppercase">
                    {row.field}
                    {row.changed ? (
                      <span className="rounded border border-emerald-400/20 bg-emerald-500/10 px-1 py-px font-mono text-[8px] tracking-normal text-emerald-300 normal-case">
                        replaced
                      </span>
                    ) : null}
                  </dt>
                  <dd
                    className={cx(
                      "mt-1 rounded-md px-2 py-1.5 font-mono text-[11px] leading-relaxed break-words",
                      row.changed
                        ? "border border-emerald-400/20 bg-emerald-500/[0.09] text-emerald-100"
                        : "border border-transparent text-zinc-500",
                    )}
                  >
                    {row.changed ? (
                      <span className="flex items-start gap-1.5">
                        <Plus
                          className="mt-0.5 h-3 w-3 shrink-0 text-emerald-300"
                          aria-hidden="true"
                        />
                        <span>{fieldValue(row.field, row.sanitized)}</span>
                      </span>
                    ) : (
                      fieldValue(row.field, row.sanitized)
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-amber-400/10 pt-4">
          <button
            type="button"
            onClick={onApprove}
            disabled={busy}
            className="focus-ring inline-flex items-center justify-center gap-2 rounded-lg border border-emerald-400/35 bg-emerald-500/15 px-4 py-2.5 text-sm font-semibold text-emerald-50 shadow-[0_0_24px_-6px_rgba(16,185,129,0.45)] transition-colors hover:border-emerald-300/50 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-55"
          >
            {busyAction === "sanitize" ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            )}
            Approve Sanitized Intent
          </button>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="focus-ring inline-flex items-center justify-center gap-2 rounded-lg border border-rose-400/25 bg-rose-500/[0.07] px-4 py-2.5 text-sm font-semibold text-rose-100 transition-colors hover:border-rose-300/40 hover:bg-rose-500/15 disabled:cursor-not-allowed disabled:opacity-55"
          >
            {busyAction === "cancel" ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <XCircle className="h-4 w-4" aria-hidden="true" />
            )}
            Cancel
          </button>
          <p className="min-w-[200px] flex-1 text-[11px] leading-relaxed text-zinc-500">
            Approving sends{" "}
            <code className="font-mono text-zinc-400">warn_action: &quot;sanitize&quot;</code> to the
            backend; cancelling sends{" "}
            <code className="font-mono text-zinc-400">warn_action: &quot;cancel&quot;</code>. Nothing
            is fetched or submitted without your decision.
          </p>
        </div>
      </div>
    </section>
  );
}
