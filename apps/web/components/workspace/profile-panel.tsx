"use client";

import { useState, useTransition } from "react";
import { ArrowRightLeft, Building2, CircleAlert, LogOut, Moon, Plus, Sun } from "lucide-react";
import type {
  OrganizationCompletionRecordDto,
  OrganizationSummary,
  UserSummary,
} from "@devcollab/shared";
import {
  cancelOrganizationDeletionAction,
  leaveOrganizationAction,
  reopenOrganizationAction,
  switchOrganizationAction,
  type ActionState,
} from "@/app/app/actions";
import { Button } from "@/components/ui/button";
import { logout } from "@/app/auth/actions";
import { PendingLink } from "@/components/ui/pending-link";
import { useWorkspaceTheme } from "@/components/workspace-theme/workspace-theme";
import { ConfirmDialog } from "./confirm-dialog";

export function ProfilePanel({
  user,
  organizations,
  activeOrgId,
  completedOrganizations = [],
  completionHistory = [],
  connections,
}: {
  user: UserSummary;
  organizations: OrganizationSummary[];
  activeOrgId: string | null;
  completedOrganizations?: OrganizationSummary[];
  completionHistory?: OrganizationCompletionRecordDto[];
  connections: { signInMethods: string[]; githubAuthorizationExpiresAt: string | null } | null;
}) {
  const { theme, toggleTheme } = useWorkspaceTheme();
  const [feedback, setFeedback] = useState<ActionState | null>(null);
  const [leaveTarget, setLeaveTarget] = useState<OrganizationSummary | null>(null);
  const [switchingOrgId, setSwitchingOrgId] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();
  const expiresAt = connections?.githubAuthorizationExpiresAt;

  function handleSwitch(orgId: string) {
    setFeedback(null);
    setSwitchingOrgId(orgId);
    startTransition(async () => {
      try {
        const res = await switchOrganizationAction(orgId);
        if (res?.error) setFeedback(res);
      } finally {
        setSwitchingOrgId(null);
      }
    });
  }

  function handleLeave() {
    if (!leaveTarget) return;
    const orgId = leaveTarget.id;
    startTransition(async () => {
      const res = await leaveOrganizationAction(orgId);
      if (res?.error) setFeedback(res);
      setLeaveTarget(null);
    });
  }

  function handleReopen(orgId: string) {
    setFeedback(null);
    startTransition(async () => {
      const res = await reopenOrganizationAction(orgId);
      if (res?.error) setFeedback(res);
      if (res?.success) setFeedback(res);
    });
  }

  function handleCancelDeletion(orgId: string) {
    setFeedback(null);
    startTransition(async () => {
      const res = await cancelOrganizationDeletionAction(orgId);
      if (res?.error) setFeedback(res);
      if (res?.success) setFeedback(res);
    });
  }

  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">
            <span className="index-mark" /> Personal account
          </p>
          <h1>Profile</h1>
          <p className="page-subtitle">
            Your sign-in methods, repository access, and workspace preferences.
          </p>
        </div>

        <Button asChild size="compact">
          <PendingLink href="/app/organizations/new">
            <Plus size={15} /> Create organization
          </PendingLink>
        </Button>
      </header>

      {feedback?.error && (
        <p className="banner banner-error" role="alert">
          <span className="inline-actions">
            <CircleAlert size={16} />
            {feedback.error}
          </span>
        </p>
      )}
      {feedback?.success && <p className="banner banner-success" role="status">{feedback.success}</p>}

      <div className="panel-grid">
        <section className="app-card" aria-labelledby="profile-details">
          <div className="app-card-header"><h2 id="profile-details">Personal details</h2></div>
          <div className="member-cell">
            <span className="avatar" aria-hidden="true">
              {user.image && /^https:\/\//.test(user.image)
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={user.image} alt="" referrerPolicy="no-referrer" />
                : (user.name || user.email).slice(0, 1).toUpperCase()}
            </span>
            <div className="member-cell-text">
              <strong>{user.name || "DevCollab user"}</strong>
              <small>{user.email}</small>
            </div>
          </div>
        </section>
        <section className="app-card" aria-labelledby="profile-connections">
          <div className="app-card-header"><h2 id="profile-connections">Connected accounts</h2></div>
          <dl className="form-stack">
            <div>
              <dt>DevCollab sign-in</dt>
              <dd className="field-hint">
                {connections?.signInMethods.map((method) => ({
                  google: "Google", github: "GitHub", credentials: "Email and password",
                })[method] ?? method).join(", ") || "Sign-in methods unavailable"}
              </dd>
            </div>
            <div>
              <dt>GitHub repository access</dt>
              <dd className="field-hint">{!connections ? "Authorization status unavailable" : !expiresAt
                ? "Authorization required" : Date.parse(expiresAt) > Date.now()
                  ? <>Authorized through <time dateTime={expiresAt}>{expiresAt.slice(0, 16).replace("T", " ")} UTC</time></>
                  : "Authorization expired"}</dd>
            </div>
          </dl>
          <p className="field-hint">Authorize a GitHub account and choose a repository from a project’s Repository tab.</p>
          <Button asChild variant="secondary" size="compact">
            <PendingLink href="/app/projects">Open projects</PendingLink>
          </Button>
        </section>
      </div>

      <div className="panel-grid">
        <section className="app-card" aria-labelledby="profile-identity-heading">
          <div className="app-card-header">
            <h2 id="profile-identity-heading">Your organizations</h2>
            <span className="badge">{organizations.length} total</span>
          </div>

          {organizations.length === 0 ? (
            <div className="empty-panel">
              <Building2 size={24} />
              <h3>No organization memberships yet</h3>
              <p>Create your first organization or open a team invitation link to get started.</p>
              <Button asChild size="compact">
                <PendingLink href="/app/organizations/new">Create organization</PendingLink>
              </Button>
            </div>
          ) : (
            <div className="form-stack">
              {organizations.map((org) => {
                const isActive = org.id === activeOrgId;
                return (
                  <article
                    key={org.id}
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: ".75rem",
                      paddingBottom: ".85rem",
                      borderBottom: "1px solid var(--border)",
                    }}
                  >
                    <div>
                      <div className="inline-actions" style={{ gap: ".5rem" }}>
                        <strong>{org.name}</strong>
                        <span className="badge badge-accent">{org.role}</span>
                        {isActive && <span className="badge">Active</span>}
                      </div>
                      <p className="field-hint" style={{ marginTop: ".2rem" }}>
                        {org.slug} · {org.memberCount} members · {org.projectCount} projects
                      </p>
                    </div>

                    <div className="inline-actions">
                      {!isActive && (
                        <Button
                          type="button"
                          variant="secondary"
                          size="compact"
                          disabled={busy}
                          aria-busy={busy && switchingOrgId === org.id}
                          onClick={() => handleSwitch(org.id)}
                        >
                          <ArrowRightLeft size={13} />
                          <span
                            className="pending-dot"
                            data-pending={busy && switchingOrgId === org.id ? "true" : undefined}
                            aria-hidden="true"
                          />
                          {busy && switchingOrgId === org.id ? "Switching…" : "Switch"}
                        </Button>
                      )}
                      <button
                        type="button"
                        className="btn-danger-ghost"
                        disabled={busy}
                        onClick={() => setLeaveTarget(org)}
                      >
                        <LogOut size={13} /> Leave
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        <section className="app-card" aria-labelledby="profile-preferences-heading">
          <div className="app-card-header">
            <h2 id="profile-preferences-heading">Preferences</h2>
          </div>

          <div className="form-stack">
            <div>
              <p className="field-group" style={{ marginBottom: ".5rem" }}>
                Application theme
              </p>
              <p className="field-hint" style={{ marginBottom: ".75rem" }}>
                Choose between the default Carbon dark theme and Warm Off-White theme inside the
                authenticated workspace. Public pages always stay dark.
              </p>
              <Button type="button" variant="secondary" size="compact" onClick={toggleTheme}>
                {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
                Switch to {theme === "dark" ? "Warm Off-White" : "Dark"} theme
              </Button>
            </div>
          </div>
        </section>
      </div>

      <section className="app-card" aria-labelledby="profile-security">
        <div className="app-card-header"><h2 id="profile-security">Security</h2></div>
        <form action={logout}>
          <Button size="compact" variant="secondary" type="submit"><LogOut size={15} /> Sign out</Button>
        </form>
      </section>

      {(completedOrganizations.length > 0 || completionHistory.length > 0) && (
        <section className="app-card" aria-labelledby="profile-completed-heading" style={{ marginTop: "1rem" }}>
          <div className="app-card-header">
            <h2 id="profile-completed-heading">Completed Work</h2>
            <span className="badge">
              {completedOrganizations.length + completionHistory.filter((record) => record.organizationId === null).length} records
            </span>
          </div>
          <div className="form-stack">
              {completedOrganizations.map((org) => (
                <article className="member-cell" key={org.id}>
                  <div className="member-cell-text">
                    <strong>{org.name}</strong>
                    <small>{org.role === "OWNER" ? "Owner" : org.role === "ADMIN" ? "Admin" : "Member"} · {org.lifecycleStatus === "COMPLETED" ? "Completed" : "Deletion scheduled"}</small>
                  </div>
                  <div className="inline-actions">
                    {org.lifecycleStatus === "COMPLETED" && (
                      <Button type="button" size="compact" variant="secondary" disabled={busy} onClick={() => handleSwitch(org.id)}>
                        View completed workspace
                      </Button>
                    )}
                    {org.role === "OWNER" && (org.lifecycleStatus === "COMPLETED" ? (
                      <Button type="button" size="compact" disabled={busy} onClick={() => handleReopen(org.id)}>Resume organization</Button>
                    ) : (
                      <Button type="button" size="compact" variant="secondary" disabled={busy} onClick={() => handleCancelDeletion(org.id)}>Cancel deletion</Button>
                    ))}
                  </div>
                </article>
              ))}
              {completionHistory.filter((record) => !completedOrganizations.some((org) => org.id === record.organizationId)).map((record) => (
                <article key={record.id} className="member-cell" style={{ justifyContent: "space-between" }}>
                  <div>
                    <strong>{record.status === "DELETED" ? "Permanently deleted" : record.status === "DELETION_SCHEDULED" ? "Deletion scheduled" : "Work completed"} — {record.formerOrganizationName}</strong>
                    <p className="field-hint" style={{ marginTop: ".2rem" }}>
                      {record.status === "DELETION_SCHEDULED" && record.scheduledDeletionAt
                        ? `Permanently deleted on ${new Date(record.scheduledDeletionAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`
                        : record.status === "DELETED" && record.deletedAt
                          ? `Deleted ${new Date(record.deletedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`
                          : `Completed ${new Date(record.completedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`}
                    </p>
                  </div>
                </article>
              ))}
            </div>
        </section>
      )}

      <ConfirmDialog
        open={Boolean(leaveTarget)}
        title={`Leave ${leaveTarget?.name ?? ""}?`}
        description="You will lose access to this organization unless invited again. Last Owners must transfer ownership before leaving."
        confirmLabel="Leave organization"
        danger
        busy={busy}
        onConfirm={handleLeave}
        onCancel={() => setLeaveTarget(null)}
      />
    </>
  );
}
