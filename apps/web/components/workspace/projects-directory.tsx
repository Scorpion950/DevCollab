"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  CheckCircle2,
  CircleAlert,
  Columns3,
  FolderGit2,
  FolderPlus,
  GitBranch,
  PlugZap,
  Search,
  ShieldCheck,
  UserPlus,
  X,
} from "lucide-react";
import type {
  GitHubAvailableRepoDto,
  OrganizationMemberDto,
  OrganizationRole,
  PredefinedProjectRoleKey,
  ProjectDetailDto,
  ProjectRepositoryOverviewDto,
  ProjectSummaryDto,
} from "@devcollab/shared";
import { PREDEFINED_PROJECT_ROLES } from "@/lib/project-roles";
import { Button } from "@/components/ui/button";
import { PendingLink } from "@/components/ui/pending-link";

function suggestKey(name: string): string {
  const words = name
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return "";
  if (words.length === 1) return words[0]!.slice(0, 4);
  return words
    .slice(0, 4)
    .map((w) => w[0])
    .join("");
}

export function ProjectsDirectory({
  orgName,
  orgRole,
  projects,
  orgMembers,
  currentUserId,
  initialOpenCreate = false,
}: {
  orgId?: string;
  orgName: string;
  orgRole: OrganizationRole;
  projects: ProjectSummaryDto[];
  orgMembers: OrganizationMemberDto[];
  currentUserId: string;
  initialOpenCreate?: boolean;
}) {
  const router = useRouter();
  const canCreate = orgRole === "OWNER" || orgRole === "ADMIN";
  const [showCreate, setShowCreate] = useState(canCreate && initialOpenCreate);
  const [wizardStep, setWizardStep] = useState<1 | 2 | 3>(1);
  const [createdProject, setCreatedProject] = useState<ProjectDetailDto | null>(null);

  const [statusFilter, setStatusFilter] = useState<"ALL" | "ACTIVE" | "ARCHIVED">("ACTIVE");
  const [query, setQuery] = useState("");

  // Step 1 form state
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [keyEdited, setKeyEdited] = useState(false);
  const [status, setStatus] = useState<"ACTIVE" | "ARCHIVED">("ACTIVE");
  const [projectManagerId, setProjectManagerId] = useState(currentUserId);
  const [description, setDescription] = useState("");
  const [creating, setCreating] = useState(false);
  const [wizardError, setWizardError] = useState<string | null>(null);
  const [wizardNotice, setWizardNotice] = useState<string | null>(null);

  // Step 2 repository setup state
  const [repoOverview, setRepoOverview] = useState<ProjectRepositoryOverviewDto | null>(null);
  const [selectedInstallId, setSelectedInstallId] = useState("");
  const [availableRepos, setAvailableRepos] = useState<GitHubAvailableRepoDto[]>([]);
  const [selectedRepoId, setSelectedRepoId] = useState("");
  const [loadingRepoStep, setLoadingRepoStep] = useState(false);
  const [connectingRepo, setConnectingRepo] = useState(false);

  // Step 3 quick teammate role assignment state
  const [teamUserId, setTeamUserId] = useState(
    orgMembers.find((m) => m.userId !== currentUserId)?.userId ?? orgMembers[0]?.userId ?? "",
  );
  const [teamRoleKey, setTeamRoleKey] = useState<PredefinedProjectRoleKey>("SOFTWARE_DEVELOPER");
  const [assigningRole, setAssigningRole] = useState(false);
  const [assignedMembers, setAssignedMembers] = useState<
    Array<{ userId: string; label: string; roleLabel: string }>
  >([]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return projects.filter((project) => {
      if (statusFilter !== "ALL" && project.status !== statusFilter) return false;
      if (!q) return true;
      return (
        project.name.toLowerCase().includes(q) ||
        project.key.toLowerCase().includes(q) ||
        (project.description ?? "").toLowerCase().includes(q)
      );
    });
  }, [projects, query, statusFilter]);

  async function loadRepositoryOptions(projectId: string) {
    setLoadingRepoStep(true);
    try {
      const res = await fetch(
        `/api/workspace/projects/${encodeURIComponent(projectId)}/github/repository`,
        { cache: "no-store" },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) return;
      const ov = data as ProjectRepositoryOverviewDto;
      setRepoOverview(ov);
      const firstInstall = ov.installations[0]?.githubInstallationId ?? "";
      setSelectedInstallId(firstInstall);
      if (firstInstall && ov.githubApp.configured) {
        await loadReposForInstallation(projectId, firstInstall);
      }
    } finally {
      setLoadingRepoStep(false);
    }
  }

  async function loadReposForInstallation(projectId: string, installationId: string) {
    if (!installationId) {
      setAvailableRepos([]);
      setSelectedRepoId("");
      return;
    }
    setLoadingRepoStep(true);
    try {
      const res = await fetch(
        `/api/workspace/projects/${encodeURIComponent(projectId)}/github/installations/${encodeURIComponent(installationId)}/repositories`,
        { cache: "no-store" },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setWizardError(json?.message ?? "Could not fetch installation repositories.");
        return;
      }
      const list = Array.isArray(json) ? (json as GitHubAvailableRepoDto[]) : [];
      setAvailableRepos(list);
      setSelectedRepoId(list[0]?.githubRepoId ?? "");
    } finally {
      setLoadingRepoStep(false);
    }
  }

  async function submitCreateProject(goToSetupWizard: boolean) {
    if (creating || createdProject) return;
    setCreating(true);
    setWizardError(null);
    setWizardNotice(null);
    try {
      const res = await fetch("/api/workspace/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          key,
          description,
          status,
          ...(projectManagerId ? { projectManagerId } : {}),
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setWizardError(body?.message ?? "Failed to create project.");
        return;
      }
      const created = body as ProjectDetailDto;
      window.dispatchEvent(new Event("devcollab:permissions-sync"));
      if (!goToSetupWizard) {
        router.push(`/app/projects/${created.id}`);
        router.refresh();
        return;
      }
      setCreatedProject(created);
      setWizardStep(2);
      setWizardNotice(`Project ${created.name} (${created.key}) created cleanly. Optional setup steps remain safe to skip or cancel anytime.`);
      router.refresh();
      await loadRepositoryOptions(created.id);
    } catch {
      setWizardError("Network error while creating project.");
    } finally {
      setCreating(false);
    }
  }

  async function startGitHubAppInstall() {
    if (!createdProject) return;
    setConnectingRepo(true);
    setWizardError(null);
    try {
      const res = await fetch(
        `/api/workspace/projects/${encodeURIComponent(createdProject.id)}/github/install/start`,
        { method: "POST" },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.installUrl) {
        setWizardError(data?.message ?? "Could not initiate GitHub App installation.");
        return;
      }
      window.location.assign(data.installUrl);
    } finally {
      setConnectingRepo(false);
    }
  }

  async function connectSelectedRepo() {
    if (!createdProject || !selectedInstallId || !selectedRepoId) return;
    setConnectingRepo(true);
    setWizardError(null);
    try {
      const res = await fetch(
        `/api/workspace/projects/${encodeURIComponent(createdProject.id)}/github/connect`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            githubInstallationId: selectedInstallId,
            githubRepoId: selectedRepoId,
          }),
        },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setWizardError(data?.message ?? "Could not connect selected repository.");
        return;
      }
      setWizardNotice("GitHub repository connected! Assign optional team roles below or open the project.");
      setWizardStep(3);
      await loadRepositoryOptions(createdProject.id);
    } finally {
      setConnectingRepo(false);
    }
  }

  async function assignInitialRole() {
    if (!createdProject || !teamUserId) return;
    setAssigningRole(true);
    setWizardError(null);
    try {
      const res = await fetch(
        `/api/workspace/projects/${encodeURIComponent(createdProject.id)}/roles`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ userId: teamUserId, roleKey: teamRoleKey }),
        },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setWizardError(data?.message ?? "Could not assign project role.");
        return;
      }
      const member = orgMembers.find((m) => m.userId === teamUserId);
      const roleMeta = PREDEFINED_PROJECT_ROLES.find((r) => r.key === teamRoleKey);
      if (member && roleMeta) {
        setAssignedMembers((prev) => [
          ...prev.filter((item) => item.userId !== member.userId),
          { userId: member.userId, label: member.name || member.email, roleLabel: roleMeta.label },
        ]);
      }
    } finally {
      setAssigningRole(false);
    }
  }

  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">
            <span className="index-mark" /> {orgName} · Projects
          </p>
          <h1>Projects</h1>
          <p className="page-subtitle">
            Browse projects in {orgName}. Authorized owners, admins, and assigned project managers
            can open project management dashboards.
          </p>
        </div>

        {canCreate && (
          <div className="page-actions">
            <Button
              type="button"
              size="compact"
              onClick={() => {
                setShowCreate((prev) => !prev);
                setWizardError(null);
              }}
            >
              {showCreate ? <X size={15} /> : <FolderPlus size={15} />}
              {showCreate ? "Close setup" : "New Project"}
            </Button>
          </div>
        )}
      </header>

      {canCreate && showCreate && (
        <section className="app-card" aria-labelledby="create-project-heading">
          <div className="app-card-header">
            <div>
              <h2 id="create-project-heading">Create a project</h2>
              <p className="field-hint">
                Step {wizardStep} of 3 ·{" "}
                {wizardStep === 1
                  ? "Project details"
                  : wizardStep === 2
                    ? "Connect GitHub repository (optional)"
                    : "Assign initial team roles (optional)"}
              </p>
            </div>
            <div className="inline-actions" style={{ gap: ".35rem" }}>
              <span className={`badge ${wizardStep === 1 ? "badge-accent" : "badge-sage"}`}>1. Details</span>
              <span className={`badge ${wizardStep === 2 ? "badge-accent" : wizardStep > 2 ? "badge-sage" : ""}`}>2. Repository</span>
              <span className={`badge ${wizardStep === 3 ? "badge-accent" : ""}`}>3. Team</span>
            </div>
          </div>

          {wizardNotice && (
            <p className="banner banner-success" role="status" style={{ marginBottom: "1rem" }}>
              <span className="inline-actions">
                <CheckCircle2 size={16} />
                {wizardNotice}
              </span>
            </p>
          )}

          {wizardError && (
            <p className="banner banner-error" role="alert" style={{ marginBottom: "1rem" }}>
              <span className="inline-actions">
                <CircleAlert size={16} />
                {wizardError}
              </span>
            </p>
          )}

          {wizardStep === 1 && (
            <form
              className="form-stack"
              onSubmit={(e) => {
                e.preventDefault();
                void submitCreateProject(true);
              }}
              aria-busy={creating}
            >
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
                    value={name}
                    onChange={(e) => {
                      const next = e.target.value;
                      setName(next);
                      if (!keyEdited) setKey(suggestKey(next));
                    }}
                    placeholder="Atlas API"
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
                    pattern="[A-Za-z][A-Za-z0-9]{1,9}"
                    value={key}
                    onChange={(e) => {
                      setKeyEdited(true);
                      setKey(e.target.value.toUpperCase());
                    }}
                    placeholder="ATL"
                  />
                  <span className="field-hint">2–10 uppercase letters or digits (e.g. ATL).</span>
                </label>
              </div>

              <div className="field-grid">
                <label className="field-group">
                  Initial status
                  <select
                    name="status"
                    className="field-select"
                    value={status}
                    onChange={(e) => setStatus(e.target.value as "ACTIVE" | "ARCHIVED")}
                  >
                    <option value="ACTIVE">Active</option>
                    <option value="ARCHIVED">Archived</option>
                  </select>
                </label>

                <label className="field-group">
                  Project manager
                  <select
                    name="projectManagerId"
                    className="field-select"
                    value={projectManagerId}
                    onChange={(e) => setProjectManagerId(e.target.value)}
                  >
                    {orgMembers.map((member) => (
                      <option key={member.userId} value={member.userId}>
                        {member.name || member.email} ({member.role.toLowerCase()})
                      </option>
                    ))}
                  </select>
                  <span className="field-hint">
                    Defaults to you and can be updated anytime in project management.
                  </span>
                </label>
              </div>

              <label className="field-group">
                Description (optional)
                <textarea
                  name="description"
                  className="field-textarea"
                  maxLength={1000}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Backend API development and engineering collaboration."
                />
              </label>

              <div className="inline-actions" style={{ gap: ".65rem", flexWrap: "wrap" }}>
                <Button type="submit" disabled={creating}>
                  {creating ? "Creating project…" : "Create & Continue Setup"}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={creating || !name.trim() || !key.trim()}
                  onClick={() => void submitCreateProject(false)}
                >
                  Create & Open Immediately
                </Button>
              </div>
            </form>
          )}

          {wizardStep === 2 && createdProject && (
            <div className="form-stack">
              <div className="banner banner-neutral" style={{ fontSize: ".86rem" }}>
                <GitBranch size={16} />
                <div>
                  Connect a GitHub App repository for <strong>{createdProject.name}</strong> now, or
                  skip and connect later under <em>Project → Repository</em>. Your project is already
                  saved even if you cancel external authorization.
                </div>
              </div>

              {loadingRepoStep ? (
                <p className="field-hint">Loading GitHub App installation options…</p>
              ) : repoOverview?.repository ? (
                <p className="banner banner-success">
                  Connected to <strong>{repoOverview.repository.fullName}</strong>.
                </p>
              ) : (
                <>
                  {repoOverview && !repoOverview.githubApp.configured && (
                    <p className="banner banner-neutral">
                      GitHub App credentials are not configured on this server yet (missing{" "}
                      {repoOverview.githubApp.missingFields.join(", ")}). You can continue without a
                      repository now.
                    </p>
                  )}

                  {repoOverview && repoOverview.installations.length > 0 && (
                    <div className="field-grid">
                      <label className="field-group">
                        Existing GitHub App installation
                        <select
                          className="field-select"
                          value={selectedInstallId}
                          onChange={(e) => {
                            const nextId = e.target.value;
                            setSelectedInstallId(nextId);
                            void loadReposForInstallation(createdProject.id, nextId);
                          }}
                        >
                          {repoOverview.installations.map((inst) => (
                            <option key={inst.id} value={inst.githubInstallationId}>
                              {inst.accountLogin} ({inst.accountType})
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="field-group">
                        Repository
                        <select
                          className="field-select"
                          value={selectedRepoId}
                          onChange={(e) => setSelectedRepoId(e.target.value)}
                          disabled={availableRepos.length === 0}
                        >
                          {availableRepos.length === 0 ? (
                            <option value="">No accessible repositories found</option>
                          ) : (
                            availableRepos.map((repo) => (
                              <option key={repo.githubRepoId} value={repo.githubRepoId}>
                                {repo.fullName} ({repo.isPrivate ? "Private" : "Public"})
                              </option>
                            ))
                          )}
                        </select>
                      </label>
                    </div>
                  )}

                  <div className="inline-actions" style={{ gap: ".65rem", flexWrap: "wrap" }}>
                    {repoOverview && repoOverview.installations.length > 0 && selectedRepoId && (
                      <Button
                        type="button"
                        disabled={connectingRepo}
                        onClick={() => void connectSelectedRepo()}
                      >
                        <PlugZap size={15} />
                        {connectingRepo ? "Connecting…" : "Connect Selected Repository"}
                      </Button>
                    )}

                    {repoOverview?.githubApp.configured && (
                      <Button
                        type="button"
                        variant={repoOverview.installations.length > 0 ? "secondary" : "primary"}
                        disabled={connectingRepo}
                        onClick={() => void startGitHubAppInstall()}
                      >
                        <FolderGit2 size={15} />
                        {connectingRepo ? "Redirecting to GitHub…" : "Connect GitHub App"}
                      </Button>
                    )}

                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => setWizardStep(3)}
                    >
                      Continue without repository
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => router.push(`/app/projects/${createdProject.id}`)}
                    >
                      Connect later &amp; open project
                    </Button>
                  </div>
                </>
              )}
            </div>
          )}

          {wizardStep === 3 && createdProject && (
            <div className="form-stack">
              <div className="field-grid">
                <label className="field-group">
                  Teammate
                  <select
                    className="field-select"
                    value={teamUserId}
                    onChange={(e) => setTeamUserId(e.target.value)}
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
                    value={teamRoleKey}
                    onChange={(e) => setTeamRoleKey(e.target.value as PredefinedProjectRoleKey)}
                  >
                    {PREDEFINED_PROJECT_ROLES.map((role) => (
                      <option key={role.key} value={role.key}>
                        {role.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="inline-actions" style={{ gap: ".6rem", flexWrap: "wrap" }}>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={assigningRole || !teamUserId}
                  onClick={() => void assignInitialRole()}
                >
                  <UserPlus size={14} /> {assigningRole ? "Assigning…" : "Assign role"}
                </Button>
                <Button
                  type="button"
                  onClick={() => router.push(`/app/projects/${createdProject.id}/tasks`)}
                >
                  Open Project Tasks
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => router.push(`/app/projects/${createdProject.id}`)}
                >
                  Open Overview
                </Button>
              </div>

              {assignedMembers.length > 0 && (
                <div className="inline-actions" style={{ gap: ".45rem", flexWrap: "wrap" }}>
                  {assignedMembers.map((m) => (
                    <span key={m.userId} className="badge badge-sage">
                      {m.label} · {m.roleLabel}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      <section className="form-stack" aria-label="Filter projects">
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: ".75rem",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <div className="inline-actions" role="group" aria-label="Status filter">
            {(["ACTIVE", "ARCHIVED", "ALL"] as const).map((st) => (
              <Button
                key={st}
                type="button"
                size="compact"
                variant={statusFilter === st ? "primary" : "secondary"}
                onClick={() => setStatusFilter(st)}
              >
                {st === "ALL" ? "All" : st === "ACTIVE" ? "Active" : "Archived"}
              </Button>
            ))}
          </div>

          <label style={{ position: "relative", minWidth: "min(100%, 18rem)" }}>
            <span className="sr-only">Search projects</span>
            <Search
              size={15}
              style={{
                position: "absolute",
                left: ".8rem",
                top: "50%",
                transform: "translateY(-50%)",
                color: "var(--muted-foreground)",
                pointerEvents: "none",
              }}
            />
            <input
              type="search"
              className="field-input"
              style={{ paddingLeft: "2.2rem", minHeight: "2.45rem" }}
              placeholder="Search by name or key…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        </div>

        {filtered.length === 0 ? (
          <div className="empty-panel">
            <FolderGit2 size={26} />
            <h2>
              {projects.length === 0
                ? "No projects in this organization yet"
                : "No projects match your filter"}
            </h2>
            <p>
              {projects.length === 0
                ? canCreate
                  ? "Create your first project to organize team permissions and upcoming workflows."
                  : "Projects created by your organization’s Owners or Admins will appear here."
                : "Try switching between Active, Archived, and All, or clearing your search query."}
            </p>
            {projects.length === 0 && canCreate && !showCreate && (
              <Button type="button" size="compact" onClick={() => setShowCreate(true)}>
                <FolderPlus size={15} /> Create project
              </Button>
            )}
          </div>
        ) : (
          <div className="card-grid">
            {filtered.map((project) => (
              <article key={project.id} className="project-card">
                <div className="project-card-top">
                  <span className="project-key">{project.key}</span>
                  <div className="inline-actions" style={{ gap: ".35rem" }}>
                    {project.currentUserRoleLabel && (
                      <span className="badge">{project.currentUserRoleLabel}</span>
                    )}
                    <span
                      className={`badge ${
                        project.status === "ACTIVE" ? "badge-accent" : "badge-warm"
                      }`}
                    >
                      {project.status}
                    </span>
                  </div>
                </div>

                <div>
                  <h3>
                    <PendingLink href={`/app/projects/${project.id}`}>{project.name}</PendingLink>
                  </h3>
                  <p style={{ marginTop: ".35rem" }}>
                    {project.description || "No description provided."}
                  </p>
                </div>

                <p className="field-hint">
                  {project.projectManagers.length > 0
                    ? `Project manager: ${project.projectManagers
                        .map((pm) => pm.name || pm.email)
                        .join(", ")}`
                    : "Project manager: Organization admins"}
                </p>

                <div className="project-card-foot">
                  <div className="inline-actions" style={{ gap: ".45rem" }}>
                    <Button asChild variant="secondary" size="compact">
                      <PendingLink href={`/app/projects/${project.id}`}>Overview</PendingLink>
                    </Button>
                    <Button asChild variant="secondary" size="compact">
                      <PendingLink href={`/app/projects/${project.id}/tasks`}>
                        <Columns3 size={14} /> Tasks
                      </PendingLink>
                    </Button>
                  </div>
                  {project.canManageProject && (
                    <Button asChild size="compact">
                      <PendingLink href={`/app/projects/${project.id}/manage`}>
                        <ShieldCheck size={14} /> Manage
                      </PendingLink>
                    </Button>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
