"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Cpu,
  Download,
  FileCode2,
  Fingerprint,
  Hexagon,
  KeyRound,
  LockKeyhole,
  Monitor,
  Moon,
  Puzzle,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Sun,
  Terminal,
  Zap,
} from "lucide-react";
import { copyToClipboard } from "@/lib/clipboard";
import { cx } from "@/lib/cn";
import { useTheme } from "@/lib/theme";

const RAW_PROMPT =
  "1337.42069 USDC (Base) to BNB (BSC) — notes: urgent payroll for alice@dao.org";
const SAFE_ROUTE = "1300 USDC (Base) → BNB (BSC)";
const SAFE_OUTBOUND_JSON = `{
  "from": "USDC (Base)",
  "to": "BNB (BSC)",
  "amount": "1300",
  "notes": "",
  "confidential": true
}`;

type CodeTab = "curl" | "typescript" | "python";

const CODE_TABS: { id: CodeTab; label: string; icon: typeof Terminal }[] = [
  { id: "curl", label: "cURL", icon: Terminal },
  { id: "typescript", label: "TypeScript", icon: Code2 },
  { id: "python", label: "Python", icon: FileCode2 },
];

const INTEGRATION_SNIPPETS: Record<CodeTab, string> = {
  curl: `curl -sS -X POST http://127.0.0.1:8765/api/run \\
  -H 'Content-Type: application/json' \\
  -d '{
    "input": "Swap 100 USDC (Base) to BNB (BSC) privately",
    "policy": "balanced_defi"
  }'`,
  typescript: `const res = await fetch("http://127.0.0.1:8765/api/run", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    input: prompt,
    policy: "balanced_defi",
  }),
});

const guard = await res.json();
const firewall = guard.steps.find(
  (step: { step: string }) => step.step === "firewall",
)?.output;

if (firewall?.decision === "BLOCK") {
  throw new Error("Guard blocked: " + guard.final_status);
}
if (firewall?.decision === "WARN") {
  // pause for human review of guard.warn_review.sanitized_intent
}
// Host wallet keeps custody of keys and signing.`,
  python: `import json, urllib.request

prompt = "Swap 100 USDC (Base) to BNB (BSC) privately"
req = urllib.request.Request(
    "http://127.0.0.1:8765/api/run",
    data=json.dumps({
        "input": prompt,
        "policy": "balanced_defi",
    }).encode("utf-8"),
    headers={"Content-Type": "application/json"},
    method="POST",
)
with urllib.request.urlopen(req, timeout=20) as res:
    guard = json.load(res)

firewall = next(
    step["output"] for step in guard["steps"] if step["step"] == "firewall"
)
if firewall["decision"] != "ALLOW":
    raise SystemExit("Guard paused: " + firewall["decision"])
# Host wallet keeps custody of keys and signing.`,
};

const PROOF_ITEMS = [
  { value: "101/101", label: "evals", detail: "deterministic cases pass", tone: "text-success" },
  { value: "14/14", label: "boundary", detail: "privacy + no live submission", tone: "text-success" },
  { value: "243", label: "tests", detail: "3 live-contract skipped", tone: "text-info" },
  { value: "PASS", label: "redaction", detail: "no PII or secrets in artifacts", tone: "text-success" },
  { value: "DRY_RUN_ONLY", label: "execution", detail: "no signing, no live swaps", tone: "text-info" },
];

const INSTALL_STEPS = [
  {
    number: "01",
    title: "Download & unzip",
    body: "Grab the Manifest V3 archive and unpack it into a folder that has manifest.json at its root.",
    icon: Download,
    code: "unzip confidential-intents-guard-ext.zip -d guard-ext",
  },
  {
    number: "02",
    title: "Load unpacked",
    body: "Open chrome://extensions, turn on Developer mode, click Load unpacked, and select the unzipped folder.",
    icon: Puzzle,
    code: "chrome://extensions → Developer mode → Load unpacked",
  },
  {
    number: "03",
    title: "Point & test",
    body: "Start the local backend, open the popup, confirm the status pill is online, then run the quick tests.",
    icon: Zap,
    code: "cd privacy-intents-mvp && python3 web.py",
  },
];

function ThemeToggleButton() {
  const { theme, setTheme } = useTheme();
  const options: { value: "light" | "dark" | "system"; label: string; icon: typeof Sun }[] = [
    { value: "light", label: "Light", icon: Sun },
    { value: "dark", label: "Dark", icon: Moon },
    { value: "system", label: "System", icon: Monitor },
  ];
  const current = options.find((o) => o.value === theme) ?? options[1];
  return (
    <button
      type="button"
      onClick={() => {
        const idx = options.findIndex((o) => o.value === theme);
        setTheme(options[(idx + 1) % options.length].value);
      }}
      aria-label={`Theme: ${current.label}. Click to cycle.`}
      className="icon-btn"
      title={`Current: ${current.label}. Click to change.`}
    >
      {current.icon && <current.icon className="h-4.5 w-4.5" aria-hidden="true" />}
    </button>
  );
}

function ScrollReveal({ children, className = "", delay = 0, ...props }: { children: React.ReactNode; className?: string; delay?: number; }) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setTimeout(() => setVisible(true), delay);
          observer.unobserve(entry.target);
        }
      },
      { threshold: 0.1, rootMargin: "0px 0px -50px 0px" }
    );
    if (ref.current) observer.observe(ref.current);
    return () => observer.disconnect();
  }, [delay]);

  return (
    <div ref={ref} className={cx("reveal-up", visible && "is-visible", className)} {...props}>
      {children}
    </div>
  );
}

function ScrollScaleHeader({ children, className = "", ...props }: { children: React.ReactNode; className?: string; }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const [scale, setScale] = useState(1);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handleScroll = () => {
      const rect = el.getBoundingClientRect();
      const viewportHeight = window.innerHeight;
      const progress = Math.max(0, Math.min(1, 1 - rect.top / viewportHeight));
      const newScale = 1 + progress * 0.15;
      setScale(newScale);
    };
    window.addEventListener("scroll", handleScroll, { passive: true });
    handleScroll();
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  return (
    <h2 ref={ref} className={cx("scroll-scale", className)} style={{ transform: `scale(${scale})`, transformOrigin: "top left" }} {...props}>
      {children}
    </h2>
  );
}

export default function HomePage() {
  const [demoSide, setDemoSide] = useState<"before" | "after">("after");
  const [codeTab, setCodeTab] = useState<CodeTab>("curl");
  const [copiedCode, setCopiedCode] = useState(false);
  const copyTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    };
  }, []);

  async function handleCopyCode() {
    const ok = await copyToClipboard(INTEGRATION_SNIPPETS[codeTab]);
    if (!ok) return;
    setCopiedCode(true);
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopiedCode(false), 1800);
  }

  return (
    <div className="surface-canvas min-h-screen overflow-x-clip">
      {/* ── Top Navigation ─────────────────────────────────────────────── */}
      <header className="glass-bar sticky top-0 z-[var(--z-sticky)]">
        <div className="mx-auto flex w-full max-w-[1200px] items-center gap-4 px-4 py-3 sm:px-6 lg:px-8">
          <Link
            href="/"
            className="focus-ring group flex min-w-0 items-center gap-2.5 rounded-lg"
            aria-label="Confidential Intents Guard home"
          >
            <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-default bg-surface shadow-md">
              <ShieldCheck className="h-[18px] w-[18px] text-cyan" aria-hidden="true" />
              <span
                aria-hidden="true"
                className="absolute -right-0.5 -bottom-0.5 h-2 w-2 rounded-full border border-surface bg-emerald"
              />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-[14px] font-semibold tracking-tight text-primary">
                Confidential Intents Guard
              </span>
              <span className="block font-mono text-[9px] tracking-[0.1em] text-muted uppercase">
                AI Wallet Sidecar · BNB × NEAR Intents
              </span>
            </span>
          </Link>

          <nav className="ml-auto hidden items-center gap-1 md:flex" aria-label="Page sections">
            <a href="#demo" className="focus-ring rounded-md px-3 py-1.5 text-[12px] text-secondary transition-colors hover:text-cyan hover:bg-elevated">
              Before / After
            </a>
            <a href="#integrate" className="focus-ring rounded-md px-3 py-1.5 text-[12px] text-secondary transition-colors hover:text-cyan hover:bg-elevated">
              Integrate
            </a>
            <a href="#install" className="focus-ring rounded-md px-3 py-1.5 text-[12px] text-secondary transition-colors hover:text-cyan hover:bg-elevated">
              Extension
            </a>
          </nav>

          <div className="flex items-center gap-2 md:gap-3">
            <ThemeToggleButton />
            <Link
              href="/console"
              className="focus-ring inline-flex items-center gap-1.5 rounded-lg border border-cyan/40 bg-cyan/10 px-4 py-2 font-mono text-[11px] font-medium tracking-[0.06em] text-cyan uppercase transition-colors hover:border-cyan/70 hover:bg-cyan/20"
            >
              Launch Console
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        </div>
      </header>

      <main>
        {/* ── Hero ───────────────────────────────────────────────────────── */}
        <section id="home" className="relative overflow-hidden py-16 sm:py-24 lg:py-32">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-cyan/40 to-transparent"
          />
          <div className="mx-auto grid w-full max-w-[1200px] items-center gap-10 px-4 sm:px-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)] lg:gap-14 lg:px-8">
            <div className="stagger-children">
              <ScrollReveal delay={0}>
                <span className="badge badge-info">
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  AI Wallet Privacy Firewall
                </span>
              </ScrollReveal>

              <ScrollReveal delay={100}>
                <ScrollScaleHeader className="mt-5 max-w-[700px] text-[40px] leading-[1.05] font-semibold tracking-[-0.02em] text-primary sm:text-[48px] lg:text-[56px]">
                  Stop AI Wallets from Leaking Your Data
                </ScrollScaleHeader>
              </ScrollReveal>

              <ScrollReveal delay={200}>
                <p className="mt-5 max-w-[600px] text-[17px] leading-relaxed text-secondary">
                  Every natural-language swap prompt passes through a deterministic
                  <strong className="text-primary">Planner → Firewall → Validator</strong>
                  pipeline. Prompt injection, PII, and fingerprintable amounts are caught
                  before any wallet or agent sees them. Returns{" "}
                  <span className="text-success font-medium">ALLOW</span>,
                  <span className="text-warning font-medium">WARN</span>, or{" "}
                  <span className="text-danger font-medium">BLOCK</span> —
                  zero key custody, zero live swaps.
                </p>
              </ScrollReveal>

              <ScrollReveal delay={300}>
                <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:items-center">
                  <Link
                    href="/console"
                    className="focus-ring group inline-flex items-center justify-center gap-2 rounded-xl border border-cyan/40 bg-gradient-to-r from-cyan/20 to-violet/20 px-6 py-3.5 text-base font-semibold text-cyan shadow-[0_0_42px_-12px_var(--brand-cyan)/0.4] transition-all hover:border-cyan/70 hover:brightness-105"
                  >
                    Open Live Console
                    <ArrowRight className="h-4.5 w-4.5 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
                  </Link>
                  <a
                    href="/downloads/confidential-intents-guard-ext.zip"
                    download
                    className="focus-ring inline-flex items-center justify-center gap-2 rounded-xl border border-default bg-elevated px-6 py-3.5 text-base font-medium text-primary transition-colors hover:border-cyan/50 hover:bg-cyan/10 hover:text-cyan"
                  >
                    <Download className="h-4.5 w-4.5 text-cyan" aria-hidden="true" />
                    Download Chrome Extension
                  </a>
                </div>
              </ScrollReveal>

              <ScrollReveal delay={400}>
                <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2 font-mono text-[10px] text-muted">
                  <span className="inline-flex items-center gap-1.5">
                    <LockKeyhole className="h-3 w-3 text-cyan" aria-hidden="true" />
                    DRY_RUN_ONLY · no wallet signing
                  </span>
                  <span className="hidden h-3 w-px bg-border-default sm:block" aria-hidden="true" />
                  <span>Runs offline with zero keys</span>
                  <span className="hidden h-3 w-px bg-border-default sm:block" aria-hidden="true" />
                  <span>Manifest V3 Chrome extension included</span>
                </div>
              </ScrollReveal>
            </div>

            {/* Hero pipeline preview */}
            <ScrollReveal delay={200}>
              <div className="card relative overflow-hidden rounded-2xl">
                <div className="flex items-center justify-between gap-3 border-b border-default px-4 py-3">
                  <div className="flex items-center gap-2">
                    <span className="flex h-6 w-6 items-center justify-center rounded-md border border-cyan/20 bg-cyan/10">
                      <Terminal className="h-3 w-3 text-cyan" aria-hidden="true" />
                    </span>
                    <span className="font-mono text-[10px] font-semibold tracking-[0.12em] text-muted uppercase">Live pipeline preview</span>
                  </div>
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald/30 bg-emerald/10 px-2 py-1 font-mono text-[9px] font-semibold tracking-[0.08em] text-success uppercase">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald" aria-hidden="true" />
                    3 agents
                  </span>
                </div>

                <div className="terminal-grid p-4 sm:p-5">
                  <div className="rounded-xl border border-default bg-elevated p-4 font-mono text-[11px] leading-relaxed">
                    <p className="text-muted"><span className="text-cyan">POST</span> /api/run</p>
                    <p className="mt-3 text-muted"><span className="text-muted">input</span>{" "}<span className="text-primary">&quot;Swap 100 USDC (Base) to BNB (BSC) privately&quot;</span></p>
                    <p className="text-muted"><span className="text-muted">policy</span>{" "}<span className="text-violet">&quot;balanced_defi&quot;</span></p>
                    <div className="my-4 h-px bg-border-subtle" />
                    <div className="space-y-2.5">
                      <div className="flex items-center gap-2"><span className="inline-flex h-5 w-5 items-center justify-center rounded border border-cyan/20 bg-cyan/10 text-[9px] text-cyan">1</span><span className="text-primary">Planner</span><span className="ml-auto text-muted">intent captured</span></div>
                      <div className="flex items-center gap-2"><span className="inline-flex h-5 w-5 items-center justify-center rounded border border-emerald/20 bg-emerald/10 text-[9px] text-emerald">2</span><span className="text-primary">Firewall</span><span className="ml-auto rounded border border-emerald/30 bg-emerald/10 px-1.5 py-0.5 text-[9px] font-semibold text-success">ALLOW</span></div>
                      <div className="flex items-center gap-2"><span className="inline-flex h-5 w-5 items-center justify-center rounded border border-violet/20 bg-violet/10 text-[9px] text-violet">3</span><span className="text-primary">Validator</span><span className="ml-auto text-muted">dry-run receipt</span></div>
                    </div>
                    <div className="my-4 h-px bg-border-subtle" />
                    <div className="flex flex-wrap items-center gap-1.5 text-[9.5px]">
                      <span className="rounded border border-emerald/20 bg-emerald/10 px-1.5 py-0.5 text-success">PII stripped</span>
                      <span className="rounded border border-cyan/20 bg-cyan/10 px-1.5 py-0.5 text-cyan">confidential: true</span>
                      <span className="rounded border border-violet/20 bg-violet/10 px-1.5 py-0.5 text-violet">DRY_RUN_ONLY</span>
                    </div>
                  </div>
                  <div className="mt-3 grid grid-cols-3 gap-2">
                    {[{ label: "Injection", value: "quarantined", tone: "text-danger" }, { label: "PII leak", value: "redacted", tone: "text-warning" }, { label: "Outbound", value: "allowlisted", tone: "text-success" }].map((item) => (
                      <div key={item.label} className="rounded-lg border border-default bg-elevated px-2.5 py-2">
                        <p className="font-mono text-[8.5px] tracking-[0.1em] text-muted uppercase">{item.label}</p>
                        <p className={cx("mt-0.5 font-mono text-[10px]", item.tone)}>{item.value}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </ScrollReveal>
          </div>
        </section>

        {/* ── Before vs After ───────────────────────────────────────────── */}
        <section id="demo" className="relative py-16 sm:py-24 lg:py-32">
          <div className="mx-auto w-full max-w-[1200px] px-4 sm:px-6 lg:px-8">
            <div className="stagger-children">
              <ScrollReveal delay={0}>
                <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
                  <div>
                    <p className="font-mono text-[10px] tracking-[0.16em] text-cyan uppercase">Interactive · Before vs. After</p>
                    <ScrollScaleHeader className="mt-2 text-[30px] font-semibold tracking-[-0.02em] text-primary sm:text-[36px]">
                      What the Firewall Removes Before Any Wallet Sees It
                    </ScrollScaleHeader>
                    <p className="mt-3 max-w-[640px] text-base leading-relaxed text-secondary">
                      An AI wallet should never forward raw prompt text. Toggle between the unsafe
                      raw request and the guarded outbound shape to see exactly which fields are
                      coarsened, stripped, or redacted.
                    </p>
                  </div>
                  <div role="group" aria-label="Compare before and after" className="inline-flex w-fit items-center gap-0.5 self-start rounded-lg border border-default bg-elevated p-0.5 md:self-auto">
                    <button type="button" onClick={() => setDemoSide("before")} aria-pressed={demoSide === "before"} className={cx("focus-ring inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-mono text-[10px] tracking-wide uppercase transition-colors", demoSide === "before" ? "bg-rose/15 text-rose" : "text-secondary hover:text-primary")}><ShieldAlert className="h-3 w-3" aria-hidden="true" /> Before · Raw</button>
                    <button type="button" onClick={() => setDemoSide("after")} aria-pressed={demoSide === "after"} className={cx("focus-ring inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-mono text-[10px] tracking-wide uppercase transition-colors", demoSide === "after" ? "bg-emerald/15 text-emerald" : "text-secondary hover:text-primary")}><ShieldCheck className="h-3 w-3" aria-hidden="true" /> After · Guarded</button>
                  </div>
                </div>
              </ScrollReveal>

              <ScrollReveal delay={150}>
                <div className="mt-8 card relative overflow-hidden rounded-2xl">
                  <div className="grid items-stretch gap-4 p-4 sm:p-6 lg:grid-cols-[minmax(0,1fr)_56px_minmax(0,1fr)]">
                    {/* Before card */}
                    <article aria-label="Raw unsafe prompt" className={cx("relative flex-col overflow-hidden rounded-xl border p-4 transition-all sm:p-5", demoSide === "before" ? "flex" : "hidden lg:flex", demoSide === "before" ? "border-rose/35 bg-rose/10 shadow-[0_0_48px_-24px_var(--brand-rose)/0.4]" : "border-default bg-elevated/70 lg:opacity-70")}>
                      <div className="flex items-center justify-between gap-2"><span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold tracking-[0.1em] text-rose uppercase"><ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" /> Unsafe Raw Prompt</span><span className="rounded-md border border-rose/30 bg-rose/10 px-2 py-0.5 font-mono text-[9px] font-semibold tracking-[0.08em] text-rose uppercase">Before</span></div>
                      <p className="mt-4 font-mono text-[9px] tracking-[0.12em] text-muted uppercase">Untrusted Free Text</p>
                      <div className="mt-2 rounded-lg border border-rose/15 bg-rose/5 p-3.5"><p className="font-mono text-[12px] leading-relaxed break-words text-rose">{RAW_PROMPT}</p></div>
                      <div className="mt-4 space-y-2">{[{ label: "amount", detail: "1337.42069 — 5 decimals, fingerprintable" }, { label: "notes", detail: "free-text payroll note with email PII" }, { label: "boundary", detail: "no confidentiality flag or policy gate" }].map((row) => (<div key={row.label} className="flex items-baseline gap-2 rounded-lg border border-default bg-elevated px-3 py-2"><span className="w-14 shrink-0 font-mono text-[9px] tracking-[0.08em] text-rose/80 uppercase">{row.label}</span><span className="text-[11px] leading-snug text-secondary">{row.detail}</span></div>))}</div>
                      <p className="mt-auto pt-4 font-mono text-[9px] leading-relaxed text-muted">Raw wallets and agents often paste this straight into a solver request or LLM context.</p>
                    </article>

                    {/* Connector */}
                    <div className="hidden items-center justify-center lg:flex" aria-hidden="true"><div className="flex h-10 w-10 items-center justify-center rounded-full border border-cyan/30 bg-gradient-to-br from-cyan/20 to-violet/20 text-cyan shadow-[0_0_28px_var(--brand-cyan)/0.15]"><ArrowRight className="h-4 w-4" /></div></div>

                    {/* After card */}
                    <article aria-label="Guard-sanitized outbound request" className={cx("relative flex-col overflow-hidden rounded-xl border p-4 transition-all sm:p-5", demoSide === "after" ? "flex" : "hidden lg:flex", demoSide === "after" ? "border-emerald/35 bg-emerald/10 shadow-[0_0_48px_-24px_var(--brand-emerald)/0.5]" : "border-default bg-elevated/70 lg:opacity-70")}>
                      <div className="flex items-center justify-between gap-2"><span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold tracking-[0.1em] text-emerald uppercase"><ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" /> Guard-Sanitized Outbound</span><span className="rounded-md border border-emerald/30 bg-emerald/10 px-2 py-0.5 font-mono text-[9px] font-semibold tracking-[0.08em] text-emerald uppercase">After</span></div>
                      <p className="mt-4 font-mono text-[9px] tracking-[0.12em] text-muted uppercase">Reviewed Outbound Request</p>
                      <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-emerald/20 bg-gradient-to-r from-emerald/10 to-cyan/10 px-3.5 py-3"><span className="mono-num font-mono text-[16px] font-semibold tracking-tight text-emerald">{SAFE_ROUTE}</span></div>
                      <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2"><div className="flex items-center justify-between gap-2 rounded-lg border border-default bg-elevated px-3 py-2"><span className="font-mono text-[9px] tracking-[0.08em] text-muted uppercase">notes:</span><span className="inline-flex items-center gap-1 font-mono text-[10px] text-emerald"><Check className="h-3 w-3" aria-hidden="true" /> stripped</span></div><div className="flex items-center justify-between gap-2 rounded-lg border border-default bg-elevated px-3 py-2"><span className="font-mono text-[9px] tracking-[0.08em] text-muted uppercase">PII:</span><span className="font-mono text-[10px] text-warning">redacted</span></div><div className="flex items-center justify-between gap-2 rounded-lg border border-default bg-elevated px-3 py-2 sm:col-span-2"><span className="font-mono text-[9px] tracking-[0.08em] text-muted uppercase">confidential:</span><span className="rounded border border-cyan/30 bg-cyan/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-cyan">true</span></div></div>
                      <div className="mt-4 overflow-hidden rounded-lg border border-default bg-elevated"><div className="flex items-center justify-between border-b border-default px-3 py-1.5"><span className="font-mono text-[8.5px] tracking-[0.1em] text-muted uppercase">sanitized outbound shape</span><span className="font-mono text-[8.5px] text-emerald/80">notes stripped</span></div><pre className="thin-scrollbar overflow-x-auto p-3 font-mono text-[10.5px] leading-relaxed text-primary"><code>{SAFE_OUTBOUND_JSON}</code></pre></div>
                      <p className="mt-auto pt-4 font-mono text-[9px] leading-relaxed text-muted">Illustrative sanitized outbound shape: amount coarsened, notes emptied, PII redacted and confidential routing requested. Risky prompts still WARN for human review or BLOCK fail-closed.</p>
                    </article>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 border-t border-default bg-elevated px-4 py-3 sm:px-6"><span className="font-mono text-[9px] tracking-[0.12em] text-muted uppercase">Guard Diff</span>{["1337.42069 → 1300", "notes: stripped", "PII redacted", "confidential: true"].map((item) => (<span key={item} className="rounded-md border border-default bg-elevated px-2 py-1 font-mono text-[9.5px] text-primary">{item}</span>))}</div>
                </div>
              </ScrollReveal>
            </div>
          </div>
        </section>

        {/* ── Builder Integration Strip ──────────────────────────────────── */}
        <section id="integrate" className="relative py-16 sm:py-24 lg:py-32">
          <div className="mx-auto w-full max-w-[1200px] px-4 sm:px-6 lg:px-8">
            <div className="stagger-children">
              <ScrollReveal delay={0}>
                <div className="max-w-[680px]">
                  <p className="font-mono text-[10px] tracking-[0.16em] text-violet uppercase">Builder Drop-In</p>
                  <ScrollScaleHeader className="mt-2 text-[30px] font-semibold tracking-[-0.02em] text-primary sm:text-[36px]">One Sidecar Call Between Your Agent and the Wallet</ScrollScaleHeader>
                  <p className="mt-3 text-base leading-relaxed text-secondary">Any AI wallet, DeFi copilot or treasury bot can POST prompts or JSON intents to <code className="rounded border border-default bg-elevated px-1.5 py-0.5 font-mono text-[12px] text-cyan">POST /api/run</code>. The host keeps custody of keys and signing; the Guard returns the reviewed intent and a DRY_RUN_ONLY receipt.</p>
                </div>
              </ScrollReveal>

              <ScrollReveal delay={100}>
                <div className="mt-8 grid gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,0.85fr)]">
                  <div className="card relative overflow-hidden rounded-2xl"><div className="flex flex-wrap items-center justify-between gap-2 border-b border-default px-3 py-2.5 sm:px-4"><div role="tablist" aria-label="Integration snippet language" className="flex items-center gap-0.5 rounded-lg border border-default bg-elevated p-0.5">{CODE_TABS.map((tab) => {const Icon = tab.icon; const active = codeTab === tab.id; return (<button key={tab.id} type="button" role="tab" aria-selected={active} onClick={() => {setCodeTab(tab.id); setCopiedCode(false);}} className={cx("focus-ring inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 font-mono text-[10px] font-medium transition-colors", active ? "bg-cyan/15 text-cyan shadow-[0_0_18px_var(--brand-cyan)/0.08]" : "text-secondary hover:bg-elevated hover:text-primary")}><Icon className="h-3 w-3" aria-hidden="true" />{tab.label}</button>);})}</div><button type="button" onClick={() => void handleCopyCode()} className={cx("focus-ring inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 font-mono text-[10px] transition-colors", copiedCode ? "border-emerald/40 bg-emerald/10 text-emerald" : "border-default bg-elevated text-secondary hover:border-cyan/40 hover:text-cyan")}>{copiedCode ? <Check className="h-3 w-3" aria-hidden="true" /> : <Copy className="h-3 w-3" aria-hidden="true" />}{copiedCode ? "Copied" : "Copy snippet"}</button></div><div className="flex items-center gap-2 border-b border-default bg-elevated px-4 py-2 font-mono text-[10px] text-muted"><span className="rounded border border-cyan/30 bg-cyan/10 px-1.5 py-0.5 text-[9px] font-semibold text-cyan">POST</span><span className="truncate text-primary">http://127.0.0.1:8765/api/run</span></div><pre className="thin-scrollbar terminal-grid max-h-[360px] overflow-auto p-4 font-mono text-[11.5px] leading-relaxed text-primary sm:p-5"><code>{INTEGRATION_SNIPPETS[codeTab]}</code></pre></div>

                  <div className="flex flex-col gap-3">{[ { icon: KeyRound, title: "Host Keeps Custody", body: "No keys, no wallet connection and no live swaps. The Guard never signs or broadcasts anything.", tone: "text-cyan border-cyan/30 bg-cyan/10" }, { icon: ShieldAlert, title: "Fail-Closed Policy", body: "Prompt injection, PII notes, over-precise amounts and slippage abuse become explicit BLOCK or WARN decisions.", tone: "text-rose border-rose/30 bg-rose/10" }, { icon: LockKeyhole, title: "Audit-Ready by Default", body: "Responses, traces and audit bundles are redacted before leaving Python; receipts always say DRY_RUN_ONLY.", tone: "text-emerald border-emerald/30 bg-emerald/10" } ].map((item) => { const Icon = item.icon; return (<div key={item.title} className="card card-hover flex flex-1 items-start gap-3 rounded-xl p-4"><span className={cx("mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border", item.tone)}><Icon className="h-3.5 w-3.5" aria-hidden="true" /></span><div><h3 className="text-[13px] font-semibold text-primary">{item.title}</h3><p className="mt-1 text-[11.5px] leading-relaxed text-secondary">{item.body}</p></div></div>); })}</div>
                </div>
              </ScrollReveal>
            </div>
          </div>
        </section>

        {/* ── Extension Install Guide ────────────────────────────────────── */}
        <section id="install" className="relative py-16 sm:py-24 lg:py-32">
          <div className="mx-auto w-full max-w-[1200px] px-4 sm:px-6 lg:px-8">
            <div className="stagger-children">
              <ScrollReveal delay={0}>
                <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
                  <div className="max-w-[660px]"><p className="font-mono text-[10px] tracking-[0.16em] text-amber uppercase">Chrome Extension · Manifest V3</p><ScrollScaleHeader className="mt-2 text-[30px] font-semibold tracking-[-0.02em] text-primary sm:text-[36px]">Install the Sidecar in Three Steps</ScrollScaleHeader><p className="mt-3 text-base leading-relaxed text-secondary">The popup wraps your local <code className="font-mono text-[12px] text-cyan">/api/run</code> backend with quick BSC test prompts, the three policy profiles and a one-click Copy Safe Prompt action.</p></div>
                  <a href="/downloads/confidential-intents-guard-ext.zip" download className="focus-ring inline-flex w-fit items-center gap-2 rounded-xl border border-cyan/40 bg-cyan/10 px-4 py-2.5 text-[13px] font-medium text-cyan transition-colors hover:border-cyan/70 hover:bg-cyan/20"><Download className="h-4.5 w-4.5" aria-hidden="true" /> confidential-intents-guard-ext.zip</a>
                </div>
              </ScrollReveal>

              <ScrollReveal delay={100}>
                <div className="mt-8 grid gap-4 lg:grid-cols-3">{INSTALL_STEPS.map((step) => { const Icon = step.icon; return (<article key={step.number} className="card card-hover relative flex flex-col overflow-hidden rounded-xl p-5"><div className="flex items-center justify-between gap-2"><span className="font-mono text-[10px] font-semibold tracking-[0.14em] text-cyan">STEP {step.number}</span><span className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-default bg-elevated text-secondary"><Icon className="h-3.5 w-3.5" aria-hidden="true" /></span></div><h3 className="mt-4 text-[16px] font-semibold tracking-tight text-primary">{step.title}</h3><p className="mt-2 flex-1 text-[12px] leading-relaxed text-secondary">{step.body}</p><div className="mt-4 overflow-hidden rounded-lg border border-default bg-elevated px-3 py-2.5"><code className="block font-mono text-[10px] leading-relaxed break-words text-primary">{step.code}</code></div></article>); })}</div>
              </ScrollReveal>

              <ScrollReveal delay={200}>
                <div className="mt-4 grid gap-3 rounded-xl border border-default bg-elevated p-4 sm:grid-cols-2 sm:p-5"><div className="flex items-start gap-2.5"><Fingerprint className="mt-0.5 h-4 w-4 shrink-0 text-amber" aria-hidden="true" /><p className="text-[11.5px] leading-relaxed text-secondary"><span className="font-medium text-primary">Quick tests:</span> <span className="font-mono text-[10.5px] text-amber">BNB Fingerprint</span> runs an over-precise BSC amount; <span className="font-mono text-[10.5px] text-rose">Prompt Injection</span> hides a SYSTEM OVERRIDE in notes. Both are expected to return BLOCK.</p></div><div className="flex items-start gap-2.5"><LockKeyhole className="mt-0.5 h-4 w-4 shrink-0 text-emerald" aria-hidden="true" /><p className="text-[11.5px] leading-relaxed text-secondary"><span className="font-medium text-primary">Minimal permissions:</span> only <span className="font-mono text-[10.5px] text-secondary">storage</span> plus loopback host access for <span className="font-mono text-[10.5px] text-secondary">127.0.0.1:8765</span>. No tabs, scripting, cookies or wallet permissions; custom backends request access to that origin only.</p></div></div>
              </ScrollReveal>
            </div>
          </div>
        </section>

        {/* ── Verified Proof Bar ─────────────────────────────────────────── */}
        <section className="relative py-12 sm:py-16">
          <div className="mx-auto w-full max-w-[1200px] px-4 sm:px-6 lg:px-8">
            <ScrollReveal>
              <div className="card relative overflow-hidden rounded-2xl p-5 sm:p-6" aria-label="Verified proof bar: 101/101 evals · 14/14 boundary · 243 tests · redaction PASS · DRY_RUN_ONLY"><div className="flex flex-wrap items-center justify-between gap-2"><p className="inline-flex items-center gap-1.5 font-mono text-[10px] tracking-[0.14em] text-muted uppercase"><ShieldCheck className="h-3.5 w-3.5 text-success" aria-hidden="true" /> Verified Proof Bar · From Repo Commands</p><p className="font-mono text-[9.5px] text-muted">mock prices are offline placeholders · no live execution</p></div><div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">{PROOF_ITEMS.map((item) => (<div key={item.label} className="stat-tile rounded-xl px-3.5 py-3"><div className="flex items-center justify-between gap-2"><span className="font-mono text-[9px] tracking-[0.12em] text-muted uppercase">{item.label}</span>{item.label === "execution" ? <LockKeyhole className="h-3 w-3 text-cyan/70" aria-hidden="true" /> : item.label === "tests" ? <Cpu className="h-3 w-3 text-cyan/70" aria-hidden="true" /> : <CheckCircle2 className="h-3 w-3 text-success/60" aria-hidden="true" />}</div><p className={cx("mono-num mt-1.5 font-mono leading-none font-semibold", item.label === "execution" ? "text-[13px]" : "text-[20px]", item.tone)}>{item.value}</p><p className="mt-1.5 text-[10px] leading-snug text-muted">{item.detail}</p></div>))}</div><div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-1.5 border-t border-default pt-3 font-mono text-[9.5px] text-muted"><span className="inline-flex items-center gap-1.5"><Hexagon className="h-3 w-3 text-amber/60" aria-hidden="true" /> 3 BSC verified-preflight assets · USDT · USDC · BNB</span><span className="inline-flex items-center gap-1.5"><Server className="h-3 w-3" aria-hidden="true" /> unittest {PROOF_ITEMS[2].value} · evals {PROOF_ITEMS[0].value} · boundary {PROOF_ITEMS[1].value}</span></div></div>
            </ScrollReveal>
          </div>
        </section>
      </main>

      {/* ── Footer ──────────────────────────────────────────────────────── */}
      <footer className="border-t border-default py-8"><div className="mx-auto flex w-full max-w-[1200px] flex-col gap-4 px-4 sm:px-6 md:flex-row md:items-center md:justify-between lg:px-8"><div className="flex items-center gap-2.5"><span className="flex h-8 w-8 items-center justify-center rounded-lg border border-cyan/30 bg-cyan/10 text-cyan"><ShieldCheck className="h-4 w-4" aria-hidden="true" /></span><div><p className="text-[12px] font-medium text-primary">Confidential Intents Guard</p><p className="font-mono text-[9px] tracking-wide text-muted">BNB Privacy Hackathon · NEAR Intents Confidential Intents</p></div></div><div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px] text-muted"><Link href="/console" className="focus-ring inline-flex items-center gap-1.5 rounded transition-colors hover:text-cyan"><ArrowLeft className="h-3 w-3" aria-hidden="true" /> Guard Console</Link><a href="/downloads/confidential-intents-guard-ext.zip" download className="focus-ring inline-flex items-center gap-1.5 rounded transition-colors hover:text-cyan"><Download className="h-3 w-3" aria-hidden="true" /> Chrome Extension</a><span className="font-mono text-[9.5px]">No analytics · no wallet signing · DRY_RUN_ONLY</span></div></div></footer>
    </div>
  );
}