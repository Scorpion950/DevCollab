"use client";

import { useActionState, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Check,
  Pencil,
  Plus,
  ShieldCheck,
  Trash2,
  UserPlus,
  X,
} from "lucide-react";
import type {
  PredefinedProjectRoleKey,
  ProjectCapabilities,
  ProjectManagementDashboardDto,
  ProjectRoleDefinitionDto,
  ProjectRoleTemplateKey,
} from "@devcollab/shared";
import {
  setProjectArchiveAction,
  updateProjectAction,
  updateProjectAiPolicyAction,
  type ActionState,
} from "@/app/app/actions";
import {
  CONTRIBUTOR_CAPABILITIES,
  PREDEFINED_PROJECT_ROLES,
  PROJECT_CAPABILITY_DESCRIPTIONS,
  TEMPLATE_CAPABILITIES_MAP,
} from "@/lib/project-roles";
import { Button } from "@/components/ui/button";
import { StatusBanner } from "../ui/status-banner";
import { ConfirmDialog } from "./confirm-dialog";
import { ProjectSubnav } from "./project-subnav";
import { formatDateTime } from "./task-badges";

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function summarizeCapabilities(caps: ProjectCapabilities | undefined): string {
  if (!caps) return "Standard";
  const enabled: string[] = [];
  if (caps.manageSettings) enabled.push("Settings");
  if (caps.manageTasks) enabled.push("Manage Tasks");
  if (caps.assignTasks) enabled.push("Assign");
  if (caps.initiateAiRuns) enabled.push("AI Runs");
  if (caps.reviewCode) enabled.push("Review");
  if (caps.accessIde) enabled.push("IDE");
  if (caps.viewAnalytics) enabled.push("Analytics");
  if (enabled.length === 0) return caps.openAssignedTasks ? "Assigned Tasks" : "Read-only Summary";
  return enabled.slice(0, 3).join(", ") + (enabled.length > 3 ? ` +${enabled.length - 3}` : "");
}

export function ProjectManagementPanel({
  orgId,
  orgName,
  data,
}: {
  orgId: string;
  orgName: string;
  data: ProjectManagementDashboardDto;
}) {
  const router = useRouter();
  const {
    project,
    orgRole,
    canArchiveOrRestore,
    canAssignProjectManager,
    canAssignDeveloper,
    orgMembers,
    recentActivity,
    taskSummary,
    recentTaskActivity,
    customRoles: initialCustomRoles = [],
  } = data;

  const isOrgAdmin = orgRole === "OWNER" || orgRole === "ADMIN";
  const [customRoles, setCustomRoles] = useState<ProjectRoleDefinitionDto[]>(initialCustomRoles);
  const [editState, editAction, editPending] = useActionState<ActionState, FormData>(
    updateProjectAction,
    {},
  );
  const [feedback, setFeedback] = useState<ActionState | null>(null);
  const [selectedUserId, setSelectedUserId] = useState(orgMembers[0]?.userId ?? "");
  // Selection encodes either "predefined:KEY" or "custom:ID" or "__CREATE_CUSTOM__"
  const [selectedRoleChoice, setSelectedRoleChoice] = useState<string>(
    canAssignProjectManager ? "predefined:PROJECT_MANAGER" : "predefined:SOFTWARE_DEVELOPER",
  );
  const [allowSelfClaim, setAllowSelfClaim] = useState<boolean>(
    Boolean(project.allowSelfAssignUnassigned),
  );

  // Custom role modal state
  const [roleModalOpen, setRoleModalOpen] = useState(false);
  const [editingCustomRole, setEditingCustomRole] = useState<ProjectRoleDefinitionDto | null>(null);
  const [roleNameInput, setRoleNameInput] = useState("");
  const [roleDescInput, setRoleDescInput] = useState("");
  const [roleTemplateInput, setRoleTemplateInput] = useState<ProjectRoleTemplateKey>("CONTRIBUTOR");
  const [roleCapsInput, setRoleCapsInput] = useState<ProjectCapabilities>({
    ...CONTRIBUTOR_CAPABILITIES,
  });
  const [roleModalError, setRoleModalError] = useState<string | null>(null);
  const [savingCustomRole, setSavingCustomRole] = useState(false);

  // Confirmations
  const [confirmState, setConfirmState] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    danger?: boolean;
    run: () => Promise<ActionState>;
  } | null>(null);

  const [deleteRoleTarget, setDeleteRoleTarget] = useState<ProjectRoleDefinitionDto | null>(null);
  const [fallbackRoleKey, setFallbackRoleKey] =
    useState<PredefinedProjectRoleKey>("SOFTWARE_DEVELOPER");

  // Inline member role editor & capability details inspector
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [inlineRoleChoice, setInlineRoleChoice] = useState<string>("predefined:SOFTWARE_DEVELOPER");
  const [inlineSavingId, setInlineSavingId] = useState<string | null>(null);
  const [inspectMemberId, setInspectMemberId] = useState<string | null>(null);

  const [busy, startTransition] = useTransition();

  function notifySync() {
    window.dispatchEvent(new Event("devcollab:permissions-sync"));
    router.refresh();
  }

  function runConfirmedAction() {
    if (!confirmState) return;
    const action = confirmState.run;
    startTransition(async () => {
      const res = await action();
      setFeedback(res);
      setConfirmState(null);
      if (!res.error) notifySync();
    });
  }

  function openCreateRoleModal() {
    setEditingCustomRole(null);
    setRoleNameInput("");
    setRoleDescInput("");
    setRoleTemplateInput("CONTRIBUTOR");
    setRoleCapsInput({ ...CONTRIBUTOR_CAPABILITIES });
    setRoleModalError(null);
    setRoleModalOpen(true);
  }

  function openEditRoleModal(roleDef: ProjectRoleDefinitionDto) {
    setEditingCustomRole(roleDef);
    setRoleNameInput(roleDef.name);
    setRoleDescInput(roleDef.description ?? "");
    setRoleTemplateInput(roleDef.templateKey);
    setRoleCapsInput({ ...roleDef.capabilities });
    setRoleModalError(null);
    setRoleModalOpen(true);
  }

  function handleRoleChoiceChange(value: string) {
    if (value === "__CREATE_CUSTOM__") {
      openCreateRoleModal();
      return;
    }
    setSelectedRoleChoice(value);
  }

  async function assignSelectedRoleToUser() {
    if (!selectedUserId) return;
    setFeedback(null);
    const isCustom = selectedRoleChoice.startsWith("custom:");
    const payload = isCustom
      ? { userId: selectedUserId, roleDefinitionId: selectedRoleChoice.slice("custom:".length) }
      : {
          userId: selectedUserId,
          roleKey: selectedRoleChoice.replace(/^predefined:/, ""),
        };

    const res = await fetch(`/api/workspace/projects/${encodeURIComponent(project.id)}/roles`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      setFeedback({ error: body?.message ?? "Failed to update project role assignment." });
      return;
    }
    setFeedback({ success: "Project role assignment saved cleanly." });
    notifySync();
  }

  function handleAssignRole(event: React.FormEvent) {
    event.preventDefault();
    if (!selectedUserId) return;
    startTransition(async () => {
      await assignSelectedRoleToUser();
    });
  }

  async function saveCustomRole(skipConfirm = false) {
    setRoleModalError(null);
    const trimmedName = roleNameInput.trim();
    if (trimmedName.length < 2) {
      setRoleModalError("Role name must be at least 2 characters.");
      return;
    }

    const hasSensitive =
      roleCapsInput.manageSettings ||
      roleCapsInput.manageTasks ||
      roleCapsInput.assignTasks ||
      roleCapsInput.initiateAiRuns;

    if (hasSensitive && !skipConfirm) {
      setConfirmState({
        title: `Confirm sensitive permissions for "${trimmedName}"?`,
        description:
          "This role grants task management, task assignment, AI run initiation, or project settings privileges. Organization Owners and Admins remain separately controlled at the organization level.",
        confirmLabel: "Save role permissions",
        run: async () => {
          await saveCustomRole(true);
          return { success: `Custom role "${trimmedName}" saved.` };
        },
      });
      return;
    }

    setSavingCustomRole(true);
    try {
      const endpoint = editingCustomRole
        ? `/api/workspace/projects/${encodeURIComponent(project.id)}/roles/definitions/${encodeURIComponent(editingCustomRole.id)}`
        : `/api/workspace/projects/${encodeURIComponent(project.id)}/roles/definitions`;
      const res = await fetch(endpoint, {
        method: editingCustomRole ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: trimmedName,
          description: roleDescInput.trim() || null,
          templateKey: roleTemplateInput,
          capabilities: roleCapsInput,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setRoleModalError(body?.message ?? "Could not save custom role.");
        return;
      }
      const saved = body as ProjectRoleDefinitionDto;
      setCustomRoles((prev) => {
        const next = editingCustomRole
          ? prev.map((r) => (r.id === saved.id ? saved : r))
          : [...prev, saved];
        return next.sort((a, b) => a.name.localeCompare(b.name));
      });
      setSelectedRoleChoice(`custom:${saved.id}`);
      setRoleModalOpen(false);
      setFeedback({
        success: editingCustomRole
          ? `Updated custom role "${saved.name}".`
          : `Created custom role "${saved.name}".`,
      });
      notifySync();
    } catch {
      setRoleModalError("Network error while saving custom role.");
    } finally {
      setSavingCustomRole(false);
    }
  }

  async function confirmDeleteCustomRole() {
    if (!deleteRoleTarget) return;
    startTransition(async () => {
      const res = await fetch(
        `/api/workspace/projects/${encodeURIComponent(project.id)}/roles/definitions/${encodeURIComponent(deleteRoleTarget.id)}?fallbackRoleKey=${encodeURIComponent(fallbackRoleKey)}`,
        { method: "DELETE" },
      );
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setFeedback({ error: body?.message ?? "Could not remove custom role." });
        setDeleteRoleTarget(null);
        return;
      }
      setCustomRoles((prev) => prev.filter((r) => r.id !== deleteRoleTarget.id));
      if (selectedRoleChoice === `custom:${deleteRoleTarget.id}`) {
        setSelectedRoleChoice("predefined:SOFTWARE_DEVELOPER");
      }
      setDeleteRoleTarget(null);
      setFeedback({
        success: `Removed "${deleteRoleTarget.name}" cleanly (reassigned ${body?.reassignedCount ?? 0} teammate(s)).`,
      });
      notifySync();
    });
  }

  async function toggleSelfClaimPolicy() {
    const nextVal = !allowSelfClaim;
    startTransition(async () => {
      const res = await fetch(`/api/workspace/projects/${encodeURIComponent(project.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ allowSelfAssignUnassigned: nextVal }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setFeedback({ error: body?.message ?? "Could not update task claim policy." });
        return;
      }
      setAllowSelfClaim(nextVal);
      setFeedback({
        success: nextVal
          ? "Developers can now claim unassigned tasks on this project."
          : "Unassigned task claiming restricted to Project Managers and Owners.",
      });
      notifySync();
    });
  }

  async function saveInlineRoleChange(person: ProjectManagementDashboardDto["project"]["members"][number]) {
    setFeedback(null);
    setInlineSavingId(person.userId);
    try {
      const isCustom = inlineRoleChoice.startsWith("custom:");
      const payload = isCustom
        ? {
            userId: person.userId,
            roleDefinitionId: inlineRoleChoice.slice("custom:".length),
            canRunAi: person.canRunAi,
          }
        : {
            userId: person.userId,
            roleKey: inlineRoleChoice.replace(/^predefined:/, ""),
            canRunAi: person.canRunAi,
          };
      const res = await fetch(`/api/workspace/projects/${encodeURIComponent(project.id)}/roles`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setFeedback({ error: body?.message ?? "Failed to update project role." });
        return;
      }
      setEditingMemberId(null);
      setFeedback({ success: `Updated role for ${person.name || person.email}.` });
      notifySync();
    } catch {
      setFeedback({ error: "Network error while updating role." });
    } finally {
      setInlineSavingId(null);
    }
  }

  const activeMessage = feedback ?? editState;
  const inspectedMember = inspectMemberId
    ? project.members.find((m) => m.userId === inspectMemberId) ?? null
    : null;

  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">
            <ShieldCheck size={14} /> Project management ·{" "}
            <span className="project-key">{project.key}</span>
            <span className={`badge ${project.status === "ACTIVE" ? "badge-accent" : "badge-warm"}`}>
              {project.status}
            </span>
          </p>
          <h1>{project.name}</h1>
          <p className="page-subtitle">
            {orgName} · Created {formatDate(project.createdAt)}
            {project.createdBy
              ? ` by ${project.createdBy.name || project.createdBy.email}`
              : ""}
          </p>
          <ProjectSubnav
            projectId={project.id}
            active="manage"
            canManageProject
          />
        </div>

        <div className="page-actions">
          <Button asChild variant="secondary" size="compact">
            <Link href={`/app/projects/${project.id}`}>
              <ArrowLeft size={14} /> Project overview
            </Link>
          </Button>
          {canArchiveOrRestore && (
            <Button
              type="button"
              variant="secondary"
              size="compact"
              disabled={busy}
              onClick={() =>
                setConfirmState({
                  title:
                    project.status === "ACTIVE"
                      ? `Archive ${project.name}?`
                      : `Restore ${project.name}?`,
                  description:
                    project.status === "ACTIVE"
                      ? "Archiving marks this project read-only until restored by an Owner or Admin."
                      : "Restoring returns this project to active workspace status.",
                  confirmLabel:
                    project.status === "ACTIVE" ? "Archive project" : "Restore project",
                  danger: project.status === "ACTIVE",
                  run: () =>
                    setProjectArchiveAction(orgId, project.id, project.status === "ACTIVE"),
                })
              }
            >
              {project.status === "ACTIVE" ? (
                <>
                  <Archive size={14} /> Archive project
                </>
              ) : (
                <>
                  <ArchiveRestore size={14} /> Restore project
                </>
              )}
            </Button>
          )}
        </div>
      </header>

      {activeMessage?.error && (
        <StatusBanner
          variant="error"
          message={activeMessage.error}
          onDismiss={() => setFeedback(null)}
        />
      )}
      {activeMessage?.success && (
        <StatusBanner
          variant="success"
          message={activeMessage.success}
          onDismiss={() => setFeedback(null)}
        />
      )}

      <div className="panel-grid">
        <div className="form-stack">
          <section className="app-card" aria-labelledby="project-settings-heading">
            <div className="app-card-header">
              <h2 id="project-settings-heading">Project configuration</h2>
            </div>

            <form action={editAction} className="form-stack" aria-busy={editPending}>
              <input type="hidden" name="orgId" value={orgId} />
              <input type="hidden" name="projectId" value={project.id} />

              <div className="field-grid">
                <label className="field-group">
                  Project name
                  <input
                    type="text"
                    name="name"
                    className="field-input"
                    required
                    minLength={2}
                    maxLength={100}
                    defaultValue={project.name}
                  />
                </label>

                <label className="field-group">
                  Project key
                  <input
                    type="text"
                    name="key"
                    className="field-input mono-input"
                    required
                    minLength={2}
                    maxLength={10}
                    defaultValue={project.key}
                    readOnly={!canAssignProjectManager}
                    aria-describedby={!canAssignProjectManager ? "key-lock-note" : undefined}
                  />
                  {!canAssignProjectManager && (
                    <span id="key-lock-note" className="field-hint">
                      Only organization Owners or Admins can rename project keys.
                    </span>
                  )}
                </label>
              </div>

              <label className="field-group">
                Description
                <textarea
                  name="description"
                  className="field-textarea"
                  maxLength={1000}
                  defaultValue={project.description ?? ""}
                />
              </label>

              <div>
                <Button type="submit" size="compact" disabled={editPending}>
                  {editPending ? "Saving…" : "Save Changes"}
                </Button>
              </div>
            </form>
          </section>

          <section className="app-card" aria-labelledby="project-roles-heading">
            <div className="app-card-header">
              <div>
                <h2 id="project-roles-heading">Project role assignments</h2>
                <p className="field-hint">
                  Assign predefined engineering roles or custom capability-controlled roles. Organization Owners and Admins always keep their organization-level authority separately from project labels.
                </p>
              </div>
              <div className="inline-actions" style={{ gap: ".45rem" }}>
                <span className="badge">{project.members.length} assigned</span>
                {canAssignDeveloper && (
                  <Button type="button" size="compact" variant="secondary" onClick={openCreateRoleModal}>
                    <Plus size={14} /> Create Custom Role
                  </Button>
                )}
              </div>
            </div>

            {canAssignDeveloper && (
              <form
                onSubmit={handleAssignRole}
                className="role-assign-form"
              >
                <label className="field-group">
                  Organization member
                  <select
                    className="field-select"
                    value={selectedUserId}
                    onChange={(e) => setSelectedUserId(e.target.value)}
                  >
                    {orgMembers.map((member) => (
                      <option key={member.userId} value={member.userId}>
                        {member.name || member.email} ({member.role.toLowerCase()})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="field-group">
                  Project role
                  <select
                    className="field-select"
                    value={selectedRoleChoice}
                    onChange={(e) => handleRoleChoiceChange(e.target.value)}
                  >
                    <optgroup label="Predefined roles">
                      {PREDEFINED_PROJECT_ROLES.filter(
                        (r) =>
                          canAssignProjectManager ||
                          (!r.capabilities.manageSettings &&
                            !r.capabilities.manageTasks &&
                            !r.capabilities.assignTasks),
                      ).map((r) => (
                        <option key={r.key} value={`predefined:${r.key}`}>
                          {r.label}
                        </option>
                      ))}
                    </optgroup>
                    {customRoles.length > 0 && (
                      <optgroup label="Custom project roles">
                        {customRoles
                          .filter(
                            (cr) =>
                              canAssignProjectManager ||
                              (!cr.capabilities.manageSettings &&
                                !cr.capabilities.manageTasks &&
                                !cr.capabilities.assignTasks &&
                                !cr.capabilities.initiateAiRuns),
                          )
                          .map((cr) => (
                            <option key={cr.id} value={`custom:${cr.id}`}>
                              {cr.name} (Custom)
                            </option>
                          ))}
                      </optgroup>
                    )}
                    <optgroup label="Custom role setup">
                      <option value="__CREATE_CUSTOM__">+ Create Custom Role…</option>
                    </optgroup>
                  </select>
                </label>

                <div className="role-assign-submit">
                  <Button type="submit" size="compact" disabled={busy || !selectedUserId}>
                    <UserPlus size={14} /> Assign role
                  </Button>
                </div>
              </form>
            )}

            {project.members.length === 0 ? (
              <p className="field-hint">
                No explicit project role assignments yet. Select a teammate and role above.
              </p>
            ) : (
              <div className="data-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Member</th>
                      <th>Assigned project role</th>
                      <th>Capabilities / authority</th>
                      <th>AI runs</th>
                      <th style={{ textAlign: "right" }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {project.members.map((person) => {
                      const isPrivilegedTarget =
                        person.role === "PROJECT_MANAGER" ||
                        Boolean(person.capabilities?.manageSettings) ||
                        Boolean(person.capabilities?.manageTasks) ||
                        Boolean(person.capabilities?.assignTasks);
                      const canRemove =
                        canAssignProjectManager ||
                        (canAssignDeveloper && !isPrivilegedTarget);
                      const isViewer = person.roleKey === "VIEWER";
                      const devAiAllowed =
                        !isViewer &&
                        (person.role === "PROJECT_MANAGER" ||
                          Boolean(person.capabilities?.initiateAiRuns) ||
                          Boolean(project.allowDeveloperAiRuns) ||
                          Boolean(person.canRunAi));
                      const display = person.name || person.email;
                      const labelText =
                        person.roleLabel ||
                        (person.role === "PROJECT_MANAGER" ? "Project Manager" : "Software Developer");
                      const personOrgRole = person.orgRole;
                      const hasOrgAuthority =
                        personOrgRole === "OWNER" || personOrgRole === "ADMIN";

                      return (
                        <tr key={person.userId}>
                          <td>
                            <div className="member-cell">
                              <span className="avatar">
                                {display.slice(0, 1).toUpperCase()}
                              </span>
                              <div className="member-cell-text">
                                <strong title={display}>{display}</strong>
                                <small title={person.email}>{person.email}</small>
                              </div>
                            </div>
                          </td>
                          <td>
                            {editingMemberId === person.userId ? (
                              <div className="inline-role-editor">
                                <select
                                  aria-label={`Select new role for ${display}`}
                                  className="field-select inline-role-select"
                                  value={inlineRoleChoice}
                                  disabled={inlineSavingId === person.userId}
                                  onChange={(e) => setInlineRoleChoice(e.target.value)}
                                >
                                  <optgroup label="Predefined roles">
                                    {PREDEFINED_PROJECT_ROLES.filter(
                                      (r) =>
                                        canAssignProjectManager ||
                                        (!r.capabilities.manageSettings &&
                                          !r.capabilities.manageTasks &&
                                          !r.capabilities.assignTasks),
                                    ).map((r) => (
                                      <option key={r.key} value={`predefined:${r.key}`}>
                                        {r.label}
                                      </option>
                                    ))}
                                  </optgroup>
                                  {customRoles.length > 0 && (
                                    <optgroup label="Custom project roles">
                                      {customRoles
                                        .filter(
                                          (cr) =>
                                            canAssignProjectManager ||
                                            (!cr.capabilities.manageSettings &&
                                              !cr.capabilities.manageTasks &&
                                              !cr.capabilities.assignTasks &&
                                              !cr.capabilities.initiateAiRuns),
                                        )
                                        .map((cr) => (
                                          <option key={cr.id} value={`custom:${cr.id}`}>
                                            {cr.name} (Custom)
                                          </option>
                                        ))}
                                    </optgroup>
                                  )}
                                </select>
                                <div className="inline-actions" style={{ gap: ".25rem" }}>
                                  <Button
                                    type="button"
                                    size="compact"
                                    disabled={inlineSavingId === person.userId}
                                    onClick={() => void saveInlineRoleChange(person)}
                                  >
                                    <Check size={12} /> {inlineSavingId === person.userId ? "Saving…" : "Save"}
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="secondary"
                                    size="compact"
                                    disabled={inlineSavingId === person.userId}
                                    onClick={() => setEditingMemberId(null)}
                                  >
                                    <X size={12} /> Cancel
                                  </Button>
                                </div>
                              </div>
                            ) : (
                              <div className="inline-actions" style={{ gap: ".35rem", flexWrap: "wrap" }}>
                                <span
                                  className={`badge ${
                                    person.role === "PROJECT_MANAGER"
                                      ? "badge-accent"
                                      : isViewer
                                        ? ""
                                        : "badge-sage"
                                  }`}
                                >
                                  {labelText}
                                </span>
                                {person.roleKey === "CUSTOM" && (
                                  <span className="badge">Custom</span>
                                )}
                              </div>
                            )}
                          </td>
                          <td>
                            <div style={{ display: "grid", gap: ".2rem" }}>
                              <div className="inline-actions" style={{ gap: ".4rem", flexWrap: "wrap" }}>
                                <span style={{ fontSize: ".8rem" }}>
                                  {summarizeCapabilities(person.capabilities)}
                                </span>
                                <button
                                  type="button"
                                  className="text-action-link"
                                  style={{ fontSize: ".75rem" }}
                                  onClick={() => setInspectMemberId(person.userId)}
                                >
                                  Permissions
                                </button>
                              </div>
                              {hasOrgAuthority && (
                                <small className="field-hint" style={{ color: "var(--accent)" }}>
                                  Org {personOrgRole === "OWNER" ? "Owner" : "Admin"} · Full org access
                                </small>
                              )}
                            </div>
                          </td>
                          <td>
                            {person.role === "PROJECT_MANAGER" || person.capabilities?.initiateAiRuns ? (
                              <span className="badge badge-accent">Enabled</span>
                            ) : isViewer ? (
                              <span className="badge">Read-only</span>
                            ) : canAssignDeveloper ? (
                              <button
                                type="button"
                                className={`badge ${devAiAllowed ? "badge-accent" : ""}`}
                                disabled={busy || Boolean(project.allowDeveloperAiRuns)}
                                title={
                                  project.allowDeveloperAiRuns
                                    ? "Enabled for all contributors by project policy"
                                    : "Toggle AI agent run permission"
                                }
                                onClick={() => {
                                  startTransition(async () => {
                                    const res = await fetch(
                                      `/api/workspace/projects/${encodeURIComponent(project.id)}/roles`,
                                      {
                                        method: "PUT",
                                        headers: { "Content-Type": "application/json" },
                                        body: JSON.stringify({
                                          userId: person.userId,
                                          ...(person.roleDefinitionId
                                            ? { roleDefinitionId: person.roleDefinitionId }
                                            : { roleKey: person.roleKey ?? "SOFTWARE_DEVELOPER" }),
                                          canRunAi: !person.canRunAi,
                                        }),
                                      },
                                    );
                                    const body = await res.json().catch(() => null);
                                    setFeedback(
                                      res.ok
                                        ? { success: "Updated developer AI run grant." }
                                        : { error: body?.message ?? "Failed to update grant." },
                                    );
                                    if (res.ok) notifySync();
                                  });
                                }}
                              >
                                {project.allowDeveloperAiRuns
                                  ? "Via policy"
                                  : person.canRunAi
                                    ? "Granted (toggle)"
                                    : "Restricted (grant)"}
                              </button>
                            ) : (
                              <span className="badge">{devAiAllowed ? "Granted" : "Restricted"}</span>
                            )}
                          </td>
                          <td style={{ textAlign: "right" }}>
                            {canRemove && editingMemberId !== person.userId && (
                              <div className="inline-actions" style={{ justifyContent: "flex-end", gap: ".35rem" }}>
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="compact"
                                  disabled={busy}
                                  aria-label={`Edit role for ${display}`}
                                  onClick={() => {
                                    const currentChoice = person.roleDefinitionId
                                      ? `custom:${person.roleDefinitionId}`
                                      : `predefined:${person.roleKey ?? (person.role === "PROJECT_MANAGER" ? "PROJECT_MANAGER" : "SOFTWARE_DEVELOPER")}`;
                                    setInlineRoleChoice(currentChoice);
                                    setEditingMemberId(person.userId);
                                  }}
                                >
                                  <Pencil size={12} /> Edit role
                                </Button>
                                <button
                                  type="button"
                                  className="btn-danger-ghost"
                                  disabled={busy}
                                  onClick={() =>
                                    setConfirmState({
                                      title: "Remove project role?",
                                      description: `Remove ${display}’s "${labelText}" assignment from ${project.name}?`,
                                      confirmLabel: "Remove assignment",
                                      danger: true,
                                      run: async () => {
                                        const res = await fetch(
                                          `/api/workspace/projects/${encodeURIComponent(project.id)}/roles/${encodeURIComponent(person.userId)}`,
                                          { method: "DELETE" },
                                        );
                                        const body = await res.json().catch(() => null);
                                        if (!res.ok) {
                                          return { error: body?.message ?? "Could not remove assignment." };
                                        }
                                        return { success: "Project role removed." };
                                      },
                                    })
                                  }
                                >
                                  <Trash2 size={13} /> Remove
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {customRoles.length > 0 && (
              <div style={{ marginTop: "1.25rem", paddingTop: "1.1rem", borderTop: "1px solid var(--border)" }}>
                <div className="app-card-header" style={{ marginBottom: ".65rem" }}>
                  <h3 style={{ fontSize: ".98rem", margin: 0 }}>Custom roles on this project</h3>
                  <span className="badge">{customRoles.length} custom</span>
                </div>
                <div className="form-stack" style={{ gap: ".65rem" }}>
                  {customRoles.map((cr) => {
                    const isPriv =
                      cr.capabilities.manageSettings ||
                      cr.capabilities.manageTasks ||
                      cr.capabilities.assignTasks ||
                      cr.capabilities.initiateAiRuns;
                    const canModifyCustom = isOrgAdmin || !isPriv;
                    return (
                      <div key={cr.id} className="custom-role-row">
                        <div style={{ minWidth: 0 }}>
                          <div className="inline-actions" style={{ gap: ".45rem", flexWrap: "wrap" }}>
                            <strong>{cr.name}</strong>
                            <span className="badge">{cr.assignedCount} assigned</span>
                            <span className="badge badge-sage">
                              {summarizeCapabilities(cr.capabilities)}
                            </span>
                          </div>
                          {cr.description && (
                            <p className="field-hint" style={{ marginTop: ".2rem" }}>
                              {cr.description}
                            </p>
                          )}
                        </div>
                        {canModifyCustom && (
                          <div className="inline-actions" style={{ gap: ".4rem", flexShrink: 0 }}>
                            <Button
                              type="button"
                              size="compact"
                              variant="secondary"
                              onClick={() => openEditRoleModal(cr)}
                            >
                              <Pencil size={13} /> Edit
                            </Button>
                            <button
                              type="button"
                              className="btn-danger-ghost"
                              disabled={busy}
                              onClick={() => {
                                setFallbackRoleKey("SOFTWARE_DEVELOPER");
                                setDeleteRoleTarget(cr);
                              }}
                            >
                              <Trash2 size={13} /> Delete
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </section>
        </div>

        <div className="form-stack">
          <section className="app-card" aria-labelledby="planned-telemetry-heading">
            <div className="app-card-header">
              <h2 id="planned-telemetry-heading">Task delivery &amp; policies</h2>
              <Link href={`/app/projects/${project.id}/tasks`} className="badge">
                Open Tasks
              </Link>
            </div>
            <dl className="stat-grid" style={{ marginBottom: "1rem" }}>
              <div className="stat-card">
                <dt>Active tasks</dt>
                <dd>{taskSummary.totalActive}</dd>
              </div>
              <div className="stat-card">
                <dt>Completed</dt>
                <dd>{taskSummary.done}</dd>
              </div>
              <div className="stat-card">
                <dt>In review</dt>
                <dd>{taskSummary.inReview}</dd>
              </div>
              <div className="stat-card">
                <dt>Overdue</dt>
                <dd style={{ color: taskSummary.overdue > 0 ? "var(--warm-ink)" : undefined }}>
                  {taskSummary.overdue}
                </dd>
              </div>
              <div className="stat-card">
                <dt>Unassigned</dt>
                <dd>{taskSummary.unassigned}</dd>
              </div>
              <div className="stat-card">
                <dt>Archived tasks</dt>
                <dd>{taskSummary.archived}</dd>
              </div>
            </dl>

            <div className="inline-actions" style={{ gap: ".45rem", marginBottom: "1rem" }}>
              <span className="badge priority-urgent">Urgent: {taskSummary.priorityBreakdown.URGENT}</span>
              <span className="badge priority-high">High: {taskSummary.priorityBreakdown.HIGH}</span>
              <span className="badge">Medium: {taskSummary.priorityBreakdown.MEDIUM}</span>
              <span className="badge priority-low">Low: {taskSummary.priorityBreakdown.LOW}</span>
            </div>

            <div className="form-stack" style={{ gap: ".75rem" }}>
              <div className="policy-card">
                <div>
                  <strong>Unassigned Task Self-Claim Policy:</strong>{" "}
                  {allowSelfClaim
                    ? "Assigned project contributors can claim unassigned tasks atomically."
                    : "Strict mode: only Project Managers, Technical Leads, Owners, or Admins can assign or open unassigned tasks."}
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  disabled={busy}
                  onClick={() => void toggleSelfClaimPolicy()}
                >
                  {allowSelfClaim
                    ? "Disable developer task self-claiming"
                    : "Allow contributors to claim unassigned tasks"}
                </Button>
              </div>

              <div className="policy-card">
                <div>
                  <strong>AI Agent Developer Policy:</strong> Owners, Admins, and Project Managers can
                  always trigger and review AI agent runs.{" "}
                  {project.allowDeveloperAiRuns
                    ? "Currently enabled for all assigned contributors."
                    : "Currently restricted to explicitly granted contributors."}
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  disabled={busy}
                  onClick={() => {
                    startTransition(async () => {
                      const res = await updateProjectAiPolicyAction(
                        orgId,
                        project.id,
                        !project.allowDeveloperAiRuns,
                      );
                      setFeedback(res);
                      if (!res.error) notifySync();
                    });
                  }}
                >
                  {project.allowDeveloperAiRuns
                    ? "Restrict developer AI runs to explicit grants"
                    : "Allow all assigned developers to run AI"}
                </Button>
              </div>
            </div>
          </section>

          <section className="app-card" aria-labelledby="project-task-activity-heading">
            <div className="app-card-header">
              <h2 id="project-task-activity-heading">Recent task activity</h2>
            </div>
            {recentTaskActivity.length === 0 ? (
              <p className="field-hint">No task activity recorded yet.</p>
            ) : (
              <ul className="activity-list">
                {recentTaskActivity.map((entry) => (
                  <li key={entry.id} className="activity-item">
                    <p>{entry.summary}</p>
                    <small>{formatDateTime(entry.createdAt)}</small>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="app-card" aria-labelledby="project-activity-heading">
            <div className="app-card-header">
              <h2 id="project-activity-heading">Project audit log</h2>
            </div>
            {recentActivity.length === 0 ? (
              <p className="field-hint">No project events recorded yet.</p>
            ) : (
              <ul className="activity-list">
                {recentActivity.map((entry) => (
                  <li key={entry.id} className="activity-item">
                    <p>{entry.summary}</p>
                    <small>
                      {entry.actor?.name || entry.actor?.email || "System"} ·{" "}
                      {formatDate(entry.createdAt)}
                    </small>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>

      {roleModalOpen && (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget && !savingCustomRole) setRoleModalOpen(false);
          }}
        >
          <div
            className="modal-panel"
            style={{ width: "min(100%, 40rem)", maxHeight: "90vh", overflowY: "auto" }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="custom-role-modal-title"
          >
            <div className="app-card-header" style={{ marginBottom: ".75rem" }}>
              <h2 id="custom-role-modal-title">
                {editingCustomRole ? `Edit custom role: ${editingCustomRole.name}` : "Create custom project role"}
              </h2>
              <button
                type="button"
                className="icon-btn"
                aria-label="Close dialog"
                onClick={() => setRoleModalOpen(false)}
              >
                ×
              </button>
            </div>

            <StatusBanner
              variant="info"
              message="Custom role names are descriptive labels only — permissions come strictly from the capabilities checked below. Custom project roles never confer Organization Owner or Admin powers."
            />

            <form
              className="form-stack"
              onSubmit={(e) => {
                e.preventDefault();
                void saveCustomRole(false);
              }}
            >
              <div className="field-grid">
                <label className="field-group">
                  Custom role name
                  <input
                    type="text"
                    className="field-input"
                    required
                    minLength={2}
                    maxLength={48}
                    value={roleNameInput}
                    onChange={(e) => setRoleNameInput(e.target.value)}
                    placeholder="e.g. Database Engineer, AI Researcher"
                  />
                </label>

                <label className="field-group">
                  Permission template
                  <select
                    className="field-select"
                    value={roleTemplateInput}
                    onChange={(e) => {
                      const nextTpl = e.target.value as ProjectRoleTemplateKey;
                      setRoleTemplateInput(nextTpl);
                      const base = TEMPLATE_CAPABILITIES_MAP[nextTpl] ?? CONTRIBUTOR_CAPABILITIES;
                      setRoleCapsInput({
                        ...base,
                        ...(isOrgAdmin
                          ? {}
                          : {
                              manageTasks: false,
                              assignTasks: false,
                              initiateAiRuns: false,
                              manageSettings: false,
                            }),
                      });
                    }}
                  >
                    <option value="CONTRIBUTOR">Contributor (Assigned Tasks + IDE + Review)</option>
                    <option value="REVIEWER">Code Reviewer (+ Analytics)</option>
                    <option value="VIEWER">Viewer (Summary Read-Only)</option>
                    {isOrgAdmin && <option value="LEAD">Technical Lead (Manage &amp; Assign Tasks)</option>}
                    {isOrgAdmin && <option value="PROJECT_MANAGER">Manager Template</option>}
                    <option value="CUSTOM">Custom Capability Mix</option>
                  </select>
                </label>
              </div>

              <label className="field-group">
                Description (optional)
                <input
                  type="text"
                  className="field-input"
                  maxLength={300}
                  value={roleDescInput}
                  onChange={(e) => setRoleDescInput(e.target.value)}
                  placeholder="Describe this role’s responsibilities on the project."
                />
              </label>

              <div className="form-stack" style={{ gap: ".45rem" }}>
                <span style={{ fontSize: ".88rem", fontWeight: 560 }}>Explicit capabilities</span>
                <div className="capability-grid">
                  {PROJECT_CAPABILITY_DESCRIPTIONS.map((cap) => {
                    const lockedBase = cap.key === "viewProject" || cap.key === "viewTaskSummaries";
                    const restrictedToOrgAdmin = !isOrgAdmin && Boolean(cap.sensitive);
                    return (
                      <label key={cap.key} className="capability-item">
                        <input
                          type="checkbox"
                          checked={Boolean(roleCapsInput[cap.key])}
                          disabled={lockedBase || restrictedToOrgAdmin}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setRoleTemplateInput("CUSTOM");
                            setRoleCapsInput((prev) => ({
                              ...prev,
                              [cap.key]: checked,
                            }));
                          }}
                        />
                        <span>
                          <strong>
                            {cap.label}
                            {cap.sensitive && (
                              <span className="badge badge-warm" style={{ marginLeft: ".35rem" }}>
                                Sensitive
                              </span>
                            )}
                          </strong>
                          <small className="field-hint" style={{ display: "block" }}>
                            {cap.description}
                          </small>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {roleModalError && (
                <StatusBanner variant="error" message={roleModalError} />
              )}

              <div className="inline-actions" style={{ justifyContent: "flex-end", gap: ".6rem" }}>
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  disabled={savingCustomRole}
                  onClick={() => setRoleModalOpen(false)}
                >
                  Cancel
                </Button>
                <Button type="submit" size="compact" disabled={savingCustomRole}>
                  {savingCustomRole
                    ? "Saving…"
                    : editingCustomRole
                      ? "Save Custom Role"
                      : "Create Custom Role"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {deleteRoleTarget && (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget && !busy) setDeleteRoleTarget(null);
          }}
        >
          <div
            className="modal-panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-role-modal-title"
          >
            <h2 id="delete-role-modal-title">Delete custom role "{deleteRoleTarget.name}"?</h2>
            <p className="page-subtitle" style={{ marginTop: ".4rem" }}>
              {deleteRoleTarget.assignedCount} teammate(s) currently hold this role. Choose which
              predefined role they should safely inherit:
            </p>
            <label className="field-group" style={{ marginTop: "1rem" }}>
              Reassign members to
              <select
                className="field-select"
                value={fallbackRoleKey}
                onChange={(e) => setFallbackRoleKey(e.target.value as PredefinedProjectRoleKey)}
              >
                {PREDEFINED_PROJECT_ROLES.filter(
                  (r) => canAssignProjectManager || r.baseRole !== "PROJECT_MANAGER",
                ).map((r) => (
                  <option key={r.key} value={r.key}>
                    {r.label}
                  </option>
                ))}
              </select>
            </label>
            <div className="inline-actions" style={{ justifyContent: "flex-end", marginTop: "1.15rem", gap: ".6rem" }}>
              <Button
                type="button"
                variant="secondary"
                size="compact"
                disabled={busy}
                onClick={() => setDeleteRoleTarget(null)}
              >
                Cancel
              </Button>
              <button
                type="button"
                className="btn-danger-ghost"
                disabled={busy}
                onClick={() => void confirmDeleteCustomRole()}
              >
                Delete &amp; Reassign
              </button>
            </div>
          </div>
        </div>
      )}

      {inspectedMember && (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) setInspectMemberId(null);
          }}
        >
          <div
            className="modal-panel"
            style={{ width: "min(100%, 34rem)", maxHeight: "88vh", overflowY: "auto" }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="inspect-member-caps-title"
          >
            <div className="app-card-header" style={{ marginBottom: ".75rem" }}>
              <div>
                <h2 id="inspect-member-caps-title">
                  {inspectedMember.name || inspectedMember.email} · Permissions
                </h2>
                <p className="field-hint" style={{ marginTop: ".2rem" }}>
                  Role: {inspectedMember.roleLabel || inspectedMember.role}
                  {inspectedMember.orgRole ? ` · Org ${inspectedMember.orgRole}` : ""}
                </p>
              </div>
              <button
                type="button"
                className="icon-btn"
                aria-label="Close permissions dialog"
                onClick={() => setInspectMemberId(null)}
              >
                ×
              </button>
            </div>
            <div className="form-stack" style={{ gap: ".45rem" }}>
              {PROJECT_CAPABILITY_DESCRIPTIONS.map((cap) => {
                const enabled = Boolean(
                  inspectedMember.capabilities?.[cap.key] ||
                    inspectedMember.orgRole === "OWNER" ||
                    inspectedMember.orgRole === "ADMIN",
                );
                return (
                  <div key={cap.key} className="role-cap-inspect-row">
                    <div>
                      <strong style={{ fontSize: ".85rem" }}>{cap.label}</strong>
                      <p className="field-hint" style={{ margin: ".15rem 0 0" }}>
                        {cap.description}
                      </p>
                    </div>
                    <span className={`badge ${enabled ? "badge-accent" : ""}`}>
                      {enabled ? "Allowed" : "Restricted"}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirmState)}
        title={confirmState?.title ?? ""}
        description={confirmState?.description ?? ""}
        confirmLabel={confirmState?.confirmLabel}
        danger={confirmState?.danger}
        busy={busy}
        onConfirm={runConfirmedAction}
        onCancel={() => setConfirmState(null)}
      />
    </>
  );
}
