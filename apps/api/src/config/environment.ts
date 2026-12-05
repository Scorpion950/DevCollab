export interface GitHubConfiguration {
  appId?: string;
  appSlug?: string;
  privateKey?: string;
  webhookSecret?: string;
  clientId?: string;
  clientSecret?: string;
  callbackUrl?: string;
  tokenEncryptionKey?: string;
  apiBaseUrl: string;
}

export type ConfiguredAiProvider = "openai" | "anthropic" | "openai-compatible";

export interface AiConfiguration {
  provider?: ConfiguredAiProvider;
  model?: string;
  apiKey?: string;
  apiBaseUrl?: string;
  timeoutMs: number;
  priceInputPer1m: number;
  priceOutputPer1m: number;
  maxContextFiles: number;
  maxContextBytes: number;
  sandboxEnabled: boolean;
  sandboxDockerImage: string;
}

export interface WorkerClientConfiguration {
  baseUrl: string;
  terminalPublicWsUrl: string;
  requestTimeoutMs: number;
  workspaceTtlHours: number;
  workspaceMaxPerProject: number;
}

export interface AppConfiguration {
  http: { port: number; origins: string[] };
  DATABASE_URL?: string;
  INTERNAL_AUTH_SECRET?: string;
  github: GitHubConfiguration;
  ai: AiConfiguration;
  worker: WorkerClientConfiguration;
}

function readOrigin(value: string): string {
  const raw = value.trim();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("CORS_ORIGINS must contain complete HTTP or HTTPS origins.");
  }
  if (!["http:", "https:"].includes(url.protocol) || raw.replace(/\/$/, "") !== url.origin || raw.includes("*")) {
    throw new Error("CORS_ORIGINS accepts exact HTTP or HTTPS origins only.");
  }
  return url.origin;
}

export const GITHUB_APP_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

export interface ParsedGitHubAppSlug {
  slug?: string;
  normalizedFromUrl?: boolean;
  error?: string;
}

export function isValidStrictGitHubAppSlug(value: unknown): value is string {
  return typeof value === "string" && GITHUB_APP_SLUG_RE.test(value);
}

/**
 * Validates GITHUB_APP_SLUG and safely extracts the bare slug only from explicitly
 * supported GitHub App URL formats. Rejects nested KEY= prefixes, URL-encoded junk,
 * non-GitHub hosts, arbitrary paths, and malformed slugs.
 */
export function parseGitHubAppSlug(raw: unknown): ParsedGitHubAppSlug {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "string") {
    return { error: "GITHUB_APP_SLUG must be a string value." };
  }
  let cleaned = raw.trim();
  if (!cleaned) return {};
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned) return {};

  if (cleaned.includes("=")) {
    return {
      error:
        'GITHUB_APP_SLUG must be only the bare app slug (e.g. "devcollab-app"), not a "KEY=..." assignment or query string.',
    };
  }

  const lower = cleaned.toLowerCase();
  if (GITHUB_APP_SLUG_RE.test(lower)) {
    return { slug: lower, normalizedFromUrl: false };
  }

  if (/^https?:\/\//i.test(cleaned)) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(cleaned);
    } catch {
      return { error: "GITHUB_APP_SLUG is not a valid URL or GitHub App slug." };
    }
    if (parsedUrl.protocol !== "https:") {
      return {
        error:
          'GITHUB_APP_SLUG URL must use https:// (or specify the bare slug directly, e.g. "devcollab-app").',
      };
    }
    const host = parsedUrl.hostname.toLowerCase();
    if (host !== "github.com" && host !== "www.github.com") {
      return {
        error:
          "GITHUB_APP_SLUG URL must belong to https://github.com/apps/<slug> or https://github.com/settings/apps/<slug>.",
      };
    }
    if (parsedUrl.port || parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash) {
      return {
        error:
          "GITHUB_APP_SLUG URL cannot include credentials, port numbers, query parameters, or fragments.",
      };
    }
    const pathname = parsedUrl.pathname.replace(/\/+$/, "");
    const match =
      /^\/apps\/([^/]+)$/.exec(pathname) ??
      /^\/apps\/([^/]+)\/installations\/new$/.exec(pathname) ??
      /^\/settings\/apps\/([^/]+)$/.exec(pathname);
    if (!match?.[1]) {
      return {
        error:
          "Unsupported GitHub URL for GITHUB_APP_SLUG. Supported formats: https://github.com/apps/<slug>, https://github.com/apps/<slug>/installations/new, or https://github.com/settings/apps/<slug>.",
      };
    }
    const candidate = match[1].toLowerCase();
    if (!GITHUB_APP_SLUG_RE.test(candidate)) {
      return { error: "Extracted GitHub App slug from URL is invalid." };
    }
    return { slug: candidate, normalizedFromUrl: true };
  }

  return {
    error:
      'Invalid GITHUB_APP_SLUG format. Expected a bare lowercase GitHub App slug (letters, digits, hyphens, e.g. "devcollab-app") or a recognized https://github.com/apps/<slug> URL.',
  };
}

export function normalizeGitHubAppSlug(raw: unknown): string | undefined {
  const parsed = parseGitHubAppSlug(raw);
  if (parsed.error) {
    throw new Error(parsed.error);
  }
  return parsed.slug;
}

export function normalizePrivateKeyPem(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  let cleaned = raw.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1);
  }
  cleaned = cleaned.replace(/\\n/g, "\n").trim();
  return cleaned || undefined;
}

export function validateEnvironment(env: Record<string, unknown>): AppConfiguration {
  const port = Number(env.PORT ?? 4000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }
  const localOrigin = env.NODE_ENV === "production" ? "" : "http://localhost:3000";
  const setting = String(env.CORS_ORIGINS ?? localOrigin);
  const origins = setting.trim() ? setting.split(",").map(readOrigin) : [];
  const apiBaseRaw =
    typeof env.GITHUB_API_BASE_URL === "string" && env.GITHUB_API_BASE_URL.trim()
      ? readOrigin(env.GITHUB_API_BASE_URL)
      : "https://api.github.com";
  const appId =
    typeof env.GITHUB_APP_ID === "string" && env.GITHUB_APP_ID.trim()
      ? env.GITHUB_APP_ID.trim()
      : undefined;
  const parsedSlug = parseGitHubAppSlug(env.GITHUB_APP_SLUG);
  if (parsedSlug.error) {
    throw new Error(parsedSlug.error);
  }
  if (parsedSlug.normalizedFromUrl && parsedSlug.slug) {
    console.warn(
      `[Config] Normalized GITHUB_APP_SLUG from a GitHub URL to bare slug "${parsedSlug.slug}". Update GITHUB_APP_SLUG to the bare slug value.`,
    );
  }
  const appSlug = parsedSlug.slug;
  const privateKey = normalizePrivateKeyPem(env.GITHUB_APP_PRIVATE_KEY);
  const webhookSecret =
    typeof env.GITHUB_WEBHOOK_SECRET === "string" && env.GITHUB_WEBHOOK_SECRET.trim()
      ? env.GITHUB_WEBHOOK_SECRET.trim()
      : undefined;

  const rawAiProvider =
    typeof env.AI_PROVIDER === "string" && env.AI_PROVIDER.trim()
      ? env.AI_PROVIDER.trim().toLowerCase()
      : undefined;
  let aiProvider: ConfiguredAiProvider | undefined;
  let inferredAiBaseUrl: string | undefined;
  if (rawAiProvider !== undefined) {
    if (rawAiProvider === "openai" || rawAiProvider === "anthropic" || rawAiProvider === "openai-compatible") {
      aiProvider = rawAiProvider;
    } else if (rawAiProvider === "openai_compatible") {
      aiProvider = "openai-compatible";
    } else if (rawAiProvider === "nvidia" || rawAiProvider === "nvidia-nim") {
      aiProvider = "openai-compatible";
      inferredAiBaseUrl = "https://integrate.api.nvidia.com/v1";
    } else {
      throw new Error(
        "AI_PROVIDER must be openai, anthropic, openai-compatible, or nvidia.",
      );
    }
  }

  const aiModel =
    typeof env.AI_MODEL === "string" && env.AI_MODEL.trim() ? env.AI_MODEL.trim() : undefined;
  const aiApiKey =
    typeof env.AI_API_KEY === "string" && env.AI_API_KEY.trim() ? env.AI_API_KEY.trim() : undefined;

  let aiApiBaseUrl: string | undefined = inferredAiBaseUrl;
  if (typeof env.AI_API_BASE_URL === "string" && env.AI_API_BASE_URL.trim()) {
    let parsed: URL;
    try {
      parsed = new URL(env.AI_API_BASE_URL.trim());
    } catch {
      throw new Error("AI_API_BASE_URL must be a valid HTTP or HTTPS URL.");
    }
    if (!["http:", "https:"].includes(parsed.protocol)) {
      throw new Error("AI_API_BASE_URL must use HTTP or HTTPS.");
    }
    aiApiBaseUrl = parsed.toString().replace(/\/$/, "");
  }

  const aiTimeoutMs = env.AI_TIMEOUT_MS ? Number(env.AI_TIMEOUT_MS) : 45_000;
  if (!Number.isInteger(aiTimeoutMs) || aiTimeoutMs < 5_000 || aiTimeoutMs > 300_000) {
    throw new Error("AI_TIMEOUT_MS must be an integer between 5000 and 300000.");
  }

  const priceInputPer1m = env.AI_PRICE_INPUT_PER_1M ? Number(env.AI_PRICE_INPUT_PER_1M) : 0;
  const priceOutputPer1m = env.AI_PRICE_OUTPUT_PER_1M ? Number(env.AI_PRICE_OUTPUT_PER_1M) : 0;
  if (!Number.isFinite(priceInputPer1m) || priceInputPer1m < 0) {
    throw new Error("AI_PRICE_INPUT_PER_1M must be a non-negative number.");
  }
  if (!Number.isFinite(priceOutputPer1m) || priceOutputPer1m < 0) {
    throw new Error("AI_PRICE_OUTPUT_PER_1M must be a non-negative number.");
  }

  const maxContextFiles = env.AI_MAX_CONTEXT_FILES ? Number(env.AI_MAX_CONTEXT_FILES) : 24;
  if (!Number.isInteger(maxContextFiles) || maxContextFiles < 5 || maxContextFiles > 80) {
    throw new Error("AI_MAX_CONTEXT_FILES must be an integer between 5 and 80.");
  }

  const maxContextBytes = env.AI_MAX_CONTEXT_BYTES ? Number(env.AI_MAX_CONTEXT_BYTES) : 96_000;
  if (!Number.isInteger(maxContextBytes) || maxContextBytes < 8192 || maxContextBytes > 262_144) {
    throw new Error("AI_MAX_CONTEXT_BYTES must be an integer between 8192 and 262144.");
  }

  const sandboxEnabled = String(env.SANDBOX_ENABLED ?? "true").trim().toLowerCase() !== "false";
  const sandboxDockerImage =
    typeof env.SANDBOX_DOCKER_IMAGE === "string" && env.SANDBOX_DOCKER_IMAGE.trim()
      ? env.SANDBOX_DOCKER_IMAGE.trim()
      : "node:24-alpine";

  const workerUrlRaw =
    typeof env.WORKER_URL === "string" && env.WORKER_URL.trim()
      ? readOrigin(env.WORKER_URL)
      : "http://127.0.0.1:4100";

  let terminalPublicWsUrl = "ws://localhost:4100/terminal";
  if (typeof env.WORKER_TERMINAL_PUBLIC_URL === "string" && env.WORKER_TERMINAL_PUBLIC_URL.trim()) {
    let parsedWs: URL;
    try {
      parsedWs = new URL(env.WORKER_TERMINAL_PUBLIC_URL.trim());
    } catch {
      throw new Error("WORKER_TERMINAL_PUBLIC_URL must be a valid ws:// or wss:// URL.");
    }
    if (!["ws:", "wss:"].includes(parsedWs.protocol)) {
      throw new Error("WORKER_TERMINAL_PUBLIC_URL must use ws: or wss: protocol.");
    }
    terminalPublicWsUrl = parsedWs.toString().replace(/\/$/, "");
  }

  const workspaceTtlHours = env.WORKSPACE_TTL_HOURS ? Number(env.WORKSPACE_TTL_HOURS) : 24;
  if (!Number.isInteger(workspaceTtlHours) || workspaceTtlHours < 1 || workspaceTtlHours > 720) {
    throw new Error("WORKSPACE_TTL_HOURS must be an integer between 1 and 720.");
  }

  const optionalGitHubValue = (name: string) =>
    typeof env[name] === "string" ? env[name].trim() || undefined : undefined;

  return {
    http: { port, origins },
    DATABASE_URL: typeof env.DATABASE_URL === "string" ? env.DATABASE_URL : undefined,
    INTERNAL_AUTH_SECRET:
      typeof env.INTERNAL_AUTH_SECRET === "string" ? env.INTERNAL_AUTH_SECRET : undefined,
    github: {
      appId,
      appSlug,
      privateKey,
      webhookSecret,
      clientId: optionalGitHubValue("GITHUB_APP_CLIENT_ID"),
      clientSecret: optionalGitHubValue("GITHUB_APP_CLIENT_SECRET"),
      callbackUrl: optionalGitHubValue("GITHUB_APP_CALLBACK_URL"),
      tokenEncryptionKey: optionalGitHubValue("GITHUB_TOKEN_ENCRYPTION_KEY"),
      apiBaseUrl: apiBaseRaw,
    },
    ai: {
      provider: aiProvider,
      model: aiModel,
      apiKey: aiApiKey,
      apiBaseUrl: aiApiBaseUrl,
      timeoutMs: aiTimeoutMs,
      priceInputPer1m,
      priceOutputPer1m,
      maxContextFiles,
      maxContextBytes,
      sandboxEnabled,
      sandboxDockerImage,
    },
    worker: {
      baseUrl: workerUrlRaw,
      terminalPublicWsUrl,
      requestTimeoutMs: 30_000,
      workspaceTtlHours,
      workspaceMaxPerProject: 10,
    },
  };
}
