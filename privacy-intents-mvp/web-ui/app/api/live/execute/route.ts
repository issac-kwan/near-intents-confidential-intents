import { NextResponse } from "next/server";
import { callBackend } from "@/lib/backend";
import { toProxyResponse } from "@/lib/proxy-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 16 * 1024;

function jsonError(status: number, error: string, code: string) {
  return NextResponse.json(
    { error, code },
    { status, headers: { "Cache-Control": "no-store, max-age=0" } },
  );
}

export async function POST(request: Request) {
  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return jsonError(400, "Could not read the request body.", "BAD_REQUEST");
  }

  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) {
    return jsonError(413, "Request body is too large.", "BODY_TOO_LARGE");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return jsonError(400, "Request body must be valid JSON.", "INVALID_JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return jsonError(400, "Request body must be a JSON object.", "INVALID_BODY");
  }

  // Forward only the three documented live-execute fields; everything else is dropped.
  const source = parsed as Record<string, unknown>;
  const payload: Record<string, unknown> = {};
  if (typeof source.quote_id === "string") payload.quote_id = source.quote_id;
  if (typeof source.confirm === "boolean") payload.confirm = source.confirm;
  if (typeof source.idempotency_key === "string") {
    payload.idempotency_key = source.idempotency_key;
  }

  const result = await callBackend("/api/live/execute", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return toProxyResponse(result);
}
