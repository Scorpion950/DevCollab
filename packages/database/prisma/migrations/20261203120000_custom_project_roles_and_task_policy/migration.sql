-- Additive non-destructive migration for expanded/custom project roles and task self-assignment policy.
ALTER TABLE "Project" ADD COLUMN "allowSelfAssignUnassigned" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "ProjectRoleDefinition" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "templateKey" TEXT NOT NULL DEFAULT 'CUSTOM',
    "baseRole" "ProjectRole" NOT NULL DEFAULT 'DEVELOPER',
    "capabilities" JSONB NOT NULL,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectRoleDefinition_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "ProjectRoleAssignment" ADD COLUMN "roleKey" TEXT;
ALTER TABLE "ProjectRoleAssignment" ADD COLUMN "roleLabel" TEXT;
ALTER TABLE "ProjectRoleAssignment" ADD COLUMN "roleDefinitionId" TEXT;
ALTER TABLE "ProjectRoleAssignment" ADD COLUMN "capabilities" JSONB;

CREATE UNIQUE INDEX "ProjectRoleDefinition_projectId_slug_key" ON "ProjectRoleDefinition"("projectId", "slug");
CREATE INDEX "ProjectRoleDefinition_projectId_idx" ON "ProjectRoleDefinition"("projectId");
CREATE INDEX "ProjectRoleAssignment_roleDefinitionId_idx" ON "ProjectRoleAssignment"("roleDefinitionId");

ALTER TABLE "ProjectRoleDefinition" ADD CONSTRAINT "ProjectRoleDefinition_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProjectRoleDefinition" ADD CONSTRAINT "ProjectRoleDefinition_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ProjectRoleAssignment" ADD CONSTRAINT "ProjectRoleAssignment_roleDefinitionId_fkey" FOREIGN KEY ("roleDefinitionId") REFERENCES "ProjectRoleDefinition"("id") ON DELETE SET NULL ON UPDATE CASCADE;
