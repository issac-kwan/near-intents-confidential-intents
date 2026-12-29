"use client";

import { useEffect, useRef, useState } from "react";
import {
  Activity,
  Check,
  Copy,
  Cpu,
  Hexagon,
  LockKeyhole,
  RefreshCw,
  Server,
  ShieldCheck,
} from "lucide-react";
import { StatusBadge } from "@/components/StatusBadge";
import { copyToClipboard } from "@/lib/clipboard";
import { cx } from "@/lib/cn";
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
  const adapterMode = config?.mode.adapter ?? ready?.mode?.adapter ?? "unknown";
  const execution = config?.mode.execution ?? ready?.mode?.execution ?? "dry_run_only";
  const isLiveReadOnly =
    llmMode === "live" || adapterMode === "agent_api_dry_run" || adapterMode.startsWith("agent_api");
  const isReady = Boolean(ready?.ready);
  const readyReasons = ready?.adapter?.reasons ?? [];
  const readyTitle = ready
    ? ready.ready
      ? "Backend readiness check passed (local adapter config). Click to re-check /readyz."
      : `Not ready: ${readyReasons.length ? readyReasons.join(", ") : "adapter check failed"}`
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
          <div className="flex min-w-0 items-center gap-3">
            <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-cyan-400/25 bg-[linear-gradient(145deg,rgba(34,211,238,0.18),rgba(9,13,21,0.9)_55%,rgba(139,92,246,0.2))] shadow-[0_0_32px_rgba(34,211,238,0.14)]">
              <ShieldCheck className="h-5 w-5 text-cyan-300" aria-hidden="true" />
              <span
                aria-hidden="true"
                className="absolute -right-0.5 -bottom-0.5 h-2 w-2 rounded-full border border-[#05070c] bg-emerald-400"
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

          {/* Signals */}
          <div className="flex flex-1 flex-wrap items-center gap-2 lg:justify-center">
            <span
              title={`BNB Chain / BSC support · verified preflight assets: ${bscAssetSymbols}`}
              className="inline-flex items-center gap-1.5 rounded-md border border-amber-400/25 bg-amber-400/[0.08] px-2 py-1 font-mono text-[10px] font-semibold tracking-[0.08em] text-amber-200 uppercase whitespace-nowrap"
            >
              <Hexagon className="h-3 w-3 fill-amber-400/20 text-amber-300" aria-hidden="true" />
              BNB Chain / BSC
              <span className="ml-0.5 hidden rounded border border-amber-400/20 bg-amber-400/10 px-1 py-px text-[9px] font-medium text-amber-200/80 sm:inline">
                {bscAssetCount} preflight assets
              </span>
            </span>

            <span
              title={`llm_mode: ${llmMode} · adapter_mode: ${adapterMode} · live execution is never enabled`}
              className="inline-flex items-center gap-2 rounded-md border border-white/[0.09] bg-black/30 px-1 py-1 font-mono text-[10px] font-semibold tracking-[0.08em] uppercase"
            >
              <span
                className={cx(
                  "rounded px-1.5 py-0.5 transition-colors",
                  !isLiveReadOnly
                    ? "border border-emerald-400/25 bg-emerald-500/[0.12] text-emerald-300"
                    : "text-zinc-600",
                )}
              >
                Mock
              </span>
              <span
                className={cx(
                  "rounded px-1.5 py-0.5 transition-colors",
                  isLiveReadOnly
                    ? "border border-violet-400/25 bg-violet-500/[0.14] text-violet-200"
                    : "text-zinc-600",
                )}
              >
                Live read-only
              </span>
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
                <span className="font-mono text-[9px] tracking-[0.12em] text-zinc-600 uppercase">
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

            <div className="flex items-center gap-2">
              <span className="hidden items-center gap-1 font-mono text-[9px] tracking-[0.14em] text-zinc-600 uppercase xl:inline-flex">
                <Activity className="h-3 w-3" aria-hidden="true" />
                Policy
              </span>
              <div
                role="group"
                aria-label="Policy profile"
                className="flex items-center gap-0.5 rounded-lg border border-white/[0.09] bg-black/30 p-0.5"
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
            <Cpu className="h-3 w-3 text-zinc-600" aria-hidden="true" />
            llm: <span className="text-zinc-400">{llmMode}</span>
            <span className="text-zinc-700">/</span>
            <Server className="h-3 w-3 text-zinc-600" aria-hidden="true" />
            adapter: <span className="text-zinc-400">{adapterMode}</span>
            <span className="text-zinc-700">/</span>
            mock prices are offline placeholders
          </span>
        </div>
      </div>

      {!loading && ready && !ready.ready ? (
        <div className="border-t border-amber-400/10 bg-amber-500/[0.04]">
          <div className="mx-auto flex w-full max-w-[1440px] flex-wrap items-center gap-x-2 gap-y-1 px-4 py-1.5 font-mono text-[10px] text-amber-200/80 lg:px-6">
            <span className="tracking-wider text-amber-300/90 uppercase">readiness</span>
            <span>
              /readyz returned not ready
              {readyReasons.length ? `: ${readyReasons.join(", ")}` : ""}
            </span>
          </div>
        </div>
      ) : null}
    </header>
  );
}
