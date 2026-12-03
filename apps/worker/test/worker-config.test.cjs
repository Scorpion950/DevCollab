const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadWorkerConfig } = require("../dist/config.js");

test("Worker config loads AI provider accurately, enforces safe defaults without Docker, and preserves storage mode", () => {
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

  // Blank AI env vars keep aiConfigured false rather than synthesizing broken config
  const unconfigured = loadWorkerConfig({
    AI_PROVIDER: "",
    AI_MODEL: "",
    AI_API_KEY: "",
  });
  assert.equal(unconfigured.ai, undefined);
});
