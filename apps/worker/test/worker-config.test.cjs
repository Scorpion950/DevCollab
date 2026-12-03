const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const path = require("node:path");
const { loadWorkerConfig } = require("../dist/config.js");

test("Worker config loads AI provider accurately, normalizes NVIDIA OpenAI-compatible settings, enforces safe defaults without Docker, and preserves storage mode", () => {
  const cfg = loadWorkerConfig({
    AI_PROVIDER: "openai",
    AI_MODEL: "gpt-4o-mini",
    AI_API_KEY: "test-placeholder-key",
    SANDBOX_ENABLED: "false",
    WORKSPACE_TERMINAL_ENABLED: "false",
    WORKSPACE_STORAGE_MODE: "ephemeral",
    WORKER_PORT: "4100",
  });

  assert.equal(Boolean(cfg.ai), true);
  assert.equal(cfg.ai.provider, "openai");
  assert.equal(cfg.ai.model, "gpt-4o-mini");
  assert.equal(cfg.sandboxEnabled, false);
  assert.equal(cfg.terminalEnabled, false);
  assert.equal(cfg.workspaceStorageMode, "EPHEMERAL");
  assert.equal(cfg.workerHttpPort, 4100);

  const nvidiaCfg = loadWorkerConfig({
    AI_PROVIDER: "Nvidia",
    AI_MODEL: "nvidia/nemotron-3.5-lightning-30b-a3b",
    AI_API_KEY: "test-placeholder-key",
  });
  assert.equal(Boolean(nvidiaCfg.ai), true);
  assert.equal(nvidiaCfg.ai.provider, "openai-compatible");
  assert.equal(nvidiaCfg.ai.apiBaseUrl, "https://integrate.api.nvidia.com/v1");

  // Blank AI env vars keep aiConfigured false rather than synthesizing broken config
  const unconfigured = loadWorkerConfig({
    AI_PROVIDER: "",
    AI_MODEL: "",
    AI_API_KEY: "",
  });
  assert.equal(unconfigured.ai, undefined);
});

test("Locked @devcollab/database build script serializes concurrent invocations without Windows EEXIST", async () => {
  const repoRoot = path.resolve(__dirname, "../../..");
  const runBuild = () =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, ["packages/database/scripts/build.mjs", "--generate-only"], {
        cwd: repoRoot,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      let stderr = "";
      child.stderr.on("data", (d) => {
        stderr += d.toString();
      });
      child.on("exit", (code) => resolve({ code, stderr }));
    });

  const results = await Promise.all([runBuild(), runBuild()]);
  for (const r of results) {
    assert.equal(r.code, 0, `Concurrent build failed: ${r.stderr}`);
  }
});

test("Dev launcher probeHealthyDevCollabWorker identifies healthy worker JSON and ignores unrelated servers", async () => {
  const http = require("node:http");
  const { probeHealthyDevCollabWorker } = await import("../../../scripts/dev.mjs");

  const workerMock = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, workerId: "worker-test-1" }));
  });
  await new Promise((r) => workerMock.listen(0, "127.0.0.1", r));
  const wPort = workerMock.address().port;

  const otherMock = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("not devcollab");
  });
  await new Promise((r) => otherMock.listen(0, "127.0.0.1", r));
  const oPort = otherMock.address().port;

  try {
    const found = await probeHealthyDevCollabWorker("127.0.0.1", wPort);
    assert.equal(found?.ok, true);
    assert.equal(found?.workerId, "worker-test-1");

    const foreign = await probeHealthyDevCollabWorker("127.0.0.1", oPort);
    assert.equal(foreign, null);
  } finally {
    workerMock.close();
    otherMock.close();
  }
});
