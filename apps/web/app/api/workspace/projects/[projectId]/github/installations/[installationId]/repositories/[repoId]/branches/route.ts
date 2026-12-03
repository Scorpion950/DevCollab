import { apiUserFetch } from "@/lib/server/backend";
import { jsonNoStore, relayApiResult, requireBffOrgSession } from "@/lib/server/bff";

export async function GET(request: Request, context: { params: Promise<{ projectId: string; installationId: string; repoId: string }> }) {
  const [auth, params] = await Promise.all([requireBffOrgSession(), context.params]);
  if (!auth.ok) return auth.response;
  if (!auth.orgId) return jsonNoStore({ message: "No active organization selected." }, 400);
  return relayApiResult(await apiUserFetch(auth.userId,
    `/organizations/${encodeURIComponent(auth.orgId)}/projects/${encodeURIComponent(params.projectId)}/github/installations/${encodeURIComponent(params.installationId)}/repositories/${encodeURIComponent(params.repoId)}/branches?page=${encodeURIComponent(new URL(request.url).searchParams.get("page") || "1")}`));
}
