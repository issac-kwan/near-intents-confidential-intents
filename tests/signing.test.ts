import { KeyPair } from "near-api-js";
import type { GenerateIntentResponse } from "@near-intents-agent-api/sdk";
import { describe, expect, it } from "vitest";
import { loadOwner, signNearIntent } from "../src/signing.js";

function nep413Generated(): GenerateIntentResponse {
  return {
    correlation_id: "cor_sig_1",
    type: "grant_issue",
    agent_id: "agent_sig_1",
    status: "PENDING_SIGNATURE",
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    signer: { type: "near", account_id: "owner.testnet" },
    intent: {
      standard: "nep413",
      payload: {
        message: "Issue a grant for agent_sig_1",
        recipient: "intents.near",
        nonce: Buffer.alloc(32, 7).toString("base64"),
      },
    },
    preview: { summary: "mock preview" },
  } as unknown as GenerateIntentResponse;
}

function nep366Generated(): GenerateIntentResponse {
  return {
    correlation_id: "cor_sig_2",
    type: "agent_create",
    agent_id: "agent_sig_2",
    status: "PENDING_SIGNATURE",
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    signer: { type: "near", account_id: "owner.testnet" },
    intent: {
      standard: "nep366",
      payload: {
        receiverId: "intents.near",
        actions: [
          {
            type: "FunctionCall",
            params: { methodName: "agent_create", args: { name: "test" }, gas: "30000000000000", deposit: "0" },
          },
        ],
      },
    },
    preview: { summary: "mock preview" },
  } as unknown as GenerateIntentResponse;
}

describe("NEAR owner signing", () => {
  it("loads an owner wallet and rejects an implicit account id that does not match the key", () => {
    const kp = KeyPair.fromRandom("ed25519");
    const { keyPair, owner } = loadOwner({ accountId: "owner.testnet", privateKey: kp.toString() });
    expect(owner).toEqual({
      type: "near",
      account_id: "owner.testnet",
      public_key: kp.getPublicKey().toString(),
    });
    expect(keyPair.getPublicKey().toString()).toBe(kp.getPublicKey().toString());

    const implicit = Buffer.from(kp.getPublicKey().data).toString("hex");
    expect(loadOwner({ accountId: implicit, privateKey: kp.toString() }).owner.account_id).toBe(implicit);
    expect(() => loadOwner({ accountId: "0".repeat(64), privateKey: kp.toString() })).toThrow(/does not match/);
  });

  it("refuses a non-ed25519 key with a clear error", () => {
    expect(() => loadOwner({ accountId: "owner.testnet", privateKey: "secp256k1:abc" })).toThrow(/ed25519/);
    expect(() => loadOwner({ accountId: "owner.testnet", privateKey: "" })).toThrow(/AGENT_OWNER_PRIVATE_KEY is required/);
  });

  it("signs a NEP-413 payload unchanged and returns a base64 64-byte Ed25519 signature", async () => {
    const kp = KeyPair.fromRandom("ed25519");
    const { keyPair } = loadOwner({ accountId: "owner.testnet", privateKey: kp.toString() });
    const generated = nep413Generated();
    const signed = (await signNearIntent(generated, keyPair)) as {
      standard: string;
      payload: unknown;
      public_key: string;
      signature: string;
    };
    expect(signed.standard).toBe("nep413");
    expect(signed.payload).toEqual(generated.intent.payload);
    expect(signed.public_key).toBe(kp.getPublicKey().toString());
    expect(Buffer.from(signed.signature, "base64")).toHaveLength(64);
  });

  it("signs a NEP-366 delegate action using the owner's optimistic access-key nonce", async () => {
    const kp = KeyPair.fromRandom("ed25519");
    const { keyPair } = loadOwner({ accountId: "owner.testnet", privateKey: kp.toString() });
    const generated = nep366Generated();
    let requested: { accountId: string; finality: string | undefined } | null = null;
    const signed = (await signNearIntent(generated, keyPair, {
      provider: {
        async viewAccessKey(input) {
          requested = { accountId: input.accountId, finality: input.finalityQuery?.finality };
          return { nonce: 41n, block_height: 1000n };
        },
      },
    })) as { standard: string; payload: unknown; signed_delegate: string };
    expect(signed.standard).toBe("nep366");
    expect(signed.payload).toEqual(generated.intent.payload);
    expect(requested).toEqual({ accountId: "owner.testnet", finality: "optimistic" });
    const decoded = Buffer.from(signed.signed_delegate, "base64");
    expect(decoded.length).toBeGreaterThan(20);
  });

  it("refuses a non-NEAR signer and an unsupported standard", async () => {
    const kp = KeyPair.fromRandom("ed25519");
    const { keyPair } = loadOwner({ accountId: "owner.testnet", privateKey: kp.toString() });
    const evmSigner = { ...nep413Generated(), signer: { type: "evm", address: "0x1", chain_id: 1, public_key: "0x2" } };
    await expect(signNearIntent(evmSigner as unknown as GenerateIntentResponse, keyPair)).rejects.toThrow(
      "owner_account_mismatch",
    );
    const eip712 = {
      ...nep413Generated(),
      intent: { standard: "eip712", payload: {} },
    };
    await expect(signNearIntent(eip712 as unknown as GenerateIntentResponse, keyPair)).rejects.toThrow(
      "near_signing_standard_required",
    );
  });
});
