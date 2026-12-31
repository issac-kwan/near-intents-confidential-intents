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
      className="drawer-rail animate-fade-up relative overflow-hidden rounded-xl border border-warning/25 bg-surface backdrop-blur-sm"
    >
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-warning/60 to-transparent"
        aria-hidden="true"
      />
      <div className="p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 pl-2">
            <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-warning/25 bg-warning/10">
              <ShieldAlert className="h-4 w-4 text-warning" aria-hidden="true" />
            </div>
            <div>
              <p className="font-mono text-[9px] tracking-[0.16em] text-warning uppercase">
                Human approval gate · WARN
              </p>
              <h2
                id="warn-review-heading"
                className="mt-0.5 text-sm font-semibold tracking-tight text-warning"
              >
                Review the diff before any quote is fetched
              </h2>
              <p className="mt-0.5 text-[11px] text-warning">
                Compare the original intent with the auto-sanitized version, then approve or cancel.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="route-chip mono-num rounded-md px-2 py-1 text-[10px] text-secondary">
              {changedRows.length} field{changedRows.length === 1 ? "" : "s"} changed
            </span>
            <StatusBadge tone="amber">
              WARN · risk {review.risk_score ?? "—"}/100
            </StatusBadge>
          </div>
        </div>

        <div className="mt-4 grid gap-3 lg:grid-cols-2">
          {review.reasons?.length ? (
            <div className="rounded-lg border border-warning/15 bg-warning/10 p-3">
              <p className="font-mono text-[10px] font-semibold tracking-[0.12em] text-warning uppercase">
                Triggered reasons
              </p>
              <ul className="mt-1.5 space-y-1.5">
                {review.reasons.map((reason, index) => (
                  <li
                    key={index}
                    className="flex gap-2 text-[11px] leading-relaxed text-warning"
                  >
                    <span
                      aria-hidden="true"
                      className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-warning"
                    />
                    <span className="min-w-0 break-words">{reason}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {review.suggested_fix ? (
            <div className="rounded-lg border border-warning/15 bg-warning/10 p-3">
              <p className="flex items-center gap-1.5 font-mono text-[10px] font-semibold tracking-[0.12em] text-warning uppercase">
                <Wrench className="h-3 w-3" aria-hidden="true" />
                Suggested fix
              </p>
              <p className="mt-1.5 text-[11px] leading-relaxed break-words text-warning">
                {review.suggested_fix}
              </p>
              {review.changes?.length ? (
                <ul className="mt-2 space-y-1">
                  {review.changes.map((change, index) => (
                    <li
                      key={index}
                      className="flex items-start gap-1.5 text-[11px] leading-relaxed text-success"
                    >
                      <CheckCircle2
                        className="mt-0.5 h-3 w-3 shrink-0 text-success"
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
          <div className="rounded-lg border border-danger/20 bg-danger/10 p-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold text-danger">
                <GitCompareArrows className="h-3.5 w-3.5 text-danger" aria-hidden="true" />
                Original Intent
              </h3>
              <StatusBadge tone="rose">Unsanitized</StatusBadge>
            </div>
            <dl className="mt-3 space-y-2">
              {rows.map((row) => (
                <div key={row.field}>
                  <dt className="flex items-center justify-between gap-2 font-mono text-[9px] tracking-[0.1em] text-muted uppercase">
                    {row.field}
                    {row.changed ? (
                      <span className="rounded border border-danger/20 bg-danger/10 px-1 py-px font-mono text-[8px] tracking-normal text-danger normal-case">
                        removed
                      </span>
                    ) : null}
                  </dt>
                  <dd
                    className={cx(
                      "mt-1 rounded-md px-2 py-1.5 font-mono text-[11px] leading-relaxed break-words",
                      row.changed
                        ? "border border-danger/20 bg-danger/10 text-danger"
                        : "border border-transparent text-muted",
                    )}
                  >
                    {row.changed ? (
                      <span className="flex items-start gap-1.5">
                        <Minus
                          className="mt-0.5 h-3 w-3 shrink-0 text-danger"
                          aria-hidden="true"
                        />
                        <span className="line-through decoration-danger/50">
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

          <div className="rounded-lg border border-success/25 bg-success/10 p-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold text-success">
                <ShieldCheck className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                Auto-Sanitized Intent
              </h3>
              <StatusBadge tone="emerald">Safe version</StatusBadge>
            </div>
            <dl className="mt-3 space-y-2">
              {rows.map((row) => (
                <div key={row.field}>
                  <dt className="flex items-center justify-between gap-2 font-mono text-[9px] tracking-[0.1em] text-muted uppercase">
                    {row.field}
                    {row.changed ? (
                      <span className="rounded border border-success/20 bg-success/10 px-1 py-px font-mono text-[8px] tracking-normal text-success normal-case">
                        replaced
                      </span>
                    ) : null}
                  </dt>
                  <dd
                    className={cx(
                      "mt-1 rounded-md px-2 py-1.5 font-mono text-[11px] leading-relaxed break-words",
                      row.changed
                        ? "border border-success/20 bg-success/10 text-success"
                        : "border border-transparent text-muted",
                    )}
                  >
                    {row.changed ? (
                      <span className="flex items-start gap-1.5">
                        <Plus
                          className="mt-0.5 h-3 w-3 shrink-0 text-success"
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

        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-warning/10 pt-4">
          <button
            type="button"
            onClick={onApprove}
            disabled={busy}
            className="focus-ring inline-flex items-center justify-center gap-2 rounded-lg border border-success/35 bg-success/10 px-4 py-2.5 text-sm font-semibold text-success transition-colors hover:border-success/50 hover:bg-success/10 disabled:cursor-not-allowed disabled:opacity-55"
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
            className="focus-ring inline-flex items-center justify-center gap-2 rounded-lg border border-danger/25 bg-danger/10 px-4 py-2.5 text-sm font-semibold text-danger transition-colors hover:border-danger/40 hover:bg-danger/10 disabled:cursor-not-allowed disabled:opacity-55"
          >
            {busyAction === "cancel" ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <XCircle className="h-4 w-4" aria-hidden="true" />
            )}
            Cancel
          </button>
          <p className="min-w-[200px] flex-1 text-[11px] leading-relaxed text-muted">
            Approving sends{" "}
            <code className="font-mono text-secondary">warn_action: &quot;sanitize&quot;</code> to the
            backend; cancelling sends{" "}
            <code className="font-mono text-secondary">warn_action: &quot;cancel&quot;</code>. Nothing
            is fetched or submitted without your decision.
          </p>
        </div>
      </div>
    </section>
  );
}
