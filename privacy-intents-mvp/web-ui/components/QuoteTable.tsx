"use client";

import { CheckCircle2, Info, LockKeyhole, ShieldAlert, XCircle } from "lucide-react";
import { StatusBadge } from "@/components/StatusBadge";
import { chainPairLabel, routeFromIntent } from "@/lib/chains";
import { cx } from "@/lib/cn";
import { displayValue } from "@/lib/format";
import { classifyRejectionReasons } from "@/lib/quote-reasons";
import type { IntentFields, ModeInfo, Quote, ValidatorOutput } from "@/lib/types";

function PrivacyMeter({ rating }: { rating: unknown }) {
  const numeric = typeof rating === "number" && Number.isFinite(rating) ? rating : 0;
  const clamped = Math.max(0, Math.min(5, Math.round(numeric)));
  const color =
    clamped >= 4 ? "bg-emerald-400" : clamped === 3 ? "bg-amber-400" : "bg-rose-400";
  const textColor =
    clamped >= 4 ? "text-emerald-300" : clamped === 3 ? "text-amber-300" : "text-rose-300";

  return (
    <div className="flex items-center gap-2">
      <span className={cx("mono-num font-mono text-[11px]", textColor)}>
        {displayValue(rating)}/5
      </span>
      <span className="flex items-center gap-[3px]" aria-hidden="true">
        {[1, 2, 3, 4, 5].map((step) => (
          <span
            key={step}
            className={cx("h-3 w-1 rounded-[1px]", step <= clamped ? color : "bg-white/10")}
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
  const badges = rejected ? classifyRejectionReasons(rejectedReasons) : [];
  const injectionMemo = badges.some((badge) => badge.code === "INJECTION_MEMO");
  const memo = typeof quote.memo === "string" ? quote.memo : "";

  return (
    <tr
      className={cx(
        "border-t border-white/[0.05] align-top transition-colors",
        selected && "border-l-2 border-l-emerald-400 bg-emerald-500/[0.055]",
        rejected && "border-l-2 border-l-rose-400/60 bg-rose-500/[0.02]",
        !selected && !rejected && "border-l-2 border-l-transparent",
        !selected && "hover:bg-white/[0.02]",
      )}
    >
      <td className="px-3 py-3">
        <div className="flex flex-col items-start gap-1.5">
          <span className="mono-num font-mono text-xs text-zinc-100">{quote.quote_id}</span>
          {selected ? (
            <StatusBadge
              tone="emerald"
              icon={<CheckCircle2 className="h-3 w-3" aria-hidden="true" />}
            >
              Selected
            </StatusBadge>
          ) : rejected ? (
            <StatusBadge tone="rose" icon={<XCircle className="h-3 w-3" aria-hidden="true" />}>
              Rejected
            </StatusBadge>
          ) : (
            <StatusBadge tone="zinc">Valid</StatusBadge>
          )}
        </div>
      </td>
      <td className="px-3 py-3">
        <span className="block font-mono text-[11px] text-zinc-200">{quote.solver}</span>
        {quote.route ? (
          <span className="mono-num mt-1 block max-w-[180px] truncate font-mono text-[9px] text-zinc-500" title={quote.route}>
            {quote.route}
          </span>
        ) : null}
        {quote.verification ? (
          <span
            className={cx(
              "mt-1 inline-block rounded border px-1 py-px font-mono text-[8px] tracking-wide uppercase",
              quote.verification === "mock"
                ? "border-amber-400/20 bg-amber-500/[0.07] text-amber-200/80"
                : "border-violet-400/20 bg-violet-500/[0.08] text-violet-200/80",
            )}
          >
            {quote.verification === "mock" ? "mock quote" : "dry-run read-only"}
          </span>
        ) : null}
      </td>
      <td className="px-3 py-3 whitespace-nowrap">
        <span
          className={cx(
            "mono-num font-mono text-[12px]",
            selected ? "text-emerald-100" : "text-zinc-200",
          )}
        >
          {quote.output_amount}
        </span>
        {toToken ? (
          <span className="ml-1 font-mono text-[10px] text-zinc-500">{toToken}</span>
        ) : null}
      </td>
      <td className="mono-num px-3 py-3 font-mono text-[11px] whitespace-nowrap text-zinc-300">
        {displayValue(quote.fee_bps)} bps
      </td>
      <td className="mono-num px-3 py-3 font-mono text-[11px] whitespace-nowrap text-zinc-300">
        {displayValue(quote.slippage_bps)} bps
      </td>
      <td className="px-3 py-3 whitespace-nowrap">
        <PrivacyMeter rating={quote.privacy_rating} />
      </td>
      <td className="max-w-[230px] px-3 py-3">
        {memo ? (
          <span
            className={cx(
              "block font-mono text-[10px] leading-relaxed break-words",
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
            Best valid output — selected for the dry-run receipt.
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
                <li key={index} className="text-[10px] leading-snug break-words text-zinc-500">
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

function SummaryCard({
  selected,
  quotes,
  rejected,
  toToken,
}: {
  selected: Quote | null;
  quotes: Quote[];
  rejected: ValidatorOutput["rejected"];
  toToken: string;
}) {
  const rejectedQuotes = rejected
    .map((item) => {
      const quote = quotes.find((candidate) => candidate.quote_id === item.quote_id);
      return { item, quote };
    })
    .filter((entry) => Boolean(entry.item));

  return (
    <div className="grid gap-3 lg:grid-cols-2">
      {/* Selected */}
      <div className="rounded-xl border border-emerald-400/25 bg-[linear-gradient(135deg,rgba(16,185,129,0.08),rgba(7,10,17,0.4))] p-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[10px] font-semibold tracking-[0.12em] text-emerald-300/85 uppercase">
            Selected quote
          </span>
          {selected ? (
            <StatusBadge tone="emerald" icon={<CheckCircle2 className="h-3 w-3" aria-hidden="true" />}>
              {selected.quote_id}
            </StatusBadge>
          ) : (
            <StatusBadge tone="rose">None</StatusBadge>
          )}
        </div>
        {selected ? (
          <>
            <div className="mt-2 flex flex-wrap items-end justify-between gap-2">
              <div className="min-w-0">
                <p className="mono-num truncate font-mono text-2xl leading-none font-semibold text-emerald-100">
                  {selected.output_amount}
                </p>
                <p className="mt-1 font-mono text-[11px] text-zinc-400">
                  {toToken || "output token"}
                  {selected.route ? (
                    <span className="text-zinc-600"> · {selected.route}</span>
                  ) : null}
                </p>
              </div>
              <div className="text-right">
                <p className="font-mono text-[11px] text-zinc-200">{selected.solver}</p>
                <p className="mono-num mt-0.5 font-mono text-[10px] text-zinc-500">
                  fee {selected.fee_bps} bps · slip {selected.slippage_bps} bps
                </p>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-emerald-400/10 pt-2.5">
              <span className="font-mono text-[10px] text-zinc-500">privacy</span>
              <PrivacyMeter rating={selected.privacy_rating} />
              <span className="ml-auto font-mono text-[9px] tracking-wide text-violet-300/80 uppercase">
                selected for DRY_RUN_ONLY receipt
              </span>
            </div>
          </>
        ) : (
          <p className="mt-3 text-[11px] leading-relaxed text-rose-100/75">
            No quote passed validation — the Validator failed closed and nothing was submitted.
          </p>
        )}
      </div>

      {/* Rejected */}
      <div className="rounded-xl border border-rose-400/20 bg-[linear-gradient(135deg,rgba(244,63,94,0.06),rgba(7,10,17,0.4))] p-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 font-mono text-[10px] font-semibold tracking-[0.12em] text-rose-300/85 uppercase">
            <ShieldAlert className="h-3 w-3" aria-hidden="true" />
            Rejected quotes
          </span>
          <StatusBadge tone={rejected.length ? "rose" : "zinc"}>
            {rejected.length} rejected
          </StatusBadge>
        </div>
        {rejectedQuotes.length ? (
          <ul className="mt-2.5 space-y-1.5">
            {rejectedQuotes.map(({ item, quote }) => {
              const badges = classifyRejectionReasons(
                Array.isArray(item.reasons) ? item.reasons : [],
              );
              return (
                <li
                  key={item.quote_id}
                  className="flex flex-wrap items-center gap-1.5 rounded-md border border-white/[0.06] bg-black/20 px-2 py-1.5"
                >
                  <span className="mono-num font-mono text-[11px] text-rose-100">
                    {item.quote_id}
                  </span>
                  {quote ? (
                    <span className="font-mono text-[10px] text-zinc-500">{quote.solver}</span>
                  ) : null}
                  <span className="ml-auto flex flex-wrap gap-1">
                    {badges.map((badge, index) => (
                      <span
                        key={`${badge.code}-${index}`}
                        title={badge.detail}
                        className={cx(
                          "rounded border px-1 py-px font-mono text-[9px] font-semibold tracking-wide",
                          badge.tone === "rose"
                            ? "border-rose-400/25 bg-rose-500/10 text-rose-200"
                            : "border-amber-400/25 bg-amber-500/10 text-amber-200",
                        )}
                      >
                        {badge.code}
                      </span>
                    ))}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-3 text-[11px] leading-relaxed text-zinc-400">
            No quotes rejected — every returned quote passed validation.
          </p>
        )}
      </div>
    </div>
  );
}

export function QuoteTable({
  validator,
  plannerIntent,
  mode,
}: {
  validator: ValidatorOutput;
  plannerIntent: IntentFields | null | undefined;
  mode?: ModeInfo | null;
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
  const route = validator.selected?.route || routeFromIntent(plannerIntent) || "";
  const chainPair =
    chainPairLabel(plannerIntent?.from_chain, plannerIntent?.to_chain) ||
    chainPairLabel(validator.selected?.from_chain, validator.selected?.to_chain);
  const modeAdapter = mode?.adapter_mode ?? mode?.adapter;
  const verification =
    validator.selected?.verification ??
    quotes[0]?.verification ??
    (modeAdapter === "agent_api_dry_run" ? "dry_run_read_only" : "mock");
  const isReadOnlyLive =
    verification === "dry_run_read_only" ||
    modeAdapter === "agent_api_dry_run" ||
    Boolean(modeAdapter?.startsWith("agent_api")) ||
    mode?.live_read_only === true ||
    mode?.mode_label === "LIVE READ-ONLY";
  const adapterMode = modeAdapter ?? (isReadOnlyLive ? "agent_api_dry_run" : "mock");
  const executionMode = mode?.execution_mode ?? mode?.execution ?? "dry_run_only";

  return (
    <section
      aria-labelledby="quotes-heading"
      className="console-panel animate-fade-up overflow-hidden rounded-xl"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/[0.06] px-4 py-4 sm:px-5">
        <div>
          <p className="font-mono text-[9px] tracking-[0.16em] text-violet-300/70 uppercase">
            Quote validation · selected vs rejected
          </p>
          <h2
            id="quotes-heading"
            className="mt-0.5 text-sm font-semibold tracking-tight text-zinc-100"
          >
            Quote Comparison
          </h2>
          <p className="mt-0.5 text-[11px] text-zinc-500">
            Highest valid output wins · every rejected quote lists its exact reason
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {route ? (
            <span
              className="route-chip mono-num max-w-full truncate rounded-md px-2 py-1 font-mono text-[10px] text-zinc-300"
              title={route}
            >
              {route}
            </span>
          ) : null}
          {chainPair ? (
            <span className="rounded-md border border-amber-400/20 bg-amber-400/[0.06] px-2 py-1 font-mono text-[10px] text-amber-200/90">
              {chainPair}
            </span>
          ) : null}
          <StatusBadge
            tone={isReadOnlyLive ? "violet" : "amber"}
            title={
              isReadOnlyLive
                ? "Read-only dry quotes from the Agent API (no execution)"
                : "Deterministic offline mock quotes — prices are placeholders, not live market data"
            }
          >
            {isReadOnlyLive ? "LIVE READ-ONLY QUOTES" : "MOCK QUOTES"}
          </StatusBadge>
          {plannerIntent?.max_slippage_bps !== undefined ? (
            <span className="mono-num route-chip rounded-md px-2 py-1 font-mono text-[10px] text-zinc-400">
              slip cap {plannerIntent.max_slippage_bps} bps
            </span>
          ) : null}
          <StatusBadge tone={validator.decision === "selected" ? "emerald" : "rose"}>
            {validator.decision === "selected" ? "SELECTED" : "REJECT ALL"}
          </StatusBadge>
          <span className="mono-num font-mono text-[10px] text-zinc-500">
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
        <>
          <div className="px-4 py-4 sm:px-5">
            <SummaryCard
              selected={validator.selected}
              quotes={quotes}
              rejected={rejected}
              toToken={toToken}
            />
          </div>
          <div className="thin-scrollbar overflow-x-auto border-t border-white/[0.05]">
            <table className="w-full min-w-[980px] border-collapse text-left">
              <caption className="sr-only">
                Validator quote comparison showing selected and rejected quotes
              </caption>
              <thead>
                <tr className="bg-white/[0.02] font-mono text-[9px] font-semibold tracking-[0.12em] text-zinc-500 uppercase">
                  <th scope="col" className="px-3 py-2.5">
                    Quote
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    Solver / route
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
                  const quoteId =
                    typeof quote.quote_id === "string" ? quote.quote_id : String(index);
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
        </>
      )}

      <div className="space-y-3 border-t border-white/[0.05] px-4 py-4 sm:px-5">
        {validator.explanation ? (
          <div className="flex items-start gap-2.5 rounded-lg border border-white/[0.06] bg-white/[0.015] p-3">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan-300/80" aria-hidden="true" />
            <div className="min-w-0">
              <p className="font-mono text-[10px] font-semibold tracking-[0.12em] text-zinc-500 uppercase">
                Validator explanation
              </p>
              <p className="mt-1 text-[11px] leading-relaxed break-words whitespace-pre-wrap text-zinc-300">
                {validator.explanation}
              </p>
            </div>
          </div>
        ) : null}

        {submission ? (
          <div className="dry-run-banner relative overflow-hidden rounded-xl p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-md border border-violet-400/30 bg-violet-500/15">
                  <LockKeyhole className="h-3.5 w-3.5 text-violet-200" aria-hidden="true" />
                </span>
                <div>
                  <p className="font-mono text-[10px] font-semibold tracking-[0.14em] text-violet-100 uppercase">
                    DRY_RUN_ONLY receipt
                  </p>
                  <p className="text-[10px] text-zinc-400">
                    No live swap was submitted, no wallet signature was requested, no funds moved.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <StatusBadge tone="violet" icon={<LockKeyhole className="h-3 w-3" aria-hidden="true" />}>
                  DRY_RUN_ONLY
                </StatusBadge>
                <StatusBadge tone={isReadOnlyLive ? "violet" : "amber"}>
                  {isReadOnlyLive ? "READ-ONLY DRY QUOTE" : "MOCK SIMULATION"}
                </StatusBadge>
              </div>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2.5 font-mono text-[11px] sm:grid-cols-3 xl:grid-cols-4">
              {(
                [
                  ["status", submission.status],
                  ["intent_id", submission.intent_id],
                  ["quote_id", submission.quote_id],
                  ["chain marker", submission.chain],
                  ["from_chain", submission.from_chain],
                  ["to_chain", submission.to_chain],
                  ["route", submission.route],
                  ["verification", submission.verification ?? verification],
                  ["mode", submission.mode ?? adapterMode],
                  ["execution_mode", executionMode],
                  ["dry_run", submission.dry_run],
                  ["live", submission.live],
                ] as const
              ).map(([label, value]) => (
                <div key={label} className="min-w-0">
                  <dt className="text-[9px] tracking-[0.1em] text-zinc-500 uppercase">{label}</dt>
                  <dd
                    className="mono-num truncate text-[11px] text-zinc-200"
                    title={displayValue(value)}
                  >
                    {displayValue(value)}
                  </dd>
                </div>
              ))}
            </dl>
            {typeof submission.note === "string" && submission.note ? (
              <p className="mt-2.5 border-t border-violet-400/10 pt-2 text-[11px] text-zinc-400">
                {submission.note}
              </p>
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
