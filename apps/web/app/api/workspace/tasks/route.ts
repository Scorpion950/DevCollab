import { apiUserFetch } from "@/lib/server/backend";
import { relayApiResult, requireBffOrgSession } from "@/lib/server/bff";

export async function GET(request: Request) {
  const auth = await requireBffOrgSession();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const params = new URLSearchParams();
  const scope = url.searchParams.get("scope") === "all" ? "all" : "org";
  params.set("scope", scope);
  if (scope !== "all" && auth.orgId) {
    params.set("orgId", auth.orgId);
  }
  for (const key of [
    "view",
    "filter",
    "projectId",
    "status",
    "priority",
    "assigneeId",
    "due",
    "search",
    "sort",
  ]) {
    const val = url.searchParams.get(key);
    if (val !== null && val !== "") params.set(key, val);
  }

  const res = await apiUserFetch(auth.userId, `/tasks?${params.toString()}`);
  return relayApiResult(res);
}
