"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Activity,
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
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 py-3">
          {/* Brand */}
          <div className="flex min-w-0 items-center gap-2.5">
            <Link
              href="/"
              title="Back to overview"
              aria-label="Back to overview"
              className="focus-ring inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-white/[0.08] bg-white/[0.025] text-zinc-500 transition-colors hover:border-cyan-400/30 hover:text-cyan-200"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
            <div className="flex min-w-0 items-center gap-3">
              <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-cyan-400/25 bg-gradient-to-br from-cyan-500/20 via-violet-500/10 to-transparent shadow-[0_0_32px_rgba(34,211,238,0.14)]">
                <ShieldCheck className="h-5 w-5 text-cyan-300" aria-hidden="true" />
                <span
                  aria-hidden="true"
                  className="absolute -right-0.5 -bottom-0.5 h-2 w-2 rounded-full border border-surface-0 bg-emerald-400"
                />
              </div>
              <div className="min-w-0">
                <h1 className="truncate text-[15px] font-semibold tracking-tight text-zinc-50 sm:text-base">
                  Confidential Intents Guard
                </h1>
                <p className="font-mono text-[10px] tracking-[0.08em] text-zinc-500 uppercase">
                  BNB Privacy Hackathon · NEAR Intents
                </p>
              </div>
            </div>
          </div>

          {/* Signals */}
          <div className="flex flex-1 flex-wrap items-center gap-2 lg:justify-center">
            <span
              title={`BNB Chain / BSC support · verified preflight assets: ${bscAssetSymbols}`}
              className="inline-flex items-center gap-1.5 rounded-md border border-amber-400/25 bg-amber-500/10 px-2 py-1 font-mono text-[10px] font-semibold tracking-[0.08em] text-amber-200 uppercase whitespace-nowrap"
            >
              <Hexagon className="h-3 w-3 fill-amber-400/20 text-amber-300" aria-hidden="true" />
              BNB Chain / BSC
              <span className="ml-0.5 hidden rounded border border-amber-400/20 bg-amber-400/10 px-1 py-px text-[9px] font-medium text-amber-200/80 sm:inline">
                {bscAssetCount} preflight assets
              </span>
            </span>

            <span
              title={`llm_mode: ${llmMode} · adapter_mode: ${adapterMode} · execution_mode: ${execution} · live execution is never enabled`}
              className={cx(
                "inline-flex items-center gap-2 rounded-md border px-2.5 py-1 font-mono text-[10px] font-semibold tracking-[0.1em] uppercase whitespace-nowrap transition-colors",
                isLiveReadOnly
                  ? "border-emerald-400/45 bg-gradient-to-r from-emerald-500/20 to-cyan-500/15 text-emerald-100 shadow-[0_0_24px_rgba(16,185,129,0.18)]"
                  : "border-emerald-400/25 bg-emerald-500/12 text-emerald-300",
              )}
            >
              <span
                aria-hidden="true"
                className={cx(
                  "h-1.5 w-1.5 rounded-full",
                  isLiveReadOnly ? "bg-emerald-300" : "bg-emerald-400",
                )}
              />
              {isLiveReadOnly ? "LIVE READ-ONLY" : "MOCK"}
            </span>

            <span
              title={`llm_mode: ${llmMode} · separate from adapter_mode: ${adapterMode} · execution_mode: ${execution}`}
              className={cx(
                "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 font-mono text-[10px] font-medium tracking-[0.08em] uppercase whitespace-nowrap",
                llmMode === "live"
                  ? "border-violet-400/25 bg-violet-500/[0.08] text-violet-200/90"
                  : "border-white/[0.08] bg-white/[0.025] text-zinc-400",
              )}
            >
              <Cpu className="h-3 w-3 opacity-70" aria-hidden="true" />
              LLM: {llmLabel}
            </span>

            <button
              type="button"
              onClick={onRetryStatus}
              title={readyTitle}
              aria-label={`Readiness check from /readyz: ${
                loading ? "checking" : isReady ? "ready" : "not ready"
              }. Click to re-check.`}
              className="focus-ring rounded-md"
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
              title="Execution mode — no live trades, no wallet signing; receipts are DRY_RUN_ONLY"
            >
              {execution.toUpperCase()}
            </StatusBadge>
          </div>

          {/* Controls */}
          <div className="flex flex-wrap items-center gap-2">
            {requestId ? (
              <div className="flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-white/[0.025] py-1 pr-1 pl-2">
                <span className="font-mono text-[9px] tracking-[0.12em] text-zinc-500 uppercase">
                  req
                </span>
                <span
                  title={requestId}
                  className="mono-num max-w-[128px] truncate text-[10px] text-zinc-300"
                >
                  {requestId}
                </span>
                <button
                  type="button"
                  onClick={handleCopyRequestId}
                  aria-label="Copy request ID"
                  title={copiedId ? "Copied" : "Copy request ID"}
                  className={cx(
                    "focus-ring inline-flex h-6 w-6 items-center justify-center rounded border transition-colors",
                    copiedId
                      ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-300"
                      : "border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:border-cyan-400/30 hover:text-cyan-200",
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
                className="focus-ring inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-[11px] font-medium text-zinc-300 transition-colors hover:border-cyan-400/30 hover:text-cyan-200"
              >
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                Reconnect
              </button>
            ) : null}

            <ThemeToggle />

            <div className="flex items-center gap-2">
              <span className="hidden items-center gap-1 font-mono text-[9px] tracking-[0.14em] text-zinc-500 uppercase xl:inline-flex">
                <Activity className="h-3 w-3" aria-hidden="true" />
                Policy
              </span>
              <div
                role="group"
                aria-label="Policy profile"
                className="flex items-center gap-0.5 rounded-lg border border-white/[0.09] bg-surface-2/50 p-0.5"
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
                        "focus-ring rounded-md px-2 py-1.5 font-mono text-[10px] font-medium tracking-tight transition-colors",
                        active
                          ? "border border-cyan-400/25 bg-cyan-500/[0.12] text-cyan-100 shadow-[0_0_18px_rgba(34,211,238,0.08)]"
                          : "border border-transparent text-zinc-500 hover:bg-white/[0.04] hover:text-zinc-200",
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
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-white/[0.05] py-1.5 font-mono text-[10px] text-zinc-500">
          <span>
            profile: <span className="text-zinc-300">{policy}</span>
          </span>
          {selectedProfile?.description ? (
            <span className="hidden max-w-[520px] truncate font-sans text-[10px] text-zinc-500 sm:inline">
              {selectedProfile.description}
            </span>
          ) : null}
          <span className="ml-auto hidden items-center gap-1.5 sm:inline-flex">
            <Cpu className="h-3 w-3 text-zinc-500" aria-hidden="true" />
            llm: <span className="text-zinc-400">{llmMode}</span>
            <span className="text-zinc-600">/</span>
            <Server className="h-3 w-3 text-zinc-500" aria-hidden="true" />
            adapter: <span className="text-zinc-400">{adapterMode}</span>
            <span className="text-zinc-600">/</span>
            {isLiveReadOnly
              ? "Agent API dry quotes (read-only) · no live swaps"
              : "mock prices are offline placeholders"}
          </span>
        </div>
      </div>

      {!loading && ready && !ready.ready ? (
        <div
          role="alert"
          className="border-t border-rose-400/30 bg-gradient-to-r from-rose-500/15 to-rose-600/10"
        >
          <div className="mx-auto flex w-full max-w-[1440px] flex-wrap items-center gap-x-2.5 gap-y-1 px-4 py-2 text-[10px] lg:px-6">
            <span className="inline-flex items-center gap-1.5 rounded border border-rose-400/35 bg-rose-500/15 px-1.5 py-0.5 font-mono text-[10px] font-bold tracking-[0.12em] text-rose-100 uppercase">
              <ShieldAlert className="h-3 w-3" aria-hidden="true" />
              FAIL-CLOSED
            </span>
            <span className="font-mono font-semibold text-rose-100">
              /readyz returned 503 — not ready{ready.code ? ` (${ready.code})` : ""}: {failClosedDetail}
            </span>
            <span className="text-rose-200/80">{failClosedHint}</span>
          </div>
        </div>
      ) : null}
    </header>
  );
}
