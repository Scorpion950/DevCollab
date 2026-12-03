import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import type { GitHubInstallationDto } from "@devcollab/shared";
import { apiUserFetch } from "@/lib/server/backend";
import { ACTIVE_ORG_COOKIE } from "@/lib/server/dal";
import { getCachedSession } from "@/lib/server/session";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const origin = process.env.AUTH_URL?.replace(/\/$/, "") || url.origin;
  const session = await getCachedSession();
  if (!session?.user?.id) {
    const signIn = new URL("/auth/sign-in", origin);
    signIn.searchParams.set("callbackUrl", `${url.pathname}${url.search}`);
    return NextResponse.redirect(signIn);
  }

  const state = url.searchParams.get("state") ?? "";
  const installationId = url.searchParams.get("installation_id") ?? "";
  const setupAction = url.searchParams.get("setup_action") ?? "install";

  if (!state) {
    return NextResponse.redirect(new URL("/app/projects?githubError=missing_state", origin));
  }

  const res = await apiUserFetch<{
    status: "ready" | "cancelled" | "pending" | "authorize";
    authorizeUrl?: string;
    returnToSetup?: boolean;
    organizationId: string;
    projectId: string;
    installation?: GitHubInstallationDto;
  }>(session.user.id, "/integrations/github/callback", {
    method: "POST",
    body: { state, installationId, setupAction, code: url.searchParams.get("code"), error: url.searchParams.get("error") },
  });

  if (!res.ok) {
    const fallback = new URL("/app/projects", origin);
    fallback.searchParams.set("githubError", "Authorization could not be completed. Your saved project is available below; open Repository to retry.");
    return NextResponse.redirect(fallback);
  }

  if (res.data.status === "authorize" && res.data.authorizeUrl) return NextResponse.redirect(res.data.authorizeUrl);

  const cookieStore = await cookies();
  cookieStore.set(ACTIVE_ORG_COOKIE, res.data.organizationId, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
    secure: process.env.NODE_ENV === "production" && origin.startsWith("https://"),
  });

  const dest = new URL(res.data.returnToSetup ? `/app/projects?setupProject=${encodeURIComponent(res.data.projectId)}` : `/app/projects/${encodeURIComponent(res.data.projectId)}/repository`, origin);
  if (res.data.status === "cancelled") {
    dest.searchParams.set("setup", "cancelled");
  } else if (res.data.status === "pending") {
    dest.searchParams.set("setup", "pending");
  } else {
    dest.searchParams.set("setup", "select");

  }
  return NextResponse.redirect(dest);
}
