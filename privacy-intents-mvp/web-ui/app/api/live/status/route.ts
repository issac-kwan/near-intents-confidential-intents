import { callBackend } from "@/lib/backend";
import { toProxyResponse } from "@/lib/proxy-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_PARAM_LENGTH = 128;

export async function GET(request: Request) {
  // Forward only the two documented status query parameters; never trust the
  // raw query string or forward extra fields.
  const source = new URL(request.url).searchParams;
  const forwarded = new URLSearchParams();
  for (const name of ["correlation_id", "idempotency_key"]) {
    const value = source.get(name);
    if (typeof value === "string" && value.length > 0 && value.length <= MAX_PARAM_LENGTH) {
      forwarded.set(name, value);
    }
  }
  const query = forwarded.toString();
  const result = await callBackend(
    query ? `/api/live/status?${query}` : "/api/live/status",
    { method: "GET" },
  );
  return toProxyResponse(result);
}
