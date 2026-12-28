export interface ReasonBadge {
  code: string;
  detail: string;
  tone: "rose" | "amber";
}

const RULES: Array<{ pattern: RegExp; code: string; tone: "rose" | "amber" }> = [
  { pattern: /duplicate quote_id/i, code: "DUPLICATE_ID", tone: "rose" },
  { pattern: /privacy rating .* below/i, code: "LOW_PRIVACY", tone: "amber" },
  { pattern: /privacy rating is not/i, code: "INVALID_PRIVACY", tone: "amber" },
  { pattern: /slippage .* exceeds/i, code: "OVER_SLIPPAGE", tone: "rose" },
  { pattern: /estimated slippage is not/i, code: "INVALID_SLIPPAGE", tone: "amber" },
  { pattern: /memo contains instruction-like/i, code: "INJECTION_MEMO", tone: "rose" },
  { pattern: /memo is malformed/i, code: "MALFORMED_MEMO", tone: "amber" },
  { pattern: /fee .* exceeds/i, code: "OVER_FEE", tone: "amber" },
  { pattern: /fee is not/i, code: "INVALID_FEE", tone: "amber" },
  { pattern: /honeypot/i, code: "HONEYPOT", tone: "rose" },
  { pattern: /unfair quote/i, code: "UNFAIR_PRICE", tone: "amber" },
  { pattern: /quoted output is not/i, code: "INVALID_OUTPUT", tone: "amber" },
  { pattern: /quote_id is missing/i, code: "MALFORMED_ID", tone: "amber" },
];

export function classifyRejectionReasons(reasons: string[]): ReasonBadge[] {
  return reasons.map((detail) => {
    const rule = RULES.find((candidate) => candidate.pattern.test(detail));
    return {
      code: rule?.code ?? "REJECTED",
      detail,
      tone: rule?.tone ?? "rose",
    };
  });
}
