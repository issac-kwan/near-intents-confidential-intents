/**
 * Exact decimal-string helpers. All money math uses BigInt; never floats.
 */

const DECIMAL_RE = /^(0|[1-9][0-9]*)(\.[0-9]+)?$/;

/** Parses a non-negative decimal string into an integer scaled by 10^scale (truncating extra digits). */
export function parseDecimal(value: string, scale: number, label = "value"): bigint {
  if (typeof value !== "string" || !DECIMAL_RE.test(value)) {
    throw new Error(`${label} must be a non-negative decimal string, got "${String(value)}"`);
  }
  const [whole = "0", frac = ""] = value.split(".");
  const padded = (frac + "0".repeat(scale)).slice(0, scale);
  return BigInt(whole) * 10n ** BigInt(scale) + BigInt(padded || "0");
}

/** Formats a scaled integer as a decimal string with `scale` digits, trimming trailing zeros. */
export function formatDecimal(value: bigint, scale: number): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const base = 10n ** BigInt(scale);
  const whole = abs / base;
  const frac = abs % base;
  if (frac === 0n) return `${negative ? "-" : ""}${whole}`;
  const fracStr = frac.toString().padStart(scale, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}.${fracStr}`;
}

/** True iff `value` is a canonical positive integer string in atomic units (no sign, no leading zeros). */
export function isAtomicAmount(value: unknown): value is string {
  return typeof value === "string" && /^[1-9][0-9]*$/.test(value);
}

/** Converts a human decimal amount (e.g. "1.5") to an atomic-unit integer string using exact decimal math. */
export function toAtomic(amount: string, decimals: number): string {
  const scaled = parseDecimal(amount, decimals, "amount");
  return scaled.toString();
}

/** Converts an atomic-unit integer string to a human decimal string. */
export function fromAtomic(atomic: string, decimals: number): string {
  return formatDecimal(BigInt(atomic), decimals);
}

/**
 * USD value of `amount` atomic units of an asset with `decimals` and `priceUsd`, scaled by 10^usdScale.
 * Rounds down (floor), which is conservative for spend/budget caps.
 */
export function usdValueScaled(
  amount: string,
  decimals: number,
  priceUsd: string,
  usdScale = 8,
): bigint {
  const amountScaled = BigInt(amount);
  const priceScaled = parseDecimal(priceUsd, usdScale, "price");
  return (amountScaled * priceScaled) / 10n ** BigInt(decimals);
}
