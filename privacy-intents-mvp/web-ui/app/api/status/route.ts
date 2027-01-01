import { callBackend } from "@/lib/backend";
import { toProxyResponse } from "@/lib/proxy-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  // Public operational status (modes, readiness, SLA, secret-free live caps).
  const result = await callBackend("/api/status", { method: "GET" });
  return toProxyResponse(result);
}
