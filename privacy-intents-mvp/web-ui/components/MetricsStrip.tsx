import { CheckCircle2, Hexagon, LockKeyhole, ShieldCheck } from "lucide-react";

const PROOF_ITEMS = [
  {
    label: "evals",
    value: "101/101",
    detail: "deterministic cases pass",
    tone: "text-emerald-300",
  },
  {
    label: "boundary",
    value: "14/14",
    detail: "privacy + no live submission",
    tone: "text-emerald-300",
  },
  {
    label: "unit tests",
    value: "239",
    detail: "3 live-contract skipped",
    tone: "text-cyan-300",
  },
  {
    label: "redaction",
    value: "PASS",
    detail: "no PII/secrets in artifacts",
    tone: "text-emerald-300",
  },
  {
    label: "BSC preflight",
    value: "3 assets",
    detail: "USDT · USDC · BNB verified",
    tone: "text-amber-200",
  },
];

export function MetricsStrip() {
  return (
    <footer className="mt-2 border-t border-white/[0.06] pt-5 pb-2" aria-label="Verification proof strip">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 font-mono text-[9px] tracking-[0.16em] text-zinc-500 uppercase">
          <ShieldCheck className="h-3 w-3 text-emerald-400/70" aria-hidden="true" />
          Proof strip · verified offline from repo commands
        </p>
        <p className="font-mono text-[9px] tracking-wide text-zinc-600">
          mock prices are offline placeholders · no live execution
        </p>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
        {PROOF_ITEMS.map((item) => (
          <div key={item.label} className="stat-tile rounded-lg px-3 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[9px] tracking-[0.12em] text-zinc-500 uppercase">
                {item.label}
              </span>
              {item.label === "BSC preflight" ? (
                <Hexagon className="h-3 w-3 text-amber-300/70" aria-hidden="true" />
              ) : item.label === "redaction" ? (
                <LockKeyhole className="h-3 w-3 text-emerald-300/70" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="h-3 w-3 text-zinc-600" aria-hidden="true" />
              )}
            </div>
            <p className={`mono-num mt-1 font-mono text-base leading-none font-semibold ${item.tone}`}>
              {item.value}
            </p>
            <p className="mt-1 truncate text-[10px] text-zinc-500">{item.detail}</p>
          </div>
        ))}
      </div>
      <p className="mt-3 text-center font-mono text-[9px] tracking-wide text-zinc-600">
        Offline benchmarks: unittest · evals/run_evals.py · evals/boundary.py · evals/check_redaction.py
        · /v1/tokens preflight snapshots · read-only console, no analytics or wallet signing
      </p>
    </footer>
  );
}
