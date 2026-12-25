import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { Policy } from "@near-intents-agent-api/sdk";

/**
 * Policy-as-code.
 *
 * This mirrors the Agent API `Policy` schema (owner rules for one agent account). The guard
 * parses the policy with this strict schema on every load, so a typo or an unknown field fails
 * closed instead of being silently ignored.
 */

const AtomicOrDecimalString = z
  .string()
  .regex(/^(0|[1-9][0-9]*)(\.[0-9]+)?$/, "expected a non-negative integer/decimal string");

const ActionSchema = z.enum(["swap", "transfer", "withdraw", "limit_order"]);

const DestinationSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("withdraw"),
      chain: z.string().min(1),
      address: z.string().min(1),
      memo: z.string().nullable(),
    })
    .strict(),
  z
    .object({
      action: z.literal("transfer"),
      address: z.string().min(1),
      confidential: z.boolean(),
    })
    .strict(),
]);

const LimitsSchema = z
  .object({
    per_transaction: z.record(z.string(), z.string().regex(/^[0-9]+$/, "expected an atomic-unit integer string")).optional(),
    hourly: z.record(z.string(), z.string().regex(/^[0-9]+$/, "expected an atomic-unit integer string")).optional(),
    daily: z.record(z.string(), z.string().regex(/^[0-9]+$/, "expected an atomic-unit integer string")).optional(),
    monthly: z.record(z.string(), z.string().regex(/^[0-9]+$/, "expected an atomic-unit integer string")).optional(),
  })
  .strict();

const DaySchema = z.enum(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]);

export const PolicySchema = z
  .object({
    frozen: z.boolean(),
    actions: z.array(ActionSchema),
    confidential: z.boolean(),
    owner_approval: z.boolean(),
    assets: z.union([z.literal("any"), z.array(z.string().min(1))]),
    limits: LimitsSchema,
    max_actions_per_hour: z.number().int().nonnegative().nullable(),
    destinations: z
      .object({
        mode: z.enum(["any", "only", "except"]),
        list: z.array(DestinationSchema),
      })
      .strict(),
    budget: z
      .object({
        daily_usd: AtomicOrDecimalString.nullable(),
        weekly_usd: AtomicOrDecimalString.nullable(),
        monthly_usd: AtomicOrDecimalString.nullable(),
      })
      .strict(),
    timelock_ms: z.number().int().min(0).max(2_592_000_000),
    schedule: z
      .object({
        mode: z.enum(["only", "except"]),
        time_zone: z.string().min(1),
        windows: z.array(
          z
            .object({
              days: z.array(DaySchema).min(1),
              start: z.string(),
              end: z.string(),
            })
            .strict(),
        ),
      })
      .strict()
      .optional(),
    limit_order: z
      .object({
        max_deviation_bps: z.number().int().min(0).max(300),
      })
      .strict()
      .optional(),
    // Native-account rules are API-enforced and not interpreted by the guard; keep them as
    // opaque data so the schema still accepts real policies that carry them.
    native: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type GuardPolicy = z.infer<typeof PolicySchema>;

export function parsePolicy(value: unknown): GuardPolicy {
  const parsed = PolicySchema.safeParse(value);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid policy: ${issues}`);
  }
  return parsed.data;
}

export async function loadPolicyFile(path: string): Promise<GuardPolicy> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    throw new Error(`Cannot read policy file ${path}: ${(error as Error).message}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Policy file ${path} is not valid JSON: ${(error as Error).message}`);
  }
  return parsePolicy(json);
}

/**
 * Hard invariants a policy must satisfy before the owner signs it for a confidential account.
 * Empty means the policy is safe to submit.
 */
export function policyProblems(policy: GuardPolicy): string[] {
  const problems: string[] = [];
  if (!policy.confidential) problems.push("policy.confidential must be true for a confidential account");
  for (const entry of policy.destinations.list) {
    if (entry.action === "transfer" && !entry.confidential) {
      problems.push(`transfer destination ${entry.address} must be confidential: true`);
    }
  }
  return problems;
}

/**
 * Non-blocking observations about a valid policy that the owner should be aware of.
 * They never prevent signing; they explain what the policy does (and does not) allow.
 */
export function policyWarnings(policy: GuardPolicy): string[] {
  const warnings: string[] = [];
  if (policy.destinations.mode === "only" && policy.destinations.list.length === 0) {
    warnings.push(
      "policy.destinations.mode is \"only\" with an empty list: transfers and withdrawals can never pass",
    );
  }
  if (policy.frozen) warnings.push("policy.frozen is true: every money action is denied");
  if (policy.assets !== "any" && policy.assets.length === 0) {
    warnings.push("policy.assets is an empty list: no swap origin asset is allowed");
  }
  return warnings;
}

/** Cast helper for sending our validated policy to the SDK, whose types carry the same shape. */
export function asSdkPolicy(policy: GuardPolicy): Policy {
  return policy as unknown as Policy;
}
