import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import type { OrganizationDashboardDto, OrganizationSummary } from "@devcollab/shared";
import {
  toAuditLogEntryDto,
  toOrganizationMemberDto,
  toOrganizationSummary,
  toProjectSummaryDto,
} from "../common/mappers";
import {
  isPrismaUniqueError,
  optionalDescription,
  requireOrganizationName,
  requireOrganizationSlug,
} from "../common/validation";
import { DatabaseService } from "../database/database.service";

@Injectable()
export class OrganizationsService {
  constructor(private readonly db: DatabaseService) {}

  async listForUser(userId: string): Promise<OrganizationSummary[]> {
    const memberships = await this.db.prisma.organizationMembership.findMany({
      where: {
        userId,
        status: "ACTIVE",
        organization: { lifecycleStatus: "ACTIVE" },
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
    });
    return memberships.map(toOrganizationSummary);
  }

  async createOrganization(
    userId: string,
    body: { name?: unknown; slug?: unknown; description?: unknown },
  ): Promise<OrganizationSummary> {
    const name = requireOrganizationName(body?.name);
    const slug = requireOrganizationSlug(body?.slug, name);
    const description = optionalDescription(body?.description, 500);

    const user = await this.db.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user) throw new UnauthorizedException();

    try {
      const membership = await this.db.prisma.$transaction(async (tx) => {
        const organization = await tx.organization.create({
          data: { name, slug, description },
        });
        const createdMembership = await tx.organizationMembership.create({
          data: {
            organizationId: organization.id,
            userId,
            role: "OWNER",
            status: "ACTIVE",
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
                _count: { select: { memberships: true, projects: true } },
              },
            },
          },
        });
        await tx.organizationAuditLog.create({
          data: {
            organizationId: organization.id,
            actorId: userId,
            action: "ORGANIZATION_CREATED",
            summary: `Created organization ${name}`,
          },
        });
        return createdMembership;
      });

      return toOrganizationSummary(membership);
    } catch (error) {
      if (isPrismaUniqueError(error)) {
        throw new ConflictException("An organization with this URL slug already exists.");
      }
      throw error;
    }
  }

  async getSummary(userId: string, orgId: string): Promise<OrganizationSummary> {
    const membership = await this.db.prisma.organizationMembership.findUnique({
      where: { organizationId_userId: { organizationId: orgId, userId } },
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
    });
    if (!membership || membership.status !== "ACTIVE") {
      throw new NotFoundException("Organization not found.");
    }
    return toOrganizationSummary(membership);
  }

  async updateOrganization(
    actorUserId: string,
    orgId: string,
    body: { name?: unknown; description?: unknown },
  ): Promise<OrganizationSummary> {
    const name = requireOrganizationName(body?.name);
    const description = optionalDescription(body?.description, 500);

    const membership = await this.db.prisma.$transaction(async (tx) => {
      await tx.organization.update({
        where: { id: orgId },
        data: { name, description },
      });
      await tx.organizationAuditLog.create({
        data: {
          organizationId: orgId,
          actorId: actorUserId,
          action: "ORGANIZATION_UPDATED",
          summary: `Updated organization settings for ${name}`,
        },
      });
      return tx.organizationMembership.findUniqueOrThrow({
        where: { organizationId_userId: { organizationId: orgId, userId: actorUserId } },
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
      });
    });

    return toOrganizationSummary(membership);
  }

  async getDashboard(actorUserId: string, orgId: string): Promise<OrganizationDashboardDto> {
    const now = new Date();
    const [membership, projects, members, pendingInvitations, recentActivity] = await Promise.all([
      this.db.prisma.organizationMembership.findUniqueOrThrow({
        where: { organizationId_userId: { organizationId: orgId, userId: actorUserId } },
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
      this.db.prisma.project.findMany({
        where: { organizationId: orgId },
        orderBy: [{ status: "asc" }, { createdAt: "desc" }],
        include: {
          roleAssignments: {
            include: {
              user: { select: { id: true, name: true, email: true, image: true } },
            },
          },
        },
      }),
      this.db.prisma.organizationMembership.findMany({
        where: { organizationId: orgId, status: "ACTIVE" },
        orderBy: [{ role: "asc" }, { joinedAt: "asc" }],
        include: {
          user: { select: { id: true, name: true, email: true, image: true } },
        },
      }),
      this.db.prisma.organizationInvitation.count({
        where: {
          organizationId: orgId,
          status: "PENDING",
          expiresAt: { gt: now },
        },
      }),
      this.db.prisma.organizationAuditLog.findMany({
        where: { organizationId: orgId },
        orderBy: { createdAt: "desc" },
        take: 15,
        include: {
          actor: { select: { id: true, name: true, email: true } },
        },
      }),
    ]);

    const activeProjects = projects.filter((p) => p.status === "ACTIVE").length;
    const archivedProjects = projects.filter((p) => p.status === "ARCHIVED").length;

    return {
      organization: toOrganizationSummary(membership),
      stats: {
        totalMembers: members.length,
        totalProjects: projects.length,
        activeProjects,
        archivedProjects,
        pendingInvitations,
      },
      projects: projects.map((project) =>
        toProjectSummaryDto(project, actorUserId, membership.role),
      ),
      members: members.map(toOrganizationMemberDto),
      recentActivity: recentActivity.map(toAuditLogEntryDto),
    };
  }

  private async requireOwner(orgId: string, actorUserId: string) {
    const membership = await this.db.prisma.organizationMembership.findUnique({
      where: { organizationId_userId: { organizationId: orgId, userId: actorUserId } },
      include: { organization: true },
    });
    if (!membership || membership.status !== "ACTIVE" || membership.role !== "OWNER") {
      throw new ForbiddenException("Only an organization Owner can change its lifecycle.");
    }
    return membership;
  }

  async listCompletedForUser(userId: string): Promise<OrganizationSummary[]> {
    const memberships = await this.db.prisma.organizationMembership.findMany({
      where: {
        userId,
        status: "ACTIVE",
        organization: { lifecycleStatus: { in: ["COMPLETED", "PENDING_DELETION"] } },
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
            _count: { select: { memberships: true, projects: true } },
          },
        },
      },
    });
    return memberships.map(toOrganizationSummary);
  }

  async completionHistoryForUser(userId: string) {
    const records = await this.db.prisma.organizationCompletionRecord.findMany({
      where: { creatorId: userId },
      orderBy: [{ createdAt: "desc" }],
    });
    return records.map((record) => ({
      id: record.id,
      formerOrganizationName: record.formerOrganizationName,
      status: record.status,
      completedAt: record.completedAt.toISOString(),
      deletionRequestedAt: record.deletionRequestedAt?.toISOString() ?? null,
      scheduledDeletionAt: record.scheduledDeletionAt?.toISOString() ?? null,
      deletedAt: record.deletedAt?.toISOString() ?? null,
      organizationId: record.organizationId,
    }));
  }

  async completeOrganization(actorUserId: string, orgId: string): Promise<OrganizationSummary> {
    const membership = await this.requireOwner(orgId, actorUserId);
    if (membership.organization.lifecycleStatus !== "ACTIVE") {
      throw new ConflictException("Only an active organization can be marked as completed.");
    }
    const completedAt = new Date();
    await this.db.prisma.$transaction(async (tx) => {
      await tx.organization.update({
        where: { id: orgId },
        data: { lifecycleStatus: "COMPLETED", completedAt },
      });
      await tx.organizationInvitation.updateMany({
        where: { organizationId: orgId, status: "PENDING" },
        data: { status: "REVOKED" },
      });
      await tx.agentRun.updateMany({
        where: {
          organizationId: orgId,
          status: { in: ["QUEUED", "PLANNING", "AWAITING_APPROVAL", "RUNNING", "AWAITING_REVIEW"] },
        },
        data: { status: "CANCELLED", cancelRequestedAt: completedAt, completedAt },
      });
      await tx.collabSession.updateMany({
        where: { organizationId: orgId, status: "ACTIVE" },
        data: { status: "CLOSED", closedAt: completedAt, closedById: actorUserId },
      });
      await tx.devWorkspace.updateMany({
        where: { organizationId: orgId, deletedAt: null },
        data: { status: "SUSPENDED", suspendedAt: completedAt },
      });
      const existing = await tx.organizationCompletionRecord.findFirst({
        where: { organizationId: orgId, creatorId: actorUserId },
      });
      if (existing) {
        await tx.organizationCompletionRecord.update({
          where: { id: existing.id },
          data: { status: "COMPLETED", completedAt, deletionRequestedAt: null, scheduledDeletionAt: null, deletedAt: null },
        });
      } else {
        await tx.organizationCompletionRecord.create({
          data: {
            creatorId: actorUserId,
            organizationId: orgId,
            formerOrganizationName: membership.organization.name,
            status: "COMPLETED",
            completedAt,
            updatedAt: completedAt,
          },
        });
      }
    });
    return toOrganizationSummary({
      ...membership,
      organization: { ...membership.organization, lifecycleStatus: "COMPLETED", completedAt },
    });
  }

  async reopenOrganization(actorUserId: string, orgId: string): Promise<OrganizationSummary> {
    const membership = await this.requireOwner(orgId, actorUserId);
    if (membership.organization.lifecycleStatus !== "COMPLETED") {
      throw new ConflictException("Only a completed organization can be reopened.");
    }
    const reopened = await this.db.prisma.$transaction(async (tx) => {
      const updated = await tx.organization.updateMany({
        where: {
          id: orgId, lifecycleStatus: "COMPLETED",
          memberships: { some: { userId: actorUserId, role: "OWNER", status: "ACTIVE" } },
        },
        data: { lifecycleStatus: "ACTIVE", completedAt: null },
      });
      if (!updated.count) throw new ConflictException("The organization can no longer be resumed. Refresh and try again.");
      return tx.organizationMembership.findUniqueOrThrow({
        where: { organizationId_userId: { organizationId: orgId, userId: actorUserId } },
        include: { organization: true },
      });
    });
    return toOrganizationSummary(reopened);
  }

  async scheduleOrganizationDeletion(actorUserId: string, orgId: string) {
    const membership = await this.requireOwner(orgId, actorUserId);
    if (membership.organization.lifecycleStatus === "PENDING_DELETION") {
      throw new ConflictException("Organization deletion is already scheduled.");
    }
    if (membership.organization.lifecycleStatus === "DELETED") {
      throw new NotFoundException("Organization no longer exists.");
    }
    const now = new Date();
    const scheduledDeletionAt = new Date(now.getTime() + 48 * 60 * 60 * 1000);
    await this.db.prisma.$transaction(async (tx) => {
      await tx.organization.update({
        where: { id: orgId },
        data: {
          lifecycleStatus: "PENDING_DELETION",
          deletionRequestedAt: now,
          scheduledDeletionAt,
          deletionCleanupAttemptedAt: null,
        },
      });
      await tx.organizationMembership.updateMany({
        where: { organizationId: orgId, role: { not: "OWNER" }, status: "ACTIVE" },
        data: { status: "REVOKED" },
      });
      await tx.organizationInvitation.updateMany({
        where: { organizationId: orgId, status: "PENDING" },
        data: { status: "REVOKED" },
      });
      await tx.collabSession.updateMany({
        where: { organizationId: orgId, status: "ACTIVE" },
        data: { status: "CLOSED", closedAt: now, closedById: actorUserId },
      });
      await tx.agentRun.updateMany({
        where: {
          organizationId: orgId,
          status: { in: ["QUEUED", "PLANNING", "AWAITING_APPROVAL", "RUNNING", "AWAITING_REVIEW"] },
        },
        data: { status: "CANCELLED", cancelRequestedAt: now, completedAt: now },
      });
      await tx.devWorkspace.updateMany({
        where: { organizationId: orgId, deletedAt: null },
        data: { status: "SUSPENDED", suspendedAt: now, stoppedAt: now },
      });
      const existing = await tx.organizationCompletionRecord.findFirst({
        where: { organizationId: orgId, creatorId: actorUserId },
      });
      if (existing) {
        await tx.organizationCompletionRecord.update({
          where: { id: existing.id },
          data: { status: "DELETION_SCHEDULED", deletionRequestedAt: now, scheduledDeletionAt },
        });
      } else {
        await tx.organizationCompletionRecord.create({
          data: {
            creatorId: actorUserId,
            organizationId: orgId,
            formerOrganizationName: membership.organization.name,
            status: "DELETION_SCHEDULED",
            completedAt: membership.organization.completedAt ?? now,
            deletionRequestedAt: now,
            scheduledDeletionAt,
            updatedAt: now,
          },
        });
      }
    });
    return { scheduled: true, scheduledDeletionAt: scheduledDeletionAt.toISOString() };
  }

  async cancelOrganizationDeletion(actorUserId: string, orgId: string): Promise<OrganizationSummary> {
    const membership = await this.requireOwner(orgId, actorUserId);
    if (membership.organization.lifecycleStatus !== "PENDING_DELETION") {
      throw new ConflictException("Organization deletion is not currently scheduled.");
    }
    if (
      membership.organization.scheduledDeletionAt &&
      membership.organization.scheduledDeletionAt.getTime() <= Date.now()
    ) {
      throw new ConflictException("The 48-hour recovery window has ended.");
    }
    const restored = await this.db.prisma.$transaction(async (tx) => {
      await tx.organization.update({
        where: { id: orgId },
        data: {
          lifecycleStatus: membership.organization.completedAt ? "COMPLETED" : "ACTIVE",
          deletionRequestedAt: null,
          scheduledDeletionAt: null,
          deletionCleanupAttemptedAt: null,
        },
      });
      await tx.organizationMembership.updateMany({
        where: { organizationId: orgId, status: "REVOKED" },
        data: { status: "ACTIVE" },
      });
      await tx.organizationCompletionRecord.updateMany({
        where: { organizationId: orgId, creatorId: actorUserId, status: "DELETION_SCHEDULED" },
        data: { status: "COMPLETED", deletionRequestedAt: null, scheduledDeletionAt: null },
      });
      return tx.organizationMembership.findUniqueOrThrow({
        where: { organizationId_userId: { organizationId: orgId, userId: actorUserId } },
        include: { organization: true },
      });
    });
    return toOrganizationSummary(restored);
  }

  async exportOrganization(actorUserId: string, orgId: string) {
    const membership = await this.requireOwner(orgId, actorUserId);
    const [projects, tasks, comments, members, invitations] = await Promise.all([
      this.db.prisma.project.findMany({ where: { organizationId: orgId } }),
      this.db.prisma.task.findMany({ where: { organizationId: orgId } }),
      this.db.prisma.taskComment.findMany({ where: { task: { organizationId: orgId } } }),
      this.db.prisma.organizationMembership.findMany({
        where: { organizationId: orgId },
        include: { user: { select: { name: true, email: true } } },
      }),
      this.db.prisma.organizationInvitation.findMany({ where: { organizationId: orgId } }),
    ]);
    return {
      exportedAt: new Date().toISOString(),
      organization: {
        id: membership.organization.id,
        name: membership.organization.name,
        slug: membership.organization.slug,
        description: membership.organization.description,
        lifecycleStatus: membership.organization.lifecycleStatus,
        completedAt: membership.organization.completedAt?.toISOString() ?? null,
      },
      members: members.map((member) => ({
        name: member.user.name,
        role: member.role,
        status: member.status,
      })),
      projects: projects.map(({ id, name, key, slug, description, status, createdAt, updatedAt }) =>
        ({ id, name, key, slug, description, status, createdAt, updatedAt })),
      tasks: tasks.map(({ id, sequenceNumber, title, description, status, priority, labels, dueDate, createdAt, updatedAt }) =>
        ({ id, sequenceNumber, title, description, status, priority, labels, dueDate, createdAt, updatedAt })),
      comments: comments.map(({ id, body, createdAt, updatedAt }) =>
        ({ id, body, createdAt, updatedAt })),
      invitations: invitations.map(({ email, role, status, expiresAt }) =>
        ({ email, role, status, expiresAt })),
    };
  }

  async leaveOrganization(userId: string, orgId: string): Promise<{ left: true }> {
    await this.db.prisma.$transaction(async (tx) => {
      const membership = await tx.organizationMembership.findUnique({
        where: { organizationId_userId: { organizationId: orgId, userId } },
        include: { user: { select: { name: true, email: true } } },
      });
      if (!membership || membership.status !== "ACTIVE") {
        throw new NotFoundException("Membership not found.");
      }

      if (membership.role === "OWNER") {
        const ownerCount = await tx.organizationMembership.count({
          where: { organizationId: orgId, role: "OWNER", status: "ACTIVE" },
        });
        if (ownerCount <= 1) {
          throw new ConflictException(
            "You are the last Owner of this organization. Transfer ownership before leaving.",
          );
        }
      }

      await tx.task.updateMany({
        where: { organizationId: orgId, assigneeId: userId },
        data: { assigneeId: null },
      });
      await tx.projectRoleAssignment.deleteMany({
        where: { userId, project: { organizationId: orgId } },
      });
      await tx.organizationMembership.delete({
        where: { id: membership.id },
      });
      const label = membership.user.name || membership.user.email;
      await tx.organizationAuditLog.create({
        data: {
          organizationId: orgId,
          actorId: userId,
          action: "MEMBER_LEFT",
          summary: `${label} left the organization`,
        },
      });
    });

    return { left: true };
  }
}
