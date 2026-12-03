import { apiUserFetch } from "@/lib/server/backend";
import { jsonNoStore, relayApiResult, requireBffOrgSession } from "@/lib/server/bff";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ projectId: string; roleId: string }> },
) {
  const [auth, { projectId, roleId }] = await Promise.all([
    requireBffOrgSession(request),
    context.params,
  ]);
  if (!auth.ok) return auth.response;
  if (!auth.orgId) return jsonNoStore({ message: "No active organization selected." }, 400);

  const body = await request.json().catch(() => ({}));
  const res = await apiUserFetch(
    auth.userId,
    `/organizations/${encodeURIComponent(auth.orgId)}/projects/${encodeURIComponent(projectId)}/roles/definitions/${encodeURIComponent(roleId)}`,
    { method: "PATCH", body },
  );
  return relayApiResult(res);
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ projectId: string; roleId: string }> },
) {
  const [auth, { projectId, roleId }] = await Promise.all([
    requireBffOrgSession(request),
    context.params,
  ]);
  if (!auth.ok) return auth.response;
  if (!auth.orgId) return jsonNoStore({ message: "No active organization selected." }, 400);

  const url = new URL(request.url);
  const fallback = url.searchParams.get("fallbackRoleKey");
  const qs = fallback ? `?fallbackRoleKey=${encodeURIComponent(fallback)}` : "";
  const res = await apiUserFetch(
    auth.userId,
    `/organizations/${encodeURIComponent(auth.orgId)}/projects/${encodeURIComponent(projectId)}/roles/definitions/${encodeURIComponent(roleId)}${qs}`,
    { method: "DELETE" },
  );
  return relayApiResult(res);
}
