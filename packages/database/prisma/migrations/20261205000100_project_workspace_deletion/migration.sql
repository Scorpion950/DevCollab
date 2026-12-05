CREATE TABLE "WorkspaceDeletionJob" (
    "workspaceId" TEXT NOT NULL,
    "pathKey" TEXT NOT NULL,
    "collabSessionIds" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WorkspaceDeletionJob_pkey" PRIMARY KEY ("workspaceId")
);
