#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const DB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CACHE_DIR = path.join(DB_ROOT, "node_modules", ".cache", "devcollab-prisma-build");
const LOCK_PATH = path.join(CACHE_DIR, "build.lock");
const STAMP_PATH = path.join(CACHE_DIR, "stamp.json");
const GENERATED_DIR = path.join(DB_ROOT, "src", "generated", "prisma");
const DIST_DIR = path.join(DB_ROOT, "dist");

const args = new Set(process.argv.slice(2));
const GENERATE_ONLY = args.has("--generate-only");
const FORCE = args.has("--force") || process.env.PRISMA_FORCE_GENERATE === "1";

const dbRequire = createRequire(path.join(DB_ROOT, "package.json"));
const PRISMA_BIN = path.join(path.dirname(dbRequire.resolve("prisma/package.json")), "build", "index.js");
const TSC_BIN = dbRequire.resolve("typescript/bin/tsc");

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function acquireBuildLock(timeoutMs = 90_000) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const deadline = Date.now() + timeoutMs;

  while (true) {
    try {
      const fd = fs.openSync(LOCK_PATH, "wx");
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: Date.now() }), "utf8");
      fs.closeSync(fd);
      return;
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;

      let stale = false;
      try {
        const raw = fs.readFileSync(LOCK_PATH, "utf8");
        const parsed = JSON.parse(raw);
        const ageMs = Date.now() - Number(parsed?.createdAt || 0);
        if (ageMs > 120_000 || (parsed?.pid && !isPidAlive(Number(parsed.pid)))) {
          stale = true;
        }
      } catch {
        try {
          const stat = fs.statSync(LOCK_PATH);
          if (Date.now() - stat.mtimeMs > 5_000) stale = true;
        } catch {
          // Released concurrently
          continue;
        }
      }

      if (stale) {
        try {
          fs.unlinkSync(LOCK_PATH);
        } catch {
          // Another waiter unlinked concurrently
        }
        continue;
      }

      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for Prisma build lock (${LOCK_PATH}).`);
      }
      sleepSync(120);
    }
  }
}

function releaseBuildLock() {
  try {
    const raw = fs.readFileSync(LOCK_PATH, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed?.pid === process.pid) {
      fs.unlinkSync(LOCK_PATH);
    }
  } catch {
    try {
      fs.unlinkSync(LOCK_PATH);
    } catch {
      // ignore
    }
  }
}

function hashFile(hasher, relPath) {
  const full = path.join(DB_ROOT, relPath);
  if (!fs.existsSync(full)) return;
  hasher.update(relPath);
  hasher.update("\0");
  hasher.update(fs.readFileSync(full));
  hasher.update("\0");
}

function collectSourceFiles(dir, prefix, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "generated") continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectSourceFiles(full, rel, out);
    else if (entry.isFile() && /\.(ts|mts|cts)$/.test(entry.name)) out.push(rel);
  }
  return out.sort();
}

function computeFingerprints() {
  const schemaHasher = createHash("sha256");
  hashFile(schemaHasher, "prisma/schema.prisma");
  hashFile(schemaHasher, "prisma.config.ts");
  hashFile(schemaHasher, "package.json");
  try {
    const prismaPkg = JSON.parse(fs.readFileSync(dbRequire.resolve("prisma/package.json"), "utf8"));
    schemaHasher.update(String(prismaPkg.version || ""));
  } catch {
    // ignore
  }
  const schemaHash = schemaHasher.digest("hex");

  const srcHasher = createHash("sha256");
  srcHasher.update(schemaHash);
  hashFile(srcHasher, "tsconfig.json");
  for (const file of collectSourceFiles(path.join(DB_ROOT, "src"), "src")) {
    hashFile(srcHasher, file);
  }
  return { schemaHash, srcHash: srcHasher.digest("hex") };
}

function hasGeneratedArtifacts() {
  try {
    const internalDir = path.join(GENERATED_DIR, "internal");
    const modelsDir = path.join(GENERATED_DIR, "models");
    return (
      fs.existsSync(path.join(GENERATED_DIR, "client.ts")) &&
      fs.existsSync(path.join(GENERATED_DIR, "enums.ts")) &&
      fs.existsSync(internalDir) &&
      fs.existsSync(modelsDir) &&
      fs.readdirSync(internalDir).length > 0 &&
      fs.readdirSync(modelsDir).length > 0
    );
  } catch {
    return false;
  }
}

function hasDistArtifacts() {
  return (
    fs.existsSync(path.join(DIST_DIR, "index.js")) &&
    fs.existsSync(path.join(DIST_DIR, "index.d.ts")) &&
    fs.existsSync(path.join(DIST_DIR, "check.js")) &&
    fs.existsSync(path.join(DIST_DIR, "generated", "prisma", "client.js"))
  );
}

function readStamp() {
  try {
    return JSON.parse(fs.readFileSync(STAMP_PATH, "utf8"));
  } catch {
    return null;
  }
}

function writeStamp(stamp) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.writeFileSync(STAMP_PATH, JSON.stringify(stamp, null, 2), "utf8");
}

function cleanGeneratedDir() {
  if (!fs.existsSync(GENERATED_DIR)) return;
  fs.rmSync(GENERATED_DIR, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 120,
  });
}

function runPrismaGenerate() {
  const env = { ...process.env };
  // prisma generate never connects to a DB, ensure blank env cannot block offline generation
  if (!env.DIRECT_URL && env.DATABASE_URL) env.DIRECT_URL = env.DATABASE_URL;

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    cleanGeneratedDir();
    const res = spawnSync(process.execPath, [PRISMA_BIN, "generate"], {
      cwd: DB_ROOT,
      env,
      stdio: "inherit",
    });
    if (res.status === 0 && hasGeneratedArtifacts()) {
      return;
    }
    if (attempt === 1) {
      sleepSync(350);
      continue;
    }
    throw new Error(`prisma generate exited with code ${res.status ?? 1}`);
  }
}

function runTsc() {
  const res = spawnSync(process.execPath, [TSC_BIN], {
    cwd: DB_ROOT,
    env: process.env,
    stdio: "inherit",
  });
  if (res.status !== 0) {
    throw new Error(`tsc exited with code ${res.status ?? 1}`);
  }
}

function main() {
  acquireBuildLock();
  try {
    const { schemaHash, srcHash } = computeFingerprints();
    const prev = readStamp();
    const generatedOk = hasGeneratedArtifacts();
    const distOk = hasDistArtifacts();

    const needGenerate = FORCE || !generatedOk || prev?.schemaHash !== schemaHash;
    const needTsc = !GENERATE_ONLY && (FORCE || needGenerate || !distOk || prev?.srcHash !== srcHash);

    if (needGenerate) {
      runPrismaGenerate();
    }

    if (needTsc) {
      runTsc();
    }

    if (needGenerate || needTsc || prev?.schemaHash !== schemaHash) {
      writeStamp({
        schemaHash,
        srcHash: needTsc ? srcHash : prev?.srcHash ?? "",
        updatedAt: new Date().toISOString(),
      });
    }
  } finally {
    releaseBuildLock();
  }
}

try {
  main();
} catch (err) {
  console.error(
    "[database:build]",
    err instanceof Error ? err.message : String(err),
  );
  process.exit(1);
}
