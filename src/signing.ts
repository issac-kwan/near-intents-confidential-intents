import { createHash } from "node:crypto";
import type { GenerateIntentResponse, OwnerWallet, SignedData } from "@near-intents-agent-api/sdk";
import {
  actions,
  encodeDelegateAction,
  encodeSignedDelegate,
  JsonRpcProvider,
  KeyPair,
  KeyPairSigner,
  Signature,
  SignedDelegate,
  type KeyPairString,
} from "near-api-js";

/**
 * Owner signing for NEAR accounts (adapted from the official NEAR Intents Agent API examples).
 *
 * The owner's wallet signs `intent.payload` exactly as returned; the backend only forwards the
 * wallet's output. Two standards are used by the API:
 * - `nep413` (message signature) for `grant_issue`
 * - `nep366` (gasless delegate action) for `agent_create` — needs the owner's current access-key
 *   nonce, read at `optimistic` finality because the API acknowledges writes before finality.
 */

type NearOwnerWallet = Extract<OwnerWallet, { type: "near" }>;

export type AccessKeyReader = {
  viewAccessKey(input: {
    accountId: string;
    publicKey: unknown;
    finalityQuery?: { finality: string };
  }): Promise<{ nonce: bigint | number; block_height: bigint | number }>;
};

export type LoadedOwner = { keyPair: KeyPair; owner: NearOwnerWallet };

export function loadOwner(input: { accountId: string; privateKey: string }): LoadedOwner {
  if (!input.accountId) throw new Error("AGENT_OWNER_ACCOUNT_ID is required");
  if (!input.privateKey) throw new Error("AGENT_OWNER_PRIVATE_KEY is required");
  if (!input.privateKey.startsWith("ed25519:")) {
    throw new Error("AGENT_OWNER_PRIVATE_KEY must be an ed25519:... private key");
  }
  const keyPair = KeyPair.fromString(input.privateKey as KeyPairString);
  const publicKey = keyPair.getPublicKey().toString();
  const implicitAccountId = Buffer.from(keyPair.getPublicKey().data).toString("hex");
  if (/^[0-9a-f]{64}$/.test(input.accountId) && input.accountId !== implicitAccountId) {
    throw new Error("Configured implicit owner account does not match the private key");
  }
  return {
    keyPair,
    owner: { type: "near", account_id: input.accountId, public_key: publicKey },
  };
}

/** NEP-413 signature for one payload, as a connected NEAR wallet returns it (base64). */
export async function signNep413(
  keyPair: KeyPair,
  payload: { message: string; nonce: Uint8Array; recipient: string },
): Promise<string> {
  const signer = KeyPairSigner.fromSecretKey(keyPair.toString());
  return Buffer.from((await signer.signNep413Message("owner.near", payload)).signature).toString("base64");
}

export type SignNearIntentOptions = {
  /** RPC URL for NEP-366 access-key nonce lookup. Ignored when `provider` is supplied. */
  rpcUrl?: string;
  /** Injectable access-key reader for tests. */
  provider?: AccessKeyReader;
};

/**
 * Signs a generated owner intent with a NEAR keypair and returns `signed_data` ready for
 * `api.submitIntent`. `intent.payload` is never rebuilt or reordered.
 */
export async function signNearIntent(
  generated: GenerateIntentResponse,
  keyPair: KeyPair,
  options: SignNearIntentOptions = {},
): Promise<SignedData> {
  const { intent, signer } = generated;
  if (signer.type !== "near") throw new Error("owner_account_mismatch");

  if (intent.standard === "nep413") {
    return {
      ...intent,
      public_key: keyPair.getPublicKey().toString(),
      signature: await signNep413(keyPair, {
        ...intent.payload,
        nonce: Buffer.from(intent.payload.nonce, "base64"),
      }),
    } as SignedData;
  }

  if (intent.standard !== "nep366") throw new Error("near_signing_standard_required");

  const provider: AccessKeyReader = options.provider ?? new JsonRpcProvider({ url: options.rpcUrl ?? "" });
  const publicKey = keyPair.getPublicKey();
  const access = await provider.viewAccessKey({
    accountId: signer.account_id,
    publicKey,
    finalityQuery: { finality: "optimistic" },
  });

  const delegateAction = {
    senderId: signer.account_id,
    receiverId: intent.payload.receiverId,
    publicKey,
    nonce: BigInt(access.nonce) + 1n,
    maxBlockHeight: BigInt(access.block_height) + 120n,
    actions: intent.payload.actions.map(({ params }) =>
      actions.functionCall(
        params.methodName,
        Buffer.from(JSON.stringify(params.args)),
        BigInt(params.gas),
        BigInt(params.deposit),
      ),
    ),
  };

  const digest = createHash("sha256").update(encodeDelegateAction(delegateAction)).digest();
  return {
    ...intent,
    signed_delegate: Buffer.from(
      encodeSignedDelegate(
        new SignedDelegate({
          delegateAction,
          signature: new Signature({ keyType: 0, data: keyPair.sign(digest).signature }),
        }),
      ),
    ).toString("base64"),
  } as SignedData;
}
