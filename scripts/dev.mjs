#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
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

export function isPortInUse(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host });
    let settled = false;
    const finish = (busy) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(busy);
    };
    socket.setTimeout(600);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", (err) => {
      // Fall back to a real bind attempt if host connect failed ambiguously
      if (err && (err.code === "ECONNREFUSED" || err.code === "EHOSTUNREACH")) {
        finish(false);
        return;
      }
      const probe = net.createServer();
      probe.once("error", () => finish(true));
      probe.once("listening", () => {
        probe.close(() => finish(false));
      });
      probe.listen(port, host);
    });
  });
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

function terminateChildTree(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || !child.pid) {
      resolve();
      return;
    }

    if (IS_WIN) {
      const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.once("exit", () => resolve());
      killer.once("error", () => {
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
        resolve();
      });
      return;
    }

    let finished = false;
    const done = () => {
      if (!finished) {
        finished = true;
        resolve();
      }
    };
    child.once("exit", done);
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      try {
        child.kill("SIGTERM");
      } catch {
        done();
        return;
      }
    }
    setTimeout(() => {
      if (!finished) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
        }
        done();
      }
    }, 3000).unref();
  });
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
      "[dev] Stop the existing DevCollab / port-holding process cleanly (avoid duplicate workers) and re-run `pnpm dev`.",
    );
    process.exit(1);
  }

  if (!skipBuild) {
    console.log("[dev] Building shared workspace packages once (@devcollab/database, @devcollab/ai-core)...");
    await runPnpmStep(["--filter", "@devcollab/database", "build"]);
    await runPnpmStep(["--filter", "@devcollab/ai-core", "build"]);
  }

  const children = new Map();
  let shuttingDown = false;
  let exitCode = 0;

  async function shutdownAll(reason, code = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    exitCode = code;
    console.log(`\n[dev] Stopping DevCollab dev services (${reason})...`);
    await Promise.all([...children.values()].map((c) => terminateChildTree(c)));
    process.exit(exitCode);
  }

  process.once("SIGINT", () => void shutdownAll("SIGINT", 0));
  process.once("SIGTERM", () => void shutdownAll("SIGTERM", 0));

  for (const svc of targets) {
    console.log(`[dev] Launching ${svc.name} (expected on ${svc.host}:${svc.port})...`);
    const child = IS_WIN
      ? spawn("cmd.exe", ["/d", "/s", "/c", "pnpm", "--filter", svc.filter, svc.script], {
          cwd: ROOT_DIR,
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        })
      : spawn("pnpm", ["--filter", svc.filter, svc.script], {
          cwd: ROOT_DIR,
          stdio: ["ignore", "pipe", "pipe"],
          detached: true,
        });

    children.set(svc.name, child);
    attachPrefixedOutput(child.stdout, svc.name, (line) => process.stdout.write(line));
    attachPrefixedOutput(child.stderr, svc.name, (line) => process.stderr.write(line));

    child.once("exit", (code, signal) => {
      children.delete(svc.name);
      if (!shuttingDown) {
        const detail = signal ? `signal ${signal}` : `code ${code ?? 0}`;
        void shutdownAll(`${svc.name} exited unexpectedly (${detail})`, code && code !== 0 ? code : 1);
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
