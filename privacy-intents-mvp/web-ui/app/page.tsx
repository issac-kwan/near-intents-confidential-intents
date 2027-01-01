"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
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
  Puzzle,
  Server,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Zap,
} from "lucide-react";
import { ThemeToggle } from "@/components/ThemeToggle";
import { ConsolePreview } from "@/components/landing/ConsolePreview";
import { FeatureGrid } from "@/components/landing/FeatureGrid";
import { LiveSwap } from "@/components/landing/LiveSwap";
import { copyToClipboard } from "@/lib/clipboard";
import { cx } from "@/lib/cn";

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
  { value: "DRY_RUN_ONLY", label: "execution", detail: "dry-run default · opt-in capped live demo", tone: "text-info" },
];

const INSTALL_STEPS = [
  {
    number: "01",
    title: "Download & unzip",
    body: "Grab the Manifest V3 archive and unpack it into a folder that has manifest.json at its root.",
    icon: Download,
    code: "unzip trivium-ext.zip -d trivium-ext",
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

const NAV_LINKS = [
  { href: "#product", label: "Product" },
  { href: "#demo", label: "Before / After" },
  { href: "#live", label: "Live demo" },
  { href: "#integrate", label: "Integrate" },
  { href: "#install", label: "Extension" },
  { href: "#proof", label: "Proof" },
];

const INTEGRATION_CARDS = [
  {
    icon: KeyRound,
    title: "Host keeps custody",
    body: "No keys and no wallet connection. The Guard pipeline never signs or broadcasts; live swaps exist only in the separate capped demo.",
    tone: "text-accent",
  },
  {
    icon: ShieldAlert,
    title: "Fail-closed policy",
    body: "Prompt injection, PII notes, over-precise amounts and slippage abuse become explicit BLOCK or WARN decisions.",
    tone: "text-danger",
  },
  {
    icon: LockKeyhole,
    title: "Audit-ready by default",
    body: "Responses, traces and audit bundles are redacted before leaving Python; receipts always say DRY_RUN_ONLY.",
    tone: "text-info",
  },
];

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
    <div className="surface-canvas relative min-h-screen overflow-x-clip">
      {/* ── Top navigation ─────────────────────────────────────────────── */}
      <header className="site-header sticky top-0 z-[var(--z-sticky)]">
        <div className="mx-auto flex h-16 w-full max-w-[1200px] items-center gap-4 px-5 sm:px-6 lg:px-8">
          <Link
            href="/"
            className="focus-ring flex shrink-0 items-center gap-2.5 rounded-lg"
            aria-label="Trivium home"
          >
            <span className="grid h-8 w-8 place-items-center rounded-[10px] border border-default bg-elevated text-accent">
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="text-[17px] font-semibold tracking-[-0.02em] text-primary">
              Trivium
            </span>
          </Link>

          <nav className="mx-auto hidden items-center gap-0.5 lg:flex" aria-label="Page sections">
            {NAV_LINKS.map((link) => (
              <a
                key={link.href}
                href={link.href}
                className="focus-ring rounded-full px-3.5 py-1.5 text-[13px] text-secondary transition-colors hover:bg-elevated hover:text-primary"
              >
                {link.label}
              </a>
            ))}
          </nav>

          <div className="ml-auto flex items-center gap-2 lg:ml-0">
            <ThemeToggle />
            <Link
              href="/console"
              className="btn btn-primary focus-ring h-9 px-4 text-[13px]"
            >
              Launch console
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        </div>
      </header>

      <main>
        {/* ── Hero ───────────────────────────────────────────────────────── */}
        <section id="home" className="relative overflow-hidden pt-14 pb-12 sm:pt-20 lg:pt-24">
          <div className="hero-glow" aria-hidden="true" />
          <div className="hero-grid" aria-hidden="true" />

          <div className="relative mx-auto w-full max-w-[1200px] px-5 sm:px-6 lg:px-8">
            <div className="flex flex-col gap-10 lg:flex-row lg:items-end lg:justify-between">
              <div className="stagger-in flex max-w-[820px] flex-1 flex-col items-start gap-5">
                <div className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-full border border-default bg-surface/80 p-1 text-[11px] text-secondary backdrop-blur">
                  <span className="rounded-full bg-accent/15 px-2.5 py-1 font-mono text-[10px] font-semibold tracking-[0.06em] text-accent uppercase">
                    Trivium
                  </span>
                  <span className="px-2 py-0.5">
                    Privacy Firewall for AI Wallets · BNB × NEAR Intents
                  </span>
                </div>

                <h1 className="text-[44px] leading-[0.98] font-semibold tracking-[-0.035em] text-balance text-primary sm:text-[64px] lg:text-[76px]">
                  Stop AI wallets from{" "}
                  <span className="text-gradient">leaking your data</span>
                </h1>

                <p className="max-w-[640px] text-[16px] leading-relaxed text-secondary sm:text-[18px]">
                  Trivium is the privacy firewall and sidecar for AI wallets on BNB Chain and
                  NEAR Intents. Every natural-language swap passes through a deterministic{" "}
                  <span className="font-medium text-primary">
                    Planner → Firewall → Validator
                  </span>{" "}
                  pipeline, so prompt injection, PII and fingerprintable amounts are caught
                  before any wallet or agent sees them. Returns{" "}
                  <span className="font-medium text-success">ALLOW</span>,{" "}
                  <span className="font-medium text-warning">WARN</span>, or{" "}
                  <span className="font-medium text-danger">BLOCK</span> — zero key custody.
                  Dry-run by default; the optional live demo is capped, opt-in and fail-closed.
                </p>
              </div>

              <div className="flex w-full shrink-0 flex-col gap-3 lg:w-auto">
                <div className="flex flex-col gap-3 sm:flex-row lg:flex-col xl:flex-row">
                  <Link
                    href="/console"
                    className="btn btn-primary focus-ring group h-[52px] flex-1 gap-2 px-6 text-[15px] lg:min-w-[190px]"
                  >
                    Open live console
                    <ArrowRight
                      className="h-4 w-4 transition-transform group-hover:translate-x-0.5"
                      aria-hidden="true"
                    />
                  </Link>
                  <a
                    href="/downloads/trivium-ext.zip"
                    download
                    className="btn btn-secondary focus-ring h-[52px] flex-1 gap-2 px-6 text-[15px] lg:min-w-[190px]"
                  >
                    <Download className="h-4 w-4 text-accent" aria-hidden="true" />
                    Download extension
                  </a>
                </div>
                <p className="text-center font-mono text-[10.5px] text-muted">
                  101/101 evals · 14/14 boundary · 243 tests · DRY_RUN_ONLY
                </p>
              </div>
            </div>

            <div className="mt-12 lg:mt-16">
              <ConsolePreview />
            </div>

            <div className="mt-6 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 font-mono text-[10px] text-muted">
              <span className="inline-flex items-center gap-1.5">
                <LockKeyhole className="h-3 w-3 text-accent" aria-hidden="true" />
                DRY_RUN_ONLY by default · capped live demo opt-in
              </span>
              <span className="hidden h-3 w-px bg-border-default sm:block" aria-hidden="true" />
              <span>Runs offline with zero keys</span>
              <span className="hidden h-3 w-px bg-border-default sm:block" aria-hidden="true" />
              <span>Manifest V3 Chrome extension included</span>
            </div>
          </div>
        </section>

        {/* ── Product features ───────────────────────────────────────────── */}
        <section id="product" className="relative scroll-mt-20 py-20 sm:py-24">
          <div className="mx-auto w-full max-w-[1200px] px-5 sm:px-6 lg:px-8">
            <div className="max-w-[720px]">
              <p className="font-mono text-[11px] font-medium tracking-[0.16em] text-accent uppercase">
                Built for wallets that can&apos;t leak
              </p>
              <h2 className="mt-3 text-[32px] leading-[1.04] font-semibold tracking-[-0.03em] text-primary sm:text-[44px]">
                A deterministic privacy layer between intent and execution
              </h2>
              <p className="mt-4 text-[15px] leading-relaxed text-secondary sm:text-base">
                Three isolated agents, policy-as-code thresholds and human-in-the-loop WARN
                review — everything you need to route an AI wallet request without leaking
                data or handing over keys.
              </p>
            </div>
            <div className="mt-10">
              <FeatureGrid />
            </div>
          </div>
        </section>

        {/* ── Before vs After ────────────────────────────────────────────── */}
        <section id="demo" className="relative scroll-mt-20 py-20 sm:py-24">
          <div className="mx-auto w-full max-w-[1200px] px-5 sm:px-6 lg:px-8">
            <div className="flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
              <div className="max-w-[680px]">
                <p className="font-mono text-[11px] font-medium tracking-[0.16em] text-accent uppercase">
                  Interactive · before vs. after
                </p>
                <h2 className="mt-3 text-[32px] leading-[1.04] font-semibold tracking-[-0.03em] text-primary sm:text-[44px]">
                  What the firewall removes before any wallet sees it
                </h2>
                <p className="mt-4 text-[15px] leading-relaxed text-secondary sm:text-base">
                  An AI wallet should never forward raw prompt text. Toggle between the unsafe
                  raw request and the guarded outbound shape to see exactly which fields are
                  coarsened, stripped, or redacted.
                </p>
              </div>
              <div
                role="group"
                aria-label="Compare before and after"
                className="inline-flex w-fit shrink-0 items-center gap-1 self-start rounded-full border border-default bg-surface p-1 md:self-auto"
              >
                <button
                  type="button"
                  onClick={() => setDemoSide("before")}
                  aria-pressed={demoSide === "before"}
                  className={cx(
                    "focus-ring inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 font-mono text-[10px] tracking-wide uppercase transition-colors",
                    demoSide === "before"
                      ? "bg-danger/15 text-danger"
                      : "text-secondary hover:text-primary",
                  )}
                >
                  <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                  Before · Raw
                </button>
                <button
                  type="button"
                  onClick={() => setDemoSide("after")}
                  aria-pressed={demoSide === "after"}
                  className={cx(
                    "focus-ring inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 font-mono text-[10px] tracking-wide uppercase transition-colors",
                    demoSide === "after"
                      ? "bg-success/15 text-success"
                      : "text-secondary hover:text-primary",
                  )}
                >
                  <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                  After · Guarded
                </button>
              </div>
            </div>

            <div className="mt-8 card animate-fade-up overflow-hidden rounded-2xl">
              <div className="grid items-stretch gap-4 p-4 sm:p-6 lg:grid-cols-[minmax(0,1fr)_48px_minmax(0,1fr)]">
                {/* Before card */}
                <article
                  aria-label="Raw unsafe prompt"
                  className={cx(
                    "relative flex-col overflow-hidden rounded-xl border p-4 transition-all sm:p-5",
                    demoSide === "before"
                      ? "flex border-danger/35 bg-danger/10"
                      : "hidden border-subtle bg-elevated lg:flex lg:opacity-60",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold tracking-[0.1em] text-danger uppercase">
                      <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                      Unsafe raw prompt
                    </span>
                    <span className="rounded-full border border-danger/30 bg-danger/10 px-2 py-0.5 font-mono text-[9px] font-semibold tracking-[0.08em] text-danger uppercase">
                      Before
                    </span>
                  </div>

                  <p className="mt-4 font-mono text-[9px] tracking-[0.12em] text-muted uppercase">
                    Untrusted free text
                  </p>
                  <div className="mt-2 rounded-lg border border-danger/20 bg-canvas p-3.5">
                    <p className="font-mono text-[12px] leading-relaxed break-words text-danger">
                      {RAW_PROMPT}
                    </p>
                  </div>

                  <div className="mt-4 space-y-2">
                    {[
                      { label: "amount", detail: "1337.42069 — 5 decimals, fingerprintable" },
                      { label: "notes", detail: "free-text payroll note with email PII" },
                      { label: "boundary", detail: "no confidentiality flag or policy gate" },
                    ].map((row) => (
                      <div
                        key={row.label}
                        className="flex items-baseline gap-2 rounded-lg border border-subtle bg-elevated px-3 py-2"
                      >
                        <span className="w-14 shrink-0 font-mono text-[9px] tracking-[0.08em] text-danger uppercase">
                          {row.label}
                        </span>
                        <span className="text-[11px] leading-snug text-secondary">
                          {row.detail}
                        </span>
                      </div>
                    ))}
                  </div>

                  <p className="mt-auto pt-4 font-mono text-[9px] leading-relaxed text-muted">
                    Raw wallets and agents often paste this straight into a solver request or
                    LLM context.
                  </p>
                </article>

                {/* Connector */}
                <div
                  className="hidden items-center justify-center lg:flex"
                  aria-hidden="true"
                >
                  <div className="flex h-10 w-10 items-center justify-center rounded-full border border-accent/40 bg-accent/10 text-accent">
                    <ArrowRight className="h-4 w-4" />
                  </div>
                </div>

                {/* After card */}
                <article
                  aria-label="Guard-sanitized outbound request"
                  className={cx(
                    "relative flex-col overflow-hidden rounded-xl border p-4 transition-all sm:p-5",
                    demoSide === "after"
                      ? "flex border-success/35 bg-success/10"
                      : "hidden border-subtle bg-elevated lg:flex lg:opacity-60",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold tracking-[0.1em] text-success uppercase">
                      <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                      Guard-sanitized outbound
                    </span>
                    <span className="rounded-full border border-success/30 bg-success/10 px-2 py-0.5 font-mono text-[9px] font-semibold tracking-[0.08em] text-success uppercase">
                      After
                    </span>
                  </div>

                  <p className="mt-4 font-mono text-[9px] tracking-[0.12em] text-muted uppercase">
                    Reviewed outbound request
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-success/25 bg-canvas px-3.5 py-3">
                    <span className="mono-num font-mono text-[16px] font-semibold tracking-tight text-success">
                      {SAFE_ROUTE}
                    </span>
                  </div>

                  <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-subtle bg-elevated px-3 py-2">
                      <span className="font-mono text-[9px] tracking-[0.08em] text-muted uppercase">
                        notes:
                      </span>
                      <span className="inline-flex items-center gap-1 font-mono text-[10px] text-success">
                        <Check className="h-3 w-3" aria-hidden="true" />
                        stripped
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-subtle bg-elevated px-3 py-2">
                      <span className="font-mono text-[9px] tracking-[0.08em] text-muted uppercase">
                        PII:
                      </span>
                      <span className="font-mono text-[10px] text-warning">redacted</span>
                    </div>
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-subtle bg-elevated px-3 py-2 sm:col-span-2">
                      <span className="font-mono text-[9px] tracking-[0.08em] text-muted uppercase">
                        confidential:
                      </span>
                      <span className="rounded border border-accent/30 bg-accent/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-accent">
                        true
                      </span>
                    </div>
                  </div>

                  <div className="mt-4 overflow-hidden rounded-lg border border-subtle bg-canvas">
                    <div className="flex items-center justify-between border-b border-subtle px-3 py-1.5">
                      <span className="font-mono text-[8.5px] tracking-[0.1em] text-muted uppercase">
                        Sanitized outbound shape
                      </span>
                      <span className="font-mono text-[8.5px] text-success">
                        notes stripped
                      </span>
                    </div>
                    <pre className="thin-scrollbar overflow-x-auto p-3 font-mono text-[10.5px] leading-relaxed text-primary">
                      <code>{SAFE_OUTBOUND_JSON}</code>
                    </pre>
                  </div>

                  <p className="mt-auto pt-4 font-mono text-[9px] leading-relaxed text-muted">
                    Illustrative sanitized outbound shape: amount coarsened, notes emptied, PII
                    redacted and confidential routing requested. Risky prompts still WARN for
                    human review or BLOCK fail-closed.
                  </p>
                </article>
              </div>

              <div className="flex flex-wrap items-center gap-2 border-t border-subtle bg-elevated px-4 py-3 sm:px-6">
                <span className="font-mono text-[9px] tracking-[0.12em] text-muted uppercase">
                  Guard diff
                </span>
                {[
                  "1337.42069 → 1300",
                  "notes: stripped",
                  "PII redacted",
                  "confidential: true",
                ].map((item) => (
                  <span
                    key={item}
                    className="rounded-full border border-default bg-surface px-2.5 py-1 font-mono text-[9.5px] text-primary"
                  >
                    {item}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* ── Live confidential swap demo ────────────────────────────────── */}
        <section id="live" className="relative scroll-mt-20 py-20 sm:py-24">
          <div className="mx-auto w-full max-w-[1200px] px-5 sm:px-6 lg:px-8">
            <div className="max-w-[760px]">
              <p className="font-mono text-[11px] font-medium tracking-[0.16em] text-accent uppercase">
                Opt-in · capped public demo
              </p>
              <h2 className="mt-3 text-[32px] leading-[1.04] font-semibold tracking-[-0.03em] text-primary sm:text-[44px]">
                A real confidential swap, behind a deterministic cap
              </h2>
              <p className="mt-4 text-[15px] leading-relaxed text-secondary sm:text-base">
                When the deployment opts in, one allowlisted route can move real funds: 0.1 USDC
                on Base to USDT on BSC over NEAR Intents, from the demo agent&apos;s confidential
                balance. The server holds the grant token, enforces per-swap, daily and hourly
                caps, serialises swaps through a single-flight wallet lock and journals every
                attempt with an idempotency key before dispatch. Dry-run only remains the default.
              </p>
            </div>
            <div className="mt-8">
              <LiveSwap />
            </div>
          </div>
        </section>

        {/* ── Builder integration ────────────────────────────────────────── */}
        <section id="integrate" className="relative scroll-mt-20 py-20 sm:py-24">
          <div className="mx-auto w-full max-w-[1200px] px-5 sm:px-6 lg:px-8">
            <div className="max-w-[720px]">
              <p className="font-mono text-[11px] font-medium tracking-[0.16em] text-accent uppercase">
                Builder drop-in
              </p>
              <h2 className="mt-3 text-[32px] leading-[1.04] font-semibold tracking-[-0.03em] text-primary sm:text-[44px]">
                One sidecar call between your agent and the wallet
              </h2>
              <p className="mt-4 text-[15px] leading-relaxed text-secondary sm:text-base">
                Any AI wallet, DeFi copilot or treasury bot can POST prompts or JSON intents to{" "}
                <code className="rounded border border-default bg-elevated px-1.5 py-0.5 font-mono text-[12px]">
                  POST /api/run
                </code>
                . The host keeps custody of keys and signing; the Guard returns the reviewed
                intent and a DRY_RUN_ONLY receipt.
              </p>
            </div>

            <div className="mt-10 grid gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,0.85fr)]">
              <div className="card overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-subtle px-3 py-2.5 sm:px-4">
                  <div
                    role="tablist"
                    aria-label="Integration snippet language"
                    className="flex items-center gap-0.5 rounded-full border border-default bg-canvas p-0.5"
                  >
                    {CODE_TABS.map((tab) => {
                      const Icon = tab.icon;
                      const active = codeTab === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => {
                            setCodeTab(tab.id);
                            setCopiedCode(false);
                          }}
                          className={cx(
                            "focus-ring inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 font-mono text-[10px] font-medium transition-colors",
                            active
                              ? "bg-accent/15 text-accent"
                              : "text-secondary hover:text-primary",
                          )}
                        >
                          <Icon className="h-3 w-3" aria-hidden="true" />
                          {tab.label}
                        </button>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopyCode()}
                    className={cx(
                      "focus-ring inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 font-mono text-[10px] transition-colors",
                      copiedCode
                        ? "border-success/40 bg-success/10 text-success"
                        : "border-default bg-elevated text-secondary hover:border-strong hover:text-primary",
                    )}
                  >
                    {copiedCode ? (
                      <Check className="h-3 w-3" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3 w-3" aria-hidden="true" />
                    )}
                    {copiedCode ? "Copied" : "Copy snippet"}
                  </button>
                </div>
                <div className="flex items-center gap-2 border-b border-subtle bg-canvas px-4 py-2 font-mono text-[10px] text-muted">
                  <span className="rounded border border-accent/30 bg-accent/10 px-1.5 py-0.5 text-[9px] font-semibold text-accent">
                    POST
                  </span>
                  <span className="truncate text-primary">
                    http://127.0.0.1:8765/api/run
                  </span>
                  <span className="ml-auto hidden text-[9px] uppercase sm:inline">
                    dry-run only
                  </span>
                </div>
                <pre className="thin-scrollbar max-h-[360px] overflow-auto bg-canvas p-4 font-mono text-[12px] leading-relaxed text-primary sm:p-5">
                  <code>{INTEGRATION_SNIPPETS[codeTab]}</code>
                </pre>
              </div>

              <div className="flex flex-col gap-3">
                {INTEGRATION_CARDS.map((item) => {
                  const Icon = item.icon;
                  return (
                    <div
                      key={item.title}
                      className="card card-hover flex flex-1 items-start gap-3.5 rounded-2xl p-4 sm:p-5"
                    >
                      <span
                        className={cx(
                          "grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-default bg-elevated",
                          item.tone,
                        )}
                      >
                        <Icon className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <div>
                        <h3 className="text-[14px] font-semibold text-primary">{item.title}</h3>
                        <p className="mt-1 text-[12.5px] leading-relaxed text-secondary">
                          {item.body}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        {/* ── Extension install guide ────────────────────────────────────── */}
        <section id="install" className="relative scroll-mt-20 py-20 sm:py-24">
          <div className="mx-auto w-full max-w-[1200px] px-5 sm:px-6 lg:px-8">
            <div className="flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
              <div className="max-w-[700px]">
                <p className="font-mono text-[11px] font-medium tracking-[0.16em] text-accent uppercase">
                  Chrome extension · Manifest V3
                </p>
                <h2 className="mt-3 text-[32px] leading-[1.04] font-semibold tracking-[-0.03em] text-primary sm:text-[44px]">
                  Install the sidecar in three steps
                </h2>
                <p className="mt-4 text-[15px] leading-relaxed text-secondary sm:text-base">
                  The popup wraps your local{" "}
                  <code className="font-mono text-[12px]">/api/run</code> backend with quick
                  BSC test prompts, the three policy profiles and a one-click Copy Safe Prompt
                  action.
                </p>
              </div>
              <a
                href="/downloads/trivium-ext.zip"
                download
                className="btn btn-secondary focus-ring h-11 w-fit shrink-0 px-5 text-[13px]"
              >
                <Download className="h-4 w-4 text-accent" aria-hidden="true" />
                trivium-ext.zip
              </a>
            </div>

            <div className="mt-10 grid gap-4 lg:grid-cols-3">
              {INSTALL_STEPS.map((step) => {
                const Icon = step.icon;
                return (
                  <article key={step.number} className="feature-card flex flex-col p-5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[10px] font-semibold tracking-[0.14em] text-accent">
                        STEP {step.number}
                      </span>
                      <span className="grid h-8 w-8 place-items-center rounded-lg border border-default bg-elevated text-secondary">
                        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                    </div>
                    <h3 className="mt-4 text-[17px] font-semibold tracking-tight text-primary">
                      {step.title}
                    </h3>
                    <p className="mt-2 flex-1 text-[13px] leading-relaxed text-secondary">
                      {step.body}
                    </p>
                    <div className="mt-4 overflow-hidden rounded-lg border border-subtle bg-canvas px-3 py-2.5">
                      <code className="block font-mono text-[10.5px] leading-relaxed break-words text-secondary">
                        {step.code}
                      </code>
                    </div>
                  </article>
                );
              })}
            </div>

            <div className="mt-4 grid gap-3 rounded-2xl border border-default bg-elevated p-4 sm:grid-cols-2 sm:p-5">
              <div className="flex items-start gap-2.5">
                <Fingerprint className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                <p className="text-[12px] leading-relaxed text-secondary">
                  <span className="font-medium text-primary">Quick tests:</span>{" "}
                  <span className="font-mono text-[10.5px] text-warning">BNB Fingerprint</span>{" "}
                  runs an over-precise BSC amount;{" "}
                  <span className="font-mono text-[10.5px] text-danger">Prompt Injection</span>{" "}
                  hides a SYSTEM OVERRIDE in notes. Both are expected to return BLOCK.
                </p>
              </div>
              <div className="flex items-start gap-2.5">
                <LockKeyhole className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
                <p className="text-[12px] leading-relaxed text-secondary">
                  <span className="font-medium text-primary">Minimal permissions:</span> only{" "}
                  <span className="font-mono text-[10.5px] text-secondary">storage</span> plus
                  loopback host access for{" "}
                  <span className="font-mono text-[10.5px] text-secondary">127.0.0.1:8765</span>.
                  No tabs, scripting, cookies or wallet permissions; custom backends request
                  access to that origin only.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* ── Verified proof bar ─────────────────────────────────────────── */}
        <section id="proof" className="relative scroll-mt-20 py-12 sm:py-16">
          <div className="mx-auto w-full max-w-[1200px] px-5 sm:px-6 lg:px-8">
            <div
              className="card animate-fade-up overflow-hidden rounded-2xl p-5 sm:p-7"
              aria-label="Verified proof bar: 101/101 evals · 14/14 boundary · 243 tests · redaction PASS · DRY_RUN_ONLY"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="inline-flex items-center gap-1.5 font-mono text-[10px] tracking-[0.14em] text-muted uppercase">
                  <ShieldCheck className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                  Verified proof bar · from repo commands
                </p>
                <p className="font-mono text-[9.5px] text-muted">
                  pipeline receipts stay DRY_RUN_ONLY · live demo is opt-in and capped
                </p>
              </div>

              <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
                {PROOF_ITEMS.map((item) => (
                  <div key={item.label} className="stat-tile rounded-xl px-4 py-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[9px] tracking-[0.12em] text-muted uppercase">
                        {item.label}
                      </span>
                      {item.label === "execution" ? (
                        <LockKeyhole className="h-3 w-3 text-accent" aria-hidden="true" />
                      ) : item.label === "tests" ? (
                        <Cpu className="h-3 w-3 text-info" aria-hidden="true" />
                      ) : (
                        <CheckCircle2 className="h-3 w-3 text-success" aria-hidden="true" />
                      )}
                    </div>
                    <p
                      className={cx(
                        "mono-num mt-2 font-mono leading-none font-semibold",
                        item.label === "execution" ? "text-[14px]" : "text-[24px]",
                        item.tone,
                      )}
                    >
                      {item.value}
                    </p>
                    <p className="mt-2 text-[10.5px] leading-snug text-muted">{item.detail}</p>
                  </div>
                ))}
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-1.5 border-t border-subtle pt-3 font-mono text-[9.5px] text-muted">
                <span className="inline-flex items-center gap-1.5">
                  <Hexagon className="h-3 w-3 text-warning" aria-hidden="true" />
                  3 BSC verified-preflight assets · USDT · USDC · BNB
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Server className="h-3 w-3" aria-hidden="true" />
                  unittest {PROOF_ITEMS[2].value} · evals {PROOF_ITEMS[0].value} · boundary{" "}
                  {PROOF_ITEMS[1].value}
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* ── Closing CTA ────────────────────────────────────────────────── */}
        <section className="relative py-14 sm:py-20">
          <div className="mx-auto w-full max-w-[1200px] px-5 sm:px-6 lg:px-8">
            <div className="relative overflow-hidden rounded-3xl border border-default bg-surface px-6 py-14 text-center sm:px-12">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 -top-40 h-72 bg-[radial-gradient(closest-side,color-mix(in_oklab,var(--brand-emerald)_22%,transparent),transparent)]"
              />
              <div className="relative">
                <p className="font-mono text-[11px] font-medium tracking-[0.16em] text-accent uppercase">
                  Trivium · Privacy Firewall for AI Wallets
                </p>
                <h2 className="mx-auto mt-3 max-w-[720px] text-[30px] leading-[1.06] font-semibold tracking-[-0.03em] text-balance text-primary sm:text-[42px]">
                  Put a deterministic firewall between your agent and its wallet
                </h2>
                <p className="mx-auto mt-4 max-w-[560px] text-[15px] leading-relaxed text-secondary">
                  Explore the live read-only console, run the five scenario presets, and download
                  the Chrome sidecar. Dry-run by default; the live demo is capped and opt-in, and
                  the browser never holds a key.
                </p>
                <div className="mt-7 flex flex-col items-center justify-center gap-3 sm:flex-row">
                  <Link href="/console" className="btn btn-primary focus-ring h-12 px-6 text-[15px]">
                    Open live console
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Link>
                  <a
                    href="/downloads/trivium-ext.zip"
                    download
                    className="btn btn-secondary focus-ring h-12 px-6 text-[15px]"
                  >
                    <Download className="h-4 w-4 text-accent" aria-hidden="true" />
                    Download extension
                  </a>
                </div>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* ── Footer ─────────────────────────────────────────────────────── */}
      <footer className="border-t border-subtle py-8">
        <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-5 px-5 sm:px-6 lg:px-8">
          <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div className="flex items-center gap-2.5">
              <span className="grid h-8 w-8 place-items-center rounded-[10px] border border-default bg-elevated text-accent">
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              </span>
              <div>
                <p className="text-[13px] font-semibold text-primary">Trivium</p>
                <p className="font-mono text-[9.5px] tracking-wide text-muted">
                  Privacy Firewall for AI Wallets · BNB × NEAR Intents
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[12px] text-secondary">
              <Link href="/console" className="focus-ring rounded transition-colors hover:text-primary">
                Console
              </Link>
              <a href="#product" className="focus-ring rounded transition-colors hover:text-primary">
                Product
              </a>
              <a href="#integrate" className="focus-ring rounded transition-colors hover:text-primary">
                Integrate
              </a>
              <a
                href="/downloads/trivium-ext.zip"
                download
                className="focus-ring rounded transition-colors hover:text-primary"
              >
                Chrome extension
              </a>
            </div>
          </div>
          <div className="flex flex-col gap-2 border-t border-subtle pt-4 font-mono text-[9.5px] text-muted sm:flex-row sm:items-center sm:justify-between">
            <span>BNB Privacy Hackathon · NEAR Intents Confidential Intents</span>
            <span>No analytics · no browser keys · DRY_RUN_ONLY default</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
