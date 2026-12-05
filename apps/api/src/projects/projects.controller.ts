import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import {
  RequireOrgRoles,
  RequireProjectAccess,
  type ScopedRequest,
} from "../authorization/authorization.constants";
import { OrgAccessGuard } from "../authorization/org-access.guard";
import { ProjectAccessGuard } from "../authorization/project-access.guard";
import { WriteRateLimitGuard } from "../common/write-rate-limit.guard";
import { InternalIdentityGuard } from "../users/identity.guard";
import { ProjectsService } from "./projects.service";

@Controller("organizations/:orgId/projects")
@UseGuards(InternalIdentityGuard, OrgAccessGuard)
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  async list(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Query("status") status?: string,
  ) {
    if (!request.userId || !request.orgContext) throw new UnauthorizedException();
    return this.projects.listProjects(
      orgId,
      request.userId,
      request.orgContext.membership.role,
      status,
    );
  }

  @Post()
  @RequireOrgRoles("OWNER", "ADMIN")
  @UseGuards(WriteRateLimitGuard)
  async create(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Body()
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
  ) {
    if (!request.userId || !request.orgContext) throw new UnauthorizedException();
    return this.projects.createProject(
      request.userId,
      request.orgContext.membership.role,
      orgId,
      body ?? {},
    );
  }

  @Get(":projectId")
  @UseGuards(ProjectAccessGuard)
  @RequireProjectAccess("view")
  @Header("Cache-Control", "private, no-store")
  async getOne(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
  ) {
    if (!request.userId || !request.orgContext) throw new UnauthorizedException();
    return this.projects.getProjectDetail(
      orgId,
      projectId,
      request.userId,
      request.orgContext.membership.role,
    );
  }

  @Get(":projectId/management")
  @UseGuards(ProjectAccessGuard)
  @RequireProjectAccess("manage")
  @Header("Cache-Control", "private, no-store")
  async management(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
  ) {
    if (!request.userId || !request.orgContext) throw new UnauthorizedException();
    return this.projects.getManagementDashboard(
      orgId,
      projectId,
      request.userId,
      request.orgContext.membership.role,
    );
  }

  @Patch(":projectId")
  @UseGuards(ProjectAccessGuard, WriteRateLimitGuard)
  @RequireProjectAccess("manage")
  async update(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Body()
    body: {
      name?: unknown;
      key?: unknown;
      description?: unknown;
      allowDeveloperAiRuns?: unknown;
      allowSelfAssignUnassigned?: unknown;
    },
  ) {
    if (!request.userId || !request.orgContext) throw new UnauthorizedException();
    return this.projects.updateProject(
      request.userId,
      request.orgContext.membership.role,
      orgId,
      projectId,
      body ?? {},
    );
  }

  @Post(":projectId/archive")
  @UseGuards(ProjectAccessGuard, WriteRateLimitGuard)
  @RequireProjectAccess("manage")
  @RequireOrgRoles("OWNER", "ADMIN")
  async archive(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
  ) {
    if (!request.userId || !request.orgContext) throw new UnauthorizedException();
    return this.projects.setArchiveState(
      request.userId,
      request.orgContext.membership.role,
      orgId,
      projectId,
      true,
    );
  }

  @Post(":projectId/restore")
  @UseGuards(ProjectAccessGuard, WriteRateLimitGuard)
  @RequireProjectAccess("manage")
  @RequireOrgRoles("OWNER", "ADMIN")
  async restore(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
  ) {
    if (!request.userId || !request.orgContext) throw new UnauthorizedException();
    return this.projects.setArchiveState(
      request.userId,
      request.orgContext.membership.role,
      orgId,
      projectId,
      false,
    );
  }

  @Delete(":projectId")
  @UseGuards(ProjectAccessGuard, WriteRateLimitGuard)
  @RequireProjectAccess("manage")
  @RequireOrgRoles("OWNER", "ADMIN")
  async permanentlyDelete(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Body() body: { confirmation?: unknown },
  ) {
    if (!request.userId || !request.orgContext) throw new UnauthorizedException();
    return this.projects.permanentlyDeleteProject(
      request.userId, request.orgContext.membership.role, orgId, projectId, body?.confirmation,
    );
  }

  @Get(":projectId/roles/catalog")
  @UseGuards(ProjectAccessGuard)
  @RequireProjectAccess("view")
  @Header("Cache-Control", "private, no-store")
  getRoleCatalog() {
    return this.projects.getRoleCatalog();
  }

  @Get(":projectId/roles/definitions")
  @UseGuards(ProjectAccessGuard)
  @RequireProjectAccess("view")
  @Header("Cache-Control", "private, no-store")
  async listRoleDefinitions(
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
  ) {
    return this.projects.listCustomRoles(orgId, projectId);
  }

  @Post(":projectId/roles/definitions")
  @UseGuards(ProjectAccessGuard, WriteRateLimitGuard)
  @RequireProjectAccess("manage")
  async createRoleDefinition(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Body()
    body: {
      name?: unknown;
      description?: unknown;
      templateKey?: unknown;
      capabilities?: unknown;
    },
  ) {
    if (!request.userId || !request.orgContext) throw new UnauthorizedException();
    return this.projects.createCustomRole(
      request.userId,
      request.orgContext.membership.role,
      orgId,
      projectId,
      body ?? {},
    );
  }

  @Patch(":projectId/roles/definitions/:roleId")
  @UseGuards(ProjectAccessGuard, WriteRateLimitGuard)
  @RequireProjectAccess("manage")
  async updateRoleDefinition(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Param("roleId") roleId: string,
    @Body()
    body: {
      name?: unknown;
      description?: unknown;
      templateKey?: unknown;
      capabilities?: unknown;
    },
  ) {
    if (!request.userId || !request.orgContext) throw new UnauthorizedException();
    return this.projects.updateCustomRole(
      request.userId,
      request.orgContext.membership.role,
      orgId,
      projectId,
      roleId,
      body ?? {},
    );
  }

  @Delete(":projectId/roles/definitions/:roleId")
  @UseGuards(ProjectAccessGuard, WriteRateLimitGuard)
  @RequireProjectAccess("manage")
  async deleteRoleDefinition(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Param("roleId") roleId: string,
    @Query("fallbackRoleKey") fallbackRoleKey?: string,
  ) {
    if (!request.userId || !request.orgContext) throw new UnauthorizedException();
    return this.projects.deleteCustomRole(
      request.userId,
      request.orgContext.membership.role,
      orgId,
      projectId,
      roleId,
      fallbackRoleKey,
    );
  }

  @Put(":projectId/roles")
  @UseGuards(ProjectAccessGuard, WriteRateLimitGuard)
  @RequireProjectAccess("manage")
  async assignRole(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Body()
    body: {
      userId?: unknown;
      role?: unknown;
      roleKey?: unknown;
      roleDefinitionId?: unknown;
      canRunAi?: unknown;
    },
  ) {
    if (!request.userId || !request.orgContext || !request.projectContext) {
      throw new UnauthorizedException();
    }
    return this.projects.assignRole(
      request.userId,
      request.orgContext.membership.role,
      request.projectContext.projectRole,
      orgId,
      projectId,
      body ?? {},
    );
  }

  @Delete(":projectId/roles/:targetUserId")
  @UseGuards(ProjectAccessGuard, WriteRateLimitGuard)
  @RequireProjectAccess("manage")
  async removeRole(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Param("targetUserId") targetUserId: string,
  ) {
    if (!request.userId || !request.orgContext || !request.projectContext) {
      throw new UnauthorizedException();
    }
    return this.projects.removeRole(
      request.userId,
      request.orgContext.membership.role,
      request.projectContext.projectRole,
      orgId,
      projectId,
      targetUserId,
    );
  }
}
