import { NextResponse } from "next/server";
import { callBackend } from "@/lib/backend";
import { toProxyResponse } from "@/lib/proxy-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const result = await callBackend("/readyz", { method: "GET" });

  // Keep readiness a clean 200/503 contract even when the backend is offline
  // or the proxy is misconfigured — the UI can then render a red status dot.
  if (result.code) {
    return NextResponse.json(
      {
        ready: false,
        mode: null,
        adapter: {
          ready: false,
          mode: "unknown",
          reasons: [result.code.toLowerCase()],
        },
        error: result.body ? safeError(result.body) : "Backend unavailable",
        code: result.code,
      },
      {
        status: 503,
        headers: { "Cache-Control": "no-store, max-age=0" },
      },
    );
  }

  return toProxyResponse(result);
}

function safeError(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    return typeof parsed.error === "string" ? parsed.error : "Backend unavailable";
  } catch {
    return "Backend unavailable";
  }
}
