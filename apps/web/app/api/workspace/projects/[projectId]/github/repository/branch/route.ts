import { apiUserFetch } from "@/lib/server/backend";
import { jsonNoStore, relayApiResult, requireBffOrgSession } from "@/lib/server/bff";

export async function GET(
  request: Request,
  context: { params: Promise<{ projectId: string }> },
) {
  const [auth, params] = await Promise.all([requireBffOrgSession(), context.params]);
  if (!auth.ok) return auth.response;
  if (!auth.orgId) return jsonNoStore({ message: "No active organization selected." }, 400);
  const page = new URL(request.url).searchParams.get("page") || "1";
  const result = await apiUserFetch(
    auth.userId,
    `/organizations/${encodeURIComponent(auth.orgId)}/projects/${encodeURIComponent(params.projectId)}/github/repository/branches?page=${encodeURIComponent(page)}`,
  );
  return relayApiResult(result);
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ projectId: string }> },
) {
  const [auth, params, body] = await Promise.all([
    requireBffOrgSession(),
    context.params,
    request.json().catch(() => null),
  ]);
  if (!auth.ok) return auth.response;
  if (!auth.orgId) return jsonNoStore({ message: "No active organization selected." }, 400);
  if (!body || typeof body !== "object") {
    return jsonNoStore({ message: "Invalid JSON payload." }, 400);
  }
  const result = await apiUserFetch(
    auth.userId,
    `/organizations/${encodeURIComponent(auth.orgId)}/projects/${encodeURIComponent(params.projectId)}/github/repository/branch`,
    {
      method: "PATCH",
      body: JSON.stringify(body),
    },
  );
  return relayApiResult(result);
}
