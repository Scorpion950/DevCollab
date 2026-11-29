"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { useFormStatus } from "react-dom";
import { logout } from "@/app/auth/actions";
import {
  SIGNING_OUT_STORAGE_KEY,
  WELCOME_STORAGE_KEY,
  removeSessionFlag,
  setSessionFlag,
} from "@/lib/welcome";
import { Button } from "./ui/button";
import { FormPendingDot } from "./ui/pending-link";

function SignOutSubmitButton() {
  const { pending } = useFormStatus();
  return (
    <Button variant="secondary" size="compact" type="submit" disabled={pending} aria-busy={pending}>
      <FormPendingDot />
      {pending ? "Signing out…" : "Sign out"}
    </Button>
  );
}

export function ProfileUnavailable() {
  const router = useRouter();
  const [retrying, startRetry] = useTransition();

  return (
    <main className="frame diagnostic">
      <h1>Workspace connection interrupted</h1>
      <p>
        Your account session is active, but workspace data could not be loaded right now. Retry
        or sign out and sign in again.
      </p>
      <div className="inline-actions" style={{ marginTop: "1rem" }}>
        <Button
          type="button"
          size="compact"
          disabled={retrying}
          aria-busy={retrying}
          onClick={() => startRetry(() => router.refresh())}
        >
          <span className="pending-dot" data-pending={retrying ? "true" : undefined} aria-hidden="true" />
          {retrying ? "Retrying…" : "Try again"}
        </Button>
        <form
          action={logout}
          onSubmit={() => {
            setSessionFlag(SIGNING_OUT_STORAGE_KEY, "1");
            removeSessionFlag(WELCOME_STORAGE_KEY);
          }}
        >
          <SignOutSubmitButton />
        </form>
      </div>
    </main>
  );
}
