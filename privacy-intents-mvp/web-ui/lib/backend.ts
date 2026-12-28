/**
 * Server-only backend proxy helpers.
 *
 * These values are read inside Next.js Route Handlers only. Never import this
 * module from a Client Component and never rename the env vars to NEXT_PUBLIC_*.
 */

const DEFAULT_BACKEND_URL = "http://127.0.0.1:8765";
const DEFAULT_TIMEOUT_MS = 70_000;
const MAX_TIMEOUT_MS = 600_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export interface BackendResult {
  status: number;
  body: string;
  contentType: string;
  requestId?: string;
  retryAfter?: string;
  code?: string;
}

class BackendConfigError extends Error {}

function parseTimeoutMs(raw: string | undefined): number {
  if (!raw) return DEFAULT_TIMEOUT_MS;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(Math.trunc(value), 1_000), MAX_TIMEOUT_MS);
}

function backendConfig(): { baseUrl: string; token: string; timeoutMs: number } {
  const rawUrl = (process.env.BACKEND_URL ?? DEFAULT_BACKEND_URL).trim();
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new BackendConfigError("BACKEND_URL is not a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new BackendConfigError("BACKEND_URL must use http or https");
  }
  if (url.username || url.password) {
    throw new BackendConfigError("BACKEND_URL must not contain credentials");
  }
  if (url.search || url.hash) {
    throw new BackendConfigError("BACKEND_URL must not contain a query or fragment");
  }
  return {
    baseUrl: rawUrl.replace(/\/+$/, ""),
    token: (process.env.MVP_WEB_AUTH_TOKEN ?? "").trim(),
    timeoutMs: parseTimeoutMs(process.env.BACKEND_TIMEOUT_MS),
  };
}

function errorResult(
  status: number,
  error: string,
  code: string,
  retryAfter?: string,
): BackendResult {
  return {
    status,
    body: JSON.stringify({ error, code }),
    contentType: "application/json; charset=utf-8",
    retryAfter,
    code,
  };
}

async function readCappedText(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new ResponseTooLargeError();
  }
  if (!response.body) return "";

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new ResponseTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8").decode(merged);
}

class ResponseTooLargeError extends Error {}

/**
 * Perform a server-side request to the Python backend with the optional bearer
 * token injected from process.env. The token is never returned to the browser.
 */
export async function callBackend(
  path: string,
  options: {
    method: "GET" | "POST";
    body?: string;
    headers?: Record<string, string>;
  },
): Promise<BackendResult> {
  let config: { baseUrl: string; token: string; timeoutMs: number };
  try {
    config = backendConfig();
  } catch (error) {
    const message =
      error instanceof BackendConfigError
        ? error.message
        : "Backend proxy configuration is invalid";
    return errorResult(500, message, "BACKEND_CONFIG_ERROR");
  }

  const headers = new Headers(options.headers);
  headers.set("Accept", "application/json");
  if (config.token) {
    headers.set("Authorization", `Bearer ${config.token}`);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  try {
    const response = await fetch(`${config.baseUrl}${path}`, {
      method: options.method,
      headers,
      body: options.body,
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
    });
    const text = await readCappedText(response, MAX_RESPONSE_BYTES);
    const result: BackendResult = {
      status: response.status,
      body: text,
      contentType: response.headers.get("content-type") ?? "application/json; charset=utf-8",
    };
    const requestId = response.headers.get("x-request-id");
    if (requestId) result.requestId = requestId;
    const retryAfter = response.headers.get("retry-after");
    if (retryAfter) result.retryAfter = retryAfter;
    return result;
  } catch (error) {
    if (error instanceof ResponseTooLargeError) {
      return errorResult(
        502,
        "Backend response exceeded the proxy size limit.",
        "BACKEND_RESPONSE_TOO_LARGE",
      );
    }
    if (controller.signal.aborted) {
      return errorResult(
        504,
        "Backend request timed out before responding.",
        "BACKEND_TIMEOUT",
      );
    }
    return errorResult(
      502,
      "Backend unavailable. Is the Python MVP running?",
      "BACKEND_UNREACHABLE",
    );
  } finally {
    clearTimeout(timer);
  }
}
