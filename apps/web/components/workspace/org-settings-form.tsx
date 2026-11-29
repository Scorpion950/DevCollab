"use client";

import { useActionState, useState, useTransition } from "react";
import { CircleAlert, CircleCheck, LogOut } from "lucide-react";
import type { OrganizationSummary } from "@devcollab/shared";
import {
  completeOrganizationAction,
  cancelOrganizationDeletionAction,
  exportOrganizationAction,
  leaveOrganizationAction,
  reopenOrganizationAction,
  scheduleOrganizationDeletionAction,
  updateOrganizationAction,
  type ActionState,
} from "@/app/app/actions";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "./confirm-dialog";

export function OrgSettingsForm({
  organization,
}: {
  organization: OrganizationSummary;
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(
    updateOrganizationAction,
    {},
  );
  const [leaveFeedback, setLeaveFeedback] = useState<ActionState | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [leaving, startLeave] = useTransition();
  const [confirmComplete, setConfirmComplete] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [lifecycleFeedback, setLifecycleFeedback] = useState<ActionState | null>(null);
  const [lifecycleBusy, startLifecycle] = useTransition();

  function handleLeave() {
    startLeave(async () => {
      const res = await leaveOrganizationAction(organization.id);
      if (res?.error) {
        setLeaveFeedback(res);
      }
      setConfirmLeave(false);
    });
  }

  function runLifecycle(action: () => Promise<ActionState | undefined>) {
    setLifecycleFeedback(null);
    startLifecycle(async () => {
      const result = await action();
      if (result?.error) setLifecycleFeedback(result);
      if (result?.success) setLifecycleFeedback(result);
      setConfirmComplete(false);
      setConfirmDelete(false);
    });
  }

  function handleExport() {
    setLifecycleFeedback(null);
    startLifecycle(async () => {
      const result = await exportOrganizationAction(organization.id);
      if (result?.error) {
        setLifecycleFeedback(result);
        return;
      }
      if (result?.exportData) {
        const blob = new Blob([JSON.stringify(result.exportData, null, 2)], {
          type: "application/json",
        });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = `devcollab-${organization.slug}-export.json`;
        anchor.click();
        URL.revokeObjectURL(url);
        setLifecycleFeedback({ success: "Organization export downloaded." });
      }
    });
  }

  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">
            <span className="index-mark" /> {organization.name} · Settings
          </p>
          <h1>Organization settings</h1>
          <p className="page-subtitle">
            Update organization details and manage your membership in {organization.name}.
          </p>
        </div>
      </header>

      <section className="app-card" aria-labelledby="org-general-heading">
        <div className="app-card-header">
          <h2 id="org-general-heading">General details</h2>
          <span className="badge">{organization.role}</span>
        </div>

        <form action={action} className="form-stack" aria-busy={pending}>
          <input type="hidden" name="orgId" value={organization.id} />

          <div className="field-grid">
            <label className="field-group">
              Organization name
              <input
                type="text"
                name="name"
                className="field-input"
                required
                minLength={2}
                maxLength={80}
                defaultValue={organization.name}
              />
            </label>

            <label className="field-group">
              Organization slug
              <input
                type="text"
                readOnly
                className="field-input mono-input"
                value={organization.slug}
              />
              <span className="field-hint">Slugs remain stable to protect workspace links.</span>
            </label>
          </div>

          <label className="field-group">
            Description
            <textarea
              name="description"
              className="field-textarea"
              maxLength={500}
              defaultValue={organization.description ?? ""}
            />
          </label>

          {state.error && (
            <p className="banner banner-error" role="alert">
              <span className="inline-actions">
                <CircleAlert size={16} />
                {state.error}
              </span>
            </p>
          )}
          {state.success && (
            <p className="banner banner-success" role="status">
              <span className="inline-actions">
                <CircleCheck size={16} />
                {state.success}
              </span>
            </p>
          )}

          <div>
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Save Organization Settings"}
            </Button>
          </div>
        </form>
      </section>

      {organization.role === "OWNER" && (
        <section className="app-card" aria-labelledby="org-lifecycle-heading">
          <div className="app-card-header">
            <h2 id="org-lifecycle-heading">Organization lifecycle</h2>
            <span className="badge">{organization.lifecycleStatus.replaceAll("_", " ")}</span>
          </div>

          {lifecycleFeedback?.error && (
            <p className="banner banner-error" role="alert">
              <CircleAlert size={16} /> {lifecycleFeedback.error}
            </p>
          )}
          {lifecycleFeedback?.success && (
            <p className="banner banner-success" role="status">
              <CircleCheck size={16} /> {lifecycleFeedback.success}
            </p>
          )}

          {organization.lifecycleStatus === "ACTIVE" && (
            <>
              <p className="field-hint" style={{ marginBottom: "1rem" }}>
                Completed organizations are preserved in read-only form.
              </p>
              <div className="inline-actions">
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  disabled={lifecycleBusy}
                  onClick={handleExport}
                >
                  Export Organization
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  disabled={lifecycleBusy}
                  onClick={() => setConfirmComplete(true)}
                >
                  Mark as Completed
                </Button>
                <button
                  type="button"
                  className="btn-danger-ghost"
                  disabled={lifecycleBusy}
                  onClick={() => setConfirmDelete(true)}
                >
                  Delete Organization
                </button>
              </div>
            </>
          )}

          {organization.lifecycleStatus === "COMPLETED" && (
            <div className="inline-actions">
              <Button
                type="button"
                size="compact"
                disabled={lifecycleBusy}
                onClick={() => runLifecycle(() => reopenOrganizationAction(organization.id))}
              >
                Reopen Organization
              </Button>
            </div>
          )}

          {organization.lifecycleStatus === "PENDING_DELETION" && (
            <div>
              <p className="banner banner-warning" role="status" style={{ marginBottom: "1rem" }}>
                Organization scheduled for permanent deletion
                {organization.scheduledDeletionAt
                  ? ` on ${new Date(organization.scheduledDeletionAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`
                  : ""}.
              </p>
              <Button
                type="button"
                variant="secondary"
                size="compact"
                disabled={lifecycleBusy}
                onClick={() => runLifecycle(() => cancelOrganizationDeletionAction(organization.id))}
              >
                Cancel Deletion
              </Button>
            </div>
          )}
        </section>
      )}

      <section className="app-card" aria-labelledby="org-membership-exit-heading">
        <div className="app-card-header">
          <h2 id="org-membership-exit-heading">Membership</h2>
        </div>
        <p className="field-hint" style={{ marginBottom: "1rem" }}>
          Leave this organization when you no longer need access. If you are the last Owner,
          transfer ownership on the Members page before leaving.
        </p>

        {leaveFeedback?.error && (
          <p className="banner banner-error" role="alert" style={{ marginBottom: "1rem" }}>
            <span className="inline-actions">
              <CircleAlert size={16} />
              {leaveFeedback.error}
            </span>
          </p>
        )}

        <button
          type="button"
          className="btn-danger-ghost"
          disabled={leaving}
          onClick={() => setConfirmLeave(true)}
        >
          <LogOut size={14} /> Leave {organization.name}
        </button>
      </section>

      <ConfirmDialog
        open={confirmComplete}
        title="Mark organization as completed?"
        description="This will move the organization into your completed work. Its projects and records will remain available in read-only mode."
        confirmLabel="Mark as Completed"
        busy={lifecycleBusy}
        onConfirm={() => runLifecycle(() => completeOrganizationAction(organization.id))}
        onCancel={() => setConfirmComplete(false)}
      />

      <ConfirmDialog
        open={confirmDelete}
        title="Delete this organization?"
        description="This will remove access for everyone in the organization. Its projects, tasks, and related data will be permanently deleted after 48 hours. You can cancel during that period."
        confirmLabel="Schedule Deletion"
        confirmationText={organization.name}
        confirmationLabel={`Type "${organization.name}" to confirm`}
        danger
        busy={lifecycleBusy}
        onConfirm={() => runLifecycle(() => scheduleOrganizationDeletionAction(organization.id))}
        onCancel={() => setConfirmDelete(false)}
      />

      <ConfirmDialog
        open={confirmLeave}
        title={`Leave ${organization.name}?`}
        description="You will lose access to this organization’s projects and settings until re-invited."
        confirmLabel="Leave organization"
        danger
        busy={leaving}
        onConfirm={handleLeave}
        onCancel={() => setConfirmLeave(false)}
      />
    </>
  );
}
