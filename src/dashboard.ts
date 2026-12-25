import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { basename, join } from "node:path";
import { AgentApiError } from "@near-intents-agent-api/sdk";
import { ASSETS } from "./assets.js";
import type { InspectView } from "./inspect.js";
import type { TrajectoryEvent } from "./trajectory.js";

/**
 * Day 3 — local read-only dashboard over trajectory JSONL, the eval report and live inspect data.
 *
 * No framework, no CDN, no write endpoints. Every dynamic value is HTML-escaped; the server only
 * renders local files and optional read-only Agent API inspection results.
 */

export type TraceParseError = { line: number; message: string };

export type SwapSummary = {
  status: string;
  correlationId: string | null;
  replayed: boolean;
  blocked: boolean;
  code: string | null;
  origin: string | null;
  destination: string | null;
  amount: string | null;
  idempotencyKey: string | null;
};

export type RunSummary = {
  file: string;
  session: number;
  runId: string;
  kind: "eval" | "demo" | "live" | "run";
  label: string;
  title: string;
  agentId: string | null;
  startedAt: string | null;
  endedAt: string | null;
  durationMs: number | null;
  eventCount: number;
  toolCalls: number;
  guardAllow: number;
  guardDeny: number;
  replays: number;
  liveSwaps: number;
  successfulSwaps: number;
  swaps: SwapSummary[];
  deniedCodes: Record<string, number>;
  finalStatus: string;
  finished: boolean;
  errorEvents: number;
};

export type TraceSession = {
  file: string;
  index: number;
  events: TrajectoryEvent[];
  summary: RunSummary;
};

export type DashboardOptions = {
  traceDir: string;
  reportPath?: string;
  /** Optional read-only live inspect loader. Omit to show a "not configured" notice. */
  liveLoader?: () => Promise<InspectView>;
};

type Rec = Record<string, unknown>;

function asRec(value: unknown): Rec | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Rec) : null;
}

function text(rec: Rec | null, key: string): string | null {
  const value = rec?.[key];
  return typeof value === "string" ? value : null;
}

function firstEvent(events: TrajectoryEvent[], type: string): Rec | null {
  return asRec(events.find((e) => e.type === type));
}

function lastEvent(events: TrajectoryEvent[], type: string): Rec | null {
  return asRec([...events].reverse().find((e) => e.type === type));
}

function swapStatusOf(ev: TrajectoryEvent): string {
  if (ev.blocked === true) return "DENIED";
  if (ev.ok === false) return "ERROR";
  if (typeof ev.status === "string") return ev.status;
  const status = asRec(ev.status);
  if (typeof status?.status === "string") return status.status;
  const result = asRec(ev.result);
  if (typeof result?.status === "string") return result.status;
  const resultStatus = asRec(result?.status);
  if (typeof resultStatus?.status === "string") return resultStatus.status;
  return ev.ok === true ? "OK" : "UNKNOWN";
}

export function summarizeSession(file: string, index: number, events: TrajectoryEvent[]): RunSummary {
  const started = firstEvent(events, "run_started");
  const finished = lastEvent(events, "run_finished");
  const guard = events.filter((e) => e.type === "guard_decision");
  const toolCalls = events.filter((e) => e.type === "tool_call");

  // Match each execute_swap result to the immediately preceding execute_swap call input.
  const pendingSwapInputs: Rec[] = [];
  const swaps: SwapSummary[] = [];
  for (const ev of events) {
    if (ev.type === "tool_call" && ev.tool === "execute_swap") {
      pendingSwapInputs.push(asRec(ev.input) ?? {});
      continue;
    }
    if (ev.type !== "tool_result" || ev.tool !== "execute_swap") continue;
    const input = pendingSwapInputs.shift() ?? {};
    const key = text(asRec(ev), "idempotency_key") ?? text(asRec(ev.result), "idempotency_key") ?? text(input, "idempotency_key");
    const status = swapStatusOf(ev);
    swaps.push({
      status,
      correlationId: text(asRec(ev), "correlation_id") ?? text(asRec(ev.status), "correlation_id"),
      replayed: ev.replayed === true || status === "REPLAYED",
      blocked: ev.blocked === true || status === "DENIED",
      code: text(asRec(ev), "code"),
      origin: text(input, "origin_asset"),
      destination: text(input, "destination_asset"),
      amount: text(input, "amount"),
      idempotencyKey: key,
    });
  }

  const guardAllow = guard.filter((e) => e.decision === "allow").length;
  const guardDeny = guard.filter((e) => e.decision === "deny").length;
  const replays = guard.filter((e) => e.replay === true).length;
  const deniedCodes: Record<string, number> = {};
  for (const ev of guard) {
    if (ev.decision !== "deny") continue;
    const code = text(asRec(ev), "code") ?? "denied";
    deniedCodes[code] = (deniedCodes[code] ?? 0) + 1;
  }

  const liveSwaps = swaps.filter((s) => !s.replayed && !s.blocked);
  const successfulSwaps = liveSwaps.filter((s) => s.status === "SUCCESS").length;
  const lastSwap = [...swaps].reverse().find((s) => !s.replayed) ?? swaps[swaps.length - 1];

  const runId = text(started, "run_id") ?? text(asRec(events[0]), "run_id") ?? file.replace(/\.jsonl$/, "");
  const scenarioId = text(started, "scenario_id");
  const startedTitle = text(started, "title");
  const mode = text(finished, "mode") ?? text(started, "mode");
  const kind: RunSummary["kind"] =
    scenarioId || runId.startsWith("eval_") ? "eval" : runId.startsWith("swap_") ? "live" : runId.startsWith("demo_") ? "demo" : "run";
  const label = scenarioId ?? runId;
  const title =
    startedTitle ?? (kind === "demo" ? `Demo (${mode ?? "session"})` : kind === "live" ? "Guarded live swap" : label);

  const startedAt = text(asRec(events[0]), "ts");
  const endedAt = text(asRec(events[events.length - 1]), "ts");
  const startMs = startedAt ? Date.parse(startedAt) : Number.NaN;
  const endMs = endedAt ? Date.parse(endedAt) : Number.NaN;
  const durationMs = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs ? endMs - startMs : null;

  let finalStatus: string;
  if (finished) {
    if (typeof finished.status === "string") finalStatus = finished.status;
    else if (finished.ok === false || typeof finished.error === "string") finalStatus = "ERROR";
    else if (lastSwap?.blocked) finalStatus = "BLOCKED";
    else if (lastSwap) finalStatus = lastSwap.status === "DENIED" ? "BLOCKED" : lastSwap.status;
    else if (guardDeny > 0 && guardDeny === guard.length) finalStatus = "BLOCKED";
    else finalStatus = "COMPLETED";
  } else if (lastSwap) {
    finalStatus = lastSwap.blocked ? "BLOCKED" : lastSwap.status;
  } else {
    finalStatus = events.length === 0 ? "EMPTY" : "INCOMPLETE";
  }

  return {
    file,
    session: index,
    runId,
    kind,
    label,
    title,
    agentId: text(started, "agent_id"),
    startedAt,
    endedAt,
    durationMs,
    eventCount: events.length,
    toolCalls: toolCalls.length,
    guardAllow,
    guardDeny,
    replays,
    liveSwaps: liveSwaps.length,
    successfulSwaps,
    swaps,
    deniedCodes,
    finalStatus,
    finished: finished !== null,
    errorEvents: events.filter((e) => e.type === "error").length,
  };
}

/** Parses a JSONL trace and splits concatenated sessions (e.g. legacy files) on seq resets. */
export function parseTrajectoryText(file: string, raw: string): { sessions: TraceSession[]; parseErrors: TraceParseError[] } {
  const events: TrajectoryEvent[] = [];
  const parseErrors: TraceParseError[] = [];
  raw.split(/\r?\n/).forEach((line, i) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const rec = asRec(parsed);
      if (!rec || typeof rec.type !== "string" || typeof rec.seq !== "number") {
        throw new Error("event must have string type and numeric seq");
      }
      events.push(parsed as TrajectoryEvent);
    } catch (error) {
      parseErrors.push({ line: i + 1, message: error instanceof Error ? error.message : String(error) });
    }
  });

  const groups: TrajectoryEvent[][] = [];
  let current: TrajectoryEvent[] = [];
  let lastSeq = -1;
  for (const event of events) {
    const startsNew = event.type === "run_started" && current.length > 0;
    const seqReset = current.length > 0 && event.seq <= lastSeq;
    if (startsNew || seqReset) {
      groups.push(current);
      current = [];
    }
    current.push(event);
    lastSeq = event.seq;
  }
  if (current.length > 0) groups.push(current);

  const sessions = groups.map((group, index) => ({
    file,
    index,
    events: group,
    summary: summarizeSession(file, index, group),
  }));
  return { sessions, parseErrors };
}

export function loadTraceSessions(traceDir: string): { sessions: TraceSession[]; parseErrors: TraceParseError[] } {
  let files: string[] = [];
  try {
    files = readdirSync(traceDir).filter((f) => f.endsWith(".jsonl")).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { sessions: [], parseErrors: [] };
    throw error;
  }
  const sessions: TraceSession[] = [];
  const parseErrors: TraceParseError[] = [];
  for (const file of files) {
    const raw = readFileSync(join(traceDir, file), "utf8");
    const parsed = parseTrajectoryText(file, raw);
    sessions.push(...parsed.sessions);
    for (const err of parsed.parseErrors) parseErrors.push({ line: err.line, message: `${file}: ${err.message}` });
  }
  sessions.sort((a, b) => {
    const ta = a.summary.startedAt ? Date.parse(a.summary.startedAt) : 0;
    const tb = b.summary.startedAt ? Date.parse(b.summary.startedAt) : 0;
    return tb - ta || a.file.localeCompare(b.file) || a.index - b.index;
  });
  return { sessions, parseErrors };
}

export function evalMetrics(report: string): { scenarios: string | null; graders: string | null; invariants: string | null } {
  const pick = (label: string): string | null => {
    const match = report.match(new RegExp(`${label}: \\*\\*(\\d+)\\/(\\d+)`));
    return match ? `${match[1]}/${match[2]}` : null;
  };
  return {
    scenarios: pick("Scenario results"),
    graders: pick("Grader checks"),
    invariants: pick("Global invariants"),
  };
}

// ── HTML helpers ─────────────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ENTITIES[ch] ?? ch);
}

function short(value: string | null, max = 18): string {
  if (!value) return "—";
  return value.length <= max ? value : `${value.slice(0, Math.ceil(max / 2))}…${value.slice(-Math.floor(max / 2))}`;
}

function fmtTs(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().replace("T", " ").replace(/\.\d+Z$/, "Z");
}

function fmtDuration(ms: number | null): string {
  if (ms === null) return "—";
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

const ASSET_LABELS: Record<string, string> = Object.fromEntries(
  Object.values(ASSETS).map((a) => [a.asset_id, `${a.symbol} · ${a.blockchain}`]),
);

function assetLabel(assetId: string | null): string {
  if (!assetId) return "—";
  return ASSET_LABELS[assetId] ? `${ASSET_LABELS[assetId]} (${short(assetId, 16)})` : short(assetId, 36);
}

function statusClass(status: string): string {
  const s = status.toUpperCase();
  if (["SUCCESS", "ALLOW", "ALLOWED", "COMPLETED", "PASS", "PASSED", "OK", "ACTIVE", "APPLIED"].includes(s)) return "ok";
  if (["DENY", "DENIED", "BLOCKED", "FAILED", "ERROR", "FROZEN", "REVOKED"].includes(s)) return "bad";
  if (["UNCERTAIN", "REPLAYED", "PENDING", "QUEUED", "INCOMPLETE", "WARN", "WARNING"].includes(s)) return "warn";
  return "info";
}

function badge(label: string, kind?: string): string {
  const cls = kind ?? statusClass(label);
  return `<span class="badge ${escapeHtml(cls)}">${escapeHtml(label)}</span>`;
}

const STYLE = `
:root { color-scheme: dark; --bg:#08101f; --panel:#0f1a2f; --panel-2:#13213b; --border:#223354; --text:#e8eefc; --muted:#91a4c6; --accent:#5ad1c8; --accent-2:#7aa7ff; --ok:#34d399; --bad:#fb7185; --warn:#fbbf24; --info:#7aa7ff; }
* { box-sizing:border-box; }
html,body { margin:0; padding:0; }
body { background:radial-gradient(1200px 600px at 15% -10%, #14264a 0%, var(--bg) 55%); color:var(--text); font:15px/1.55 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; min-height:100vh; }
a { color:var(--accent); text-decoration:none; }
a:hover { text-decoration:underline; }
code, pre, .mono { font-family: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace; }
code { background:#0a1427; border:1px solid var(--border); border-radius:5px; padding:1px 5px; font-size:0.88em; }
pre { background:#07101f; border:1px solid var(--border); border-radius:8px; padding:12px 14px; overflow:auto; font-size:12.5px; line-height:1.5; color:#cfe0ff; }
.top { display:flex; align-items:center; justify-content:space-between; gap:16px; flex-wrap:wrap; padding:18px 28px; border-bottom:1px solid var(--border); background:rgba(9,17,33,0.88); backdrop-filter:blur(8px); position:sticky; top:0; z-index:10; }
.brand { display:flex; align-items:center; gap:10px; font-weight:700; letter-spacing:-0.01em; }
.brand .dot { width:10px; height:10px; border-radius:50%; background:var(--accent); box-shadow:0 0 14px var(--accent); }
.brand small { display:block; font-weight:400; color:var(--muted); font-size:11.5px; margin-top:1px; }
.nav { display:flex; gap:6px; flex-wrap:wrap; }
.nav a { color:var(--muted); padding:7px 12px; border-radius:8px; font-weight:600; font-size:13.5px; }
.nav a:hover { color:var(--text); background:var(--panel); text-decoration:none; }
.nav a.active { color:#06131c; background:var(--accent); }
main { max-width:1240px; margin:0 auto; padding:26px 24px 48px; }
h1 { font-size:24px; letter-spacing:-0.02em; margin:0 0 4px; }
h2 { font-size:16px; margin:28px 0 10px; letter-spacing:-0.01em; }
h3 { font-size:14.5px; margin:22px 0 8px; }
p { margin:8px 0; }
.sub { color:var(--muted); margin:0 0 18px; }
.muted { color:var(--muted); }
.small { font-size:12px; }
.grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(170px, 1fr)); gap:12px; margin:18px 0; }
.card { background:linear-gradient(180deg, rgba(19,33,59,0.92), rgba(12,23,43,0.92)); border:1px solid var(--border); border-radius:12px; padding:16px 18px; box-shadow:0 10px 30px rgba(0,0,0,0.18); }
.stat .label { color:var(--muted); font-size:11.5px; text-transform:uppercase; letter-spacing:0.08em; font-weight:700; }
.stat .value { font-size:26px; font-weight:750; margin-top:4px; letter-spacing:-0.02em; }
.stat .note { color:var(--muted); font-size:12px; margin-top:2px; }
.table-wrap { overflow-x:auto; border:1px solid var(--border); border-radius:12px; background:var(--panel); }
table { width:100%; border-collapse:collapse; font-size:13.5px; }
th, td { text-align:left; vertical-align:top; padding:10px 12px; border-bottom:1px solid var(--border); }
th { color:var(--muted); font-size:11.5px; text-transform:uppercase; letter-spacing:0.07em; background:#0c172c; white-space:nowrap; }
tr:last-child td { border-bottom:0; }
tbody tr:hover { background:rgba(90,209,200,0.04); }
.run-title { font-weight:650; }
.badge { display:inline-flex; align-items:center; gap:4px; border-radius:999px; padding:2px 8px; font-size:11.5px; font-weight:700; letter-spacing:0.02em; border:1px solid transparent; white-space:nowrap; }
.badge.ok { color:#062a1c; background:var(--ok); }
.badge.bad { color:#3b0712; background:var(--bad); }
.badge.warn { color:#3b2600; background:var(--warn); }
.badge.info { color:#07152f; background:var(--info); }
.badge.neutral { color:var(--muted); background:var(--panel-2); border-color:var(--border); }
.kv { display:grid; grid-template-columns:minmax(140px, 220px) 1fr; gap:6px 16px; font-size:13.5px; }
.kv dt { color:var(--muted); }
.kv dd { margin:0; overflow-wrap:anywhere; }
.event { border:1px solid var(--border); border-radius:10px; background:var(--panel); margin:8px 0; overflow:hidden; }
.event summary { cursor:pointer; display:flex; flex-wrap:wrap; align-items:center; gap:8px; padding:9px 12px; list-style:none; }
.event summary::-webkit-details-marker { display:none; }
.event summary:hover { background:rgba(90,209,200,0.05); }
.event[open] summary { border-bottom:1px solid var(--border); }
.event .seq { color:var(--muted); font-size:11.5px; min-width:30px; font-family:ui-monospace, monospace; }
.event .headline { flex:1; min-width:200px; font-size:13px; overflow-wrap:anywhere; }
.event .ts { color:var(--muted); font-size:11.5px; white-space:nowrap; }
.event pre { margin:0; border:0; border-radius:0; background:#07101f; }
.empty { text-align:center; padding:36px 20px; color:var(--muted); }
.note { border-left:3px solid var(--accent-2); background:rgba(122,167,255,0.08); padding:10px 14px; border-radius:0 8px 8px 0; color:#d6e2ff; margin:12px 0; }
.error-box { border-left:3px solid var(--bad); background:rgba(251,113,133,0.09); padding:10px 14px; border-radius:0 8px 8px 0; margin:12px 0; }
.crumbs { color:var(--muted); font-size:13px; margin-bottom:10px; }
.crumbs a { color:var(--muted); }
.split { display:grid; grid-template-columns:repeat(auto-fit, minmax(300px, 1fr)); gap:16px; }
.doc { line-height:1.65; }
.doc h1 { font-size:22px; margin-top:6px; }
.doc h2 { font-size:18px; margin-top:26px; border-bottom:1px solid var(--border); padding-bottom:6px; }
.doc h3 { font-size:15px; margin-top:22px; }
.doc table { font-size:12.5px; }
.doc td, .doc th { padding:7px 9px; }
.doc blockquote { margin:12px 0; padding:6px 14px; border-left:3px solid var(--accent-2); color:var(--muted); }
.doc ul, .doc ol { padding-left:22px; }
.doc li { margin:4px 0; }
.doc hr { border:0; border-top:1px solid var(--border); margin:20px 0; }
footer { color:var(--muted); font-size:12px; text-align:center; padding:18px 16px 28px; }
@media (max-width: 680px) { .top { padding:14px 16px; } main { padding:18px 14px 36px; } .kv { grid-template-columns:1fr; } }
`;

function page(title: string, active: "runs" | "eval" | "live" | "", body: string): string {
  const nav = [
    ["/", "Runs", "runs"],
    ["/eval", "Evals", "eval"],
    ["/live", "Live inspect", "live"],
  ]
    .map(([href, label, key]) => `<a href="${href}" class="${active === key ? "active" : ""}">${label}</a>`)
    .join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · Confidential Agent Dashboard</title>
<style>${STYLE}</style>
</head>
<body>
<header class="top">
  <div class="brand">
    <span class="dot"></span>
    <span>Confidential Agent Dashboard<small>BNB Privacy Hackathon · NEAR Intents — Confidential Intents</small></span>
  </div>
  <nav class="nav">${nav}</nav>
</header>
<main>
${body}
</main>
<footer>Local read-only dashboard · no write endpoints · all data escaped</footer>
</body>
</html>`;
}

function statCard(label: string, value: string, note = ""): string {
  return `<div class="card stat"><div class="label">${escapeHtml(label)}</div><div class="value">${escapeHtml(value)}</div>${
    note ? `<div class="note">${escapeHtml(note)}</div>` : ""
  }</div>`;
}

function renderHome(
  loaded: ReturnType<typeof loadTraceSessions> & { traceDirLabel?: string },
  metrics: ReturnType<typeof evalMetrics>,
  reportExists: boolean,
): string {
  const sessions = loaded.sessions;
  const totalLive = sessions.reduce((n, s) => n + s.summary.liveSwaps, 0);
  const totalSuccess = sessions.reduce((n, s) => n + s.summary.successfulSwaps, 0);
  const totalDenials = sessions.reduce((n, s) => n + s.summary.guardDeny, 0);
  const totalReplays = sessions.reduce((n, s) => n + s.summary.replays, 0);

  const rows = sessions
    .map((s) => {
      const sum = s.summary;
      const href = `/runs/${encodeURIComponent(s.file)}?session=${s.index}`;
      const suffix = sessions.some((x) => x.file === s.file && x.index !== s.index) ? ` #${s.index + 1}` : "";
      return `<tr>
  <td><a class="run-title" href="${href}">${escapeHtml(sum.label)}${suffix ? escapeHtml(suffix) : ""}</a><div class="muted small">${escapeHtml(sum.title)}</div></td>
  <td>${badge(sum.kind, "neutral")}</td>
  <td class="mono small">${escapeHtml(sum.agentId ?? "—")}</td>
  <td class="small">${escapeHtml(fmtTs(sum.startedAt))}</td>
  <td class="small">${escapeHtml(fmtDuration(sum.durationMs))}</td>
  <td>${sum.toolCalls}</td>
  <td>${sum.guardAllow > 0 ? `<span class="badge ok">${sum.guardAllow} allow</span> ` : ""}${
    sum.guardDeny > 0 ? `<span class="badge bad">${sum.guardDeny} deny</span>` : ""
  }${sum.guardAllow === 0 && sum.guardDeny === 0 ? '<span class="muted">—</span>' : ""}</td>
  <td>${sum.successfulSwaps}/${sum.liveSwaps}</td>
  <td>${badge(sum.finalStatus)}</td>
</tr>`;
    })
    .join("");

  const parseErrors = loaded.parseErrors.length
    ? `<div class="error-box"><strong>${loaded.parseErrors.length} malformed trajectory line(s)</strong><ul>${loaded.parseErrors
        .slice(0, 8)
        .map((e) => `<li><code>${escapeHtml(e.message)}</code> (line ${e.line})</li>`)
        .join("")}</ul></div>`
    : "";

  const runsTable = sessions.length
    ? `<div class="table-wrap"><table>
<thead><tr><th>Run</th><th>Kind</th><th>Agent</th><th>Started (UTC)</th><th>Duration</th><th>Tool calls</th><th>Guard</th><th>Swaps ok/live</th><th>Final</th></tr></thead>
<tbody>${rows}</tbody>
</table></div>`
    : `<div class="card empty"><p><strong>No trajectories yet.</strong></p><p>Run <code>pnpm d2:demo</code> or <code>pnpm eval</code> to generate JSONL traces in <code>${escapeHtml(
        "state/traces",
      )}</code>, then refresh this page.</p></div>`;

  const evalCard = metrics.scenarios
    ? statCard("Evals", metrics.scenarios, `graders ${metrics.graders ?? "—"} · invariants ${metrics.invariants ?? "—"}`)
    : statCard("Evals", "—", reportExists ? "report found but not parsed" : "run `pnpm eval`");

  const body = `<h1>Operations dashboard</h1>
<p class="sub">Trajectory JSONL from <code>${escapeHtml(loaded.traceDirLabel ?? "state/traces")}</code>, deterministic evals and read-only live inspection in one local view.</p>
<div class="grid">
  ${statCard("Runs", String(sessions.length), "trace sessions")}
  ${statCard("Live swaps", `${totalSuccess}/${totalLive}`, "SUCCESS / dispatched")}
  ${statCard("Guard denials", String(totalDenials), "blocked locally before any API write")}
  ${statCard("Replays", String(totalReplays), "idempotent cache hits")}
  ${evalCard}
</div>
<h2>Runs</h2>
${parseErrors}
${runsTable}`;
  return page("Runs", "runs", body);
}

function eventBadge(ev: TrajectoryEvent): { label: string; cls: string } {
  if (ev.type === "guard_decision") {
    return ev.decision === "allow"
      ? { label: "guard allow", cls: "ok" }
      : { label: "guard deny", cls: "bad" };
  }
  if (ev.type === "tool_result") {
    if (ev.blocked === true) return { label: "result blocked", cls: "bad" };
    if (ev.ok === false) return { label: "result error", cls: "bad" };
    if (ev.replayed === true) return { label: "result replayed", cls: "warn" };
    return { label: "result ok", cls: "ok" };
  }
  if (ev.type === "tool_call") return { label: "tool call", cls: "info" };
  if (ev.type === "run_started") return { label: "run started", cls: "neutral" };
  if (ev.type === "run_finished") return { label: "run finished", cls: "neutral" };
  if (ev.type === "error") return { label: "error", cls: "bad" };
  return { label: ev.type, cls: "neutral" };
}

function eventHeadline(ev: TrajectoryEvent): string {
  const rec = asRec(ev) ?? {};
  if (ev.type === "run_started") {
    const bits = [text(rec, "scenario_id"), text(rec, "agent_id"), text(rec, "title")].filter(Boolean);
    return bits.join(" · ") || String(ev.run_id ?? "");
  }
  if (ev.type === "tool_call") {
    const tool = text(rec, "tool") ?? "?";
    const input = asRec(rec.input);
    const key = text(input, "idempotency_key");
    return key ? `${tool} · key ${key}` : tool;
  }
  if (ev.type === "guard_decision") {
    const decision = text(rec, "decision") ?? "?";
    const tool = text(rec, "tool") ?? "?";
    const code = text(rec, "code");
    const replay = rec.replay === true ? " · replay" : "";
    const reason = text(rec, "reason");
    return `${tool} → ${decision}${replay}${code ? ` · ${code}` : ""}${reason ? ` — ${reason}` : ""}`;
  }
  if (ev.type === "tool_result") {
    const tool = text(rec, "tool") ?? "?";
    const status = swapStatusOf(ev);
    const code = text(rec, "code");
    const corr = text(rec, "correlation_id") ?? text(asRec(rec.status), "correlation_id");
    return `${tool} → ${status}${code ? ` · ${code}` : ""}${corr ? ` · ${corr}` : ""}`;
  }
  if (ev.type === "run_finished") {
    const status = text(rec, "status");
    const mode = text(rec, "mode");
    const error = text(rec, "error");
    return [status, mode, error ? `error: ${error}` : null].filter(Boolean).join(" · ") || "finished";
  }
  return text(rec, "message") ?? text(rec, "tool") ?? "";
}

function renderRun(file: string, session: TraceSession, parseErrors: TraceParseError[]): string {
  const sum = session.summary;
  const deniedEntries = Object.entries(sum.deniedCodes);
  const swapRows = sum.swaps
    .map(
      (s, i) => `<tr>
  <td>${i + 1}</td>
  <td>${badge(s.status)}${s.replayed ? ` ${badge("replayed", "warn")}` : ""}</td>
  <td>${escapeHtml(assetLabel(s.origin))}</td>
  <td>${escapeHtml(assetLabel(s.destination))}</td>
  <td class="mono">${escapeHtml(s.amount ?? "—")}</td>
  <td class="mono small">${escapeHtml(s.correlationId ?? "—")}</td>
  <td class="mono small">${escapeHtml(s.idempotencyKey ?? "—")}${s.code ? ` · ${badge(s.code)}` : ""}</td>
</tr>`,
    )
    .join("");

  const guardRows = session.events
    .filter((e) => e.type === "guard_decision")
    .map((e) => {
      const rec = asRec(e) ?? {};
      return `<tr>
  <td class="mono">#${e.seq}</td>
  <td class="mono small">${escapeHtml(text(rec, "tool") ?? "—")}</td>
  <td>${badge(text(rec, "decision") ?? "?")}</td>
  <td class="mono small">${escapeHtml(text(rec, "code") ?? "—")}</td>
  <td class="small">${escapeHtml(text(rec, "reason") ?? "—")}</td>
  <td>${rec.replay === true ? badge("replay", "warn") : '<span class="muted">—</span>'}</td>
  <td class="mono small">${escapeHtml(text(rec, "idempotency_key") ?? "—")}</td>
</tr>`;
    })
    .join("");

  const timeline = session.events
    .map((e) => {
      const b = eventBadge(e);
      return `<details class="event">
  <summary>
    <span class="seq">#${escapeHtml(e.seq)}</span>
    ${badge(b.label, b.cls)}
    <span class="headline">${escapeHtml(eventHeadline(e))}</span>
    <span class="ts">${escapeHtml(fmtTs(typeof e.ts === "string" ? e.ts : null))}</span>
  </summary>
  <pre>${escapeHtml(JSON.stringify(e, null, 2))}</pre>
</details>`;
    })
    .join("");

  const errorsHtml = parseErrors.length
    ? `<div class="error-box"><strong>Malformed lines in this file</strong><ul>${parseErrors
        .map((e) => `<li>line ${e.line}: ${escapeHtml(e.message)}</li>`)
        .join("")}</ul></div>`
    : "";

  const body = `<div class="crumbs"><a href="/">← All runs</a> · <code>${escapeHtml(file)}</code>${
    parseErrors.length ? ` · ${parseErrors.length} parse error(s)` : ""
  }</div>
<h1>${escapeHtml(sum.label)} ${badge(sum.finalStatus)}</h1>
<p class="sub">${escapeHtml(sum.title)}</p>
<div class="grid">
  ${statCard("Kind", sum.kind)}
  ${statCard("Events", String(sum.eventCount), `${sum.toolCalls} tool call(s)`)}
  ${statCard("Guard", `${sum.guardAllow} allow / ${sum.guardDeny} deny`, `${sum.replays} replay(s)`)}
  ${statCard("Swaps", `${sum.successfulSwaps}/${sum.liveSwaps}`, "SUCCESS / dispatched")}
  ${statCard("Duration", fmtDuration(sum.durationMs), `${fmtTs(sum.startedAt)} → ${fmtTs(sum.endedAt)}`)}
</div>
${errorsHtml}
<div class="card">
  <dl class="kv">
    <dt>Run ID</dt><dd class="mono">${escapeHtml(sum.runId)}</dd>
    <dt>Agent</dt><dd class="mono">${escapeHtml(sum.agentId ?? "—")}</dd>
    <dt>File / session</dt><dd class="mono">${escapeHtml(file)} · #${sum.session + 1}</dd>
    <dt>Denied codes</dt><dd>${
      deniedEntries.length
        ? deniedEntries.map(([code, n]) => `${badge(code, "bad")} <span class="muted small">×${n}</span>`).join(" ")
        : '<span class="muted">none</span>'
    }</dd>
  </dl>
</div>
${sum.swaps.length ? `<h2>Swaps</h2><div class="table-wrap"><table><thead><tr><th>#</th><th>Status</th><th>Origin</th><th>Destination</th><th>Amount (atomic)</th><th>Correlation</th><th>Idempotency key</th></tr></thead><tbody>${swapRows}</tbody></table></div>` : ""}
${guardRows ? `<h2>Guard decisions</h2><div class="table-wrap"><table><thead><tr><th>Seq</th><th>Tool</th><th>Decision</th><th>Code</th><th>Reason</th><th>Replay</th><th>Idempotency-Key</th></tr></thead><tbody>${guardRows}</tbody></table></div>` : ""}
<h2>Timeline</h2>
${timeline || '<div class="card empty">This trajectory has no events.</div>'}`;
  return page(`${sum.label} · Run`, "runs", body);
}

function renderInline(textValue: string): string {
  const escaped = escapeHtml(textValue);
  return escaped
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" rel="noreferrer">$1</a>');
}

/** Minimal safe Markdown renderer for EVAL_REPORT.md (headings, tables, lists, code, inline code/bold). */
export function renderMarkdown(md: string): string {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let para: string[] = [];
  let list: "ul" | "ol" | null = null;
  let inCode = false;
  let codeLines: string[] = [];

  const flushPara = () => {
    if (para.length) {
      out.push(`<p>${renderInline(para.join(" "))}</p>`);
      para = [];
    }
  };
  const flushList = () => {
    if (list) {
      out.push(`</${list}>`);
      list = null;
    }
  };
  const isSeparator = (line: string) => /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(line.trim());
  const splitRow = (line: string) => {
    let s = line.trim();
    if (s.startsWith("|")) s = s.slice(1);
    if (s.endsWith("|")) s = s.slice(0, -1);
    return s.split("|").map((c) => c.trim());
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (inCode) {
      if (line.trim().startsWith("```")) {
        out.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
        codeLines = [];
        inCode = false;
      } else {
        codeLines.push(line);
      }
      i += 1;
      continue;
    }
    if (line.trim().startsWith("```")) {
      flushPara();
      flushList();
      inCode = true;
      i += 1;
      continue;
    }
    if (!line.trim()) {
      flushPara();
      flushList();
      i += 1;
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flushPara();
      flushList();
      const level = heading[1]?.length ?? 1;
      out.push(`<h${level}>${renderInline(heading[2] ?? "")}</h${level}>`);
      i += 1;
      continue;
    }
    if (/^(-{3,}|\*{3,})$/.test(line.trim())) {
      flushPara();
      flushList();
      out.push("<hr>");
      i += 1;
      continue;
    }
    if (line.trim().startsWith("|") && isSeparator(lines[i + 1] ?? "")) {
      flushPara();
      flushList();
      const header = splitRow(line);
      out.push(
        `<div class="table-wrap"><table><thead><tr>${header.map((c) => `<th>${renderInline(c)}</th>`).join("")}</tr></thead><tbody>`,
      );
      i += 2;
      while (i < lines.length && (lines[i] ?? "").trim().startsWith("|")) {
        const cells = splitRow(lines[i] ?? "");
        out.push(`<tr>${cells.map((c) => `<td>${renderInline(c)}</td>`).join("")}</tr>`);
        i += 1;
      }
      out.push("</tbody></table></div>");
      continue;
    }
    const ul = line.match(/^\s*[-*]\s+(.*)$/);
    const ol = line.match(/^\s*\d+\.\s+(.*)$/);
    if (ul || ol) {
      const tag = ul ? "ul" : "ol";
      flushPara();
      if (list !== tag) {
        flushList();
        out.push(`<${tag}>`);
        list = tag;
      }
      out.push(`<li>${renderInline((ul ? ul[1] : ol?.[1]) ?? "")}</li>`);
      i += 1;
      continue;
    }
    if (/^>\s?/.test(line)) {
      flushPara();
      flushList();
      const quote: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i] ?? "")) {
        quote.push((lines[i] ?? "").replace(/^>\s?/, ""));
        i += 1;
      }
      out.push(`<blockquote>${renderMarkdown(quote.join("\n"))}</blockquote>`);
      continue;
    }
    flushList();
    para.push(line.trim());
    i += 1;
  }
  flushPara();
  flushList();
  if (inCode) out.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
  return out.join("\n");
}

function renderEval(report: string | null): string {
  if (report === null) {
    return page(
      "Evals",
      "eval",
      `<h1>Deterministic evals</h1><div class="card empty"><p><strong>No EVAL_REPORT.md yet.</strong></p><p>Run <code>pnpm eval</code> to generate the report.</p></div>`,
    );
  }
  const metrics = evalMetrics(report);
  const body = `<h1>Deterministic evals</h1>
<p class="sub">Rendered from <code>EVAL_REPORT.md</code> — offline scenario suite with exact graders and global invariants.</p>
<div class="grid">
  ${statCard("Scenarios passed", metrics.scenarios ?? "—", "no LLM judge")}
  ${statCard("Grader checks", metrics.graders ?? "—", "exact assertions")}
  ${statCard("Global invariants", metrics.invariants ?? "—", "checked in every scenario")}
  <div class="card stat"><div class="label">Report</div><div class="value" style="font-size:16px;padding-top:6px">EVAL_REPORT.md</div><div class="note"><a href="/runs">browse trajectories →</a></div></div>
</div>
<article class="card doc">${renderMarkdown(report)}</article>`;
  return page("Evals", "eval", body);
}

function renderLive(data: InspectView | null, error: string | null, configured: boolean): string {
  const header = `<h1>Live inspect</h1>
<p class="sub">Read-only view of the live agent from the Agent API (same data as <code>pnpm d1:inspect</code>). Keys and grant tokens are never rendered.</p>`;
  if (!configured) {
    return page(
      "Live inspect",
      "live",
      `${header}<div class="note">Live inspect is not configured. Add <code>NEAR_INTENTS_AGENT_API_KEY</code> and <code>AGENT_ID</code> to <code>.env</code>, then refresh this page. Offline runs and evals remain available.</div>`,
    );
  }
  if (error || !data) {
    return page(
      "Live inspect",
      "live",
      `${header}<div class="error-box"><strong>Live inspect failed.</strong><div>${escapeHtml(error ?? "No data returned.")}</div></div><p><a href="/live">Retry</a></p>`,
    );
  }

  const { agent, policy, balances, grants } = data;
  const usage = asRec(policy.usage);
  const budget = asRec(usage?.budget);
  const daily = asRec(budget?.daily);
  const balanceRows = (Array.isArray(balances) ? balances : [])
    .map((item) => {
      const b = asRec(item) ?? {};
      return `<tr>
  <td><strong>${escapeHtml(text(b, "symbol") ?? "—")}</strong></td>
  <td>${escapeHtml(text(b, "blockchain") ?? "—")}</td>
  <td class="mono">${escapeHtml(text(b, "balance") ?? "—")}</td>
  <td class="mono">${escapeHtml(text(b, "available") ?? "—")}</td>
  <td class="mono small">${escapeHtml(text(b, "price") ?? "—")}</td>
  <td class="mono small">${escapeHtml(text(b, "asset_id") ?? "—")}</td>
</tr>`;
    })
    .join("");
  const grantRows = (Array.isArray(grants) ? grants : [])
    .map((item) => {
      const g = asRec(item) ?? {};
      const revoked = text(g, "revoked_at");
      return `<tr>
  <td class="mono small">${escapeHtml(text(g, "grant_id") ?? "—")}</td>
  <td>${escapeHtml(text(g, "label") ?? "—")}</td>
  <td class="small">${escapeHtml(text(g, "credential_type") ?? "—")}</td>
  <td class="small">${escapeHtml(fmtTs(text(g, "issued_at")))}</td>
  <td class="small">${escapeHtml(fmtTs(text(g, "expires_at")))}</td>
  <td>${revoked ? badge("revoked", "bad") : badge("active", "ok")}</td>
</tr>`;
    })
    .join("");

  const owner = agent.owner;
  const wallet = agent.wallet;
  const body = `${header}
<div class="grid">
  ${statCard("Agent", agent.name, `${agent.id} · ${agent.status}`)}
  ${statCard("Policy", `rev ${policy.revision}`, `${policy.status}${policy.provider_policy_synced ? " · synced" : ""}`)}
  ${statCard("Daily budget", daily ? `${text(daily, "spent_usd") ?? "0"} / ${text(daily, "limit_usd") ?? "—"} USD` : "—", daily && text(daily, "remaining_usd") ? `${text(daily, "remaining_usd")} USD left` : "")}
  ${statCard("Grants", String(Array.isArray(grants) ? grants.length : 0), "listed metadata only")}
</div>
<div class="split">
  <div class="card">
    <h3 style="margin-top:0">Agent</h3>
    <dl class="kv">
      <dt>ID</dt><dd class="mono">${escapeHtml(agent.id)}</dd>
      <dt>Status</dt><dd>${badge(String(agent.status))}</dd>
      <dt>Owner</dt><dd class="mono small">${escapeHtml(typeof owner === "string" ? owner : JSON.stringify(owner, null, 2))}</dd>
      <dt>Wallet</dt><dd class="mono small">${escapeHtml(typeof wallet === "string" ? wallet : JSON.stringify(wallet, null, 2))}</dd>
    </dl>
  </div>
  <div class="card">
    <h3 style="margin-top:0">Policy</h3>
    <dl class="kv">
      <dt>Revision</dt><dd>${escapeHtml(policy.revision)}</dd>
      <dt>Status</dt><dd>${badge(String(policy.status))}</dd>
      <dt>Applied at</dt><dd>${escapeHtml(fmtTs(policy.applied_at))}</dd>
      <dt>Policy hash</dt><dd class="mono small">${escapeHtml(policy.policy_hash)}</dd>
    </dl>
  </div>
</div>
<h2>Balances</h2>
${
  balanceRows
    ? `<div class="table-wrap"><table><thead><tr><th>Symbol</th><th>Chain</th><th>Balance</th><th>Available</th><th>Price</th><th>Asset ID</th></tr></thead><tbody>${balanceRows}</tbody></table></div>`
    : '<div class="card empty">No balances returned.</div>'
}
<h2>Grants</h2>
${
  grantRows
    ? `<div class="table-wrap"><table><thead><tr><th>Grant</th><th>Label</th><th>Type</th><th>Issued</th><th>Expires</th><th>State</th></tr></thead><tbody>${grantRows}</tbody></table></div>`
    : '<div class="card empty">No grants returned.</div>'
}
<h2>Raw response</h2>
<details class="event"><summary><span class="headline">Full inspect JSON</span><span class="ts">${escapeHtml(fmtTs(new Date().toISOString()))}</span></summary><pre>${escapeHtml(
    JSON.stringify(data, null, 2),
  )}</pre></details>`;
  return page("Live inspect", "live", body);
}

// ── HTTP server ──────────────────────────────────────────────────────────────

const SECURITY_HEADERS: Record<string, string> = {
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
};

function send(
  res: ServerResponse,
  status: number,
  contentType: string,
  body: string,
  head: boolean,
  extraHeaders: Record<string, string> = {},
): void {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    ...extraHeaders,
    "content-type": contentType,
    "content-length": Buffer.byteLength(body),
  });
  res.end(head ? undefined : body);
}

function sendHtml(res: ServerResponse, status: number, html: string, head = false): void {
  send(res, status, "text/html; charset=utf-8", html, head);
}

function errorPage(title: string, message: string): string {
  return page(title, "", `<div class="card"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p><p><a href="/">← Back to runs</a></p></div>`);
}

function isSafeTraceName(name: string): boolean {
  return name.endsWith(".jsonl") && basename(name) === name && !name.includes("..") && !name.includes("/") && !name.includes("\\");
}

export function createDashboardServer(options: DashboardOptions): Server {
  const reportPath = options.reportPath ?? "EVAL_REPORT.md";

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method ?? "GET";
    const head = method === "HEAD";
    if (method !== "GET" && !head) {
      send(res, 405, "text/plain; charset=utf-8", "Method Not Allowed", false, { allow: "GET, HEAD" });
      return;
    }
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      sendHtml(res, 400, errorPage("Bad request", "Invalid URL"), head);
      return;
    }
    const pathname = url.pathname;

    if (pathname === "/healthz") {
      send(res, 200, "application/json; charset=utf-8", JSON.stringify({ ok: true }), head);
      return;
    }

    if (pathname === "/") {
      const loaded = loadTraceSessions(options.traceDir);
      // Attach the configured trace directory for the subtitle without changing the public shape.
      const homeLoaded = Object.assign(loaded, { traceDirLabel: options.traceDir });
      const reportExists = existsSync(reportPath);
      const report = reportExists ? readFileSync(reportPath, "utf8") : null;
      sendHtml(res, 200, renderHome(homeLoaded, evalMetrics(report ?? ""), reportExists), head);
      return;
    }

    if (pathname === "/eval") {
      const report = existsSync(reportPath) ? readFileSync(reportPath, "utf8") : null;
      sendHtml(res, 200, renderEval(report), head);
      return;
    }

    if (pathname === "/live") {
      if (!options.liveLoader) {
        sendHtml(res, 200, renderLive(null, null, false), head);
        return;
      }
      try {
        const data = await options.liveLoader();
        sendHtml(res, 200, renderLive(data, null, true), head);
      } catch (error) {
        const message =
          error instanceof AgentApiError
            ? `status=${error.status} code=${error.code} layer=${error.layer} retryable=${error.retryable} — ${error.message}`
            : error instanceof Error
              ? error.message
              : String(error);
        sendHtml(res, 200, renderLive(null, message, true), head);
      }
      return;
    }

    if (pathname.startsWith("/runs/")) {
      let fileName: string;
      try {
        fileName = decodeURIComponent(pathname.slice("/runs/".length));
      } catch {
        sendHtml(res, 400, errorPage("Bad request", "Invalid trace file name"), head);
        return;
      }
      if (!isSafeTraceName(fileName)) {
        sendHtml(res, 404, errorPage("Not found", "Unknown trace file"), head);
        return;
      }
      const tracePath = join(options.traceDir, fileName);
      let raw: string;
      try {
        if (!statSync(tracePath).isFile()) throw new Error("not a file");
        raw = readFileSync(tracePath, "utf8");
      } catch {
        sendHtml(res, 404, errorPage("Not found", "Unknown trace file"), head);
        return;
      }
      const sessionParam = url.searchParams.get("session") ?? "0";
      const sessionIndex = Number(sessionParam);
      if (!Number.isInteger(sessionIndex) || sessionIndex < 0) {
        sendHtml(res, 400, errorPage("Bad request", "session must be a non-negative integer"), head);
        return;
      }
      const parsed = parseTrajectoryText(fileName, raw);
      const session = parsed.sessions[sessionIndex];
      if (!session) {
        sendHtml(res, 404, errorPage("Not found", "Unknown trace session"), head);
        return;
      }
      sendHtml(res, 200, renderRun(fileName, session, parsed.parseErrors), head);
      return;
    }

    sendHtml(res, 404, errorPage("Not found", "No such page"), head);
  };

  return createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (!res.headersSent) {
        const message = error instanceof Error ? error.message : String(error);
        sendHtml(res, 500, errorPage("Dashboard error", message), req.method === "HEAD");
      } else {
        res.end();
      }
    });
  });
}
