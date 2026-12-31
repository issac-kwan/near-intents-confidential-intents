"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import {
  ArrowLeftRight,
  Braces,
  Bug,
  Check,
  Fingerprint,
  Loader2,
  Mail,
  MessageSquareWarning,
  Play,
  Sparkles,
  Terminal,
} from "lucide-react";
import { StatusBadge } from "@/components/StatusBadge";
import { cx } from "@/lib/cn";
import {
  PRESETS,
  RAW_INTENT_TEMPLATE,
  type Preset,
  type PresetIcon,
  type PresetTone,
} from "@/lib/presets";

const PRESET_ICONS: Record<PresetIcon, typeof ArrowLeftRight> = {
  swap: ArrowLeftRight,
  fingerprint: Fingerprint,
  injection: MessageSquareWarning,
  pii: Mail,
  honeypot: Bug,
};

const TONE_STYLES: Record<
  PresetTone,
  { icon: string; active: string; badge: "emerald" | "amber" | "rose" | "cyan" | "violet" }
> = {
  emerald: {
    icon: "text-success",
    active: "border-success/50 bg-success/10",
    badge: "emerald",
  },
  amber: {
    icon: "text-warning",
    active: "border-warning/50 bg-warning/10",
    badge: "amber",
  },
  rose: {
    icon: "text-danger",
    active: "border-danger/50 bg-danger/10",
    badge: "rose",
  },
  cyan: {
    icon: "text-accent",
    active: "border-accent/50 bg-accent/10",
    badge: "cyan",
  },
  violet: {
    icon: "text-info",
    active: "border-info/50 bg-info/10",
    badge: "violet",
  },
};

const OUTCOME_TONE: Record<Preset["outcome"], "emerald" | "amber" | "rose"> = {
  ALLOW: "emerald",
  WARN: "amber",
  BLOCK: "rose",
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
  const naturalRef = useRef<string>(PRESETS[0].prompt);
  const rawRef = useRef<string>(RAW_INTENT_TEMPLATE);
  const [mode, setMode] = useState<"natural" | "json">(() =>
    value.trimStart().startsWith("{") ? "json" : "natural",
  );

  const activePreset = PRESETS.find((preset) => preset.prompt === value.trim());
  const looksLikeJson = value.trimStart().startsWith("{");

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      if (!running) onRun();
    }
  }

  function applyPreset(preset: Preset) {
    const isJson = preset.prompt.trimStart().startsWith("{");
    setMode(isJson ? "json" : "natural");
    if (isJson) {
      rawRef.current = preset.prompt;
    } else {
      naturalRef.current = preset.prompt;
    }
    onChange(preset.prompt);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  function switchMode(next: "natural" | "json") {
    if (next === mode) return;
    if (next === "json") {
      if (!looksLikeJson) naturalRef.current = value;
      const draft = rawRef.current.trim() ? rawRef.current : RAW_INTENT_TEMPLATE;
      onChange(draft);
    } else {
      if (looksLikeJson) rawRef.current = value;
      const draft = naturalRef.current.trim() ? naturalRef.current : PRESETS[0].prompt;
      onChange(draft);
    }
    setMode(next);
  }

  return (
    <section
      aria-labelledby="composer-heading"
      className="console-panel relative overflow-hidden rounded-xl"
    >
      <div className="top-sheen pointer-events-none absolute inset-x-0 top-0 h-px" aria-hidden="true" />

      {/* Scenario Lab */}
      <div className="border-b border-subtle p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5 flex h-7 w-7 items-center justify-center rounded-md border border-accent/20 bg-accent/10">
              <Sparkles className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            </div>
            <div>
              <h2
                id="composer-heading"
                className="text-sm font-semibold tracking-tight text-primary"
              >
                Scenario Lab
              </h2>
              <p className="mt-0.5 text-[11px] text-muted">
                Pick an attack / defence scenario on BNB Chain (BSC) · every run stays dry-run only
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="route-chip rounded-md px-2 py-1 font-mono text-[10px] text-secondary">
              BNB · WBNB→BNB
            </span>
            <span className="route-chip rounded-md px-2 py-1 font-mono text-[10px] text-secondary">
              USDT / USDC on BSC
            </span>
            <span className="route-chip rounded-md px-2 py-1 font-mono text-[10px] text-secondary">
              Base ↔ BSC
            </span>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          {PRESETS.map((preset) => {
            const Icon = PRESET_ICONS[preset.icon];
            const tone = TONE_STYLES[preset.tone];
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
                  "focus-ring group relative flex flex-col gap-2 overflow-hidden rounded-xl border p-3 text-left transition-all disabled:cursor-not-allowed disabled:opacity-50",
                  active
                    ? tone.active
                    : "border-default bg-canvas/50 hover:border-strong hover:bg-elevated",
                )}
              >
                <span className="relative flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className={cx(
                        "inline-flex h-6 w-6 items-center justify-center rounded border border-default bg-canvas",
                        tone.icon,
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                    {active ? (
                      <span className="inline-flex items-center gap-1 font-mono text-[9px] tracking-wider text-accent uppercase">
                        <Check className="h-3 w-3" aria-hidden="true" />
                        loaded
                      </span>
                    ) : null}
                  </span>
                  <StatusBadge tone={OUTCOME_TONE[preset.outcome]}>{preset.outcome}</StatusBadge>
                </span>

                <span className="relative block text-[12px] leading-snug font-semibold text-primary">
                  {preset.label}
                </span>

                <span className="relative flex flex-wrap items-center gap-1">
                  <span className="route-chip mono-num rounded px-1.5 py-0.5 text-[9px] text-secondary">
                    {preset.pair}
                  </span>
                  <span className="rounded border border-warning/20 bg-warning/10 px-1.5 py-0.5 font-mono text-[9px] text-warning">
                    {preset.chains}
                  </span>
                </span>

                <span className="relative line-clamp-2 block text-[10px] leading-relaxed text-muted">
                  {preset.description}
                </span>
                <span className="relative mt-auto block font-mono text-[9px] tracking-wide text-muted uppercase transition-colors group-hover:text-secondary">
                  {preset.mechanic}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Command editor */}
      <div className="p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Terminal className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <label
              htmlFor="command-input"
              className="font-mono text-[10px] font-semibold tracking-[0.14em] text-secondary uppercase"
            >
              Command composer
            </label>
          </div>
          <div
            role="group"
            aria-label="Input mode"
            className="flex items-center gap-0.5 rounded-md border border-default bg-canvas p-0.5"
          >
            <button
              type="button"
              onClick={() => switchMode("natural")}
              aria-pressed={mode === "natural"}
              disabled={running}
              className={cx(
                "focus-ring rounded px-2 py-1 font-mono text-[10px] transition-colors disabled:opacity-50",
                mode === "natural"
                  ? "bg-accent/10 text-accent"
                  : "text-muted hover:text-secondary",
              )}
            >
              Natural language
            </button>
            <button
              type="button"
              onClick={() => switchMode("json")}
              aria-pressed={mode === "json"}
              disabled={running}
              className={cx(
                "focus-ring inline-flex items-center gap-1 rounded px-2 py-1 font-mono text-[10px] transition-colors disabled:opacity-50",
                mode === "json"
                  ? "bg-info/10 text-info"
                  : "text-muted hover:text-secondary",
              )}
            >
              <Braces className="h-3 w-3" aria-hidden="true" />
              Raw JSON
            </button>
          </div>
        </div>

        <p className="mt-2 text-[11px] leading-relaxed text-muted">
          {activePreset ? (
            <>
              <span className="font-medium text-secondary">{activePreset.label}</span>
              <span className="mx-1.5 text-muted">·</span>
              {activePreset.description}
            </>
          ) : mode === "json" ? (
            "Raw JSON intent — from_token, to_token, amount; optional from_chain / to_chain (base, bsc, near, eth, btc, sol)."
          ) : (
            "Custom command — try “Swap 100 USDT (BSC) to BNB (BSC) privately” or “Swap 50 USDC on BSC to WBNB privately”."
          )}
        </p>

        <div className="relative mt-3">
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
            placeholder={
              mode === "json"
                ? '{ "from_token": "USDT", "from_chain": "bsc", "to_token": "BNB", "to_chain": "bsc", "amount": "100", "notes": "" }'
                : "Swap 100 USDT (BSC) to BNB (BSC) privately"
            }
            aria-describedby="composer-hint"
            className={cx(
              "focus-ring thin-scrollbar terminal-grid block min-h-[124px] w-full resize-y rounded-lg border bg-canvas py-3.5 pr-16 pl-3.5 font-mono text-[13px] leading-relaxed text-primary placeholder:text-muted transition-colors",
              mode === "json" ? "border-info/30" : "border-default",
            )}
          />
          <span className="pointer-events-none absolute top-2.5 right-3 font-mono text-[9px] tracking-wider text-muted uppercase">
            {mode === "json" || looksLikeJson ? "json intent" : `${value.length} chars`}
          </span>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <p id="composer-hint" className="text-[11px] text-muted">
            <kbd className="rounded border border-default bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-secondary">
              ⌘/Ctrl + Enter
            </kbd>{" "}
            runs the pipeline · responses are redacted before reaching the browser
          </p>
          <button
            type="button"
            onClick={onRun}
            disabled={running}
            aria-busy={running}
            className="btn btn-primary focus-ring min-w-[190px] px-5 py-2.5 text-[13px]"
          >
            {running ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                Running…
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                Run dry-run pipeline
              </>
            )}
          </button>
        </div>
      </div>
    </section>
  );
}
