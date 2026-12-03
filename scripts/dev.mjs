#!/usr/bin/env node
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const IS_WIN = process.platform === "win32";
const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function parseEnvKeys(filePath) {
  const map = new Map();
  if (!fs.existsSync(filePath)) return map;
  for (const rawLine of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    map.set(key, val);
  }
  return map;
}

export function resolveServiceTargets(rootDir = ROOT_DIR) {
  const webEnv = parseEnvKeys(path.join(rootDir, "apps", "web", ".env.local"));
  const apiEnv = parseEnvKeys(path.join(rootDir, "apps", "api", ".env"));
  const workerEnv = parseEnvKeys(path.join(rootDir, "apps", "worker", ".env"));

  let webPort = 3000;
  const authUrl = webEnv.get("AUTH_URL");
  if (authUrl) {
    try {
      const u = new URL(authUrl);
      webPort = Number(u.port || (u.protocol === "https:" ? 443 : 80));
    } catch {
      webPort = 3000;
    }
  }

  const apiPort = Number(apiEnv.get("PORT") || 4000);
  const workerPort = Number(workerEnv.get("WORKER_PORT") || 4100);
  const workerHost = workerEnv.get("WORKER_BIND_HOST") || "127.0.0.1";

  return [
    { name: "web", filter: "@devcollab/web", script: "dev", port: webPort, host: "127.0.0.1" },
    { name: "api", filter: "@devcollab/api", script: "dev", port: apiPort, host: "127.0.0.1" },
    {
      name: "worker",
      filter: "@devcollab/worker",
      script: "dev",
      port: workerPort,
      host: workerHost,
    },
  ];
}

function canConnectPort(port, host) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host });
    let settled = false;
    const finish = (busy) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(busy);
    };
    socket.setTimeout(500);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

function canBindPort(port, host) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", (err) => {
      resolve(err?.code !== "EADDRINUSE" && err?.code !== "EACCES" ? false : true);
    });
    probe.once("listening", () => {
      probe.close(() => resolve(false));
    });
    probe.listen(port, host);
  });
}

export async function isPortInUse(port, host = "127.0.0.1") {
  if (await canConnectPort(port, host)) return true;
  if (host === "127.0.0.1" && (await canConnectPort(port, "::1"))) return true;
  return canBindPort(port, host);
}

function runNodeScriptSync(cwd, args, label) {
  const res = spawnSync(process.execPath, args, {
    cwd,
    env: process.env,
    stdio: "inherit",
  });
  if (res.status !== 0) {
    throw new Error(`${label} exited with code ${res.status ?? 1}`);
  }
}

function runPnpmStep(args) {
  return new Promise((resolve, reject) => {
    const child = IS_WIN
      ? spawn("cmd.exe", ["/d", "/s", "/c", "pnpm", ...args], {
          cwd: ROOT_DIR,
          stdio: "inherit",
          windowsHide: true,
        })
      : spawn("pnpm", args, {
          cwd: ROOT_DIR,
          stdio: "inherit",
        });

    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`pnpm ${args.join(" ")} exited with code ${code ?? "null"}`));
    });
  });
}

function attachPrefixedOutput(stream, label, writeFn) {
  if (!stream) return;
  let buffer = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (line.length > 0) writeFn(`[${label}] ${line}\n`);
    }
  });
  stream.on("end", () => {
    if (buffer.length > 0) {
      writeFn(`[${label}] ${buffer}\n`);
      buffer = "";
    }
  });
}

export function terminateChildTreeSync(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null || !child.pid) {
    return;
  }

  if (IS_WIN) {
    try {
      execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // already exited
      }
    }
    return;
  }

  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      return;
    }
  }
}

function resolveServiceLaunchSpec(name) {
  if (name === "web") {
    const webDir = path.join(ROOT_DIR, "apps", "web");
    const webReq = createRequire(path.join(webDir, "package.json"));
    const nextBin = webReq.resolve("next/dist/bin/next");
    return {
      cwd: webDir,
      args: [nextBin, "dev"],
    };
  }
  if (name === "api") {
    const apiDir = path.join(ROOT_DIR, "apps", "api");
    const apiReq = createRequire(path.join(apiDir, "package.json"));
    const nestBin = apiReq.resolve("@nestjs/cli/bin/nest.js");
    return {
      cwd: apiDir,
      args: [nestBin, "start", "--watch"],
    };
  }
  const workerDir = path.join(ROOT_DIR, "apps", "worker");
  return {
    cwd: workerDir,
    args: ["--env-file-if-exists=../api/.env", "--env-file-if-exists=.env", "dist/main.js"],
  };
}

async function main() {
  const skipBuild = process.argv.includes("--skip-build");
  const targets = resolveServiceTargets(ROOT_DIR);

  const conflicts = [];
  for (const svc of targets) {
    const busy = await isPortInUse(svc.port, svc.host);
    if (busy) conflicts.push(svc);
  }
  if (conflicts.length > 0) {
    console.error("[dev] Cannot start DevCollab dev stack because required ports are already in use:");
    for (const c of conflicts) {
      console.error(`  - ${c.name} (${c.host}:${c.port})`);
    }
    console.error(
      "[dev] Stop any lingering Node dev processes holding those ports (e.g. avoid running duplicate `pnpm dev:worker`) and re-run `pnpm dev`.",
    );
    process.exit(1);
  }

  if (!skipBuild) {
    console.log("[dev] Ensuring shared workspace packages are built (@devcollab/database, @devcollab/ai-core)...");
    runNodeScriptSync(
      path.join(ROOT_DIR, "packages", "database"),
      ["scripts/build.mjs"],
      "@devcollab/database build",
    );
    await runPnpmStep(["--filter", "@devcollab/ai-core", "build"]);

    // Prepare Monaco static assets & worker TypeScript build cleanly before spawning watchers.
    runNodeScriptSync(
      path.join(ROOT_DIR, "apps", "web"),
      ["scripts/sync-monaco.mjs"],
      "@devcollab/web sync-monaco",
    );
    const workerDir = path.join(ROOT_DIR, "apps", "worker");
    const workerTscBin = createRequire(path.join(workerDir, "package.json")).resolve("typescript/bin/tsc");
    runNodeScriptSync(workerDir, [workerTscBin], "@devcollab/worker tsc");
  }

  const children = new Map();
  let shuttingDown = false;

  function cleanupSync() {
    for (const child of children.values()) {
      terminateChildTreeSync(child);
    }
  }

  function shutdownAll(reason, code = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[dev] Stopping DevCollab dev services (${reason})...`);
    cleanupSync();
    process.exit(code);
  }

  process.on("exit", cleanupSync);
  process.once("SIGINT", () => shutdownAll("SIGINT", 0));
  process.once("SIGTERM", () => shutdownAll("SIGTERM", 0));
  process.once("SIGHUP", () => shutdownAll("SIGHUP", 0));
  if (IS_WIN) {
    process.once("SIGBREAK", () => shutdownAll("SIGBREAK", 0));
  }

  for (const svc of targets) {
    const spec = resolveServiceLaunchSpec(svc.name);
    console.log(`[dev] Launching ${svc.name} (expected on ${svc.host}:${svc.port})...`);
    const child = spawn(process.execPath, spec.args, {
      cwd: spec.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      detached: !IS_WIN,
    });

    children.set(svc.name, child);
    attachPrefixedOutput(child.stdout, svc.name, (line) => process.stdout.write(line));
    attachPrefixedOutput(child.stderr, svc.name, (line) => process.stderr.write(line));

    child.once("exit", (code, signal) => {
      children.delete(svc.name);
      if (!shuttingDown) {
        const detail = signal ? `signal ${signal}` : `code ${code ?? 0}`;
        shutdownAll(`${svc.name} exited unexpectedly (${detail})`, code && code !== 0 ? code : 1);
      }
    });
  }
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main().catch((err) => {
    console.error("[dev] Fatal startup error:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
