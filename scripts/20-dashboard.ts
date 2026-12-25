/**
 * Day 3 — local read-only dashboard over traces, evals and live inspect data.
 *
 * Usage: pnpm d3:dashboard [--port=4173] [--host=127.0.0.1]
 *
 * Binds to localhost by default. No write endpoints and no secrets are rendered.
 * `/live` calls the real Agent API read-only when NEAR_INTENTS_AGENT_API_KEY and AGENT_ID are set.
 */
import { createDashboardServer } from "../src/dashboard.js";
import { parseEnv } from "../src/env.js";
import { inspectAgent } from "../src/inspect.js";

function arg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const found = process.argv.slice(2).find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

async function main() {
  const env = parseEnv();
  const host = arg("host") ?? process.env.DASHBOARD_HOST ?? "127.0.0.1";
  const portRaw = arg("port") ?? process.env.DASHBOARD_PORT ?? "4173";
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${portRaw}`);
  }

  const liveReady = Boolean(env.NEAR_INTENTS_AGENT_API_KEY && env.AGENT_ID);
  const server = createDashboardServer({
    traceDir: env.TRACE_DIR,
    reportPath: "EVAL_REPORT.md",
    ...(liveReady ? { liveLoader: () => inspectAgent(env) } : {}),
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  const shownHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  const base = `http://${shownHost}:${actualPort}`;

  console.log(`Day 3 dashboard: ${base}`);
  console.log(`  runs:         ${base}/`);
  console.log(`  evals:        ${base}/eval`);
  console.log(`  live inspect: ${base}/live${liveReady ? "" : " (not configured: missing AGENT_ID or API key)"}`);
  console.log(`  trace dir:    ${env.TRACE_DIR}`);
  console.log("Local read-only server. Press Ctrl+C to stop.");

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
