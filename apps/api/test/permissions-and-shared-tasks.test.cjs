const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Reflector } = require("@nestjs/core");

const { ORG_ROLES_KEY } = require("../dist/authorization/authorization.constants");
const { AuthorizationService } = require("../dist/authorization/authorization.service");
const { MembershipsController } = require("../dist/memberships/memberships.controller");
const { MembershipsService } = require("../dist/memberships/memberships.service");
const { OrganizationsService } = require("../dist/organizations/organizations.service");
const { InvitationsService } = require("../dist/invitations/invitations.service");
const { ProjectsService } = require("../dist/projects/projects.service");
const { TasksService } = require("../dist/tasks/tasks.service");
const { WorkspaceService } = require("../dist/workspace/workspace.service");

function createExtendedTestEnv() {
  let seq = 1;
  const nextId = (prefix) => `${prefix}_${seq++}`;
  const state = {
    users: new Map(),
    organizations: new Map(),
    memberships: new Map(),
    invitations: new Map(),
    projects: new Map(),
    projectRoles: new Map(),
    roleDefinitions: new Map(),
    auditLogs: [],
    tasks: new Map(),
    comments: new Map(),
    activities: [],
  };

  function membershipByOrgUser(orgId, userId) {
    for (const m of state.memberships.values()) {
      if (m.organizationId === orgId && m.userId === userId) return m;
    }
    return null;
  }

  function projectRoleByProjectUser(projectId, userId) {
    for (const r of state.projectRoles.values()) {
      if (r.projectId === projectId && r.userId === userId) return r;
    }
    return null;
  }

  function matchTaskWhere(t, where = {}) {
    if (where.id && t.id !== where.id) return false;
    if (where.projectId && t.projectId !== where.projectId) return false;
    if (where.organizationId && t.organizationId !== where.organizationId) return false;
    if (where.assigneeId !== undefined) {
      if (t.assigneeId !== where.assigneeId) return false;
    }
    if (where.archivedAt === null && t.archivedAt !== null) return false;
    if (where.archivedAt?.not === null && t.archivedAt === null) return false;
    if (where.project?.status) {
      const p = state.projects.get(t.projectId);
      if (!p || p.status !== where.project.status) return false;
    }
    if (where.organization?.id) {
      if (t.organizationId !== where.organization.id) return false;
    }
    if (Array.isArray(where.OR)) {
      const ok = where.OR.some((clause) => {
        if (clause.title?.contains) {
          return t.title.toLowerCase().includes(clause.title.contains.toLowerCase());
        }
        if (clause.identifier?.contains) {
          return t.identifier.toLowerCase().includes(clause.identifier.contains.toLowerCase());
        }
        if (clause.description?.contains) {
          return (t.description || "").toLowerCase().includes(clause.description.contains.toLowerCase());
        }
        if (Array.isArray(clause.AND)) {
          return clause.AND.every((sub) => matchTaskWhere(t, sub));
        }
        return false;
      });
      if (!ok) return false;
    }
    return true;
  }

  function hydrateProject(p) {
    if (!p) return null;
    const roleAssignments = [...state.projectRoles.values()]
      .filter((r) => r.projectId === p.id)
      .map((r) => ({
        ...r,
        user: state.users.get(r.userId),
      }));
    return {
      ...p,
      createdBy: p.createdById ? state.users.get(p.createdById) ?? null : null,
      roleAssignments,
    };
  }

  const prisma = {
    user: {
      findUnique: async ({ where }) => {
        if (where.id) return state.users.get(where.id) ?? null;
        if (where.email) {
          for (const u of state.users.values()) if (u.email === where.email) return u;
        }
        return null;
      },
    },
    organization: {
      findUnique: async ({ where }) => {
        if (where.id) return state.organizations.get(where.id) ?? null;
        if (where.slug) {
          for (const o of state.organizations.values()) if (o.slug === where.slug) return o;
        }
        return null;
      },
      create: async ({ data }) => {
        const now = new Date();
        const org = {
          id: nextId("org"),
          description: null,
          lifecycleStatus: "ACTIVE",
          completedAt: null,
          deletionRequestedAt: null,
          scheduledDeletionAt: null,
          deletedAt: null,
          ...data,
          createdAt: now,
          updatedAt: now,
        };
        state.organizations.set(org.id, org);
        return org;
      },
    },
    organizationMembership: {
      findUnique: async ({ where, include }) => {
        const k = where.organizationId_userId;
        const m = k ? membershipByOrgUser(k.organizationId, k.userId) : state.memberships.get(where.id) ?? null;
        if (!m) return null;
        const out = { ...m };
        if (include?.organization) out.organization = state.organizations.get(m.organizationId);
        if (include?.user) out.user = state.users.get(m.userId);
        return out;
      },
      findFirst: async ({ where, include }) => {
        for (const m of state.memberships.values()) {
          if (where.id && m.id !== where.id) continue;
          if (where.organizationId && m.organizationId !== where.organizationId) continue;
          if (where.status && m.status !== where.status) continue;
          return {
            ...m,
            user: include?.user ? state.users.get(m.userId) : undefined,
          };
        }
        return null;
      },
      findMany: async ({ where = {}, include, select }) => {
        return [...state.memberships.values()]
          .filter((m) => {
            if (where.userId && m.userId !== where.userId) return false;
            if (where.organizationId && m.organizationId !== where.organizationId) return false;
            if (where.status && m.status !== where.status) return false;
            if (where.organization?.lifecycleStatus) {
              const o = state.organizations.get(m.organizationId);
              if (!o || o.lifecycleStatus !== where.organization.lifecycleStatus) return false;
            }
            if (where.organization?.id) {
              if (m.organizationId !== where.organization.id) return false;
            }
            return true;
          })
          .map((m) => ({
            ...m,
            organization: include?.organization || select?.organization
              ? { ...state.organizations.get(m.organizationId), _count: { memberships: 1, projects: 1 } }
              : undefined,
            user: include?.user ? state.users.get(m.userId) : undefined,
          }));
      },
      count: async ({ where }) => {
        return [...state.memberships.values()].filter(
          (m) =>
            (!where.organizationId || m.organizationId === where.organizationId) &&
            (!where.role || m.role === where.role) &&
            (!where.status || m.status === where.status),
        ).length;
      },
      create: async ({ data, include }) => {
        const now = new Date();
        const m = { id: nextId("mem"), status: "ACTIVE", ...data, joinedAt: now, updatedAt: now };
        state.memberships.set(m.id, m);
        return {
          ...m,
          organization: include?.organization ? { ...state.organizations.get(m.organizationId), _count: { memberships: 1, projects: 1 } } : undefined,
        };
      },
      update: async ({ where, data, include }) => {
        const m = state.memberships.get(where.id);
        Object.assign(m, data, { updatedAt: new Date() });
        return { ...m, user: include?.user ? state.users.get(m.userId) : undefined };
      },
    },
    organizationInvitation: {
      findFirst: async ({ where }) => {
        for (const inv of state.invitations.values()) {
          if (where.organizationId && inv.organizationId !== where.organizationId) continue;
          if (where.email && inv.email !== where.email) continue;
          if (where.status && inv.status !== where.status) continue;
          return inv;
        }
        return null;
      },
      findUnique: async ({ where, include }) => {
        for (const inv of state.invitations.values()) {
          if (inv.tokenHash === where.tokenHash) {
            return { ...inv, organization: include?.organization ? state.organizations.get(inv.organizationId) : undefined };
          }
        }
        return null;
      },
      create: async ({ data, include }) => {
        const now = new Date();
        const inv = { id: nextId("inv"), ...data, createdAt: now, updatedAt: now };
        state.invitations.set(inv.id, inv);
        return { ...inv, invitedBy: include?.invitedBy ? state.users.get(inv.invitedById) : undefined };
      },
      update: async ({ where, data }) => {
        const inv = state.invitations.get(where.id);
        Object.assign(inv, data, { updatedAt: new Date() });
        return inv;
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const inv of state.invitations.values()) {
          if (where.id && inv.id !== where.id) continue;
          if (where.status && inv.status !== where.status) continue;
          Object.assign(inv, data, { updatedAt: new Date() });
          count++;
        }
        return { count };
      },
    },
    project: {
      findUnique: async ({ where }) => {
        if (where.id) return hydrateProject(state.projects.get(where.id));
        if (where.organizationId_key) {
          for (const p of state.projects.values()) {
            if (p.organizationId === where.organizationId_key.organizationId && p.key === where.organizationId_key.key) {
              return hydrateProject(p);
            }
          }
        }
        if (where.organizationId_slug) {
          for (const p of state.projects.values()) {
            if (p.organizationId === where.organizationId_slug.organizationId && p.slug === where.organizationId_slug.slug) {
              return hydrateProject(p);
            }
          }
        }
        return null;
      },
      findUniqueOrThrow: async (args) => {
        const r = await prisma.project.findUnique(args);
        if (!r) throw new Error("Not found");
        return r;
      },
      findFirst: async ({ where }) => {
        for (const p of state.projects.values()) {
          if (where.id && p.id !== where.id) continue;
          if (where.organizationId && p.organizationId !== where.organizationId) continue;
          return hydrateProject(p);
        }
        return null;
      },
      findMany: async ({ where = {} }) => {
        return [...state.projects.values()]
          .filter((p) => (!where.organizationId || p.organizationId === where.organizationId) && (!where.status || p.status === where.status))
          .map(hydrateProject);
      },
      create: async ({ data }) => {
        const now = new Date();
        const p = {
          id: nextId("prj"),
          nextTaskNumber: 1,
          allowDeveloperAiRuns: false,
          allowSelfAssignUnassigned: false,
          archivedAt: null,
          ...data,
          createdAt: now,
          updatedAt: now,
        };
        state.projects.set(p.id, p);
        return p;
      },
      update: async ({ where, data }) => {
        const p = state.projects.get(where.id);
        if (data.nextTaskNumber?.increment) {
          p.nextTaskNumber += data.nextTaskNumber.increment;
        }
        const rest = { ...data };
        delete rest.nextTaskNumber;
        Object.assign(p, rest, { updatedAt: new Date() });
        return p;
      },
    },
    projectRoleDefinition: {
      findMany: async ({ where = {} }) => {
        return [...state.roleDefinitions.values()]
          .filter((d) => {
            if (where.projectId && d.projectId !== where.projectId) return false;
            if (where.id?.in && !where.id.in.includes(d.id)) return false;
            return true;
          })
          .map((d) => ({
            ...d,
            _count: {
              assignments: [...state.projectRoles.values()].filter((r) => r.roleDefinitionId === d.id).length,
            },
          }));
      },
      findUnique: async ({ where }) => state.roleDefinitions.get(where.id) ?? null,
      findFirst: async ({ where }) => {
        for (const d of state.roleDefinitions.values()) {
          if (where.id && d.id !== where.id) continue;
          if (where.projectId && d.projectId !== where.projectId) continue;
          return d;
        }
        return null;
      },
      create: async ({ data }) => {
        for (const d of state.roleDefinitions.values()) {
          if (d.projectId === data.projectId && d.slug === data.slug) {
            throw Object.assign(new Error("Unique"), { code: "P2002" });
          }
        }
        const now = new Date();
        const d = { id: nextId("prd"), isSystem: false, ...data, createdAt: now, updatedAt: now };
        state.roleDefinitions.set(d.id, d);
        return { ...d, _count: { assignments: 0 } };
      },
      update: async ({ where, data }) => {
        const d = state.roleDefinitions.get(where.id);
        for (const other of state.roleDefinitions.values()) {
          if (other.id !== d.id && other.projectId === d.projectId && other.slug === data.slug) {
            throw Object.assign(new Error("Unique"), { code: "P2002" });
          }
        }
        Object.assign(d, data, { updatedAt: new Date() });
        return {
          ...d,
          _count: {
            assignments: [...state.projectRoles.values()].filter((r) => r.roleDefinitionId === d.id).length,
          },
        };
      },
      delete: async ({ where }) => {
        const d = state.roleDefinitions.get(where.id);
        state.roleDefinitions.delete(where.id);
        return d;
      },
    },
    projectRoleAssignment: {
      findUnique: async ({ where }) => {
        const k = where.projectId_userId;
        const r = k ? projectRoleByProjectUser(k.projectId, k.userId) : state.projectRoles.get(where.id) ?? null;
        return r ? { ...r, user: state.users.get(r.userId) } : null;
      },
      findMany: async ({ where = {} }) => {
        return [...state.projectRoles.values()]
          .filter((r) => {
            if (where.userId && r.userId !== where.userId) return false;
            if (where.role && r.role !== where.role) return false;
            const p = state.projects.get(r.projectId);
            if (where.project?.organizationId && p?.organizationId !== where.project.organizationId) return false;
            if (where.project?.status && p?.status !== where.project.status) return false;
            return true;
          })
          .map((r) => ({ ...r, project: state.projects.get(r.projectId) }));
      },
      create: async ({ data }) => {
        const now = new Date();
        const r = { id: nextId("prl"), canRunAi: false, roleKey: null, roleLabel: null, roleDefinitionId: null, capabilities: null, ...data, createdAt: now, updatedAt: now };
        state.projectRoles.set(r.id, r);
        return r;
      },
      upsert: async ({ where, update, create }) => {
        const existing = projectRoleByProjectUser(where.projectId_userId.projectId, where.projectId_userId.userId);
        if (existing) {
          Object.assign(existing, update, { updatedAt: new Date() });
          return existing;
        }
        return prisma.projectRoleAssignment.create({ data: create });
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const r of state.projectRoles.values()) {
          if (where.projectId && r.projectId !== where.projectId) continue;
          if (where.roleDefinitionId && r.roleDefinitionId !== where.roleDefinitionId) continue;
          Object.assign(r, data, { updatedAt: new Date() });
          count++;
        }
        return { count };
      },
    },
    task: {
      count: async ({ where }) => [...state.tasks.values()].filter((t) => matchTaskWhere(t, where)).length,
      groupBy: async () => [],
      findFirst: async ({ where, include }) => {
        for (const t of state.tasks.values()) {
          if (!matchTaskWhere(t, where)) continue;
          return {
            ...t,
            project: include?.project ? state.projects.get(t.projectId) : undefined,
            assignee: t.assigneeId ? state.users.get(t.assigneeId) : null,
            creator: t.creatorId ? state.users.get(t.creatorId) : null,
            _count: { comments: 0 },
            comments: [],
            activities: [],
          };
        }
        return null;
      },
      findMany: async ({ where = {} }) => {
        return [...state.tasks.values()]
          .filter((t) => matchTaskWhere(t, where))
          .map((t) => ({
            ...t,
            assignee: t.assigneeId ? state.users.get(t.assigneeId) : null,
            creator: t.creatorId ? state.users.get(t.creatorId) : null,
            _count: { comments: [...state.comments.values()].filter((c) => c.taskId === t.id).length },
            project: state.projects.get(t.projectId),
            organization: state.organizations.get(t.organizationId),
          }));
      },
      create: async ({ data }) => {
        const now = new Date();
        const t = { id: nextId("tsk"), archivedAt: null, completedAt: null, assigneeId: null, labels: [], dueDate: null, description: null, ...data, createdAt: now, updatedAt: now };
        state.tasks.set(t.id, t);
        return t;
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const t of state.tasks.values()) {
          if (!matchTaskWhere(t, where)) continue;
          Object.assign(t, data, { updatedAt: new Date() });
          count++;
        }
        return { count };
      },
      update: async ({ where, data }) => {
        const t = state.tasks.get(where.id);
        Object.assign(t, data, { updatedAt: new Date() });
        return t;
      },
    },
    taskComment: {
      findMany: async ({ where }) => [...state.comments.values()].filter((c) => c.taskId === where.taskId),
      create: async ({ data }) => {
        const now = new Date();
        const c = { id: nextId("cmt"), editedAt: null, ...data, createdAt: now, updatedAt: now };
        state.comments.set(c.id, c);
        return { ...c, author: state.users.get(c.authorId) };
      },
    },
    taskActivity: {
      findMany: async ({ where }) => state.activities.filter((a) => a.taskId === where.taskId || a.projectId === where.projectId),
      create: async ({ data }) => {
        const a = { id: nextId("act"), field: null, oldValue: null, newValue: null, ...data, createdAt: new Date() };
        state.activities.push(a);
        return a;
      },
    },
    organizationAuditLog: {
      findMany: async () => [],
      create: async ({ data }) => {
        const row = { id: nextId("aud"), projectId: null, metadata: null, ...data, createdAt: new Date() };
        state.auditLogs.push(row);
        return row;
      },
    },
  };
  prisma.$transaction = async (fn) => fn(prisma);

  const db = { prisma };
  const authz = new AuthorizationService(db);
  const orgs = new OrganizationsService(db);
  const invitations = new InvitationsService(db);
  const memberships = new MembershipsService(db);
  const workspace = new WorkspaceService(db);
  const tasks = new TasksService(db, authz);
  const projects = new ProjectsService(db, tasks);

  return {
    state,
    authz,
    orgs,
    invitations,
    memberships,
    workspace,
    projects,
    tasks,
    seedUser(id, name, email) {
      const u = { id, name, email, image: null };
      state.users.set(id, u);
      return u;
    },
  };
}

test("Member directory access, organization creation by member, and permissionsVersion role synchronization", async () => {
  const reflector = new Reflector();
  assert.equal(reflector.get(ORG_ROLES_KEY, MembershipsController.prototype.list), undefined);
  assert.deepEqual(reflector.get(ORG_ROLES_KEY, MembershipsController.prototype.updateRole), ["OWNER"]);
  assert.deepEqual(reflector.get(ORG_ROLES_KEY, MembershipsController.prototype.transferOwnership), ["OWNER"]);

  const env = createExtendedTestEnv();
  env.seedUser("u_owner", "Owner", "owner@example.com");
  env.seedUser("u_member", "Dev Member", "member@example.com");

  const org1 = await env.orgs.createOrganization("u_owner", { name: "Org Alpha" });
  const inv = await env.invitations.createInvitation("u_owner", "OWNER", org1.id, {
    email: "member@example.com",
    role: "MEMBER",
  });
  await env.invitations.acceptInvitation("u_member", inv.token);

  const proj = await env.projects.createProject("u_owner", "OWNER", org1.id, {
    name: "Portal",
    key: "PRT",
    allowSelfAssignUnassigned: true,
  });
  await env.projects.assignRole("u_owner", "OWNER", null, org1.id, proj.id, {
    userId: "u_member",
    roleKey: "FRONTEND_DEVELOPER",
  });

  // Member can fetch read-only directory with project assignments included
  const dir = await env.memberships.listMembers(org1.id);
  const memEntry = dir.find((m) => m.userId === "u_member");
  assert.equal(memEntry.role, "MEMBER");
  assert.equal(memEntry.projectAssignments[0].roleLabel, "Frontend Developer");

  // Existing MEMBER of Org Alpha can freely create Org Beta and become OWNER there without losing Org Alpha membership
  const org2 = await env.orgs.createOrganization("u_member", { name: "Org Beta" });
  const bootOrg2 = await env.workspace.getBootstrap("u_member", org2.id);
  assert.equal(bootOrg2.activeOrganization.role, "OWNER");
  const bootOrg1Before = await env.workspace.getBootstrap("u_member", org1.id);
  assert.equal(bootOrg1Before.activeOrganization.role, "MEMBER");

  // Promote -> permissionsVersion changes immediately; demote -> changes again and management access disappears
  const memRow = [...env.state.memberships.values()].find(
    (m) => m.organizationId === org1.id && m.userId === "u_member",
  );
  await env.memberships.updateRole("u_owner", "OWNER", org1.id, memRow.id, "ADMIN");
  const bootOrg1Promoted = await env.workspace.getBootstrap("u_member", org1.id);
  assert.equal(bootOrg1Promoted.activeOrganization.role, "ADMIN");
  assert.notEqual(bootOrg1Promoted.permissionsVersion, bootOrg1Before.permissionsVersion);

  await env.memberships.updateRole("u_owner", "OWNER", org1.id, memRow.id, "MEMBER");
  const bootOrg1Demoted = await env.workspace.getBootstrap("u_member", org1.id);
  assert.equal(bootOrg1Demoted.activeOrganization.role, "MEMBER");
  assert.notEqual(bootOrg1Demoted.permissionsVersion, bootOrg1Promoted.permissionsVersion);
});

test("Custom project roles enforce privilege boundaries, protect Org Owner authority, and safely reassign on delete", async () => {
  const env = createExtendedTestEnv();
  env.seedUser("u_owner", "Owner", "owner@example.com");
  env.seedUser("u_pm", "PM User", "pm@example.com");
  env.seedUser("u_dev", "Dev User", "dev@example.com");
  env.seedUser("u_viewer", "Viewer User", "viewer@example.com");

  const org = await env.orgs.createOrganization("u_owner", { name: "Studio" });
  for (const [id, email] of [
    ["u_pm", "pm@example.com"],
    ["u_dev", "dev@example.com"],
    ["u_viewer", "viewer@example.com"],
  ]) {
    const inv = await env.invitations.createInvitation("u_owner", "OWNER", org.id, { email, role: "MEMBER" });
    await env.invitations.acceptInvitation(id, inv.token);
  }

  const proj = await env.projects.createProject("u_owner", "OWNER", org.id, {
    name: "Engine",
    key: "ENG",
    projectManagerId: "u_pm",
  });

  // Assigning project-level SOFTWARE_DEVELOPER to Org OWNER does NOT strip Org OWNER project management authority
  await env.projects.assignRole("u_owner", "OWNER", null, org.id, proj.id, {
    userId: "u_owner",
    roleKey: "SOFTWARE_DEVELOPER",
  });
  const ownerCtx = await env.authz.requireProjectAccess("u_owner", org.id, proj.id, "manage");
  assert.equal(ownerCtx.projectContext.canManage, true);
  assert.equal(ownerCtx.projectContext.roleLabel, "Software Developer");
  assert.equal(ownerCtx.projectContext.capabilities.manageSettings, true);

  // PM cannot escalate privileges via Create Custom Role (manageTasks / manageSettings / assignTasks blocked)
  await assert.rejects(
    () =>
      env.projects.createCustomRole("u_pm", "MEMBER", org.id, proj.id, {
        name: "Secret Escalation",
        templateKey: "CUSTOM",
        capabilities: { openAssignedTasks: true, manageSettings: true },
      }),
    (err) => err.getStatus() === 403,
  );

  // Owner creates custom role named "Owner" with contributor capabilities -> NEVER grants org ownership or settings admin
  const fakeOwnerCustom = await env.projects.createCustomRole("u_owner", "OWNER", org.id, proj.id, {
    name: "Owner",
    description: "Custom contributor test",
    templateKey: "CUSTOM",
    capabilities: {
      viewProject: true,
      viewTaskSummaries: true,
      openAssignedTasks: true,
      manageTasks: false,
      assignTasks: false,
      reviewCode: true,
      accessIde: true,
      collaborate: true,
      requestAi: true,
      initiateAiRuns: false,
      viewAnalytics: false,
      manageSettings: false,
    },
  });
  await env.projects.assignRole("u_owner", "OWNER", null, org.id, proj.id, {
    userId: "u_dev",
    roleDefinitionId: fakeOwnerCustom.id,
  });

  const devCtx = await env.authz.requireProjectAccess("u_dev", org.id, proj.id, "view");
  assert.equal(devCtx.projectContext.roleLabel, "Owner");
  assert.equal(devCtx.projectContext.canManage, false);
  assert.equal(devCtx.projectContext.capabilities.manageSettings, false);
  await assert.rejects(
    () => env.authz.requireProjectAccess("u_dev", org.id, proj.id, "manage"),
    (err) => err.getStatus() === 403,
  );

  // Viewer role is strictly read-only summary view
  await env.projects.assignRole("u_owner", "OWNER", null, org.id, proj.id, {
    userId: "u_viewer",
    roleKey: "VIEWER",
  });
  const viewerCtx = await env.authz.requireProjectAccess("u_viewer", org.id, proj.id, "view");
  assert.equal(viewerCtx.projectContext.capabilities.openAssignedTasks, false);
  assert.equal(viewerCtx.projectContext.capabilities.accessIde, false);

  // Deleting custom role safely reassigns affected user to fallback predefined role
  const delRes = await env.projects.deleteCustomRole(
    "u_owner",
    "OWNER",
    org.id,
    proj.id,
    fakeOwnerCustom.id,
    "QA_ENGINEER",
  );
  assert.equal(delRes.reassignedCount, 1);
  assert.equal(delRes.fallbackRoleKey, "QA_ENGINEER");
  const afterDelCtx = await env.authz.requireProjectAccess("u_dev", org.id, proj.id, "view");
  assert.equal(afterDelCtx.projectContext.roleKey, "QA_ENGINEER");
  assert.equal(afterDelCtx.projectContext.roleLabel, "QA Engineer");
});

test("Shared Tasks views, description search protection, strict task access control, and atomic self-claim policy", async () => {
  const env = createExtendedTestEnv();
  env.seedUser("u_owner", "Owner", "owner@example.com");
  env.seedUser("u_dev1", "Dev One", "dev1@example.com");
  env.seedUser("u_dev2", "Dev Two", "dev2@example.com");
  env.seedUser("u_viewer", "Viewer", "viewer@example.com");

  const org = await env.orgs.createOrganization("u_owner", { name: "TaskOrg" });
  for (const [id, email] of [
    ["u_dev1", "dev1@example.com"],
    ["u_dev2", "dev2@example.com"],
    ["u_viewer", "viewer@example.com"],
  ]) {
    const inv = await env.invitations.createInvitation("u_owner", "OWNER", org.id, { email, role: "MEMBER" });
    await env.invitations.acceptInvitation(id, inv.token);
  }

  const proj = await env.projects.createProject("u_owner", "OWNER", org.id, {
    name: "Core",
    key: "COR",
    allowSelfAssignUnassigned: false,
  });
  await env.projects.assignRole("u_owner", "OWNER", null, org.id, proj.id, {
    userId: "u_dev1",
    roleKey: "SOFTWARE_DEVELOPER",
  });
  await env.projects.assignRole("u_owner", "OWNER", null, org.id, proj.id, {
    userId: "u_dev2",
    roleKey: "BACKEND_DEVELOPER",
  });
  await env.projects.assignRole("u_owner", "OWNER", null, org.id, proj.id, {
    userId: "u_viewer",
    roleKey: "VIEWER",
  });

  const tUnassigned = await env.tasks.createTask("u_owner", true, org.id, proj.id, {
    title: "Migrate OAuth secret handling",
    description: "CONFIDENTIAL_TOKEN_STRING_987",
    status: "TODO",
  });
  const tDev2 = await env.tasks.createTask("u_owner", true, org.id, proj.id, {
    title: "Refactor worker queue",
    description: "DEV2_PRIVATE_NOTES",
    assigneeId: "u_dev2",
  });
  const tArchived = await env.tasks.createTask("u_owner", true, org.id, proj.id, {
    title: "Legacy archived task",
    assigneeId: "u_dev1",
  });
  await env.tasks.setArchiveState("u_owner", true, org.id, proj.id, tArchived.id, true);

  // Shared Tasks views for dev1 show unassigned and team summaries without leaking descriptions
  const sharedAll = await env.tasks.getMyTasks("u_dev1", { view: "all", orgId: org.id });
  assert.equal(sharedAll.counts.unassigned, 1);
  assert.equal(sharedAll.counts.team, 1);
  assert.ok(!("description" in sharedAll.items[0]));

  const unassignedView = await env.tasks.getMyTasks("u_dev1", { view: "unassigned", orgId: org.id });
  assert.equal(unassignedView.items.length, 1);
  assert.equal(unassignedView.items[0].id, tUnassigned.id);
  assert.equal(unassignedView.items[0].canOpenDetail, false);
  assert.equal(unassignedView.items[0].canClaimTask, false);

  // Dev1 CANNOT see archived tasks even in view=archived; Owner CAN
  const devArchivedView = await env.tasks.getMyTasks("u_dev1", { view: "archived", orgId: org.id });
  assert.equal(devArchivedView.items.length, 0);
  const ownerArchivedView = await env.tasks.getMyTasks("u_owner", { view: "archived", orgId: org.id });
  assert.equal(ownerArchivedView.items.length, 1);

  // Search protection: dev1 searching restricted description text yields 0 results
  const dev1Ctx = await env.authz.requireProjectAccess("u_dev1", org.id, proj.id, "view");
  const secretProbe = await env.tasks.listProjectTasks(
    org.id,
    proj.id,
    "u_dev1",
    "MEMBER",
    { search: "CONFIDENTIAL_TOKEN_STRING_987" },
    { projectContext: dev1Ctx.projectContext },
  );
  assert.equal(secretProbe.items.length, 0);

  // Dev1 CANNOT open Dev2's task or unassigned task, and CANNOT self-claim while allowSelfAssignUnassigned=false
  await assert.rejects(
    () => env.tasks.getTaskDetail(org.id, proj.id, tDev2.id, "u_dev1", { projectContext: dev1Ctx.projectContext }),
    (err) => err.getStatus() === 403,
  );
  await assert.rejects(
    () => env.tasks.claimUnassignedTask("u_dev1", { projectContext: dev1Ctx.projectContext }, org.id, proj.id, tUnassigned.id),
    (err) => err.getStatus() === 403,
  );

  // Enabling allowSelfAssignUnassigned permits Dev1 to claim cleanly, blocks Viewer, and prevents double-claim
  await env.projects.updateProject("u_owner", "OWNER", org.id, proj.id, {
    allowSelfAssignUnassigned: true,
  });
  const dev1UpdatedCtx = await env.authz.requireProjectAccess("u_dev1", org.id, proj.id, "view");
  const viewerCtx = await env.authz.requireProjectAccess("u_viewer", org.id, proj.id, "view");
  await assert.rejects(
    () => env.tasks.claimUnassignedTask("u_viewer", { projectContext: viewerCtx.projectContext }, org.id, proj.id, tUnassigned.id),
    (err) => err.getStatus() === 403,
  );
  const claimed = await env.tasks.claimUnassignedTask(
    "u_dev1",
    { projectContext: dev1UpdatedCtx.projectContext },
    org.id,
    proj.id,
    tUnassigned.id,
  );
  assert.equal(claimed.assignee.id, "u_dev1");
  assert.equal(claimed.canOpenDetail, true);

  const dev2Ctx = await env.authz.requireProjectAccess("u_dev2", org.id, proj.id, "view");
  await assert.rejects(
    () => env.tasks.claimUnassignedTask("u_dev2", { projectContext: dev2Ctx.projectContext }, org.id, proj.id, tUnassigned.id),
    (err) => err.getStatus() === 409,
  );
});

test("Inline role updates support predefined/custom reassignment while blocking privilege escalation", async () => {
  const env = createExtendedTestEnv();
  env.seedUser("u_owner", "Owner", "owner@example.com");
  env.seedUser("u_pm", "PM User", "pm@example.com");
  env.seedUser("u_dev", "Dev User", "dev@example.com");

  const org = await env.orgs.createOrganization("u_owner", { name: "RoleUpdateOrg" });
  for (const [id, email] of [
    ["u_pm", "pm@example.com"],
    ["u_dev", "dev@example.com"],
  ]) {
    const inv = await env.invitations.createInvitation("u_owner", "OWNER", org.id, {
      email,
      role: "MEMBER",
    });
    await env.invitations.acceptInvitation(id, inv.token);
  }

  const proj = await env.projects.createProject("u_owner", "OWNER", org.id, {
    name: "Payments",
    key: "PAY",
    projectManagerId: "u_pm",
  });

  // Initial contributor assignment -> BACKEND_DEVELOPER
  await env.projects.assignRole("u_owner", "OWNER", null, org.id, proj.id, {
    userId: "u_dev",
    roleKey: "BACKEND_DEVELOPER",
  });
  let devCtx = await env.authz.requireProjectAccess("u_dev", org.id, proj.id, "view");
  assert.equal(devCtx.projectContext.roleKey, "BACKEND_DEVELOPER");
  assert.equal(devCtx.projectContext.roleLabel, "Backend Developer");

  // Reassign inline from BACKEND_DEVELOPER -> QA_ENGINEER cleanly
  const pmCtx = await env.authz.requireProjectAccess("u_pm", org.id, proj.id, "manage");
  await env.projects.assignRole("u_pm", "MEMBER", pmCtx.projectContext.projectRole, org.id, proj.id, {
    userId: "u_dev",
    roleKey: "QA_ENGINEER",
  });
  devCtx = await env.authz.requireProjectAccess("u_dev", org.id, proj.id, "view");
  assert.equal(devCtx.projectContext.roleKey, "QA_ENGINEER");
  assert.equal(devCtx.projectContext.roleLabel, "QA Engineer");

  // Reassign inline to a custom role -> SOFTWARE_DEVELOPER cleanly
  const secRole = await env.projects.createCustomRole("u_owner", "OWNER", org.id, proj.id, {
    name: "Security Reviewer",
    templateKey: "REVIEWER",
    capabilities: { viewProject: true, viewTaskSummaries: true, openAssignedTasks: true, reviewCode: true },
  });
  await env.projects.assignRole("u_pm", "MEMBER", pmCtx.projectContext.projectRole, org.id, proj.id, {
    userId: "u_dev",
    roleDefinitionId: secRole.id,
  });
  devCtx = await env.authz.requireProjectAccess("u_dev", org.id, proj.id, "view");
  assert.equal(devCtx.projectContext.roleKey, "CUSTOM");
  assert.equal(devCtx.projectContext.roleLabel, "Security Reviewer");

  // Privilege escalation attempt: PM cannot promote contributor (or self) to PROJECT_MANAGER
  await assert.rejects(
    () =>
      env.projects.assignRole("u_pm", "MEMBER", pmCtx.projectContext.projectRole, org.id, proj.id, {
        userId: "u_dev",
        roleKey: "PROJECT_MANAGER",
      }),
    (err) => err.getStatus() === 403,
  );
  await assert.rejects(
    () =>
      env.projects.assignRole("u_pm", "MEMBER", pmCtx.projectContext.projectRole, org.id, proj.id, {
        userId: "u_pm",
        roleKey: "PROJECT_MANAGER",
        canRunAi: true,
      }),
    (err) => err.getStatus() === 403,
  );
});
