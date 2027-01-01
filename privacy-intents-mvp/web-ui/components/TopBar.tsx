"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Check,
  Copy,
  Cpu,
  Hexagon,
  LockKeyhole,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { StatusBadge } from "@/components/StatusBadge";
import { copyToClipboard } from "@/lib/clipboard";
import { cx } from "@/lib/cn";
import { ThemeToggle } from "@/components/ThemeToggle";
import type { ConfigPayload, ProfileOption, ReadyPayload } from "@/lib/types";

export function TopBar({
  config,
  ready,
  profiles,
  loading,
  statusError,
  policy,
  onPolicyChange,
  onRetryStatus,
  requestId,
}: {
  config: ConfigPayload | null;
  ready: ReadyPayload | null;
  profiles: ProfileOption[];
  loading: boolean;
  statusError: boolean;
  policy: string;
  onPolicyChange: (policy: string) => void;
  onRetryStatus: () => void;
  requestId?: string | null;
}) {
  const [copiedRequestId, setCopiedRequestId] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);
  const copiedId = Boolean(requestId) && copiedRequestId === requestId;

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const llmMode = config?.mode.llm ?? ready?.mode?.llm ?? "unknown";
  const adapterMode =
    config?.mode.adapter_mode ??
    config?.mode.adapter ??
    ready?.mode?.adapter_mode ??
    ready?.mode?.adapter ??
    "unknown";
  const execution =
    config?.mode.execution_mode ??
    config?.mode.execution ??
    ready?.mode?.execution_mode ??
    ready?.mode?.execution ??
    "dry_run_only";
  // The mode badge reflects the adapter (execution boundary), never the LLM:
  // an Agent API dry-run adapter is LIVE READ-ONLY even when llm_mode is mock.
  const isLiveReadOnly =
    adapterMode === "agent_api_dry_run" ||
    adapterMode.startsWith("agent_api") ||
    (adapterMode === "unknown" &&
      (config?.mode.live_read_only === true ||
        ready?.mode?.live_read_only === true ||
        config?.mode.mode_label === "LIVE READ-ONLY" ||
        ready?.mode?.mode_label === "LIVE READ-ONLY"));
  const llmLabel =
    llmMode === "live" ? "LIVE" : llmMode === "mock" ? "MOCK" : llmMode.toUpperCase();
  const isReady = Boolean(ready?.ready);
  const readyReasons = ready?.adapter?.reasons ?? [];
  const readyError = ready?.error?.trim();
  const failClosedDetail =
    readyError ||
    (readyReasons.length ? readyReasons.join(", ") : "") ||
    ready?.code ||
    "adapter check failed";
  const backendUnreachable =
    ready?.code === "BACKEND_UNREACHABLE" ||
    ready?.code === "BACKEND_CONFIG_ERROR" ||
    ready?.code === "BACKEND_TIMEOUT";
  const credentialsMissing = readyReasons.some(
    (reason) => reason.includes("missing") || reason.includes("malformed"),
  );
  const failClosedHint = backendUnreachable
    ? "The Next.js proxy could not reach the Python backend. Start the backend (live read-only or mock), then click Reconnect."
    : credentialsMissing
      ? "Required Agent API credentials are missing or malformed. Configure them in the server-side environment; /api/run stays fail-closed until fixed."
      : "The adapter is not ready. /api/run stays fail-closed until /readyz passes.";
  const readyTitle = ready
    ? ready.ready
      ? "Backend readiness check passed (local adapter config). Click to re-check /readyz."
      : `FAIL-CLOSED: ${failClosedDetail}`
    : "Readiness status unavailable.";

  const selectedProfile = profiles.find((profile) => profile.name === policy);
  const bscAssets = config?.catalog?.bsc?.verified_preflight_assets ?? [];
  const bscAssetCount = bscAssets.length || 3;
  const bscAssetSymbols = (bscAssets.length ? bscAssets.map((asset) => asset.symbol) : ["USDT", "USDC", "BNB"]).join(" · ");

  async function handleCopyRequestId() {
    if (!requestId) return;
    const ok = await copyToClipboard(requestId);
    if (!ok) return;
    setCopiedRequestId(requestId);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopiedRequestId(null), 1800);
  }

  return (
    <header className="glass-bar sticky top-0 z-40">
      <div className="top-sheen pointer-events-none h-px w-full" aria-hidden="true" />
      <div className="mx-auto w-full max-w-[1440px] px-4 lg:px-6">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 py-2.5">
          {/* Brand / breadcrumb */}
          <div className="flex min-w-0 items-center gap-2.5">
            <Link
              href="/"
              title="Back to overview"
              aria-label="Back to overview"
              className="focus-ring inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-default bg-elevated text-secondary transition-colors hover:border-strong hover:text-primary"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
            <div className="flex min-w-0 items-center gap-2">
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[10px] border border-default bg-elevated text-accent">
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              </span>
              <div className="min-w-0 leading-tight">
                <div className="flex items-center gap-1.5 font-mono text-[13px]">
                  <span className="font-semibold tracking-tight text-primary">trivium</span>
                  <span className="text-muted" aria-hidden="true">/</span>
                  <span className="text-secondary">console</span>
                </div>
                <p className="hidden truncate font-mono text-[9.5px] tracking-[0.06em] text-muted sm:block">
                  BNB Privacy Hackathon · NEAR Intents
                </p>
              </div>
            </div>
          </div>

          {/* Runtime signals */}
          <div className="flex flex-1 flex-wrap items-center gap-1.5 lg:justify-center">
            <StatusBadge
              tone={isLiveReadOnly ? "emerald" : "zinc"}
              dot
              title={`llm_mode: ${llmMode} · adapter_mode: ${adapterMode} · execution_mode: ${execution} · /api/run stays DRY_RUN_ONLY; the landing live demo is capped and opt-in`}
            >
              {isLiveReadOnly ? "LIVE READ-ONLY" : "MOCK"}
            </StatusBadge>

            <StatusBadge
              tone="zinc"
              icon={<Cpu className="h-3 w-3 opacity-80" aria-hidden="true" />}
              title={`llm_mode: ${llmMode} · separate from adapter_mode: ${adapterMode} · execution_mode: ${execution}`}
            >
              LLM: {llmLabel}
            </StatusBadge>

            <button
              type="button"
              onClick={onRetryStatus}
              title={readyTitle}
              aria-label={`Readiness check from /readyz: ${
                loading ? "checking" : isReady ? "ready" : "not ready"
              }. Click to re-check.`}
              className="focus-ring rounded-full"
            >
              <StatusBadge
                tone={loading ? "amber" : isReady ? "emerald" : "rose"}
                dot
                pulse={loading}
              >
                {loading ? "readyz: checking" : isReady ? "readyz: ready" : "readyz: not ready"}
              </StatusBadge>
            </button>

            <StatusBadge
              tone="cyan"
              icon={<LockKeyhole className="h-3 w-3" aria-hidden="true" />}
              title="Pipeline execution mode — /api/run never signs or submits live trades; receipts are DRY_RUN_ONLY"
            >
              {execution.toUpperCase()}
            </StatusBadge>

            <span
              title={`BNB Chain / BSC support · verified preflight assets: ${bscAssetSymbols}`}
              className="hidden items-center gap-1.5 rounded-full border border-warning/30 bg-warning/10 px-2.5 py-1 font-mono text-[10px] font-semibold tracking-[0.06em] text-warning uppercase whitespace-nowrap xl:inline-flex"
            >
              <Hexagon className="h-3 w-3" aria-hidden="true" />
              BNB / BSC · {bscAssetCount} preflight
            </span>
          </div>

          {/* Controls */}
          <div className="flex flex-wrap items-center gap-2">
            {requestId ? (
              <div className="flex items-center gap-1.5 rounded-full border border-default bg-elevated py-1 pr-1 pl-2.5">
                <span className="font-mono text-[9px] tracking-[0.12em] text-muted uppercase">
                  req
                </span>
                <span
                  title={requestId}
                  className="mono-num max-w-[120px] truncate font-mono text-[10px] text-secondary"
                >
                  {requestId}
                </span>
                <button
                  type="button"
                  onClick={handleCopyRequestId}
                  aria-label="Copy request ID"
                  title={copiedId ? "Copied" : "Copy request ID"}
                  className={cx(
                    "focus-ring inline-flex h-6 w-6 items-center justify-center rounded-full border transition-colors",
                    copiedId
                      ? "border-success/40 bg-success/10 text-success"
                      : "border-default bg-surface text-secondary hover:border-strong hover:text-primary",
                  )}
                >
                  {copiedId ? (
                    <Check className="h-3 w-3" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3 w-3" aria-hidden="true" />
                  )}
                </button>
                <span className="sr-only" role="status" aria-live="polite">
                  {copiedId ? "Request ID copied" : ""}
                </span>
              </div>
            ) : null}

            {statusError ? (
              <button
                type="button"
                onClick={onRetryStatus}
                className="btn btn-secondary focus-ring h-8 gap-1.5 px-3 text-[11px] font-medium"
              >
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                Reconnect
              </button>
            ) : null}

            <ThemeToggle />

            <div className="flex items-center gap-2">
              <span className="hidden items-center gap-1 font-mono text-[9px] tracking-[0.14em] text-muted uppercase xl:inline-flex">
                Policy
              </span>
              <div
                role="group"
                aria-label="Policy profile"
                className="flex items-center gap-0.5 rounded-full border border-default bg-canvas p-0.5"
              >
                {profiles.map((profile) => {
                  const active = profile.name === policy;
                  return (
                    <button
                      key={profile.name}
                      type="button"
                      onClick={() => onPolicyChange(profile.name)}
                      aria-pressed={active}
                      title={profile.description}
                      className={cx(
                        "focus-ring rounded-full px-2.5 py-1 font-mono text-[10px] font-medium tracking-tight transition-colors",
                        active
                          ? "bg-accent/15 text-accent"
                          : "text-muted hover:bg-elevated hover:text-primary",
                      )}
                    >
                      {profile.name}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        {/* Thin runtime truth strip */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-subtle py-1.5 font-mono text-[10px] text-muted">
          <span>
            profile: <span className="text-secondary">{policy}</span>
          </span>
          {selectedProfile?.description ? (
            <span className="hidden max-w-[480px] truncate font-sans text-[10px] text-muted sm:inline">
              {selectedProfile.description}
            </span>
          ) : null}
          <span className="ml-auto hidden items-center gap-1.5 sm:inline-flex">
            <Cpu className="h-3 w-3" aria-hidden="true" />
            llm: <span className="text-secondary">{llmMode}</span>
            <span className="text-muted/60" aria-hidden="true">/</span>
            <Server className="h-3 w-3" aria-hidden="true" />
            adapter: <span className="text-secondary">{adapterMode}</span>
            <span className="text-muted/60" aria-hidden="true">/</span>
            {isLiveReadOnly
              ? "Agent API dry quotes (read-only) · live demo opt-in & capped"
              : "mock prices are offline placeholders"}
            <span className="text-muted/60" aria-hidden="true">/</span>
            BSC: <span className="text-secondary">{bscAssetSymbols}</span>
          </span>
        </div>
      </div>

      {!loading && ready && !ready.ready ? (
        <div role="alert" className="border-t border-danger/30 bg-danger/10">
          <div className="mx-auto flex w-full max-w-[1440px] flex-wrap items-center gap-x-2.5 gap-y-1 px-4 py-2 text-[10px] lg:px-6">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-danger/40 bg-danger/15 px-2 py-0.5 font-mono text-[10px] font-bold tracking-[0.12em] text-danger uppercase">
              <ShieldAlert className="h-3 w-3" aria-hidden="true" />
              FAIL-CLOSED
            </span>
            <span className="font-mono font-semibold text-danger">
              /readyz returned 503 — not ready{ready.code ? ` (${ready.code})` : ""}: {failClosedDetail}
            </span>
            <span className="text-secondary">{failClosedHint}</span>
          </div>
        </div>
      ) : null}
    </header>
  );
}
