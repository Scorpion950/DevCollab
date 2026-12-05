import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import { RequireOrgRoles, type ScopedRequest } from "../authorization/authorization.constants";
import { OrgAccessGuard } from "../authorization/org-access.guard";
import { WriteRateLimitGuard } from "../common/write-rate-limit.guard";
import { InternalIdentityGuard } from "../users/identity.guard";
import { OrganizationsService } from "./organizations.service";

@Controller("organizations")
@UseGuards(InternalIdentityGuard)
export class OrganizationsController {
  constructor(private readonly organizations: OrganizationsService) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  async list(@Req() request: ScopedRequest) {
    if (!request.userId) throw new UnauthorizedException();
    return this.organizations.listForUser(request.userId);
  }


  @Post()
  @UseGuards(WriteRateLimitGuard)
  async create(
    @Req() request: ScopedRequest,
    @Body() body: { name?: unknown; slug?: unknown; description?: unknown },
  ) {
    if (!request.userId) throw new UnauthorizedException();
    return this.organizations.createOrganization(request.userId, body ?? {});
  }

  @Get("completed")
  @Header("Cache-Control", "private, no-store")
  async completed(@Req() request: ScopedRequest) {
    if (!request.userId) throw new UnauthorizedException();
    return this.organizations.listCompletedForUser(request.userId);
  }

  @Get("completion-history")
  @Header("Cache-Control", "private, no-store")
  async completionHistory(@Req() request: ScopedRequest) {
    if (!request.userId) throw new UnauthorizedException();
    return this.organizations.completionHistoryForUser(request.userId);
  }

  @Get(":orgId")
  @UseGuards(OrgAccessGuard)
  @Header("Cache-Control", "private, no-store")
  async getOne(@Req() request: ScopedRequest, @Param("orgId") orgId: string) {
    if (!request.userId) throw new UnauthorizedException();
    return this.organizations.getSummary(request.userId, orgId);
  }

  @Patch(":orgId")
  @UseGuards(OrgAccessGuard, WriteRateLimitGuard)
  @RequireOrgRoles("OWNER", "ADMIN")
  async update(
    @Req() request: ScopedRequest,
    @Param("orgId") orgId: string,
    @Body() body: { name?: unknown; description?: unknown },
  ) {
    if (!request.userId) throw new UnauthorizedException();
    return this.organizations.updateOrganization(request.userId, orgId, body ?? {});
  }

  @Get(":orgId/dashboard")
  @UseGuards(OrgAccessGuard)
  @RequireOrgRoles("OWNER", "ADMIN")
  @Header("Cache-Control", "private, no-store")
  async dashboard(@Req() request: ScopedRequest, @Param("orgId") orgId: string) {
    if (!request.userId) throw new UnauthorizedException();
    return this.organizations.getDashboard(request.userId, orgId);
  }

  @Post(":orgId/leave")
  @UseGuards(OrgAccessGuard, WriteRateLimitGuard)
  async leave(@Req() request: ScopedRequest, @Param("orgId") orgId: string) {
    if (!request.userId) throw new UnauthorizedException();
    return this.organizations.leaveOrganization(request.userId, orgId);
  }

  @Post(":orgId/complete")
  @UseGuards(OrgAccessGuard, WriteRateLimitGuard)
  @RequireOrgRoles("OWNER")
  async complete(@Req() request: ScopedRequest, @Param("orgId") orgId: string) {
    if (!request.userId) throw new UnauthorizedException();
    return this.organizations.completeOrganization(request.userId, orgId);
  }

  @Post(":orgId/reopen")
  @UseGuards(OrgAccessGuard, WriteRateLimitGuard)
  @RequireOrgRoles("OWNER")
  async reopen(@Req() request: ScopedRequest, @Param("orgId") orgId: string) {
    if (!request.userId) throw new UnauthorizedException();
    return this.organizations.reopenOrganization(request.userId, orgId);
  }

  @Post(":orgId/schedule-deletion")
  @UseGuards(OrgAccessGuard, WriteRateLimitGuard)
  @RequireOrgRoles("OWNER")
  async scheduleDeletion(@Req() request: ScopedRequest, @Param("orgId") orgId: string) {
    if (!request.userId) throw new UnauthorizedException();
    return this.organizations.scheduleOrganizationDeletion(request.userId, orgId);
  }

  @Post(":orgId/cancel-deletion")
  @UseGuards(OrgAccessGuard, WriteRateLimitGuard)
  @RequireOrgRoles("OWNER")
  async cancelDeletion(@Req() request: ScopedRequest, @Param("orgId") orgId: string) {
    if (!request.userId) throw new UnauthorizedException();
    return this.organizations.cancelOrganizationDeletion(request.userId, orgId);
  }

  @Get(":orgId/export")
  @UseGuards(OrgAccessGuard)
  @RequireOrgRoles("OWNER")
  @Header("Cache-Control", "private, no-store")
  async exportOrganization(@Req() request: ScopedRequest, @Param("orgId") orgId: string) {
    if (!request.userId) throw new UnauthorizedException();
    return this.organizations.exportOrganization(request.userId, orgId);
  }
}
