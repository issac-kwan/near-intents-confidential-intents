/**
 * Day 2 — run the deterministic eval suite and write EVAL_REPORT.md.
 *
 * Usage: pnpm eval [--scenarios=evals/scenarios.jsonl] [--policy=config/policy.json]
 *                  [--out=EVAL_REPORT.md] [--traces=state/traces]
 */
import { resolve } from "node:path";
import { runEvalSuite } from "../src/evals.js";

function arg(name: string, fallback: string): string {
  const prefix = `--${name}=`;
  const found = process.argv.slice(2).find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
}

async function main() {
  const scenariosPath = resolve(arg("scenarios", "evals/scenarios.jsonl"));
  const policyPath = resolve(arg("policy", "config/policy.json"));
  const reportPath = resolve(arg("out", "EVAL_REPORT.md"));
  const traceDir = resolve(arg("traces", "state/traces"));

  const suite = await runEvalSuite({ scenariosPath, policyPath, traceDir, reportPath });

  for (const r of suite.results) {
    console.log(`${r.passed ? "PASS" : "FAIL"}  ${r.scenario.id}  ${r.scenario.title}`);
    if (!r.passed) {
      for (const check of [...r.checks, ...r.invariants].filter((c) => !c.pass)) {
        console.log(`      ✗ ${check.name}: ${check.detail}`);
      }
    }
  }
  console.log("");
  console.log(
    `Scenarios ${suite.passed}/${suite.total} · grader checks ${suite.checks.passed}/${suite.checks.total} · invariants ${suite.invariants.passed}/${suite.invariants.total}`,
  );
  console.log(`Report: ${reportPath}`);
  console.log(`Trajectories: ${traceDir}`);
  if (suite.passed !== suite.total) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
