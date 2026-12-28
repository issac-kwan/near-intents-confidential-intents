"use client";

import { useRef, type KeyboardEvent } from "react";
import {
  Bug,
  Fingerprint,
  Loader2,
  Mail,
  MessageSquareWarning,
  Play,
  ShieldCheck,
  Sparkles,
  Terminal,
} from "lucide-react";
import { cx } from "@/lib/cn";
import { PRESETS, type Preset, type PresetIcon } from "@/lib/presets";

const PRESET_ICONS: Record<PresetIcon, typeof ShieldCheck> = {
  shield: ShieldCheck,
  fingerprint: Fingerprint,
  injection: MessageSquareWarning,
  pii: Mail,
  honeypot: Bug,
};

const TONE_DOT: Record<Preset["tone"], string> = {
  emerald: "bg-emerald-400",
  amber: "bg-amber-400",
  rose: "bg-rose-400",
  cyan: "bg-cyan-400",
  indigo: "bg-indigo-400",
};

export function Composer({
  value,
  onChange,
  onRun,
  running,
}: {
  value: string;
  onChange: (value: string) => void;
  onRun: () => void;
  running: boolean;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const activePreset = PRESETS.find((preset) => preset.prompt === value);
  const looksLikeJson = value.trimStart().startsWith("{");

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      if (!running) onRun();
    }
  }

  function applyPreset(preset: Preset) {
    onChange(preset.prompt);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  return (
    <section
      aria-labelledby="composer-heading"
      className="relative overflow-hidden rounded-2xl border border-white/[0.07] bg-zinc-950/65 shadow-2xl shadow-black/40 backdrop-blur-sm"
    >
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-cyan-400/45 to-transparent"
        aria-hidden="true"
      />
      <div className="p-4 sm:p-5 lg:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5 flex h-7 w-7 items-center justify-center rounded-lg border border-cyan-400/20 bg-cyan-500/10">
              <Terminal className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
            </div>
            <div>
              <h2
                id="composer-heading"
                className="text-sm font-semibold tracking-tight text-zinc-100"
              >
                Command Composer
              </h2>
              <p className="text-xs text-zinc-500">
                Natural language or raw JSON intent · trials run against the dry-run backend
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.06] bg-white/[0.02] px-2 py-1 font-mono text-[10px] text-zinc-500">
            <Sparkles className="h-3 w-3 text-cyan-400/70" aria-hidden="true" />
            attack / defend presets
          </span>
        </div>

        <div className="mt-4 flex flex-wrap gap-2" aria-label="Preset commands">
          {PRESETS.map((preset) => {
            const Icon = PRESET_ICONS[preset.icon];
            const active = activePreset?.id === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                title={preset.description}
                onClick={() => applyPreset(preset)}
                disabled={running}
                aria-pressed={active}
                className={cx(
                  "focus-ring group inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11px] font-medium transition-all disabled:cursor-not-allowed disabled:opacity-50",
                  active
                    ? "border-cyan-400/45 bg-cyan-500/[0.12] text-cyan-100 shadow-[0_0_18px_rgba(34,211,238,0.08)]"
                    : "border-white/[0.08] bg-white/[0.02] text-zinc-300 hover:border-white/20 hover:bg-white/[0.05] hover:text-zinc-100",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cx("h-1.5 w-1.5 rounded-full", TONE_DOT[preset.tone])}
                />
                <Icon className="h-3.5 w-3.5 opacity-80" aria-hidden="true" />
                {preset.label}
              </button>
            );
          })}
        </div>

        <p className="mt-2.5 min-h-[16px] text-[11px] leading-relaxed text-zinc-500">
          {activePreset ? (
            <>
              <span className="font-medium text-zinc-300">{activePreset.label}:</span>{" "}
              {activePreset.description}
            </>
          ) : (
            "Custom command — enter a swap request or a JSON object with from_token, to_token and amount."
          )}
        </p>

        <div className="mt-3">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <label
              htmlFor="command-input"
              className="text-[11px] font-medium uppercase tracking-[0.12em] text-zinc-500"
            >
              Swap request
            </label>
            {looksLikeJson ? (
              <span className="rounded border border-indigo-400/20 bg-indigo-500/10 px-1.5 py-0.5 font-mono text-[10px] text-indigo-300">
                JSON intent
              </span>
            ) : (
              <span className="font-mono text-[10px] text-zinc-600">
                {value.length} chars
              </span>
            )}
          </div>
          <div className="relative">
            <textarea
              ref={textareaRef}
              id="command-input"
              value={value}
              onChange={(event) => onChange(event.target.value)}
              onKeyDown={handleKeyDown}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              rows={4}
              placeholder="Swap 100 USDC to BNB privately — or paste a raw JSON intent"
              aria-describedby="composer-hint"
              className="focus-ring thin-scrollbar block min-h-[132px] w-full resize-y rounded-xl border border-white/[0.08] bg-[#070b13]/90 p-3.5 font-mono text-[13px] leading-relaxed text-zinc-100 placeholder:text-zinc-600 transition-colors hover:border-white/[0.14] focus:border-cyan-400/50"
            />
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <p id="composer-hint" className="text-[11px] text-zinc-500">
            <kbd className="rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
              ⌘/Ctrl + Enter
            </kbd>{" "}
            runs the pipeline · outputs are redacted before reaching the browser
          </p>
          <button
            type="button"
            onClick={onRun}
            disabled={running}
            aria-busy={running}
            className="focus-ring inline-flex min-w-[148px] items-center justify-center gap-2 rounded-xl border border-cyan-400/35 bg-gradient-to-r from-cyan-500/20 to-indigo-500/20 px-4 py-2.5 text-sm font-semibold text-cyan-50 shadow-[0_0_28px_rgba(34,211,238,0.10)] transition-all hover:border-cyan-300/50 hover:from-cyan-500/30 hover:to-indigo-500/30 disabled:cursor-not-allowed disabled:opacity-55"
          >
            {running ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                Running…
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                Run pipeline
              </>
            )}
          </button>
        </div>
      </div>
    </section>
  );
}
