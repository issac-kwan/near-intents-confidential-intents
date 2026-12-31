"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Clock, Copy, FileJson, FileText, Fingerprint, ShieldCheck } from "lucide-react";
import { StatusBadge } from "@/components/StatusBadge";
import { buildAuditJson } from "@/lib/audit";
import { copyToClipboard } from "@/lib/clipboard";
import { cx } from "@/lib/cn";
import { formatMs, safeFileToken } from "@/lib/format";
import { effectiveFinalStatus, finalStatusMeta } from "@/lib/status";
import type { RunPayload } from "@/lib/types";

function downloadBlob(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function AuditBar({ result }: { result: RunPayload }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  const meta = finalStatusMeta(effectiveFinalStatus(result));
  const token = safeFileToken(result.request_id);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  async function handleCopy() {
    const ok = await copyToClipboard(result.request_id);
    if (!ok) return;
    setCopied(true);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopied(false), 1_800);
  }

  function handleDownloadJson() {
    downloadBlob(
      `privacy-intent-audit-${token}.json`,
      buildAuditJson(result),
      "application/json",
    );
  }

  function handleDownloadMarkdown() {
    downloadBlob(
      `privacy-intent-audit-${token}.md`,
      result.audit_md || "",
      "text/markdown",
    );
  }

  return (
    <section
      aria-label="Audit export"
      className="sticky bottom-3 z-30 rounded-xl border border-default bg-canvas px-4 py-3 backdrop-blur-xl"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
          <div className="flex min-w-0 items-center gap-1.5">
            <Fingerprint className="h-3 w-3 shrink-0 text-muted" aria-hidden="true" />
            <span className="text-[10px] uppercase tracking-[0.12em] text-muted">
              request_id
            </span>
            <span className="max-w-[210px] truncate font-mono text-[11px] text-secondary tabular-nums sm:max-w-none">
              {result.request_id}
            </span>
            <button
              type="button"
              onClick={handleCopy}
              aria-label="Copy request ID"
              title={copied ? "Copied" : "Copy request ID"}
              className={cx(
                "focus-ring inline-flex h-6 w-6 items-center justify-center rounded-md border transition-colors",
                copied
                  ? "border-success/30 bg-success/10 text-success"
                  : "border-default bg-elevated text-secondary hover:border-accent/30 hover:text-accent",
              )}
            >
              {copied ? (
                <Check className="h-3 w-3" aria-hidden="true" />
              ) : (
                <Copy className="h-3 w-3" aria-hidden="true" />
              )}
            </button>
            <span className="sr-only" role="status" aria-live="polite">
              {copied ? "Request ID copied" : ""}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <Clock className="h-3 w-3 text-muted" aria-hidden="true" />
            <span className="text-[10px] uppercase tracking-[0.12em] text-muted">
              total
            </span>
            <span className="font-mono text-[11px] text-secondary tabular-nums">
              {formatMs(result.timings_ms?.total)}
            </span>
          </div>
          <span className="hidden font-mono text-[10px] text-muted sm:inline">
            profile: {result.profile}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            title="Audit exports are built only from the server-redacted response — no raw PII or secrets"
            className="hidden items-center gap-1 rounded-md border border-success/20 bg-success/10 px-2 py-1 font-mono text-[9px] tracking-[0.1em] text-success uppercase sm:inline-flex"
          >
            <ShieldCheck className="h-3 w-3" aria-hidden="true" />
            redacted export
          </span>
          <button
            type="button"
            onClick={handleDownloadMarkdown}
            className="focus-ring inline-flex items-center gap-1.5 rounded-lg border border-default bg-elevated px-3 py-1.5 text-[11px] font-semibold text-primary transition-colors hover:border-accent/30 hover:bg-accent/10 hover:text-accent"
          >
            <FileText className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            Export Audit .md
          </button>
          <button
            type="button"
            onClick={handleDownloadJson}
            className="focus-ring inline-flex items-center gap-1.5 rounded-lg border border-default bg-elevated px-3 py-1.5 text-[11px] font-semibold text-primary transition-colors hover:border-info/30 hover:bg-info/10 hover:text-info"
          >
            <FileJson className="h-3.5 w-3.5 text-info" aria-hidden="true" />
            Export Audit .json
          </button>
        </div>
      </div>
      <p className="mt-2 font-mono text-[9px] tracking-wide text-muted">
        Exports contain only the already-redacted trace · .md from backend audit_md · .json from the
        displayed response
      </p>
    </section>
  );
}
