CREATE TYPE "OrganizationLifecycleStatus" AS ENUM ('ACTIVE', 'COMPLETED', 'PENDING_DELETION', 'DELETED');
CREATE TYPE "OrganizationCompletionStatus" AS ENUM ('COMPLETED', 'DELETION_SCHEDULED', 'DELETED');
ALTER TYPE "MembershipStatus" ADD VALUE IF NOT EXISTS 'REVOKED';

ALTER TABLE "Organization"
  ADD COLUMN "lifecycleStatus" "OrganizationLifecycleStatus" NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN "completedAt" TIMESTAMP(3),
  ADD COLUMN "deletionRequestedAt" TIMESTAMP(3),
  ADD COLUMN "scheduledDeletionAt" TIMESTAMP(3),
  ADD COLUMN "deletionCleanupAttemptedAt" TIMESTAMP(3),
  ADD COLUMN "deletedAt" TIMESTAMP(3),
  ADD COLUMN "creatorId" TEXT;

CREATE TABLE "OrganizationCompletionRecord" (
  "id" TEXT NOT NULL,
  "creatorId" TEXT NOT NULL,
  "organizationId" TEXT,
  "formerOrganizationName" TEXT NOT NULL,
  "status" "OrganizationCompletionStatus" NOT NULL,
  "completedAt" TIMESTAMP(3) NOT NULL,
  "deletionRequestedAt" TIMESTAMP(3),
  "scheduledDeletionAt" TIMESTAMP(3),
  "deletedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "OrganizationCompletionRecord_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "OrganizationCompletionRecord_creatorId_createdAt_idx"
  ON "OrganizationCompletionRecord"("creatorId", "createdAt");
CREATE INDEX "OrganizationCompletionRecord_organizationId_idx"
  ON "OrganizationCompletionRecord"("organizationId");

ALTER TABLE "OrganizationCompletionRecord"
  ADD CONSTRAINT "OrganizationCompletionRecord_creatorId_fkey"
  FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "OrganizationCompletionRecord_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;
