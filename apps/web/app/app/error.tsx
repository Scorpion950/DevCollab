"use client";

import { useTransition } from "react";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PendingLink } from "@/components/ui/pending-link";

export default function WorkspaceRouteError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [retrying, startRetry] = useTransition();

  return (
    <section className="empty-panel" role="alert">
      <AlertTriangle size={24} aria-hidden="true" />
      <h2>Unable to load this workspace view</h2>
      <p>
        A temporary error occurred while contacting the workspace service. Try again or return to
        your workspace overview.
      </p>
      <div className="inline-actions">
        <Button
          type="button"
          size="compact"
          disabled={retrying}
          aria-busy={retrying}
          onClick={() => startRetry(() => reset())}
        >
          <span className="pending-dot" data-pending={retrying ? "true" : undefined} aria-hidden="true" />
          {retrying ? "Retrying…" : "Try again"}
        </Button>
        <Button asChild variant="secondary" size="compact">
          <PendingLink href="/app">Workspace overview</PendingLink>
        </Button>
        <Button asChild variant="secondary" size="compact">
          <PendingLink href="/auth/sign-in">Sign in again</PendingLink>
        </Button>
      </div>
    </section>
  );
}
