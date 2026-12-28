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
      className="absolute top-9 -right-[20px] z-10 hidden h-4 w-4 items-center justify-center rounded-full border border-white/10 bg-[#0a0e17] text-zinc-500 lg:flex"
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
}: {
  number: string;
  title: string;
  subtitle: string;
  icon: ReactNode;
  status: StageMeta;
  latency: unknown;
}) {
  return (
    <>
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.03] font-mono text-[10px] text-zinc-400">
            {number}
          </span>
          <div className="min-w-0">
            <h3 className="flex items-center gap-1.5 text-[13px] font-semibold text-zinc-100">
              <span className="text-cyan-400/80">{icon}</span>
              {title}
            </h3>
            <p className="truncate text-[11px] text-zinc-500">{subtitle}</p>
          </div>
        </div>
        <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
      </div>
      <div className="mt-3 flex items-center gap-1.5 text-[10px] uppercase tracking-[0.12em] text-zinc-500">
        <Clock className="h-3 w-3" aria-hidden="true" />
        latency
        <span className="font-mono tracking-normal text-zinc-300 tabular-nums">
          {formatMs(latency)}
        </span>
      </div>
    </>
  );
}

function RiskMeter({ score, decision }: { score: unknown; decision: string }) {
  const value = clampScore(score);
  const gradient =
    decision === "ALLOW"
      ? "from-emerald-500/70 to-emerald-300"
      : decision === "WARN"
        ? "from-amber-500/70 to-amber-300"
        : "from-rose-500/70 to-rose-300";
  const valueClass =
    decision === "ALLOW"
      ? "text-emerald-300"
      : decision === "WARN"
        ? "text-amber-300"
        : "text-rose-300";

  return (
    <div className="mt-3 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3">
      <div className="flex items-baseline justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-[0.12em] text-zinc-500">
          <Gauge className="h-3 w-3" aria-hidden="true" />
          Firewall risk
        </span>
        <span className={cx("font-mono text-lg leading-none tabular-nums", valueClass)}>
          {value}
          <span className="text-[10px] text-zinc-500">/100</span>
        </span>
      </div>
      <div
        className="relative mt-2.5 h-2 overflow-hidden rounded-full bg-white/[0.06]"
        role="meter"
        aria-label="Firewall risk score"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value}
        aria-valuetext={`${value} out of 100`}
      >
        <div
          className={cx(
            "h-full rounded-full bg-gradient-to-r transition-[width] duration-500",
            gradient,
          )}
          style={{ width: `${value}%` }}
        />
      </div>
      <div className="mt-1 flex justify-between font-mono text-[9px] text-zinc-600 tabular-nums">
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
  const flagTone =
    decision === "BLOCK"
      ? "border-rose-400/20 bg-rose-500/10 text-rose-200"
      : "border-amber-400/20 bg-amber-500/10 text-amber-200";

  return (
    <>
      <RiskMeter score={output.risk_score} decision={decision} />
      {flags.length > 0 ? (
        <div className="mt-3">
          <p className="text-[10px] font-medium uppercase tracking-[0.12em] text-zinc-500">
            Rules triggered
          </p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {flags.map((flag) => (
              <span
                key={flag}
                className={cx(
                  "rounded-md border px-1.5 py-0.5 font-mono text-[10px]",
                  flagTone,
                )}
              >
                {flag}
              </span>
            ))}
          </div>
        </div>
      ) : null}
      {reasons.length > 0 ? (
        <ul className="mt-2.5 space-y-1.5">
          {reasons.map((reason, index) => (
            <li
              key={index}
              className="flex gap-2 text-[11px] leading-relaxed text-zinc-300"
            >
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
        <p className="mt-3 flex items-center gap-1.5 text-[11px] text-emerald-300/80">
          <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
          No firewall rules triggered — clean intent.
        </p>
      )}
      {output.suggested_fix ? (
        <div className="mt-3 rounded-lg border border-amber-400/20 bg-amber-500/[0.06] p-2.5">
          <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-amber-200">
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

function IntentSummary({ intent }: { intent: IntentFields }) {
  return (
    <dl className="mt-3 grid grid-cols-2 gap-2 text-[11px]">
      <div className="col-span-2 rounded-lg border border-white/[0.06] bg-white/[0.02] p-2.5">
        <dt className="text-[10px] uppercase tracking-[0.12em] text-zinc-500">Pair</dt>
        <dd className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1 font-mono text-zinc-100">
          <span className="text-sm">
            {intent.from_token} <span className="text-zinc-500">→</span> {intent.to_token}
          </span>
          <span className="text-xs text-cyan-300 tabular-nums">{intent.amount}</span>
        </dd>
      </div>
      <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] p-2.5">
        <dt className="text-[10px] uppercase tracking-[0.12em] text-zinc-500">
          Privacy level
        </dt>
        <dd className="mt-0.5 font-mono text-[11px] text-zinc-200">
          {intent.privacy_level}
        </dd>
      </div>
      <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] p-2.5">
        <dt className="text-[10px] uppercase tracking-[0.12em] text-zinc-500">
          Max slippage
        </dt>
        <dd className="mt-0.5 font-mono text-[11px] text-zinc-200 tabular-nums">
          {intent.max_slippage_bps} bps
        </dd>
      </div>
      <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] p-2.5">
        <dt className="text-[10px] uppercase tracking-[0.12em] text-zinc-500">
          Deadline
        </dt>
        <dd className="mt-0.5 font-mono text-[11px] text-zinc-200 tabular-nums">
          {intent.deadline_sec}s
        </dd>
      </div>
      {intent.notes ? (
        <div className="col-span-2 rounded-lg border border-white/[0.06] bg-white/[0.02] p-2.5">
          <dt className="text-[10px] uppercase tracking-[0.12em] text-zinc-500">
            Notes (quarantined)
          </dt>
          <dd className="mt-1 font-mono text-[11px] leading-relaxed break-words text-zinc-300">
            {intent.notes}
          </dd>
        </div>
      ) : null}
    </dl>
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
    <div className="mt-4 flex flex-col gap-2 rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-start gap-2.5">
        {cancelled ? (
          <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" aria-hidden="true" />
        ) : (
          <CheckCircle2
            className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300"
            aria-hidden="true"
          />
        )}
        <div>
          <p className="text-xs font-semibold text-zinc-100">{label}</p>
          <p className="mt-0.5 text-[11px] text-zinc-400">{detail}</p>
          {user.note ? (
            <p className="mt-0.5 text-[11px] text-zinc-500">{user.note}</p>
          ) : null}
        </div>
      </div>
      <StatusBadge tone={tone}>
        {cancelled ? "Confirmed: false" : "Confirmed: true"}
      </StatusBadge>
    </div>
  );
}

export function PipelineTimeline({ result }: { result: RunPayload | null }) {
  const planner = result ? getPlannerStep(result.steps) : undefined;
  const firewall = result ? getFirewallStep(result.steps) : undefined;
  const validator = result ? getValidatorStep(result.steps) : undefined;
  const user = result ? getUserStep(result.steps) : undefined;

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

  let validatorMessage: string | null = null;
  if (!validator && result) {
    if (result.pending_warn) {
      validatorMessage = "Waiting for human approval or cancellation before any quote is fetched.";
    } else if (user?.output?.confirmed === false) {
      validatorMessage = "Reviewer cancelled the WARN — no quote was fetched and nothing was submitted.";
    } else if (result.final_status === "blocked_by_firewall") {
      validatorMessage = "Skipped — the Firewall blocked this intent before any quote fetch.";
    } else if (result.final_status === "needs_input") {
      validatorMessage = "Skipped — the Planner needs more information.";
    } else {
      validatorMessage = "Validator was not run for this request.";
    }
  }

  return (
    <section aria-labelledby="pipeline-heading">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2
            id="pipeline-heading"
            className="flex items-center gap-2 text-sm font-semibold tracking-tight text-zinc-100"
          >
            <Activity className="h-4 w-4 text-cyan-400" aria-hidden="true" />
            Pipeline Timeline
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            Planner → Firewall → Validator · three isolated stages, fail-closed at every boundary
          </p>
        </div>
        {result && finalMeta ? (
          <div className="flex items-center gap-2 text-[11px] text-zinc-500">
            <span className="uppercase tracking-[0.12em]">final_status</span>
            <StatusBadge tone={finalMeta.tone}>{finalMeta.label}</StatusBadge>
          </div>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <article className="relative rounded-2xl border border-white/[0.07] bg-zinc-950/60 p-4 shadow-xl shadow-black/25 backdrop-blur-sm transition-colors hover:border-white/[0.12]">
          <Connector />
          <StageHeader
            number="01"
            title="Planner"
            subtitle="Intent extraction · notes quarantined"
            icon={<Terminal className="h-3.5 w-3.5" />}
            status={plannerStatus}
            latency={result?.timings_ms?.planner}
          />
          {!result ? (
            <p className="mt-4 text-[11px] leading-relaxed text-zinc-500">
              Waiting for a request. The Planner turns natural language or raw JSON into a strict,
              validated Intent.
            </p>
          ) : planner ? (
            <>
              {planner.output?.intent ? (
                <IntentSummary intent={planner.output.intent} />
              ) : null}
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
                  <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-amber-200">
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
            </>
          ) : (
            <p className="mt-4 text-[11px] text-zinc-500">
              Planner step was not returned by the backend.
            </p>
          )}
        </article>

        <article className="relative rounded-2xl border border-white/[0.07] bg-zinc-950/60 p-4 shadow-xl shadow-black/25 backdrop-blur-sm transition-colors hover:border-white/[0.12]">
          {result ? <Connector /> : null}
          <StageHeader
            number="02"
            title="Firewall"
            subtitle="Risk review · deterministic + LLM rules"
            icon={<Shield className="h-3.5 w-3.5" />}
            status={firewallStatus}
            latency={result?.timings_ms?.firewall}
          />
          {!result ? (
            <p className="mt-4 text-[11px] leading-relaxed text-zinc-500">
              Waiting for a parsed intent. The Firewall scores privacy leakage, injections,
              slippage and limit violations before any quote.
            </p>
          ) : firewall ? (
            <>
              <FirewallBody output={firewall.output} />
              <JsonDrawer value={firewall.output} label="Inspect firewall JSON" />
            </>
          ) : (
            <p className="mt-4 text-[11px] text-zinc-500">
              Firewall did not run because the Planner did not produce a valid intent.
            </p>
          )}
        </article>

        <article className="relative rounded-2xl border border-white/[0.07] bg-zinc-950/60 p-4 shadow-xl shadow-black/25 backdrop-blur-sm transition-colors hover:border-white/[0.12]">
          <StageHeader
            number="03"
            title="Validator"
            subtitle="Quote comparison · dry-run selection"
            icon={<CheckCircle2 className="h-3.5 w-3.5" />}
            status={validatorStatus}
            latency={result?.timings_ms?.validator}
          />
          {!result ? (
            <p className="mt-4 text-[11px] leading-relaxed text-zinc-500">
              Waiting for Firewall ALLOW (or human approval of a WARN). The Validator rejects bad
              quotes and submits a dry-run receipt only.
            </p>
          ) : validator ? (
            <>
              {validator.output?.decision === "selected" && validator.output.selected ? (
                <div className="mt-3 rounded-xl border border-emerald-400/20 bg-emerald-500/[0.06] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-medium uppercase tracking-[0.12em] text-emerald-300/80">
                      Selected quote
                    </span>
                    <span className="font-mono text-[11px] text-emerald-200">
                      {validator.output.selected.quote_id}
                    </span>
                  </div>
                  <p className="mt-1 font-mono text-xs text-zinc-100">
                    {validator.output.selected.solver}
                  </p>
                  <div className="mt-2 grid grid-cols-2 gap-2 font-mono text-[11px] tabular-nums">
                    <div>
                      <span className="block text-[9px] uppercase tracking-wider text-zinc-500">
                        Output
                      </span>
                      <span className="text-zinc-100">{validator.output.selected.output_amount}</span>
                    </div>
                    <div>
                      <span className="block text-[9px] uppercase tracking-wider text-zinc-500">
                        Privacy
                      </span>
                      <span className="text-zinc-100">
                        {validator.output.selected.privacy_rating}/5
                      </span>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="mt-3 rounded-xl border border-rose-400/20 bg-rose-500/[0.06] p-3">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-rose-200">
                    <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                    No quote passed validation
                  </p>
                  <p className="mt-1 text-[11px] leading-relaxed text-rose-200/70">
                    Nothing was submitted — every returned quote was rejected.
                  </p>
                </div>
              )}
              <p className="mt-2.5 text-[11px] text-zinc-500">
                {validator.output?.quotes?.length ?? 0} quotes evaluated ·{" "}
                {validator.output?.rejected?.length ?? 0} rejected
              </p>
              <JsonDrawer value={validator.output} label="Inspect validator JSON" />
            </>
          ) : (
            <div className="mt-3 flex items-start gap-2 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" aria-hidden="true" />
              <p className="text-[11px] leading-relaxed text-zinc-400">{validatorMessage}</p>
            </div>
          )}
        </article>
      </div>

      {/* The backend emits a placeholder user step ({confirmed: false}) while
          the WARN is still pending; that is not a cancellation. */}
      {result && user && !result.pending_warn ? (
        <ResolutionNote user={user.output} />
      ) : null}
    </section>
  );
}
