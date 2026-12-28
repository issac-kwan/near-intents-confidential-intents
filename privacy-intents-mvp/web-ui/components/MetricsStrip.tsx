import { Lock } from "lucide-react";

const METRICS = [
  "162+ unit tests",
  "84/84 evals",
  "11/11 boundary",
  "redaction PASS",
  "DRY_RUN_ONLY",
];

export function MetricsStrip() {
  return (
    <footer className="mt-2 flex flex-col items-center gap-2 border-t border-white/[0.06] pt-5 pb-2 text-center">
      <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-[11px] tracking-wide text-zinc-500">
        <Lock className="h-3 w-3 text-emerald-400/70" aria-hidden="true" />
        {METRICS.map((metric, index) => (
          <span key={metric} className="inline-flex items-center gap-2.5">
            {index > 0 ? (
              <span aria-hidden="true" className="text-zinc-700">
                ·
              </span>
            ) : null}
            <span className="font-mono tabular-nums">{metric}</span>
          </span>
        ))}
      </div>
      <p className="text-[10px] text-zinc-600">
        Verified offline repo benchmarks · read-only console · no analytics or wallet signing
      </p>
    </footer>
  );
}
