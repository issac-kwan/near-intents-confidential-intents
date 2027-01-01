"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  Check,
  Clock,
  Copy,
  ExternalLink,
  Loader2,
  LockKeyhole,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { copyToClipboard } from "@/lib/clipboard";
import { cx } from "@/lib/cn";

interface LivePreset {
  id: string;
  label?: string;
  from?: string;
  to?: string;
  amount_in?: string;
  confidential?: boolean;
}

interface LiveCaps {
  per_tx_usd?: number;
  daily_usd?: number;
  max_actions_per_hour?: number;
  wallet_single_flight?: boolean;
  per_ip_per_minute?: number;
  confidential?: boolean;
}

interface LiveBudget {
  daily_limit_usd?: number;
  daily_spent_usd?: number;
  daily_remaining_usd?: number;
  actions_last_hour?: number;
  actions_remaining_hour?: number;
  max_actions_per_hour?: number;
  resets_at?: string;
}

interface LiveConfig {
  enabled: boolean;
  ready?: boolean;
  mode?: string;
  kill_switch?: boolean;
  confidential?: boolean;
  preset?: LivePreset;
  caps?: LiveCaps;
  budget?: LiveBudget | null;
  quote_ttl_sec?: number;
  reasons?: string[];
}

interface LiveWarning {
  code: string;
  detail?: string;
  available_at?: string;
}

interface LiveQuote {
  quote_id: string;
  preset_id?: string;
  route?: string;
  from?: string;
  to?: string;
  amount_in?: string;
  amount_out?: string;
  min_amount_out?: string;
  fee_bps?: number;
  spend_usd?: number | null;
  owner_approval?: boolean;
  warnings?: LiveWarning[];
  executable?: boolean;
  reasons?: string[];
  expires_at?: string;
  expires_in_sec?: number;
  caps?: LiveCaps;
  budget?: LiveBudget;
}

interface LiveExecResult {
  status: string;
  action_status?: string;
  terminal?: boolean;
  correlation_id?: string | null;
  idempotency_key?: string;
  quote_id?: string;
  preset_id?: string;
  route?: string;
  amount_in?: string;
  spend_usd?: number;
  replayed?: boolean;
  recovered?: boolean;
  message?: string;
  request_id?: string;
  failure_code?: string | null;
  audit_ref?: string | null;
  audit_sha256?: string | null;
  audit_entry_hash?: string | null;
  audit_persisted?: boolean;
}

interface LiveStatus {
  status: string;
  action_status?: string;
  terminal?: boolean;
  correlation_id?: string | null;
  idempotency_key?: string | null;
  failure_code?: string | null;
  updated_at?: string | null;
  audit_ref?: string | null;
  audit_sha256?: string | null;
  audit_entry_hash?: string | null;
  error_code?: string | null;
}

interface AuditRecord {
  audit_ref?: string;
  integrity?: string;
  kind?: string;
  decision?: string;
  execution_mode?: string;
  bundle_sha256?: string;
  entry_hash?: string;
  created_at?: string;
}

interface LiveErrorState {
  message: string;
  code?: string;
  status?: number;
  retryAfterSec?: number;
  auditRef?: string | null;
}

async function parseJson(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const text = await response.text();
    if (!text) return null;
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function retryAfterFrom(response: Response): number | undefined {
  const raw = response.headers.get("retry-after");
  if (!raw) return undefined;
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds) : undefined;
}

function errorFromResponse(
  response: Response,
  payload: Record<string, unknown> | null,
  fallback: string,
): LiveErrorState {
  return {
    message:
      typeof payload?.error === "string" && payload.error.trim()
        ? payload.error
        : fallback,
    code: typeof payload?.code === "string" ? payload.code : undefined,
    status: response.status,
    retryAfterSec: retryAfterFrom(response),
    auditRef:
      typeof payload?.audit_ref === "string" ? payload.audit_ref : null,
  };
}

function newIdempotencyKey(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return `live-${hex}`;
}

function usd(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `$${value.toFixed(2)}`;
}

function shortTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "—";
  return parsed.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function statusTone(status: string | null | undefined): "success" | "warning" | "danger" | "info" | "neutral" {
  if (!status) return "neutral";
  if (status === "SUCCESS" || status === "SUCCEEDED") return "success";
  if (status === "FAILED" || status === "REFUSED") return "danger";
  if (status === "REFUNDED" || status === "UNCERTAIN" || status === "NEEDS_REVIEW" || status === "PENDING_APPROVAL") return "warning";
  if (status === "QUEUED" || status === "PROCESSING" || status === "SUBMITTED" || status === "PENDING" || status === "PENDING_DEPOSIT" || status === "PENDING_SIGNATURE") return "info";
  return "neutral";
}

const BADGE_TONE: Record<string, string> = {
  success: "badge-success",
  warning: "badge-warning",
  danger: "badge-danger",
  info: "badge-info",
  neutral: "badge-neutral",
};

async function requestLiveStatus(
  correlationId: string,
  idempotencyKey: string,
): Promise<
  | { ok: true; status: LiveStatus }
  | { ok: false; error: LiveErrorState; retryable: boolean }
> {
  const params = new URLSearchParams();
  if (correlationId) params.set("correlation_id", correlationId);
  else if (idempotencyKey) params.set("idempotency_key", idempotencyKey);
  else {
    return {
      ok: false,
      error: { message: "No operation reference is available yet." },
      retryable: false,
    };
  }
  let response: Response;
  try {
    response = await fetch(`/api/live/status?${params.toString()}`, {
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
  } catch {
    return {
      ok: false,
      error: { message: "Status check failed; retrying…" },
      retryable: true,
    };
  }
  const payload = await parseJson(response);
  if (response.ok && payload && typeof payload.status === "string") {
    return { ok: true, status: payload as unknown as LiveStatus };
  }
  const failure = errorFromResponse(response, payload, "Status check failed.");
  const retryable =
    failure.code === "live_operation_unresolved" ||
    response.status === 429 ||
    response.status >= 500;
  return { ok: false, error: failure, retryable };
}

export function LiveSwap() {
  const [config, setConfig] = useState<LiveConfig | null>(null);
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [configError, setConfigError] = useState<string | null>(null);

  const [quoting, setQuoting] = useState(false);
  const [quote, setQuote] = useState<LiveQuote | null>(null);
  const [quoteError, setQuoteError] = useState<LiveErrorState | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [idemKey, setIdemKey] = useState<string | null>(null);

  const [executing, setExecuting] = useState(false);
  const [execResult, setExecResult] = useState<LiveExecResult | null>(null);
  const [execError, setExecError] = useState<LiveErrorState | null>(null);
  const [status, setStatus] = useState<LiveStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [polling, setPolling] = useState(false);
  const [checkingNow, setCheckingNow] = useState(false);

  const [auditState, setAuditState] = useState<{
    ref: string;
    record: AuditRecord | null;
    error: string | null;
  } | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const copyTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    };
  }, []);

  const loadConfig = useCallback(async (): Promise<LiveConfig> => {
    const response = await fetch("/api/status", {
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    const payload = await parseJson(response);
    if (!response.ok || !payload) {
      throw new Error("Live demo status is unavailable right now.");
    }
    const live = payload.live;
    if (
      typeof live !== "object" ||
      live === null ||
      typeof (live as { enabled?: unknown }).enabled !== "boolean"
    ) {
      throw new Error("Status response was malformed.");
    }
    return live as LiveConfig;
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const live = await loadConfig();
        if (!cancelled) {
          setConfig(live);
          setConfigError(null);
        }
      } catch (error) {
        if (!cancelled) {
          setConfigError(
            error instanceof Error ? error.message : "Live demo status is unavailable.",
          );
        }
      } finally {
        if (!cancelled) setLoadingConfig(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadConfig]);

  const refreshConfig = useCallback(async () => {
    try {
      const live = await loadConfig();
      setConfig(live);
      setConfigError(null);
    } catch {
      // Keep showing the last known caps/budget snapshot on transient errors.
    }
  }, [loadConfig]);

  useEffect(() => {
    if (!execResult) return;
    if (execResult.terminal) return;
    let cancelled = false;
    let timer: number | null = null;
    let attempts = 0;
    let correlation = execResult.correlation_id ?? "";
    const idem = execResult.idempotency_key ?? idemKey ?? "";
    if (!correlation && !idem) return;

    async function tick() {
      if (cancelled) return;
      attempts += 1;
      setPolling(true);
      const result = await requestLiveStatus(correlation, idem);
      if (cancelled) return;
      if (result.ok) {
        setStatus(result.status);
        setStatusError(null);
        if (result.status.correlation_id) correlation = result.status.correlation_id;
        if (result.status.terminal) {
          setPolling(false);
          void refreshConfig();
          return;
        }
      } else {
        setStatusError(result.error.message);
        if (!result.retryable) {
          setPolling(false);
          return;
        }
      }
      if (cancelled) return;
      if (attempts >= 30) {
        setPolling(false);
        setStatusError("Still pending. Use Check status to keep polling — do not resubmit.");
        return;
      }
      const delay = result.ok ? 2500 : Math.min(Math.max((result.error.retryAfterSec ?? 2) * 1000, 1500), 8000);
      timer = window.setTimeout(() => {
        void tick();
      }, delay);
    }

    timer = window.setTimeout(() => {
      void tick();
    }, 1500);
    return () => {
      cancelled = true;
      setPolling(false);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [execResult, idemKey, refreshConfig]);

  const effectiveStatus = status?.status ?? execResult?.status ?? null;
  const effectiveTerminal = status?.terminal ?? execResult?.terminal ?? false;
  const effectiveCorrelation = status?.correlation_id ?? execResult?.correlation_id ?? null;
  const effectiveIdemKey = status?.idempotency_key ?? execResult?.idempotency_key ?? idemKey;
  const effectiveAuditRef = status?.audit_ref ?? execResult?.audit_ref ?? null;
  const effectiveAuditSha = status?.audit_sha256 ?? execResult?.audit_sha256 ?? null;
  const effectiveAuditEntry = status?.audit_entry_hash ?? execResult?.audit_entry_hash ?? null;
  const auditView =
    auditState && auditState.ref === effectiveAuditRef ? auditState : null;
  const audit = auditView?.record ?? null;
  const auditError = auditView?.error ?? null;
  const failureCode = status?.failure_code ?? execResult?.failure_code ?? null;
  const inFlight = Boolean(execResult) && !effectiveTerminal;
  const unresolvedUncertain =
    inFlight && (effectiveStatus === "UNCERTAIN" || effectiveStatus === "PENDING");
  const liveEnabled = Boolean(config?.enabled && config?.ready);
  const preset = config?.preset;
  const caps = config?.caps;
  const budget = config?.budget ?? null;

  useEffect(() => {
    const ref = effectiveAuditRef;
    if (!ref) return;
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch(
          `/api/audit/${encodeURIComponent(ref)}`,
          { cache: "no-store", headers: { Accept: "application/json" } },
        );
        const payload = await parseJson(response);
        if (cancelled) return;
        if (!response.ok || !payload) {
          setAuditState({
            ref,
            record: null,
            error: "Could not load the persisted audit receipt.",
          });
          return;
        }
        setAuditState({
          ref,
          record: payload as AuditRecord,
          error: null,
        });
      } catch {
        if (!cancelled) {
          setAuditState({
            ref,
            record: null,
            error: "Could not load the persisted audit receipt.",
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [effectiveAuditRef]);

  async function handleCopy(field: string, value: string) {
    const ok = await copyToClipboard(value);
    if (!ok) return;
    setCopiedField(field);
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopiedField(null), 1800);
  }

  async function handleGetQuote() {
    if (!liveEnabled || quoting || inFlight) return;
    setQuoting(true);
    setQuoteError(null);
    setQuote(null);
    setConfirmed(false);
    setExecResult(null);
    setExecError(null);
    setStatus(null);
    setStatusError(null);
    setAuditState(null);
    try {
      const response = await fetch("/api/live/quote", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ preset_id: preset?.id ?? "" }),
      });
      const payload = await parseJson(response);
      if (response.ok && payload && typeof payload.quote_id === "string") {
        const nextQuote = payload as unknown as LiveQuote;
        setQuote(nextQuote);
        setIdemKey(newIdempotencyKey());
        if (nextQuote.budget || nextQuote.caps) {
          setConfig((prev) =>
            prev
              ? {
                  ...prev,
                  budget: nextQuote.budget ?? prev.budget,
                  caps: nextQuote.caps ?? prev.caps,
                }
              : prev,
          );
        }
      } else {
        setQuoteError(
          errorFromResponse(response, payload, "Could not fetch a dry quote."),
        );
      }
    } catch {
      setQuoteError({ message: "Unable to reach the UI server." });
    } finally {
      setQuoting(false);
    }
  }

  async function handleExecute() {
    if (
      !quote ||
      !quote.executable ||
      !confirmed ||
      !idemKey ||
      executing ||
      inFlight
    ) {
      return;
    }
    setExecuting(true);
    setExecError(null);
    setStatusError(null);
    try {
      const response = await fetch("/api/live/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          quote_id: quote.quote_id,
          confirm: true,
          idempotency_key: idemKey,
        }),
      });
      const payload = await parseJson(response);
      if (response.ok && payload && typeof payload.status === "string") {
        const result = payload as unknown as LiveExecResult;
        setExecResult(result);
        setStatus({
          status: result.status,
          action_status: result.action_status,
          terminal: result.terminal,
          correlation_id: result.correlation_id ?? null,
          idempotency_key: result.idempotency_key ?? idemKey,
          failure_code: result.failure_code ?? null,
          audit_ref: result.audit_ref ?? null,
          audit_sha256: result.audit_sha256 ?? null,
          audit_entry_hash: result.audit_entry_hash ?? null,
        });
        void refreshConfig();
      } else {
        setExecError(
          errorFromResponse(response, payload, "Live swap request failed."),
        );
        setConfirmed(false);
        void refreshConfig();
      }
    } catch {
      setExecError({
        message:
          "Connection lost before a response arrived. Do not resubmit with a new key — check status by idempotency key.",
      });
      setConfirmed(false);
    } finally {
      setExecuting(false);
    }
  }

  async function handleCheckNow() {
    if (checkingNow || !execResult) return;
    setCheckingNow(true);
    const result = await requestLiveStatus(
      effectiveCorrelation ?? "",
      effectiveIdemKey ?? "",
    );
    if (result.ok) {
      setStatus(result.status);
      setStatusError(null);
      if (result.status.terminal) void refreshConfig();
    } else {
      setStatusError(result.error.message);
    }
    setCheckingNow(false);
  }

  const busy = quoting || executing || inFlight;
  const quoteWarnings = quote?.warnings ?? [];
  const quoteReasons = quote?.reasons ?? [];
  const budgetRemaining = budget?.daily_remaining_usd ?? 0;
  const budgetLimit = budget?.daily_limit_usd ?? 0;
  const budgetPct =
    budgetLimit > 0 ? Math.max(0, Math.min(100, (budgetRemaining / budgetLimit) * 100)) : 0;

  const statusBadgeTone = statusTone(effectiveStatus);

  const timeline: {
    key: string;
    title: string;
    detail: string;
    state: "done" | "active" | "failed" | "pending";
  }[] = [
    {
      key: "quote",
      title: "1 · Dry quote preflight",
      detail: quote
        ? `${quote.route ?? preset?.label ?? "Confidential route"} · estimated spend ${usd(quote.spend_usd)}`
        : "Read-only quote. No funds move.",
      state: quote ? "done" : quoting ? "active" : "pending",
    },
    {
      key: "confirm",
      title: "2 · Explicit real-funds confirmation",
      detail: confirmed
        ? "Real-funds confirmation checked in the browser."
        : "A second confirmation step is required before any live submit.",
      state: execResult
        ? "done"
        : confirmed && quote?.executable
          ? "active"
          : "pending",
    },
    {
      key: "submit",
      title: "3 · Submit confidential swap",
      detail: execResult
        ? `Idempotency-Key ${effectiveIdemKey ?? "—"}`
        : "Server holds API key + grant token. Browser never sees secrets.",
      state: execError ? "failed" : execResult ? "done" : executing ? "active" : "pending",
    },
    {
      key: "settle",
      title: "4 · Settlement status",
      detail: effectiveStatus
        ? `Upstream status: ${effectiveStatus}`
        : "Polls /v1/status until terminal. Never resends blindly.",
      state: effectiveTerminal
        ? effectiveStatus === "SUCCESS"
          ? "done"
          : "failed"
        : execResult
          ? "active"
          : "pending",
    },
  ];

  return (
    <div className="card overflow-hidden rounded-2xl" aria-labelledby="live-swap-title">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-subtle bg-elevated px-4 py-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-default bg-surface text-accent">
            <ArrowLeftRight className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3 id="live-swap-title" className="text-[15px] font-semibold tracking-tight text-primary">
              Live confidential swap demo
            </h3>
            <p className="font-mono text-[9.5px] tracking-[0.08em] text-muted uppercase">
              Single preset · server-custodied grant · hard caps · idempotent
            </p>
          </div>
        </div>
        <span
          className={cx(
            "badge badge-dot",
            liveEnabled ? "badge-success" : "badge-neutral",
          )}
          title={
            liveEnabled
              ? "Opt-in capped live demo is enabled on this deployment"
              : "Dry-run only — live execution is disabled on this deployment"
          }
        >
          {liveEnabled ? "LIVE" : "DRY_RUN_ONLY"}
        </span>
      </div>

      <div className="grid gap-0 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.25fr)]">
        {/* Left: route, caps, budget */}
        <div className="flex flex-col gap-4 border-b border-subtle p-4 sm:p-6 lg:border-r lg:border-b-0">
          <div>
            <p className="font-mono text-[9.5px] tracking-[0.12em] text-muted uppercase">
              Allowlisted demo route
            </p>
            <div
              className={cx(
                "mt-2 flex flex-wrap items-center gap-2 rounded-xl border px-3.5 py-3",
                liveEnabled
                  ? "border-success/30 bg-success/10"
                  : "border-default bg-elevated",
              )}
            >
              <span
                className={cx(
                  "mono-num font-mono text-[16px] font-semibold tracking-tight",
                  liveEnabled ? "text-success" : "text-secondary",
                )}
              >
                {preset?.label ?? "0.1 USDC (Base) → USDT (BSC)"}
              </span>
              <span className="badge badge-info ml-auto">confidential: true</span>
            </div>
            <p className="mt-2 font-mono text-[10px] leading-relaxed text-muted">
              Only this preset exists. Arbitrary asset, amount or address fields are rejected by
              the server allowlist.
            </p>
          </div>

          <div>
            <p className="font-mono text-[9.5px] tracking-[0.12em] text-muted uppercase">
              Server-side caps
            </p>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {[
                { label: "Per swap", value: usd(caps?.per_tx_usd) },
                { label: "Daily budget", value: usd(caps?.daily_usd) },
                {
                  label: "Actions / hour",
                  value:
                    caps?.max_actions_per_hour !== undefined
                      ? String(caps.max_actions_per_hour)
                      : "—",
                },
                {
                  label: "Requests / min",
                  value:
                    caps?.per_ip_per_minute !== undefined
                      ? `${caps.per_ip_per_minute} / IP`
                      : "—",
                },
              ].map((item) => (
                <div
                  key={item.label}
                  className="rounded-lg border border-subtle bg-elevated px-3 py-2"
                >
                  <p className="font-mono text-[9px] tracking-[0.08em] text-muted uppercase">
                    {item.label}
                  </p>
                  <p className="mono-num mt-0.5 font-mono text-[14px] font-semibold text-primary">
                    {item.value}
                  </p>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-subtle bg-canvas p-3.5">
            <div className="flex items-center justify-between gap-2">
              <p className="font-mono text-[9.5px] tracking-[0.12em] text-muted uppercase">
                Demo budget remaining
              </p>
              <span className="mono-num font-mono text-[11px] font-semibold text-primary">
                {budget
                  ? `${usd(budgetRemaining)} / ${usd(budgetLimit)}`
                  : "—"}
              </span>
            </div>
            <div
              className="mt-2 h-2 overflow-hidden rounded-full bg-elevated"
              role="progressbar"
              aria-label="Remaining daily demo budget"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(budgetPct)}
            >
              <div
                className="h-full rounded-full bg-success transition-[width] duration-300"
                style={{ width: `${budgetPct}%` }}
              />
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-1 font-mono text-[10px] text-muted">
              <span>
                {budget?.actions_remaining_hour ?? "—"} of{" "}
                {budget?.max_actions_per_hour ?? caps?.max_actions_per_hour ?? "—"}{" "}
                actions left this hour
              </span>
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3 w-3" aria-hidden="true" />
                resets {shortTime(budget?.resets_at)}
              </span>
            </div>
          </div>

          <div className="flex items-start gap-2 rounded-xl border border-default bg-elevated px-3.5 py-3">
            <LockKeyhole
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent"
              aria-hidden="true"
            />
            <p className="text-[11.5px] leading-relaxed text-secondary">
              {liveEnabled ? (
                <>
                  Real funds move only after a dry quote and a second confirmation. A single-flight
                  wallet lock rejects concurrent swaps with{" "}
                  <span className="font-mono text-[10.5px] text-primary">wallet_busy</span>, and a
                  lost response becomes{" "}
                  <span className="font-mono text-[10.5px] text-primary">UNCERTAIN</span> — never
                  a blind resend.
                </>
              ) : (
                <>
                  Live execution is off on this deployment. The pipeline stays{" "}
                  <span className="font-mono text-[10.5px] text-primary">DRY_RUN_ONLY</span> and no
                  live swap can be submitted from this page.
                </>
              )}
            </p>
          </div>

          {loadingConfig ? (
            <p className="inline-flex items-center gap-2 font-mono text-[10.5px] text-muted">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              Loading demo configuration…
            </p>
          ) : configError ? (
            <p className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-[11.5px] leading-relaxed text-warning">
              {configError}
            </p>
          ) : config?.enabled && !config.ready ? (
            <p className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-[11.5px] leading-relaxed text-danger">
              Live demo is configured but fail-closed:{" "}
              <span className="font-mono text-[10.5px]">
                {(config.reasons ?? ["not_ready"]).join(", ")}
              </span>
            </p>
          ) : null}
        </div>

        {/* Right: preflight, confirm, status, audit */}
        <div className="flex flex-col gap-4 p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-mono text-[9.5px] tracking-[0.12em] text-muted uppercase">
              Preflight · quote → confirm → settle
            </p>
            <button
              type="button"
              onClick={() => void handleGetQuote()}
              disabled={!liveEnabled || busy}
              className="btn btn-secondary focus-ring h-9 px-3.5 text-[12px] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {quoting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {quoting
                ? "Fetching dry quote…"
                : quote
                  ? "Get a fresh quote"
                  : "Get dry quote"}
            </button>
          </div>

          {!liveEnabled && !loadingConfig && !configError && (
            <div className="rounded-xl border border-subtle bg-elevated p-4">
              <p className="flex items-start gap-2 text-[12.5px] leading-relaxed text-secondary">
                <ShieldCheck
                  className="mt-0.5 h-4 w-4 shrink-0 text-success"
                  aria-hidden="true"
                />
                <span>
                  <span className="font-medium text-primary">Dry-run only by default.</span>{" "}
                  This deployment has not opted in to live execution, so the live swap form is
                  disabled. The route preview above is static and no funds can move.
                </span>
              </p>
            </div>
          )}

          {/* Quote error */}
          {quoteError && (
            <div
              role="alert"
              className="rounded-xl border border-danger/30 bg-danger/10 px-3.5 py-3 text-[12px] leading-relaxed text-danger"
            >
              <p className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {quoteError.message}
                  {quoteError.code && (
                    <span className="ml-1.5 font-mono text-[10px] opacity-80">
                      [{quoteError.code}]
                    </span>
                  )}
                  {quoteError.retryAfterSec !== undefined && (
                    <span className="ml-1.5 font-mono text-[10px]">
                      retry in {quoteError.retryAfterSec}s
                    </span>
                  )}
                </span>
              </p>
            </div>
          )}

          {/* Quote result */}
          {quote && (
            <div
              className={cx(
                "rounded-xl border p-3.5",
                quote.executable
                  ? "border-success/30 bg-success/5"
                  : "border-warning/35 bg-warning/10",
              )}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-[9.5px] tracking-[0.1em] text-muted uppercase">
                  Dry quote · read-only
                </span>
                <span
                  className={cx(
                    "badge",
                    quote.executable ? "badge-success" : "badge-warning",
                  )}
                >
                  {quote.executable ? "executable" : "not executable"}
                </span>
              </div>
              <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[
                  { label: "You send", value: `${quote.amount_in ?? preset?.amount_in ?? "—"} USDC` },
                  { label: "Est. receive", value: `${quote.amount_out ?? "—"} USDT` },
                  { label: "Min receive", value: `${quote.min_amount_out ?? "—"} USDT` },
                  { label: "Est. spend", value: usd(quote.spend_usd) },
                ].map((item) => (
                  <div
                    key={item.label}
                    className="rounded-lg border border-subtle bg-surface px-2.5 py-2"
                  >
                    <p className="font-mono text-[9px] tracking-[0.08em] text-muted uppercase">
                      {item.label}
                    </p>
                    <p className="mono-num mt-0.5 font-mono text-[12px] font-semibold text-primary">
                      {item.value}
                    </p>
                  </div>
                ))}
              </div>
              <p className="mt-2 font-mono text-[9.5px] text-muted">
                fee {quote.fee_bps ?? 0} bps · owner approval{" "}
                {quote.owner_approval ? "required" : "not required"} · expires{" "}
                {shortTime(quote.expires_at)}
              </p>

              {quoteWarnings.length > 0 && (
                <div className="mt-3 rounded-lg border border-warning/35 bg-warning/10 p-2.5">
                  <p className="flex items-center gap-1.5 font-mono text-[9.5px] font-semibold tracking-[0.08em] text-warning uppercase">
                    <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                    Preflight warnings · live swap will be refused
                  </p>
                  <ul className="mt-1.5 space-y-1">
                    {quoteWarnings.map((warning, index) => (
                      <li
                        key={`${warning.code}-${index}`}
                        className="text-[11.5px] leading-snug text-secondary"
                      >
                        <span className="font-mono text-[10.5px] text-warning">
                          {warning.code}
                        </span>
                        {warning.detail ? ` — ${warning.detail}` : ""}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {quoteReasons.length > 0 && (
                <div className="mt-2.5 rounded-lg border border-warning/30 bg-surface px-2.5 py-2">
                  <p className="font-mono text-[9px] tracking-[0.08em] text-muted uppercase">
                    Local guardrail reasons
                  </p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {quoteReasons.map((reason) => (
                      <span
                        key={reason}
                        className="rounded-full border border-warning/35 bg-warning/10 px-2 py-0.5 font-mono text-[9.5px] text-warning"
                      >
                        {reason}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {quote.executable && !execResult && (
                <div className="mt-3 rounded-lg border border-danger/35 bg-danger/10 p-3">
                  <p className="flex items-start gap-2 text-[12px] leading-relaxed text-danger">
                    <AlertTriangle
                      className="mt-0.5 h-3.5 w-3.5 shrink-0"
                      aria-hidden="true"
                    />
                    <span>
                      <span className="font-semibold">Real funds move.</span> Confirming sends a
                      live confidential swap of{" "}
                      <span className="font-mono text-[11px]">
                        {preset?.label ?? "0.1 USDC (Base) → USDT (BSC)"}
                      </span>
                      . This is not a simulation.
                    </span>
                  </p>
                  <label className="mt-2.5 flex cursor-pointer items-start gap-2 text-[12px] leading-snug text-primary">
                    <input
                      type="checkbox"
                      checked={confirmed}
                      onChange={(event) => setConfirmed(event.target.checked)}
                      className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--status-danger)]"
                    />
                    <span>
                      I understand this is a live swap and real funds will move from the demo
                      agent&apos;s confidential balance.
                    </span>
                  </label>
                  <button
                    type="button"
                    onClick={() => void handleExecute()}
                    disabled={!confirmed || executing || inFlight}
                    className="focus-ring mt-2.5 inline-flex h-10 items-center gap-2 rounded-lg border border-danger/45 bg-danger/15 px-4 text-[13px] font-semibold text-danger transition-colors hover:border-danger/60 hover:bg-danger/20 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {executing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    {executing ? "Submitting live swap…" : "Execute live swap"}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Execute error */}
          {execError && (
            <div
              role="alert"
              className="rounded-xl border border-danger/35 bg-danger/10 px-3.5 py-3 text-[12px] leading-relaxed text-danger"
            >
              <p className="flex items-start gap-2">
                <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {execError.message}
                  {execError.code && (
                    <span className="ml-1.5 font-mono text-[10px] opacity-80">
                      [{execError.code}]
                    </span>
                  )}
                  {execError.retryAfterSec !== undefined && (
                    <span className="ml-1.5 font-mono text-[10px]">
                      retry in {execError.retryAfterSec}s
                    </span>
                  )}
                </span>
              </p>
              {execError.auditRef && (
                <p className="mt-1.5 font-mono text-[10px] text-danger/90">
                  refused + audited ·{" "}
                  <span className="break-all">{execError.auditRef}</span>
                </p>
              )}
            </div>
          )}

          {/* Live status + timeline */}
          {(execResult || execError) && (
            <div className="rounded-xl border border-subtle bg-canvas p-3.5" aria-live="polite">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-mono text-[9.5px] tracking-[0.12em] text-muted uppercase">
                  Live execution
                </p>
                {effectiveStatus && (
                  <span className={cx("badge", BADGE_TONE[statusBadgeTone])}>
                    {effectiveStatus}
                  </span>
                )}
              </div>

              {execResult && (
                <>
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    {effectiveAuditRef && (
                      <span className="badge badge-success">audit persisted</span>
                    )}
                    {execResult.replayed && (
                      <span className="badge badge-info">replayed · no resend</span>
                    )}
                    {execResult.recovered && (
                      <span className="badge badge-info">recovered via lookup</span>
                    )}
                    {polling && (
                      <span className="badge badge-neutral">
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                        polling /v1/status
                      </span>
                    )}
                  </div>
                  {execResult.message && !effectiveTerminal && (
                    <p className="mt-2 rounded-lg border border-warning/30 bg-warning/10 px-2.5 py-2 text-[11.5px] leading-relaxed text-warning">
                      {execResult.message}
                    </p>
                  )}
                  {failureCode && (
                    <p className="mt-2 font-mono text-[10.5px] text-danger">
                      failure_code: {failureCode}
                    </p>
                  )}

                  <dl className="mt-3 grid gap-2 sm:grid-cols-2">
                    <div className="rounded-lg border border-subtle bg-surface px-2.5 py-2">
                      <dt className="font-mono text-[9px] tracking-[0.08em] text-muted uppercase">
                        correlation_id
                      </dt>
                      <dd className="mt-1 flex items-center gap-1.5">
                        <span className="mono-num min-w-0 truncate font-mono text-[11px] text-primary">
                          {effectiveCorrelation ?? "resolving…"}
                        </span>
                        {effectiveCorrelation && (
                          <button
                            type="button"
                            onClick={() =>
                              void handleCopy("correlation", effectiveCorrelation)
                            }
                            className="focus-ring inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border border-default bg-elevated text-secondary hover:text-primary"
                            aria-label="Copy correlation ID"
                            title="Copy correlation ID"
                          >
                            {copiedField === "correlation" ? (
                              <Check className="h-3 w-3 text-success" aria-hidden="true" />
                            ) : (
                              <Copy className="h-3 w-3" aria-hidden="true" />
                            )}
                          </button>
                        )}
                      </dd>
                    </div>
                    <div className="rounded-lg border border-subtle bg-surface px-2.5 py-2">
                      <dt className="font-mono text-[9px] tracking-[0.08em] text-muted uppercase">
                        idempotency_key
                      </dt>
                      <dd className="mt-1 flex items-center gap-1.5">
                        <span className="mono-num min-w-0 truncate font-mono text-[11px] text-primary">
                          {effectiveIdemKey ?? "—"}
                        </span>
                        {effectiveIdemKey && (
                          <button
                            type="button"
                            onClick={() =>
                              void handleCopy("idem", effectiveIdemKey)
                            }
                            className="focus-ring inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border border-default bg-elevated text-secondary hover:text-primary"
                            aria-label="Copy idempotency key"
                            title="Copy idempotency key"
                          >
                            {copiedField === "idem" ? (
                              <Check className="h-3 w-3 text-success" aria-hidden="true" />
                            ) : (
                              <Copy className="h-3 w-3" aria-hidden="true" />
                            )}
                          </button>
                        )}
                      </dd>
                    </div>
                  </dl>

                  {!effectiveTerminal && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleCheckNow()}
                        disabled={checkingNow}
                        className="btn btn-secondary focus-ring h-8 px-3 text-[11.5px] disabled:opacity-50"
                      >
                        {checkingNow ? (
                          <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                        ) : (
                          <RefreshCw className="h-3 w-3" aria-hidden="true" />
                        )}
                        Check status
                      </button>
                      {unresolvedUncertain && (
                        <span className="font-mono text-[10px] text-warning">
                          outcome unknown · do not resubmit with a new key
                        </span>
                      )}
                    </div>
                  )}
                  {statusError && (
                    <p className="mt-2 font-mono text-[10px] leading-relaxed text-warning">
                      {statusError}
                    </p>
                  )}
                </>
              )}

              <ol className="mt-3.5 space-y-2">
                {timeline.map((item) => (
                  <li key={item.key} className="flex items-start gap-2.5">
                    <span
                      className={cx(
                        "mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full border",
                        item.state === "done"
                          ? "border-success/40 bg-success/15 text-success"
                          : item.state === "active"
                            ? "border-info/40 bg-info/15 text-info"
                            : item.state === "failed"
                              ? "border-danger/40 bg-danger/15 text-danger"
                              : "border-default bg-elevated text-muted",
                      )}
                      aria-hidden="true"
                    >
                      {item.state === "done" ? (
                        <Check className="h-2.5 w-2.5" />
                      ) : item.state === "failed" ? (
                        <XCircle className="h-2.5 w-2.5" />
                      ) : item.state === "active" ? (
                        <Loader2 className="h-2.5 w-2.5 animate-spin" />
                      ) : (
                        <span className="h-1 w-1 rounded-full bg-current" />
                      )}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[11.5px] font-medium text-primary">
                        {item.title}
                      </span>
                      <span className="block font-mono text-[9.5px] leading-relaxed break-words text-muted">
                        {item.detail}
                      </span>
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {/* Persisted audit receipt */}
          {effectiveAuditRef && (
            <div className="rounded-xl border border-success/25 bg-success/5 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="flex items-center gap-1.5 font-mono text-[9.5px] tracking-[0.12em] text-muted uppercase">
                  <ShieldCheck className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                  Persisted audit receipt
                </p>
                <span
                  className={cx(
                    "badge",
                    audit?.integrity === "ok"
                      ? "badge-success"
                      : auditError
                        ? "badge-warning"
                        : "badge-neutral",
                  )}
                >
                  {audit?.integrity === "ok"
                    ? "integrity ok"
                    : auditError
                      ? "unverified"
                      : "verifying…"}
                </span>
              </div>
              <dl className="mt-2.5 grid gap-2 sm:grid-cols-2">
                <div className="rounded-lg border border-subtle bg-surface px-2.5 py-2">
                  <dt className="font-mono text-[9px] tracking-[0.08em] text-muted uppercase">
                    audit_ref
                  </dt>
                  <dd className="mt-0.5 font-mono text-[11px] break-all text-primary">
                    {effectiveAuditRef}
                  </dd>
                </div>
                <div className="rounded-lg border border-subtle bg-surface px-2.5 py-2">
                  <dt className="font-mono text-[9px] tracking-[0.08em] text-muted uppercase">
                    bundle / entry fingerprints
                  </dt>
                  <dd className="mt-0.5 space-y-0.5 font-mono text-[10px] break-all text-secondary">
                    <span className="block">sha256: {effectiveAuditSha ?? "—"}</span>
                    <span className="block">entry: {effectiveAuditEntry ?? "—"}</span>
                  </dd>
                </div>
              </dl>
              {audit && (
                <p className="mt-2 font-mono text-[9.5px] leading-relaxed text-muted">
                  kind: {audit.kind ?? "live_swap"} · decision: {audit.decision ?? "—"} ·
                  execution_mode: {audit.execution_mode ?? "live"} · hash-chained, redacted
                </p>
              )}
              {auditError && (
                <p className="mt-2 text-[11px] text-warning">{auditError}</p>
              )}
              <a
                href={`/api/audit/${encodeURIComponent(effectiveAuditRef)}`}
                target="_blank"
                rel="noreferrer"
                className="focus-ring mt-2.5 inline-flex items-center gap-1.5 rounded font-mono text-[10px] text-accent hover:underline"
              >
                Open redacted audit bundle (JSON)
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
