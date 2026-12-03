import { ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from "@nestjs/common";
import type { OrganizationRole, ProjectCapabilities, ProjectRole } from "@devcollab/shared";
import { DatabaseService } from "../database/database.service";
import {
  resolveEffectiveProjectAssignment,
  type OrgContext,
  type ProjectAccessMode,
  type ProjectContext,
} from "./authorization.constants";

export function canInviteOrganizationRole(actorRole: OrganizationRole, targetRole: OrganizationRole): boolean {
  if (actorRole === "OWNER") return targetRole === "ADMIN" || targetRole === "MEMBER";
  if (actorRole === "ADMIN") return targetRole === "MEMBER";
  return false;
}

export function canChangeOrganizationRole(
  actorRole: OrganizationRole,
  targetCurrentRole: OrganizationRole,
  targetNextRole: OrganizationRole,
): boolean {
  if (actorRole !== "OWNER") return false;
  if (targetCurrentRole === "OWNER" && targetNextRole !== "OWNER") return true;
  return targetNextRole === "ADMIN" || targetNextRole === "MEMBER";
}

export function canRemoveOrganizationMember(
  actorRole: OrganizationRole,
  targetRole: OrganizationRole,
): boolean {
  if (actorRole === "OWNER") return true;
  if (actorRole === "ADMIN") return targetRole === "MEMBER";
  return false;
}

export function canAssignProjectRole(
  actorOrgRole: OrganizationRole,
  actorProjectRole: ProjectRole | null,
  targetProjectRole: ProjectRole,
  existingTargetProjectRole: ProjectRole | null,
  targetCapabilities?: ProjectCapabilities,
  existingTargetCapabilities?: ProjectCapabilities | null,
): boolean {
  if (actorOrgRole === "OWNER" || actorOrgRole === "ADMIN") {
    return true;
  }
  const existingPrivileged =
    existingTargetProjectRole === "PROJECT_MANAGER" ||
    Boolean(existingTargetCapabilities?.manageSettings) ||
    Boolean(existingTargetCapabilities?.manageTasks) ||
    Boolean(existingTargetCapabilities?.assignTasks);
  const targetPrivileged =
    targetProjectRole === "PROJECT_MANAGER" ||
    Boolean(targetCapabilities?.manageSettings) ||
    Boolean(targetCapabilities?.manageTasks) ||
    Boolean(targetCapabilities?.assignTasks) ||
    Boolean(targetCapabilities?.initiateAiRuns);

  if (actorProjectRole === "PROJECT_MANAGER") {
    // Project managers can assign contributor/reviewer/designer/tester/viewer roles,
    // while Owners & Admins exclusively grant PM/Lead/settings/task-admin authority.
    return !targetPrivileged && !existingPrivileged;
  }
  return false;
}

@Injectable()
export class AuthorizationService {
  constructor(private readonly db: DatabaseService) {}

  async requireOrgMembership(
    userId: string | undefined,
    organizationId: string | undefined,
    allowedRoles?: OrganizationRole[],
  ): Promise<OrgContext> {
    if (!userId) throw new UnauthorizedException();
    if (!organizationId || !organizationId.trim()) {
      throw new ForbiddenException("Organization context is required.");
    }

    const membership = await this.db.prisma.organizationMembership.findUnique({
      where: {
        organizationId_userId: { organizationId, userId },
      },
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
          },
        },
      },
    });

    if (!membership || membership.status !== "ACTIVE") {
      throw new ForbiddenException("You do not have access to this organization.");
    }

    if (allowedRoles && allowedRoles.length > 0 && !allowedRoles.includes(membership.role)) {
      throw new ForbiddenException("Your organization role does not permit this action.");
    }

    return {
      organization: membership.organization,
      membership: {
        id: membership.id,
        role: membership.role,
        status: membership.status,
        joinedAt: membership.joinedAt,
      },
    };
  }

  async requireProjectAccess(
    userId: string | undefined,
    organizationId: string | undefined,
    projectId: string | undefined,
    mode: ProjectAccessMode,
    existingOrgContext?: OrgContext,
  ): Promise<{ orgContext: OrgContext; projectContext: ProjectContext }> {
    if (!userId) throw new UnauthorizedException();
    const orgContext =
      existingOrgContext ?? (await this.requireOrgMembership(userId, organizationId));

    if (!projectId || !projectId.trim()) {
      throw new NotFoundException("Project not found.");
    }

    const [project, assignment] = await Promise.all([
      this.db.prisma.project.findFirst({
        where: { id: projectId, organizationId: orgContext.organization.id },
        select: {
          id: true,
          organizationId: true,
          name: true,
          key: true,
          slug: true,
          description: true,
          status: true,
          allowDeveloperAiRuns: true,
          allowSelfAssignUnassigned: true,
          createdById: true,
          archivedAt: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      this.db.prisma.projectRoleAssignment.findUnique({
        where: { projectId_userId: { projectId, userId } },
        select: {
          role: true,
          roleKey: true,
          roleLabel: true,
          roleDefinitionId: true,
          capabilities: true,
          canRunAi: true,
        },
      }),
    ]);

    if (!project) {
      throw new NotFoundException("Project not found in this organization.");
    }

    const roleDefinition =
      assignment?.roleDefinitionId && this.db.prisma.projectRoleDefinition
        ? await this.db.prisma.projectRoleDefinition.findUnique({
            where: { id: assignment.roleDefinitionId },
            select: { id: true, name: true, baseRole: true, capabilities: true },
          })
        : null;

    const resolved = resolveEffectiveProjectAssignment({
      orgRole: orgContext.membership.role,
      allowDeveloperAiRuns: project.allowDeveloperAiRuns,
      assignment: assignment
        ? {
            ...assignment,
            roleDefinition,
          }
        : null,
    });

    if (mode === "manage" && !resolved.canManage) {
      throw new ForbiddenException(
        "Only organization owners, admins, or assigned project managers can access project management.",
      );
    }

    if (mode === "ai" && !resolved.canRunAi) {
      throw new ForbiddenException(
        "AI coding agents are restricted to owners, admins, project managers, or developers granted AI access on this project.",
      );
    }

    return {
      orgContext,
      projectContext: {
        project,
        projectRole: resolved.projectRole,
        roleKey: resolved.roleKey,
        roleLabel: resolved.roleLabel,
        roleDefinitionId: resolved.roleDefinitionId,
        capabilities: resolved.effectiveCapabilities,
        canManage: resolved.canManage,
        canRunAi: resolved.canRunAi,
      },
    };
  }
}
