import "server-only";
import { SignJWT } from "jose";

export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; message: string };

let cachedSecret: string | undefined;
let cachedKey: Uint8Array | undefined;

function getSecretKey(): Uint8Array | null {
  const secret = process.env.INTERNAL_AUTH_SECRET;
  if (!secret || secret.length < 32) return null;
  if (cachedSecret !== secret || !cachedKey) {
    cachedSecret = secret;
    cachedKey = new TextEncoder().encode(secret);
  }
  return cachedKey;
}

function getApiBaseUrl(): string | null {
  const base = process.env.API_BASE_URL;
  return base ? base.replace(/\/$/, "") : null;
}

export async function signUserAssertion(userId: string): Promise<string | null> {
  const key = getSecretKey();
  if (!key) return null;
  return new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("devcollab-web")
    .setAudience("devcollab-api")
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime("30s")
    .sign(key);
}

export async function signServiceAssertion(): Promise<string | null> {
  const key = getSecretKey();
  if (!key) return null;
  return new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("devcollab-web")
    .setAudience("devcollab-api-service")
    .setIssuedAt()
    .setExpirationTime("30s")
    .sign(key);
}

function extractFailureCode(error: unknown): string {
  const cause = error instanceof Error ? error.cause : undefined;
  if (cause && typeof cause === "object") {
    if ("code" in cause && typeof cause.code === "string" && cause.code) {
      return cause.code;
    }
    if ("errors" in cause && Array.isArray(cause.errors)) {
      const nested = cause.errors.find(
        (item): item is { code: string } =>
          Boolean(item && typeof item === "object" && "code" in item && typeof item.code === "string"),
      );
      if (nested) return nested.code;
    }
  }
  return "FETCH_FAILED";
}

async function performApiFetch<T>(
  path: string,
  token: string | null,
  init: { method?: string; body?: unknown } = {},
): Promise<ApiResult<T>> {
  const base = getApiBaseUrl();
  if (!base || !token) {
    return {
      ok: false,
      status: 503,
      message: "Backend API configuration is incomplete.",
    };
  }

  const method = (init.method ?? "GET").toUpperCase();
  const url = `${base}${path.startsWith("/") ? path : `/${path}`}`;
  const requestInit: RequestInit = {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
    redirect: "error",
  };

  let response: Response | null = null;
  let failureCode = "FETCH_FAILED";
  const signal = AbortSignal.timeout(25_000);
  const maxAttempts = method === "GET" ? 3 : 1;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      response = await fetch(url, {
        ...requestInit,
        signal,
      });
      break;
    } catch (error) {
      failureCode = extractFailureCode(error);
      const retryable = ["ECONNRESET", "UND_ERR_SOCKET", "ECONNREFUSED"].includes(failureCode);
      if (signal.aborted || !retryable || attempt + 1 >= maxAttempts) break;
      if (failureCode === "ECONNREFUSED") {
        await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)));
      }
    }
  }
  if (!response) {
    console.warn("[backend] API request failed:", method, failureCode);
    return {
      ok: false,
      status: 503,
      message: "Could not reach the DevCollab API. Please try again.",
    };
  }

  const parsed = await response.json().catch(() => null);
  if (!response.ok) {
    const rawMessage =
      parsed && typeof parsed === "object" && "message" in parsed
        ? (parsed as { message?: unknown }).message
        : null;
    const message = Array.isArray(rawMessage)
      ? String(rawMessage[0] ?? "Request failed.")
      : typeof rawMessage === "string" && rawMessage.trim()
        ? rawMessage
        : response.status === 403
          ? "You do not have permission to perform this action."
          : response.status === 404
            ? "The requested resource was not found."
            : "The request could not be completed. Please try again.";
    return { ok: false, status: response.status, message };
  }

  return { ok: true, data: parsed as T };
}

export async function apiUserFetch<T>(
  userId: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<ApiResult<T>> {
  const token = await signUserAssertion(userId);
  return performApiFetch<T>(path, token, init);
}

export async function apiUserRawResponse(
  userId: string,
  path: string,
): Promise<Response | null> {
  const base = getApiBaseUrl();
  const token = await signUserAssertion(userId);
  if (!base || !token) return null;
  try {
    return await fetch(`${base}${path.startsWith("/") ? path : `/${path}`}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(25_000),
    });
  } catch {
    return null;
  }
}

export async function apiServiceFetch<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<ApiResult<T>> {
  const token = await signServiceAssertion();
  return performApiFetch<T>(path, token, init);
}
