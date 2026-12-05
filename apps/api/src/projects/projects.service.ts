import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import type {
  OrganizationRole,
  PredefinedProjectRoleKey,
  ProjectCapabilities,
  ProjectDetailDto,
  ProjectManagementDashboardDto,
  ProjectRole,
  ProjectRoleDefinitionDto,
  ProjectRoleTemplateKey,
  ProjectStatus,
  ProjectSummaryDto,
} from "@devcollab/shared";
import {
  CONTRIBUTOR_CAPABILITIES,
  PREDEFINED_PROJECT_ROLE_CATALOG,
  PREDEFINED_PROJECT_ROLE_MAP,
  PROJECT_CAPABILITY_KEYS,
  normalizeCapabilitiesObject,
  resolveEffectiveProjectAssignment,
} from "../authorization/authorization.constants";
import { canAssignProjectRole } from "../authorization/authorization.service";
import {
  emptyTaskSummary,
  toAuditLogEntryDto,
  toOrganizationMemberDto,
  toProjectDetailDto,
  toProjectRepositorySummaryDto,
  toProjectRoleDefinitionDto,
  toProjectSummaryDto,
} from "../common/mappers";
import {
  isPrismaUniqueError,
  optionalDescription,
  requireProjectKey,
  requireProjectName,
  requireProjectSlug,
} from "../common/validation";
import { DatabaseService } from "../database/database.service";
import { TasksService } from "../tasks/tasks.service";
import { AnalyticsCacheService } from "../analytics/analytics-cache.service";

@Injectable()
export class ProjectsService {
  constructor(
    private readonly db: DatabaseService,
    @Optional() private readonly tasks?: TasksService,
    @Optional() private readonly analyticsCache?: AnalyticsCacheService,
  ) {}

  private async attachRoleDefinitions<
    T extends {
      roleAssignments: Array<{
        roleDefinitionId?: string | null;
        roleDefinition?: {
          id: string;
          name: string;
          baseRole: ProjectRole;
          capabilities: unknown;
        } | null;
      }>;
    },
  >(projects: T[]): Promise<T[]> {
    const repo = this.db.prisma.projectRoleDefinition;
    if (!repo?.findMany) return projects;
    const defIds = new Set<string>();
    for (const p of projects) {
      for (const a of p.roleAssignments) {
        if (a.roleDefinitionId) defIds.add(a.roleDefinitionId);
      }
    }
    if (defIds.size === 0) return projects;
    const defs = await repo.findMany({
      where: { id: { in: [...defIds] } },
      select: { id: true, name: true, baseRole: true, capabilities: true },
    });
    const map = new Map(defs.map((d) => [d.id, d]));
    for (const p of projects) {
      for (const a of p.roleAssignments) {
        if (a.roleDefinitionId) {
          a.roleDefinition = map.get(a.roleDefinitionId) ?? null;
        }
      }
    }
    return projects;
  }

  private resolveTargetRoleSpec(
    body: {
      role?: unknown;
      roleKey?: unknown;
      roleDefinitionId?: unknown;
    },
    customDef: {
      id: string;
      name: string;
      baseRole: ProjectRole;
      capabilities: unknown;
    } | null,
  ): {
    role: ProjectRole;
    roleKey: PredefinedProjectRoleKey | "CUSTOM";
    roleLabel: string;
    roleDefinitionId: string | null;
    capabilities: ProjectCapabilities;
  } {
    if (customDef) {
      return {
        role: customDef.baseRole,
        roleKey: "CUSTOM",
        roleLabel: customDef.name,
        roleDefinitionId: customDef.id,
        capabilities: normalizeCapabilitiesObject(customDef.capabilities, CONTRIBUTOR_CAPABILITIES),
      };
    }

    if (typeof body?.roleKey === "string" && body.roleKey.trim()) {
      const keyRaw = body.roleKey.trim().toUpperCase() as PredefinedProjectRoleKey;
      const meta = PREDEFINED_PROJECT_ROLE_MAP.get(keyRaw);
      if (!meta) {
        throw new BadRequestException("Unsupported project role selected.");
      }
      return {
        role: meta.baseRole,
        roleKey: meta.key,
        roleLabel: meta.label,
        roleDefinitionId: null,
        capabilities: meta.capabilities,
      };
    }

    if (body?.role === "PROJECT_MANAGER" || body?.role === "DEVELOPER") {
      const key: PredefinedProjectRoleKey =
        body.role === "PROJECT_MANAGER" ? "PROJECT_MANAGER" : "SOFTWARE_DEVELOPER";
      const meta = PREDEFINED_PROJECT_ROLE_MAP.get(key)!;
      return {
        role: meta.baseRole,
        roleKey: meta.key,
        roleLabel: meta.label,
        roleDefinitionId: null,
        capabilities: meta.capabilities,
      };
    }

    throw new BadRequestException("Select a valid project role or custom role.");
  }

  private validateCustomRolePayload(
    actorOrgRole: OrganizationRole,
    body: {
      name?: unknown;
      description?: unknown;
      templateKey?: unknown;
      capabilities?: unknown;
    },
  ): {
    name: string;
    slug: string;
    description: string | null;
    templateKey: ProjectRoleTemplateKey;
    baseRole: ProjectRole;
    capabilities: ProjectCapabilities;
  } {
    if (typeof body?.name !== "string") {
      throw new BadRequestException("Custom role name is required.");
    }
    const name = body.name.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
    if (name.length < 2 || name.length > 48) {
      throw new BadRequestException("Custom role name must be between 2 and 48 characters.");
    }
    const slug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);
    if (!slug) {
      throw new BadRequestException("Custom role name must include alphanumeric characters.");
    }
    const description = optionalDescription(body?.description, 300);

    const rawTemplate =
      typeof body?.templateKey === "string" ? body.templateKey.trim().toUpperCase() : "CUSTOM";
    const allowedTemplates: ProjectRoleTemplateKey[] = [
      "VIEWER",
      "CONTRIBUTOR",
      "REVIEWER",
      "LEAD",
      "PROJECT_MANAGER",
      "CUSTOM",
    ];
    const templateKey: ProjectRoleTemplateKey = allowedTemplates.includes(
      rawTemplate as ProjectRoleTemplateKey,
    )
      ? (rawTemplate as ProjectRoleTemplateKey)
      : "CUSTOM";

    if (!body?.capabilities || typeof body.capabilities !== "object") {
      throw new BadRequestException("Explicit capabilities must be configured for a custom role.");
    }
    const rawCaps = body.capabilities as Record<string, unknown>;
    const capabilities: ProjectCapabilities = {
      viewProject: true,
      viewTaskSummaries: true,
      openAssignedTasks: Boolean(rawCaps.openAssignedTasks),
      manageTasks: Boolean(rawCaps.manageTasks),
      assignTasks: Boolean(rawCaps.assignTasks),
      reviewCode: Boolean(rawCaps.reviewCode),
      accessIde: Boolean(rawCaps.accessIde),
      collaborate: Boolean(rawCaps.collaborate),
      requestAi: Boolean(rawCaps.requestAi),
      initiateAiRuns: Boolean(rawCaps.initiateAiRuns),
      viewAnalytics: Boolean(rawCaps.viewAnalytics),
      manageSettings: Boolean(rawCaps.manageSettings),
    };

    for (const key of PROJECT_CAPABILITY_KEYS) {
      if (rawCaps[key] !== undefined && typeof rawCaps[key] !== "boolean") {
        throw new BadRequestException(`Capability "${key}" must be a boolean.`);
      }
    }

    const isOrgAdmin = actorOrgRole === "OWNER" || actorOrgRole === "ADMIN";
    const grantsPrivilegedCaps =
      capabilities.manageSettings ||
      capabilities.manageTasks ||
      capabilities.assignTasks ||
      capabilities.initiateAiRuns;

    if (!isOrgAdmin && grantsPrivilegedCaps) {
      throw new ForbiddenException(
        "Only organization Owners or Admins can grant manageSettings, manageTasks, assignTasks, or initiateAiRuns capabilities on custom roles.",
      );
    }

    // Even if a custom role is named "Owner" or "Admin", baseRole only confers project-level management
    // when explicit manageSettings capability is granted by an Owner/Admin; it never grants org authority.
    const baseRole: ProjectRole = capabilities.manageSettings ? "PROJECT_MANAGER" : "DEVELOPER";

    return { name, slug, description, templateKey, baseRole, capabilities };
  }

  getRoleCatalog() {
    return PREDEFINED_PROJECT_ROLE_CATALOG;
  }

  async listCustomRoles(orgId: string, projectId: string): Promise<ProjectRoleDefinitionDto[]> {
    if (!this.db.prisma.projectRoleDefinition?.findMany) return [];
    const project = await this.db.prisma.project.findFirst({
      where: { id: projectId, organizationId: orgId },
      select: { id: true },
    });
    if (!project) throw new NotFoundException("Project not found in this organization.");
    const rows = await this.db.prisma.projectRoleDefinition.findMany({
      where: { projectId },
      orderBy: [{ name: "asc" }],
      include: { _count: { select: { assignments: true } } },
    });
    return rows.map(toProjectRoleDefinitionDto);
  }

  async createCustomRole(
    actorUserId: string,
    actorOrgRole: OrganizationRole,
    orgId: string,
    projectId: string,
    body: { name?: unknown; description?: unknown; templateKey?: unknown; capabilities?: unknown },
  ): Promise<ProjectRoleDefinitionDto> {
    if (!this.db.prisma.projectRoleDefinition) {
      throw new ConflictException("Custom project roles table is unavailable.");
    }
    const spec = this.validateCustomRolePayload(actorOrgRole, body);

    try {
      const created = await this.db.prisma.$transaction(async (tx) => {
        const project = await tx.project.findFirst({
          where: { id: projectId, organizationId: orgId },
          select: { id: true, name: true },
        });
        if (!project) throw new NotFoundException("Project not found in this organization.");

        const row = await tx.projectRoleDefinition.create({
          data: {
            projectId,
            name: spec.name,
            slug: spec.slug,
            description: spec.description,
            templateKey: spec.templateKey,
            baseRole: spec.baseRole,
            capabilities: spec.capabilities as unknown as object,
            createdById: actorUserId,
          },
          include: { _count: { select: { assignments: true } } },
        });

        await tx.organizationAuditLog.create({
          data: {
            organizationId: orgId,
            projectId,
            actorId: actorUserId,
            action: "PROJECT_CUSTOM_ROLE_CREATED",
            summary: `Created custom project role "${spec.name}" on ${project.name}`,
          },
        });

        return row;
      });

      return toProjectRoleDefinitionDto(created);
    } catch (error) {
      if (isPrismaUniqueError(error)) {
        throw new ConflictException(`A custom role named "${spec.name}" already exists on this project.`);
      }
      throw error;
    }
  }

  async updateCustomRole(
    actorUserId: string,
    actorOrgRole: OrganizationRole,
    orgId: string,
    projectId: string,
    roleId: string,
    body: { name?: unknown; description?: unknown; templateKey?: unknown; capabilities?: unknown },
  ): Promise<ProjectRoleDefinitionDto> {
    const spec = this.validateCustomRolePayload(actorOrgRole, body);

    try {
      const updated = await this.db.prisma.$transaction(async (tx) => {
        const project = await tx.project.findFirst({
          where: { id: projectId, organizationId: orgId },
          select: { id: true, name: true },
        });
        if (!project) throw new NotFoundException("Project not found in this organization.");

        const existing = await tx.projectRoleDefinition.findFirst({
          where: { id: roleId, projectId },
        });
        if (!existing) throw new NotFoundException("Custom project role not found.");

        const isOrgAdmin = actorOrgRole === "OWNER" || actorOrgRole === "ADMIN";
        const existingCaps = normalizeCapabilitiesObject(existing.capabilities, CONTRIBUTOR_CAPABILITIES);
        if (
          !isOrgAdmin &&
          (existingCaps.manageSettings ||
            existingCaps.manageTasks ||
            existingCaps.assignTasks ||
            existingCaps.initiateAiRuns)
        ) {
          throw new ForbiddenException(
            "Only organization Owners or Admins can modify privileged custom roles.",
          );
        }

        const row = await tx.projectRoleDefinition.update({
          where: { id: roleId },
          data: {
            name: spec.name,
            slug: spec.slug,
            description: spec.description,
            templateKey: spec.templateKey,
            baseRole: spec.baseRole,
            capabilities: spec.capabilities as unknown as object,
          },
          include: { _count: { select: { assignments: true } } },
        });

        await tx.projectRoleAssignment.updateMany({
          where: { projectId, roleDefinitionId: roleId },
          data: {
            role: spec.baseRole,
            roleKey: "CUSTOM",
            roleLabel: spec.name,
            capabilities: spec.capabilities as unknown as object,
          },
        });

        await tx.organizationAuditLog.create({
          data: {
            organizationId: orgId,
            projectId,
            actorId: actorUserId,
            action: "PROJECT_CUSTOM_ROLE_UPDATED",
            summary: `Updated custom project role "${spec.name}" on ${project.name}`,
          },
        });

        return row;
      });

      return toProjectRoleDefinitionDto(updated);
    } catch (error) {
      if (isPrismaUniqueError(error)) {
        throw new ConflictException(`Another custom role named "${spec.name}" already exists on this project.`);
      }
      throw error;
    }
  }

  async deleteCustomRole(
    actorUserId: string,
    actorOrgRole: OrganizationRole,
    orgId: string,
    projectId: string,
    roleId: string,
    fallbackRoleKeyInput?: unknown,
  ): Promise<{ deleted: true; reassignedCount: number; fallbackRoleKey: PredefinedProjectRoleKey }> {
    const rawFallback =
      typeof fallbackRoleKeyInput === "string" && fallbackRoleKeyInput.trim()
        ? (fallbackRoleKeyInput.trim().toUpperCase() as PredefinedProjectRoleKey)
        : "SOFTWARE_DEVELOPER";
    const fallbackMeta = PREDEFINED_PROJECT_ROLE_MAP.get(rawFallback);
    if (!fallbackMeta) {
      throw new BadRequestException("Fallback role must be a valid predefined project role.");
    }
    const isOrgAdmin = actorOrgRole === "OWNER" || actorOrgRole === "ADMIN";
    if (!isOrgAdmin && fallbackMeta.baseRole === "PROJECT_MANAGER") {
      throw new ForbiddenException("Only organization Owners or Admins can reassign to Project Manager.");
    }

    return this.db.prisma.$transaction(async (tx) => {
      const project = await tx.project.findFirst({
        where: { id: projectId, organizationId: orgId },
        select: { id: true, name: true },
      });
      if (!project) throw new NotFoundException("Project not found in this organization.");

      const existing = await tx.projectRoleDefinition.findFirst({
        where: { id: roleId, projectId },
      });
      if (!existing) throw new NotFoundException("Custom project role not found.");

      const existingCaps = normalizeCapabilitiesObject(existing.capabilities, CONTRIBUTOR_CAPABILITIES);
      if (
        !isOrgAdmin &&
        (existingCaps.manageSettings ||
          existingCaps.manageTasks ||
          existingCaps.assignTasks ||
          existingCaps.initiateAiRuns)
      ) {
        throw new ForbiddenException(
          "Only organization Owners or Admins can delete privileged custom roles.",
        );
      }

      const reassigned = await tx.projectRoleAssignment.updateMany({
        where: { projectId, roleDefinitionId: roleId },
        data: {
          role: fallbackMeta.baseRole,
          roleKey: fallbackMeta.key,
          roleLabel: fallbackMeta.label,
          roleDefinitionId: null,
          capabilities: fallbackMeta.capabilities as unknown as object,
        },
      });

      await tx.projectRoleDefinition.delete({ where: { id: roleId } });

      await tx.organizationAuditLog.create({
        data: {
          organizationId: orgId,
          projectId,
          actorId: actorUserId,
          action: "PROJECT_CUSTOM_ROLE_DELETED",
          summary: `Deleted custom role "${existing.name}" on ${project.name} and reassigned ${reassigned.count} member(s) to ${fallbackMeta.label}`,
        },
      });

      return {
        deleted: true,
        reassignedCount: reassigned.count,
        fallbackRoleKey: fallbackMeta.key,
      };
    });
  }

  async listProjects(
    orgId: string,
    actorUserId: string,
    actorOrgRole: OrganizationRole,
    statusFilter?: string,
  ): Promise<ProjectSummaryDto[]> {
    const status: ProjectStatus | undefined =
      statusFilter === "ACTIVE" || statusFilter === "ARCHIVED" ? statusFilter : undefined;

    const projects = await this.db.prisma.project.findMany({
      where: { organizationId: orgId, ...(status ? { status } : {}) },
      orderBy: [{ status: "asc" }, { createdAt: "desc" }],
      include: {
        roleAssignments: {
          include: {
            user: { select: { id: true, name: true, email: true, image: true } },
          },
        },
      },
    });

    await this.attachRoleDefinitions(projects);
    return projects.map((project) => toProjectSummaryDto(project, actorUserId, actorOrgRole));
  }

  async createProject(
    actorUserId: string,
    actorOrgRole: OrganizationRole,
    orgId: string,
    body: {
      requestId?: unknown;
      name?: unknown;
      key?: unknown;
      description?: unknown;
      status?: unknown;
      projectManagerId?: unknown;
      allowSelfAssignUnassigned?: unknown;
      roleAssignments?: unknown;
    },
  ): Promise<ProjectDetailDto> {
    const requestId = typeof body.requestId === "string" ? body.requestId : null;
    if (requestId && !/^[a-f0-9-]{36}$/i.test(requestId)) throw new BadRequestException("Invalid project creation request.");
    const creationRequestId = requestId ? `${orgId}:${actorUserId}:${requestId}` : null;
    const findRetry = async () => creationRequestId ? this.db.prisma.project.findUnique({ where: { creationRequestId } }) : null;
    const retry = await findRetry();
    if (retry) return this.getProjectDetail(orgId, retry.id, actorUserId, actorOrgRole);
    const name = requireProjectName(body?.name);
    const key = requireProjectKey(body?.key);
    const description = optionalDescription(body?.description, 1000);
    const status: ProjectStatus = body?.status === "ARCHIVED" ? "ARCHIVED" : "ACTIVE";
    if (
      body?.allowSelfAssignUnassigned !== undefined &&
      typeof body.allowSelfAssignUnassigned !== "boolean"
    ) {
      throw new BadRequestException("allowSelfAssignUnassigned must be a boolean.");
    }
    const allowSelfAssignUnassigned = Boolean(body?.allowSelfAssignUnassigned);
    const baseSlug = requireProjectSlug(name, key);
    const requestedManagerId =
      typeof body?.projectManagerId === "string" && body.projectManagerId.trim()
        ? body.projectManagerId.trim()
        : actorUserId;

    const initialAssignments: Array<{ userId: string; roleKey: PredefinedProjectRoleKey }> = [];
    if (Array.isArray(body?.roleAssignments)) {
      for (const entry of body.roleAssignments) {
        if (!entry || typeof entry !== "object") continue;
        const uid = typeof (entry as Record<string, unknown>).userId === "string"
          ? ((entry as Record<string, unknown>).userId as string).trim()
          : "";
        if (!uid || uid === requestedManagerId) continue;
        const rawKey = typeof (entry as Record<string, unknown>).roleKey === "string"
          ? (((entry as Record<string, unknown>).roleKey as string).trim().toUpperCase() as PredefinedProjectRoleKey)
          : "SOFTWARE_DEVELOPER";
        if (!PREDEFINED_PROJECT_ROLE_MAP.has(rawKey)) {
          throw new BadRequestException("Unsupported initial project role selected.");
        }
        initialAssignments.push({ userId: uid, roleKey: rawKey });
      }
    }

    try {
      const project = await this.db.prisma.$transaction(async (tx) => {
        const existingKey = await tx.project.findUnique({
          where: { organizationId_key: { organizationId: orgId, key } },
          select: { id: true },
        });
        const existingSlug = await tx.project.findUnique({
          where: { organizationId_slug: { organizationId: orgId, slug: baseSlug } },
          select: { id: true },
        });
        const managerMembership = await tx.organizationMembership.findUnique({
          where: {
            organizationId_userId: { organizationId: orgId, userId: requestedManagerId },
          },
          select: { id: true, status: true },
        });

        if (existingKey) {
          throw new ConflictException(`Project key "${key}" already exists in this organization.`);
        }
        if (!managerMembership || managerMembership.status !== "ACTIVE") {
          throw new BadRequestException(
            "Selected project manager must be an active member of this organization.",
          );
        }

        const slug = existingSlug ? `${baseSlug}-${key.toLowerCase()}`.slice(0, 64) : baseSlug;
        const created = await tx.project.create({
          data: {
            organizationId: orgId,
            creationRequestId,
            name,
            key,
            slug,
            description,
            status,
            ...(allowSelfAssignUnassigned ? { allowSelfAssignUnassigned } : {}),
            archivedAt: status === "ARCHIVED" ? new Date() : null,
            createdById: actorUserId,
          },
        });

        const pmMeta = PREDEFINED_PROJECT_ROLE_MAP.get("PROJECT_MANAGER")!;
        await tx.projectRoleAssignment.create({
          data: {
            projectId: created.id,
            userId: requestedManagerId,
            role: "PROJECT_MANAGER",
            roleKey: pmMeta.key,
            roleLabel: pmMeta.label,
            capabilities: pmMeta.capabilities as unknown as object,
            assignedById: actorUserId,
          },
        });

        for (const extra of initialAssignments) {
          const memberCheck = await tx.organizationMembership.findUnique({
            where: { organizationId_userId: { organizationId: orgId, userId: extra.userId } },
            select: { status: true },
          });
          if (!memberCheck || memberCheck.status !== "ACTIVE") {
            throw new BadRequestException(
              "All assigned project members must be active members of this organization.",
            );
          }
          const meta = PREDEFINED_PROJECT_ROLE_MAP.get(extra.roleKey)!;
          await tx.projectRoleAssignment.create({
            data: {
              projectId: created.id,
              userId: extra.userId,
              role: meta.baseRole,
              roleKey: meta.key,
              roleLabel: meta.label,
              capabilities: meta.capabilities as unknown as object,
              assignedById: actorUserId,
            },
          });
        }

        await tx.organizationAuditLog.create({
          data: {
            organizationId: orgId,
            projectId: created.id,
            actorId: actorUserId,
            action: "PROJECT_CREATED",
            summary: `Created project ${name} (${key})`,
          },
        });

        return tx.project.findUniqueOrThrow({
          where: { id: created.id },
          include: {
            createdBy: { select: { id: true, name: true, email: true } },
            roleAssignments: {
              orderBy: [{ role: "asc" }, { createdAt: "asc" }],
              include: {
                user: { select: { id: true, name: true, email: true, image: true } },
              },
            },
          },
        });
      });

      return toProjectDetailDto(project, actorUserId, actorOrgRole);
    } catch (error) {
      if (isPrismaUniqueError(error)) {
        const retry = await findRetry();
        if (retry) return this.getProjectDetail(orgId, retry.id, actorUserId, actorOrgRole);
        throw new ConflictException("A project with this key or identifier already exists.");
      }
      throw error;
    }
  }

  async getProjectDetail(
    orgId: string,
    projectId: string,
    actorUserId: string,
    actorOrgRole: OrganizationRole,
  ): Promise<ProjectDetailDto> {
    const [project, taskSummary, recentTasks, repoSummaryRow] = await Promise.all([
      this.db.prisma.project.findFirst({
        where: { id: projectId, organizationId: orgId },
        include: {
          createdBy: { select: { id: true, name: true, email: true } },
          roleAssignments: {
            orderBy: [{ role: "asc" }, { createdAt: "asc" }],
            include: {
              user: { select: { id: true, name: true, email: true, image: true } },
            },
          },
        },
      }),
      this.tasks ? this.tasks.getProjectTaskSummary(orgId, projectId) : Promise.resolve(undefined),
      this.tasks ? this.tasks.listRecentProjectTasks(orgId, projectId, 5) : Promise.resolve(undefined),
      this.db.prisma.projectRepository?.findFirst({
        where: {
          organizationId: orgId,
          projectId,
          status: { not: "DISCONNECTED" },
        },
        orderBy: [{ connectedAt: "desc" }],
      }) ?? Promise.resolve(null),
    ]);
    if (!project) {
      throw new NotFoundException("Project not found in this organization.");
    }
    await this.attachRoleDefinitions([project]);
    return {
      ...toProjectDetailDto(project, actorUserId, actorOrgRole),
      ...(taskSummary ? { taskSummary } : {}),
      ...(recentTasks ? { recentTasks } : {}),
      repositorySummary: repoSummaryRow ? toProjectRepositorySummaryDto(repoSummaryRow) : null,
    };
  }

  async getManagementDashboard(
    orgId: string,
    projectId: string,
    actorUserId: string,
    actorOrgRole: OrganizationRole,
  ): Promise<ProjectManagementDashboardDto> {
    const [project, orgMembers, recentActivity, recentTaskActivity, customRoles] = await Promise.all([
      this.getProjectDetail(orgId, projectId, actorUserId, actorOrgRole),
      this.db.prisma.organizationMembership.findMany({
        where: { organizationId: orgId, status: "ACTIVE" },
        orderBy: [{ role: "asc" }, { joinedAt: "asc" }],
        include: {
          user: { select: { id: true, name: true, email: true, image: true } },
        },
      }),
      this.db.prisma.organizationAuditLog.findMany({
        where: { organizationId: orgId, projectId },
        orderBy: { createdAt: "desc" },
        take: 15,
        include: { actor: { select: { id: true, name: true, email: true } } },
      }),
      this.tasks ? this.tasks.listRecentTaskActivity(orgId, projectId, 12) : Promise.resolve([]),
      this.listCustomRoles(orgId, projectId),
    ]);

    const memberOrgRoleMap = new Map(orgMembers.map((m) => [m.userId, m.role]));
    const enrichedMembers = project.members.map((m) => {
      const mOrgRole = memberOrgRoleMap.get(m.userId);
      return {
        ...m,
        ...(mOrgRole ? { orgRole: mOrgRole } : {}),
        hasManagementAuthority:
          mOrgRole === "OWNER" ||
          mOrgRole === "ADMIN" ||
          m.role === "PROJECT_MANAGER" ||
          Boolean(m.capabilities?.manageSettings),
      };
    });

    const isOrgAdmin = actorOrgRole === "OWNER" || actorOrgRole === "ADMIN";
    return {
      project: { ...project, members: enrichedMembers },
      orgRole: actorOrgRole,
      canEditDetails: project.canManageProject,
      canArchiveOrRestore: isOrgAdmin,
      canAssignProjectManager: isOrgAdmin,
      canAssignDeveloper: project.canManageProject,
      orgMembers: orgMembers.map(toOrganizationMemberDto),
      recentActivity: recentActivity.map(toAuditLogEntryDto),
      taskSummary: project.taskSummary ?? emptyTaskSummary(),
      recentTaskActivity,
      customRoles,
      ...(project.currentUserCapabilities ? { actorCapabilities: project.currentUserCapabilities } : {}),
    };
  }

  async updateProject(
    actorUserId: string,
    actorOrgRole: OrganizationRole,
    orgId: string,
    projectId: string,
    body: {
      name?: unknown;
      key?: unknown;
      description?: unknown;
      allowDeveloperAiRuns?: unknown;
      allowSelfAssignUnassigned?: unknown;
    },
  ): Promise<ProjectDetailDto> {
    const isOrgAdmin = actorOrgRole === "OWNER" || actorOrgRole === "ADMIN";
    const policyOnly =
      (body?.allowDeveloperAiRuns !== undefined || body?.allowSelfAssignUnassigned !== undefined) &&
      body?.name === undefined &&
      body?.key === undefined &&
      body?.description === undefined;

    if (body?.allowDeveloperAiRuns !== undefined && typeof body.allowDeveloperAiRuns !== "boolean") {
      throw new BadRequestException("allowDeveloperAiRuns must be a boolean.");
    }
    if (
      body?.allowSelfAssignUnassigned !== undefined &&
      typeof body.allowSelfAssignUnassigned !== "boolean"
    ) {
      throw new BadRequestException("allowSelfAssignUnassigned must be a boolean.");
    }
    const allowDeveloperAiRuns =
      typeof body?.allowDeveloperAiRuns === "boolean" ? body.allowDeveloperAiRuns : undefined;
    const allowSelfAssignUnassigned =
      typeof body?.allowSelfAssignUnassigned === "boolean"
        ? body.allowSelfAssignUnassigned
        : undefined;

    const name = policyOnly ? undefined : requireProjectName(body?.name);
    const description =
      policyOnly || body?.description === undefined
        ? undefined
        : optionalDescription(body?.description, 1000);

    let keyUpdate: string | undefined;
    if (body?.key !== undefined) {
      const normalized = requireProjectKey(body.key);
      keyUpdate = normalized;
    }

    try {
      const updated = await this.db.prisma.$transaction(async (tx) => {
        const existing = await tx.project.findFirst({
          where: { id: projectId, organizationId: orgId },
        });
        if (!existing) throw new NotFoundException("Project not found in this organization.");
        if (keyUpdate && keyUpdate !== existing.key && !isOrgAdmin) {
          throw new ForbiddenException("Only organization owners or admins can change a project key.");
        }

        await tx.project.update({
          where: { id: projectId },
          data: {
            ...(name !== undefined ? { name } : {}),
            ...(description !== undefined ? { description } : {}),
            ...(keyUpdate ? { key: keyUpdate } : {}),
            ...(allowDeveloperAiRuns !== undefined ? { allowDeveloperAiRuns } : {}),
            ...(allowSelfAssignUnassigned !== undefined ? { allowSelfAssignUnassigned } : {}),
          },
        });

        await tx.organizationAuditLog.create({
          data: {
            organizationId: orgId,
            projectId,
            actorId: actorUserId,
            action: policyOnly ? "PROJECT_POLICY_UPDATED" : "PROJECT_UPDATED",
            summary: policyOnly
              ? `Updated task/AI policy settings on ${existing.name}`
              : `Updated settings for project ${name ?? existing.name}`,
          },
        });

        return tx.project.findUniqueOrThrow({
          where: { id: projectId },
          include: {
            createdBy: { select: { id: true, name: true, email: true } },
            roleAssignments: {
              orderBy: [{ role: "asc" }, { createdAt: "asc" }],
              include: {
                user: { select: { id: true, name: true, email: true, image: true } },
              },
            },
          },
        });
      });

      await this.attachRoleDefinitions([updated]);
      return toProjectDetailDto(updated, actorUserId, actorOrgRole);
    } catch (error) {
      if (isPrismaUniqueError(error)) {
        throw new ConflictException("Another project in this organization already uses that key.");
      }
      throw error;
    }
  }

  async setArchiveState(
    actorUserId: string,
    actorOrgRole: OrganizationRole,
    orgId: string,
    projectId: string,
    archive: boolean,
  ): Promise<ProjectDetailDto> {
    if (actorOrgRole !== "OWNER" && actorOrgRole !== "ADMIN") {
      throw new ForbiddenException("Only organization owners and admins can change project lifecycle.");
    }
    const project = await this.db.prisma.$transaction(async (tx) => {
      const existing = await tx.project.findFirst({
        where: { id: projectId, organizationId: orgId },
      });
      if (!existing) throw new NotFoundException("Project not found in this organization.");
      if (archive && existing.status === "ARCHIVED") {
        throw new ConflictException("This project is already archived.");
      }
      if (!archive && existing.status === "ACTIVE") {
        throw new ConflictException("This project is already active.");
      }

      const changedAt = new Date();
      await tx.project.update({
        where: { id: projectId },
        data: {
          status: archive ? "ARCHIVED" : "ACTIVE",
          archivedAt: archive ? changedAt : null,
        },
      });
      if (archive) {
        const scope = { organizationId: orgId, projectId };
        await tx.agentRun.updateMany({
          where: { ...scope, status: { in: ["QUEUED", "PLANNING", "AWAITING_APPROVAL", "RUNNING", "AWAITING_REVIEW"] } },
          data: { status: "CANCELLED", cancelRequestedAt: changedAt, completedAt: changedAt, workerId: null, leaseExpiresAt: null },
        });
        await tx.collabSession.updateMany({
          where: { ...scope, status: "ACTIVE" },
          data: { status: "CLOSED", closedAt: changedAt, closedById: actorUserId },
        });
        await tx.devWorkspace.updateMany({
          where: { ...scope, deletedAt: null, status: { in: ["READY", "ACTIVE", "CREATING"] } },
          data: { status: "SUSPENDED", suspendedAt: changedAt },
        });
      }

      await tx.organizationAuditLog.create({
        data: {
          organizationId: orgId,
          projectId,
          actorId: actorUserId,
          action: archive ? "PROJECT_ARCHIVED" : "PROJECT_RESTORED",
          summary: `${archive ? "Archived" : "Restored"} project ${existing.name} (${existing.key})`,
        },
      });

      return tx.project.findUniqueOrThrow({
        where: { id: projectId },
        include: {
          createdBy: { select: { id: true, name: true, email: true } },
          roleAssignments: {
            orderBy: [{ role: "asc" }, { createdAt: "asc" }],
            include: {
              user: { select: { id: true, name: true, email: true, image: true } },
            },
          },
        },
      });
    });

    this.analyticsCache?.invalidateProject(orgId, projectId);
    return toProjectDetailDto(project, actorUserId, actorOrgRole);
  }

  async permanentlyDeleteProject(
    actorUserId: string,
    actorOrgRole: OrganizationRole,
    orgId: string,
    projectId: string,
    confirmation: unknown,
  ): Promise<{ deleted: true }> {
    if (actorOrgRole !== "OWNER" && actorOrgRole !== "ADMIN") {
      throw new ForbiddenException("Only organization owners and admins can delete projects.");
    }
    await this.db.prisma.$transaction(async (tx) => {
      const project = await tx.project.findFirst({
        where: { id: projectId, organizationId: orgId },
        select: { name: true, key: true, status: true },
      });
      if (!project) throw new NotFoundException("Project not found in this organization.");
      if (project.status !== "ARCHIVED") throw new ConflictException("Archive this project before permanently deleting it.");
      if (confirmation !== project.name) throw new BadRequestException("Type the exact project name to confirm deletion.");
      const workspaces = await tx.devWorkspace.findMany({
        where: { organizationId: orgId, projectId },
        select: { id: true, workspacePathKey: true, collabSessions: { select: { id: true } } },
      });
      if (workspaces.length) {
        await tx.workspaceDeletionJob.createMany({
          skipDuplicates: true,
          data: workspaces.map((ws) => ({
            workspaceId: ws.id,
            pathKey: ws.workspacePathKey,
            collabSessionIds: ws.collabSessions.map((session) => session.id),
          })),
        });
      }
      const deletion = await tx.project.deleteMany({
        where: { id: projectId, organizationId: orgId, status: "ARCHIVED", name: project.name },
      });
      if (!deletion.count) throw new ConflictException("The project changed. Refresh before deleting it.");
      await tx.organizationAuditLog.create({
        data: {
          organizationId: orgId, actorId: actorUserId, action: "PROJECT_DELETED",
          summary: `Permanently deleted project ${project.name} (${project.key})`,
        },
      });
    });
    this.analyticsCache?.invalidateProject(orgId, projectId);
    return { deleted: true };
  }

  async assignRole(
    actorUserId: string,
    actorOrgRole: OrganizationRole,
    actorProjectRole: ProjectRole | null,
    orgId: string,
    projectId: string,
    body: {
      userId?: unknown;
      role?: unknown;
      roleKey?: unknown;
      roleDefinitionId?: unknown;
      canRunAi?: unknown;
    },
  ): Promise<ProjectDetailDto> {
    if (typeof body?.userId !== "string" || !body.userId.trim()) {
      throw new BadRequestException("Member selection is required.");
    }
    if (body?.canRunAi !== undefined && typeof body.canRunAi !== "boolean") {
      throw new BadRequestException("canRunAi must be a boolean.");
    }
    const targetUserId = body.userId.trim();
    const roleDefinitionId =
      typeof body?.roleDefinitionId === "string" && body.roleDefinitionId.trim()
        ? body.roleDefinitionId.trim()
        : null;

    const project = await this.db.prisma.$transaction(async (tx) => {
      const customDef =
        roleDefinitionId && (tx.projectRoleDefinition ?? this.db.prisma.projectRoleDefinition)
          ? await (tx.projectRoleDefinition ?? this.db.prisma.projectRoleDefinition).findFirst({
              where: { id: roleDefinitionId, projectId },
              select: { id: true, name: true, baseRole: true, capabilities: true },
            })
          : null;
      if (roleDefinitionId && !customDef) {
        throw new NotFoundException("Custom project role definition not found in this project.");
      }

      const spec = this.resolveTargetRoleSpec(body, customDef);
      const isViewerOnly = spec.roleKey === "VIEWER" || !spec.capabilities.accessIde;
      const requestedCanRunAi =
        isViewerOnly
          ? false
          : spec.role === "PROJECT_MANAGER" || spec.capabilities.initiateAiRuns
            ? true
            : typeof body?.canRunAi === "boolean"
              ? body.canRunAi
              : undefined;

      const targetMembership = await tx.organizationMembership.findUnique({
        where: { organizationId_userId: { organizationId: orgId, userId: targetUserId } },
        include: { user: { select: { id: true, name: true, email: true } } },
      });
      const existingAssignment = await tx.projectRoleAssignment.findUnique({
        where: { projectId_userId: { projectId, userId: targetUserId } },
        select: {
          role: true,
          roleKey: true,
          roleLabel: true,
          roleDefinitionId: true,
          capabilities: true,
          canRunAi: true,
        },
      });
      const existingProject = await tx.project.findFirst({
        where: { id: projectId, organizationId: orgId },
        select: { id: true, name: true },
      });

      if (!existingProject) throw new NotFoundException("Project not found in this organization.");
      if (!targetMembership || targetMembership.status !== "ACTIVE") {
        throw new BadRequestException(
          "User must be an active member of this organization to receive a project role.",
        );
      }

      const existingResolved = existingAssignment
        ? resolveEffectiveProjectAssignment({
            orgRole: "MEMBER",
            assignment: existingAssignment,
          })
        : null;

      if (
        !canAssignProjectRole(
          actorOrgRole,
          actorProjectRole,
          spec.role,
          existingAssignment?.role ?? null,
          spec.capabilities,
          existingResolved?.assignedCapabilities ?? null,
        )
      ) {
        throw new ForbiddenException(
          "You do not have permission to assign or change this project role or capability set.",
        );
      }

      await tx.projectRoleAssignment.upsert({
        where: { projectId_userId: { projectId, userId: targetUserId } },
        update: {
          role: spec.role,
          roleKey: spec.roleKey,
          roleLabel: spec.roleLabel,
          roleDefinitionId: spec.roleDefinitionId,
          capabilities: spec.capabilities as unknown as object,
          assignedById: actorUserId,
          ...(requestedCanRunAi !== undefined ? { canRunAi: requestedCanRunAi } : {}),
        },
        create: {
          projectId,
          userId: targetUserId,
          role: spec.role,
          roleKey: spec.roleKey,
          roleLabel: spec.roleLabel,
          roleDefinitionId: spec.roleDefinitionId,
          capabilities: spec.capabilities as unknown as object,
          canRunAi: requestedCanRunAi ?? false,
          assignedById: actorUserId,
        },
      });

      const label = targetMembership.user.name || targetMembership.user.email;
      await tx.organizationAuditLog.create({
        data: {
          organizationId: orgId,
          projectId,
          actorId: actorUserId,
          action: "PROJECT_ROLE_UPDATED",
          summary: `Assigned ${label} as ${spec.roleLabel} on ${existingProject.name}`,
        },
      });

      return tx.project.findUniqueOrThrow({
        where: { id: projectId },
        include: {
          createdBy: { select: { id: true, name: true, email: true } },
          roleAssignments: {
            orderBy: [{ role: "asc" }, { createdAt: "asc" }],
            include: {
              user: { select: { id: true, name: true, email: true, image: true } },
            },
          },
        },
      });
    });

    await this.attachRoleDefinitions([project]);
    return toProjectDetailDto(project, actorUserId, actorOrgRole);
  }

  async removeRole(
    actorUserId: string,
    actorOrgRole: OrganizationRole,
    actorProjectRole: ProjectRole | null,
    orgId: string,
    projectId: string,
    targetUserId: string,
  ): Promise<ProjectDetailDto> {
    const project = await this.db.prisma.$transaction(async (tx) => {
      const existingAssignment = await tx.projectRoleAssignment.findUnique({
        where: { projectId_userId: { projectId, userId: targetUserId } },
        include: { user: { select: { name: true, email: true } } },
      });
      const existingProject = await tx.project.findFirst({
        where: { id: projectId, organizationId: orgId },
        select: { id: true, name: true },
      });

      if (!existingProject) throw new NotFoundException("Project not found in this organization.");
      if (!existingAssignment) {
        throw new NotFoundException("Project role assignment not found.");
      }

      const existingCaps = existingAssignment.capabilities
        ? normalizeCapabilitiesObject(existingAssignment.capabilities, CONTRIBUTOR_CAPABILITIES)
        : null;
      const isPrivilegedTarget =
        existingAssignment.role === "PROJECT_MANAGER" ||
        Boolean(existingCaps?.manageSettings) ||
        Boolean(existingCaps?.manageTasks) ||
        Boolean(existingCaps?.assignTasks);

      const isOrgAdmin = actorOrgRole === "OWNER" || actorOrgRole === "ADMIN";
      if (!isOrgAdmin && !(actorProjectRole === "PROJECT_MANAGER" && !isPrivilegedTarget)) {
        throw new ForbiddenException("You cannot remove this project role assignment.");
      }

      await tx.projectRoleAssignment.delete({
        where: { id: existingAssignment.id },
      });

      const label = existingAssignment.user.name || existingAssignment.user.email;
      await tx.organizationAuditLog.create({
        data: {
          organizationId: orgId,
          projectId,
          actorId: actorUserId,
          action: "PROJECT_ROLE_REMOVED",
          summary: `Removed ${label}'s project role on ${existingProject.name}`,
        },
      });

      return tx.project.findUniqueOrThrow({
        where: { id: projectId },
        include: {
          createdBy: { select: { id: true, name: true, email: true } },
          roleAssignments: {
            orderBy: [{ role: "asc" }, { createdAt: "asc" }],
            include: {
              user: { select: { id: true, name: true, email: true, image: true } },
            },
          },
        },
      });
    });

    return toProjectDetailDto(project, actorUserId, actorOrgRole);
  }
}
