import type { ReactNode } from "react";
import {
  ArrowRight,
  Check,
  FileJson,
  GitCompareArrows,
  LockKeyhole,
  Puzzle,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Wrench,
  X,
} from "lucide-react";

function VisualShell({ children }: { children: ReactNode }) {
  return (
    <div
      aria-hidden="true"
      className="relative flex h-[152px] flex-col overflow-hidden rounded-xl border border-subtle bg-canvas p-3 font-mono text-[10px] leading-relaxed"
    >
      {children}
    </div>
  );
}

function PlannerVisual() {
  return (
    <VisualShell>
      <div className="flex items-center gap-1.5 border-b border-subtle pb-2 text-[9px] tracking-[0.12em] text-muted uppercase">
        <Terminal className="h-3 w-3 text-accent" />
        planner · intent
      </div>
      <p className="mt-2 truncate text-secondary">
        <span className="text-accent">›</span> swap 100 USDC base → BNB bsc
      </p>
      <div className="mt-2 space-y-1">
        <p className="flex justify-between gap-2">
          <span className="text-muted">from</span>
          <span className="text-primary">USDC · base</span>
        </p>
        <p className="flex justify-between gap-2">
          <span className="text-muted">to</span>
          <span className="text-primary">BNB · bsc</span>
        </p>
        <p className="flex justify-between gap-2">
          <span className="text-muted">notes</span>
          <span className="text-warning">quarantined</span>
        </p>
      </div>
    </VisualShell>
  );
}

function FirewallVisual() {
  return (
    <VisualShell>
      <div className="flex items-center justify-between border-b border-subtle pb-2 text-[9px] tracking-[0.12em] text-muted uppercase">
        <span>firewall risk</span>
        <span className="badge badge-success px-1.5 py-0 text-[8px]">allow</span>
      </div>
      <div className="mt-2 flex items-baseline justify-between">
        <span className="font-mono text-xl leading-none font-semibold text-success">12</span>
        <span className="text-[9px] text-muted">/ 100</span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-elevated">
        <span className="block h-full w-[14%] rounded-full bg-success" />
      </div>
      <div className="mt-2.5 flex flex-wrap gap-1">
        {["PII 0", "INJECTION 0", "SLIPPAGE ok"].map((flag) => (
          <span
            key={flag}
            className="rounded border border-subtle bg-elevated px-1.5 py-0.5 text-[8.5px] text-secondary"
          >
            {flag}
          </span>
        ))}
      </div>
      <p className="mt-auto truncate text-[9px] text-muted">unprecise · no PII · within limits</p>
    </VisualShell>
  );
}

function ValidatorVisual() {
  const rows = [
    { id: "SLV-01", out: "101.24", tag: "selected", tone: "text-success" },
    { id: "SLV-02", out: "99.80", tag: "low privacy", tone: "text-danger" },
    { id: "SLV-03", out: "100.95", tag: "over fee cap", tone: "text-danger" },
  ];
  return (
    <VisualShell>
      <div className="flex items-center gap-1.5 border-b border-subtle pb-2 text-[9px] tracking-[0.12em] text-muted uppercase">
        <GitCompareArrows className="h-3 w-3 text-accent" />
        validator · quotes
      </div>
      <div className="mt-1.5 space-y-1">
        {rows.map((row) => (
          <p key={row.id} className="flex items-center gap-2">
            <span className="text-secondary">{row.id}</span>
            <span className="ml-auto text-primary">{row.out}</span>
            <span className={`w-[74px] text-right text-[9px] ${row.tone}`}>{row.tag}</span>
          </p>
        ))}
      </div>
      <p className="mt-auto flex items-center gap-1.5 border-t border-subtle pt-1.5 text-[9px] text-info">
        <LockKeyhole className="h-3 w-3" />
        DRY_RUN_ONLY · nothing submitted
      </p>
    </VisualShell>
  );
}

function WarnVisual() {
  return (
    <VisualShell>
      <div className="flex items-center gap-1.5 border-b border-subtle pb-2 text-[9px] tracking-[0.12em] text-warning uppercase">
        <ShieldAlert className="h-3 w-3" />
        warn gate · review diff
      </div>
      <div className="mt-2 space-y-1.5">
        <p className="flex items-center gap-1.5">
          <span className="text-muted">notes</span>
          <span className="ml-auto rounded border border-danger/25 bg-danger/10 px-1.5 py-0.5 text-[9px] text-danger line-through">
            payroll alice@…
          </span>
          <ArrowRight className="h-2.5 w-2.5 text-muted" />
          <span className="rounded border border-success/25 bg-success/10 px-1.5 py-0.5 text-[9px] text-success">
            stripped
          </span>
        </p>
        <p className="flex items-center gap-1.5">
          <span className="text-muted">amount</span>
          <span className="ml-auto rounded border border-danger/25 bg-danger/10 px-1.5 py-0.5 text-[9px] text-danger line-through">
            1337.42069
          </span>
          <ArrowRight className="h-2.5 w-2.5 text-muted" />
          <span className="rounded border border-success/25 bg-success/10 px-1.5 py-0.5 text-[9px] text-success">
            1300
          </span>
        </p>
      </div>
      <div className="mt-auto flex items-center gap-1.5 pt-2">
        <span className="inline-flex items-center gap-1 rounded-md bg-accent px-2 py-1 text-[9px] font-semibold text-on-accent">
          <Check className="h-2.5 w-2.5" />
          Approve sanitized
        </span>
        <span className="inline-flex items-center gap-1 rounded-md border border-subtle bg-elevated px-2 py-1 text-[9px] text-secondary">
          <X className="h-2.5 w-2.5" />
          Cancel
        </span>
      </div>
    </VisualShell>
  );
}

function AuditVisual() {
  return (
    <VisualShell>
      <div className="flex items-center gap-1.5 border-b border-subtle pb-2 text-[9px] tracking-[0.12em] text-muted uppercase">
        <FileJson className="h-3 w-3 text-accent" />
        audit bundle · redacted
      </div>
      <div className="mt-2 space-y-1">
        <p className="flex justify-between gap-2">
          <span className="text-muted">&quot;pii&quot;</span>
          <span className="text-success">&quot;none&quot;</span>
        </p>
        <p className="flex justify-between gap-2">
          <span className="text-muted">&quot;secrets&quot;</span>
          <span className="text-success">&quot;none&quot;</span>
        </p>
        <p className="flex justify-between gap-2">
          <span className="text-muted">&quot;receipt&quot;</span>
          <span className="text-info">&quot;DRY_RUN_ONLY&quot;</span>
        </p>
      </div>
      <div className="mt-auto flex items-center gap-1.5 pt-2">
        {["PASS", ".md", ".json"].map((chip) => (
          <span
            key={chip}
            className="rounded border border-subtle bg-elevated px-1.5 py-0.5 text-[9px] text-secondary"
          >
            {chip}
          </span>
        ))}
        <span className="ml-auto inline-flex items-center gap-1 text-[9px] text-success">
          <ShieldCheck className="h-3 w-3" />
          clean
        </span>
      </div>
    </VisualShell>
  );
}

function ExtensionVisual() {
  return (
    <VisualShell>
      <div className="flex items-center justify-between border-b border-subtle pb-2">
        <span className="flex items-center gap-1.5 text-[10px] font-semibold text-primary">
          <Puzzle className="h-3 w-3 text-accent" />
          Trivium
        </span>
        <span className="inline-flex items-center gap-1 rounded-full border border-success/30 bg-success/10 px-1.5 py-0.5 text-[8px] font-semibold tracking-wide text-success uppercase">
          <span className="h-1 w-1 rounded-full bg-success" />
          online
        </span>
      </div>
      <p className="mt-2 line-clamp-2 text-[9.5px] text-muted">
        Swap 100 USDC (Base) to BNB (BSC) privately
      </p>
      <div className="mt-2 flex flex-wrap gap-1">
        <span className="rounded border border-danger/25 bg-danger/10 px-1.5 py-0.5 text-[8.5px] text-danger">
          BNB Fingerprint → BLOCK
        </span>
        <span className="rounded border border-danger/25 bg-danger/10 px-1.5 py-0.5 text-[8.5px] text-danger">
          Prompt Injection → BLOCK
        </span>
      </div>
      <p className="mt-auto truncate text-[9px] text-muted">
        storage + 127.0.0.1:8765 only · v1.1.0
      </p>
    </VisualShell>
  );
}

const FEATURES: {
  title: string;
  body: string;
  icon: typeof Shield;
  visual: ReactNode;
}[] = [
  {
    title: "Deterministic Planner",
    body: "Turns natural language or raw JSON into a strict Intent with canonical chain ids. Free-text notes are quarantined as data — never parsed into parameters.",
    icon: Terminal,
    visual: <PlannerVisual />,
  },
  {
    title: "Firewall risk review",
    body: "Scores prompt injection, PII, fingerprintable amounts, slippage and limits before any quote is fetched. Unknown or malformed input fails closed to WARN or BLOCK.",
    icon: Shield,
    visual: <FirewallVisual />,
  },
  {
    title: "Quote Validator",
    body: "Compares solver quotes, rejects every threshold breach and selects the highest valid output. Produces a labelled DRY_RUN_ONLY receipt — never a live submission.",
    icon: GitCompareArrows,
    visual: <ValidatorVisual />,
  },
  {
    title: "Human-in-the-loop WARN gate",
    body: "When risk needs a human, the Firewall returns an auto-sanitized intent and a field-by-field diff. Nothing is fetched or submitted until you approve or cancel.",
    icon: Wrench,
    visual: <WarnVisual />,
  },
  {
    title: "Redacted audit trail",
    body: "Every trace, receipt and export is redacted before it leaves Python. Download audit bundles as .md or .json built only from the already-redacted response.",
    icon: FileJson,
    visual: <AuditVisual />,
  },
  {
    title: "Chrome sidecar extension",
    body: "A Manifest V3 popup wraps your local backend with quick BSC test prompts, the three policy profiles and one-click copying of the sanitized safe prompt.",
    icon: Puzzle,
    visual: <ExtensionVisual />,
  },
];

export function FeatureGrid() {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {FEATURES.map((feature) => {
        const Icon = feature.icon;
        return (
          <article key={feature.title} className="feature-card flex flex-col p-4 sm:p-5">
            {feature.visual}
            <div className="mt-4 flex items-center gap-2">
              <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg border border-subtle bg-elevated text-accent">
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
              <h3 className="text-[15px] font-semibold tracking-tight text-primary">
                {feature.title}
              </h3>
            </div>
            <p className="mt-2 text-[13px] leading-relaxed text-secondary">{feature.body}</p>
          </article>
        );
      })}
    </div>
  );
}
