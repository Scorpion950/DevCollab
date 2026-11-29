import type { OrganizationCompletionRecordDto, OrganizationSummary } from "@devcollab/shared";
import { ProfilePanel } from "@/components/workspace/profile-panel";
import { apiUserFetch } from "@/lib/server/backend";
import { getWorkspaceBootstrap } from "@/lib/server/dal";

export const dynamic = "force-dynamic";

export default async function ProfilePage() {
  const ctx = await getWorkspaceBootstrap();
  if (!ctx) return null;

  const { bootstrap } = ctx;
  const [completedRes, historyRes] = await Promise.all([
    apiUserFetch<OrganizationSummary[]>(bootstrap.user.id, "/organizations/completed"),
    apiUserFetch<OrganizationCompletionRecordDto[]>(bootstrap.user.id, "/organizations/completion-history"),
  ]);
  return (
    <ProfilePanel
      user={bootstrap.user}
      organizations={bootstrap.organizations}
      activeOrgId={bootstrap.activeOrganization?.id ?? null}
      completedOrganizations={completedRes.ok ? completedRes.data : []}
      completionHistory={historyRes.ok ? historyRes.data : []}
    />
  );
}
