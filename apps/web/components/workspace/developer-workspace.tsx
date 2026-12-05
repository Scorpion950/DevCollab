import { Columns3, FolderGit2, Layers3, ListTodo, Plus, ShieldCheck, UserRound, UsersRound } from "lucide-react";
import type { OrganizationSummary, ProjectSummaryDto, UserSummary } from "@devcollab/shared";
import { Button } from "@/components/ui/button";
import { PendingLink } from "@/components/ui/pending-link";

export function DeveloperWorkspace({
  user,
  organization,
  projects,
}: {
  user: UserSummary;
  organization: OrganizationSummary;
  projects: ProjectSummaryDto[];
}) {
  const activeProjects = projects.filter((project) => project.status === "ACTIVE");
  const managedProjects = projects.filter((project) => project.canManageProject);

  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">
            <span className="index-mark" /> Developer workspace ·{" "}
            <span className="badge badge-sage">Member</span>
          </p>
          <h1>{organization.name}</h1>
          <p className="page-subtitle">
            {organization.description ||
              "Access your organization’s active engineering projects and assigned workspaces."}
          </p>
        </div>

        <div className="page-actions">
          <Button asChild variant="secondary" size="compact">
            <PendingLink href="/app/tasks">
              <ListTodo size={15} />
              Tasks
            </PendingLink>
          </Button>
          <Button asChild variant="secondary" size="compact">
            <PendingLink href="/app/members">
              <UsersRound size={15} />
              Members
            </PendingLink>
          </Button>
          <Button asChild variant="secondary" size="compact">
            <PendingLink href="/app/organizations/new">
              <Plus size={15} />
              Create Organization
            </PendingLink>
          </Button>
          <Button asChild variant="secondary" size="compact">
            <PendingLink href="/app/profile">
              <UserRound size={15} />
              Profile
            </PendingLink>
          </Button>
          <Button asChild size="compact">
            <PendingLink href="/app/projects">
              <FolderGit2 size={15} />
              Browse Projects
            </PendingLink>
          </Button>
        </div>
      </header>

      <dl className="stat-grid" aria-label="Workspace summary">
        <div className="stat-card">
          <dt>Active projects</dt>
          <dd>{activeProjects.length}</dd>
        </div>
        <div className="stat-card">
          <dt>Projects you manage</dt>
          <dd>{managedProjects.length}</dd>
        </div>
        <div className="stat-card">
          <dt>Organization slug</dt>
          <dd style={{ fontSize: "1.15rem", fontFamily: "var(--mono-font)", color: "var(--foreground)" }}>
            {organization.slug}
          </dd>
        </div>
      </dl>

      <section className="app-card" aria-labelledby="dev-projects-heading">
        <div className="app-card-header">
          <h2 id="dev-projects-heading">Accessible projects</h2>
          <PendingLink href="/app/projects" className="badge">
            All projects ({projects.length})
          </PendingLink>
        </div>

        {activeProjects.length === 0 ? (
          <div className="empty-panel">
            <FolderGit2 size={24} />
            <h3>No active projects yet</h3>
            <p>
              Projects created by your organization’s Owners or Admins will appear here for
              development collaboration.
            </p>
          </div>
        ) : (
          <div className="card-grid">
            {activeProjects.map((project) => (
              <article key={project.id} className="project-card">
                <div className="project-card-top">
                  <span className="project-key">Project key: {project.key}</span>
                  <div className="inline-actions" style={{ gap: ".35rem" }}>
                    {project.currentUserRoleLabel ? (
                      <span
                        className={`badge ${
                          project.currentUserProjectRole === "PROJECT_MANAGER" ? "badge-accent" : "badge-sage"
                        }`}
                      >
                        {project.currentUserRoleLabel}
                      </span>
                    ) : (
                      <>
                        {project.currentUserProjectRole === "PROJECT_MANAGER" && (
                          <span className="badge badge-accent">Project Manager</span>
                        )}
                        {project.currentUserProjectRole === "DEVELOPER" && (
                          <span className="badge badge-sage">Developer</span>
                        )}
                      </>
                    )}
                  </div>
                </div>
                <div>
                  <h3>{project.name}</h3>
                  <p style={{ marginTop: ".35rem" }}>
                    {project.description || "No project description added yet."}
                  </p>
                </div>
                <div className="project-card-foot">
                  <div className="inline-actions" style={{ gap: ".45rem" }}>
                    <Button asChild variant="secondary" size="compact">
                      <PendingLink href={`/app/projects/${project.id}`}>Overview</PendingLink>
                    </Button>
                    <Button asChild variant="secondary" size="compact">
                      <PendingLink href={`/app/projects/${project.id}/tasks`}>
                        <Columns3 size={14} /> Board
                      </PendingLink>
                    </Button>
                  </div>
                  {project.canManageProject && (
                    <Button asChild size="compact">
                      <PendingLink href={`/app/projects/${project.id}/manage`}>
                        <ShieldCheck size={14} /> Management
                      </PendingLink>
                    </Button>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="app-card" aria-labelledby="dev-account-heading">
        <div className="app-card-header">
          <h2 id="dev-account-heading">Workspace readiness</h2>
          <span className="badge">Signed in as {user.name || user.email}</span>
        </div>
        <p className="field-hint">
          <Layers3 size={14} style={{ display: "inline", verticalAlign: "text-bottom", marginRight: ".35rem" }} />
          Repositories, development tasks, browser IDE, and code review workflows will connect
          directly to these projects in upcoming milestones.
        </p>
      </section>
    </>
  );
}
