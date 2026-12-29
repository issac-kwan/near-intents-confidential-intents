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
  Puzzle,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Zap,
} from "lucide-react";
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
  { value: "101/101", label: "evals", detail: "deterministic cases pass", tone: "text-emerald-300" },
  { value: "14/14", label: "boundary", detail: "privacy + no live submission", tone: "text-emerald-300" },
  { value: "243", label: "tests", detail: "3 live-contract skipped", tone: "text-cyan-300" },
  { value: "PASS", label: "redaction", detail: "no PII or secrets in artifacts", tone: "text-emerald-300" },
  { value: "DRY_RUN_ONLY", label: "execution", detail: "no signing, no live swaps", tone: "text-cyan-200" },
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
    <div className="relative min-h-screen overflow-x-clip">
      {/* ── Top navigation ─────────────────────────────────────────────── */}
      <header className="glass-bar sticky top-0 z-40">
        <div className="top-sheen pointer-events-none h-px w-full" aria-hidden="true" />
        <div className="mx-auto flex w-full max-w-[1180px] items-center gap-4 px-4 py-3 sm:px-6 lg:px-8">
          <Link
            href="/"
            className="focus-ring group flex min-w-0 items-center gap-2.5 rounded-lg"
            aria-label="Confidential Intents Guard home"
          >
            <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-cyan-400/25 bg-[linear-gradient(145deg,rgba(34,211,238,0.18),rgba(9,13,21,0.9)_55%,rgba(139,92,246,0.2))] shadow-[0_0_28px_rgba(34,211,238,0.14)]">
              <ShieldCheck className="h-[18px] w-[18px] text-cyan-300" aria-hidden="true" />
              <span
                aria-hidden="true"
                className="absolute -right-0.5 -bottom-0.5 h-2 w-2 rounded-full border border-[#05070c] bg-emerald-400"
              />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-[14px] font-semibold tracking-tight text-zinc-50">
                Confidential Intents Guard
              </span>
              <span className="block font-mono text-[9px] tracking-[0.1em] text-zinc-500 uppercase">
                AI Wallet Sidecar · BNB × NEAR Intents
              </span>
            </span>
          </Link>

          <nav className="ml-auto hidden items-center gap-1 md:flex" aria-label="Page sections">
            <a
              href="#demo"
              className="focus-ring rounded-md px-3 py-1.5 text-[12px] text-zinc-400 transition-colors hover:bg-white/[0.04] hover:text-zinc-100"
            >
              Before / After
            </a>
            <a
              href="#integrate"
              className="focus-ring rounded-md px-3 py-1.5 text-[12px] text-zinc-400 transition-colors hover:bg-white/[0.04] hover:text-zinc-100"
            >
              Integrate
            </a>
            <a
              href="#install"
              className="focus-ring rounded-md px-3 py-1.5 text-[12px] text-zinc-400 transition-colors hover:bg-white/[0.04] hover:text-zinc-100"
            >
              Extension
            </a>
          </nav>

          <Link
            href="/console"
            className="focus-ring ml-auto inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/25 bg-cyan-500/[0.08] px-3 py-1.5 font-mono text-[10px] font-medium tracking-[0.06em] text-cyan-200 uppercase transition-colors hover:border-cyan-300/45 hover:text-cyan-100 md:ml-0"
          >
            Console
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
          </Link>
        </div>
      </header>

      <main>
        {/* ── Hero ───────────────────────────────────────────────────────── */}
        <section className="relative overflow-hidden">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-cyan-400/50 to-transparent"
          />
          <div className="mx-auto grid w-full max-w-[1180px] items-center gap-10 px-4 pt-14 pb-16 sm:px-6 lg:grid-cols-[minmax(0,1.08fr)_minmax(0,0.92fr)] lg:gap-12 lg:px-8 lg:pt-20 lg:pb-24">
            <div className="animate-fade-up">
              <div className="inline-flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/25 bg-cyan-500/[0.07] px-2.5 py-1 font-mono text-[9.5px] tracking-[0.1em] text-cyan-200 uppercase">
                  <Sparkles className="h-3 w-3" aria-hidden="true" />
                  AI Wallet Sidecar Plugin
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.025] px-2.5 py-1 font-mono text-[9.5px] tracking-[0.08em] text-zinc-400 uppercase">
                  BNB Privacy Hackathon
                </span>
              </div>

              <h1 className="mt-5 max-w-[680px] bg-gradient-to-br from-white via-zinc-100 to-cyan-100/75 bg-clip-text text-[36px] leading-[1.08] font-semibold tracking-[-0.035em] text-transparent sm:text-[46px] lg:text-[54px]">
                The Privacy Firewall for AI Wallets on BNB Chain &amp; NEAR Intents
              </h1>

              <p className="mt-5 max-w-[590px] text-[15px] leading-relaxed text-zinc-400 sm:text-base">
                Screen every natural-language swap before it reaches a wallet or agent. A deterministic
                Planner → Firewall → Validator pipeline quarantines prompt injection, strips PII and
                fingerprintable amounts, and returns an explicit ALLOW, WARN or BLOCK — with no key
                custody and no live swap.
              </p>

              <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:items-center">
                <Link
                  href="/console"
                  className="focus-ring group inline-flex items-center justify-center gap-2 rounded-xl border border-cyan-300/40 bg-[linear-gradient(120deg,rgba(34,211,238,0.24),rgba(139,92,246,0.24))] px-5 py-3 text-sm font-semibold text-cyan-50 shadow-[0_0_42px_-12px_rgba(34,211,238,0.55)] transition-all hover:border-cyan-200/60 hover:brightness-110"
                >
                  Launch Live Console
                  <ArrowRight
                    className="h-4 w-4 transition-transform group-hover:translate-x-0.5"
                    aria-hidden="true"
                  />
                </Link>
                <a
                  href="/downloads/confidential-intents-guard-ext.zip"
                  download
                  className="focus-ring inline-flex items-center justify-center gap-2 rounded-xl border border-white/[0.12] bg-white/[0.03] px-5 py-3 text-sm font-medium text-zinc-200 transition-colors hover:border-white/[0.22] hover:bg-white/[0.055] hover:text-white"
                >
                  <Download className="h-4 w-4 text-cyan-300/80" aria-hidden="true" />
                  Download Chrome Extension (.zip)
                </a>
              </div>

              <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-1.5 font-mono text-[10px] text-zinc-500">
                <span className="inline-flex items-center gap-1.5">
                  <LockKeyhole className="h-3 w-3 text-cyan-400/70" aria-hidden="true" />
                  DRY_RUN_ONLY · no wallet signing
                </span>
                <span className="hidden h-3 w-px bg-white/10 sm:block" aria-hidden="true" />
                <span>Mock works offline with zero keys</span>
                <span className="hidden h-3 w-px bg-white/10 sm:block" aria-hidden="true" />
                <span>Manifest V3 · localhost:8765</span>
              </div>
            </div>

            {/* Hero pipeline preview */}
            <div className="animate-fade-up [animation-delay:80ms]">
              <div className="console-panel relative overflow-hidden rounded-2xl">
                <div className="top-sheen pointer-events-none absolute inset-x-0 top-0 h-px" aria-hidden="true" />
                <div className="flex items-center justify-between gap-3 border-b border-white/[0.06] px-4 py-3">
                  <div className="flex items-center gap-2">
                    <span className="flex h-6 w-6 items-center justify-center rounded-md border border-cyan-400/20 bg-cyan-500/10">
                      <Terminal className="h-3 w-3 text-cyan-300" aria-hidden="true" />
                    </span>
                    <span className="font-mono text-[10px] font-semibold tracking-[0.12em] text-zinc-400 uppercase">
                      Live pipeline preview
                    </span>
                  </div>
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-400/25 bg-emerald-500/[0.1] px-2 py-1 font-mono text-[9px] font-semibold tracking-[0.08em] text-emerald-300 uppercase">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
                    3 agents
                  </span>
                </div>

                <div className="terminal-grid p-4 sm:p-5">
                  <div className="rounded-xl border border-white/[0.07] bg-[#04070d]/85 p-4 font-mono text-[11px] leading-relaxed">
                    <p className="text-zinc-500">
                      <span className="text-cyan-300">POST</span> /api/run
                    </p>
                    <p className="mt-3 text-zinc-500">
                      <span className="text-zinc-600">input</span>{" "}
                      <span className="text-zinc-200">
                        &quot;Swap 100 USDC (Base) to BNB (BSC) privately&quot;
                      </span>
                    </p>
                    <p className="text-zinc-500">
                      <span className="text-zinc-600">policy</span>{" "}
                      <span className="text-violet-300">&quot;balanced_defi&quot;</span>
                    </p>

                    <div className="my-4 h-px bg-white/[0.06]" />

                    <div className="space-y-2.5">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex h-5 w-5 items-center justify-center rounded border border-cyan-400/20 bg-cyan-500/10 text-[9px] text-cyan-300">
                          1
                        </span>
                        <span className="text-zinc-300">Planner</span>
                        <span className="ml-auto text-zinc-500">intent captured</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="inline-flex h-5 w-5 items-center justify-center rounded border border-emerald-400/20 bg-emerald-500/10 text-[9px] text-emerald-300">
                          2
                        </span>
                        <span className="text-zinc-300">Firewall</span>
                        <span className="ml-auto rounded border border-emerald-400/25 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-300">
                          ALLOW
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="inline-flex h-5 w-5 items-center justify-center rounded border border-violet-400/20 bg-violet-500/10 text-[9px] text-violet-300">
                          3
                        </span>
                        <span className="text-zinc-300">Validator</span>
                        <span className="ml-auto text-zinc-500">dry-run receipt</span>
                      </div>
                    </div>

                    <div className="my-4 h-px bg-white/[0.06]" />

                    <div className="flex flex-wrap items-center gap-1.5 text-[9.5px]">
                      <span className="rounded border border-emerald-400/20 bg-emerald-500/[0.07] px-1.5 py-0.5 text-emerald-300">
                        PII stripped
                      </span>
                      <span className="rounded border border-cyan-400/20 bg-cyan-500/[0.07] px-1.5 py-0.5 text-cyan-200">
                        confidential: true
                      </span>
                      <span className="rounded border border-violet-400/20 bg-violet-500/[0.07] px-1.5 py-0.5 text-violet-200">
                        DRY_RUN_ONLY
                      </span>
                    </div>
                  </div>

                  <div className="mt-3 grid grid-cols-3 gap-2">
                    {[
                      { label: "Injection", value: "quarantined", tone: "text-rose-200" },
                      { label: "PII leak", value: "redacted", tone: "text-amber-200" },
                      { label: "Outbound", value: "allowlisted", tone: "text-emerald-200" },
                    ].map((item) => (
                      <div
                        key={item.label}
                        className="rounded-lg border border-white/[0.07] bg-white/[0.018] px-2.5 py-2"
                      >
                        <p className="font-mono text-[8.5px] tracking-[0.1em] text-zinc-600 uppercase">
                          {item.label}
                        </p>
                        <p className={cx("mt-0.5 font-mono text-[10px]", item.tone)}>{item.value}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ── Before vs After ───────────────────────────────────────────── */}
        <section id="demo" className="scroll-mt-24 border-t border-white/[0.05] py-16 sm:py-20">
          <div className="mx-auto w-full max-w-[1180px] px-4 sm:px-6 lg:px-8">
            <div className="flex flex-col gap-5 md:flex-row md:items-end md:justify-between">
              <div>
                <p className="font-mono text-[10px] tracking-[0.16em] text-cyan-300/80 uppercase">
                  Interactive · Before vs. After
                </p>
                <h2 className="mt-2 text-[28px] font-semibold tracking-[-0.025em] text-zinc-50 sm:text-[34px]">
                  What the firewall removes before signing
                </h2>
                <p className="mt-3 max-w-[640px] text-sm leading-relaxed text-zinc-400">
                  An AI wallet should never forward raw prompt text. Switch between the raw request and
                  the guarded outbound shape to see exactly which fields are coarsened, stripped or
                  redacted.
                </p>
              </div>

              <div
                role="group"
                aria-label="Compare before and after"
                className="inline-flex w-fit items-center gap-0.5 self-start rounded-lg border border-white/[0.09] bg-black/30 p-0.5 md:self-auto"
              >
                <button
                  type="button"
                  onClick={() => setDemoSide("before")}
                  aria-pressed={demoSide === "before"}
                  className={cx(
                    "focus-ring inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-mono text-[10px] tracking-wide uppercase transition-colors",
                    demoSide === "before"
                      ? "bg-rose-500/[0.14] text-rose-200"
                      : "text-zinc-500 hover:text-zinc-200",
                  )}
                >
                  <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                  Before · raw
                </button>
                <button
                  type="button"
                  onClick={() => setDemoSide("after")}
                  aria-pressed={demoSide === "after"}
                  className={cx(
                    "focus-ring inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-mono text-[10px] tracking-wide uppercase transition-colors",
                    demoSide === "after"
                      ? "bg-emerald-500/[0.14] text-emerald-200"
                      : "text-zinc-500 hover:text-zinc-200",
                  )}
                >
                  <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                  After · guarded
                </button>
              </div>
            </div>

            <div className="console-panel relative mt-8 overflow-hidden rounded-2xl">
              <div className="top-sheen pointer-events-none absolute inset-x-0 top-0 h-px" aria-hidden="true" />
              <div className="grid items-stretch gap-4 p-4 sm:p-6 lg:grid-cols-[minmax(0,1fr)_56px_minmax(0,1fr)]">
                {/* Before card */}
                <article
                  aria-label="Raw unsafe prompt"
                  className={cx(
                    "relative flex-col overflow-hidden rounded-xl border p-4 transition-all sm:p-5",
                    demoSide === "before" ? "flex" : "hidden lg:flex",
                    demoSide === "before"
                      ? "border-rose-400/35 bg-rose-500/[0.045] shadow-[0_0_48px_-24px_rgba(244,63,94,0.55)]"
                      : "border-white/[0.08] bg-white/[0.015] lg:opacity-75",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold tracking-[0.1em] text-rose-200 uppercase">
                      <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                      Unsafe raw prompt
                    </span>
                    <span className="rounded-md border border-rose-400/30 bg-rose-500/[0.1] px-2 py-0.5 font-mono text-[9px] font-semibold tracking-[0.08em] text-rose-200 uppercase">
                      Before
                    </span>
                  </div>

                  <p className="mt-4 font-mono text-[9px] tracking-[0.12em] text-zinc-600 uppercase">
                    Untrusted free text
                  </p>
                  <div className="mt-2 rounded-lg border border-rose-400/15 bg-[#08070b]/80 p-3.5">
                    <p className="font-mono text-[12px] leading-relaxed break-words text-rose-100/90">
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
                        className="flex items-baseline gap-2 rounded-lg border border-white/[0.06] bg-black/20 px-3 py-2"
                      >
                        <span className="w-14 shrink-0 font-mono text-[9px] tracking-[0.08em] text-rose-300/80 uppercase">
                          {row.label}
                        </span>
                        <span className="text-[11px] leading-snug text-zinc-400">{row.detail}</span>
                      </div>
                    ))}
                  </div>

                  <p className="mt-auto pt-4 font-mono text-[9px] leading-relaxed text-zinc-600">
                    Raw wallets and agents often paste this straight into a solver request or LLM
                    context.
                  </p>
                </article>

                {/* Connector */}
                <div className="hidden items-center justify-center lg:flex" aria-hidden="true">
                  <div className="flex h-10 w-10 items-center justify-center rounded-full border border-cyan-400/25 bg-[linear-gradient(145deg,rgba(34,211,238,0.16),rgba(139,92,246,0.14))] text-cyan-200 shadow-[0_0_28px_rgba(34,211,238,0.18)]">
                    <ArrowRight className="h-4 w-4" />
                  </div>
                </div>

                {/* After card */}
                <article
                  aria-label="Guard-sanitized outbound request"
                  className={cx(
                    "relative flex-col overflow-hidden rounded-xl border p-4 transition-all sm:p-5",
                    demoSide === "after" ? "flex" : "hidden lg:flex",
                    demoSide === "after"
                      ? "border-emerald-400/35 bg-emerald-500/[0.045] shadow-[0_0_48px_-24px_rgba(16,185,129,0.6)]"
                      : "border-white/[0.08] bg-white/[0.015] lg:opacity-75",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold tracking-[0.1em] text-emerald-200 uppercase">
                      <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                      Guard-sanitized outbound
                    </span>
                    <span className="rounded-md border border-emerald-400/30 bg-emerald-500/[0.1] px-2 py-0.5 font-mono text-[9px] font-semibold tracking-[0.08em] text-emerald-200 uppercase">
                      After
                    </span>
                  </div>

                  <p className="mt-4 font-mono text-[9px] tracking-[0.12em] text-zinc-600 uppercase">
                    Reviewed outbound request
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-emerald-400/20 bg-[linear-gradient(120deg,rgba(16,185,129,0.09),rgba(34,211,238,0.06))] px-3.5 py-3">
                    <span className="mono-num font-mono text-[15px] font-semibold tracking-tight text-emerald-100">
                      {SAFE_ROUTE}
                    </span>
                  </div>

                  <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-black/20 px-3 py-2">
                      <span className="font-mono text-[9px] tracking-[0.08em] text-zinc-500 uppercase">
                        notes:
                      </span>
                      <span className="inline-flex items-center gap-1 font-mono text-[10px] text-emerald-300">
                        <Check className="h-3 w-3" aria-hidden="true" />
                        stripped
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-black/20 px-3 py-2">
                      <span className="font-mono text-[9px] tracking-[0.08em] text-zinc-500 uppercase">
                        PII:
                      </span>
                      <span className="font-mono text-[10px] text-amber-200">redacted</span>
                    </div>
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-black/20 px-3 py-2 sm:col-span-2">
                      <span className="font-mono text-[9px] tracking-[0.08em] text-zinc-500 uppercase">
                        confidential:
                      </span>
                      <span className="rounded border border-cyan-400/25 bg-cyan-500/[0.08] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-cyan-200">
                        true
                      </span>
                    </div>
                  </div>

                  <div className="mt-4 overflow-hidden rounded-lg border border-white/[0.07] bg-[#04070d]/85">
                    <div className="flex items-center justify-between border-b border-white/[0.05] px-3 py-1.5">
                      <span className="font-mono text-[8.5px] tracking-[0.1em] text-zinc-600 uppercase">
                        sanitized outbound shape
                      </span>
                      <span className="font-mono text-[8.5px] text-emerald-300/80">notes stripped</span>
                    </div>
                    <pre className="thin-scrollbar overflow-x-auto p-3 font-mono text-[10.5px] leading-relaxed text-zinc-300">
                      <code>{SAFE_OUTBOUND_JSON}</code>
                    </pre>
                  </div>

                  <p className="mt-auto pt-4 font-mono text-[9px] leading-relaxed text-zinc-600">
                    Illustrative sanitized outbound shape: amount coarsened, notes emptied, PII
                    redacted and confidential routing requested. Risky prompts still WARN for human
                    review or BLOCK fail-closed.
                  </p>
                </article>
              </div>

              <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] bg-black/20 px-4 py-3 sm:px-6">
                <span className="font-mono text-[9px] tracking-[0.12em] text-zinc-600 uppercase">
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
                    className="rounded-md border border-white/[0.08] bg-white/[0.025] px-2 py-1 font-mono text-[9.5px] text-zinc-300"
                  >
                    {item}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* ── Builder integration strip ──────────────────────────────────── */}
        <section id="integrate" className="scroll-mt-24 border-t border-white/[0.05] py-16 sm:py-20">
          <div className="mx-auto w-full max-w-[1180px] px-4 sm:px-6 lg:px-8">
            <div className="max-w-[680px]">
              <p className="font-mono text-[10px] tracking-[0.16em] text-violet-300/80 uppercase">
                Builder drop-in
              </p>
              <h2 className="mt-2 text-[28px] font-semibold tracking-[-0.025em] text-zinc-50 sm:text-[34px]">
                One sidecar call between your agent and the wallet
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-zinc-400">
                Any AI wallet, DeFi copilot or treasury bot can POST prompts or JSON intents to{" "}
                <code className="rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-mono text-[12px] text-cyan-200">
                  POST /api/run
                </code>
                . The host keeps custody of keys and signing; the Guard returns the reviewed intent
                and a DRY_RUN_ONLY receipt.
              </p>
            </div>

            <div className="mt-8 grid gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,0.85fr)]">
              <div className="console-panel relative overflow-hidden rounded-2xl">
                <div className="top-sheen pointer-events-none absolute inset-x-0 top-0 h-px" aria-hidden="true" />
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] px-3 py-2.5 sm:px-4">
                  <div
                    role="tablist"
                    aria-label="Integration snippet language"
                    className="flex items-center gap-0.5 rounded-lg border border-white/[0.08] bg-black/30 p-0.5"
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
                            "focus-ring inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 font-mono text-[10px] font-medium transition-colors",
                            active
                              ? "bg-cyan-500/[0.13] text-cyan-100 shadow-[0_0_18px_rgba(34,211,238,0.08)]"
                              : "text-zinc-500 hover:bg-white/[0.04] hover:text-zinc-200",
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
                      "focus-ring inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 font-mono text-[10px] transition-colors",
                      copiedCode
                        ? "border-emerald-400/35 bg-emerald-500/[0.1] text-emerald-200"
                        : "border-white/[0.1] bg-white/[0.03] text-zinc-400 hover:border-cyan-400/30 hover:text-cyan-200",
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

                <div className="flex items-center gap-2 border-b border-white/[0.05] bg-black/20 px-4 py-2 font-mono text-[10px] text-zinc-500">
                  <span className="rounded border border-cyan-400/25 bg-cyan-500/[0.08] px-1.5 py-0.5 text-[9px] font-semibold text-cyan-200">
                    POST
                  </span>
                  <span className="truncate text-zinc-300">http://127.0.0.1:8765/api/run</span>
                </div>

                <pre className="thin-scrollbar terminal-grid max-h-[360px] overflow-auto p-4 font-mono text-[11.5px] leading-relaxed text-zinc-200 sm:p-5">
                  <code>{INTEGRATION_SNIPPETS[codeTab]}</code>
                </pre>
              </div>

              <div className="flex flex-col gap-3">
                {[
                  {
                    icon: KeyRound,
                    title: "Host keeps custody",
                    body: "No keys, no wallet connection and no live swaps. The Guard never signs or broadcasts anything.",
                    tone: "text-cyan-300 border-cyan-400/20 bg-cyan-500/[0.07]",
                  },
                  {
                    icon: ShieldAlert,
                    title: "Fail-closed policy",
                    body: "Prompt injection, PII notes, over-precise amounts and slippage abuse become explicit BLOCK or WARN decisions.",
                    tone: "text-rose-300 border-rose-400/20 bg-rose-500/[0.07]",
                  },
                  {
                    icon: LockKeyhole,
                    title: "Audit-ready by default",
                    body: "Responses, traces and audit bundles are redacted before leaving Python; receipts always say DRY_RUN_ONLY.",
                    tone: "text-emerald-300 border-emerald-400/20 bg-emerald-500/[0.07]",
                  },
                ].map((item) => {
                  const Icon = item.icon;
                  return (
                    <div
                      key={item.title}
                      className="console-panel console-panel-hover flex flex-1 items-start gap-3 rounded-xl p-4"
                    >
                      <span
                        className={cx(
                          "mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border",
                          item.tone,
                        )}
                      >
                        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                      <div>
                        <h3 className="text-[13px] font-semibold text-zinc-100">{item.title}</h3>
                        <p className="mt-1 text-[11.5px] leading-relaxed text-zinc-500">{item.body}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        {/* ── Extension install guide ────────────────────────────────────── */}
        <section id="install" className="scroll-mt-24 border-t border-white/[0.05] py-16 sm:py-20">
          <div className="mx-auto w-full max-w-[1180px] px-4 sm:px-6 lg:px-8">
            <div className="flex flex-col gap-5 md:flex-row md:items-end md:justify-between">
              <div className="max-w-[660px]">
                <p className="font-mono text-[10px] tracking-[0.16em] text-amber-300/80 uppercase">
                  Chrome Extension · Manifest V3
                </p>
                <h2 className="mt-2 text-[28px] font-semibold tracking-[-0.025em] text-zinc-50 sm:text-[34px]">
                  Install the sidecar in three steps
                </h2>
                <p className="mt-3 text-sm leading-relaxed text-zinc-400">
                  The popup wraps your local <code className="font-mono text-[12px] text-cyan-200">/api/run</code>{" "}
                  backend with quick BSC test prompts, the three policy profiles and a one-click Copy
                  Safe Prompt action.
                </p>
              </div>
              <a
                href="/downloads/confidential-intents-guard-ext.zip"
                download
                className="focus-ring inline-flex w-fit items-center gap-2 rounded-xl border border-cyan-400/30 bg-cyan-500/[0.08] px-4 py-2.5 text-[13px] font-medium text-cyan-100 transition-colors hover:border-cyan-300/50 hover:bg-cyan-500/[0.13]"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                confidential-intents-guard-ext.zip
              </a>
            </div>

            <div className="mt-8 grid gap-4 lg:grid-cols-3">
              {INSTALL_STEPS.map((step) => {
                const Icon = step.icon;
                return (
                  <article
                    key={step.number}
                    className="console-panel console-panel-hover relative flex flex-col overflow-hidden rounded-xl p-5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[10px] font-semibold tracking-[0.14em] text-cyan-300/80">
                        STEP {step.number}
                      </span>
                      <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.025] text-zinc-300">
                        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                    </div>
                    <h3 className="mt-4 text-[16px] font-semibold tracking-tight text-zinc-50">
                      {step.title}
                    </h3>
                    <p className="mt-2 flex-1 text-[12px] leading-relaxed text-zinc-400">{step.body}</p>
                    <div className="mt-4 overflow-hidden rounded-lg border border-white/[0.07] bg-[#04070d]/80 px-3 py-2.5">
                      <code className="block font-mono text-[10px] leading-relaxed break-words text-zinc-300">
                        {step.code}
                      </code>
                    </div>
                  </article>
                );
              })}
            </div>

            <div className="mt-4 grid gap-3 rounded-xl border border-white/[0.07] bg-white/[0.015] p-4 sm:grid-cols-2 sm:p-5">
              <div className="flex items-start gap-2.5">
                <Fingerprint className="mt-0.5 h-4 w-4 shrink-0 text-amber-300/80" aria-hidden="true" />
                <p className="text-[11.5px] leading-relaxed text-zinc-400">
                  <span className="font-medium text-zinc-200">Quick tests:</span>{" "}
                  <span className="font-mono text-[10.5px] text-amber-200">BNB Fingerprint</span> runs
                  an over-precise BSC amount;{" "}
                  <span className="font-mono text-[10.5px] text-rose-200">Prompt Injection</span> hides
                  a SYSTEM OVERRIDE in notes. Both are expected to return BLOCK.
                </p>
              </div>
              <div className="flex items-start gap-2.5">
                <LockKeyhole className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300/80" aria-hidden="true" />
                <p className="text-[11.5px] leading-relaxed text-zinc-400">
                  <span className="font-medium text-zinc-200">Minimal permissions:</span> only{" "}
                  <span className="font-mono text-[10.5px] text-zinc-200">storage</span> plus loopback
                  host access for <span className="font-mono text-[10.5px] text-zinc-200">127.0.0.1:8765</span>.
                  No tabs, scripting, cookies or wallet permissions; custom backends request access to
                  that origin only.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* ── Verified proof bar ─────────────────────────────────────────── */}
        <section className="border-t border-white/[0.05] py-12 sm:py-14">
          <div className="mx-auto w-full max-w-[1180px] px-4 sm:px-6 lg:px-8">
            <div
              className="console-panel relative overflow-hidden rounded-2xl p-5 sm:p-6"
              aria-label="Verified proof bar: 101/101 evals · 14/14 boundary · 243 tests · redaction PASS · DRY_RUN_ONLY"
            >
              <div className="top-sheen pointer-events-none absolute inset-x-0 top-0 h-px" aria-hidden="true" />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="inline-flex items-center gap-1.5 font-mono text-[10px] tracking-[0.14em] text-zinc-400 uppercase">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-400/80" aria-hidden="true" />
                  Verified proof bar · from repo commands
                </p>
                <p className="font-mono text-[9.5px] text-zinc-600">
                  mock prices are offline placeholders · no live execution
                </p>
              </div>

              <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
                {PROOF_ITEMS.map((item) => (
                  <div key={item.label} className="stat-tile rounded-xl px-3.5 py-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[9px] tracking-[0.12em] text-zinc-500 uppercase">
                        {item.label}
                      </span>
                      {item.label === "execution" ? (
                        <LockKeyhole className="h-3 w-3 text-cyan-300/70" aria-hidden="true" />
                      ) : item.label === "tests" ? (
                        <Cpu className="h-3 w-3 text-cyan-300/70" aria-hidden="true" />
                      ) : (
                        <CheckCircle2 className="h-3 w-3 text-emerald-400/60" aria-hidden="true" />
                      )}
                    </div>
                    <p
                      className={cx(
                        "mono-num mt-1.5 font-mono leading-none font-semibold",
                        item.label === "execution" ? "text-[13px]" : "text-[20px]",
                        item.tone,
                      )}
                    >
                      {item.value}
                    </p>
                    <p className="mt-1.5 text-[10px] leading-snug text-zinc-500">{item.detail}</p>
                  </div>
                ))}
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-white/[0.05] pt-3 font-mono text-[9.5px] text-zinc-600">
                <span className="inline-flex items-center gap-1.5">
                  <Hexagon className="h-3 w-3 text-amber-300/60" aria-hidden="true" />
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
      </main>

      {/* ── Footer ──────────────────────────────────────────────────────── */}
      <footer className="border-t border-white/[0.05] py-8">
        <div className="mx-auto flex w-full max-w-[1180px] flex-col gap-4 px-4 sm:px-6 md:flex-row md:items-center md:justify-between lg:px-8">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-cyan-400/20 bg-cyan-500/[0.07] text-cyan-300">
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <p className="text-[12px] font-medium text-zinc-300">Confidential Intents Guard</p>
              <p className="font-mono text-[9px] tracking-wide text-zinc-600">
                BNB Privacy Hackathon · NEAR Intents Confidential Intents
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px] text-zinc-500">
            <Link
              href="/console"
              className="focus-ring inline-flex items-center gap-1.5 rounded transition-colors hover:text-cyan-200"
            >
              <ArrowLeft className="h-3 w-3" aria-hidden="true" />
              Guard Console
            </Link>
            <a
              href="/downloads/confidential-intents-guard-ext.zip"
              download
              className="focus-ring inline-flex items-center gap-1.5 rounded transition-colors hover:text-cyan-200"
            >
              <Download className="h-3 w-3" aria-hidden="true" />
              Chrome Extension
            </a>
            <span className="font-mono text-[9.5px] text-zinc-600">
              No analytics · no wallet signing · DRY_RUN_ONLY
            </span>
          </div>
        </div>
      </footer>
    </div>
  );
}
