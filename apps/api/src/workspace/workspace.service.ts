import { createHash } from "node:crypto";
import { Injectable, UnauthorizedException } from "@nestjs/common";
import type { ManagedProjectRef, WorkspaceBootstrap } from "@devcollab/shared";
import { toOrganizationSummary } from "../common/mappers";
import { DatabaseService } from "../database/database.service";

@Injectable()
export class WorkspaceService {
  constructor(private readonly db: DatabaseService) {}

  async getBootstrap(userId: string, requestedOrgId?: string): Promise<WorkspaceBootstrap> {
    const [user, memberships, allManaged] = await Promise.all([
      this.db.prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, name: true, email: true, image: true },
      }),
      this.db.prisma.organizationMembership.findMany({
        where: {
          userId,
          status: "ACTIVE",
          OR: [
            { organization: { lifecycleStatus: "ACTIVE" } },
            ...(requestedOrgId ? [{ organizationId: requestedOrgId, organization: { lifecycleStatus: "COMPLETED" as const } }] : []),
          ],
        },
        orderBy: [{ joinedAt: "asc" }],
        include: {
          organization: {
            select: {
              id: true,
              name: true,
              slug: true,
              description: true,
              lifecycleStatus: true,
              completedAt: true,
              deletionRequestedAt: true,
              scheduledDeletionAt: true,
              deletedAt: true,
              createdAt: true,
              _count: { select: { memberships: true, projects: true } },
            },
          },
        },
      }),
      this.db.prisma.projectRoleAssignment.findMany({
        where: { userId, role: "PROJECT_MANAGER" },
        orderBy: { project: { name: "asc" } },
        select: {
          project: {
            select: { id: true, name: true, key: true, slug: true, organizationId: true },
          },
        },
      }),
    ]);

    if (!user) throw new UnauthorizedException();

    const organizations = memberships.map(toOrganizationSummary);
    const activeOrganization =
      (requestedOrgId ? organizations.find((org) => org.id === requestedOrgId) : undefined) ??
      organizations.find((org) => org.lifecycleStatus === "ACTIVE") ??
      null;

    const managedProjects: ManagedProjectRef[] = activeOrganization
      ? allManaged
          .filter((item) => item.project.organizationId === activeOrganization.id)
          .map((item) => ({
            id: item.project.id,
            name: item.project.name,
            key: item.project.key,
            slug: item.project.slug,
          }))
      : [];

    const managedProjectIds = managedProjects.map((project) => project.id);
    const orgVector = organizations
      .map((org) => `${org.id}:${org.role}:${org.lifecycleStatus}`)
      .join("|");
    const permissionsVersion = createHash("sha256")
      .update(
        `${user.id}::${activeOrganization?.id ?? ""}::${activeOrganization?.role ?? ""}::${activeOrganization?.lifecycleStatus ?? ""}::${orgVector}::${managedProjectIds.join(",")}`,
      )
      .digest("hex")
      .slice(0, 16);

    return {
      user,
      organizations,
      activeOrganization,
      managedProjectIds,
      managedProjects,
      permissionsVersion,
    };
  }
}
