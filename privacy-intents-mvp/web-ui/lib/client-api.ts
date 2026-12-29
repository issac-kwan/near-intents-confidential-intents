import type {
  ConfigPayload,
  ReadyPayload,
  RunPayload,
  RunRequest,
} from "@/lib/types";

export class ApiError extends Error {
  status?: number;
  code?: string;
  retryAfterSec?: number;

  constructor(
    message: string,
    options: { status?: number; code?: string; retryAfterSec?: number } = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.status = options.status;
    this.code = options.code;
    this.retryAfterSec = options.retryAfterSec;
  }
}

export interface UiError {
  title: string;
  message: string;
  status?: number;
  code?: string;
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  return undefined;
}

async function parseBody(response: Response): Promise<Record<string, unknown> | null> {
  const text = await response.text();
  if (!text) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function errorMessage(payload: Record<string, unknown> | null, fallback: string): string {
  return typeof payload?.error === "string" && payload.error.trim()
    ? payload.error
    : fallback;
}

function codeOf(payload: Record<string, unknown> | null): string | undefined {
  return typeof payload?.code === "string" ? payload.code : undefined;
}

async function requestJson(
  path: string,
  init: RequestInit,
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      cache: "no-store",
      headers: { Accept: "application/json", ...(init.headers ?? {}) },
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError("Unable to reach the UI server.", { code: "UI_UNREACHABLE" });
  }
  const payload = await parseBody(response);
  if (!response.ok) {
    throw new ApiError(errorMessage(payload, `Request failed (HTTP ${response.status}).`), {
      status: response.status,
      code: codeOf(payload),
      retryAfterSec: parseRetryAfter(response.headers.get("retry-after")),
    });
  }
  if (!payload) {
    throw new ApiError("Server returned a malformed response.", {
      status: response.status,
      code: "INVALID_RESPONSE",
    });
  }
  return payload;
}

export async function getConfig(signal?: AbortSignal): Promise<ConfigPayload> {
  const payload = await requestJson("/api/config", { method: "GET", signal });
  if (
    !Array.isArray(payload.profiles) ||
    typeof payload.default_profile !== "string" ||
    typeof payload.mode !== "object" ||
    payload.mode === null
  ) {
    throw new ApiError("Config response was malformed.", { code: "INVALID_RESPONSE" });
  }
  return payload as unknown as ConfigPayload;
}

export async function getReady(signal?: AbortSignal): Promise<ReadyPayload> {
  let response: Response;
  try {
    response = await fetch("/api/readyz", {
      method: "GET",
      cache: "no-store",
      headers: { Accept: "application/json" },
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError("Unable to reach the UI server.", { code: "UI_UNREACHABLE" });
  }
  const payload = await parseBody(response);
  if ((response.status === 200 || response.status === 503) && payload && typeof payload.ready === "boolean") {
    return payload as unknown as ReadyPayload;
  }
  throw new ApiError(errorMessage(payload, `Readiness check failed (HTTP ${response.status}).`), {
    status: response.status,
    code: codeOf(payload),
  });
}

export async function runPipeline(
  body: RunRequest,
  signal?: AbortSignal,
): Promise<RunPayload> {
  const payload = await requestJson("/api/run", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (
    typeof payload.request_id !== "string" ||
    !Array.isArray(payload.steps) ||
    typeof payload.final_status !== "string"
  ) {
    throw new ApiError("Run response was malformed.", { code: "INVALID_RESPONSE" });
  }
  return payload as unknown as RunPayload;
}

export function describeApiError(error: unknown): UiError {
  if (!(error instanceof ApiError)) {
    return {
      title: "Unexpected error",
      message: error instanceof Error ? error.message : "Something went wrong. Please retry.",
    };
  }

  const { status, code, retryAfterSec } = error;
  if (code === "UI_UNREACHABLE") {
    return {
      title: "UI server unreachable",
      message: "The Next.js server did not respond. Check that `npm run dev` is still running, then retry.",
      code,
    };
  }
  if (code === "BACKEND_CONFIG_ERROR") {
    return {
      title: "Backend proxy misconfigured",
      message: error.message || "Check BACKEND_URL for the Next.js server, then retry.",
      status,
      code,
    };
  }
  if (status === 500) {
    return {
      title: "Pipeline error",
      message:
        error.message || "The backend failed while running the pipeline. Check its logs, then retry.",
      status,
      code,
    };
  }
  if (code === "BACKEND_RESPONSE_TOO_LARGE") {
    return {
      title: "Backend response too large",
      message:
        error.message || "The backend response exceeded the proxy size limit.",
      status,
      code,
    };
  }
  if (code === "BACKEND_UNREACHABLE" || status === 502) {
    return {
      title: "Backend offline",
      message:
        "Could not reach the Python MVP backend. Start Terminal 1 with `cd privacy-intents-mvp && python3 web.py`, then retry.",
      status,
      code,
    };
  }
  if (status === 401) {
    return {
      title: "Unauthorized",
      message:
        "The backend rejected the server-side bearer token. Make sure the Next.js proxy and Python backend share the same server-side auth token, then retry.",
      status,
      code,
    };
  }
  if (status === 429) {
    return {
      title: "Rate limited",
      message: `Too many requests. Retry in ${retryAfterSec ?? 1} second${retryAfterSec === 1 ? "" : "s"}.`,
      status,
      code,
    };
  }
  if (status === 503) {
    return {
      title: "Pipeline busy",
      message: error.message || "All pipeline workers are busy. Retry shortly.",
      status,
      code,
    };
  }
  if (status === 504 || code === "BACKEND_TIMEOUT") {
    return {
      title: "Request deadline exceeded",
      message:
        error.message ||
        "The pipeline run exceeded the server-side deadline. Retry or simplify the request.",
      status,
      code,
    };
  }
  if (status === 413) {
    return {
      title: "Request too large",
      message: error.message || "Keep the request under 64 KiB.",
      status,
      code,
    };
  }
  if (status === 400) {
    return {
      title: "Invalid request",
      message: error.message || "Check the prompt or JSON intent and retry.",
      status,
      code,
    };
  }
  return {
    title: `Request failed${status ? ` (HTTP ${status})` : ""}`,
    message: error.message || "Something went wrong. Please retry.",
    status,
    code,
  };
}
