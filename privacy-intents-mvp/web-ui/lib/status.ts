import type { Tone } from "@/lib/tone";
import type { RunPayload } from "@/lib/types";
import { getUserStep } from "@/lib/steps";

export interface StatusMeta {
  label: string;
  tone: Tone;
}

/**
 * The backend keeps `final_status: "awaiting_confirmation"` when a reviewer
 * cancels a WARN (pending_warn becomes false). Present that as CANCELLED
 * instead of leaving the UI implying a decision is still owed.
 */
export function effectiveFinalStatus(result: RunPayload): string {
  if (!result.pending_warn && result.final_status === "awaiting_confirmation") {
    const user = getUserStep(result.steps);
    if (user?.output?.confirmed === false) return "cancelled_by_reviewer";
  }
  return result.final_status;
}

export function finalStatusMeta(status: string): StatusMeta {
  switch (status) {
    case "cancelled_by_reviewer":
      return { label: "CANCELLED", tone: "rose" };
    case "submitted":
      return { label: "SUBMITTED", tone: "emerald" };
    case "awaiting_confirmation":
      return { label: "AWAITING APPROVAL", tone: "amber" };
    case "blocked_by_firewall":
      return { label: "BLOCKED BY FIREWALL", tone: "rose" };
    case "rejected_all_quotes":
      return { label: "ALL QUOTES REJECTED", tone: "rose" };
    case "needs_input":
      return { label: "NEEDS INPUT", tone: "amber" };
    default:
      return { label: status.replace(/_/g, " ").toUpperCase(), tone: "zinc" };
  }
}

export function firewallTone(decision: string | undefined): Tone {
  if (decision === "ALLOW") return "emerald";
  if (decision === "WARN") return "amber";
  if (decision === "BLOCK") return "rose";
  return "zinc";
}
