import Link from "next/link";
import type { MyTasksResponseDto } from "@devcollab/shared";
import { MyTasksPanel } from "@/components/workspace/my-tasks-panel";
import { Button } from "@/components/ui/button";
import { apiUserFetch } from "@/lib/server/backend";
import { loadWithActiveOrg } from "@/lib/server/dal";

export const dynamic = "force-dynamic";

export default async function SharedTasksPage({
  searchParams,
}: {
  searchParams?: Promise<{ view?: string }>;
}) {
  const resolvedParams = await (searchParams ?? Promise.resolve({} as { view?: string }));
  const requestedView =
    resolvedParams.view &&
    ["all", "assigned", "unassigned", "team", "completed", "archived"].includes(
      resolvedParams.view,
    )
      ? resolvedParams.view
      : "all";

  const { ctx, data: res } = await loadWithActiveOrg((userId, orgId) =>
    apiUserFetch<MyTasksResponseDto>(
      userId,
      `/tasks?scope=org&view=${encodeURIComponent(requestedView)}&orgId=${encodeURIComponent(orgId)}`,
    ),
  );
  if (!ctx) return null;

  const { bootstrap } = ctx;
  const activeOrg = bootstrap.activeOrganization;

  if (!activeOrg || !res) {
    return (
      <section className="empty-panel">
        <h2>No active organization</h2>
        <p>Create or join an organization to view shared workspace tasks.</p>
        <Button asChild size="compact">
          <Link href="/app">Go to setup</Link>
        </Button>
      </section>
    );
  }

  if (!res.ok) {
    return (
      <section className="banner banner-error" role="alert">
        {res.message}
      </section>
    );
  }

  return (
    <MyTasksPanel
      orgName={activeOrg.name}
      initialData={res.data}
      initialView={resolvedParams.view === "insights" ? "insights" : "tasks"}
      initialTaskTab={requestedView as "all" | "assigned" | "unassigned" | "team" | "completed" | "archived"}
    />
  );
}
