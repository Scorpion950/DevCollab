import { apiUserFetch } from "@/lib/server/backend";
import { jsonNoStore, relayApiResult, requireBffOrgSession } from "@/lib/server/bff";

export async function DELETE(
  request: Request,
  context: { params: Promise<{ projectId: string; targetUserId: string }> },
) {
  const [auth, { projectId, targetUserId }] = await Promise.all([
    requireBffOrgSession(request),
    context.params,
  ]);
  if (!auth.ok) return auth.response;
  if (!auth.orgId) return jsonNoStore({ message: "No active organization selected." }, 400);

  const res = await apiUserFetch(
    auth.userId,
    `/organizations/${encodeURIComponent(auth.orgId)}/projects/${encodeURIComponent(projectId)}/roles/${encodeURIComponent(targetUserId)}`,
    { method: "DELETE" },
  );
  return relayApiResult(res);
}
