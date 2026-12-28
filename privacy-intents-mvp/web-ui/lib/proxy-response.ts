import { NextResponse } from "next/server";
import type { BackendResult } from "@/lib/backend";

/** Convert a backend result into a same-origin NextResponse without forwarding secrets. */
export function toProxyResponse(result: BackendResult): NextResponse {
  const headers = new Headers();
  headers.set("Content-Type", result.contentType || "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store, max-age=0");
  headers.set("X-Content-Type-Options", "nosniff");
  if (result.requestId) headers.set("X-Request-Id", result.requestId);
  if (result.retryAfter) headers.set("Retry-After", result.retryAfter);
  return new NextResponse(result.body, { status: result.status, headers });
}
