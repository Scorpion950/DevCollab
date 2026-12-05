import { cookies } from "next/headers";
import { apiUserFetch } from "@/lib/server/backend";
import { jsonNoStore, relayApiResult, requireBffOrgSession } from "@/lib/server/bff";

export async function POST(
  request: Request,
  context: { params: Promise<{ projectId: string }> },
) {
  const [auth, { projectId }] = await Promise.all([requireBffOrgSession(request), context.params]);
  if (!auth.ok) return auth.response;
  if (!auth.orgId) return jsonNoStore({ message: "No active organization selected." }, 400);

  const body = await request.json().catch(() => ({}));
  const res = await apiUserFetch<{ installUrl: string; expiresAt: string }>(
    auth.userId,
    `/organizations/${encodeURIComponent(auth.orgId)}/projects/${encodeURIComponent(projectId)}/github/install/start`,
    { method: "POST", body },
  );
  if (res.ok) {
    const state = new URL(res.data.installUrl).searchParams.get("state");
    if (state && /^[\w-]{43}$/.test(state)) {
      (await cookies()).set(`github_setup_${state}`, JSON.stringify({
        userId: auth.userId, projectId, returnToSetup: body?.returnToSetup === true,
      }), {
        httpOnly: true, sameSite: "lax", path: "/api/workspace/integrations/github/callback",
        secure: process.env.NODE_ENV === "production" && process.env.AUTH_URL?.startsWith("https://"),
        maxAge: 20 * 60,
      });
    }
  }
  return relayApiResult(res);
}
