import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import process from "node:process";
import { test } from "node:test";
import { URL } from "node:url";

const {
  AbortSignal,
  FormData,
  Headers,
  TextEncoder,
  URLSearchParams,
  fetch,
} = globalThis;

const require = createRequire(import.meta.url);
const { SignJWT } = require("jose");
const { getDatabase } = require("@devcollab/database");

const url = process.env.E2E_DATABASE_URL && new URL(process.env.E2E_DATABASE_URL);
if (!url || process.env.DATABASE_URL !== url.href ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    !/(^|[_-])(test|e2e)([_-]|$)/i.test(url.pathname.slice(1))) {
  throw new Error("Run scripts/run-e2e.mjs with a disposable local E2E_DATABASE_URL.");
}

const workerRequire = createRequire(new URL("../../worker/package.json", import.meta.url));
const { AgentWorkerProcessor } = workerRequire("./dist/job-processor.js");
const { SandboxRunner } = workerRequire("./dist/sandbox-runner.js");
const { AiProviderError, createSafeTarGzFromEntries } = workerRequire("@devcollab/ai-core");

const web = (process.env.E2E_WEB_URL || "http://localhost:3000").replace(/\/$/, "");
const api = (process.env.E2E_API_URL || "http://localhost:4000/api").replace(/\/$/, "");

class CookieJar {
  constructor() {
    this.cookies = new Map();
  }
  capture(response) {
    const setCookies = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
    for (const raw of setCookies) {
      const [pair] = raw.split(";");
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const val = pair.slice(eq + 1).trim();
      if (!val) this.cookies.delete(name);
      else this.cookies.set(name, val);
    }
  }
  set(name, value) {
    if (!value) this.cookies.delete(name);
    else this.cookies.set(name, value);
  }
  header() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

async function fetchWithJar(jar, url, init = {}) {
  const headers = new Headers(init.headers || {});
  const cookieHeader = jar.header();
  if (cookieHeader) headers.set("Cookie", cookieHeader);
  const res = await fetch(url, {
    ...init,
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
  jar.capture(res);
  return res;
}

async function extractActionForm(html, matchField) {
  for (const [form] of html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)) {
    if (!form.includes(matchField)) continue;
    const body = new FormData();
    for (const [input] of form.matchAll(/<input\b[^>]*type="hidden"[^>]*>/g)) {
      const name = input.match(/name="([^"]+)"/)?.[1];
      const value = input.match(/value="([^"]*)"/)?.[1] ?? "";
      if (name) body.append(name, value.replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
    }
    return body;
  }
  throw new Error(`Could not locate form containing ${matchField}`);
}

async function registerAndSignIn(jar, { name, email, password }) {
  const pageRes = await fetchWithJar(jar, `${web}/auth/sign-up`);
  assert.equal(pageRes.status, 200);
  const html = await pageRes.text();
  const body = await extractActionForm(html, 'name="confirm"');
  body.set("name", name);
  body.set("email", email);
  body.set("password", password);
  body.set("confirm", password);

  const postRes = await fetchWithJar(jar, `${web}/auth/sign-up`, {
    method: "POST",
    headers: { Origin: web },
    body,
  });
  assert.ok([200, 303, 307].includes(postRes.status));
  if ([...jar.cookies.keys()].some((k) => k.includes("session-token"))) return;

  const csrfRes = await fetchWithJar(jar, `${web}/api/auth/csrf`);
  const { csrfToken } = await csrfRes.json();
  const params = new URLSearchParams({ csrfToken, email, password, callbackUrl: "/welcome" });
  const cbRes = await fetchWithJar(jar, `${web}/api/auth/callback/credentials`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: web },
    body: params.toString(),
  });
  assert.ok([200, 302, 303].includes(cbRes.status));
}

async function signAssertion(userId) {
  const secret = process.env.INTERNAL_AUTH_SECRET;
  assert.ok(secret && secret.length >= 32, "INTERNAL_AUTH_SECRET must be set (>= 32 chars)");
  return new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("devcollab-web")
    .setAudience("devcollab-api")
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime("30s")
    .sign(new TextEncoder().encode(secret));
}

async function apiJson(userId, apiPath, init = {}) {
  const token = await signAssertion(userId);
  const headers = new Headers(init.headers || {});
  headers.set("Authorization", `Bearer ${token}`);
  if (init.body !== undefined) headers.set("Content-Type", "application/json");
  const res = await fetch(`${api}${apiPath.startsWith("/") ? apiPath : `/${apiPath}`}`, {
    ...init,
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, ok: res.ok, json };
}

async function bffJson(jar, bffPath, init = {}) {
  const headers = new Headers(init.headers || {});
  headers.set("Origin", web);
  if (init.body !== undefined) headers.set("Content-Type", "application/json");
  const res = await fetchWithJar(jar, `${web}${bffPath}`, {
    ...init,
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, ok: res.ok, headers: res.headers, json };
}

function taskSnapshotHash(task) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        title: task.title,
        description: task.description ?? "",
        status: task.status,
        priority: task.priority,
        labels: [...(task.labels ?? [])].sort(),
      }),
    )
    .digest("hex");
}

test("Brick 6 E2E: AI workspace routes, preflight safety, RBAC, stale-context plan approval, revisions & internal acceptance", async () => {
  const db = getDatabase();
  const runId = randomUUID().slice(0, 8);
  const password = `Br6-${runId}-SecretPass!`;
  const ownerEmail = `brick6-${runId}-owner@example.com`;
  const devEmail = `brick6-${runId}-dev@example.com`;
  const outsiderEmail = `brick6-${runId}-outsider@example.com`;

  const createdUserIds = [];
  const createdOrgIds = [];
  const createdInstallationIds = [];

  try {
    // 1. Anonymous protection on Brick 6 UI and BFF routes
    const anonJar = new CookieJar();
    for (const p of ["/app/projects/fake/ai", "/app/projects/fake/tasks/fake/agent"]) {
      const res = await fetchWithJar(anonJar, `${web}${p}`);
      assert.equal(res.status, 307);
      assert.match(res.headers.get("location") ?? "", /\/auth\/sign-in/);
    }
    const anonBff = await bffJson(anonJar, "/api/workspace/projects/fake/ai/status");
    assert.equal(anonBff.status, 401);

    // 2. Register Owner, Developer, Outsider
    const ownerJar = new CookieJar();
    const devJar = new CookieJar();
    const outsiderJar = new CookieJar();

    await registerAndSignIn(ownerJar, { name: "Brick6 Owner", email: ownerEmail, password });
    await registerAndSignIn(devJar, { name: "Brick6 Dev", email: devEmail, password });
    await registerAndSignIn(outsiderJar, { name: "Brick6 Outsider", email: outsiderEmail, password });

    const [ownerRow, devRow, outsiderRow] = await Promise.all([
      db.user.findUnique({ where: { email: ownerEmail }, select: { id: true } }),
      db.user.findUnique({ where: { email: devEmail }, select: { id: true } }),
      db.user.findUnique({ where: { email: outsiderEmail }, select: { id: true } }),
    ]);
    assert.ok(ownerRow && devRow && outsiderRow);
    createdUserIds.push(ownerRow.id, devRow.id, outsiderRow.id);

    // 3. Create Org + Project + Invite Dev (assign DEVELOPER role)
    const orgRes = await apiJson(ownerRow.id, "/organizations", {
      method: "POST",
      body: { name: `Brick6 Org ${runId}`, slug: `br6-${runId}` },
    });
    assert.equal(orgRes.status, 201);
    const orgId = orgRes.json.id;
    createdOrgIds.push(orgId);

    const inv = await apiJson(ownerRow.id, `/organizations/${orgId}/invitations`, {
      method: "POST",
      body: { email: devEmail, role: "MEMBER" },
    });
    assert.equal(inv.status, 201);
    await apiJson(devRow.id, "/invitations/accept", {
      method: "POST",
      body: { token: inv.json.token },
    });

    const projRes = await apiJson(ownerRow.id, `/organizations/${orgId}/projects`, {
      method: "POST",
      body: { name: "Hyperion Engine", key: "HYP" },
    });
    assert.equal(projRes.status, 201);
    const projId = projRes.json.id;

    await apiJson(ownerRow.id, `/organizations/${orgId}/projects/${projId}/roles`, {
      method: "PUT",
      body: { userId: devRow.id, role: "DEVELOPER" },
    });

    ownerJar.set("devcollab.active.org", orgId);
    devJar.set("devcollab.active.org", orgId);

    // 4. Create task via BFF
    const taskRes = await bffJson(ownerJar, `/api/workspace/projects/${projId}/tasks`, {
      method: "POST",
      body: { title: "Fix calculator addition", description: "Replace subtraction with addition", status: "TODO", priority: "HIGH", assigneeId: devRow.id },
    });
    assert.equal(taskRes.status, 201);
    const task = taskRes.json;
    assert.equal(task.assignee?.id, devRow.id);

    // 5. Render Task Detail & AI Workspace pages (unconfigured AI/repo never crashes SSR)
    const taskHtmlRes = await fetchWithJar(ownerJar, `${web}/app/projects/${projId}/tasks/${task.id}`);
    assert.equal(taskHtmlRes.status, 200);
    const taskHtml = await taskHtmlRes.text();
    assert.match(taskHtml, /Run with AI/);

    const agentHtmlRes = await fetchWithJar(ownerJar, `${web}/app/projects/${projId}/tasks/${task.id}/agent`);
    assert.equal(agentHtmlRes.status, 200);
    const agentHtml = await agentHtmlRes.text();
    assert.match(agentHtml, /Execution Preflight/);

    const aiOverviewRes = await fetchWithJar(ownerJar, `${web}/app/projects/${projId}/ai`);
    assert.equal(aiOverviewRes.status, 200);

    // 6. Verify unconfigured AI/repo returns honest blockers via BFF and start fails safely (400/503)
    const statusRes = await bffJson(ownerJar, `/api/workspace/projects/${projId}/ai/status?taskId=${task.id}`);
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.headers.get("cache-control"), "private, no-store");
    assert.equal(statusRes.json.canTriggerAi, true);
    assert.ok(statusRes.json.blockingReasons.length >= 1);

    // Developer without AI permission cannot trigger AI run
    const devStartDenied = await bffJson(devJar, `/api/workspace/projects/${projId}/tasks/${task.id}/ai-runs`, {
      method: "POST",
      body: {},
    });
    assert.equal(devStartDenied.status, 403);

    // Outsider cannot read project AI status across orgs
    const crossOrgStatus = await bffJson(outsiderJar, `/api/workspace/projects/${projId}/ai/status`);
    assert.ok([400, 403, 404].includes(crossOrgStatus.status));

    // Toggle project-wide developer AI policy ON -> Dev status now reports canTriggerAi: true
    const policyOn = await apiJson(ownerRow.id, `/organizations/${orgId}/projects/${projId}`, {
      method: "PATCH",
      body: { allowDeveloperAiRuns: true },
    });
    assert.equal(policyOn.status, 200);
    const devStatusAfter = await bffJson(devJar, `/api/workspace/projects/${projId}/ai/status?taskId=${task.id}`);
    assert.equal(devStatusAfter.status, 200);
    assert.equal(devStatusAfter.json.canTriggerAi, true);

    // Seed a disposable calculator connection and queued job in the isolated database.
    const instRow = await db.gitHubAppInstallation.create({
      data: {
        githubInstallationId: String(900_000_000 + Math.floor(Math.random() * 9_000_000)),
        accountLogin: `acme-${runId}`,
        accountType: "Organization",
        status: "ACTIVE",
      },
    });
    createdInstallationIds.push(instRow.id);
    await db.organizationGitHubInstallation.create({
      data: { organizationId: orgId, installationId: instRow.id, connectedById: ownerRow.id },
    });
    const repoRow = await db.projectRepository.create({
      data: {
        organizationId: orgId,
        projectId: projId,
        installationId: instRow.id,
        githubRepoId: String(800_000_000 + Math.floor(Math.random() * 9_000_000)),
        owner: `acme-${runId}`,
        name: `hyperion-${runId}`,
        fullName: `acme-${runId}/hyperion-${runId}`,
        defaultBranch: "main",
        htmlUrl: `https://github.com/acme-${runId}/hyperion-${runId}`,
        isPrivate: true,
        status: "CONNECTED",
        activeLock: "ACTIVE",
        connectedById: ownerRow.id,
      },
    });

    const baseSha = "ab".repeat(20);
    const filePath = "calculator.js";
    const original = ["export function add(a, b) {", "  return a - b;", "}", ""].join("\n");
    const archive = createSafeTarGzFromEntries([{ name: "calculator-fixture/" + filePath, data: Buffer.from(original) }]);
    const provider = "openai-compatible";
    const model = "nvidia/fixture-calculator";
    const usage = (stageRole) => ({ stageRole, provider, model, inputTokens: 24, outputTokens: 10,
      totalTokens: 34, estimatedCostUsd: "0", latencyMs: 1 });
    let reviewCalls = 0;
    const sandboxRunner = new SandboxRunner({ sandboxEnabled: true, dockerImage: "node:24-alpine", timeoutMs: 5_000 });
    sandboxRunner.setExecutorForTesting(async () => ({ stdout: "", stderr: "Docker unavailable", exitCode: 127 }));
    const worker = new AgentWorkerProcessor({
      prisma: db,
      sandboxRunner,
      config: { workerId: "calculator-e2e", pollIntervalMs: 1, leaseDurationMs: 60_000, maxContextFiles: 12,
        maxContextBytes: 32_000, sandboxEnabled: false, sandboxDockerImage: "node:24-alpine", sandboxTimeoutMs: 5_000 },
      createGitHubClient: () => ({
        getRepositoryById: async () => ({ owner: { login: repoRow.owner }, name: repoRow.name }),
        getTree: async (_installation, _owner, _repository, ref) => {
          assert.equal(ref, baseSha);
          return { tree: [{ path: filePath, type: "blob", size: original.length }] };
        },
        getFileContent: async (_installation, _owner, _repository, path, ref) => {
          assert.equal(path, filePath);
          assert.equal(ref, baseSha);
          return { isBinary: false, contentText: original };
        },
        downloadRepositoryTarball: async (_installation, _owner, _repository, ref) => {
          assert.equal(ref, baseSha);
          return archive;
        },
      }),
      createAiClient: () => ({
        generatePlan: async () => ({
          plan: { summary: "Fix calculator addition.", steps: [{ order: 1, title: "Replace the operator",
            rationale: "Addition should use +", targetFiles: [filePath] }], targetFiles: [filePath], risks: [],
            suggestedChecks: ["node --test"] },
          usage: usage("PLANNER"),
        }),
        generateImplementation: async ({ baseCommitSha, framedFilesContext }) => {
          assert.equal(baseCommitSha, baseSha);
          assert.match(framedFilesContext, /return a - b/);
          return {
            implementation: { summary: "Fixed calculator addition", operations: [
              { action: "modify", path: filePath, edits: [{ oldText: "return a - b;", newText: "return a + b;" }] },
            ], suggestedChecks: ["node --test"] },
            usage: usage("IMPLEMENTER"),
          };
        },
        generateReview: async ({ rawPatch }) => {
          assert.match(rawPatch, /\+ {2}return a \+ b;/);
          if (++reviewCalls === 1) throw new AiProviderError("Fixture reviewer quota exhausted.", "AI_QUOTA_EXHAUSTED");
          return { review: { reviewSummary: "Verified the calculator operator change.", findings: [] },
            usage: usage("REVIEWER") };
        },
      }),
    });
    const seededRun = await db.agentRun.create({
      data: {
        organizationId: orgId, projectId: projId, taskId: task.id, projectRepositoryId: repoRow.id,
        triggeredById: ownerRow.id, status: "QUEUED", requestedPhase: "PLAN", currentStage: "QUEUED_PLANNING",
        repoFullName: repoRow.fullName, baseBranch: "main", baseCommitSha: baseSha,
        taskSnapshotTitle: task.title, taskSnapshotHash: taskSnapshotHash(task), provider, model,
      },
    });
    assert.equal(await worker.processNextOnce(), true);
    const planned = await db.agentRun.findUniqueOrThrow({ where: { id: seededRun.id } });
    assert.equal(planned.status, "AWAITING_APPROVAL");
    assert.ok(planned.activePlanId);

    // Stale-context detection via live BFF: edit task title -> approval without acknowledgment returns 409
    const editTaskRes = await bffJson(ownerJar, `/api/workspace/projects/${projId}/tasks/${task.id}`, {
      method: "PATCH",
      body: { title: "Fix calculator addition and verify integers" },
    });
    assert.equal(editTaskRes.status, 200);

    const staleBlockRes = await bffJson(
      ownerJar,
      `/api/workspace/projects/${projId}/ai/runs/${seededRun.id}/plan-decision`,
      { method: "POST", body: { decision: "APPROVE" } },
    );
    assert.equal(staleBlockRes.status, 409);

    // Approve plan with stale acknowledgement -> RUNNING!
    const approvePlanRes = await bffJson(
      devJar,
      `/api/workspace/projects/${projId}/ai/runs/${seededRun.id}/plan-decision`,
      {
        method: "POST",
        body: { decision: "APPROVE", acknowledgeStaleContext: true, note: "Verified updated title" },
      },
    );
    assert.equal(approvePlanRes.status, 200);
    assert.equal(approvePlanRes.json.status, "RUNNING");
    assert.equal(approvePlanRes.json.activePlan.status, "APPROVED");

    assert.equal(approvePlanRes.json.currentStage, "QUEUED_EXECUTION");
    assert.equal(await worker.processNextOnce(), true);
    const first = await bffJson(ownerJar, `/api/workspace/projects/${projId}/ai/runs/${seededRun.id}`);
    assert.equal(first.json.status, "AWAITING_REVIEW");
    assert.match(first.json.activeProposal.rawPatch, /return a \+ b/);
    assert.equal(first.json.activeProposal.baseCommitSha, baseSha);
    assert.match(first.json.activeProposal.reviewSummary, /Automated review was unavailable/);

    // Request proposal revision via BFF -> v1 preserved as REVISION_REQUESTED
    const revRes = await bffJson(
      ownerJar,
      `/api/workspace/projects/${projId}/ai/runs/${seededRun.id}/proposal-decision`,
      { method: "POST", body: { decision: "REVISE", note: "Confirm the operator applies to negative numbers" } },
    );
    assert.equal(revRes.status, 200);
    assert.equal(revRes.json.status, "RUNNING");

    assert.equal(await worker.processNextOnce(), true);
    const revision = await db.agentRun.findUniqueOrThrow({ where: { id: seededRun.id } });
    assert.equal(revision.status, "AWAITING_REVIEW", `Revision stage ${revision.currentStage}: ${revision.errorMessage ?? ""}`);

    // Accept Proposal v2 internally -> COMPLETED, v1 preserved, task.status stays TODO
    const acceptRes = await bffJson(
      ownerJar,
      `/api/workspace/projects/${projId}/ai/runs/${seededRun.id}/proposal-decision`,
      { method: "POST", body: { decision: "ACCEPT", note: "Verified cleanly" } },
    );
    assert.equal(acceptRes.status, 200, acceptRes.json.message);
    assert.equal(acceptRes.json.status, "COMPLETED");
    assert.equal(acceptRes.json.proposals.length, 2);
    assert.equal(acceptRes.json.proposals.find((p) => p.version === 1).status, "REVISION_REQUESTED");
    assert.equal(acceptRes.json.proposals.find((p) => p.version === 2).status, "ACCEPTED");

    const refreshedTask = await bffJson(ownerJar, `/api/workspace/projects/${projId}/tasks/${task.id}`);
    assert.equal(refreshedTask.status, 200);
    assert.equal(refreshedTask.json.status, "TODO");

    // Verify rendered AI Workspace page displays proposal summary, unavailable sandbox notice & diff!
    const populatedAgentPage = await fetchWithJar(
      ownerJar,
      `${web}/app/projects/${projId}/tasks/${task.id}/agent?runId=${seededRun.id}`,
    );
    assert.equal(populatedAgentPage.status, 200);
    const populatedHtml = await populatedAgentPage.text();
    assert.match(populatedHtml, /Fixed calculator addition/);
    assert.match(populatedHtml, /Docker sandbox runtime is unavailable/);

    // Test Cancel run flow on a second QUEUED run
    const run2 = await db.agentRun.create({
      data: {
        organizationId: orgId,
        projectId: projId,
        taskId: task.id,
        projectRepositoryId: repoRow.id,
        triggeredById: ownerRow.id,
        status: "QUEUED",
        requestedPhase: "PLAN",
        currentStage: "QUEUED_PLANNING",
        repoFullName: repoRow.fullName,
        baseBranch: "main",
        baseCommitSha: "deadbeef1234567890",
        taskSnapshotTitle: refreshedTask.json.title,
        taskSnapshotHash: taskSnapshotHash(refreshedTask.json),
        provider: "openai",
        model: "gpt-4o-mini",
      },
    });
    const cancelRes = await bffJson(
      ownerJar,
      `/api/workspace/projects/${projId}/ai/runs/${run2.id}/cancel`,
      { method: "POST" },
    );
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.json.status, "CANCELLED");

    // Completion is read-only and only the organization owner can resume it.
    const otherProject = await apiJson(ownerRow.id, `/organizations/${orgId}/projects`, {
      method: "POST", body: { name: "Unaffected project", key: "KEEP" },
    });
    assert.equal(otherProject.status, 201);
    const root = `/organizations/${orgId}`;
    await db.projectRoleAssignment.update({
      where: { projectId_userId: { projectId: projId, userId: devRow.id } },
      data: { role: "PROJECT_MANAGER" },
    });
    const complete = await apiJson(ownerRow.id, `${root}/complete`, { method: "POST" });
    assert.ok(complete.status < 300);
    assert.equal((await apiJson(devRow.id, `${root}/reopen`, { method: "POST" })).status, 403);
    await db.organizationMembership.update({
      where: { organizationId_userId: { organizationId: orgId, userId: devRow.id } },
      data: { role: "ADMIN" },
    });
    assert.equal((await apiJson(devRow.id, `${root}/reopen`, { method: "POST" })).status, 403);
    assert.equal((await apiJson(outsiderRow.id, `${root}/reopen`, { method: "POST" })).status, 403);
    const completedOwner = await fetchWithJar(ownerJar, `${web}/app/profile`);
    assert.ok((await completedOwner.text()).includes("Resume organization"), "Owner Profile should offer Resume organization");
    const completedAdmin = await fetchWithJar(devJar, `${web}/app/profile`);
    const adminHtml = await completedAdmin.text();
    assert.ok(adminHtml.includes("View completed workspace"), "Admin Profile should offer read-only access");
    assert.ok(!adminHtml.includes("Resume organization"), "Admin Profile should omit Resume organization");
    const tasksPath = `/api/workspace/projects/${projId}/tasks`;
    const completedTasks = await bffJson(devJar, tasksPath);
    assert.equal(completedTasks.status, 200, completedTasks.json.message);
    assert.equal((await bffJson(ownerJar, tasksPath, {
      method: "POST", body: { title: "Should stay read-only" },
    })).status, 403);
    assert.ok((await apiJson(ownerRow.id, `${root}/schedule-deletion`, { method: "POST" })).ok);
    assert.equal((await apiJson(ownerRow.id, `${root}/reopen`, { method: "POST" })).status, 409);
    assert.equal((await apiJson(ownerRow.id, `${root}/cancel-deletion`, { method: "POST" })).json.lifecycleStatus, "COMPLETED");
    const resumed = await apiJson(ownerRow.id, `${root}/reopen`, { method: "POST" });
    assert.equal(resumed.json.lifecycleStatus, "ACTIVE");
    assert.ok(await db.task.findUnique({ where: { id: task.id } }));
    assert.ok(await db.projectRepository.findUnique({ where: { id: repoRow.id } }));
    assert.ok(await db.agentRun.findUnique({ where: { id: seededRun.id } }));

    // The scoped delete cascades project records and leaves a durable storage cleanup job.
    const scope = `${root}/projects/${projId}`;
    const ws = await db.devWorkspace.create({ data: {
      organizationId: orgId, projectId: projId, projectRepositoryId: repoRow.id, ownerId: ownerRow.id,
      name: "Fixture workspace", repoFullName: repoRow.fullName, baseBranch: "main", workspacePathKey: `ws-${runId}`,
    } });
    const remove = { method: "DELETE", body: { confirmation: "Hyperion Engine" } };
    assert.equal((await apiJson(ownerRow.id, scope, remove)).status, 409);
    assert.ok((await apiJson(ownerRow.id, `${scope}/archive`, { method: "POST" })).status < 300);
    assert.ok((await apiJson(ownerRow.id, `${scope}/restore`, { method: "POST" })).status < 300);
    assert.ok((await apiJson(ownerRow.id, `${scope}/archive`, { method: "POST" })).status < 300);
    assert.equal((await apiJson(outsiderRow.id, scope, remove)).status, 403);
    await db.organizationMembership.update({
      where: { organizationId_userId: { organizationId: orgId, userId: devRow.id } },
      data: { role: "MEMBER" },
    });
    assert.equal((await apiJson(devRow.id, scope, remove)).status, 403);
    assert.equal((await apiJson(ownerRow.id, scope, { method: "DELETE", body: { confirmation: "Wrong name" } })).status, 400);
    assert.equal((await apiJson(ownerRow.id, scope, remove)).status, 200);
    assert.equal(await db.project.findUnique({ where: { id: projId } }), null);
    assert.equal(await db.task.findUnique({ where: { id: task.id } }), null);
    assert.equal(await db.projectRepository.findUnique({ where: { id: repoRow.id } }), null);
    assert.equal(await db.agentRun.findUnique({ where: { id: seededRun.id } }), null);
    assert.equal(await db.devWorkspace.findUnique({ where: { id: ws.id } }), null);
    assert.ok(await db.workspaceDeletionJob.findUnique({ where: { workspaceId: ws.id } }));
    await db.workspaceDeletionJob.delete({ where: { workspaceId: ws.id } });
    assert.ok(await db.project.findUnique({ where: { id: otherProject.json.id } }));
    assert.ok(await db.user.findUnique({ where: { id: devRow.id } }));
    assert.ok(await db.gitHubAppInstallation.findUnique({ where: { id: instRow.id } }));
  } finally {
    if (createdOrgIds.length > 0) {
      await db.organization.deleteMany({ where: { id: { in: createdOrgIds } } }).catch(() => {});
    }
    if (createdInstallationIds.length > 0) {
      await db.gitHubAppInstallation
        .deleteMany({ where: { id: { in: createdInstallationIds } } })
        .catch(() => {});
    }
    if (createdUserIds.length > 0) {
      await db.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => {});
    }
    await db.$disconnect();
  }
});
