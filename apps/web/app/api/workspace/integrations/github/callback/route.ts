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

  const cookieStore = await cookies();
  const cookieName = /^[\w-]{43}$/.test(state) ? `github_setup_${state}` : null;
  const recovery = cookieName ? cookieStore.get(cookieName)?.value : undefined;
  const returnPath = (projectId: string, returnToSetup?: boolean) =>
    returnToSetup ? `/app/projects?setupProject=${encodeURIComponent(projectId)}` : `/app/projects/${encodeURIComponent(projectId)}/repository`;
  function clearRecovery() {
    if (cookieName) cookieStore.set(cookieName, "", { maxAge: 0, path: url.pathname });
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
    let path = "/app/projects";
    if (recovery) {
      try {
        const saved = JSON.parse(recovery);
        if (saved.userId === session.user.id && typeof saved.projectId === "string") {
          path = returnPath(saved.projectId, saved.returnToSetup === true);
        }
      } catch {
        // A malformed recovery cookie carries no return destination.
      }
    }
    clearRecovery();
    const fallback = new URL(path, origin);
    fallback.searchParams.set("setup", "failed");
    return NextResponse.redirect(fallback);
  }

  clearRecovery();
  if (res.data.status === "authorize" && res.data.authorizeUrl) {
    const nextState = new URL(res.data.authorizeUrl).searchParams.get("state");
    if (nextState && /^[\w-]{43}$/.test(nextState)) {
      cookieStore.set(`github_setup_${nextState}`, JSON.stringify({
        userId: session.user.id, projectId: res.data.projectId, returnToSetup: res.data.returnToSetup,
      }), {
        httpOnly: true, sameSite: "lax", path: url.pathname, secure: origin.startsWith("https://"), maxAge: 20 * 60,
      });
    }
    return NextResponse.redirect(res.data.authorizeUrl);
  }

  cookieStore.set(ACTIVE_ORG_COOKIE, res.data.organizationId, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
    secure: process.env.NODE_ENV === "production" && origin.startsWith("https://"),
  });

  const dest = new URL(returnPath(res.data.projectId, res.data.returnToSetup), origin);
  if (res.data.status === "cancelled") {
    dest.searchParams.set("setup", "cancelled");
  } else if (res.data.status === "pending") {
    dest.searchParams.set("setup", "pending");
  } else {
    dest.searchParams.set("setup", "select");
  }
  return NextResponse.redirect(dest);
}
