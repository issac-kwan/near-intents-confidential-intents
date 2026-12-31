import {
  Activity,
  ArrowLeftRight,
  ArrowRight,
  FileJson,
  GitCompareArrows,
  Hexagon,
  LockKeyhole,
  Search,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { cx } from "@/lib/cn";

const NAV_ITEMS = [
  { label: "Pipeline", icon: Activity, active: true },
  { label: "Scenarios", icon: Sparkles, active: false },
  { label: "Quote review", icon: GitCompareArrows, active: false },
  { label: "Audit export", icon: FileJson, active: false },
];

type StageStatus = "success" | "danger" | "info";

const STAGES: { step: string; name: string; detail: string; status: string; tone: StageStatus }[] = [
  {
    step: "01",
    name: "Planner",
    detail: "Intent extracted · notes quarantined as data",
    status: "PARSED",
    tone: "success",
  },
  {
    step: "02",
    name: "Firewall",
    detail: "Risk 12/100 · injection, PII, limits checks",
    status: "ALLOW",
    tone: "success",
  },
  {
    step: "03",
    name: "Validator",
    detail: "3 quotes evaluated · highest valid output selected",
    status: "SELECTED",
    tone: "success",
  },
  {
    step: "04",
    name: "Receipt",
    detail: "dry_run: true · live: false · nothing submitted",
    status: "DRY_RUN_ONLY",
    tone: "info",
  },
];

const TONE_BADGE: Record<StageStatus, string> = {
  success: "badge-success",
  danger: "badge-danger",
  info: "badge-info",
};

export function ConsolePreview() {
  return (
    <div
      role="img"
      aria-label="Illustrative Trivium console preview: a 100 USDC swap from Base to BSC passes through Planner, Firewall and Validator, returning ALLOW with a dry-run-only receipt, risk score 12 out of 100 and three redactions."
      className="window-glow animate-fade-up overflow-hidden rounded-2xl bg-surface"
    >
      {/* Window chrome */}
      <div className="flex items-center gap-3 border-b border-subtle bg-canvas/60 px-4 py-2.5">
        <div className="flex items-center gap-1.5" aria-hidden="true">
          <span className="h-2.5 w-2.5 rounded-full bg-danger/60" />
          <span className="h-2.5 w-2.5 rounded-full bg-warning/60" />
          <span className="h-2.5 w-2.5 rounded-full bg-success/60" />
        </div>
        <div className="flex items-center gap-1.5 font-mono text-[11px]">
          <span className="grid h-[19px] w-[19px] place-items-center rounded-[5px] bg-accent/15 text-accent">
            <ShieldCheck className="h-3 w-3" aria-hidden="true" />
          </span>
          <span className="font-medium text-secondary">trivium</span>
          <span className="text-muted">/</span>
          <span className="text-muted">console</span>
        </div>
        <div className="ml-auto hidden items-center gap-2 rounded-lg border border-subtle bg-elevated px-2.5 py-1 font-mono text-[10px] text-muted sm:flex">
          <Search className="h-3 w-3" aria-hidden="true" />
          <span>Search scenarios…</span>
          <span className="ml-6 rounded border border-subtle px-1 text-[9px] tracking-wide">⌘K</span>
        </div>
      </div>

      <div className="flex min-h-[430px]">
        {/* Sidebar */}
        <aside className="hidden w-48 shrink-0 flex-col gap-4 border-r border-subtle bg-canvas/50 p-3 sm:flex lg:w-52 lg:p-4">
          <div className="flex items-center justify-between rounded-lg border border-subtle bg-elevated px-2.5 py-2 text-[11px] font-medium text-primary">
            <span className="inline-flex items-center gap-1.5">
              <Hexagon className="h-3.5 w-3.5 text-warning" aria-hidden="true" />
              BNB × NEAR
            </span>
            <span className="text-muted" aria-hidden="true">⌄</span>
          </div>

          <div className="flex flex-col gap-0.5">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <span
                  key={item.label}
                  className={cx(
                    "flex items-center gap-2 rounded-md px-2.5 py-1.5 text-[12px]",
                    item.active
                      ? "bg-accent/10 font-medium text-accent"
                      : "text-muted",
                  )}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  {item.label}
                </span>
              );
            })}
          </div>

          <div className="mt-auto flex flex-col gap-1">
            <span className="px-2.5 pb-1 font-mono text-[9px] tracking-[0.14em] text-muted uppercase">
              Routes
            </span>
            <span className="flex items-center gap-2 px-2.5 py-1 text-[11px] text-secondary">
              <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />
              Base → BSC
            </span>
            <span className="flex items-center gap-2 px-2.5 py-1 text-[11px] text-muted">
              <span className="h-1.5 w-1.5 rounded-full bg-muted/50" aria-hidden="true" />
              BSC → BNB
            </span>
            <span className="flex items-center gap-2 px-2.5 py-1 text-[11px] text-muted">
              <span className="h-1.5 w-1.5 rounded-full bg-muted/50" aria-hidden="true" />
              NEAR Intents
            </span>
          </div>
        </aside>

        {/* Main panel */}
        <div className="flex min-w-0 flex-1 flex-col gap-3 p-4 lg:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[15px] font-semibold tracking-tight text-primary sm:text-base">
                Pipeline · 100 USDC (Base) → BNB (BSC)
              </p>
              <p className="mt-0.5 font-mono text-[10.5px] text-muted">
                Run #a7c3e1 · policy balanced_defi · dry-run only
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span className="badge badge-success">
                <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />
                ALLOW
              </span>
              <span className="hidden rounded-md border border-subtle px-2 py-1 font-mono text-[10px] text-muted sm:inline">
                #a7c3e1
              </span>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {[
              { label: "Risk score", value: "12/100" },
              { label: "Latency", value: "0.42s" },
              { label: "Redactions", value: "3" },
            ].map((metric) => (
              <div
                key={metric.label}
                className="rounded-lg border border-subtle bg-elevated/60 p-2.5 lg:p-3"
              >
                <span className="block text-[10px] text-muted">{metric.label}</span>
                <span className="mono-num mt-0.5 block font-mono text-sm font-semibold text-primary sm:text-base">
                  {metric.value}
                </span>
              </div>
            ))}
          </div>

          <div className="overflow-hidden rounded-lg border border-subtle bg-canvas/40">
            <div className="flex items-center gap-3 border-b border-subtle px-3 py-1.5 font-mono text-[9px] tracking-[0.12em] text-muted uppercase">
              <span className="w-5" />
              <span className="flex-1">stage</span>
              <span>status</span>
            </div>
            {STAGES.map((stage) => (
              <div
                key={stage.step}
                className="flex items-center gap-3 border-b border-subtle px-3 py-2 last:border-b-0"
              >
                <span className="mono-num w-5 shrink-0 font-mono text-[10px] text-muted">
                  {stage.step}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12px] font-medium text-primary">
                    {stage.name}
                  </span>
                  <span className="hidden truncate font-mono text-[10px] text-muted md:block">
                    {stage.detail}
                  </span>
                </span>
                <span
                  className={cx(
                    "shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-[9px] font-semibold tracking-[0.06em] uppercase",
                    TONE_BADGE[stage.tone],
                  )}
                >
                  {stage.status}
                </span>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-subtle bg-elevated/60 px-3 py-2 font-mono text-[10px] text-muted">
            <span className="inline-flex items-center gap-1.5 text-success">
              <LockKeyhole className="h-3 w-3" aria-hidden="true" />
              DRY_RUN_ONLY receipt
            </span>
            <span className="hidden text-muted/50 sm:inline" aria-hidden="true">·</span>
            <span className="hidden sm:inline">no wallet signing · no funds moved</span>
            <span className="ml-auto hidden items-center gap-1.5 lg:inline-flex">
              <ArrowLeftRight className="h-3 w-3" aria-hidden="true" />
              USDC → BNB
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
