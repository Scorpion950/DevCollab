import { getDatabase } from "@devcollab/database";
import { loadWorkerConfig } from "./config.js";
import { AgentWorkerProcessor } from "./job-processor.js";
import { createWorkerHttpServer } from "./worker-server.js";

async function main() {
  const config = loadWorkerConfig(process.env);
  const prisma = getDatabase();
  const processor = new AgentWorkerProcessor({ prisma, config });
  const runtimeServer = createWorkerHttpServer({ prisma, config });

  let shuttingDown = false;
  const shutdown = () => {
    shuttingDown = true;
    void runtimeServer.close().catch(() => {});
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  let boundPort: number;
  try {
    boundPort = await runtimeServer.listen();
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error ? String(error.code) : undefined;
    if (code === "EADDRINUSE") {
      console.error(
        JSON.stringify({
          event: "worker_port_in_use",
          workerHttpPort: config.workerHttpPort,
          workerBindHost: config.workerBindHost,
          message: `Port ${config.workerHttpPort} on ${config.workerBindHost} is already in use. Avoid launching duplicate worker processes.`,
        }),
      );
    } else {
      console.error(
        JSON.stringify({
          event: "worker_listen_failed",
          message: error instanceof Error ? error.message : String(error),
        }),
      );
    }
    await prisma.$disconnect().catch(() => {});
    process.exit(1);
  }

  console.log(
    JSON.stringify({
      event: "worker_started",
      workerId: config.workerId,
      workerHttpPort: boundPort,
      pollIntervalMs: config.pollIntervalMs,
      aiConfigured: Boolean(config.ai),
      githubConfigured: Boolean(config.github),
      sandboxEnabled: config.sandboxEnabled,
      storageMode: config.workspaceStorageMode,
      terminalEnabled: config.terminalEnabled,
    }),
  );

  let nextCleanupAt = 0;
  while (!shuttingDown) {
    if (Date.now() >= nextCleanupAt) {
      nextCleanupAt = Date.now() + 30_000;
      try {
        const deletions = await prisma.workspaceDeletionJob.findMany({ orderBy: { createdAt: "asc" }, take: 20 });
        for (const deletion of deletions) {
          try {
            await runtimeServer.purgeDeletedWorkspace(deletion);
            await prisma.workspaceDeletionJob.deleteMany({ where: { workspaceId: deletion.workspaceId } });
          } catch {
            console.error(JSON.stringify({ event: "workspace_deletion_cleanup_failed", workspaceId: deletion.workspaceId }));
          }
        }
      } catch {
        console.error(JSON.stringify({ event: "workspace_deletion_queue_unavailable" }));
      }
    }
    try {
      const processed = await processor.processNextOnce();
      if (!processed) {
        await new Promise((resolve) => setTimeout(resolve, config.pollIntervalMs));
      }
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "worker_loop_error",
          message: error instanceof Error ? error.message : String(error),
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, config.pollIntervalMs));
    }
  }

  await runtimeServer.close().catch(() => {});
  await prisma.$disconnect();
}

void main();
