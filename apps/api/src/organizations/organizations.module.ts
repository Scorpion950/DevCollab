import { Module } from "@nestjs/common";
import { OrganizationsController } from "./organizations.controller";
import { OrganizationsService } from "./organizations.service";
import { DeletionCleanupService } from "./deletion-cleanup.service";

@Module({
  controllers: [OrganizationsController],
  providers: [OrganizationsService, DeletionCleanupService],
  exports: [DeletionCleanupService],
})
export class OrganizationsModule {}
