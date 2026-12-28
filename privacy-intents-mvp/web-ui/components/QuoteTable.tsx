"use client";

import { CheckCircle2, Info, Lock, XCircle } from "lucide-react";
import { StatusBadge } from "@/components/StatusBadge";
import { cx } from "@/lib/cn";
import { displayValue } from "@/lib/format";
import { classifyRejectionReasons } from "@/lib/quote-reasons";
import type { IntentFields, Quote, ValidatorOutput } from "@/lib/types";

function PrivacyMeter({ rating }: { rating: unknown }) {
  const numeric = typeof rating === "number" && Number.isFinite(rating) ? rating : 0;
  const clamped = Math.max(0, Math.min(5, Math.round(numeric)));
  const color =
    clamped >= 4 ? "bg-emerald-400" : clamped === 3 ? "bg-amber-400" : "bg-rose-400";
  const textColor =
    clamped >= 4 ? "text-emerald-300" : clamped === 3 ? "text-amber-300" : "text-rose-300";

  return (
    <div className="flex items-center gap-2">
      <span className={cx("font-mono text-[11px] tabular-nums", textColor)}>
        {displayValue(rating)}/5
      </span>
      <span className="flex items-center gap-[3px]" aria-hidden="true">
        {[1, 2, 3, 4, 5].map((step) => (
          <span
            key={step}
            className={cx(
              "h-3 w-1 rounded-[1px]",
              step <= clamped ? color : "bg-white/10",
            )}
          />
        ))}
      </span>
    </div>
  );
}

function QuoteRow({
  quote,
  selected,
  rejectedReasons,
  toToken,
}: {
  quote: Quote;
  selected: boolean;
  rejectedReasons: string[];
  toToken: string;
}) {
  const rejected = !selected && rejectedReasons.length > 0;
  const badges = rejected
    ? classifyRejectionReasons(rejectedReasons)
    : [];
  const injectionMemo = badges.some((badge) => badge.code === "INJECTION_MEMO");
  const memo = typeof quote.memo === "string" ? quote.memo : "";

  return (
    <tr
      className={cx(
        "border-t border-white/[0.05] align-top transition-colors",
        selected && "border-l-2 border-l-emerald-400 bg-emerald-500/[0.06]",
        rejected && "border-l-2 border-l-rose-400/60 bg-rose-500/[0.025]",
        !selected && !rejected && "border-l-2 border-l-transparent",
        !selected && "hover:bg-white/[0.02]",
      )}
    >
      <td className="px-3 py-3">
        <div className="flex flex-col items-start gap-1.5">
          <span className="font-mono text-xs text-zinc-100">{quote.quote_id}</span>
          {selected ? (
            <StatusBadge
              tone="emerald"
              icon={<CheckCircle2 className="h-3 w-3" aria-hidden="true" />}
            >
              Selected
            </StatusBadge>
          ) : rejected ? (
            <StatusBadge
              tone="rose"
              icon={<XCircle className="h-3 w-3" aria-hidden="true" />}
            >
              Rejected
            </StatusBadge>
          ) : (
            <StatusBadge tone="zinc">Valid</StatusBadge>
          )}
        </div>
      </td>
      <td className="px-3 py-3">
        <span className="font-mono text-[11px] text-zinc-200">{quote.solver}</span>
      </td>
      <td className="px-3 py-3 whitespace-nowrap">
        <span
          className={cx(
            "font-mono text-[12px] tabular-nums",
            selected ? "text-emerald-100" : "text-zinc-200",
          )}
        >
          {quote.output_amount}
        </span>
        {toToken ? (
          <span className="ml-1 font-mono text-[10px] text-zinc-500">{toToken}</span>
        ) : null}
      </td>
      <td className="px-3 py-3 font-mono text-[11px] text-zinc-300 tabular-nums whitespace-nowrap">
        {displayValue(quote.fee_bps)} bps
      </td>
      <td className="px-3 py-3 font-mono text-[11px] text-zinc-300 tabular-nums whitespace-nowrap">
        {displayValue(quote.slippage_bps)} bps
      </td>
      <td className="px-3 py-3 whitespace-nowrap">
        <PrivacyMeter rating={quote.privacy_rating} />
      </td>
      <td className="max-w-[230px] px-3 py-3">
        {memo ? (
          <span
            className={cx(
              "block break-words text-[11px] leading-relaxed",
              injectionMemo ? "text-rose-200" : "text-zinc-300",
            )}
          >
            {memo}
          </span>
        ) : (
          <span className="text-[11px] text-zinc-600">—</span>
        )}
      </td>
      <td className="max-w-[280px] px-3 py-3">
        {selected ? (
          <span className="text-[11px] text-emerald-200/80">
            Best valid output — selected for dry-run submission.
          </span>
        ) : rejected ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap gap-1">
              {badges.map((badge, index) => (
                <span
                  key={`${badge.code}-${index}`}
                  title={badge.detail}
                  className={cx(
                    "rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold tracking-wide",
                    badge.tone === "rose"
                      ? "border-rose-400/25 bg-rose-500/10 text-rose-200"
                      : "border-amber-400/25 bg-amber-500/10 text-amber-200",
                  )}
                >
                  {badge.code}
                </span>
              ))}
            </div>
            <ul className="space-y-0.5">
              {rejectedReasons.map((reason, index) => (
                <li
                  key={index}
                  className="text-[10px] leading-snug break-words text-zinc-500"
                >
                  {reason}
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <span className="text-[11px] text-zinc-500">Valid quote — not selected.</span>
        )}
      </td>
    </tr>
  );
}

export function QuoteTable({
  validator,
  plannerIntent,
}: {
  validator: ValidatorOutput;
  plannerIntent: IntentFields | null | undefined;
}) {
  const quotes = Array.isArray(validator.quotes) ? validator.quotes : [];
  const rejected = Array.isArray(validator.rejected) ? validator.rejected : [];
  const toToken = plannerIntent?.to_token ?? "";
  const selectedId = validator.selected?.quote_id;
  const rejectedMap = new Map<string, string[]>();
  for (const item of rejected) {
    if (item && typeof item.quote_id === "string") {
      rejectedMap.set(item.quote_id, Array.isArray(item.reasons) ? item.reasons : []);
    }
  }
  const selectedCount = selectedId ? 1 : 0;
  const rejectedCount = rejected.length;
  const submission = validator.submission;

  return (
    <section
      aria-labelledby="quotes-heading"
      className="overflow-hidden rounded-2xl border border-white/[0.07] bg-zinc-950/60 shadow-2xl shadow-black/30 backdrop-blur-sm"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/[0.06] px-4 py-4 sm:px-5">
        <div>
          <h2
            id="quotes-heading"
            className="text-sm font-semibold tracking-tight text-zinc-100"
          >
            Quote Comparison
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            Validator selection · highest valid output wins; every rejected quote lists its exact
            reason
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {plannerIntent?.max_slippage_bps !== undefined ? (
            <span className="rounded-md border border-white/[0.06] bg-white/[0.02] px-2 py-1 font-mono text-[10px] text-zinc-400 tabular-nums">
              slippage cap {plannerIntent.max_slippage_bps} bps
            </span>
          ) : null}
          <StatusBadge tone={validator.decision === "selected" ? "emerald" : "rose"}>
            {validator.decision === "selected" ? "SELECTED" : "REJECT ALL"}
          </StatusBadge>
          <span className="font-mono text-[10px] text-zinc-500 tabular-nums">
            {quotes.length} quotes · {selectedCount} selected · {rejectedCount} rejected
          </span>
        </div>
      </div>

      {quotes.length === 0 ? (
        <div className="px-4 py-6 sm:px-5">
          <div className="flex items-start gap-2.5 rounded-xl border border-rose-400/15 bg-rose-500/[0.04] p-3">
            <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" aria-hidden="true" />
            <div>
              <p className="text-xs font-semibold text-rose-100">No quotes returned</p>
              <p className="mt-1 text-[11px] leading-relaxed text-rose-200/70">
                {validator.explanation ||
                  "The adapter returned no quotes; the Validator failed closed and nothing was submitted."}
              </p>
            </div>
          </div>
        </div>
      ) : (
        <div className="thin-scrollbar overflow-x-auto">
          <table className="w-full min-w-[920px] border-collapse text-left">
            <caption className="sr-only">
              Validator quote comparison showing selected and rejected quotes
            </caption>
            <thead>
              <tr className="bg-white/[0.02] text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-500">
                <th scope="col" className="px-3 py-2.5">
                  Quote
                </th>
                <th scope="col" className="px-3 py-2.5">
                  Solver
                </th>
                <th scope="col" className="px-3 py-2.5">
                  Output
                </th>
                <th scope="col" className="px-3 py-2.5">
                  Fee
                </th>
                <th scope="col" className="px-3 py-2.5">
                  Slippage
                </th>
                <th scope="col" className="px-3 py-2.5">
                  Privacy
                </th>
                <th scope="col" className="px-3 py-2.5">
                  Memo (untrusted)
                </th>
                <th scope="col" className="px-3 py-2.5">
                  Verdict / rejection reasons
                </th>
              </tr>
            </thead>
            <tbody>
              {quotes.map((quote, index) => {
                const quoteId = typeof quote.quote_id === "string" ? quote.quote_id : String(index);
                const rejectedReasons = rejectedMap.get(quoteId) ?? [];
                const selected = Boolean(selectedId) && quoteId === selectedId;
                return (
                  <QuoteRow
                    key={`${quoteId}-${index}`}
                    quote={quote}
                    selected={selected}
                    rejectedReasons={selected ? [] : rejectedReasons}
                    toToken={toToken}
                  />
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="space-y-3 px-4 py-4 sm:px-5">
        {validator.explanation ? (
          <div className="flex items-start gap-2.5 rounded-xl border border-white/[0.06] bg-white/[0.015] p-3">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan-400/80" aria-hidden="true" />
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-500">
                Validator explanation
              </p>
              <p className="mt-1 text-[11px] leading-relaxed whitespace-pre-wrap break-words text-zinc-300">
                {validator.explanation}
              </p>
            </div>
          </div>
        ) : null}

        {submission ? (
          <div className="rounded-xl border border-emerald-400/15 bg-emerald-500/[0.04] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-emerald-200/80">
                Dry-run submission receipt
              </p>
              <StatusBadge
                tone="amber"
                icon={<Lock className="h-3 w-3" aria-hidden="true" />}
              >
                DRY_RUN_ONLY
              </StatusBadge>
            </div>
            <dl className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-2 text-[11px] sm:grid-cols-4">
              {(
                [
                  ["status", submission.status],
                  ["intent_id", submission.intent_id],
                  ["quote_id", submission.quote_id],
                  ["chain", submission.chain],
                  ["mode", submission.mode],
                  ["dry_run", submission.dry_run],
                  ["live", submission.live],
                ] as const
              ).map(([label, value]) => (
                <div key={label} className="min-w-0">
                  <dt className="text-[9px] uppercase tracking-[0.1em] text-zinc-500">
                    {label}
                  </dt>
                  <dd className="truncate font-mono text-[11px] text-zinc-200 tabular-nums" title={displayValue(value)}>
                    {displayValue(value)}
                  </dd>
                </div>
              ))}
            </dl>
            {typeof submission.note === "string" && submission.note ? (
              <p className="mt-2 text-[11px] text-zinc-400">{submission.note}</p>
            ) : null}
          </div>
        ) : validator.decision !== "selected" ? (
          <p className="text-[11px] text-zinc-500">
            No submission receipt was created — nothing was submitted.
          </p>
        ) : null}
      </div>
    </section>
  );
}
