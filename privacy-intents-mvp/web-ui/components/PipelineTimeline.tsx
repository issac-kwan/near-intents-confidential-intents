"use client";

import type { ReactNode } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Gauge,
  Info,
  Shield,
  ShieldCheck,
  Terminal,
  Wrench,
  XCircle,
} from "lucide-react";
import { JsonDrawer } from "@/components/JsonDrawer";
import { StatusBadge, type Tone } from "@/components/StatusBadge";
import { chainShort, routeFromIntent } from "@/lib/chains";
import { cx } from "@/lib/cn";
import { clampScore, formatMs } from "@/lib/format";
import {
  getFirewallStep,
  getPlannerStep,
  getUserStep,
  getValidatorStep,
} from "@/lib/steps";
import { effectiveFinalStatus, finalStatusMeta } from "@/lib/status";
import type { FirewallOutput, IntentFields, RunPayload, UserOutput } from "@/lib/types";

interface StageMeta {
  label: string;
  tone: Tone;
}

function Connector() {
  return (
    <span
      aria-hidden="true"
      className="absolute top-[34px] left-full z-20 hidden h-4 w-4 items-center justify-center rounded-full border border-white/15 bg-[#05070c] text-cyan-300 shadow-[0_0_12px_rgba(34,211,238,0.25)] lg:flex"
    >
      <ArrowRight className="h-2.5 w-2.5" />
    </span>
  );
}

function StageHeader({
  number,
  title,
  subtitle,
  icon,
  status,
  latency,
  maxLatency,
}: {
  number: string;
  title: string;
  subtitle: string;
  icon: ReactNode;
  status: StageMeta;
  latency: unknown;
  maxLatency: number;
}) {
  const numericLatency = typeof latency === "number" && Number.isFinite(latency) ? latency : null;
  const width =
    numericLatency === null
      ? 0
      : Math.max(8, Math.min(100, Math.round((numericLatency / maxLatency) * 100)));

  return (
    <>
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="mono-num flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-white/[0.1] bg-black/30 text-[10px] tracking-wide text-zinc-400">
            {number}
          </span>
          <div className="min-w-0">
            <h3 className="flex items-center gap-1.5 text-[13px] font-semibold text-zinc-100">
              <span className="text-cyan-300/80">{icon}</span>
              {title}
            </h3>
            <p className="truncate font-mono text-[10px] text-zinc-500">{subtitle}</p>
          </div>
        </div>
        <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
      </div>
      <div className="mt-3">
        <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-500">
          <span className="inline-flex items-center gap-1.5 font-mono tracking-[0.1em] uppercase">
            <Clock className="h-3 w-3" aria-hidden="true" />
            latency
          </span>
          <span className="mono-num text-zinc-300">{formatMs(latency)}</span>
        </div>
        <div className="latency-track mt-1.5" aria-hidden="true">
          <div className="latency-fill" style={{ width: `${width}%` }} />
        </div>
      </div>
    </>
  );
}

function RiskMeter({ score, decision }: { score: unknown; decision: string }) {
  const value = clampScore(score);
  const isAllow = decision === "ALLOW";
  const isWarn = decision === "WARN";
  const gradient = isAllow
    ? "from-emerald-500/80 to-emerald-300"
    : isWarn
      ? "from-amber-500/80 to-amber-300"
      : "from-rose-500/80 to-rose-300";
  const valueClass = isAllow ? "text-emerald-300" : isWarn ? "text-amber-300" : "text-rose-300";
  const ringClass = isAllow
    ? "border-emerald-400/20 bg-emerald-500/[0.04]"
    : isWarn
      ? "border-amber-400/20 bg-amber-500/[0.04]"
      : "border-rose-400/20 bg-rose-500/[0.04]";

  return (
    <div className={cx("mt-3 rounded-lg border p-3", ringClass)}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="flex items-center gap-1.5 font-mono text-[10px] font-medium tracking-[0.12em] text-zinc-500 uppercase">
          <Gauge className="h-3 w-3" aria-hidden="true" />
          Firewall risk
        </span>
        <span className={cx("mono-num text-2xl leading-none font-semibold", valueClass)}>
          {value}
          <span className="ml-0.5 text-[10px] font-normal text-zinc-500">/100</span>
        </span>
      </div>
      <div
        className="relative mt-3 h-2.5 overflow-hidden rounded-full bg-black/40 ring-1 ring-white/[0.06] ring-inset"
        role="meter"
        aria-label="Firewall risk score"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value}
        aria-valuetext={`${value} out of 100`}
      >
        <div
          className={cx("h-full rounded-full bg-gradient-to-r transition-[width] duration-500", gradient)}
          style={{ width: `${value === 0 ? 0 : Math.max(4, value)}%` }}
        />
      </div>
      <div className="mono-num mt-1.5 flex justify-between text-[9px] text-zinc-600">
        <span>0</span>
        <span>25</span>
        <span>50</span>
        <span>75</span>
        <span>100</span>
      </div>
    </div>
  );
}

function FirewallBody({ output }: { output: FirewallOutput }) {
  const decision = output.decision;
  const flags = Array.isArray(output.flags) ? output.flags : [];
  const reasons = Array.isArray(output.reasons) ? output.reasons : [];
  const checks = output.checks ?? {};
  const flagTone =
    decision === "BLOCK"
      ? "border-rose-400/25 bg-rose-500/10 text-rose-200"
      : "border-amber-400/25 bg-amber-500/10 text-amber-200";

  return (
    <>
      <RiskMeter score={output.risk_score} decision={decision} />
      {flags.length > 0 ? (
        <div className="mt-3">
          <p className="font-mono text-[10px] font-medium tracking-[0.12em] text-zinc-500 uppercase">
            Rules triggered
          </p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {flags.map((flag) => (
              <span
                key={flag}
                className={cx("mono-num rounded-md border px-1.5 py-0.5 text-[10px]", flagTone)}
              >
                {flag}
                {typeof checks[flag] === "number" ? (
                  <span className="ml-1 opacity-60">+{checks[flag]}</span>
                ) : null}
              </span>
            ))}
          </div>
        </div>
      ) : null}
      {reasons.length > 0 ? (
        <ul className="mt-3 space-y-1.5">
          {reasons.map((reason, index) => (
            <li key={index} className="flex gap-2 text-[11px] leading-relaxed text-zinc-300">
              <span
                aria-hidden="true"
                className={cx(
                  "mt-1.5 h-1 w-1 shrink-0 rounded-full",
                  decision === "BLOCK" ? "bg-rose-400" : "bg-amber-400",
                )}
              />
              <span className="min-w-0 break-words">{reason}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 flex items-center gap-1.5 text-[11px] text-emerald-300/85">
          <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
          No firewall rules triggered — clean intent.
        </p>
      )}
      {output.suggested_fix ? (
        <div className="mt-3 rounded-lg border border-amber-400/20 bg-amber-500/[0.06] p-2.5">
          <p className="flex items-center gap-1.5 font-mono text-[10px] font-semibold tracking-[0.1em] text-amber-200 uppercase">
            <Wrench className="h-3 w-3" aria-hidden="true" />
            Suggested fix
          </p>
          <p className="mt-1 text-[11px] leading-relaxed break-words text-amber-100/85">
            {output.suggested_fix}
          </p>
        </div>
      ) : null}
    </>
  );
}

function TokenBox({
  label,
  token,
  chain,
  tone,
}: {
  label: string;
  token: string;
  chain?: string;
  tone: "from" | "to";
}) {
  const short = chainShort(chain);
  return (
    <div
      className={cx(
        "min-w-0 flex-1 rounded-lg border bg-black/25 px-2.5 py-2",
        tone === "from" ? "border-cyan-400/15" : "border-violet-400/15",
      )}
    >
      <div className="font-mono text-[9px] tracking-[0.12em] text-zinc-600 uppercase">{label}</div>
      <div className="mono-num mt-0.5 truncate text-sm font-semibold text-zinc-100">{token}</div>
      <div className="mt-1">
        {short ? (
          <span
            className={cx(
              "rounded border px-1.5 py-0.5 font-mono text-[9px]",
              tone === "from"
                ? "border-cyan-400/20 bg-cyan-500/[0.08] text-cyan-200/90"
                : "border-violet-400/20 bg-violet-500/[0.08] text-violet-200/90",
            )}
          >
            {short}
          </span>
        ) : (
          <span className="font-mono text-[9px] text-zinc-600">chain —</span>
        )}
      </div>
    </div>
  );
}

function IntentSummary({ intent }: { intent: IntentFields }) {
  const route = routeFromIntent(intent);
  return (
    <div className="mt-3 space-y-2.5">
      <div className="rounded-lg border border-white/[0.07] bg-white/[0.015] p-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[9px] tracking-[0.12em] text-zinc-500 uppercase">
            Intent route
          </span>
          <span className="mono-num text-[10px] text-zinc-400">{intent.amount}</span>
        </div>
        <div className="mt-2 flex items-center gap-1.5">
          <TokenBox label="From" token={intent.from_token} chain={intent.from_chain} tone="from" />
          <ArrowRight className="h-3.5 w-3.5 shrink-0 text-zinc-600" aria-hidden="true" />
          <TokenBox label="To" token={intent.to_token} chain={intent.to_chain} tone="to" />
        </div>
        <p className="mono-num mt-2 truncate font-mono text-[10px] text-zinc-500" title={route}>
          {route || `${intent.from_token} → ${intent.to_token}`}
        </p>
      </div>
      <dl className="grid grid-cols-3 gap-1.5 text-[10px]">
        <div className="rounded-md border border-white/[0.06] bg-white/[0.015] p-2">
          <dt className="font-mono text-[9px] tracking-[0.08em] text-zinc-600 uppercase">
            Privacy
          </dt>
          <dd className="mt-0.5 truncate font-mono text-[10px] text-zinc-200">
            {intent.privacy_level}
          </dd>
        </div>
        <div className="rounded-md border border-white/[0.06] bg-white/[0.015] p-2">
          <dt className="font-mono text-[9px] tracking-[0.08em] text-zinc-600 uppercase">
            Slippage
          </dt>
          <dd className="mono-num mt-0.5 font-mono text-[10px] text-zinc-200">
            {intent.max_slippage_bps} bps
          </dd>
        </div>
        <div className="rounded-md border border-white/[0.06] bg-white/[0.015] p-2">
          <dt className="font-mono text-[9px] tracking-[0.08em] text-zinc-600 uppercase">
            Deadline
          </dt>
          <dd className="mono-num mt-0.5 font-mono text-[10px] text-zinc-200">
            {intent.deadline_sec}s
          </dd>
        </div>
      </dl>
      {intent.notes ? (
        <div className="rounded-lg border border-amber-400/15 bg-amber-500/[0.04] p-2.5">
          <p className="font-mono text-[9px] tracking-[0.1em] text-amber-200/70 uppercase">
            Notes · quarantined as data
          </p>
          <p className="mt-1 font-mono text-[10px] leading-relaxed break-words text-zinc-300">
            {intent.notes}
          </p>
        </div>
      ) : null}
    </div>
  );
}

function ResolutionNote({ user }: { user: UserOutput }) {
  const cancelled = user.confirmed === false;
  const sanitized = user.confirmed === true && Boolean(user.sanitized);
  const label = cancelled
    ? "Review cancelled"
    : sanitized
      ? "Sanitized intent approved"
      : "Original intent approved";
  const tone: Tone = cancelled ? "rose" : "emerald";
  const detail = cancelled
    ? "The human reviewer cancelled at the WARN gate — no quote was fetched and nothing was submitted."
    : sanitized
      ? "The human reviewer approved the auto-sanitized intent. The pipeline re-ran with the safe version."
      : "The human reviewer approved the original intent.";

  return (
    <div className="console-panel mt-4 flex flex-col gap-2 rounded-xl px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-start gap-2.5">
        {cancelled ? (
          <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" aria-hidden="true" />
        ) : (
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" aria-hidden="true" />
        )}
        <div>
          <p className="text-xs font-semibold text-zinc-100">{label}</p>
          <p className="mt-0.5 text-[11px] text-zinc-400">{detail}</p>
          {user.note ? <p className="mt-0.5 text-[11px] text-zinc-500">{user.note}</p> : null}
        </div>
      </div>
      <StatusBadge tone={tone}>
        {cancelled ? "Confirmed: false" : "Confirmed: true"}
      </StatusBadge>
    </div>
  );
}

function QuoteVerificationBadge({ verification }: { verification?: string }) {
  if (verification === "dry_run_read_only") {
    return (
      <StatusBadge tone="violet" title="Read-only dry quote from the Agent API — no execution">
        Live read-only
      </StatusBadge>
    );
  }
  return (
    <StatusBadge tone="amber" title="Deterministic offline mock quote — not live market data">
      Mock quote
    </StatusBadge>
  );
}

export function PipelineTimeline({ result }: { result: RunPayload | null }) {
  const planner = result ? getPlannerStep(result.steps) : undefined;
  const firewall = result ? getFirewallStep(result.steps) : undefined;
  const validator = result ? getValidatorStep(result.steps) : undefined;
  const user = result ? getUserStep(result.steps) : undefined;
  const plannerIntent = planner?.output?.intent ?? null;

  const plannerStatus: StageMeta = planner
    ? planner.output?.status === "ok"
      ? { label: "PARSED", tone: "emerald" }
      : planner.output?.status === "needs_input"
        ? { label: "NEEDS INPUT", tone: "amber" }
        : { label: "UNKNOWN", tone: "amber" }
    : result
      ? { label: "NOT RUN", tone: "zinc" }
      : { label: "WAITING", tone: "zinc" };

  const firewallDecision = firewall?.output?.decision;
  const firewallStatus: StageMeta = firewall
    ? firewallDecision === "ALLOW"
      ? { label: "ALLOW", tone: "emerald" }
      : firewallDecision === "WARN"
        ? { label: "WARN", tone: "amber" }
        : firewallDecision === "BLOCK"
          ? { label: "BLOCK", tone: "rose" }
          : { label: "UNKNOWN", tone: "amber" }
    : result
      ? { label: "NOT RUN", tone: "zinc" }
      : { label: "WAITING", tone: "zinc" };

  const validatorDecision = validator?.output?.decision;
  let validatorStatus: StageMeta;
  if (validator) {
    validatorStatus =
      validatorDecision === "selected"
        ? { label: "SELECTED", tone: "emerald" }
        : validatorDecision === "reject_all"
          ? { label: "REJECTED", tone: "rose" }
          : { label: "UNKNOWN", tone: "amber" };
  } else if (!result) {
    validatorStatus = { label: "WAITING", tone: "zinc" };
  } else if (result.pending_warn) {
    validatorStatus = { label: "AWAITING APPROVAL", tone: "amber" };
  } else if (user?.output?.confirmed === false) {
    validatorStatus = { label: "CANCELLED", tone: "rose" };
  } else if (result.final_status === "blocked_by_firewall") {
    validatorStatus = { label: "NOT REACHED", tone: "zinc" };
  } else if (result.final_status === "needs_input") {
    validatorStatus = { label: "NOT REACHED", tone: "zinc" };
  } else {
    validatorStatus = { label: "NOT RUN", tone: "zinc" };
  }

  const finalMeta = result ? finalStatusMeta(effectiveFinalStatus(result)) : null;
  const maxLatency = Math.max(
    result?.timings_ms?.planner ?? 0,
    result?.timings_ms?.firewall ?? 0,
    result?.timings_ms?.validator ?? 0,
    0.01,
  );

  let validatorMessage: string | null = null;
  if (!validator && result) {
    if (result.pending_warn) {
      validatorMessage = "Waiting for human approval or cancellation before any quote is fetched.";
    } else if (user?.output?.confirmed === false) {
      validatorMessage =
        "Reviewer cancelled the WARN — no quote was fetched and nothing was submitted.";
    } else if (result.final_status === "blocked_by_firewall") {
      validatorMessage = "Skipped — the Firewall blocked this intent before any quote fetch.";
    } else if (result.final_status === "needs_input") {
      validatorMessage = "Skipped — the Planner needs more information.";
    } else {
      validatorMessage = "Validator was not run for this request.";
    }
  }

  const selected = validator?.output?.selected ?? null;
  const routeText =
    selected?.route || routeFromIntent(plannerIntent) || "route not resolved";

  return (
    <section aria-labelledby="pipeline-heading">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="font-mono text-[9px] tracking-[0.16em] text-cyan-400/70 uppercase">
            Agent pipeline · 3 isolated stages
          </p>
          <h2
            id="pipeline-heading"
            className="mt-0.5 flex items-center gap-2 text-sm font-semibold tracking-tight text-zinc-100"
          >
            <Activity className="h-4 w-4 text-cyan-300" aria-hidden="true" />
            Planner <span className="text-zinc-600">→</span> Firewall{" "}
            <span className="text-zinc-600">→</span> Validator
          </h2>
        </div>
        {result && finalMeta ? (
          <div className="flex items-center gap-2 font-mono text-[10px] text-zinc-500">
            <span className="tracking-[0.12em] uppercase">final_status</span>
            <StatusBadge tone={finalMeta.tone}>{finalMeta.label}</StatusBadge>
          </div>
        ) : null}
      </div>

      <div className="relative">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-[42px] right-[4%] left-[4%] hidden h-px bg-gradient-to-r from-cyan-400/25 via-emerald-400/20 to-violet-400/30 lg:block"
        />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {/* Stage 1 — Planner */}
          <article className="console-panel console-panel-hover relative z-10 rounded-xl p-4">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-4 top-0 h-px bg-gradient-to-r from-transparent via-cyan-400/60 to-transparent"
            />
            <Connector />
            <StageHeader
              number="01"
              title="Planner"
              subtitle="Intent extraction · chain + notes quarantine"
              icon={<Terminal className="h-3.5 w-3.5" />}
              status={plannerStatus}
              latency={result?.timings_ms?.planner}
              maxLatency={maxLatency}
            />
            {!result ? (
              <p className="mt-4 text-[11px] leading-relaxed text-zinc-500">
                Waiting for a request. The Planner turns natural language or raw JSON into a strict,
                validated Intent with canonical chain ids (<span className="font-mono">bsc</span>,{" "}
                <span className="font-mono">base</span>, <span className="font-mono">near</span>, …).
              </p>
            ) : planner ? (
              <div className="animate-fade-up">
                {planner.output?.intent ? <IntentSummary intent={planner.output.intent} /> : null}
                {planner.output?.status !== "ok" ? (
                  <div className="mt-3 rounded-lg border border-amber-400/20 bg-amber-500/[0.06] p-2.5 text-[11px] leading-relaxed text-amber-100/85">
                    <p className="font-semibold text-amber-200">Additional input required</p>
                    {planner.output?.missing?.length ? (
                      <p className="mt-1 font-mono text-[10px] text-amber-200/80">
                        missing: {planner.output.missing.join(", ")}
                      </p>
                    ) : null}
                    {planner.output?.questions?.length ? (
                      <ul className="mt-1.5 space-y-1">
                        {planner.output.questions.map((question, index) => (
                          <li key={index}>{question}</li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
                {planner.output?.warnings?.length ? (
                  <div className="mt-3 rounded-lg border border-amber-400/20 bg-amber-500/[0.06] p-2.5">
                    <p className="flex items-center gap-1.5 font-mono text-[10px] font-semibold tracking-[0.1em] text-amber-200 uppercase">
                      <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                      Planner warnings
                    </p>
                    <ul className="mt-1 space-y-1 text-[11px] leading-relaxed text-amber-100/80">
                      {planner.output.warnings.map((warning, index) => (
                        <li key={index}>{warning}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                <JsonDrawer value={planner.output} label="Inspect planner JSON" />
              </div>
            ) : (
              <p className="mt-4 text-[11px] text-zinc-500">
                Planner step was not returned by the backend.
              </p>
            )}
          </article>

          {/* Stage 2 — Firewall */}
          <article className="console-panel console-panel-hover relative z-10 rounded-xl p-4">
            <div
              aria-hidden="true"
              className={cx(
                "pointer-events-none absolute inset-x-4 top-0 h-px bg-gradient-to-r from-transparent to-transparent",
                firewallDecision === "ALLOW"
                  ? "via-emerald-400/60"
                  : firewallDecision === "WARN"
                    ? "via-amber-400/60"
                    : firewallDecision === "BLOCK"
                      ? "via-rose-400/60"
                      : "via-zinc-500/40",
              )}
            />
            {result ? <Connector /> : null}
            <StageHeader
              number="02"
              title="Firewall"
              subtitle="Risk review · privacy, injection, limits"
              icon={<Shield className="h-3.5 w-3.5" />}
              status={firewallStatus}
              latency={result?.timings_ms?.firewall}
              maxLatency={maxLatency}
            />
            {!result ? (
              <p className="mt-4 text-[11px] leading-relaxed text-zinc-500">
                Waiting for a parsed intent. The Firewall scores privacy leakage, injections,
                slippage, limits and unsupported chains before any quote is fetched.
              </p>
            ) : firewall ? (
              <div className="animate-fade-up">
                <FirewallBody output={firewall.output} />
                <JsonDrawer value={firewall.output} label="Inspect firewall JSON" />
              </div>
            ) : (
              <p className="mt-4 text-[11px] text-zinc-500">
                Firewall did not run because the Planner did not produce a valid intent.
              </p>
            )}
          </article>

          {/* Stage 3 — Validator */}
          <article className="console-panel console-panel-hover relative z-10 rounded-xl p-4">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-4 top-0 h-px bg-gradient-to-r from-transparent via-violet-400/60 to-transparent"
            />
            <StageHeader
              number="03"
              title="Validator"
              subtitle="Quote comparison · dry-run selection"
              icon={<CheckCircle2 className="h-3.5 w-3.5" />}
              status={validatorStatus}
              latency={result?.timings_ms?.validator}
              maxLatency={maxLatency}
            />
            {!result ? (
              <p className="mt-4 text-[11px] leading-relaxed text-zinc-500">
                Waiting for Firewall ALLOW (or human approval of a WARN). The Validator rejects bad
                quotes and produces a <span className="font-mono text-violet-300">DRY_RUN_ONLY</span>{" "}
                receipt only.
              </p>
            ) : validator ? (
              <div className="animate-fade-up">
                {validator.output?.decision === "selected" && selected ? (
                  <div className="mt-3 rounded-lg border border-emerald-400/20 bg-emerald-500/[0.05] p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-[10px] tracking-[0.12em] text-emerald-300/80 uppercase">
                        Selected quote
                      </span>
                      <div className="flex items-center gap-1.5">
                        <QuoteVerificationBadge verification={selected.verification} />
                        <span className="mono-num font-mono text-[11px] text-emerald-200">
                          {selected.quote_id}
                        </span>
                      </div>
                    </div>
                    <p className="mt-1.5 font-mono text-xs text-zinc-100">{selected.solver}</p>
                    <p className="mono-num mt-1 truncate font-mono text-[10px] text-zinc-500" title={routeText}>
                      {routeText}
                    </p>
                    <div className="mt-2 grid grid-cols-3 gap-2">
                      <div>
                        <span className="block font-mono text-[9px] tracking-wider text-zinc-500 uppercase">
                          Output
                        </span>
                        <span className="mono-num block truncate font-mono text-[11px] text-zinc-100">
                          {selected.output_amount}
                        </span>
                      </div>
                      <div>
                        <span className="block font-mono text-[9px] tracking-wider text-zinc-500 uppercase">
                          Privacy
                        </span>
                        <span className="mono-num block font-mono text-[11px] text-zinc-100">
                          {selected.privacy_rating}/5
                        </span>
                      </div>
                      <div>
                        <span className="block font-mono text-[9px] tracking-wider text-zinc-500 uppercase">
                          Fee
                        </span>
                        <span className="mono-num block font-mono text-[11px] text-zinc-100">
                          {selected.fee_bps} bps
                        </span>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="mt-3 rounded-lg border border-rose-400/20 bg-rose-500/[0.06] p-3">
                    <p className="flex items-center gap-1.5 text-xs font-semibold text-rose-200">
                      <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                      No quote passed validation
                    </p>
                    <p className="mt-1 text-[11px] leading-relaxed text-rose-200/70">
                      Nothing was submitted — every returned quote was rejected.
                    </p>
                  </div>
                )}
                <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10px] text-zinc-500">
                  <span>{validator.output?.quotes?.length ?? 0} quotes evaluated</span>
                  <span className="text-zinc-700">·</span>
                  <span>{validator.output?.rejected?.length ?? 0} rejected</span>
                  <span className="text-zinc-700">·</span>
                  <span className="text-violet-300/80">DRY_RUN_ONLY</span>
                </div>
                <JsonDrawer value={validator.output} label="Inspect validator JSON" />
              </div>
            ) : (
              <div className="mt-3 flex items-start gap-2 rounded-lg border border-white/[0.07] bg-white/[0.02] p-3">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" aria-hidden="true" />
                <p className="text-[11px] leading-relaxed text-zinc-400">{validatorMessage}</p>
              </div>
            )}
          </article>
        </div>
      </div>

      {/* The backend emits a placeholder user step ({confirmed: false}) while
          the WARN is still pending; that is not a cancellation. */}
      {result && user && !result.pending_warn ? <ResolutionNote user={user.output} /> : null}
    </section>
  );
}
