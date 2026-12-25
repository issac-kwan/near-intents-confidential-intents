import { createGrantCredential } from "@near-intents-agent-api/sdk";
import { KeyPair } from "near-api-js";
import { describe, expect, it } from "vitest";
import { ASSETS } from "../src/assets.js";
import { createClient } from "../src/client.js";
import { startMockApi } from "../src/mock-api.js";
import { runOwnerIntent, settledAgentId } from "../src/owner-flow.js";
import { loadPolicyFile } from "../src/policy.js";
import { loadOwner, signNearIntent } from "../src/signing.js";

const basePolicy = await loadPolicyFile("config/policy.json");

describe("Day 1 owner flow shapes against the mock API", () => {
  it("issues a grant: generate_intent → owner signs NEP-413 → submit_intent → SUCCESS", async () => {
    const mock = await startMockApi({ policy: basePolicy });
    try {
      const api = createClient({ apiUrl: mock.url, apiKey: mock.apiKey });
      const kp = KeyPair.fromRandom("ed25519");
      const { keyPair } = loadOwner({ accountId: "owner.testnet", privateKey: kp.toString() });
      const credential = createGrantCredential();
      const saved: string[] = [];

      const status = await runOwnerIntent(
        api,
        {
          type: "grant_issue",
          agent_id: mock.agentId,
          label: "test grant",
          credential: credential.commitment,
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        },
        (generated) => signNearIntent(generated, keyPair),
        {
          idempotencyKey: "owner-flow-grant-0001",
          save: (generated) => {
            saved.push(generated.correlation_id);
          },
        },
      );

      expect(saved).toHaveLength(1);
      expect(status.status).toBe("SUCCESS");
      expect(status.type).toBe("grant_issue");
      if (status.type !== "grant_issue") return;
      expect(status.details.grant?.label).toBe("test grant");
      expect(settledAgentId(status)).toBe(mock.agentId);

      // The raw token must never be sent to the API.
      const sent = JSON.stringify(mock.calls);
      expect(sent).not.toContain(credential.token);
      expect(sent).toContain(credential.commitment);
      // generate-intent carried the idempotency key; submit-intent followed.
      const gen = mock.calls.find((c) => c.path === "/v1/generate-intent");
      expect(gen?.idempotencyKey).toBe("owner-flow-grant-0001");
      expect(mock.calls.some((c) => c.path === "/v1/submit-intent")).toBe(true);
    } finally {
      await mock.close();
    }
  });

  it("creates a one-time deposit address and returns the same address for the same key", async () => {
    const mock = await startMockApi({ policy: basePolicy });
    try {
      const api = createClient({ apiUrl: mock.url, apiKey: mock.apiKey });
      const request = { origin_asset: ASSETS.usdcBase.asset_id, amount: "10000000" };
      const deposit = await api.deposit(mock.agentId, request, { idempotencyKey: "deposit-agent-0001" });
      expect(deposit.status).toBe("PENDING_DEPOSIT");
      expect(deposit.type).toBe("deposit");
      const details = deposit.details as unknown as Record<string, unknown>;
      expect(String(details.deposit_address)).toMatch(/^0xmock/);
      expect(details.memo).toBeNull();
      expect(details.min_amount).toBe("10000000");

      const replay = await api.deposit(mock.agentId, request, { idempotencyKey: "deposit-agent-0001" });
      const replayDetails = replay.details as unknown as Record<string, unknown>;
      expect(replayDetails.deposit_address).toBe(details.deposit_address);
      expect(replay.correlation_id).toBe(deposit.correlation_id);

      // A different body under the same key is refused by the API.
      await expect(
        api.deposit(mock.agentId, { ...request, amount: "20000000" }, { idempotencyKey: "deposit-agent-0001" }),
      ).rejects.toMatchObject({ code: "idempotency_conflict", status: 409 });
    } finally {
      await mock.close();
    }
  });
});
