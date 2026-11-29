const { test } = require("node:test");
const assert = require("node:assert/strict");

const { DeletionCleanupService } = require("../dist/organizations/deletion-cleanup.service");
const { OrganizationsService } = require("../dist/organizations/organizations.service");

test("lifecycle deletion cleanup is due-time scoped and idempotent", async () => {
  const deletedIds = [];
  const attemptedIds = [];
  const prisma = {
    organization: {
      findMany: async ({ where }) => [
        { id: "org_due", name: "Due" },
        { id: "org_other", name: "Other" },
      ].filter((organization) =>
        organization.id === "org_due" &&
        where.lifecycleStatus === "PENDING_DELETION" &&
        where.scheduledDeletionAt.lte,
      ),
      update: async ({ where }) => attemptedIds.push(where.id),
      delete: async ({ where }) => deletedIds.push(where.id),
    },
    organizationCompletionRecord: {
      updateMany: async () => ({ count: 1 }),
    },
    $transaction: async (work) =>
      work({
        organization: prisma.organization,
        organizationCompletionRecord: prisma.organizationCompletionRecord,
      }),
  };

  const cleanup = new DeletionCleanupService({ prisma });
  const result = await cleanup.runCleanup(new Date("2026-12-01T00:00:00.000Z"));
  assert.deepEqual(result, { deleted: 1 });
  assert.deepEqual(attemptedIds, ["org_due"]);
  assert.deepEqual(deletedIds, ["org_due"]);
});

test("organization lifecycle scheduling requires an owner and stores 48-hour recovery", async () => {
  let scheduledData = null;
  const now = new Date("2026-11-30T12:00:00.000Z");
  const membership = {
    id: "member_owner",
    role: "OWNER",
    status: "ACTIVE",
    organization: {
      id: "org_1",
      name: "Atlas Team",
      slug: "atlas-team",
      description: null,
      lifecycleStatus: "ACTIVE",
      completedAt: null,
      deletionRequestedAt: null,
      scheduledDeletionAt: null,
      deletedAt: null,
      createdAt: now,
    },
  };
  const tx = {
    organization: {
      update: async ({ data }) => {
        scheduledData = data;
        return {};
      },
    },
    organizationMembership: { updateMany: async () => ({ count: 2 }) },
    organizationInvitation: { updateMany: async () => ({ count: 1 }) },
    collabSession: { updateMany: async () => ({ count: 1 }) },
    agentRun: { updateMany: async () => ({ count: 1 }) },
    devWorkspace: { updateMany: async () => ({ count: 1 }) },
    organizationCompletionRecord: {
      findFirst: async () => null,
      create: async () => ({}),
      update: async () => ({}),
    },
  };
  const prisma = {
    organizationMembership: {
      findUnique: async () => membership,
    },
    $transaction: async (work) => work(tx),
  };
  const service = new OrganizationsService({ prisma });
  const result = await service.scheduleOrganizationDeletion("owner_1", "org_1");
  assert.equal(result.scheduled, true);
  assert.equal(scheduledData.lifecycleStatus, "PENDING_DELETION");
  assert.equal(
    scheduledData.scheduledDeletionAt.getTime() - scheduledData.deletionRequestedAt.getTime(),
    48 * 60 * 60 * 1000,
  );
});

test("unauthorized lifecycle changes are rejected", async () => {
  const service = new OrganizationsService({
    prisma: {
      organizationMembership: {
        findUnique: async () => ({
          id: "member_dev",
          role: "MEMBER",
          status: "ACTIVE",
          organization: { lifecycleStatus: "ACTIVE", name: "Atlas" },
        }),
      },
    },
  });
  await assert.rejects(
    service.completeOrganization("member_1", "org_1"),
    (error) => error.getStatus() === 403,
  );
});
