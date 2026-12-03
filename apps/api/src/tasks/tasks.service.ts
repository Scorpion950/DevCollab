import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { AnalyticsCacheService } from "../analytics/analytics-cache.service";
import type {
  MyTaskItemDto,
  MyTasksResponseDto,
  OrganizationRole,
  ProjectCapabilities,
  ProjectTaskSummaryDto,
  ProjectTasksListResponseDto,
  TaskActivityDto,
  TaskActivityType,
  TaskCommentDto,
  TaskDetailDto,
  TaskPriority,
  TaskStatus,
  TaskSummaryDto,
  TaskUserRef,
} from "@devcollab/shared";
import {
  CONTRIBUTOR_CAPABILITIES,
  OWNER_OR_ADMIN_CAPABILITIES,
  resolveEffectiveProjectAssignment,
  type ProjectContext,
} from "../authorization/authorization.constants";
import { AuthorizationService } from "../authorization/authorization.service";
import {
  emptyTaskSummary,
  toLinkedPullRequestRefDto,
  toOrganizationMemberDto,
  toProjectDetailDto,
  toTaskActivityDto,
  toTaskCommentDto,
  toTaskSummaryDto,
} from "../common/mappers";
import { toAgentRunSummaryDto } from "../ai/ai.mappers";
import {
  normalizeTaskLabels,
  optionalDueDate,
  optionalTaskDescription,
  parseTaskPriority,
  parseTaskStatus,
  requireCommentBody,
  requireTaskTitle,
} from "../common/validation";
import { DatabaseService } from "../database/database.service";

const STATUS_LABELS: Record<TaskStatus, string> = {
  BACKLOG: "Backlog",
  TODO: "Todo",
  IN_PROGRESS: "In Progress",
  IN_REVIEW: "In Review",
  DONE: "Done",
};

const PRIORITY_LABELS: Record<TaskPriority, string> = {
  URGENT: "Urgent",
  HIGH: "High",
  MEDIUM: "Medium",
  LOW: "Low",
};

const USER_SELECT = { id: true, name: true, email: true, image: true } as const;

function actorLabel(user: { name: string | null; email: string } | null | undefined): string {
  return user?.name?.trim() || user?.email || "A teammate";
}

function sameStringArray(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((item, idx) => item === b[idx]);
}

export type TaskAccessActor =
  | boolean
  | {
      canManage?: boolean;
      canRunAi?: boolean;
      capabilities?: ProjectCapabilities;
      projectContext?: ProjectContext;
    };

function resolveTaskActorCaps(actor: TaskAccessActor): ProjectCapabilities {
  if (typeof actor === "boolean") {
    return actor ? { ...OWNER_OR_ADMIN_CAPABILITIES } : { ...CONTRIBUTOR_CAPABILITIES };
  }
  const caps = actor.projectContext?.capabilities ?? actor.capabilities;
  if (caps) return caps;
  const fallback: ProjectCapabilities = actor.canManage
    ? { ...OWNER_OR_ADMIN_CAPABILITIES }
    : { ...CONTRIBUTOR_CAPABILITIES };
  if (actor.canRunAi) fallback.initiateAiRuns = true;
  return fallback;
}

function computeTaskAccessFlags(input: {
  actorUserId: string;
  caps: ProjectCapabilities;
  assigneeId: string | null;
  projectStatus: "ACTIVE" | "ARCHIVED";
  archivedAt: Date | null;
  allowSelfAssignUnassigned?: boolean;
}): {
  canOpenDetail: boolean;
  canEditTask: boolean;
  canAssignTask: boolean;
  canClaimTask: boolean;
  canManageTask: boolean;
  canArchiveTask: boolean;
  canRunAi: boolean;
  accessReason: string | null;
} {
  const isAssignee = input.assigneeId !== null && input.assigneeId === input.actorUserId;
  const isProjectActive = input.projectStatus === "ACTIVE";
  const isTaskActive = isProjectActive && input.archivedAt === null;

  const canManageTask = Boolean(input.caps.manageTasks);
  const canAssignTask = isTaskActive && Boolean(input.caps.assignTasks || input.caps.manageTasks);
  const canOpenDetail = Boolean(
    canManageTask ||
      input.caps.assignTasks ||
      (input.caps.openAssignedTasks && isAssignee),
  );
  const canEditTask =
    isTaskActive &&
    Boolean(canManageTask || (input.caps.openAssignedTasks && isAssignee));
  const canClaimTask =
    isTaskActive &&
    input.assigneeId === null &&
    Boolean(input.allowSelfAssignUnassigned) &&
    Boolean(input.caps.openAssignedTasks);
  const canArchiveTask = isProjectActive && canManageTask;
  const canRunAi =
    isTaskActive &&
    Boolean(input.caps.initiateAiRuns) &&
    canOpenDetail;

  let accessReason: string | null = null;
  if (!canOpenDetail) {
    if (!input.caps.openAssignedTasks) {
      accessReason = "Your project role permits viewing shared task summaries only.";
    } else if (input.assigneeId === null) {
      accessReason = input.allowSelfAssignUnassigned
        ? "Unassigned task — claim this task or ask a manager to assign it before opening."
        : "Unassigned task — project managers or owners must assign it before developers can open details.";
    } else {
      accessReason = "Full task details and actions are restricted to the assignee and project managers.";
    }
  }

  return {
    canOpenDetail,
    canEditTask,
    canAssignTask,
    canClaimTask,
    canManageTask,
    canArchiveTask,
    canRunAi,
    accessReason,
  };
}

@Injectable()
export class TasksService {
  constructor(
    private readonly db: DatabaseService,
    private readonly authz: AuthorizationService,
    @Optional() private readonly analyticsCache?: AnalyticsCacheService,
  ) {}

  async getProjectTaskSummary(orgId: string, projectId: string): Promise<ProjectTaskSummaryDto> {
    const now = new Date();
    const [statusGroups, priorityGroups, overdue, unassigned, archived] = await Promise.all([
      this.db.prisma.task.groupBy({
        by: ["status"],
        where: { organizationId: orgId, projectId, archivedAt: null },
        _count: { _all: true },
      }),
      this.db.prisma.task.groupBy({
        by: ["priority"],
        where: { organizationId: orgId, projectId, archivedAt: null },
        _count: { _all: true },
      }),
      this.db.prisma.task.count({
        where: {
          organizationId: orgId,
          projectId,
          archivedAt: null,
          status: { not: "DONE" },
          dueDate: { lt: now },
        },
      }),
      this.db.prisma.task.count({
        where: {
          organizationId: orgId,
          projectId,
          archivedAt: null,
          assigneeId: null,
        },
      }),
      this.db.prisma.task.count({
        where: {
          organizationId: orgId,
          projectId,
          archivedAt: { not: null },
        },
      }),
    ]);

    const summary = emptyTaskSummary();
    for (const row of statusGroups) {
      const count = row._count._all;
      summary.totalActive += count;
      if (row.status === "BACKLOG") summary.backlog = count;
      else if (row.status === "TODO") summary.todo = count;
      else if (row.status === "IN_PROGRESS") summary.inProgress = count;
      else if (row.status === "IN_REVIEW") summary.inReview = count;
      else if (row.status === "DONE") summary.done = count;
    }
    for (const row of priorityGroups) {
      summary.priorityBreakdown[row.priority] = row._count._all;
    }
    summary.overdue = overdue;
    summary.unassigned = unassigned;
    summary.archived = archived;
    return summary;
  }

  async listRecentProjectTasks(
    orgId: string,
    projectId: string,
    take = 5,
  ): Promise<TaskSummaryDto[]> {
    const rows = await this.db.prisma.task.findMany({
      where: { organizationId: orgId, projectId, archivedAt: null },
      orderBy: [{ updatedAt: "desc" }],
      take,
      include: {
        assignee: { select: USER_SELECT },
        creator: { select: USER_SELECT },
        _count: { select: { comments: true } },
      },
    });
    return rows.map(toTaskSummaryDto);
  }

  async listRecentTaskActivity(
    orgId: string,
    projectId: string,
    take = 12,
  ): Promise<TaskActivityDto[]> {
    const rows = await this.db.prisma.taskActivity.findMany({
      where: {
        projectId,
        project: { organizationId: orgId },
      },
      orderBy: [{ createdAt: "desc" }],
      take,
      include: { actor: { select: USER_SELECT } },
    });
    return rows.map(toTaskActivityDto);
  }

  async listProjectTasks(
    orgId: string,
    projectId: string,
    actorUserId: string,
    actorOrgRole: OrganizationRole,
    query: {
      search?: string;
      status?: string;
      priority?: string;
      assigneeId?: string;
      overdue?: string;
      mine?: string;
      archived?: string;
      sort?: string;
      page?: string;
      limit?: string;
    },
    actorAccess?: TaskAccessActor,
  ): Promise<ProjectTasksListResponseDto> {
    const caps =
      actorAccess !== undefined
        ? resolveTaskActorCaps(actorAccess)
        : actorOrgRole === "OWNER" || actorOrgRole === "ADMIN"
          ? { ...OWNER_OR_ADMIN_CAPABILITIES }
          : { ...CONTRIBUTOR_CAPABILITIES };

    const showArchived = query.archived === "true";
    if (showArchived && !caps.manageTasks) {
      throw new ForbiddenException(
        "Archived tasks can only be inspected by organization owners, admins, or project managers.",
      );
    }

    const where: Record<string, unknown> = {
      organizationId: orgId,
      projectId,
      archivedAt: showArchived ? { not: null } : null,
    };

    if (query.status && query.status !== "ALL") {
      where.status = parseTaskStatus(query.status);
    }
    if (query.priority && query.priority !== "ALL") {
      where.priority = parseTaskPriority(query.priority);
    }
    if (query.mine === "true") {
      where.assigneeId = actorUserId;
    } else if (query.assigneeId === "UNASSIGNED") {
      where.assigneeId = null;
    } else if (query.assigneeId && query.assigneeId !== "ALL") {
      where.assigneeId = query.assigneeId.trim();
    }
    if (query.overdue === "true") {
      where.status = where.status ?? { not: "DONE" };
      where.dueDate = { lt: new Date() };
    }
    const q = query.search?.trim();
    if (q) {
      const searchClauses: Array<Record<string, unknown>> = [
        { title: { contains: q, mode: "insensitive" } },
        { identifier: { contains: q, mode: "insensitive" } },
      ];
      if (caps.manageTasks) {
        searchClauses.push({ description: { contains: q, mode: "insensitive" } });
      } else {
        searchClauses.push({
          AND: [
            { assigneeId: actorUserId },
            { description: { contains: q, mode: "insensitive" } },
          ],
        });
      }
      where.OR = searchClauses;
    }

    const page = Math.max(1, Number.parseInt(query.page ?? "1", 10) || 1);
    const pageSize = Math.min(200, Math.max(1, Number.parseInt(query.limit ?? "100", 10) || 100));
    const skip = (page - 1) * pageSize;

    const orderBy =
      query.sort === "oldest"
        ? [{ createdAt: "asc" as const }]
        : query.sort === "newest"
          ? [{ createdAt: "desc" as const }]
          : query.sort === "dueDate"
            ? [{ dueDate: { sort: "asc" as const, nulls: "last" as const } }, { priority: "asc" as const }]
            : [{ priority: "asc" as const }, { updatedAt: "desc" as const }, { sequenceNumber: "desc" as const }];

    const [project, orgMembers, total, tasks, summary] = await Promise.all([
      this.db.prisma.project.findFirst({
        where: { id: projectId, organizationId: orgId },
        include: {
          createdBy: { select: { id: true, name: true, email: true } },
          roleAssignments: {
            orderBy: [{ role: "asc" }, { createdAt: "asc" }],
            include: { user: { select: USER_SELECT } },
          },
        },
      }),
      this.db.prisma.organizationMembership.findMany({
        where: { organizationId: orgId, status: "ACTIVE" },
        orderBy: [{ role: "asc" }, { joinedAt: "asc" }],
        include: { user: { select: USER_SELECT } },
      }),
      this.db.prisma.task.count({ where: where as never }),
      this.db.prisma.task.findMany({
        where: where as never,
        orderBy,
        skip,
        take: pageSize,
        include: {
          assignee: { select: USER_SELECT },
          creator: { select: USER_SELECT },
          _count: { select: { comments: true } },
        },
      }),
      this.getProjectTaskSummary(orgId, projectId),
    ]);

    if (!project) {
      throw new NotFoundException("Project not found in this organization.");
    }

    const projectDto = toProjectDetailDto(project, actorUserId, actorOrgRole);
    const effectiveCaps =
      actorAccess !== undefined
        ? caps
        : (projectDto.currentUserCapabilities ?? caps);

    const items: TaskSummaryDto[] = tasks.map((task) => {
      const access = computeTaskAccessFlags({
        actorUserId,
        caps: effectiveCaps,
        assigneeId: task.assigneeId,
        projectStatus: project.status,
        archivedAt: task.archivedAt,
        allowSelfAssignUnassigned: Boolean(project.allowSelfAssignUnassigned),
      });
      return {
        ...toTaskSummaryDto(task),
        canOpenDetail: access.canOpenDetail,
        canEditTask: access.canEditTask,
        canAssignTask: access.canAssignTask,
        canClaimTask: access.canClaimTask,
        accessReason: access.accessReason,
      };
    });

    return {
      project: projectDto,
      orgMembers: orgMembers.map(toOrganizationMemberDto),
      items,
      total,
      page,
      pageSize,
      summary,
    };
  }

  async createTask(
    actorUserId: string,
    actorAccess: TaskAccessActor,
    orgId: string,
    projectId: string,
    body: {
      title?: unknown;
      description?: unknown;
      status?: unknown;
      priority?: unknown;
      assigneeId?: unknown;
      dueDate?: unknown;
      labels?: unknown;
    },
  ): Promise<TaskDetailDto> {
    const caps = resolveTaskActorCaps(actorAccess);
    if (!caps.manageTasks) {
      throw new ForbiddenException(
        "Creating tasks requires task management permission (Owner, Admin, Project Manager, or Technical Lead).",
      );
    }
    const title = requireTaskTitle(body?.title);
    const description = optionalTaskDescription(body?.description);
    const status = parseTaskStatus(body?.status, "TODO");
    const priority = parseTaskPriority(body?.priority, "MEDIUM");
    const dueDate = optionalDueDate(body?.dueDate);
    const labels = normalizeTaskLabels(body?.labels);
    const assigneeId =
      typeof body?.assigneeId === "string" && body.assigneeId.trim() ? body.assigneeId.trim() : null;

    const [project, actor, assigneeMember] = await Promise.all([
      this.db.prisma.project.findFirst({
        where: { id: projectId, organizationId: orgId },
        select: { id: true, status: true, key: true },
      }),
      this.db.prisma.user.findUnique({
        where: { id: actorUserId },
        select: { name: true, email: true },
      }),
      assigneeId
        ? this.db.prisma.organizationMembership.findUnique({
            where: { organizationId_userId: { organizationId: orgId, userId: assigneeId } },
            select: { status: true },
          })
        : Promise.resolve(null),
    ]);

    if (!project) {
      throw new NotFoundException("Project not found in this organization.");
    }
    if (project.status === "ARCHIVED") {
      throw new ConflictException("This project is archived. Restore it before creating tasks.");
    }
    if (assigneeId && (!assigneeMember || assigneeMember.status !== "ACTIVE")) {
      throw new BadRequestException("Assignee must be an active member of this organization.");
    }

    const createdId = await this.db.prisma.$transaction(async (tx) => {
      const updatedProject = await tx.project.update({
        where: { id: projectId },
        data: { nextTaskNumber: { increment: 1 } },
        select: { key: true, nextTaskNumber: true },
      });
      const sequenceNumber = updatedProject.nextTaskNumber - 1;
      const identifier = `${updatedProject.key}-${String(sequenceNumber).padStart(3, "0")}`;
      const now = new Date();

      const task = await tx.task.create({
        data: {
          organizationId: orgId,
          projectId,
          sequenceNumber,
          identifier,
          title,
          description,
          status,
          priority,
          assigneeId,
          creatorId: actorUserId,
          dueDate,
          labels,
          completedAt: status === "DONE" ? now : null,
        },
        select: { id: true },
      });

      const who = actorLabel(actor);
      await tx.taskActivity.create({
        data: {
          taskId: task.id,
          projectId,
          actorId: actorUserId,
          eventType: "TASK_CREATED",
          newValue: STATUS_LABELS[status],
          summary: `${who} created ${identifier}`,
        },
      });

      await tx.organizationAuditLog.create({
        data: {
          organizationId: orgId,
          projectId,
          actorId: actorUserId,
          action: "TASK_CREATED",
          summary: `Created task ${identifier}: ${title}`,
        },
      });

      return task.id;
    });

    this.analyticsCache?.invalidateProject(orgId, projectId);
    return this.getTaskDetail(orgId, projectId, createdId, actorUserId, actorAccess);
  }

  async getTaskDetail(
    orgId: string,
    projectId: string,
    taskId: string,
    actorUserId: string,
    actorAccess: TaskAccessActor,
    canRunAi = false,
  ): Promise<TaskDetailDto> {
    const caps = resolveTaskActorCaps(actorAccess);
    const effectiveCanRunAi = Boolean(canRunAi || caps.initiateAiRuns);

    const [task, linkedPrRows, latestRunRow] = await Promise.all([
      this.db.prisma.task.findFirst({
        where: { id: taskId, projectId, organizationId: orgId },
        include: {
          project: {
            select: { name: true, key: true, status: true, allowSelfAssignUnassigned: true },
          },
          assignee: { select: USER_SELECT },
          creator: { select: USER_SELECT },
          _count: { select: { comments: true } },
          comments: {
            orderBy: [{ createdAt: "asc" }],
            include: { author: { select: USER_SELECT } },
          },
          activities: {
            orderBy: [{ createdAt: "desc" }],
            take: 100,
            include: { actor: { select: USER_SELECT } },
          },
        },
      }),
      this.db.prisma.taskPullRequestLink
        ? this.db.prisma.taskPullRequestLink.findMany({
            where: {
              organizationId: orgId,
              projectId,
              taskId,
              pullRequest: { projectRepository: { status: "CONNECTED" } },
            },
            orderBy: [{ createdAt: "desc" }],
            include: {
              pullRequest: {
                include: {
                  projectRepository: { select: { fullName: true } },
                },
              },
            },
          })
        : Promise.resolve([]),
      this.db.prisma.agentRun
        ? this.db.prisma.agentRun.findFirst({
            where: { organizationId: orgId, projectId, taskId },
            orderBy: [{ createdAt: "desc" }],
            include: {
              triggeredBy: { select: USER_SELECT },
              usageRecords: true,
            },
          })
        : Promise.resolve(null),
    ]);

    if (!task) {
      throw new NotFoundException("Task not found in this project.");
    }

    const access = computeTaskAccessFlags({
      actorUserId,
      caps,
      assigneeId: task.assigneeId,
      projectStatus: task.project.status,
      archivedAt: task.archivedAt,
      allowSelfAssignUnassigned: Boolean(task.project.allowSelfAssignUnassigned),
    });

    if (!access.canOpenDetail) {
      throw new ForbiddenException(
        access.accessReason ??
          "Full task details are restricted to the assignee, project managers, or admins.",
      );
    }

    return {
      ...toTaskSummaryDto(task),
      canOpenDetail: true,
      description: task.description,
      projectStatus: task.project.status,
      projectName: task.project.name,
      projectKey: task.project.key,
      canEditTask: access.canEditTask,
      canArchiveTask: access.canArchiveTask,
      canAssignTask: access.canAssignTask,
      canClaimTask: access.canClaimTask,
      canChangeStatus: access.canEditTask,
      canRunAi: effectiveCanRunAi && access.canOpenDetail,
      latestAgentRun: latestRunRow ? toAgentRunSummaryDto(latestRunRow) : null,
      comments: task.comments.map((c) => toTaskCommentDto(c, actorUserId, access.canManageTask)),
      activities: task.activities.map(toTaskActivityDto),
      linkedPullRequests: linkedPrRows.map(toLinkedPullRequestRefDto),
    };
  }

  async updateTask(
    actorUserId: string,
    actorAccess: TaskAccessActor,
    orgId: string,
    projectId: string,
    taskId: string,
    body: {
      title?: unknown;
      description?: unknown;
      status?: unknown;
      priority?: unknown;
      assigneeId?: unknown;
      dueDate?: unknown;
      labels?: unknown;
    },
  ): Promise<TaskDetailDto> {
    const caps = resolveTaskActorCaps(actorAccess);
    const hasTitle = body?.title !== undefined;
    const hasDescription = body?.description !== undefined;
    const hasStatus = body?.status !== undefined;
    const hasPriority = body?.priority !== undefined;
    const hasAssignee = body?.assigneeId !== undefined;
    const hasDueDate = body?.dueDate !== undefined;
    const hasLabels = body?.labels !== undefined;

    if (
      !hasTitle &&
      !hasDescription &&
      !hasStatus &&
      !hasPriority &&
      !hasAssignee &&
      !hasDueDate &&
      !hasLabels
    ) {
      throw new BadRequestException("Provide at least one field to update.");
    }

    const nextTitle = hasTitle ? requireTaskTitle(body.title) : undefined;
    const nextDescription = hasDescription ? optionalTaskDescription(body.description) : undefined;
    const nextStatus = hasStatus ? parseTaskStatus(body.status) : undefined;
    const nextPriority = hasPriority ? parseTaskPriority(body.priority) : undefined;
    const nextDueDate = hasDueDate ? optionalDueDate(body.dueDate) : undefined;
    const nextLabels = hasLabels ? normalizeTaskLabels(body.labels) : undefined;
    const nextAssigneeId = hasAssignee
      ? typeof body.assigneeId === "string" && body.assigneeId.trim()
        ? body.assigneeId.trim()
        : null
      : undefined;

    await this.db.prisma.$transaction(async (tx) => {
      const existing = await tx.task.findFirst({
        where: { id: taskId, projectId, organizationId: orgId },
        include: {
          project: { select: { status: true } },
          assignee: { select: { id: true, name: true, email: true } },
        },
      });
      if (!existing) {
        throw new NotFoundException("Task not found in this project.");
      }
      if (existing.project.status === "ARCHIVED") {
        throw new ConflictException("This project is archived. Restore it before updating tasks.");
      }
      if (existing.archivedAt !== null) {
        throw new ConflictException("This task is archived. Restore it before editing.");
      }

      const isAssignee = existing.assigneeId !== null && existing.assigneeId === actorUserId;
      const canModifyThisTask =
        caps.manageTasks ||
        (caps.openAssignedTasks && isAssignee) ||
        (caps.assignTasks &&
          hasAssignee &&
          !hasTitle &&
          !hasDescription &&
          !hasStatus &&
          !hasPriority &&
          !hasDueDate &&
          !hasLabels);
      if (!canModifyThisTask) {
        throw new ForbiddenException(
          "You do not have permission to edit or update this task unless it is assigned to you or you hold task management permission.",
        );
      }
      if (hasAssignee && nextAssigneeId !== existing.assigneeId && !caps.assignTasks && !caps.manageTasks) {
        throw new ForbiddenException(
          "Assigning or reassigning tasks requires task assignment or management permission.",
        );
      }

      let nextAssigneeUser: { id: string; name: string | null; email: string } | null = null;
      if (nextAssigneeId !== undefined && nextAssigneeId !== null) {
        const membership = await tx.organizationMembership.findUnique({
          where: { organizationId_userId: { organizationId: orgId, userId: nextAssigneeId } },
          include: { user: { select: { id: true, name: true, email: true } } },
        });
        if (!membership || membership.status !== "ACTIVE") {
          throw new BadRequestException("Assignee must be an active member of this organization.");
        }
        nextAssigneeUser = membership.user;
      }

      const actor = await tx.user.findUnique({
        where: { id: actorUserId },
        select: { name: true, email: true },
      });
      const who = actorLabel(actor);

      let completedAtUpdate: Date | null | undefined;
      if (nextStatus !== undefined && nextStatus !== existing.status) {
        if (nextStatus === "DONE") completedAtUpdate = new Date();
        else if (existing.status === "DONE") completedAtUpdate = null;
      }

      await tx.task.update({
        where: { id: existing.id },
        data: {
          ...(nextTitle !== undefined ? { title: nextTitle } : {}),
          ...(nextDescription !== undefined ? { description: nextDescription } : {}),
          ...(nextStatus !== undefined ? { status: nextStatus } : {}),
          ...(nextPriority !== undefined ? { priority: nextPriority } : {}),
          ...(nextAssigneeId !== undefined ? { assigneeId: nextAssigneeId } : {}),
          ...(nextDueDate !== undefined ? { dueDate: nextDueDate } : {}),
          ...(nextLabels !== undefined ? { labels: nextLabels } : {}),
          ...(completedAtUpdate !== undefined ? { completedAt: completedAtUpdate } : {}),
        },
      });

      const events: Array<{
        taskId: string;
        projectId: string;
        actorId: string;
        eventType: TaskActivityType;
        field: string;
        oldValue: string | null;
        newValue: string | null;
        summary: string;
      }> = [];

      if (nextTitle !== undefined && nextTitle !== existing.title) {
        events.push({
          taskId: existing.id,
          projectId,
          actorId: actorUserId,
          eventType: "TITLE_UPDATED",
          field: "title",
          oldValue: existing.title.slice(0, 80),
          newValue: nextTitle.slice(0, 80),
          summary: `${who} updated the title of ${existing.identifier}`,
        });
      }

      if (nextDescription !== undefined && nextDescription !== existing.description) {
        events.push({
          taskId: existing.id,
          projectId,
          actorId: actorUserId,
          eventType: "DESCRIPTION_UPDATED",
          field: "description",
          oldValue: null,
          newValue: null,
          summary: `${who} updated the description of ${existing.identifier}`,
        });
      }

      if (nextStatus !== undefined && nextStatus !== existing.status) {
        const oldLabel = STATUS_LABELS[existing.status];
        const newLabel = STATUS_LABELS[nextStatus];
        if (nextStatus === "DONE") {
          events.push({
            taskId: existing.id,
            projectId,
            actorId: actorUserId,
            eventType: "TASK_COMPLETED",
            field: "status",
            oldValue: oldLabel,
            newValue: newLabel,
            summary: `${who} completed ${existing.identifier} (from ${oldLabel})`,
          });
        } else if (existing.status === "DONE") {
          events.push({
            taskId: existing.id,
            projectId,
            actorId: actorUserId,
            eventType: "TASK_REOPENED",
            field: "status",
            oldValue: oldLabel,
            newValue: newLabel,
            summary: `${who} reopened ${existing.identifier} to ${newLabel}`,
          });
        } else {
          events.push({
            taskId: existing.id,
            projectId,
            actorId: actorUserId,
            eventType: "STATUS_CHANGED",
            field: "status",
            oldValue: oldLabel,
            newValue: newLabel,
            summary: `${who} moved ${existing.identifier} from ${oldLabel} to ${newLabel}`,
          });
        }
      }

      if (nextPriority !== undefined && nextPriority !== existing.priority) {
        const oldP = PRIORITY_LABELS[existing.priority];
        const newP = PRIORITY_LABELS[nextPriority];
        events.push({
          taskId: existing.id,
          projectId,
          actorId: actorUserId,
          eventType: "PRIORITY_CHANGED",
          field: "priority",
          oldValue: oldP,
          newValue: newP,
          summary: `${who} changed priority of ${existing.identifier} from ${oldP} to ${newP}`,
        });
      }

      if (nextAssigneeId !== undefined && nextAssigneeId !== existing.assigneeId) {
        const oldName = existing.assignee ? actorLabel(existing.assignee) : "Unassigned";
        const newName = nextAssigneeUser ? actorLabel(nextAssigneeUser) : "Unassigned";
        events.push({
          taskId: existing.id,
          projectId,
          actorId: actorUserId,
          eventType: "ASSIGNEE_CHANGED",
          field: "assignee",
          oldValue: oldName,
          newValue: newName,
          summary:
            newName === "Unassigned"
              ? `${who} unassigned ${existing.identifier}`
              : `${who} assigned ${existing.identifier} to ${newName}`,
        });
      }

      const oldIsoDate = existing.dueDate ? existing.dueDate.toISOString().slice(0, 10) : null;
      const newIsoDate = nextDueDate ? nextDueDate.toISOString().slice(0, 10) : null;
      if (nextDueDate !== undefined && oldIsoDate !== newIsoDate) {
        events.push({
          taskId: existing.id,
          projectId,
          actorId: actorUserId,
          eventType: "DUE_DATE_CHANGED",
          field: "dueDate",
          oldValue: oldIsoDate,
          newValue: newIsoDate,
          summary: newIsoDate
            ? `${who} set due date of ${existing.identifier} to ${newIsoDate}`
            : `${who} cleared due date of ${existing.identifier}`,
        });
      }

      if (nextLabels !== undefined && !sameStringArray(nextLabels, existing.labels)) {
        events.push({
          taskId: existing.id,
          projectId,
          actorId: actorUserId,
          eventType: "LABELS_UPDATED",
          field: "labels",
          oldValue: existing.labels.join(", ") || null,
          newValue: nextLabels.join(", ") || null,
          summary: `${who} updated labels on ${existing.identifier}`,
        });
      }

      for (const evt of events) {
        await tx.taskActivity.create({ data: evt });
      }
    });

    this.analyticsCache?.invalidateProject(orgId, projectId);
    return this.getTaskDetail(orgId, projectId, taskId, actorUserId, actorAccess);
  }

  async claimUnassignedTask(
    actorUserId: string,
    actorAccess: TaskAccessActor,
    orgId: string,
    projectId: string,
    taskId: string,
  ): Promise<TaskDetailDto> {
    const caps = resolveTaskActorCaps(actorAccess);
    if (!caps.openAssignedTasks) {
      throw new ForbiddenException("Your project role cannot claim tasks.");
    }

    await this.db.prisma.$transaction(async (tx) => {
      const existing = await tx.task.findFirst({
        where: { id: taskId, projectId, organizationId: orgId },
        include: { project: { select: { status: true, allowSelfAssignUnassigned: true } } },
      });
      if (!existing) {
        throw new NotFoundException("Task not found in this project.");
      }
      if (existing.project.status === "ARCHIVED" || existing.archivedAt !== null) {
        throw new ConflictException("Archived tasks or projects cannot be claimed.");
      }
      if (!existing.project.allowSelfAssignUnassigned && !caps.assignTasks && !caps.manageTasks) {
        throw new ForbiddenException(
          "Self-assignment is disabled on this project. Ask a Project Manager or Owner to assign this task.",
        );
      }
      if (existing.assigneeId !== null) {
        throw new ConflictException("This task is already assigned to a teammate.");
      }

      const claimed = await tx.task.updateMany({
        where: {
          id: existing.id,
          projectId,
          organizationId: orgId,
          assigneeId: null,
          archivedAt: null,
        },
        data: { assigneeId: actorUserId },
      });
      if (claimed.count === 0) {
        throw new ConflictException("Task was already claimed by someone else.");
      }

      const actor = await tx.user.findUnique({
        where: { id: actorUserId },
        select: { name: true, email: true },
      });
      const who = actorLabel(actor);
      await tx.taskActivity.create({
        data: {
          taskId: existing.id,
          projectId,
          actorId: actorUserId,
          eventType: "ASSIGNEE_CHANGED",
          field: "assigneeId",
          oldValue: "Unassigned",
          newValue: who,
          summary: `${who} claimed unassigned task ${existing.identifier}`,
        },
      });
    });

    this.analyticsCache?.invalidateProject(orgId, projectId);
    return this.getTaskDetail(orgId, projectId, taskId, actorUserId, actorAccess);
  }

  async setArchiveState(
    actorUserId: string,
    actorAccess: TaskAccessActor,
    orgId: string,
    projectId: string,
    taskId: string,
    archive: boolean,
  ): Promise<TaskDetailDto> {
    const caps = resolveTaskActorCaps(actorAccess);
    if (!caps.manageTasks) {
      throw new ForbiddenException(
        "Archiving or restoring tasks requires task management permission.",
      );
    }

    await this.db.prisma.$transaction(async (tx) => {
      const existing = await tx.task.findFirst({
        where: { id: taskId, projectId, organizationId: orgId },
        include: { project: { select: { status: true } } },
      });
      if (!existing) {
        throw new NotFoundException("Task not found in this project.");
      }
      if (existing.project.status === "ARCHIVED") {
        throw new ConflictException("Restore the parent project before changing task archive state.");
      }
      if (archive && existing.archivedAt !== null) {
        throw new ConflictException("This task is already archived.");
      }
      if (!archive && existing.archivedAt === null) {
        throw new ConflictException("This task is already active.");
      }

      const actor = await tx.user.findUnique({
        where: { id: actorUserId },
        select: { name: true, email: true },
      });
      const who = actorLabel(actor);

      await tx.task.update({
        where: { id: existing.id },
        data: { archivedAt: archive ? new Date() : null },
      });

      await tx.taskActivity.create({
        data: {
          taskId: existing.id,
          projectId,
          actorId: actorUserId,
          eventType: archive ? "TASK_ARCHIVED" : "TASK_RESTORED",
          summary: `${who} ${archive ? "archived" : "restored"} ${existing.identifier}`,
        },
      });
    });

    this.analyticsCache?.invalidateProject(orgId, projectId);
    return this.getTaskDetail(orgId, projectId, taskId, actorUserId, actorAccess);
  }

  async listComments(
    actorUserId: string,
    actorAccess: TaskAccessActor,
    orgId: string,
    projectId: string,
    taskId: string,
  ): Promise<TaskCommentDto[]> {
    const caps = resolveTaskActorCaps(actorAccess);
    const task = await this.db.prisma.task.findFirst({
      where: { id: taskId, projectId, organizationId: orgId },
      select: { id: true, assigneeId: true },
    });
    if (!task) {
      throw new NotFoundException("Task not found in this project.");
    }
    if (!caps.manageTasks && !(caps.openAssignedTasks && task.assigneeId === actorUserId)) {
      throw new ForbiddenException(
        "Comments are restricted to the task assignee, project managers, or admins.",
      );
    }
    const comments = await this.db.prisma.taskComment.findMany({
      where: { taskId },
      orderBy: [{ createdAt: "asc" }],
      include: { author: { select: USER_SELECT } },
    });
    return comments.map((c) => toTaskCommentDto(c, actorUserId, caps.manageTasks));
  }

  async addComment(
    actorUserId: string,
    actorAccess: TaskAccessActor,
    orgId: string,
    projectId: string,
    taskId: string,
    bodyInput: unknown,
  ): Promise<TaskCommentDto> {
    const caps = resolveTaskActorCaps(actorAccess);
    const body = requireCommentBody(bodyInput);

    const task = await this.db.prisma.task.findFirst({
      where: { id: taskId, projectId, organizationId: orgId },
      include: { project: { select: { status: true } } },
    });
    if (!task) {
      throw new NotFoundException("Task not found in this project.");
    }
    if (!caps.manageTasks && !(caps.openAssignedTasks && task.assigneeId === actorUserId)) {
      throw new ForbiddenException(
        "Commenting is restricted to the task assignee, project managers, or admins.",
      );
    }
    if (task.project.status === "ARCHIVED" || task.archivedAt !== null) {
      throw new ConflictException("Comments cannot be added to archived tasks or projects.");
    }

    const comment = await this.db.prisma.taskComment.create({
      data: {
        taskId,
        authorId: actorUserId,
        body,
      },
      include: { author: { select: USER_SELECT } },
    });

    return toTaskCommentDto(comment, actorUserId, caps.manageTasks);
  }

  async editComment(
    actorUserId: string,
    actorAccess: TaskAccessActor,
    orgId: string,
    projectId: string,
    taskId: string,
    commentId: string,
    bodyInput: unknown,
  ): Promise<TaskCommentDto> {
    const caps = resolveTaskActorCaps(actorAccess);
    const body = requireCommentBody(bodyInput);

    const comment = await this.db.prisma.taskComment.findFirst({
      where: {
        id: commentId,
        taskId,
        task: { projectId, organizationId: orgId },
      },
      include: {
        task: { select: { assigneeId: true, archivedAt: true, project: { select: { status: true } } } },
      },
    });
    if (!comment) {
      throw new NotFoundException("Comment not found.");
    }
    if (!caps.manageTasks && !(caps.openAssignedTasks && comment.task.assigneeId === actorUserId)) {
      throw new ForbiddenException("You do not have permission to edit comments on this task.");
    }
    if (comment.authorId !== actorUserId) {
      throw new ForbiddenException("You can only edit your own comments.");
    }
    if (comment.task.project.status === "ARCHIVED" || comment.task.archivedAt !== null) {
      throw new ConflictException("Comments cannot be edited on archived tasks or projects.");
    }

    const updated = await this.db.prisma.taskComment.update({
      where: { id: comment.id },
      data: { body, editedAt: new Date() },
      include: { author: { select: USER_SELECT } },
    });

    return toTaskCommentDto(updated, actorUserId, caps.manageTasks);
  }

  async deleteComment(
    actorUserId: string,
    actorAccess: TaskAccessActor,
    orgId: string,
    projectId: string,
    taskId: string,
    commentId: string,
  ): Promise<{ deleted: true }> {
    const caps = resolveTaskActorCaps(actorAccess);
    const comment = await this.db.prisma.taskComment.findFirst({
      where: {
        id: commentId,
        taskId,
        task: { projectId, organizationId: orgId },
      },
      include: {
        task: { select: { assigneeId: true, archivedAt: true, project: { select: { status: true } } } },
      },
    });
    if (!comment) {
      throw new NotFoundException("Comment not found.");
    }
    if (!caps.manageTasks && !(caps.openAssignedTasks && comment.task.assigneeId === actorUserId)) {
      throw new ForbiddenException("You do not have permission to delete this comment.");
    }
    if (comment.authorId !== actorUserId && !caps.manageTasks) {
      throw new ForbiddenException("You do not have permission to delete this comment.");
    }
    if (comment.task.project.status === "ARCHIVED" || comment.task.archivedAt !== null) {
      throw new ConflictException("Comments cannot be deleted on archived tasks or projects.");
    }

    await this.db.prisma.taskComment.delete({ where: { id: comment.id } });
    return { deleted: true };
  }

  async listActivity(
    orgId: string,
    projectId: string,
    taskId: string,
    actorUserId?: string,
    actorAccess?: TaskAccessActor,
  ): Promise<TaskActivityDto[]> {
    const task = await this.db.prisma.task.findFirst({
      where: { id: taskId, projectId, organizationId: orgId },
      select: { id: true, assigneeId: true },
    });
    if (!task) {
      throw new NotFoundException("Task not found in this project.");
    }
    if (actorAccess !== undefined && actorUserId) {
      const caps = resolveTaskActorCaps(actorAccess);
      if (!caps.manageTasks && !(caps.openAssignedTasks && task.assigneeId === actorUserId)) {
        throw new ForbiddenException(
          "Task activity is restricted to the task assignee, project managers, or admins.",
        );
      }
    }
    const items = await this.db.prisma.taskActivity.findMany({
      where: { taskId },
      orderBy: [{ createdAt: "desc" }],
      take: 100,
      include: { actor: { select: USER_SELECT } },
    });
    return items.map(toTaskActivityDto);
  }

  async getMyTasks(
    actorUserId: string,
    options: {
      orgId?: string;
      scope?: string;
      filter?: string;
      view?: string;
      projectId?: string;
      status?: string;
      priority?: string;
      assigneeId?: string;
      due?: string;
      search?: string;
      sort?: string;
    },
  ): Promise<MyTasksResponseDto> {
    let scopedOrgId: string | undefined;
    if (options.scope !== "all" && options.orgId) {
      const orgCtx = await this.authz.requireOrgMembership(actorUserId, options.orgId);
      scopedOrgId = orgCtx.organization.id;
    }

    const memberships = this.db.prisma.organizationMembership?.findMany
      ? await this.db.prisma.organizationMembership.findMany({
          where: {
            userId: actorUserId,
            status: "ACTIVE",
            organization: {
              lifecycleStatus: "ACTIVE",
              ...(scopedOrgId ? { id: scopedOrgId } : {}),
            },
          },
          select: {
            organizationId: true,
            role: true,
            organization: { select: { id: true, name: true, slug: true } },
          },
        })
      : [];

    const orgRoleByOrgId = new Map(memberships.map((m) => [m.organizationId, m.role]));
    const assignments = this.db.prisma.projectRoleAssignment?.findMany
      ? await this.db.prisma.projectRoleAssignment.findMany({
          where: {
            userId: actorUserId,
            project: {
              ...(scopedOrgId ? { organizationId: scopedOrgId } : {}),
            },
          },
          select: {
            projectId: true,
            role: true,
            roleKey: true,
            roleLabel: true,
            roleDefinitionId: true,
            capabilities: true,
            canRunAi: true,
          },
        })
      : [];
    const assignmentByProjectId = new Map(assignments.map((a) => [a.projectId, a]));

    const defIds = [
      ...new Set(assignments.map((a) => a.roleDefinitionId).filter((id): id is string => Boolean(id))),
    ];
    const roleDefsById = new Map<
      string,
      { id: string; name: string; baseRole: "PROJECT_MANAGER" | "DEVELOPER"; capabilities: unknown }
    >();
    if (defIds.length > 0 && this.db.prisma.projectRoleDefinition?.findMany) {
      const defs = await this.db.prisma.projectRoleDefinition.findMany({
        where: { id: { in: defIds } },
        select: { id: true, name: true, baseRole: true, capabilities: true },
      });
      for (const d of defs) roleDefsById.set(d.id, d);
    }

    const requestedView = options.view?.trim().toLowerCase();
    const includeArchived = requestedView === "archived";

    const rows = await this.db.prisma.task.findMany({
      where: {
        ...(!requestedView ? { assigneeId: actorUserId } : {}),
        ...(includeArchived ? { archivedAt: { not: null } } : { archivedAt: null }),
        project: { status: "ACTIVE" },
        organization: {
          lifecycleStatus: "ACTIVE",
          ...(scopedOrgId ? { id: scopedOrgId } : {}),
          memberships: { some: { userId: actorUserId, status: "ACTIVE" } },
        },
      },
      orderBy: [{ dueDate: { sort: "asc", nulls: "last" } }, { priority: "asc" }, { updatedAt: "desc" }],
      include: {
        assignee: { select: USER_SELECT },
        creator: { select: USER_SELECT },
        _count: { select: { comments: true } },
        project: {
          select: {
            name: true,
            key: true,
            status: true,
            allowDeveloperAiRuns: true,
            allowSelfAssignUnassigned: true,
          },
        },
        organization: { select: { name: true, slug: true } },
      },
    });

    const now = new Date();
    const soonLimit = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    const capsForRow = (row: (typeof rows)[number]): ProjectCapabilities => {
      const orgRole = orgRoleByOrgId.get(row.organizationId) ?? "MEMBER";
      const rawAssign = assignmentByProjectId.get(row.projectId) ?? null;
      const roleDef = rawAssign?.roleDefinitionId
        ? (roleDefsById.get(rawAssign.roleDefinitionId) ?? null)
        : null;
      return resolveEffectiveProjectAssignment({
        orgRole,
        allowDeveloperAiRuns: Boolean(row.project.allowDeveloperAiRuns),
        assignment: rawAssign ? { ...rawAssign, roleDefinition: roleDef } : null,
      }).effectiveCapabilities;
    };

    const allAccessibleItems: MyTaskItemDto[] = [];
    for (const row of rows) {
      const caps = capsForRow(row);
      if (row.archivedAt !== null && !caps.manageTasks) {
        continue;
      }
      if (!caps.viewTaskSummaries) continue;
      const access = computeTaskAccessFlags({
        actorUserId,
        caps,
        assigneeId: row.assigneeId,
        projectStatus: row.project.status ?? "ACTIVE",
        archivedAt: row.archivedAt,
        allowSelfAssignUnassigned: Boolean(row.project.allowSelfAssignUnassigned),
      });
      allAccessibleItems.push({
        ...toTaskSummaryDto(row),
        canOpenDetail: access.canOpenDetail,
        canEditTask: access.canEditTask,
        canAssignTask: access.canAssignTask,
        canClaimTask: access.canClaimTask,
        accessReason: access.accessReason,
        projectName: row.project.name,
        projectKey: row.project.key,
        organizationName: row.organization.name,
        organizationSlug: row.organization.slug,
      });
    }

    const mineItems = allAccessibleItems.filter(
      (t) => t.archivedAt === null && t.assignee?.id === actorUserId,
    );
    const activeNonArchived = allAccessibleItems.filter((t) => t.archivedAt === null);

    const counts = {
      active: mineItems.filter((t) => t.status !== "DONE").length,
      dueSoon: mineItems.filter(
        (t) =>
          t.status !== "DONE" &&
          t.dueDate !== null &&
          new Date(t.dueDate) >= now &&
          new Date(t.dueDate) <= soonLimit,
      ).length,
      overdue: mineItems.filter(
        (t) => t.status !== "DONE" && t.dueDate !== null && new Date(t.dueDate) < now,
      ).length,
      completed: requestedView
        ? activeNonArchived.filter((t) => t.status === "DONE").length
        : mineItems.filter((t) => t.status === "DONE").length,
      all: requestedView ? activeNonArchived.length : mineItems.length,
      unassigned: activeNonArchived.filter((t) => t.assignee === null).length,
      team: activeNonArchived.filter((t) => t.assignee !== null && t.assignee.id !== actorUserId).length,
      archived: allAccessibleItems.filter((t) => t.archivedAt !== null).length,
    };

    const projMap = new Map<
      string,
      { id: string; name: string; key: string; organizationId: string; organizationName: string }
    >();
    const assigneeMap = new Map<string, TaskUserRef>();
    for (const item of allAccessibleItems) {
      if (!projMap.has(item.projectId)) {
        projMap.set(item.projectId, {
          id: item.projectId,
          name: item.projectName,
          key: item.projectKey,
          organizationId: item.organizationId,
          organizationName: item.organizationName,
        });
      }
      if (item.assignee && !assigneeMap.has(item.assignee.id)) {
        assigneeMap.set(item.assignee.id, item.assignee);
      }
    }

    let items = requestedView ? allAccessibleItems : mineItems;

    if (requestedView) {
      if (requestedView === "assigned") {
        items = items.filter((t) => t.archivedAt === null && t.assignee?.id === actorUserId);
      } else if (requestedView === "unassigned") {
        items = items.filter((t) => t.archivedAt === null && t.assignee === null);
      } else if (requestedView === "team") {
        items = items.filter(
          (t) => t.archivedAt === null && t.assignee !== null && t.assignee.id !== actorUserId,
        );
      } else if (requestedView === "completed") {
        items = items.filter((t) => t.archivedAt === null && t.status === "DONE");
      } else if (requestedView === "archived") {
        items = items.filter((t) => t.archivedAt !== null);
      } else {
        items = items.filter((t) => t.archivedAt === null);
      }
    } else {
      const filter = options.filter ?? "active";
      items = items.filter((t) => {
        if (filter === "all") return true;
        if (filter === "completed") return t.status === "DONE";
        if (filter === "overdue") {
          return t.status !== "DONE" && t.dueDate !== null && new Date(t.dueDate) < now;
        }
        if (filter === "dueSoon") {
          return (
            t.status !== "DONE" &&
            t.dueDate !== null &&
            new Date(t.dueDate) >= now &&
            new Date(t.dueDate) <= soonLimit
          );
        }
        return t.status !== "DONE";
      });
    }

    if (options.projectId && options.projectId !== "ALL") {
      items = items.filter((t) => t.projectId === options.projectId);
    }
    if (options.status && options.status !== "ALL") {
      const st = parseTaskStatus(options.status);
      items = items.filter((t) => t.status === st);
    }
    if (options.priority && options.priority !== "ALL") {
      const pr = parseTaskPriority(options.priority);
      items = items.filter((t) => t.priority === pr);
    }
    if (options.assigneeId === "UNASSIGNED") {
      items = items.filter((t) => t.assignee === null);
    } else if (options.assigneeId && options.assigneeId !== "ALL") {
      items = items.filter((t) => t.assignee?.id === options.assigneeId);
    }
    if (options.due === "overdue") {
      items = items.filter((t) => t.status !== "DONE" && t.dueDate !== null && new Date(t.dueDate) < now);
    } else if (options.due === "dueSoon") {
      items = items.filter(
        (t) =>
          t.status !== "DONE" &&
          t.dueDate !== null &&
          new Date(t.dueDate) >= now &&
          new Date(t.dueDate) <= soonLimit,
      );
    }
    const q = options.search?.trim().toLowerCase();
    if (q) {
      items = items.filter(
        (t) =>
          t.identifier.toLowerCase().includes(q) ||
          t.title.toLowerCase().includes(q) ||
          t.projectName.toLowerCase().includes(q) ||
          (t.assignee?.name?.toLowerCase().includes(q) ?? false),
      );
    }

    if (options.sort === "updatedAt") {
      items = [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    } else if (options.sort === "identifier") {
      items = [...items].sort((a, b) => a.identifier.localeCompare(b.identifier));
    } else if (options.sort === "priority") {
      const rank: Record<TaskPriority, number> = { URGENT: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
      items = [...items].sort((a, b) => rank[a.priority] - rank[b.priority]);
    }

    const orgDropdownMap = new Map<
      string,
      { id: string; name: string; slug: string; role: OrganizationRole }
    >();
    for (const m of memberships) {
      if (m.organization) {
        orgDropdownMap.set(m.organization.id, {
          id: m.organization.id,
          name: m.organization.name,
          slug: m.organization.slug,
          role: m.role,
        });
      }
    }
    for (const item of allAccessibleItems) {
      if (!orgDropdownMap.has(item.organizationId)) {
        orgDropdownMap.set(item.organizationId, {
          id: item.organizationId,
          name: item.organizationName,
          slug: item.organizationSlug,
          role: orgRoleByOrgId.get(item.organizationId) ?? "MEMBER",
        });
      }
    }

    return {
      items,
      counts,
      availableProjects: [...projMap.values()].sort((a, b) => a.name.localeCompare(b.name)),
      availableOrganizations: [...orgDropdownMap.values()].sort((a, b) =>
        a.name.localeCompare(b.name),
      ),
      assignees: [...assigneeMap.values()].sort((a, b) =>
        (a.name || a.email).localeCompare(b.name || b.email),
      ),
    };
  }
}
