"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Clock, Copy, FileJson, FileText, Fingerprint } from "lucide-react";
import { StatusBadge } from "@/components/StatusBadge";
import { buildAuditJson } from "@/lib/audit";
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

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the legacy path below.
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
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
      className="sticky bottom-4 z-30 rounded-2xl border border-white/[0.09] bg-[#0a0e17]/90 px-4 py-3 shadow-2xl shadow-black/55 backdrop-blur-xl"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
          <div className="flex min-w-0 items-center gap-1.5">
            <Fingerprint className="h-3 w-3 shrink-0 text-zinc-600" aria-hidden="true" />
            <span className="text-[10px] uppercase tracking-[0.12em] text-zinc-500">
              request_id
            </span>
            <span className="max-w-[210px] truncate font-mono text-[11px] text-zinc-300 tabular-nums sm:max-w-none">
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
                  ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-300"
                  : "border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:border-cyan-400/30 hover:text-cyan-200",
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
            <Clock className="h-3 w-3 text-zinc-600" aria-hidden="true" />
            <span className="text-[10px] uppercase tracking-[0.12em] text-zinc-500">
              total
            </span>
            <span className="font-mono text-[11px] text-zinc-300 tabular-nums">
              {formatMs(result.timings_ms?.total)}
            </span>
          </div>
          <span className="hidden font-mono text-[10px] text-zinc-600 sm:inline">
            profile: {result.profile}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleDownloadMarkdown}
            className="focus-ring inline-flex items-center gap-1.5 rounded-lg border border-white/[0.09] bg-white/[0.03] px-3 py-1.5 text-[11px] font-semibold text-zinc-200 transition-colors hover:border-cyan-400/30 hover:bg-cyan-500/10 hover:text-cyan-100"
          >
            <FileText className="h-3.5 w-3.5 text-cyan-300/80" aria-hidden="true" />
            Download Audit .md
          </button>
          <button
            type="button"
            onClick={handleDownloadJson}
            className="focus-ring inline-flex items-center gap-1.5 rounded-lg border border-white/[0.09] bg-white/[0.03] px-3 py-1.5 text-[11px] font-semibold text-zinc-200 transition-colors hover:border-indigo-400/30 hover:bg-indigo-500/10 hover:text-indigo-100"
          >
            <FileJson className="h-3.5 w-3.5 text-indigo-300/80" aria-hidden="true" />
            Download Audit .json
          </button>
        </div>
      </div>
    </section>
  );
}
