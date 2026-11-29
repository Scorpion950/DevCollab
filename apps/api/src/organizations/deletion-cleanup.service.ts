import { Injectable, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { DatabaseService } from "../database/database.service";

@Injectable()
export class DeletionCleanupService implements OnModuleInit, OnModuleDestroy {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly db: DatabaseService) {}

  onModuleInit() {
    if (process.env.NODE_ENV === "test") return;
    void this.runCleanup();
    this.timer = setInterval(() => void this.runCleanup(), 15 * 60 * 1000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async runCleanup(now = new Date()) {
    const due = await this.db.prisma.organization.findMany({
      where: {
        lifecycleStatus: "PENDING_DELETION",
        scheduledDeletionAt: { lte: now },
      },
      select: { id: true, name: true },
    });

    let deleted = 0;
    for (const organization of due) {
      await this.db.prisma.$transaction(async (tx) => {
        await tx.organization.update({
          where: { id: organization.id },
          data: { deletionCleanupAttemptedAt: now },
        });
        await tx.organizationCompletionRecord.updateMany({
          where: { organizationId: organization.id },
          data: { status: "DELETED", deletedAt: now },
        });
        await tx.organization.delete({
          where: { id: organization.id },
        });
      });
      deleted++;
    }
    return { deleted };
  }
}
