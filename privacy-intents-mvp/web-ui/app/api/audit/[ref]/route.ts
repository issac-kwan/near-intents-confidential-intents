import { NextResponse } from "next/server";
import { callBackend } from "@/lib/backend";
import { toProxyResponse } from "@/lib/proxy-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const AUDIT_REF_RE = /^aud_[0-9a-f]{24}$/;

export async function GET(
  _request: Request,
  context: { params: Promise<{ ref: string }> },
) {
  const { ref } = await context.params;
  if (typeof ref !== "string" || !AUDIT_REF_RE.test(ref)) {
    return NextResponse.json(
      { error: "audit reference is malformed", code: "AUDIT_REF_INVALID" },
      { status: 400, headers: { "Cache-Control": "no-store, max-age=0" } },
    );
  }
  const result = await callBackend(`/api/audit/${ref}`, { method: "GET" });
  return toProxyResponse(result);
}
