import {
  BarChart3,
  Bot,
  Code2,
  FolderGit2,
  FolderKanban,
  GitPullRequest,
  ListTodo,
  ShieldCheck,
} from "lucide-react";
import { PendingLink } from "@/components/ui/pending-link";

type ProjectSubnavSection =
  | "overview"
  | "tasks"
  | "board"
  | "list"
  | "repository"
  | "pull-requests"
  | "ai"
  | "ide"
  | "analytics"
  | "manage";

export function ProjectSubnav({
  projectId,
  active,
  canManageProject,
  canAccessIde = true,
}: {
  projectId: string;
  active: ProjectSubnavSection;
  canManageProject: boolean;
  canAccessIde?: boolean;
}) {
  const normalizedActive =
    active === "board" || active === "list" ? "tasks" : active;
  const base = `/app/projects/${projectId}`;
  const items = [
    { key: "overview", href: base, label: "Overview", Icon: FolderKanban, visible: true },
    { key: "tasks", href: `${base}/tasks`, label: "Tasks", Icon: ListTodo, visible: true },
    { key: "repository", href: `${base}/repository`, label: "Repository", Icon: FolderGit2, visible: true },
    { key: "pull-requests", href: `${base}/pull-requests`, label: "Pull Requests", Icon: GitPullRequest, visible: true },
    { key: "ai", href: `${base}/ai`, label: "AI Agents", Icon: Bot, visible: true },
    { key: "ide", href: `${base}/ide`, label: "IDE", Icon: Code2, visible: canAccessIde },
    { key: "analytics", href: `${base}/analytics`, label: "Analytics", Icon: BarChart3, visible: true },
    { key: "manage", href: `${base}/manage`, label: "Management", Icon: ShieldCheck, visible: canManageProject },
  ] as const;

  return (
    <nav className="project-subnav" aria-label="Project sections">
      {items
        .filter((item) => item.visible)
        .map(({ key, href, label, Icon }) => (
          <PendingLink
            key={key}
            href={href}
            className="project-subnav-link"
            aria-current={normalizedActive === key ? "page" : undefined}
          >
            <Icon size={15} /> {label}
          </PendingLink>
        ))}
    </nav>
  );
}
