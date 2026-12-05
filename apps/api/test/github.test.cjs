const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHmac, generateKeyPairSync } = require("node:crypto");
const { mkdtemp, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { ConfigModule, ConfigService } = require("@nestjs/config");
const { NestFactory } = require("@nestjs/core");
const { Module } = require("@nestjs/common");

const { AuthorizationService } = require("../dist/authorization/authorization.service");
const { ProjectAccessGuard } = require("../dist/authorization/project-access.guard");
const { OrganizationsService } = require("../dist/organizations/organizations.service");
const { InvitationsService } = require("../dist/invitations/invitations.service");
const { ProjectsService } = require("../dist/projects/projects.service");
const { TasksService } = require("../dist/tasks/tasks.service");
const { GitHubConfigService } = require("../dist/github/github-config.service");
const { GitHubAppClientService } = require("../dist/github/github-app-client.service");
const { GitHubService } = require("../dist/github/github.service");
const {
  normalizeGitHubAppSlug,
  parseGitHubAppSlug,
  validateEnvironment,
} = require("../dist/config/environment");

const { privateKey: TEST_PEM } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

async function setupAuthorizedProject(env, userId = "owner", key = "ONE") {
  env.seedUser(userId, userId, `${userId}@example.com`);
  const org = await env.orgs.createOrganization(userId, { name: `Organization ${userId}` });
  const project = await env.projects.createProject(userId, "OWNER", org.id, { name: `Project ${key}`, key });
  const start = await env.github.startInstallSession(userId, org.id, project.id);
  const url = new URL(start.installUrl);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  await env.github.completeInstallCallback(userId, { state: url.searchParams.get("state"), code: userId });
  return { org, project, userId };
}

test("Nest loads API-only GitHub OAuth settings from an env file and reports names for invalid settings", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "devcollab-github-config-"));
  const callbackUrl = "https://devcollab.example.com/api/workspace/integrations/github/callback";
  try {
    const file = path.join(directory, ".env");
    await writeFile(file, [
      "GITHUB_APP_CLIENT_ID=test-app-id",
      "GITHUB_APP_CLIENT_SECRET=test-app-secret",
      `GITHUB_APP_CALLBACK_URL=${callbackUrl}`,
      `GITHUB_TOKEN_ENCRYPTION_KEY=${"a1".repeat(32)}`,
    ].join("\n"));
    class TestModule {}
    Module({ imports: [ConfigModule.forRoot({
      envFilePath: file, ignoreEnvVars: true, validate: validateEnvironment,
    })] })(TestModule);
    const app = await NestFactory.createApplicationContext(TestModule, { logger: false });
    try {
      const oauth = new GitHubConfigService(app.get(ConfigService)).requireUserAuthorizationConfig();
      assert.equal(oauth.callbackUrl, callbackUrl);
      assert.equal(oauth.encryptionKey.length, 32);
    } finally {
      await app.close();
    }
    const broken = new GitHubConfigService({ get: () => ({
      clientId: "test-app-id", clientSecret: "never-return-this-fake-secret",
      callbackUrl: "https://devcollab.example.com/wrong?test=secret-test-query", tokenEncryptionKey: "a".repeat(32),
    }) });
    assert.throws(() => broken.requireUserAuthorizationConfig(), (error) => {
      assert.equal(error.getStatus(), 503);
      assert.deepEqual(error.getResponse().missingFields, ["GITHUB_APP_CALLBACK_URL", "GITHUB_TOKEN_ENCRYPTION_KEY"]);
      assert.doesNotMatch(JSON.stringify(error.getResponse()), /never-return|secret-test-query/);
      return true;
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("User authorization intersection rejects forged installations/repositories and never shares another user's grant", async () => {
  const env = createGitHubTestEnv();
  const { org, project } = await setupAuthorizedProject(env);
  const tokenRow = env.state.authorizations.get("owner");
  assert.ok(tokenRow.encryptedToken);
  assert.ok(!tokenRow.encryptedToken.includes("ghu_"));
  assert.deepEqual(await env.github.listOrgInstallations(org.id, "unrelated"), []);
  await assert.rejects(() => env.github.listInstallationRepositories(org.id, "77001", "unrelated"), /Authorize/);
  await assert.rejects(() => env.github.connectRepository("owner", org.id, project.id, { githubInstallationId: "77001", githubRepoId: "999999" }), /cannot connect/);
  const start = await env.github.startInstallSession("owner", org.id, project.id);
  await assert.rejects(() => env.github.completeInstallCallback("owner", {
    state: new URL(start.installUrl).searchParams.get("state"), code: "valid", installationId: "999999",
  }), /cannot access/);
  tokenRow.expiresAt = new Date(0);
  await assert.rejects(() => env.github.connectRepository("owner", org.id, project.id, { githubInstallationId: "77001", githubRepoId: "55001" }), /Authorize/);
});

test("Cancellation, pending approval and revoked project permission preserve the project without attaching a repository", async () => {
  const env = createGitHubTestEnv();
  const { org, project } = await setupAuthorizedProject(env);
  for (const action of ["cancel", "request"]) {
    const start = await env.github.startInstallSession("owner", org.id, project.id, { install: true, returnToSetup: true });
    const state = new URL(start.installUrl).searchParams.get("state");
    const result = await env.github.completeInstallCallback("owner", { state, setupAction: action });
    assert.equal(result.status, action === "cancel" ? "cancelled" : "pending");
    assert.equal(result.returnToSetup, true);
    await assert.rejects(() => env.github.completeInstallCallback("owner", { state, setupAction: action }), /invalid|already/);
  }
  const start = await env.github.startInstallSession("owner", org.id, project.id);
  env.state.projects.get(project.id).status = "ARCHIVED";
  await assert.rejects(() => env.github.completeInstallCallback("owner", { state: new URL(start.installUrl).searchParams.get("state"), code: "valid" }), /archived/i);
  assert.equal(env.state.projects.size, 1);
  assert.equal(env.state.projectRepos.size, 0);
});

test("Different projects and tenants keep repository identities; disconnect cancels work and replacement preserves history", async () => {
  const env = createGitHubTestEnv();
  const a = await setupAuthorizedProject(env, "owner_a", "AAA");
  const b = await setupAuthorizedProject(env, "owner_b", "BBB");
  const other = await env.projects.createProject(a.userId, "OWNER", a.org.id, { name: "Second project", key: "SEC" });
  const repoPayload = (id) => ({ id, owner: { login: "acme-org" }, name: `repo-${id}`, full_name: `acme-org/repo-${id}`, default_branch: "develop", private: true, description: null, html_url: `https://github.com/acme-org/repo-${id}` });
  env.client.listUserRepositories = async (token) => ({ repositories: token.endsWith("owner_a") ? [repoPayload(1), repoPayload(2)] : [repoPayload(3)] });
  env.client.getRepositoryById = async (_inst, id) => repoPayload(Number(id));
  env.client.listPullRequests = async () => [];
  const connect = (ctx, id, projectId = ctx.project.id) => env.github.connectRepository(ctx.userId, ctx.org.id, projectId, { githubInstallationId: "77001", githubRepoId: String(id), baseBranch: "release" });
  await assert.rejects(() => connect(a, 3), /cannot connect/);
  const first = await connect(a, 1);
  const second = await connect(a, 2, other.id);
  const third = await connect(b, 3);
  assert.equal(first.baseBranch, "release");
  assert.equal(first.defaultBranch, "develop");
  assert.deepEqual([first.githubRepoId, second.githubRepoId, third.githubRepoId], ["1", "2", "3"]);
  await assert.rejects(() => connect(a, 2), /already associated/);
  env.state.runs.set("old", { projectRepositoryId: first.id, status: "RUNNING" });
  env.state.workspaces.set("old", { projectRepositoryId: first.id, status: "ACTIVE" });
  await env.github.disconnectRepository(a.userId, a.org.id, a.project.id);
  assert.equal(env.state.runs.get("old").status, "CANCELLED");
  assert.equal(env.state.workspaces.get("old").status, "STOPPED");
  assert.equal(env.state.projectRepos.get(first.id).status, "DISCONNECTED");
  const replacement = await connect(a, 2);
  assert.notEqual(first.id, replacement.id);
  assert.equal(env.state.projectRepos.get(first.id).githubRepoId, "1");
  assert.equal(env.state.projectRepos.get(third.id).status, "CONNECTED");
});

test("Project creation retries are idempotent and repository-free projects remain valid", async () => {
  const env = createGitHubTestEnv();
  env.seedUser("owner", "Owner", "owner@example.com");
  const org = await env.orgs.createOrganization("owner", { name: "Create once" });
  const body = { name: "Saved project", key: "SAVE", requestId: "12345678-1234-1234-1234-123456789012" };
  const first = await env.projects.createProject("owner", "OWNER", org.id, body);
  const retry = await env.projects.createProject("owner", "OWNER", org.id, body);
  assert.equal(first.id, retry.id);
  assert.equal(env.state.projects.size, 1);
  assert.equal(env.state.projectRepos.size, 0);
});

test("A real installation ID is not proof of user access; installation setup rotates into PKCE authorization", async () => {
  const env = createGitHubTestEnv({ noUserInstallations: true });
  env.seedUser("owner", "Owner", "owner@example.com");
  const org = await env.orgs.createOrganization("owner", { name: "Independent customer" });
  const project = await env.projects.createProject("owner", "OWNER", org.id, { name: "Project", key: "SEC" });
  const start = await env.github.startInstallSession("owner", org.id, project.id, { install: true });
  const state = new URL(start.installUrl).searchParams.get("state");
  const next = await env.github.completeInstallCallback("owner", { state, installationId: "77001" });
  assert.equal(next.status, "authorize");
  const authorization = new URL(next.authorizeUrl);
  assert.notEqual(authorization.searchParams.get("state"), state);
  assert.equal(authorization.searchParams.get("code_challenge_method"), "S256");
  await assert.rejects(() => env.github.completeInstallCallback("owner", { state: authorization.searchParams.get("state"), code: "valid" }), /cannot access/);
  assert.equal(env.state.orgInstallations.size, 0);
});

test("Repository search and selection reach beyond the first 300 authorized repositories", async () => {
  const env = createGitHubTestEnv();
  const { org, project } = await setupAuthorizedProject(env);
  env.client.listUserRepositories = async (_token, _installation, page = 1) => ({
    repositories: page < 4 ? Array.from({ length: 100 }, (_, i) => ({
      id: page * 100 + i, owner: { login: "acme-org" }, name: `ordinary-${page}-${i}`,
      full_name: `acme-org/ordinary-${page}-${i}`, default_branch: "trunk", private: true,
      html_url: "https://github.com/acme-org/ordinary", description: null,
    })) : [{ id: 55001, owner: { login: "acme-org" }, name: "devcollab-demo",
      full_name: "acme-org/devcollab-demo", default_branch: "develop", private: true,
      html_url: "https://github.com/acme-org/devcollab-demo", description: null }],
  });
  const found = await env.github.listInstallationRepositories(org.id, "77001", "owner", 1, "devcollab-demo");
  assert.equal(found.length, 1);
  assert.equal(found[0].githubRepoId, "55001");
  const connected = await env.github.connectRepository("owner", org.id, project.id, { githubInstallationId: "77001", githubRepoId: "55001" });
  assert.equal(connected.baseBranch, "develop");
});

test("Failed webhook delivery can retry; repository events require installation scope and preserve disconnected rows", async () => {
  const env = createGitHubTestEnv();
  const { org, project } = await setupAuthorizedProject(env);
  await env.github.connectRepository("owner", org.id, project.id, { githubInstallationId: "77001", githubRepoId: "55001" });
  const repo = [...env.state.projectRepos.values()][0];
  const body = { action: "renamed", installation: { id: 77001 }, repository: {
    id: 55001, owner: { login: "acme-org" }, name: "renamed", full_name: "acme-org/renamed", private: false,
    default_branch: "trunk", html_url: "https://github.com/acme-org/renamed",
  } };
  const signed = env.signWebhook(body);
  env.state.webhookDeliveries.set("retry-delivery", { deliveryId: "retry-delivery", status: "FAILED" });
  await env.github.processWebhook({ deliveryId: "retry-delivery", event: "repository", rawBody: signed.rawBody, signature256: signed.sig });
  assert.equal(repo.fullName, "acme-org/renamed");
  assert.equal(repo.defaultBranch, "trunk");
  assert.equal(repo.baseBranch, "main");
  await env.github.disconnectRepository("owner", org.id, project.id);
  const removed = env.signWebhook({ action: "removed", installation: { id: 77001 }, repositories_removed: [{ id: 55001 }] });
  await env.github.processWebhook({ deliveryId: "removed-delivery", event: "installation_repositories", rawBody: removed.rawBody, signature256: removed.sig });
  assert.equal(repo.status, "DISCONNECTED");
});

function createGitHubTestEnv(options = {}) {
  let seq = 1;
  const nextId = (prefix) => `${prefix}_${seq++}`;
  const state = {
    users: new Map(),
    authorizations: new Map(),
    runs: new Map(),
    workspaces: new Map(),
    sessions: new Map(),
    organizations: new Map(),
    memberships: new Map(),
    invitations: new Map(),
    projects: new Map(),
    projectRoles: new Map(),
    auditLogs: [],
    tasks: new Map(),
    comments: new Map(),
    activities: [],
    installations: new Map(),
    orgInstallations: new Map(),
    installSessions: new Map(),
    projectRepos: new Map(),
    pullRequests: new Map(),
    prComments: new Map(),
    prReviews: new Map(),
    taskPrLinks: new Map(),
    webhookDeliveries: new Map(),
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

  function matchPullRequestWhere(pr, where = {}) {
    if (where.id && pr.id !== where.id) return false;
    if (where.projectRepositoryId && pr.projectRepositoryId !== where.projectRepositoryId) return false;
    if (where.organizationId && pr.organizationId !== where.organizationId) return false;
    if (where.projectId && pr.projectId !== where.projectId) return false;
    if (where.number !== undefined && pr.number !== where.number) return false;
    if (where.state && pr.state !== where.state) return false;
    if (where.isDraft !== undefined && pr.isDraft !== where.isDraft) return false;
    if (Array.isArray(where.OR)) {
      const ok = where.OR.some((clause) => {
        if (clause.number !== undefined && pr.number === clause.number) return true;
        if (clause.title?.contains && pr.title.toLowerCase().includes(clause.title.contains.toLowerCase())) return true;
        if (clause.headRef?.contains && pr.headRef.toLowerCase().includes(clause.headRef.contains.toLowerCase())) return true;
        if (clause.baseRef?.contains && pr.baseRef.toLowerCase().includes(clause.baseRef.contains.toLowerCase())) return true;
        if (clause.authorLogin?.contains && pr.authorLogin.toLowerCase().includes(clause.authorLogin.contains.toLowerCase())) return true;
        return false;
      });
      if (!ok) return false;
    }
    return true;
  }

  const updateScoped = (rows, where, data) => {
    let count = 0;
    for (const row of rows.values()) {
      if (where.projectRepositoryId && row.projectRepositoryId !== where.projectRepositoryId) continue;
      if (where.status?.in && !where.status.in.includes(row.status)) continue;
      if (typeof where.status === "string" && row.status !== where.status) continue;
      Object.assign(row, data); count++;
    }
    return { count };
  };
  const prisma = {
    gitHubUserAuthorization: {
      findUnique: async ({ where }) => state.authorizations.get(where.userId) ?? null,
      upsert: async ({ where, create, update }) => {
        const row = state.authorizations.get(where.userId);
        if (row) Object.assign(row, update); else state.authorizations.set(where.userId, create);
        return row ?? create;
      },
      deleteMany: async ({ where }) => {
        for (const [id, row] of state.authorizations) if (id === where.userId || row.githubUserId === where.githubUserId) state.authorizations.delete(id);
      },
    },
    agentRun: { findFirst: async () => null, updateMany: async ({ where, data }) => updateScoped(state.runs, where, data) },
    devWorkspace: { updateMany: async ({ where, data }) => updateScoped(state.workspaces, where, data) },
    collabSession: { updateMany: async ({ where, data }) => updateScoped(state.sessions, where, data) },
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
        const org = { id: nextId("org"), description: null, lifecycleStatus: "ACTIVE", ...data, createdAt: now, updatedAt: now };
        state.organizations.set(org.id, org);
        return org;
      },
    },
    organizationMembership: {
      findUnique: async ({ where, include }) => {
        const k = where.organizationId_userId;
        const m = k ? membershipByOrgUser(k.organizationId, k.userId) : state.memberships.get(where.id) ?? null;
        if (!m) return null;
        return {
          ...m,
          organization: include?.organization
            ? { ...state.organizations.get(m.organizationId), _count: { memberships: 1, projects: 1 } }
            : undefined,
          user: include?.user ? state.users.get(m.userId) : undefined,
        };
      },
      findMany: async ({ where, include }) => {
        return [...state.memberships.values()]
          .filter((m) => (!where.organizationId || m.organizationId === where.organizationId) && (!where.status || m.status === where.status))
          .map((m) => ({ ...m, user: include?.user ? state.users.get(m.userId) : undefined }));
      },
      create: async ({ data, include }) => {
        const now = new Date();
        const m = { id: nextId("mem"), status: "ACTIVE", ...data, joinedAt: now, updatedAt: now };
        state.memberships.set(m.id, m);
        const out = { ...m };
        if (include?.organization) {
          out.organization = { ...state.organizations.get(m.organizationId), _count: { memberships: 1, projects: 1 } };
        }
        return out;
      },
    },
    organizationInvitation: {
      findUnique: async ({ where, include }) => {
        for (const inv of state.invitations.values()) {
          if (inv.tokenHash === where.tokenHash) {
            return { ...inv, organization: include?.organization ? state.organizations.get(inv.organizationId) : undefined };
          }
        }
        return null;
      },
      findFirst: async () => null,
      create: async ({ data, include }) => {
        const now = new Date();
        const inv = { id: nextId("inv"), acceptedAt: null, revokedAt: null, acceptedById: null, ...data, createdAt: now, updatedAt: now };
        state.invitations.set(inv.id, inv);
        return { ...inv, invitedBy: include?.invitedBy ? state.users.get(inv.invitedById) : null };
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const inv of state.invitations.values()) {
          if (where.id && inv.id !== where.id) continue;
          if (where.status && inv.status !== where.status) continue;
          Object.assign(inv, data);
          count++;
        }
        return { count };
      },
    },
    project: {
      findUnique: async ({ where }) => [...state.projects.values()].find((p) =>
        where.creationRequestId ? p.creationRequestId === where.creationRequestId :
        where.organizationId_key ? p.organizationId === where.organizationId_key.organizationId && p.key === where.organizationId_key.key :
        where.organizationId_slug ? p.organizationId === where.organizationId_slug.organizationId && p.slug === where.organizationId_slug.slug : p.id === where.id) ?? null,
      findUniqueOrThrow: async ({ where, include }) => prisma.project.findFirst({ where, include }),
      findFirst: async ({ where, include }) => {
        for (const p of state.projects.values()) {
          if (where.id && p.id !== where.id) continue;
          if (where.organizationId && p.organizationId !== where.organizationId) continue;
          const out = { ...p };
          if (include?.createdBy) out.createdBy = p.createdById ? state.users.get(p.createdById) ?? null : null;
          if (include?.roleAssignments) {
            out.roleAssignments = [...state.projectRoles.values()]
              .filter((r) => r.projectId === p.id)
              .map((r) => ({ ...r, user: state.users.get(r.userId) }));
          }
          return out;
        }
        return null;
      },
      create: async ({ data }) => {
        const now = new Date();
        const p = { id: nextId("prj"), nextTaskNumber: 1, archivedAt: null, ...data, createdAt: now, updatedAt: now };
        state.projects.set(p.id, p);
        return { ...p };
      },
      update: async ({ where, data }) => {
        const p = state.projects.get(where.id);
        if (data.nextTaskNumber?.increment) p.nextTaskNumber += data.nextTaskNumber.increment;
        else Object.assign(p, data);
        p.updatedAt = new Date();
        return { ...p };
      },
    },
    projectRoleAssignment: {
      findUnique: async ({ where }) => {
        const k = where.projectId_userId;
        return k ? projectRoleByProjectUser(k.projectId, k.userId) : null;
      },
      create: async ({ data }) => {
        const now = new Date();
        const r = { id: nextId("prl"), ...data, createdAt: now, updatedAt: now };
        state.projectRoles.set(r.id, r);
        return r;
      },
      upsert: async ({ where, update, create }) => {
        const existing = projectRoleByProjectUser(where.projectId_userId.projectId, where.projectId_userId.userId);
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        return prisma.projectRoleAssignment.create({ data: create });
      },
    },
    organizationAuditLog: {
      create: async ({ data }) => {
        const row = { id: nextId("aud"), projectId: null, actorId: null, ...data, createdAt: new Date() };
        state.auditLogs.push(row);
        return row;
      },
    },
    task: {
      findFirst: async ({ where, include }) => {
        for (const t of state.tasks.values()) {
          if (where.id && t.id !== where.id) continue;
          if (where.projectId && t.projectId !== where.projectId) continue;
          if (where.organizationId && t.organizationId !== where.organizationId) continue;
          return {
            ...t,
            project: include?.project ? state.projects.get(t.projectId) : undefined,
            assignee: include?.assignee && t.assigneeId ? state.users.get(t.assigneeId) ?? null : null,
            creator: include?.creator && t.creatorId ? state.users.get(t.creatorId) ?? null : null,
            _count: { comments: 0 },
            comments: [],
            activities: state.activities
              .filter((a) => a.taskId === t.id)
              .slice()
              .reverse()
              .map((a) => ({ ...a, actor: a.actorId ? state.users.get(a.actorId) ?? null : null })),
          };
        }
        return null;
      },
      create: async ({ data }) => {
        const now = new Date();
        const t = { id: nextId("tsk"), archivedAt: null, completedAt: null, ...data, createdAt: now, updatedAt: now };
        state.tasks.set(t.id, t);
        return t;
      },
      updateMany: async () => ({ count: 0 }),
      groupBy: async () => [],
      count: async () => 0,
      findMany: async () => [],
    },
    taskActivity: {
      create: async ({ data }) => {
        const row = { id: nextId("act"), field: null, oldValue: null, newValue: null, ...data, createdAt: new Date() };
        state.activities.push(row);
        return row;
      },
    },
    gitHubAppInstallation: {
      findUnique: async ({ where }) => {
        if (where.githubInstallationId) {
          for (const i of state.installations.values()) if (i.githubInstallationId === where.githubInstallationId) return i;
        }
        return state.installations.get(where.id) ?? null;
      },
      upsert: async ({ where, create, update }) => {
        const existing = await prisma.gitHubAppInstallation.findUnique({ where });
        const now = new Date();
        if (existing) {
          Object.assign(existing, update, { updatedAt: now });
          return existing;
        }
        const row = { id: nextId("ghi"), suspendedAt: null, deletedAt: null, ...create, createdAt: now, updatedAt: now };
        state.installations.set(row.id, row);
        return row;
      },
      update: async ({ where, data }) => {
        const row = state.installations.get(where.id);
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      },
    },
    organizationGitHubInstallation: {
      findMany: async ({ where, include }) => {
        return [...state.orgInstallations.values()]
          .filter((l) => {
            if (where.organizationId && l.organizationId !== where.organizationId) return false;
            const inst = state.installations.get(l.installationId);
            if (where.installation?.status?.not && inst?.status === where.installation.status.not) return false;
            return true;
          })
          .map((l) => ({ ...l, installation: include?.installation ? state.installations.get(l.installationId) : undefined }));
      },
      findFirst: async ({ where, include }) => {
        for (const l of state.orgInstallations.values()) {
          if (where.organizationId && l.organizationId !== where.organizationId) continue;
          const inst = state.installations.get(l.installationId);
          if (where.installation?.githubInstallationId && inst?.githubInstallationId !== where.installation.githubInstallationId) continue;
          return { ...l, installation: include?.installation ? inst : undefined };
        }
        return null;
      },
      upsert: async ({ where, create, update }) => {
        const k = where.organizationId_installationId;
        for (const l of state.orgInstallations.values()) {
          if (l.organizationId === k.organizationId && l.installationId === k.installationId) {
            Object.assign(l, update);
            return l;
          }
        }
        const row = { id: nextId("ogi"), ...create, createdAt: new Date() };
        state.orgInstallations.set(row.id, row);
        return row;
      },
    },
    gitHubInstallSession: {
      create: async ({ data }) => {
        const row = { id: nextId("gis"), consumedAt: null, ...data, createdAt: new Date() };
        state.installSessions.set(row.id, row);
        return row;
      },
      findUnique: async ({ where }) => {
        for (const s of state.installSessions.values()) if (s.stateHash === where.stateHash) return s;
        return null;
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const s of state.installSessions.values()) {
          if (where.id && s.id !== where.id) continue;
          if (where.consumedAt === null && s.consumedAt !== null) continue;
          Object.assign(s, data);
          count++;
        }
        return { count };
      },
    },
    projectRepository: {
      findFirst: async ({ where, include }) => {
        const matches = [...state.projectRepos.values()].filter((r) => {
          if (where.projectId && r.projectId !== where.projectId) return false;
          if (where.organizationId && r.organizationId !== where.organizationId) return false;
          if (where.status?.not && r.status === where.status.not) return false;
          return true;
        });
        const row = matches[matches.length - 1] ?? null;
        if (!row) return null;
        return { ...row, installation: include?.installation ? state.installations.get(row.installationId) : undefined };
      },
      findMany: async ({ where, include }) => {
        return [...state.projectRepos.values()]
          .filter((r) => {
            if (where.githubRepoId && r.githubRepoId !== where.githubRepoId) return false;
            if (where.status && typeof where.status === "string" && r.status !== where.status) return false;
            if (where.installation?.githubInstallationId) {
              const inst = state.installations.get(r.installationId);
              if (inst?.githubInstallationId !== where.installation.githubInstallationId) return false;
            }
            return true;
          })
          .map((r) => ({ ...r, installation: include?.installation ? state.installations.get(r.installationId) : undefined }));
      },
      create: async ({ data, include }) => {
        const now = new Date();
        for (const r of state.projectRepos.values()) {
          if (data.activeLock && r.projectId === data.projectId && r.activeLock === data.activeLock) {
            throw Object.assign(new Error("Unique"), { code: "P2002" });
          }
        }
        const row = {
          id: nextId("prp"),
          openPrCount: 0,
          lastSyncedAt: null,
          disconnectedAt: null,
          ...data,
          connectedAt: now,
          createdAt: now,
          updatedAt: now,
        };
        state.projectRepos.set(row.id, row);
        return { ...row, installation: include?.installation ? state.installations.get(row.installationId) : undefined };
      },
      update: async ({ where, data, include }) => {
        const row = state.projectRepos.get(where.id);
        Object.assign(row, data, { updatedAt: new Date() });
        return {
          ...row,
          installation: include?.installation ? state.installations.get(row.installationId) : undefined,
        };
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const r of state.projectRepos.values()) {
          if (where.id && r.id !== where.id) continue;
          if (where.installationId && r.installationId !== where.installationId) continue;
          if (where.githubRepoId?.in && !where.githubRepoId.in.includes(r.githubRepoId)) continue;
          if (where.status?.in && !where.status.in.includes(r.status)) continue;
          if (where.status?.not && r.status === where.status.not) continue;
          if (typeof where.status === "string" && r.status !== where.status) continue;
          Object.assign(r, data, { updatedAt: new Date() });
          count++;
        }
        return { count };
      },
    },
    pullRequest: {
      upsert: async ({ where, create, update }) => {
        const k = where.projectRepositoryId_number;
        for (const pr of state.pullRequests.values()) {
          if (pr.projectRepositoryId === k.projectRepositoryId && pr.number === k.number) {
            Object.assign(pr, update, { updatedAt: new Date() });
            return { ...pr };
          }
        }
        const now = new Date();
        const row = { id: nextId("ghpr"), ...create, createdAt: now, updatedAt: now };
        state.pullRequests.set(row.id, row);
        return { ...row };
      },
      count: async ({ where }) => {
        return [...state.pullRequests.values()].filter((pr) => matchPullRequestWhere(pr, where)).length;
      },
      findMany: async ({ where }) => {
        return [...state.pullRequests.values()]
          .filter((pr) => matchPullRequestWhere(pr, where))
          .map((pr) => ({
            ...pr,
            _count: {
              reviewComments: [...state.prComments.values()].filter((c) => c.pullRequestId === pr.id).length,
              taskLinks: [...state.taskPrLinks.values()].filter((l) => l.pullRequestId === pr.id).length,
            },
          }));
      },
      findFirst: async ({ where }) => {
        for (const pr of state.pullRequests.values()) {
          if (!matchPullRequestWhere(pr, where)) continue;
          return {
            ...pr,
            project: state.projects.get(pr.projectId),
            _count: {
              reviewComments: [...state.prComments.values()].filter((c) => c.pullRequestId === pr.id).length,
              taskLinks: [...state.taskPrLinks.values()].filter((l) => l.pullRequestId === pr.id).length,
            },
          };
        }
        return null;
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const pr of state.pullRequests.values()) {
          if (!matchPullRequestWhere(pr, where)) continue;
          Object.assign(pr, data, { updatedAt: new Date() });
          count++;
        }
        return { count };
      },
    },
    pullRequestReviewComment: {
      create: async ({ data }) => {
        const now = new Date();
        const row = { id: nextId("prc"), status: "OPEN", resolvedById: null, resolvedAt: null, editedAt: null, ...data, createdAt: now, updatedAt: now };
        state.prComments.set(row.id, row);
        return {
          ...row,
          author: row.authorId ? state.users.get(row.authorId) ?? null : null,
          resolvedBy: null,
        };
      },
      findMany: async ({ where }) => {
        return [...state.prComments.values()]
          .filter((c) => c.pullRequestId === where.pullRequestId)
          .map((c) => ({
            ...c,
            author: c.authorId ? state.users.get(c.authorId) ?? null : null,
            resolvedBy: c.resolvedById ? state.users.get(c.resolvedById) ?? null : null,
          }));
      },
      findFirst: async ({ where }) => {
        for (const c of state.prComments.values()) {
          if (where.id && c.id !== where.id) continue;
          if (where.pullRequestId && c.pullRequestId !== where.pullRequestId) continue;
          if (where.projectId && c.projectId !== where.projectId) continue;
          if (where.organizationId && c.organizationId !== where.organizationId) continue;
          return c;
        }
        return null;
      },
      update: async ({ where, data }) => {
        const c = state.prComments.get(where.id);
        Object.assign(c, data, { updatedAt: new Date() });
        return {
          ...c,
          author: c.authorId ? state.users.get(c.authorId) ?? null : null,
          resolvedBy: c.resolvedById ? state.users.get(c.resolvedById) ?? null : null,
        };
      },
      delete: async ({ where }) => {
        const c = state.prComments.get(where.id);
        state.prComments.delete(where.id);
        return c;
      },
    },
    pullRequestInternalReview: {
      upsert: async ({ where, create, update }) => {
        const k = where.pullRequestId_reviewerId;
        for (const r of state.prReviews.values()) {
          if (r.pullRequestId === k.pullRequestId && r.reviewerId === k.reviewerId) {
            Object.assign(r, update, { updatedAt: new Date() });
            return { ...r, reviewer: state.users.get(r.reviewerId) ?? null };
          }
        }
        const now = new Date();
        const row = { id: nextId("prr"), ...create, createdAt: now, updatedAt: now };
        state.prReviews.set(row.id, row);
        return { ...row, reviewer: state.users.get(row.reviewerId) ?? null };
      },
      findMany: async ({ where }) => {
        return [...state.prReviews.values()]
          .filter((r) => r.pullRequestId === where.pullRequestId)
          .map((r) => ({ ...r, reviewer: state.users.get(r.reviewerId) ?? null }));
      },
    },
    taskPullRequestLink: {
      findUnique: async ({ where }) => {
        const k = where.taskId_pullRequestId;
        for (const l of state.taskPrLinks.values()) {
          if (l.taskId === k.taskId && l.pullRequestId === k.pullRequestId) return l;
        }
        return null;
      },
      create: async ({ data }) => {
        const row = { id: nextId("tpl"), ...data, createdAt: new Date() };
        state.taskPrLinks.set(row.id, row);
        return row;
      },
      deleteMany: async ({ where }) => {
        let count = 0;
        for (const [id, l] of state.taskPrLinks.entries()) {
          if (where.taskId && l.taskId !== where.taskId) continue;
          if (where.pullRequestId && l.pullRequestId !== where.pullRequestId) continue;
          state.taskPrLinks.delete(id);
          count++;
        }
        return { count };
      },
      findMany: async ({ where }) => {
        return [...state.taskPrLinks.values()]
          .filter((l) => {
            if (where.taskId && l.taskId !== where.taskId) return false;
            if (where.pullRequestId && l.pullRequestId !== where.pullRequestId) return false;
            if (where.pullRequest?.projectRepository?.status) {
              const pr = state.pullRequests.get(l.pullRequestId);
              const repo = pr ? state.projectRepos.get(pr.projectRepositoryId) : null;
              if (repo?.status !== where.pullRequest.projectRepository.status) return false;
            }
            return true;
          })
          .map((l) => {
            const pr = state.pullRequests.get(l.pullRequestId);
            const repo = pr ? state.projectRepos.get(pr.projectRepositoryId) : null;
            const task = state.tasks.get(l.taskId);
            return {
              ...l,
              pullRequest: pr ? { ...pr, projectRepository: { fullName: repo?.fullName ?? "" } } : null,
              task: task ? { ...task, assignee: task.assigneeId ? state.users.get(task.assigneeId) ?? null : null } : null,
            };
          });
      },
    },
    gitHubWebhookDelivery: {
      updateMany: async ({ where, data }) => {
        const row = state.webhookDeliveries.get(where.deliveryId);
        if (!row || row.status !== where.status) return { count: 0 };
        Object.assign(row, data); return { count: 1 };
      },
      create: async ({ data }) => {
        if (state.webhookDeliveries.has(data.deliveryId)) {
          throw Object.assign(new Error("Unique"), { code: "P2002" });
        }
        const row = { id: nextId("whd"), errorMessage: null, processedAt: null, ...data, receivedAt: new Date() };
        state.webhookDeliveries.set(data.deliveryId, row);
        return row;
      },
      update: async ({ where, data }) => {
        const row = state.webhookDeliveries.get(where.deliveryId);
        Object.assign(row, data);
        return row;
      },
    },
    $transaction: async (fn) => fn(prisma),
  };

  const mockConfigService = new GitHubConfigService({
    get: () =>
      options.unconfigured
        ? { apiBaseUrl: "https://api.github.com" }
        : {
            appId: "999001",
            appSlug: "devcollab-local-app",
            privateKey: TEST_PEM,
            webhookSecret: options.webhookSecret ?? "whsec_test_secret_1234567890",
            apiBaseUrl: "https://api.github.com",
          },
  });

  mockConfigService.requireUserAuthorizationConfig = () => ({ clientId: "test-client", clientSecret: "test-secret", callbackUrl: "http://localhost:3000/api/workspace/integrations/github/callback", encryptionKey: Buffer.alloc(32, 7) });
  const client = new GitHubAppClientService(mockConfigService);
  let ghRevoked = false;
  let headSha = "sha_v1_initial";
  let prState = "open";
  let prMergedAt = null;
  let prReviewsFromGh = [{ id: 88, user: { login: "octoreviewer" }, state: "COMMENTED", submitted_at: "2026-11-27T10:00:00Z" }];
  let prFilesFromGh = [
    {
      sha: "f1",
      filename: "src/app.ts",
      status: "modified",
      additions: 2,
      deletions: 1,
      changes: 3,
      patch: "@@ -1,3 +1,4 @@\n const a = 1;\n-const b = 2;\n+const b = 3;\n+const c = 4;",
      blob_url: "https://github.com/acme/web/blob/sha/src/app.ts",
    },
    {
      sha: "f2",
      filename: "assets/logo.png",
      status: "added",
      additions: 0,
      deletions: 0,
      changes: 0,
      blob_url: "https://github.com/acme/web/blob/sha/assets/logo.png",
    },
    {
      sha: "f3",
      filename: "package-lock.json",
      status: "modified",
      additions: 1800,
      deletions: 200,
      changes: 2000,
      blob_url: "https://github.com/acme/web/blob/sha/package-lock.json",
    },
  ];

  client.setTransportForTesting({
    async request(url, init) {
      if (url.endsWith("/login/oauth/access_token")) {
        const body = JSON.parse(init.body);
        assert.ok(body.code_verifier);
        return { status: 200, headers: { get: () => null }, json: { access_token: `ghu_test_${body.code}`, expires_in: 28800 } };
      }
      if (url.endsWith("/user")) return { status: 200, headers: { get: () => null }, json: { id: 123 } };
      if (url.includes("/user/installations?")) return { status: 200, headers: { get: () => null }, json: { installations: options.noUserInstallations ? [] : [{ id: 77001, app_id: 999001, account: { login: "acme-org", type: "Organization" } }] } };
      if (url.includes("/branches/")) return { status: 200, headers: { get: () => null }, json: { name: decodeURIComponent(url.split("/branches/")[1]), commit: { sha: "a".repeat(40) } } };
      if (url.includes("/branches?")) return { status: 200, headers: { get: () => null }, json: [{ name: "develop" }, { name: "main" }] };
      if (ghRevoked && !url.includes("/app/installations/")) {
        return { status: 403, headers: { get: () => null }, json: { message: "Bad credentials / revoked" } };
      }
      if (url.endsWith("/app/installations/77001")) {
        return ghRevoked
          ? { status: 404, headers: { get: () => null }, json: { message: "Not Found" } }
          : {
              status: 200,
              headers: { get: () => null },
              json: { id: 77001, app_id: 999001, account: { login: "acme-org", type: "Organization", avatar_url: null } },
            };
      }
      if (url.endsWith("/app/installations/77001/access_tokens")) {
        return {
          status: 201,
          headers: { get: () => null },
          json: { token: "ghs_short_lived_mock_token", expires_at: new Date(Date.now() + 3600_000).toISOString() },
        };
      }
      if ((url.includes("/installation/repositories") || url.includes("/user/installations/77001/repositories"))) {
        return {
          status: 200,
          headers: { get: () => null },
          json: {
            total_count: 1,
            repositories: [
              {
                id: 55001,
                name: "devcollab-demo",
                full_name: "acme-org/devcollab-demo",
                private: true,
                html_url: "https://github.com/acme-org/devcollab-demo",
                description: "Private test repo",
                default_branch: "main",
                owner: { login: "acme-org" },
              },
            ],
          },
        };
      }
      if ((url.endsWith("/repos/acme-org/devcollab-demo") || url.endsWith("/repositories/55001"))) {
        return {
          status: 200,
          headers: { get: () => null },
          json: {
            id: 55001,
            name: "devcollab-demo",
            full_name: "acme-org/devcollab-demo",
            private: true,
            html_url: "https://github.com/acme-org/devcollab-demo",
            description: "Private test repo",
            default_branch: "main",
            owner: { login: "acme-org" },
          },
        };
      }
      if (url.includes("/repos/acme-org/devcollab-demo/pulls?")) {
        return {
          status: 200,
          headers: { get: () => null },
          json: [
            {
              id: 10101,
              number: 42,
              title: "Add GitHub diff viewer",
              body: "Implements unified and split diff viewer.",
              state: prState,
              draft: false,
              html_url: "https://github.com/acme-org/devcollab-demo/pull/42",
              user: { login: "dev-author", avatar_url: null },
              head: { ref: "feat/diff-viewer", sha: headSha },
              base: { ref: "main" },
              created_at: "2026-11-26T10:00:00Z",
              updated_at: "2026-11-27T11:00:00Z",
              merged_at: prMergedAt,
              closed_at: null,
            },
          ],
        };
      }
      if (url.endsWith("/repos/acme-org/devcollab-demo/pulls/42")) {
        return {
          status: 200,
          headers: { get: () => null },
          json: {
            id: 10101,
            number: 42,
            title: "Add GitHub diff viewer",
            body: "Implements unified and split diff viewer.",
            state: prState,
            draft: false,
            html_url: "https://github.com/acme-org/devcollab-demo/pull/42",
            user: { login: "dev-author", avatar_url: null },
            head: { ref: "feat/diff-viewer", sha: headSha },
            base: { ref: "main" },
            mergeable_state: "clean",
            additions: 1802,
            deletions: 201,
            changed_files: 3,
            created_at: "2026-11-26T10:00:00Z",
            updated_at: "2026-11-27T11:00:00Z",
            merged_at: prMergedAt,
            closed_at: null,
          },
        };
      }
      if (url.includes("/pulls/42/reviews")) {
        return { status: 200, headers: { get: () => null }, json: prReviewsFromGh };
      }
      if (url.includes("/pulls/42/files")) {
        return { status: 200, headers: { get: () => null }, json: prFilesFromGh };
      }
      return { status: 404, headers: { get: () => null }, json: { message: "Unhandled mock route" } };
    },
  });

  const dbService = { prisma };
  const authz = new AuthorizationService(dbService);
  const orgs = new OrganizationsService(dbService);
  const invitations = new InvitationsService(dbService);
  const projects = new ProjectsService(dbService);
  const tasks = new TasksService(dbService, authz);
  const github = new GitHubService(dbService, authz, mockConfigService, client);

  return {
    state,
    prisma,
    authz,
    orgs,
    invitations,
    projects,
    tasks,
    github,
    client,
    setRevoked: (v) => {
      ghRevoked = v;
    },
    setHeadSha: (sha) => {
      headSha = sha;
    },
    setPrMerged: () => {
      prState = "closed";
      prMergedAt = "2026-11-27T12:00:00Z";
    },
    seedUser(id, name, email) {
      const u = { id, name, email, image: null };
      state.users.set(id, u);
      return u;
    },
    signWebhook(bodyObj, secret = "whsec_test_secret_1234567890") {
      const rawBody = Buffer.from(JSON.stringify(bodyObj), "utf8");
      const sig = `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
      return { rawBody, sig };
    },
  };
}

test("Unconfigured GitHub App does not crash services and returns clean status", async () => {
  const env = createGitHubTestEnv({ unconfigured: true });
  env.seedUser("u1", "Owner", "owner@example.com");
  const org = await env.orgs.createOrganization("u1", { name: "Alpha" });
  const proj = await env.projects.createProject("u1", "OWNER", org.id, { name: "Core", key: "COR" });

  const overview = await env.github.getRepositoryOverview(org.id, proj.id, true);
  assert.equal(overview.githubApp.configured, false);
  assert.ok(overview.githubApp.missingFields.includes("GITHUB_APP_ID"));
  assert.equal(overview.repository, null);

  const prs = await env.github.listPullRequests(org.id, proj.id, true, {});
  assert.equal(prs.items.length, 0);
  assert.equal(prs.githubApp.configured, false);
});

test("GitHub App install flow, PM vs Member RBAC, private repo connect, cross-org isolation, sync & files", async () => {
  const env = createGitHubTestEnv();
  env.seedUser("u_owner", "Owner", "owner@example.com");
  env.seedUser("u_pm", "PM User", "pm@example.com");
  env.seedUser("u_member", "Member User", "member@example.com");
  env.seedUser("u_outsider", "Outsider", "outsider@example.com");

  const orgA = await env.orgs.createOrganization("u_owner", { name: "Org A" });
  const orgB = await env.orgs.createOrganization("u_outsider", { name: "Org B" });

  // Add PM and Member to Org A
  for (const [uid, email] of [["u_pm", "pm@example.com"], ["u_member", "member@example.com"]]) {
    const inv = await env.invitations.createInvitation("u_owner", "OWNER", orgA.id, { email, role: "MEMBER" });
    await env.invitations.acceptInvitation(uid, inv.token);
  }
  const projA = await env.projects.createProject("u_owner", "OWNER", orgA.id, { name: "Atlas", key: "ATL" });
  const projB = await env.projects.createProject("u_outsider", "OWNER", orgB.id, { name: "Other", key: "OTH" });
  await env.projects.assignRole("u_owner", "OWNER", null, orgA.id, projA.id, {
    userId: "u_pm",
    role: "PROJECT_MANAGER",
  });

  // Member fails ProjectAccessGuard("manage") for repository management
  const reflector = {
    getAllAndOverride: (key) => (key === "devcollab:projectMode" ? "manage" : undefined),
  };
  const manageGuard = new ProjectAccessGuard(reflector, env.authz);
  await assert.rejects(
    () =>
      manageGuard.canActivate({
        getHandler: () => ({}),
        getClass: () => ({}),
        switchToHttp: () => ({ getRequest: () => ({ userId: "u_member", params: { orgId: orgA.id, projectId: projA.id } }) }),
      }),
    (err) => err.getStatus() === 403,
  );

  // PM starts install flow and gets state URL
  const start = await env.github.startInstallSession("u_pm", orgA.id, projA.id);
  const stateParam = new URL(start.installUrl).searchParams.get("state");
  assert.ok(stateParam);

  // Different user (u_outsider) cannot steal or consume u_pm's state token
  await assert.rejects(
    () => env.github.completeInstallCallback("u_outsider", { state: stateParam, code: "valid-code", installationId: "77001" }),
    (err) => err.getStatus() === 403,
  );

  // PM completes callback cleanly, single-use replay rejected
  const cb = await env.github.completeInstallCallback("u_pm", {
    state: stateParam,
    code: "valid-code",
    installationId: "77001",
    setupAction: "install",
  });
  assert.equal(cb.status, "ready");
  await assert.rejects(
    () => env.github.completeInstallCallback("u_pm", { state: stateParam, code: "valid-code", installationId: "77001" }),
    (err) => err.getStatus() === 400,
  );

  // Org B cannot connect Org A's installation ID
  await assert.rejects(
    () => env.github.connectRepository("u_outsider", orgB.id, projB.id, { githubInstallationId: "77001", githubRepoId: "55001" }),
    (err) => err.getStatus() === 403,
  );

  // PM connects private repo -> triggers initial PR sync
  const connected = await env.github.connectRepository("u_pm", orgA.id, projA.id, {
    githubInstallationId: "77001",
    githubRepoId: "55001",
  });
  assert.equal(connected.fullName, "acme-org/devcollab-demo");
  assert.equal(connected.isPrivate, true);
  assert.equal(connected.openPrCount, 1);

  // Sync updates existing PR record instead of creating duplicate; rapid sync hits 429 cooldown
  await assert.rejects(
    () => env.github.syncProjectRepository(orgA.id, projA.id, true, false),
    (err) => err.getStatus() === 429,
  );
  const synced = await env.github.syncProjectRepository(orgA.id, projA.id, true, true);
  assert.equal(synced.openPrCount, 1);
  const prList = await env.github.listPullRequests(orgA.id, projA.id, false, { state: "OPEN", search: "#42" });
  assert.equal(prList.total, 1);
  assert.equal(prList.items[0].number, 42);

  // Binary, truncated/large diff files handled without crash
  const filesRes = await env.github.getPullRequestFiles(orgA.id, projA.id, 42);
  assert.equal(filesRes.files.length, 3);
  assert.equal(filesRes.files[0].filename, "src/app.ts");
  assert.equal(filesRes.files[1].isBinary, true);
  assert.equal(filesRes.files[2].isLarge, true);
  assert.equal(filesRes.files[2].isTruncated, true);

  // Outsider cannot read private repo PR details
  await assert.rejects(
    () => env.authz.requireProjectAccess("u_outsider", orgA.id, projA.id, "view"),
    (err) => err.getStatus() === 403,
  );
});

test("Internal review comments, version staleness, separate decisions, task links, webhooks & disconnect", async () => {
  const env = createGitHubTestEnv();
  env.seedUser("u_owner", "Owner", "owner@example.com");
  env.seedUser("u_dev", "Dev", "dev@example.com");
  const org = await env.orgs.createOrganization("u_owner", { name: "Acme" });
  const inv = await env.invitations.createInvitation("u_owner", "OWNER", org.id, { email: "dev@example.com", role: "MEMBER" });
  await env.invitations.acceptInvitation("u_dev", inv.token);
  const proj = await env.projects.createProject("u_owner", "OWNER", org.id, { name: "Platform", key: "PLT" });
  const task = await env.tasks.createTask("u_owner", true, org.id, proj.id, {
    title: "Ship code review",
    assigneeId: "u_dev",
  });

  const start = await env.github.startInstallSession("u_owner", org.id, proj.id);
  const stateParam = new URL(start.installUrl).searchParams.get("state");
  await env.github.completeInstallCallback("u_owner", { state: stateParam, code: "valid-code", installationId: "77001" });
  await env.github.connectRepository("u_owner", org.id, proj.id, { githubInstallationId: "77001", githubRepoId: "55001" });

  // Dev comments on a specific file + line, records internal approval, and links PR #42 to task
  const comment = await env.github.createReviewComment("u_dev", false, org.id, proj.id, 42, {
    body: "Looks solid on line 3.",
    filePath: "src/app.ts",
    lineNumber: 3,
    lineSide: "RIGHT",
  });
  assert.equal(comment.commitSha, "sha_v1_initial");
  assert.equal(comment.isOutdated, false);

  // Even Owner cannot edit Dev's internal comment (author-only edit)
  await assert.rejects(
    () => env.github.editReviewComment("u_owner", true, org.id, proj.id, 42, comment.id, "Hijack"),
    (err) => err.getStatus() === 403,
  );

  // Dev records DevCollab internal approval (separate from GitHub's COMMENTED state)
  const internalRev = await env.github.upsertInternalReview("u_dev", org.id, proj.id, 42, {
    decision: "INTERNALLY_APPROVED",
    summary: "Tested locally.",
  });
  assert.equal(internalRev.decision, "INTERNALLY_APPROVED");
  assert.equal(internalRev.commitSha, "sha_v1_initial");

  // Link task to PR -> creates PR_LINKED TaskActivity
  const prRow = [...env.state.pullRequests.values()][0];
  await env.github.linkTaskAndPullRequest("u_dev", org.id, proj.id, { taskId: task.id, pullRequestId: prRow.id });
  const taskAfterLink = await env.tasks.getTaskDetail(org.id, proj.id, task.id, "u_dev", false);
  assert.equal(taskAfterLink.linkedPullRequests.length, 1);
  assert.equal(taskAfterLink.activities[0].eventType, "PR_LINKED");

  // Invalid webhook signature rejected with 401
  const badPayload = Buffer.from(JSON.stringify({ action: "synchronize" }), "utf8");
  await assert.rejects(
    () =>
      env.github.processWebhook({
        deliveryId: "deliv-1",
        event: "pull_request",
        signature256: "sha256=" + "0".repeat(64),
        rawBody: badPayload,
      }),
    (err) => err.getStatus() === 401,
  );

  // Valid synchronize webhook updates headSha -> makes prior review/comment outdated!
  env.setHeadSha("sha_v2_updated");
  const syncWh = env.signWebhook({
    action: "synchronize",
    installation: { id: 77001 },
    repository: { id: 55001 },
    pull_request: {
      id: 10101,
      number: 42,
      title: "Add GitHub diff viewer",
      body: "Implements unified and split diff viewer.",
      state: "open",
      draft: false,
      html_url: "https://github.com/acme-org/devcollab-demo/pull/42",
      user: { login: "dev-author" },
      head: { ref: "feat/diff-viewer", sha: "sha_v2_updated" },
      base: { ref: "main" },
      created_at: "2026-11-26T10:00:00Z",
      updated_at: "2026-11-27T11:30:00Z",
      merged_at: null,
      closed_at: null,
    },
  });
  const whRes1 = await env.github.processWebhook({
    deliveryId: "deliv-sync-1",
    event: "pull_request",
    signature256: syncWh.sig,
    rawBody: syncWh.rawBody,
  });
  assert.equal(whRes1.status, "PROCESSED");

  // Duplicate webhook delivery is deduplicated cleanly
  const whResDup = await env.github.processWebhook({
    deliveryId: "deliv-sync-1",
    event: "pull_request",
    signature256: syncWh.sig,
    rawBody: syncWh.rawBody,
  });
  assert.equal(whResDup.duplicate, true);

  // Version awareness: internal approval & comment now flagged isOutdated === true, GitHub decision untouched
  const detailAfterWh = await env.github.getPullRequestDetail(org.id, proj.id, 42, "u_dev", false);
  assert.equal(detailAfterWh.internalReviews[0].isOutdated, true);
  assert.equal(detailAfterWh.comments[0].isOutdated, true);
  assert.equal(detailAfterWh.pullRequest.githubReviewDecision, "COMMENTED");

  // Merging PR via webhook sets PR state=MERGED without auto-closing linked DevCollab task
  env.setPrMerged();
  const mergeWh = env.signWebhook({
    action: "closed",
    installation: { id: 77001 },
    repository: { id: 55001 },
    pull_request: {
      id: 10101,
      number: 42,
      title: "Add GitHub diff viewer",
      body: "Implements unified and split diff viewer.",
      state: "closed",
      draft: false,
      html_url: "https://github.com/acme-org/devcollab-demo/pull/42",
      user: { login: "dev-author" },
      head: { ref: "feat/diff-viewer", sha: "sha_v2_updated" },
      base: { ref: "main" },
      created_at: "2026-11-26T10:00:00Z",
      updated_at: "2026-11-27T12:00:00Z",
      merged_at: "2026-11-27T12:00:00Z",
      closed_at: "2026-11-27T12:00:00Z",
    },
  });
  await env.github.processWebhook({
    deliveryId: "deliv-merge-1",
    event: "pull_request",
    signature256: mergeWh.sig,
    rawBody: mergeWh.rawBody,
  });
  const taskAfterMerge = await env.tasks.getTaskDetail(org.id, proj.id, task.id, "u_dev", false);
  assert.equal(taskAfterMerge.status, "TODO");
  assert.equal(taskAfterMerge.linkedPullRequests[0].state, "MERGED");

  // Revocation webhook marks repo ACCESS_REVOKED cleanly and fails files fetch gracefully
  const revokeWh = env.signWebhook({
    action: "deleted",
    installation: { id: 77001 },
  });
  env.setRevoked(true);
  await env.github.processWebhook({
    deliveryId: "deliv-revoke-1",
    event: "installation",
    signature256: revokeWh.sig,
    rawBody: revokeWh.rawBody,
  });
  const revokedFiles = await env.github.getPullRequestFiles(org.id, proj.id, 42);
  assert.ok(revokedFiles.unavailableReason);

  // Disconnect hides repo data and preserves DevCollab task records
  await env.github.disconnectRepository("u_owner", org.id, proj.id);
  const overviewAfterDisconnect = await env.github.getRepositoryOverview(org.id, proj.id, true);
  assert.equal(overviewAfterDisconnect.repository, null);
  const taskAfterDisconnect = await env.tasks.getTaskDetail(org.id, proj.id, task.id, "u_owner", true);
  assert.equal(taskAfterDisconnect.id, task.id);
  assert.equal(taskAfterDisconnect.linkedPullRequests.length, 0);
});

test("GitHub App slug validation, safe URL normalization, private key PEM formatting, and install URL/callback security", async () => {
  // Valid bare slugs
  assert.equal(normalizeGitHubAppSlug("devcollab-scorpion950"), "devcollab-scorpion950");
  assert.equal(normalizeGitHubAppSlug("  DevCollab-App1 "), "devcollab-app1");

  // Explicitly supported GitHub App URL formats normalize safely
  assert.deepEqual(parseGitHubAppSlug("https://github.com/apps/devcollab-scorpion950"), {
    slug: "devcollab-scorpion950",
    normalizedFromUrl: true,
  });
  assert.deepEqual(
    parseGitHubAppSlug("https://github.com/apps/devcollab-scorpion950/installations/new"),
    { slug: "devcollab-scorpion950", normalizedFromUrl: true },
  );
  assert.deepEqual(
    parseGitHubAppSlug("https://github.com/settings/apps/devcollab-scorpion950/"),
    { slug: "devcollab-scorpion950", normalizedFromUrl: true },
  );

  // Reject malformed strings, accidental nested KEY=, wrong hosts, and arbitrary URLs
  for (const bad of [
    "GITHUB_APP_SLUG=devcollab-scorpion950",
    "https%3A%2F%2Fgithub.com%2Fsettings%2Fapps%2Fdevcollab-scorpion950",
    "http://github.com/apps/devcollab-scorpion950",
    "https://evil.example.com/apps/devcollab-scorpion950",
    "https://github.com/Scorpion950/DevCollab",
    "https://github.com/apps/devcollab-scorpion950?foo=bar",
    "-invalid-slug",
    "invalid_slug_with_underscore",
  ]) {
    assert.throws(() => normalizeGitHubAppSlug(bad), /GITHUB_APP_SLUG/i);
    assert.throws(
      () => validateEnvironment({ PORT: 4000, GITHUB_APP_SLUG: bad }),
      /GITHUB_APP_SLUG/i,
    );
  }

  // Runtime GitHubConfigService and startInstallSession refuse malformed slug
  const prevEnv = {
    appId: process.env.GITHUB_APP_ID,
    appSlug: process.env.GITHUB_APP_SLUG,
    pem: process.env.GITHUB_APP_PRIVATE_KEY,
  };
  try {
    process.env.GITHUB_APP_ID = "6040714";
    process.env.GITHUB_APP_PRIVATE_KEY = `"${TEST_PEM.replace(/\n/g, "\\n")}"`;
    process.env.GITHUB_APP_SLUG = "GITHUB_APP_SLUG=devcollab-scorpion950";

    const badCfg = new GitHubConfigService();
    const badStatus = badCfg.getStatus();
    assert.equal(badStatus.configured, false);
    assert.equal(badStatus.appSlug, null);
    assert.ok(badStatus.missingFields.some((f) => f.includes("GITHUB_APP_SLUG")));
    assert.throws(() => badCfg.requireAppCredentials(), /not configured/i);

    // Valid slug + quoted escaped PEM parses cleanly and generates valid install URL
    process.env.GITHUB_APP_SLUG = "https://github.com/settings/apps/devcollab-scorpion950";
    const goodCfg = new GitHubConfigService();
    goodCfg.requireUserAuthorizationConfig = () => ({ clientId: "test-client", clientSecret: "test-secret", callbackUrl: "http://localhost:3000/api/workspace/integrations/github/callback", encryptionKey: Buffer.alloc(32, 7) });
    const goodStatus = goodCfg.getStatus();
    assert.equal(goodStatus.configured, true);
    assert.equal(goodStatus.appSlug, "devcollab-scorpion950");

    const env = createGitHubTestEnv();
    env.seedUser("u_owner", "Owner", "owner@example.com");
    env.seedUser("u_other", "Other", "other@example.com");
    const org = await env.orgs.createOrganization("u_owner", { name: "Slug Test Org" });
    const proj = await env.projects.createProject("u_owner", "OWNER", org.id, {
      name: "Slug Repo",
      key: "SLG",
    });

    // Wire real GitHubConfigService with normalized URL slug and mocked DB/authz
    const ghClient = new GitHubAppClientService(goodCfg);
    const ghService = new GitHubService({ prisma: env.prisma }, env.authz, goodCfg, ghClient);
    const installStart = await ghService.startInstallSession("u_owner", org.id, proj.id, { install: true });
    assert.match(
      installStart.installUrl,
      /^https:\/\/github\.com\/apps\/devcollab-scorpion950\/installations\/new\?state=[^&/]+$/,
    );

    // Defensive check: even if requireAppCredentials returned an unsafe slug, startInstallSession refuses it
    const poisonedService = new GitHubService(
      { prisma: env.prisma },
      env.authz,
      {
        requireAppCredentials: () => ({
          appId: "6040714",
          appSlug: "https://github.com/evil",
          privateKey: goodCfg.requireAppCredentials().privateKey,
          apiBaseUrl: "https://api.github.com",
        }),
      },
      ghClient,
    );
    await assert.rejects(
      () => poisonedService.startInstallSession("u_owner", org.id, proj.id),
      /Invalid GitHub App configuration/i,
    );

    // Replay, expiry, & actor binding on callback
    const urlObj = new URL(installStart.installUrl);
    const rawState = urlObj.searchParams.get("state");
    assert.ok(rawState);

    await assert.rejects(
      () =>
        ghService.completeInstallCallback("u_other", {
          state: rawState,
          setupAction: "cancel",
        }),
      /another user/i,
    );

    // Expired state fails cleanly
    const expSession = await ghService.startInstallSession("u_owner", org.id, proj.id);
    const expRawState = new URL(expSession.installUrl).searchParams.get("state");
    for (const s of env.state.installSessions.values()) {
      if (s.expiresAt > new Date() && s.consumedAt === null) {
        s.expiresAt = new Date(Date.now() - 60_000);
      }
    }
    // Restore original session expiry by recreating clean one, wait: keep rawState unexpired!
    // Reset only the second session:
    const sessions = [...env.state.installSessions.values()];
    sessions[0].expiresAt = new Date(Date.now() + 600_000);
    await assert.rejects(
      () =>
        ghService.completeInstallCallback("u_owner", {
          state: expRawState,
          setupAction: "cancel",
        }),
      /invalid or has expired/i,
    );

    const cancelRes = await ghService.completeInstallCallback("u_owner", {
      state: rawState,
      setupAction: "cancel",
    });
    assert.equal(cancelRes.status, "cancelled");
    assert.equal(cancelRes.projectId, proj.id);

    // Reusing consumed state fails (replay protection)
    await assert.rejects(
      () =>
        ghService.completeInstallCallback("u_owner", {
          state: rawState,
          setupAction: "cancel",
        }),
      /already been used|invalid or has expired/i,
    );
  } finally {
    process.env.GITHUB_APP_ID = prevEnv.appId;
    process.env.GITHUB_APP_SLUG = prevEnv.appSlug;
    process.env.GITHUB_APP_PRIVATE_KEY = prevEnv.pem;
  }
});

test("Authorized manager can list and update selected baseBranch on an already-connected repository", async () => {
  const env = createGitHubTestEnv();
  const { org, project } = await setupAuthorizedProject(env);
  await env.github.connectRepository("owner", org.id, project.id, {
    githubInstallationId: "77001",
    githubRepoId: "55001",
    baseBranch: "main",
  });
  const branches = await env.github.listConnectedRepositoryBranches("owner", org.id, project.id, 1);
  assert.deepEqual(branches, ["develop", "main"]);
  const updated = await env.github.updateSelectedBranch("owner", org.id, project.id, {
    baseBranch: "develop",
  });
  assert.equal(updated.baseBranch, "develop");
});
