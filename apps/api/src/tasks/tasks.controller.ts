import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import {
  RequireProjectAccess,
  type ScopedRequest,
} from "../authorization/authorization.constants";
import { OrgAccessGuard } from "../authorization/org-access.guard";
import { ProjectAccessGuard } from "../authorization/project-access.guard";
import { requireRequiredId } from "../common/validation";
import { WriteRateLimitGuard } from "../common/write-rate-limit.guard";
import { GitHubService } from "../github/github.service";
import { InternalIdentityGuard, type IdentityRequest } from "../users/identity.guard";
import { TasksService } from "./tasks.service";

@Controller("organizations/:orgId/projects/:projectId/tasks")
@UseGuards(InternalIdentityGuard, OrgAccessGuard, ProjectAccessGuard)
export class ProjectTasksController {
  constructor(
    private readonly tasks: TasksService,
    @Optional() private readonly github?: GitHubService,
  ) {}

  @Get()
  @RequireProjectAccess("view")
  @Header("Cache-Control", "private, no-store")
  async list(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Query()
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
  ) {
    if (!request.userId || !request.orgContext || !request.projectContext) {
      throw new UnauthorizedException();
    }
    return this.tasks.listProjectTasks(
      orgId,
      projectId,
      request.userId,
      request.orgContext.membership.role,
      query,
      { projectContext: request.projectContext },
    );
  }

  @Post()
  @RequireProjectAccess("view")
  @UseGuards(WriteRateLimitGuard)
  async create(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Body()
    body: {
      title?: unknown;
      description?: unknown;
      status?: unknown;
      priority?: unknown;
      assigneeId?: unknown;
      dueDate?: unknown;
      labels?: unknown;
    },
  ) {
    if (!request.userId || !request.projectContext) throw new UnauthorizedException();
    return this.tasks.createTask(
      request.userId,
      { projectContext: request.projectContext },
      orgId,
      projectId,
      body ?? {},
    );
  }

  @Get(":taskId")
  @RequireProjectAccess("view")
  @Header("Cache-Control", "private, no-store")
  async detail(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Param("taskId") taskId: string,
  ) {
    if (!request.userId || !request.projectContext) throw new UnauthorizedException();
    return this.tasks.getTaskDetail(
      orgId,
      projectId,
      taskId,
      request.userId,
      { projectContext: request.projectContext },
      request.projectContext.canRunAi,
    );
  }

  @Patch(":taskId")
  @RequireProjectAccess("view")
  @UseGuards(WriteRateLimitGuard)
  async update(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Param("taskId") taskId: string,
    @Body()
    body: {
      title?: unknown;
      description?: unknown;
      status?: unknown;
      priority?: unknown;
      assigneeId?: unknown;
      dueDate?: unknown;
      labels?: unknown;
    },
  ) {
    if (!request.userId || !request.projectContext) throw new UnauthorizedException();
    return this.tasks.updateTask(
      request.userId,
      { projectContext: request.projectContext },
      orgId,
      projectId,
      taskId,
      body ?? {},
    );
  }

  @Post(":taskId/claim")
  @RequireProjectAccess("view")
  @UseGuards(WriteRateLimitGuard)
  async claim(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Param("taskId") taskId: string,
  ) {
    if (!request.userId || !request.projectContext) throw new UnauthorizedException();
    return this.tasks.claimUnassignedTask(
      request.userId,
      { projectContext: request.projectContext },
      orgId,
      projectId,
      taskId,
    );
  }

  @Post(":taskId/archive")
  @RequireProjectAccess("manage")
  @UseGuards(WriteRateLimitGuard)
  async archive(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Param("taskId") taskId: string,
  ) {
    if (!request.userId || !request.projectContext) throw new UnauthorizedException();
    return this.tasks.setArchiveState(
      request.userId,
      { projectContext: request.projectContext },
      orgId,
      projectId,
      taskId,
      true,
    );
  }

  @Post(":taskId/restore")
  @RequireProjectAccess("manage")
  @UseGuards(WriteRateLimitGuard)
  async restore(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Param("taskId") taskId: string,
  ) {
    if (!request.userId || !request.projectContext) throw new UnauthorizedException();
    return this.tasks.setArchiveState(
      request.userId,
      { projectContext: request.projectContext },
      orgId,
      projectId,
      taskId,
      false,
    );
  }

  @Get(":taskId/comments")
  @RequireProjectAccess("view")
  @Header("Cache-Control", "private, no-store")
  async listComments(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Param("taskId") taskId: string,
  ) {
    if (!request.userId || !request.projectContext) throw new UnauthorizedException();
    return this.tasks.listComments(
      request.userId,
      { projectContext: request.projectContext },
      orgId,
      projectId,
      taskId,
    );
  }

  @Post(":taskId/comments")
  @RequireProjectAccess("view")
  @UseGuards(WriteRateLimitGuard)
  async addComment(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Param("taskId") taskId: string,
    @Body() body: { body?: unknown },
  ) {
    if (!request.userId || !request.projectContext) throw new UnauthorizedException();
    return this.tasks.addComment(
      request.userId,
      { projectContext: request.projectContext },
      orgId,
      projectId,
      taskId,
      body?.body,
    );
  }

  @Patch(":taskId/comments/:commentId")
  @RequireProjectAccess("view")
  @UseGuards(WriteRateLimitGuard)
  async editComment(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Param("taskId") taskId: string,
    @Param("commentId") commentId: string,
    @Body() body: { body?: unknown },
  ) {
    if (!request.userId || !request.projectContext) throw new UnauthorizedException();
    return this.tasks.editComment(
      request.userId,
      { projectContext: request.projectContext },
      orgId,
      projectId,
      taskId,
      commentId,
      body?.body,
    );
  }

  @Delete(":taskId/comments/:commentId")
  @RequireProjectAccess("view")
  @UseGuards(WriteRateLimitGuard)
  async deleteComment(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Param("taskId") taskId: string,
    @Param("commentId") commentId: string,
  ) {
    if (!request.userId || !request.projectContext) throw new UnauthorizedException();
    return this.tasks.deleteComment(
      request.userId,
      { projectContext: request.projectContext },
      orgId,
      projectId,
      taskId,
      commentId,
    );
  }

  @Get(":taskId/activity")
  @RequireProjectAccess("view")
  @Header("Cache-Control", "private, no-store")
  async listActivity(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Param("taskId") taskId: string,
  ) {
    if (!request.userId || !request.projectContext) throw new UnauthorizedException();
    return this.tasks.listActivity(
      orgId,
      projectId,
      taskId,
      request.userId,
      { projectContext: request.projectContext },
    );
  }

  @Post(":taskId/pull-requests")
  @RequireProjectAccess("view")
  @UseGuards(WriteRateLimitGuard)
  async linkPullRequest(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Param("taskId") taskId: string,
    @Body() body: { pullRequestId?: unknown },
  ) {
    if (!request.userId || !this.github || !request.projectContext) throw new UnauthorizedException();
    const pullRequestId = requireRequiredId(body?.pullRequestId, "Pull request ID");
    return this.github.linkTaskAndPullRequest(
      request.userId,
      orgId,
      projectId,
      { taskId, pullRequestId },
      request.projectContext,
    );
  }

  @Delete(":taskId/pull-requests/:pullRequestId")
  @RequireProjectAccess("view")
  @UseGuards(WriteRateLimitGuard)
  async unlinkPullRequest(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Param("taskId") taskId: string,
    @Param("pullRequestId") pullRequestId: string,
  ) {
    if (!request.userId || !this.github || !request.projectContext) throw new UnauthorizedException();
    return this.github.unlinkTaskAndPullRequest(
      request.userId,
      orgId,
      projectId,
      { taskId, pullRequestId },
      request.projectContext,
    );
  }
}

@Controller("tasks")
@UseGuards(InternalIdentityGuard)
export class MyTasksController {
  constructor(private readonly tasks: TasksService) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  async shared(
    @Req() request: IdentityRequest,
    @Query()
    query: {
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
  ) {
    if (!request.userId) throw new UnauthorizedException();
    return this.tasks.getMyTasks(request.userId, { view: query.view ?? "all", ...query });
  }

  @Get("mine")
  @Header("Cache-Control", "private, no-store")
  async mine(
    @Req() request: IdentityRequest,
    @Query()
    query: {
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
  ) {
    if (!request.userId) throw new UnauthorizedException();
    return this.tasks.getMyTasks(request.userId, query);
  }
}
