import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { auth } from "@/auth";
import { authSettings } from "./auth-settings";

export const getCachedSession = cache(async () => {
  if (!authSettings().ready) return null;
  const cookieStore = await cookies();
  const hasSession = cookieStore.getAll().some(({ name, value }) =>
    /^(?:__Secure-)?authjs\.session-token(?:\.\d+)?$/.test(name) && value.length > 0,
  );
  if (!hasSession) return null;
  return auth();
});

export function safeInvitePath(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  return /^\/invitations\/[A-Za-z0-9_-]{10,128}$/.test(trimmed) ? trimmed : null;
}
