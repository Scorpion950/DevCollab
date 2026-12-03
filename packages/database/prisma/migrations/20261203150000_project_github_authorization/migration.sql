ALTER TABLE "GitHubInstallSession" ADD COLUMN "codeVerifier" TEXT,
  ADD COLUMN "expectedInstallationId" TEXT,
  ADD COLUMN "returnToSetup" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ProjectRepository" ADD COLUMN "baseBranch" TEXT;
UPDATE "ProjectRepository" SET "baseBranch" = "defaultBranch";
CREATE TABLE "GitHubUserAuthorization" (
  "userId" TEXT NOT NULL PRIMARY KEY,
  "githubUserId" TEXT NOT NULL,
  "encryptedToken" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "GitHubUserAuthorization_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "GitHubUserAuthorization_githubUserId_idx" ON "GitHubUserAuthorization"("githubUserId");
CREATE INDEX "GitHubUserAuthorization_expiresAt_idx" ON "GitHubUserAuthorization"("expiresAt");

ALTER TABLE "Project" ADD COLUMN "creationRequestId" TEXT;
CREATE UNIQUE INDEX "Project_creationRequestId_key" ON "Project"("creationRequestId");
