import { cookies } from "next/headers";
import { RedirectType, redirect } from "next/navigation";
import { getCachedSession, safeInvitePath } from "@/lib/server/session";
import { WELCOME_SEEN_COOKIE } from "@/lib/welcome";
import { WelcomeTransition } from "@/components/welcome-transition";
import "../workspace.css";

export const dynamic = "force-dynamic";

export default async function Welcome({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const [session, cookieStore, { next }] = await Promise.all([
    getCachedSession(),
    cookies(),
    searchParams,
  ]);
  const nextInvite = safeInvitePath(next);
  if (!session?.user?.id) {
    const signInTarget = nextInvite
      ? `/auth/sign-in?callbackUrl=${encodeURIComponent(nextInvite)}`
      : "/auth/sign-in";
    redirect(signInTarget, RedirectType.replace);
  }

  const destination = nextInvite ?? "/app";
  const loginId = session.loginId || session.user.id;
  if (cookieStore.get(WELCOME_SEEN_COOKIE)?.value === loginId) {
    redirect(destination, RedirectType.replace);
  }

  const firstName = (session.user.name ?? "").trim().split(/\s+/)[0] || "builder";
  return (
    <WelcomeTransition
      firstName={firstName}
      loginId={loginId}
      destination={destination}
    />
  );
}
