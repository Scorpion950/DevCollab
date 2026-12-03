"use client";

import { useState } from "react";
import {
  Archive,
  BarChart3,
  CheckCircle2,
  CircleAlert,
  FolderGit2,
  Hand,
  ListTodo,
  Lock,
  Search,
  UsersRound,
} from "lucide-react";
import type { MyTasksResponseDto, TaskPriority, TaskStatus } from "@devcollab/shared";
import { Button } from "@/components/ui/button";
import { PendingLink } from "@/components/ui/pending-link";
import { PersonalInsightsView } from "./analytics/personal-insights-view";
import { DueDateChip, TaskPriorityBadge, TaskStatusBadge, UserAvatar } from "./task-badges";

export type SharedTaskTabMode =
  | "all"
  | "assigned"
  | "unassigned"
  | "team"
  | "completed"
  | "archived";
type ScopeMode = "org" | "all";
type ViewMode = "tasks" | "insights";

export function MyTasksPanel({
  orgName,
  initialData,
  initialView = "tasks",
  initialTaskTab = "all",
}: {
  orgName: string | null;
  initialData: MyTasksResponseDto;
  initialView?: ViewMode;
  initialTaskTab?: SharedTaskTabMode;
}) {
  const [view, setView] = useState<ViewMode>(initialView);
  const [data, setData] = useState<MyTasksResponseDto>(initialData);
  const [taskTab, setTaskTab] = useState<SharedTaskTabMode>(initialTaskTab);
  const [scope, setScope] = useState<ScopeMode>(orgName ? "org" : "all");
  const [projectId, setProjectId] = useState<string>("ALL");
  const [status, setStatus] = useState<TaskStatus | "ALL">("ALL");
  const [priority, setPriority] = useState<TaskPriority | "ALL">("ALL");
  const [assigneeId, setAssigneeId] = useState<string>("ALL");
  const [due, setDue] = useState<"all" | "dueSoon" | "overdue">("all");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<"dueDate" | "priority" | "updatedAt" | "identifier">("dueDate");
  const [loading, setLoading] = useState(false);
  const [claimingTaskId, setClaimingTaskId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function fetchTasks(overrides?: Partial<{
    scope: ScopeMode;
    taskTab: SharedTaskTabMode;
    projectId: string;
    status: TaskStatus | "ALL";
    priority: TaskPriority | "ALL";
    assigneeId: string;
    due: "all" | "dueSoon" | "overdue";
    search: string;
    sort: "dueDate" | "priority" | "updatedAt" | "identifier";
  }>) {
    const nextScope = overrides?.scope ?? scope;
    const nextTab = overrides?.taskTab ?? taskTab;
    const nextProject = overrides?.projectId ?? projectId;
    const nextStatus = overrides?.status ?? status;
    const nextPriority = overrides?.priority ?? priority;
    const nextAssignee = overrides?.assigneeId ?? assigneeId;
    const nextDue = overrides?.due ?? due;
    const nextSearch = overrides?.search ?? search;
    const nextSort = overrides?.sort ?? sort;

    setScope(nextScope);
    setTaskTab(nextTab);
    setProjectId(nextProject);
    setStatus(nextStatus);
    setPriority(nextPriority);
    setAssigneeId(nextAssignee);
    setDue(nextDue);
    setSearch(nextSearch);
    setSort(nextSort);
    setLoading(true);
    setError(null);

    try {
      const qs = new URLSearchParams({
        scope: nextScope,
        view: nextTab,
        sort: nextSort,
      });
      if (nextProject !== "ALL") qs.set("projectId", nextProject);
      if (nextStatus !== "ALL") qs.set("status", nextStatus);
      if (nextPriority !== "ALL") qs.set("priority", nextPriority);
      if (nextAssignee !== "ALL") qs.set("assigneeId", nextAssignee);
      if (nextDue !== "all") qs.set("due", nextDue);
      if (nextSearch.trim()) qs.set("search", nextSearch.trim());

      const res = await fetch(`/api/workspace/tasks?${qs.toString()}`, { cache: "no-store" });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError(body?.message ?? "Failed to load shared tasks.");
        return;
      }
      setData(body as MyTasksResponseDto);
    } catch {
      setError("Could not reach the server. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  async function handleClaim(taskProjectId: string, targetTaskId: string, identifier: string) {
    setClaimingTaskId(targetTaskId);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/workspace/projects/${encodeURIComponent(taskProjectId)}/tasks/${encodeURIComponent(targetTaskId)}/claim`,
        { method: "POST" },
      );
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError(body?.message ?? "Unable to claim this task.");
        return;
      }
      setNotice(`Claimed ${identifier}. You can now open its full details.`);
      await fetchTasks();
    } catch {
      setError("Network error while claiming task.");
    } finally {
      setClaimingTaskId(null);
    }
  }

  const tabs: Array<{ key: SharedTaskTabMode; label: string; count: number }> = [
    { key: "all", label: "All Tasks", count: data.counts.all },
    { key: "assigned", label: "Assigned to Me", count: data.counts.active },
    { key: "unassigned", label: "Unassigned", count: data.counts.unassigned ?? 0 },
    { key: "team", label: "Team Tasks", count: data.counts.team ?? 0 },
    { key: "completed", label: "Completed", count: data.counts.completed },
    { key: "archived", label: "Archived", count: data.counts.archived ?? 0 },
  ];

  const projectsList = data.availableProjects ?? [];
  const assigneesList = data.assignees ?? [];
  const hasFiltersApplied =
    projectId !== "ALL" ||
    status !== "ALL" ||
    priority !== "ALL" ||
    assigneeId !== "ALL" ||
    due !== "all" ||
    Boolean(search.trim());

  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">
            <span className="index-mark" /> Shared task directory
          </p>
          <h1>Tasks</h1>
          <p className="page-subtitle">
            Discover all active, unassigned, and teammate task summaries across projects you belong
            to. Full task details remain protected by role and assignment rules.
          </p>
          <div className="inline-actions" role="tablist" aria-label="Tasks view mode" style={{ marginTop: ".75rem" }}>
            <Button
              type="button"
              size="compact"
              variant={view === "tasks" ? "primary" : "secondary"}
              onClick={() => setView("tasks")}
            >
              <ListTodo size={14} /> Shared Tasks
            </Button>
            <Button
              type="button"
              size="compact"
              variant={view === "insights" ? "primary" : "secondary"}
              onClick={() => setView("insights")}
            >
              <BarChart3 size={14} /> Personal Insights
            </Button>
          </div>
        </div>

        {orgName && (
          <div className="inline-actions" role="group" aria-label="Organization scope">
            <Button
              type="button"
              size="compact"
              variant={scope === "org" ? "primary" : "secondary"}
              disabled={loading}
              onClick={() => fetchTasks({ scope: "org", projectId: "ALL" })}
            >
              {orgName}
            </Button>
            <Button
              type="button"
              size="compact"
              variant={scope === "all" ? "primary" : "secondary"}
              disabled={loading}
              onClick={() => fetchTasks({ scope: "all", projectId: "ALL" })}
            >
              All organizations
            </Button>
          </div>
        )}
      </header>

      {view === "insights" ? (
        <PersonalInsightsView />
      ) : (
        <>
          <div className="inline-actions" role="tablist" aria-label="Task category views" style={{ flexWrap: "wrap" }}>
            {tabs.map((tab) => (
              <Button
                key={tab.key}
                type="button"
                size="compact"
                variant={taskTab === tab.key ? "primary" : "secondary"}
                disabled={loading}
                onClick={() => fetchTasks({ taskTab: tab.key })}
              >
                {tab.key === "archived" && <Archive size={13} />}
                {tab.key === "team" && <UsersRound size={13} />}
                {tab.label}{" "}
                {tab.key !== "archived" || tab.count > 0 ? (
                  <span className="tab-count">{tab.count}</span>
                ) : null}
              </Button>
            ))}
          </div>

          <section className="app-card" aria-label="Filter shared tasks">
            <div className="shared-tasks-filter-grid">
              <label className="field-group">
                Search
                <div className="search-input-wrap">
                  <Search size={14} className="search-input-icon" />
                  <input
                    type="search"
                    className="field-input search-input-padded"
                    placeholder="Key, title, project…"
                    value={search}
                    onChange={(e) => {
                      const next = e.target.value;
                      setSearch(next);
                      void fetchTasks({ search: next });
                    }}
                  />
                </div>
              </label>

              <label className="field-group">
                Project
                <select
                  className="field-select"
                  value={projectId}
                  onChange={(e) => void fetchTasks({ projectId: e.target.value })}
                >
                  <option value="ALL">All projects</option>
                  {projectsList.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.key} · {p.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field-group">
                Status
                <select
                  className="field-select"
                  value={status}
                  onChange={(e) => void fetchTasks({ status: e.target.value as TaskStatus | "ALL" })}
                >
                  <option value="ALL">All statuses</option>
                  <option value="BACKLOG">Backlog</option>
                  <option value="TODO">Todo</option>
                  <option value="IN_PROGRESS">In Progress</option>
                  <option value="IN_REVIEW">In Review</option>
                  <option value="DONE">Done</option>
                </select>
              </label>

              <label className="field-group">
                Priority
                <select
                  className="field-select"
                  value={priority}
                  onChange={(e) => void fetchTasks({ priority: e.target.value as TaskPriority | "ALL" })}
                >
                  <option value="ALL">All priorities</option>
                  <option value="URGENT">Urgent</option>
                  <option value="HIGH">High</option>
                  <option value="MEDIUM">Medium</option>
                  <option value="LOW">Low</option>
                </select>
              </label>

              <label className="field-group">
                Assignee
                <select
                  className="field-select"
                  value={assigneeId}
                  onChange={(e) => void fetchTasks({ assigneeId: e.target.value })}
                >
                  <option value="ALL">Anyone</option>
                  <option value="UNASSIGNED">Unassigned only</option>
                  {assigneesList.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name || a.email}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field-group">
                Due window
                <select
                  className="field-select"
                  value={due}
                  onChange={(e) => void fetchTasks({ due: e.target.value as "all" | "dueSoon" | "overdue" })}
                >
                  <option value="all">Any due date</option>
                  <option value="dueSoon">Due within 7 days</option>
                  <option value="overdue">Overdue only</option>
                </select>
              </label>

              <label className="field-group">
                Sort
                <select
                  className="field-select"
                  value={sort}
                  onChange={(e) =>
                    void fetchTasks({
                      sort: e.target.value as "dueDate" | "priority" | "updatedAt" | "identifier",
                    })
                  }
                >
                  <option value="dueDate">Due date</option>
                  <option value="priority">Priority</option>
                  <option value="updatedAt">Recently updated</option>
                  <option value="identifier">Identifier</option>
                </select>
              </label>
            </div>

            {hasFiltersApplied && (
              <div className="inline-actions" style={{ marginTop: ".75rem" }}>
                <Button
                  type="button"
                  size="compact"
                  variant="secondary"
                  onClick={() =>
                    void fetchTasks({
                      projectId: "ALL",
                      status: "ALL",
                      priority: "ALL",
                      assigneeId: "ALL",
                      due: "all",
                      search: "",
                    })
                  }
                >
                  Reset filters
                </Button>
              </div>
            )}
          </section>

          {notice && (
            <p className="banner banner-success" role="status">
              <span className="inline-actions">
                <CheckCircle2 size={16} />
                {notice}
              </span>
            </p>
          )}

          {error && (
            <p className="banner banner-error" role="alert">
              <span className="inline-actions">
                <CircleAlert size={16} />
                {error}
              </span>
            </p>
          )}

          {data.items.length === 0 ? (
            <section className="empty-panel">
              {taskTab === "completed" ? <CheckCircle2 size={26} /> : <ListTodo size={26} />}
              <h2>No matching tasks in this view</h2>
              <p>
                {taskTab === "unassigned"
                  ? "No unassigned tasks exist across your accessible projects right now."
                  : taskTab === "archived"
                    ? "No archived tasks are visible (archived tasks require Project Manager or Owner access)."
                    : "Adjust filters above or open a project Tasks board to create or review work."}
              </p>
              <Button asChild size="compact" variant="secondary">
                <PendingLink href="/app/projects">
                  <FolderGit2 size={14} /> Browse projects
                </PendingLink>
              </Button>
            </section>
          ) : (
            <section className="app-card" aria-busy={loading}>
              <div className="data-table-wrap task-table-desktop">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Task</th>
                      <th>Project</th>
                      <th>Assignee</th>
                      <th>Status</th>
                      <th>Priority</th>
                      <th>Due date</th>
                      <th style={{ textAlign: "right" }}>Access</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((task) => {
                      const canOpen = task.canOpenDetail !== false;
                      return (
                        <tr key={task.id}>
                          <td>
                            {canOpen ? (
                              <PendingLink
                                href={`/app/projects/${task.projectId}/tasks/${task.id}`}
                                className="task-link-row"
                              >
                                <span className="project-key">{task.identifier}</span>
                                <strong>{task.title}</strong>
                              </PendingLink>
                            ) : (
                              <div
                                className="task-link-row"
                                title={task.accessReason ?? "Restricted task summary"}
                              >
                                <span className="project-key">{task.identifier}</span>
                                <strong>{task.title}</strong>
                              </div>
                            )}
                          </td>
                          <td>
                            <PendingLink href={`/app/projects/${task.projectId}/tasks`} className="field-hint">
                              {task.projectName}
                              {scope === "all" ? ` · ${task.organizationName}` : ""}
                            </PendingLink>
                          </td>
                          <td>
                            {task.assignee ? (
                              <div className="inline-actions" style={{ gap: ".4rem" }}>
                                <UserAvatar user={task.assignee} size="sm" />
                                <span style={{ fontSize: ".83rem" }}>
                                  {task.assignee.name || task.assignee.email}
                                </span>
                              </div>
                            ) : (
                              <span className="badge badge-warm">Unassigned</span>
                            )}
                          </td>
                          <td>
                            <TaskStatusBadge status={task.status} />
                          </td>
                          <td>
                            <TaskPriorityBadge priority={task.priority} />
                          </td>
                          <td style={{ whiteSpace: "nowrap" }}>
                            {task.dueDate ? (
                              <DueDateChip dueDate={task.dueDate} status={task.status} />
                            ) : (
                              <span className="field-hint">—</span>
                            )}
                          </td>
                          <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                            {canOpen ? (
                              <Button asChild size="compact" variant="secondary">
                                <PendingLink href={`/app/projects/${task.projectId}/tasks/${task.id}`}>
                                  Open
                                </PendingLink>
                              </Button>
                            ) : task.canClaimTask ? (
                              <Button
                                type="button"
                                size="compact"
                                variant="secondary"
                                disabled={claimingTaskId === task.id}
                                onClick={() => handleClaim(task.projectId, task.id, task.identifier)}
                              >
                                <Hand size={13} />
                                {claimingTaskId === task.id ? "Claiming…" : "Claim"}
                              </Button>
                            ) : (
                              <span
                                className="badge"
                                title={task.accessReason ?? "Restricted to assignee or project managers"}
                              >
                                <Lock size={12} /> Summary only
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="task-cards-mobile">
                {data.items.map((task) => {
                  const canOpen = task.canOpenDetail !== false;
                  return (
                    <article key={task.id} className="task-mobile-card">
                      <div className="inline-actions" style={{ justifyContent: "space-between" }}>
                        <span className="project-key">{task.identifier}</span>
                        <TaskPriorityBadge priority={task.priority} />
                      </div>
                      {canOpen ? (
                        <PendingLink href={`/app/projects/${task.projectId}/tasks/${task.id}`}>
                          <strong>{task.title}</strong>
                        </PendingLink>
                      ) : (
                        <strong>{task.title}</strong>
                      )}
                      <div className="inline-actions" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
                        <span className="field-hint">{task.projectName}</span>
                        <TaskStatusBadge status={task.status} />
                      </div>
                      <div className="inline-actions" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
                        {task.assignee ? (
                          <span className="field-hint">
                            Assignee: {task.assignee.name || task.assignee.email}
                          </span>
                        ) : (
                          <span className="badge badge-warm">Unassigned</span>
                        )}
                        <DueDateChip dueDate={task.dueDate} status={task.status} />
                      </div>
                      {!canOpen && (
                        <div className="inline-actions" style={{ justifyContent: "space-between", marginTop: ".25rem" }}>
                          <span className="field-hint" style={{ fontSize: ".76rem" }}>
                            <Lock size={11} style={{ display: "inline", marginRight: ".25rem" }} />
                            {task.accessReason ?? "Restricted to assignee or managers"}
                          </span>
                          {task.canClaimTask && (
                            <Button
                              type="button"
                              size="compact"
                              variant="secondary"
                              disabled={claimingTaskId === task.id}
                              onClick={() => handleClaim(task.projectId, task.id, task.identifier)}
                            >
                              Claim
                            </Button>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            </section>
          )}
        </>
      )}
    </>
  );
}
