/**
 * Build once with pnpm build. Set E2E_DATABASE_URL to a dedicated, migrated
 * test database (its name must include "e2e" or "test" as a separate word).
 * The worker polls this database for jobs. Never point it at a shared database.
 *
 * node scripts/run-e2e.mjs                     # production, then development
 * node scripts/run-e2e.mjs prod brick7         # just the failing suite
 * node scripts/run-e2e.mjs dev navigation      # Next dev with cold compilation
 */
import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const root = path.resolve(import.meta.dirname, "..");
const { SignJWT } = createRequire(path.join(root, "apps/web/package.json"))("jose");
const bricks = Array.from({ length: 7 }, (_, i) => `brick${i + 3}`);
const navigation = "navigation-welcome-regression.test.mjs";
const suites = new Map([
  ...bricks.map((name) => [name, `${name}-e2e.test.mjs`]),
  ["navigation", navigation],
  ["dev-auth", "dev-auth.test.mjs"],
]);

function suiteSelection(args) {
  const mode = ["prod", "dev", "all"].includes(args[0]) ? args.shift() : args.length ? "prod" : "all";
  const files = args.map((name) => {
    const file = suites.get(name) ?? [...suites.values()].find((f) => f === name);
    if (!file) throw new Error(`Unknown suite "${name}". Choose ${[...suites.keys()].join(", ")}.`);
    return file;
  });
  return (mode === "all" ? ["prod", "dev"] : [mode]).map((mode) => ({
    mode,
    files: files.length ? files : mode === "prod" ? [...suites.values()] : [navigation, suites.get("dev-auth")],
  }));
}

function testDatabase() {
  const raw = process.env.E2E_DATABASE_URL;
  if (!raw) throw new Error("Set E2E_DATABASE_URL to a dedicated test database with the DevCollab migrations applied.");
  const url = new URL(raw);
  if (!["postgresql:", "postgres:"].includes(url.protocol) || !/(^|[_-])(test|e2e)([_-]|$)/i.test(url.pathname.slice(1))) {
    throw new Error("Expected a PostgreSQL test database named, for example, devcollab_e2e.");
  }
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname.toLowerCase())) {
    throw new Error("E2E_DATABASE_URL must point to a local PostgreSQL server; remote databases are not allowed.");
  }
  return raw;
}

async function checkPort(port) {
  await new Promise((resolve, reject) => {
    // A successful bind can overlap an existing wildcard listener on Windows.
    const socket = connect({ port, host: "127.0.0.1" });
    socket.once("connect", () => {
      socket.destroy();
      reject(new Error(`Port ${port} unavailable (already listening).`));
    });
    socket.once("error", (error) => {
      if (error.code === "ECONNREFUSED") resolve();
      else reject(error);
    });
  });
}

async function waitPortReleased(port) {
  const end = Date.now() + 10_000;
  while (Date.now() < end) {
    try {
      await checkPort(port);
      return;
    } catch (error) {
      if (!error.message.startsWith(`Port ${port} unavailable`)) throw error;
      await delay(100);
    }
  }
  throw new Error(`Port ${port} remained occupied after E2E child-process cleanup.`);
}

const children = new Set();
function launch(name, app, args, env, log) {
  const child = spawn(process.execPath, args, {
    cwd: path.join(root, "apps", app), env, windowsHide: true,
    detached: process.platform !== "win32",
    stdio: log ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  children.add(child);
  if (log) {
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream }).on("line", (line) => log(`[${name}] ${line}`));
    }
  }
  const done = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${name} exited (${signal ?? code}).`));
    });
  }).finally(() => children.delete(child));
  done.catch(() => {}); // Process exits are raced against readiness and test completion.
  return done;
}

function stopChildren() {
  const errors = [];
  for (const child of [...children].reverse()) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue;
    try {
      if (process.platform === "win32") {
        execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      } else process.kill(-child.pid, "SIGKILL");
    } catch (error) {
      if (error.code === "ESRCH") continue;
      child.kill();
      errors.push(error.message);
    }
  }
  if (errors.length) throw new Error(`Could not stop an entire test process tree: ${errors.join(", ")}`);
}

async function waitReady(url, abort) {
  const end = Date.now() + 90_000;
  let reason;
  while (Date.now() < end) {
    abort.throwIfAborted();
    try {
      const timeout = AbortSignal.timeout(Math.max(1, end - Date.now()));
      const res = await fetch(url, { redirect: "error", signal: AbortSignal.any([abort, timeout]) });
      await res.arrayBuffer();
      if (res.status === 200) return;
      reason = `HTTP ${res.status}`;
    } catch (error) {
      reason = error.cause?.code ?? error.message;
    }
    await delay(250, undefined, { signal: abort });
  }
  throw new Error(`Timed out waiting for ${url} (${reason}).`);
}

async function verifyWorker(env) {
  const assertion = await new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("devcollab-web").setAudience("devcollab-api-service")
    .setIssuedAt().setExpirationTime("30s")
    .sign(new TextEncoder().encode(env.INTERNAL_AUTH_SECRET));
  const response = await fetch(`${env.API_BASE_URL}/health/status`, {
    headers: { Authorization: `Bearer ${assertion}` },
    redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`API diagnostics returned HTTP ${response.status}.`);
  if (!(await response.json()).workerReachable) {
    throw new Error(`The API cannot reach the Worker at ${env.WORKER_URL}.`);
  }
}

async function runMode({ mode, files }, database) {
  const prod = mode === "prod";
  const webPort = prod ? 3011 : 3012;
  const apiPort = prod ? 4011 : 4012;
  const workerPort = prod ? 4111 : 4112;
  const web = `http://127.0.0.1:${webPort}`;
  const api = `http://127.0.0.1:${apiPort}/api`;
  const worker = `http://127.0.0.1:${workerPort}`;
  await Promise.all([webPort, apiPort, workerPort].map(checkPort));
  const storage = await mkdtemp(path.join(tmpdir(), "devcollab-e2e-"));
  const env = {
    ...process.env,
    NODE_ENV: prod ? "production" : "development",
    DATABASE_URL: database, DIRECT_URL: database,
    INTERNAL_AUTH_SECRET: randomBytes(32).toString("hex"), AUTH_SECRET: randomBytes(32).toString("hex"),
    AUTH_URL: web, API_BASE_URL: api, CORS_ORIGINS: web,
    WORKER_URL: worker, WORKER_PORT: String(workerPort), WORKER_BIND_HOST: "127.0.0.1",
    WORKER_TERMINAL_PUBLIC_URL: `ws://127.0.0.1:${workerPort}/terminal`,
    WORKSPACE_STORAGE_DIR: storage, WORKSPACE_SNAPSHOT_DIR: path.join(storage, "snapshots"),
    WORKSPACE_TERMINAL_ENABLED: "false", SANDBOX_ENABLED: "true",
    AI_API_KEY: "", GITHUB_APP_ID: "", GITHUB_APP_SLUG: "", GITHUB_APP_PRIVATE_KEY: "", GITHUB_WEBHOOK_SECRET: "",
    GITHUB_APP_CLIENT_ID: "", GITHUB_APP_CLIENT_SECRET: "", GITHUB_APP_CALLBACK_URL: "", GITHUB_TOKEN_ENCRYPTION_KEY: "",
    AUTH_GOOGLE_ID: "", AUTH_GITHUB_ID: "",
    E2E_WEB_URL: web, E2E_API_URL: api, E2E_WORKER_URL: worker,
  };
  const tail = [];
  let streamError;
  const log = (line) => {
    tail.push(line);
    if (tail.length > 45) tail.shift();
    if (/410358548|destination stream errored/i.test(line)) streamError = line;
  };
  const servers = [];
  const abort = new AbortController();
  const interrupted = Promise.withResolvers();
  const cancel = () => interrupted.reject(new Error("E2E run interrupted."));
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  function start(app, args, port) {
    servers.push(launch(app, app, args, { ...env, PORT: String(port) }, log)
      .then(() => { throw new Error(`${app} stopped unexpectedly.`); }));
  }
  const monitor = (work) => Promise.race([work, interrupted.promise, ...servers]);
  try {
    console.log(`[${mode}] Web ${web}, API ${api}, Worker ${worker}`);
    start("api", ["dist/main.js"], apiPort);
    const webArgs = prod ? ["start", "--keepAliveTimeout", "65000"] : ["dev"];
    start("web", ["node_modules/next/dist/bin/next", ...webArgs, "-H", "127.0.0.1", "-p", String(webPort)], webPort);
    await monitor(Promise.all([web + "/", api + "/health/ready"].map((url) => waitReady(url, abort.signal))));

    // Brick 6 drives queued jobs itself. Run it before starting a consumer.
    const ordered = [...files].sort((a, b) => Number(b === suites.get("brick6")) - Number(a === suites.get("brick6")));
    let workerStarted = false;
    for (const file of ordered) {
      if (!workerStarted && [suites.get("brick7"), suites.get("brick8")].includes(file)) {
        start("worker", ["dist/main.js"], workerPort);
        await monitor(waitReady(worker + "/health", abort.signal));
        await monitor(verifyWorker(env));
        workerStarted = true;
      }
      console.log(`[${mode}] ${file}`);
      await monitor(launch(file, "web", ["--test", "--test-timeout=240000", `test/${file}`], env));
      if (streamError) throw new Error(streamError);
    }
  } catch (error) {
    console.error(tail.join("\n"));
    throw error;
  } finally {
    abort.abort();
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
    try {
      stopChildren();
    } finally {
      try {
        await Promise.allSettled(servers);
        await Promise.all([webPort, apiPort, workerPort].map(waitPortReleased));
      } finally {
        await rm(storage, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
      }
    }
  }
}

try {
  const selection = suiteSelection(process.argv.slice(2));
  const database = testDatabase();
  for (const group of selection) await runMode(group, database);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
