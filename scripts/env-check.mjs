#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash, createPrivateKey } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { parseEnv } from "node:util";

const PLACEHOLDER_PATTERNS = [
  /generate-with/i,
  /must-match/i,
  /USER:PASSWORD/i,
  /ep-example/i,
  /replace-?me/i,
  /changeme/i,
  /example-secret/i,
];

function parseEnvFile(relPath) {
  const full = path.resolve(relPath);
  if (!fs.existsSync(full)) return { exists: false, map: new Map() };
  return { exists: true, map: new Map(Object.entries(parseEnv(fs.readFileSync(full, "utf8")))) };
}

function fingerprint(value) {
  return createHash("sha256").update(value, "utf8").digest("hex").slice(0, 8);
}

function isPlaceholder(value) {
  return PLACEHOLDER_PATTERNS.some((rx) => rx.test(value));
}

function isValidPostgresUrl(value) {
  try {
    const u = new URL(value);
    return (
      (u.protocol === "postgres:" || u.protocol === "postgresql:") &&
      Boolean(u.hostname) &&
      !isPlaceholder(value)
    );
  } catch {
    return false;
  }
}

function checkPostgresSslSetting(value, label, warnings) {
  try {
    const u = new URL(value);
    const host = u.hostname.toLowerCase();
    const isLocal = host === "localhost" || host === "127.0.0.1" || host === "::1";
    const sslmode = (u.searchParams.get("sslmode") || "").toLowerCase();
    const compat = (u.searchParams.get("uselibpqcompat") || "").toLowerCase() === "true";
    if (!isLocal && !compat && ["prefer", "require", "verify-ca"].includes(sslmode)) {
      warnings.push(
        `${label}: sslmode=${sslmode} triggers pg-connection-string deprecation warnings; use sslmode=verify-full for Neon connections.`,
      );
    }
  } catch {
    // URL errors handled separately
  }
}

const GITHUB_APP_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

function validateGitHubAppSlug(raw) {
  const cleaned = String(raw || "").trim().replace(/^(['"])(.*)\1$/, "$2").trim();
  if (!cleaned) return {};
  if (cleaned.includes("=")) {
    return {
      error:
        'GITHUB_APP_SLUG must be only the bare app slug (e.g. "devcollab-scorpion950"), not a "KEY=..." assignment.',
    };
  }
  const lower = cleaned.toLowerCase();
  if (GITHUB_APP_SLUG_RE.test(lower)) {
    return { slug: lower, normalizedFromUrl: false };
  }
  if (/^https?:\/\//i.test(cleaned)) {
    try {
      const parsedUrl = new URL(cleaned);
      const host = parsedUrl.hostname.toLowerCase();
      if (parsedUrl.protocol !== "https:" || (host !== "github.com" && host !== "www.github.com")) {
        return {
          error:
            "GITHUB_APP_SLUG URL must be https://github.com/apps/<slug> or https://github.com/settings/apps/<slug>.",
        };
      }
      if (parsedUrl.port || parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash) {
        return { error: "GITHUB_APP_SLUG URL cannot contain query parameters, hashes, ports, or credentials." };
      }
      const pathname = parsedUrl.pathname.replace(/\/+$/, "");
      const m =
        /^\/apps\/([^/]+)$/.exec(pathname) ||
        /^\/apps\/([^/]+)\/installations\/new$/.exec(pathname) ||
        /^\/settings\/apps\/([^/]+)$/.exec(pathname);
      if (m?.[1] && GITHUB_APP_SLUG_RE.test(m[1].toLowerCase())) {
        return { slug: m[1].toLowerCase(), normalizedFromUrl: true };
      }
    } catch {
      return { error: "GITHUB_APP_SLUG is not a valid URL or GitHub App slug." };
    }
  }
  return {
    error:
      'Invalid GITHUB_APP_SLUG format. Set only the bare slug (e.g. "devcollab-scorpion950") or a supported https://github.com/apps/<slug> URL.',
  };
}

function isValidHttpUrl(value) {
  try {
    const u = new URL(value);
    return (u.protocol === "http:" || u.protocol === "https:") && Boolean(u.hostname);
  } catch {
    return false;
  }
}

function isValidWsUrl(value) {
  try {
    const u = new URL(value);
    return (u.protocol === "ws:" || u.protocol === "wss:") && Boolean(u.hostname);
  } catch {
    return false;
  }
}

function checkDockerAvailable() {
  try {
    execFileSync("docker", ["info", "--format", "{{.ServerVersion}}"], {
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2500,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

const dbEnv = parseEnvFile("packages/database/.env");
const webEnv = parseEnvFile("apps/web/.env.local");
const apiEnv = parseEnvFile("apps/api/.env");
const workerEnv = parseEnvFile("apps/worker/.env");

const errors = [];
const warnings = [];

for (const [label, parsed] of [
  ["packages/database/.env", dbEnv],
  ["apps/web/.env.local", webEnv],
  ["apps/api/.env", apiEnv],
  ["apps/worker/.env", workerEnv],
]) {
  if (!parsed.exists) {
    errors.push(`Missing environment file: ${label}`);
  }
}

// Required schema & DB validation
if (dbEnv.exists) {
  if (!isValidPostgresUrl(dbEnv.map.get("DIRECT_URL") || "")) {
    errors.push("packages/database/.env: DIRECT_URL missing or invalid PostgreSQL URL.");
  }
  if (!isValidPostgresUrl(dbEnv.map.get("DATABASE_URL") || "")) {
    errors.push("packages/database/.env: DATABASE_URL missing or invalid PostgreSQL URL.");
  }
}

// Web frontend validation
if (webEnv.exists) {
  if (!isValidPostgresUrl(webEnv.map.get("DATABASE_URL") || "")) {
    errors.push("apps/web/.env.local: DATABASE_URL missing or invalid PostgreSQL URL.");
  }
  if (!isValidHttpUrl(webEnv.map.get("AUTH_URL") || "")) {
    errors.push("apps/web/.env.local: AUTH_URL must be an HTTP/HTTPS URL.");
  }
  const authSecret = webEnv.map.get("AUTH_SECRET") || "";
  if (authSecret.length < 32 || isPlaceholder(authSecret)) {
    errors.push("apps/web/.env.local: AUTH_SECRET must be at least 32 non-placeholder characters.");
  }
  const webInternal = webEnv.map.get("INTERNAL_AUTH_SECRET") || "";
  if (webInternal.length < 32 || isPlaceholder(webInternal)) {
    errors.push("apps/web/.env.local: INTERNAL_AUTH_SECRET must be at least 32 non-placeholder characters.");
  }
  if (!isValidHttpUrl(webEnv.map.get("API_BASE_URL") || "")) {
    errors.push("apps/web/.env.local: API_BASE_URL must be an HTTP/HTTPS URL.");
  }
  for (const k of webEnv.map.keys()) {
    if (k.startsWith("NEXT_PUBLIC_") && /SECRET|KEY|TOKEN|PASSWORD|DATABASE/i.test(k)) {
      errors.push(`apps/web/.env.local: Forbidden public exposure variable name "${k}".`);
    }
  }
}

// API validation
if (apiEnv.exists) {
  if (!isValidPostgresUrl(apiEnv.map.get("DATABASE_URL") || "")) {
    errors.push("apps/api/.env: DATABASE_URL missing or invalid PostgreSQL URL.");
  }
  const apiInternal = apiEnv.map.get("INTERNAL_AUTH_SECRET") || "";
  if (apiInternal.length < 32 || isPlaceholder(apiInternal)) {
    errors.push("apps/api/.env: INTERNAL_AUTH_SECRET must be at least 32 non-placeholder characters.");
  }
  const apiPort = Number(apiEnv.map.get("PORT") || "4000");
  if (!Number.isInteger(apiPort) || apiPort < 1 || apiPort > 65535) {
    errors.push("apps/api/.env: PORT must be a valid TCP port.");
  }
  if (!isValidHttpUrl(apiEnv.map.get("WORKER_URL") || "")) {
    errors.push("apps/api/.env: WORKER_URL must be an HTTP/HTTPS URL.");
  }
  if (!isValidWsUrl(apiEnv.map.get("WORKER_TERMINAL_PUBLIC_URL") || "")) {
    errors.push("apps/api/.env: WORKER_TERMINAL_PUBLIC_URL must be a ws:// or wss:// URL.");
  }
}

// Worker validation
if (workerEnv.exists) {
  if (!isValidPostgresUrl(workerEnv.map.get("DATABASE_URL") || "")) {
    errors.push("apps/worker/.env: DATABASE_URL missing or invalid PostgreSQL URL.");
  }
  const workerInternal = workerEnv.map.get("INTERNAL_AUTH_SECRET") || "";
  if (workerInternal.length < 32 || isPlaceholder(workerInternal)) {
    errors.push("apps/worker/.env: INTERNAL_AUTH_SECRET must be at least 32 non-placeholder characters.");
  }
  const workerPort = Number(workerEnv.map.get("WORKER_PORT") || "4100");
  if (!Number.isInteger(workerPort) || workerPort < 1 || workerPort > 65535) {
    errors.push("apps/worker/.env: WORKER_PORT must be a valid TCP port.");
  }
  const storageDir = workerEnv.map.get("WORKSPACE_STORAGE_DIR") || "";
  if (storageDir) {
    const resolved = path.resolve(storageDir);
    if (resolved === path.parse(resolved).root || resolved === process.env.HOME || resolved === process.env.USERPROFILE) {
      errors.push("apps/worker/.env: WORKSPACE_STORAGE_DIR cannot target filesystem or user home root.");
    }
  }
}

// Cross-service consistency checks (strictly fingerprint-based; never print secret values)
const dbFps = [dbEnv, webEnv, apiEnv, workerEnv]
  .filter((x) => x.exists && x.map.get("DATABASE_URL"))
  .map((x) => fingerprint(x.map.get("DATABASE_URL")));
if (new Set(dbFps).size > 1) {
  errors.push("DATABASE_URL does not match across database, web, api, and worker env files.");
}

const secFps = [webEnv, apiEnv, workerEnv]
  .filter((x) => x.exists && x.map.get("INTERNAL_AUTH_SECRET"))
  .map((x) => fingerprint(x.map.get("INTERNAL_AUTH_SECRET")));
if (new Set(secFps).size > 1) {
  errors.push("INTERNAL_AUTH_SECRET does not match across web, api, and worker env files.");
}

if (webEnv.exists && apiEnv.exists && workerEnv.exists) {
  try {
    const webPort = new URL(webEnv.map.get("AUTH_URL")).port || "80";
    const apiPort = String(Number(apiEnv.map.get("PORT") || "4000"));
    const workerPort = String(Number(workerEnv.map.get("WORKER_PORT") || "4100"));
    if (new Set([webPort, apiPort, workerPort]).size < 3) {
      errors.push(`Port conflict detected across services (web=${webPort}, api=${apiPort}, worker=${workerPort}).`);
    }
    const apiBasePort = new URL(webEnv.map.get("API_BASE_URL")).port || "80";
    if (apiBasePort !== apiPort) {
      errors.push(`API_BASE_URL port (${apiBasePort}) differs from apps/api PORT (${apiPort}).`);
    }
    const workerUrlPort = new URL(apiEnv.map.get("WORKER_URL")).port || "80";
    if (workerUrlPort !== workerPort) {
      errors.push(`apps/api WORKER_URL port (${workerUrlPort}) differs from apps/worker WORKER_PORT (${workerPort}).`);
    }
    const authOrigin = new URL(webEnv.map.get("AUTH_URL")).origin;
    const apiCors = (apiEnv.map.get("CORS_ORIGINS") || "").split(",").map((s) => s.trim());
    if (!apiCors.includes(authOrigin)) {
      warnings.push(`apps/api CORS_ORIGINS does not include web AUTH_URL origin (${authOrigin}).`);
    }
  } catch {
    // URL parsing errors already recorded above
  }
}

// Optional integrations & sandbox status
const googleConfigured = Boolean(webEnv.map.get("AUTH_GOOGLE_ID") && webEnv.map.get("AUTH_GOOGLE_SECRET"));
const githubOauthConfigured = Boolean(webEnv.map.get("AUTH_GITHUB_ID") && webEnv.map.get("AUTH_GITHUB_SECRET"));

const apiSetting = (name) => (process.env[name] ?? apiEnv.map.get(name) ?? "").trim();
const ghId = apiSetting("GITHUB_APP_ID");
const ghSlugRaw = apiSetting("GITHUB_APP_SLUG");
const ghSlugParsed = validateGitHubAppSlug(ghSlugRaw);
if (ghSlugParsed.error) {
  errors.push(`apps/api/.env: ${ghSlugParsed.error}`);
} else if (ghSlugParsed.normalizedFromUrl && ghSlugParsed.slug) {
  warnings.push(
    `apps/api/.env: GITHUB_APP_SLUG contains a full GitHub URL; update it to the bare slug "${ghSlugParsed.slug}".`,
  );
}
const ghSlug = ghSlugParsed.slug || "";
const ghPemRaw = apiSetting("GITHUB_APP_PRIVATE_KEY").replace(/\\n/g, "\n").trim();
const ghClientId = apiSetting("GITHUB_APP_CLIENT_ID");
const ghClientSecret = apiSetting("GITHUB_APP_CLIENT_SECRET");
const ghCallbackUrl = apiSetting("GITHUB_APP_CALLBACK_URL");
const ghTokenEncKey = apiSetting("GITHUB_TOKEN_ENCRYPTION_KEY");
let ghAppStatus = "not configured (optional manual external setup)";
if (ghId || ghSlugRaw || ghPemRaw || ghClientId || ghClientSecret || ghCallbackUrl || ghTokenEncKey) {
  let pemValid = false;
  if (ghPemRaw) {
    try {
      createPrivateKey(ghPemRaw);
      pemValid = true;
    } catch {
      pemValid = false;
    }
  }
  const missingOauth = [];
  if (!ghClientId) missingOauth.push("GITHUB_APP_CLIENT_ID");
  if (!ghClientSecret) missingOauth.push("GITHUB_APP_CLIENT_SECRET");
  const callback = ghCallbackUrl ? URL.parse(ghCallbackUrl) : null;
  const localHttp = callback?.protocol === "http:" && process.env.NODE_ENV !== "production" &&
    ["localhost", "127.0.0.1"].includes(callback.hostname);
  if (!callback || (callback.protocol !== "https:" && !localHttp) ||
    callback.username || callback.password || callback.search || callback.hash ||
    callback.pathname !== "/api/workspace/integrations/github/callback") {
    missingOauth.push("GITHUB_APP_CALLBACK_URL");
  }
  if (!/^[a-f0-9]{64}$/i.test(ghTokenEncKey)) {
    missingOauth.push("GITHUB_TOKEN_ENCRYPTION_KEY");
  }
  const appReady = /^\d+$/.test(ghId) && ghSlug && !ghSlugParsed.error && pemValid;
  if (missingOauth.length) {
    warnings.push(`apps/api/.env: Missing or invalid GitHub authorization settings: ${missingOauth.join(", ")}.`);
  }
  if (appReady && missingOauth.length === 0) {
    ghAppStatus = "configured";
  } else if (appReady) {
    ghAppStatus = "app keys valid; missing OAuth/encryption vars";
  } else {
    warnings.push("GitHub App configuration is incomplete or invalid (check ID, slug, or private key PEM).");
    ghAppStatus = "partially configured (invalid/missing fields)";
  }
}

checkPostgresSslSetting(dbEnv.map.get("DIRECT_URL") || "", "packages/database/.env DIRECT_URL", warnings);
checkPostgresSslSetting(dbEnv.map.get("DATABASE_URL") || "", "packages/database/.env DATABASE_URL", warnings);
checkPostgresSslSetting(webEnv.map.get("DATABASE_URL") || "", "apps/web/.env.local DATABASE_URL", warnings);
checkPostgresSslSetting(apiEnv.map.get("DATABASE_URL") || "", "apps/api/.env DATABASE_URL", warnings);
checkPostgresSslSetting(workerEnv.map.get("DATABASE_URL") || "", "apps/worker/.env DATABASE_URL", warnings);

const aiProv = apiEnv.map.get("AI_PROVIDER") || "";
const aiModel = apiEnv.map.get("AI_MODEL") || "";
const aiKey = apiEnv.map.get("AI_API_KEY") || "";
for (const key of ["AI_PROVIDER", "AI_MODEL", "AI_API_KEY"]) {
  if (workerEnv.exists && workerEnv.map.has(key) && workerEnv.map.get(key) === "" && apiEnv.map.get(key)) {
    warnings.push(
      `apps/worker/.env defines an empty ${key}= override that blanks out apps/api/.env's value when running worker locally.`,
    );
  }
}
let aiStatus = "not configured (optional manual external setup)";
const SUPPORTED_AI_PROVIDERS = new Set(["openai", "anthropic", "openai-compatible", "openai_compatible", "nvidia", "nvidia-nim"]);
if (aiProv || aiModel || aiKey) {
  if (aiProv && !SUPPORTED_AI_PROVIDERS.has(aiProv.trim().toLowerCase())) {
    errors.push(`AI_PROVIDER="${aiProv}" is unsupported. Use openai, anthropic, openai-compatible, or nvidia.`);
  }
  if (aiProv && aiModel && aiKey) {
    aiStatus = `configured (${aiProv})`;
  } else {
    warnings.push("AI provider configuration is partial; AI_PROVIDER, AI_MODEL, and AI_API_KEY are all required.");
    aiStatus = "partially configured";
  }
}

const dockerReady = checkDockerAvailable();
const sandboxEnabled =
  String(workerEnv.map.get("SANDBOX_ENABLED") || apiEnv.map.get("SANDBOX_ENABLED") || "false")
    .trim()
    .toLowerCase() !== "false";
const terminalEnabled =
  String(workerEnv.map.get("WORKSPACE_TERMINAL_ENABLED") || "false")
    .trim()
    .toLowerCase() !== "false";

if (!dockerReady && (sandboxEnabled || terminalEnabled)) {
  warnings.push(
    "Docker runtime was not detected locally, while SANDBOX_ENABLED or WORKSPACE_TERMINAL_ENABLED is true. Set both to false until Docker is available (host execution remains disabled).",
  );
}

console.log("=== DevCollab Redacted Environment Check ===");
console.log(`Neon PostgreSQL:          ${dbEnv.exists && errors.filter((e) => e.includes("DATABASE_URL") || e.includes("DIRECT_URL")).length === 0 ? "configured" : "needs attention"}`);
console.log(`Auth.js & Internal JWT:   ${errors.filter((e) => e.includes("SECRET")).length === 0 ? "configured (consistent across web/api/worker)" : "needs attention"}`);
console.log(`Google OAuth Login:       ${googleConfigured ? "configured" : "not configured (optional)"}`);
console.log(`GitHub OAuth Login:       ${githubOauthConfigured ? "configured" : "not configured (optional)"}`);
console.log(`GitHub App Integration:   ${ghAppStatus}`);
console.log(`AI Provider Integration:  ${aiStatus}`);
console.log(
  `Docker / Sandbox / Term:  docker=${dockerReady ? "available" : "unavailable"}, SANDBOX_ENABLED=${sandboxEnabled}, WORKSPACE_TERMINAL_ENABLED=${terminalEnabled}`,
);

if (warnings.length > 0) {
  console.log("\nWarnings:");
  for (const w of warnings) console.log(`  - ${w}`);
}

if (errors.length > 0) {
  console.error("\nErrors:");
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

console.log("\nEnvironment configuration check passed with zero leaked secrets.");
