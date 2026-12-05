"use client";

import { useCallback, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { ProjectSummaryDto } from "@devcollab/shared";
import { deleteProjectAction, setProjectArchiveAction } from "@/app/app/actions";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "./confirm-dialog";
import { StatusBanner } from "../ui/status-banner";

export function ProjectLifecycleActions({ orgId, project, menu = false }: {
  orgId: string;
  project: Pick<ProjectSummaryDto, "id" | "name" | "status">;
  menu?: boolean;
}) {
  const router = useRouter();
  const archived = project.status === "ARCHIVED";
  const [action, setAction] = useState<"archive" | "restore" | "delete" | null>(null);
  const [feedback, setFeedback] = useState<{ error?: string; success?: string } | null>(null);
  const [busy, startTransition] = useTransition();
  const cancel = useCallback(() => setAction(null), []);
  const lifecycleLabel = archived ? "Restore project" : "Archive project";

  function confirm(typedName: string) {
    if (!action) return;
    setFeedback(null);
    startTransition(async () => {
      try {
        const result = action === "delete"
          ? await deleteProjectAction(orgId, project.id, typedName)
          : await setProjectArchiveAction(orgId, project.id, action === "archive");
        setFeedback(result);
        if (result.error) return;
        setAction(null);
        if (action === "delete" && !menu) router.push("/app/projects");
        router.refresh();
      } catch {
        setFeedback({ error: "The project could not be updated. Try again." });
      }
    });
  }

  function open(nextAction: "archive" | "restore" | "delete") {
    setFeedback(null);
    setAction(nextAction);
  }

  const buttons = (
    <div className="inline-actions">
      <Button type="button" variant="secondary" size="compact" onClick={() => open(archived ? "restore" : "archive")}>
        {lifecycleLabel}
      </Button>
      {archived && (
        <button type="button" className="btn-danger-ghost" onClick={() => open("delete")}>
          Delete project
        </button>
      )}
    </div>
  );

  return (
    <div className="form-stack">
      {menu ? <details><summary>Project actions</summary>{buttons}</details> : buttons}
      {feedback?.error && !action && <StatusBanner tone="error" message={feedback.error} />}
      {feedback?.success && <StatusBanner tone="success" message={feedback.success} />}
      <ConfirmDialog
        open={action !== null}
        title={`${action === "delete" ? "Permanently delete" : action === "restore" ? "Restore" : "Archive"} ${project.name}?`}
        description={action === "delete"
          ? "This permanently removes this project’s tasks, AI runs, workspace files, repository connection, and project analytics. The organization, its users, and the GitHub repository will remain."
          : action === "restore"
            ? "Restoring returns the project to active workspace status."
            : "Archiving pauses active work and keeps the project data available for restoration."}
        confirmLabel={action === "delete" ? "Permanently delete project" : lifecycleLabel}
        confirmationText={action === "delete" ? project.name : undefined}
        danger={action !== "restore"}
        busy={busy}
        error={feedback?.error}
        onConfirm={confirm}
        onCancel={cancel}
      />
    </div>
  );
}
