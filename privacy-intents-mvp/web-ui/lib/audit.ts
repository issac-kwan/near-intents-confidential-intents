import type { RunPayload } from "@/lib/types";

/**
 * Build a redacted JSON audit bundle entirely from the backend's already
 * redacted response (the same payload shown in the console). No raw user input
 * or unredacted backend data is added client-side.
 */
export function buildAuditJson(result: RunPayload): string {
  const bundle = {
    schema: "confidential-intents-audit/v1",
    generated_at: new Date().toISOString(),
    request_id: result.request_id,
    profile: result.profile,
    mode: result.mode,
    final_status: result.final_status,
    timings_ms: result.timings_ms,
    pending_warn: result.pending_warn,
    warn_review: result.warn_review,
    steps: result.steps,
    audit_markdown: result.audit_md,
  };
  return `${JSON.stringify(bundle, null, 2)}\n`;
}
