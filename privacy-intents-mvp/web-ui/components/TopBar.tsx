"use client";

import {
  Activity,
  ChevronDown,
  Cpu,
  Lock,
  RefreshCw,
  Server,
  ShieldCheck,
} from "lucide-react";
import { StatusBadge } from "@/components/StatusBadge";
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
}: {
  config: ConfigPayload | null;
  ready: ReadyPayload | null;
  profiles: ProfileOption[];
  loading: boolean;
  statusError: boolean;
  policy: string;
  onPolicyChange: (policy: string) => void;
  onRetryStatus: () => void;
}) {
  const llmMode = config?.mode.llm ?? ready?.mode?.llm ?? "unknown";
  const adapterMode = config?.mode.adapter ?? ready?.mode?.adapter ?? "unknown";
  const execution = config?.mode.execution ?? ready?.mode?.execution ?? "dry_run_only";
  const isReady = Boolean(ready?.ready);
  const readyReasons = ready?.adapter?.reasons ?? [];
  const readyTitle = ready
    ? ready.ready
      ? "Backend readiness check passed (local adapter config)."
      : `Not ready: ${readyReasons.length ? readyReasons.join(", ") : "adapter check failed"}`
    : "Readiness status unavailable.";

  const selectedProfile = profiles.find((profile) => profile.name === policy);

  return (
    <header className="sticky top-0 z-40 border-b border-white/[0.06] bg-[#070a11]/85 backdrop-blur-xl">
      <div className="mx-auto flex w-full max-w-[1440px] flex-wrap items-center justify-between gap-x-6 gap-y-4 px-4 py-4 lg:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-cyan-400/25 bg-gradient-to-br from-cyan-500/20 via-cyan-500/5 to-indigo-500/20 shadow-[0_0_28px_rgba(34,211,238,0.12)]">
            <ShieldCheck className="h-5 w-5 text-cyan-300" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-[15px] font-semibold tracking-tight text-zinc-50 sm:text-base">
              Confidential Intents Guard
            </h1>
            <p className="text-[11px] tracking-wide text-zinc-400 sm:text-xs">
              BNB Privacy Hackathon · NEAR Intents
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge
            tone={loading ? "amber" : isReady ? "emerald" : "rose"}
            dot
            pulse={loading}
            title={readyTitle}
          >
            {loading ? "Connecting" : isReady ? "Ready" : "Not ready"}
          </StatusBadge>
          <StatusBadge
            tone="cyan"
            icon={<Cpu className="h-3 w-3" aria-hidden="true" />}
            title="llm_mode from /api/config (and /readyz)"
          >
            <span className="font-mono normal-case tracking-normal">llm_mode: {llmMode}</span>
          </StatusBadge>
          <StatusBadge
            tone="indigo"
            icon={<Server className="h-3 w-3" aria-hidden="true" />}
            title="adapter_mode from /api/config (and /readyz)"
          >
            <span className="font-mono normal-case tracking-normal">
              adapter_mode: {adapterMode}
            </span>
          </StatusBadge>
          <StatusBadge
            tone="amber"
            icon={<Lock className="h-3 w-3" aria-hidden="true" />}
            title="Execution mode — no live trades or wallet signing"
          >
            <span className="font-mono normal-case tracking-normal">
              {execution.toUpperCase()}
            </span>
          </StatusBadge>
        </div>

        <div className="flex items-center gap-3">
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
          <div className="flex items-center gap-2.5">
            <label
              htmlFor="policy-profile"
              className="hidden items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.12em] text-zinc-500 sm:inline-flex"
            >
              <Activity className="h-3 w-3" aria-hidden="true" />
              Policy
            </label>
            <div className="relative">
              <select
                id="policy-profile"
                value={policy}
                onChange={(event) => onPolicyChange(event.target.value)}
                title={selectedProfile?.description ?? "Policy profile"}
                className="focus-ring min-w-[168px] appearance-none rounded-lg border border-white/10 bg-[#0b1019] py-2 pr-8 pl-3 font-mono text-xs text-zinc-100 transition-colors hover:border-cyan-400/30"
              >
                {profiles.map((profile) => (
                  <option key={profile.name} value={profile.name}>
                    {profile.name}
                  </option>
                ))}
              </select>
              <ChevronDown
                className="pointer-events-none absolute top-1/2 right-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500"
                aria-hidden="true"
              />
            </div>
          </div>
        </div>
      </div>
      {!loading && ready && !ready.ready ? (
        <div className="border-t border-amber-400/10 bg-amber-500/[0.04]">
          <div className="mx-auto flex w-full max-w-[1440px] flex-wrap items-center gap-x-2 gap-y-1 px-4 py-1.5 text-[11px] text-amber-200/80 lg:px-6">
            <span className="font-mono uppercase tracking-wider text-amber-300/90">
              readiness
            </span>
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
