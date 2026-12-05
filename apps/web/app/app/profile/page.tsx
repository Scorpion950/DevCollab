import type { OrganizationCompletionRecordDto, OrganizationSummary } from "@devcollab/shared";
import { ProfilePanel } from "@/components/workspace/profile-panel";
import { apiUserFetch } from "@/lib/server/backend";
import { getWorkspaceBootstrap } from "@/lib/server/dal";

export const dynamic = "force-dynamic";

export default async function ProfilePage() {
  const ctx = await getWorkspaceBootstrap();
  if (!ctx) return null;

  const { bootstrap } = ctx;
  const [completedRes, historyRes, connections] = await Promise.all([
    apiUserFetch<OrganizationSummary[]>(bootstrap.user.id, "/organizations/completed"),
    apiUserFetch<OrganizationCompletionRecordDto[]>(bootstrap.user.id, "/organizations/completion-history"),
    apiUserFetch<{ signInMethods: string[]; githubAuthorizationExpiresAt: string | null }>(
      bootstrap.user.id, "/users/me/connections",
    ),
  ]);
  return (
    <ProfilePanel
      user={bootstrap.user}
      organizations={bootstrap.organizations.filter((org) => org.lifecycleStatus === "ACTIVE")}
      activeOrgId={bootstrap.activeOrganization?.id ?? null}
      completedOrganizations={completedRes.ok ? completedRes.data : []}
      completionHistory={historyRes.ok ? historyRes.data : []}
      connections={connections.ok ? connections.data : null}
    />
  );
}
