"use client";

import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  Building2,
  Check,
  ChevronsUpDown,
  FolderGit2,
  LayoutDashboard,
  ListTodo,
  MailPlus,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Settings,
  ShieldCheck,
  Sun,
  BarChart3,
  UserRound,
  UsersRound,
  X,
} from "lucide-react";
import type { ManagedProjectRef, OrganizationSummary, UserSummary } from "@devcollab/shared";
import { switchOrganizationAction } from "@/app/app/actions";
import { AccountMenu } from "@/components/account-menu";
import { Wordmark } from "@/components/brand";
import { PendingLink } from "@/components/ui/pending-link";
import { useWorkspaceTheme } from "@/components/workspace-theme/workspace-theme";

function formatRoleLabel(role: OrganizationSummary["role"]) {
  if (role === "OWNER") return "Owner";
  if (role === "ADMIN") return "Admin";
  return "Member";
}

function buildBreadcrumbs(pathname: string, orgName: string | null) {
  const parts: Array<{ label: string; href?: string }> = [
    { label: orgName ?? "Workspace", href: "/app" },
  ];

  if (pathname === "/app") {
    parts.push({ label: "Overview" });
  } else if (pathname.startsWith("/app/tasks")) {
    parts.push({ label: "Tasks" });
  } else if (pathname.startsWith("/app/organizations/new")) {
    parts.push({ label: "New organization" });
  } else if (pathname.startsWith("/app/projects/")) {
    parts.push({ label: "Projects", href: "/app/projects" });
    const match = /^\/app\/projects\/([^/]+)(\/.*)?$/.exec(pathname);
    const projectBase = match ? `/app/projects/${match[1]}` : "/app/projects";
    const rest = match?.[2] ?? "";
    if (rest === "/manage") {
      parts.push({ label: "Project", href: projectBase });
      parts.push({ label: "Management" });
    } else if (rest === "/tasks") {
      parts.push({ label: "Project", href: projectBase });
      parts.push({ label: "Tasks" });
    } else if (/^\/tasks\/([^/]+)\/agent$/.test(rest)) {
      const taskMatch = /^\/tasks\/([^/]+)\/agent$/.exec(rest);
      parts.push({ label: "Project", href: projectBase });
      parts.push({ label: "Tasks", href: `${projectBase}/tasks` });
      parts.push({ label: "Task", href: `${projectBase}/tasks/${taskMatch?.[1] ?? ""}` });
      parts.push({ label: "AI Workspace" });
    } else if (rest.startsWith("/tasks/")) {
      parts.push({ label: "Project", href: projectBase });
      parts.push({ label: "Tasks", href: `${projectBase}/tasks` });
      parts.push({ label: "Task detail" });
    } else if (rest === "/ai") {
      parts.push({ label: "Project", href: projectBase });
      parts.push({ label: "AI Agents" });
    } else if (rest === "/ide") {
      parts.push({ label: "Project", href: projectBase });
      parts.push({ label: "Browser IDE" });
    } else if (rest === "/analytics") {
      parts.push({ label: "Project", href: projectBase });
      parts.push({ label: "Analytics" });
    } else if (rest === "/repository") {
      parts.push({ label: "Project", href: projectBase });
      parts.push({ label: "Repository" });
    } else if (rest === "/pull-requests") {
      parts.push({ label: "Project", href: projectBase });
      parts.push({ label: "Pull Requests" });
    } else if (rest.startsWith("/pull-requests/")) {
      parts.push({ label: "Project", href: projectBase });
      parts.push({ label: "Pull Requests", href: `${projectBase}/pull-requests` });
      parts.push({ label: "PR review" });
    } else {
      parts.push({ label: "Project detail" });
    }
  } else if (pathname.startsWith("/app/projects")) {
    parts.push({ label: "Projects" });
  } else if (pathname.startsWith("/app/members")) {
    parts.push({ label: "Members" });
  } else if (pathname.startsWith("/app/invitations")) {
    parts.push({ label: "Invitations" });
  } else if (pathname.startsWith("/app/analytics")) {
    parts.push({ label: "Analytics" });
  } else if (pathname.startsWith("/app/settings")) {
    parts.push({ label: "Organization settings" });
  } else if (pathname.startsWith("/app/profile")) {
    parts.push({ label: "Profile" });
  }

  return parts;
}

export function AppShell({
  user,
  organizations,
  activeOrganization,
  managedProjects,
  permissionsVersion,
  children,
}: {
  user: UserSummary;
  organizations: OrganizationSummary[];
  activeOrganization: OrganizationSummary | null;
  managedProjects: ManagedProjectRef[];
  permissionsVersion?: string;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [isSwitching, startSwitch] = useTransition();
  const switcherRef = useRef<HTMLDivElement>(null);
  const drawerBtnRef = useRef<HTMLButtonElement>(null);
  const closeDrawerRef = useRef<HTMLButtonElement>(null);
  const restoreDrawerFocus = useRef(false);
  const lastSyncCheckRef = useRef<number>(0);
  const syncVersionRef = useRef<string>(
    permissionsVersion ??
      `${activeOrganization?.id ?? ""}:${activeOrganization?.role ?? ""}:${managedProjects.map((p) => p.id).join(",")}`,
  );
  const refreshInFlightRef = useRef<boolean>(false);
  const { theme, toggleTheme } = useWorkspaceTheme();

  useEffect(() => {
    if (!drawerOpen) {
      if (restoreDrawerFocus.current) {
        drawerBtnRef.current?.focus();
        restoreDrawerFocus.current = false;
      }
      return;
    }
    closeDrawerRef.current?.focus();
    const media = window.matchMedia("(max-width: 960px)");
    const closeOnDesktop = () => { if (!media.matches) setDrawerOpen(false); };
    media.addEventListener("change", closeOnDesktop);
    return () => media.removeEventListener("change", closeOnDesktop);
  }, [drawerOpen]);

  useEffect(() => {
    syncVersionRef.current =
      permissionsVersion ??
      `${activeOrganization?.id ?? ""}:${activeOrganization?.role ?? ""}:${managedProjects.map((p) => p.id).join(",")}`;
    refreshInFlightRef.current = false;
  }, [permissionsVersion, activeOrganization?.id, activeOrganization?.role, managedProjects]);

  useEffect(() => {
    let active = true;

    async function checkPermissionsSync(force = false) {
      const now = Date.now();
      if (refreshInFlightRef.current) return;
      if (!force && now - lastSyncCheckRef.current < 15_000) return;
      lastSyncCheckRef.current = now;

      try {
        const res = await fetch("/api/workspace/bootstrap", { cache: "no-store" });
        if (!res.ok || !active) return;
        const fresh = (await res.json()) as {
          permissionsVersion?: string;
          activeOrganization?: OrganizationSummary | null;
          managedProjects?: ManagedProjectRef[];
        };
        const nextVersion =
          fresh.permissionsVersion ??
          `${fresh.activeOrganization?.id ?? ""}:${fresh.activeOrganization?.role ?? ""}:${(fresh.managedProjects ?? []).map((p) => p.id).join(",")}`;
        if (nextVersion && nextVersion !== syncVersionRef.current && active) {
          syncVersionRef.current = nextVersion;
          refreshInFlightRef.current = true;
          router.refresh();
        }
      } catch {
        // Ignore transient network failures during background sync checks
      }
    }

    function onFocus() {
      void checkPermissionsSync(false);
    }
    function onVisibility() {
      if (document.visibilityState === "visible") {
        void checkPermissionsSync(false);
      }
    }
    function onForceSync() {
      void checkPermissionsSync(true);
    }

    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("devcollab:permissions-sync", onForceSync);
    void checkPermissionsSync(false);

    return () => {
      active = false;
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("devcollab:permissions-sync", onForceSync);
    };
  }, [pathname, router]);

  useEffect(() => {
    function handleOutside(event: MouseEvent) {
      if (switcherRef.current && !switcherRef.current.contains(event.target as Node)) {
        setSwitcherOpen(false);
      }
    }
    function handleEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setSwitcherOpen(false);
        if (drawerOpen) {
          restoreDrawerFocus.current = true;
          setDrawerOpen(false);
        }
      }
    }
    document.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleEscape);
    };
  }, [drawerOpen]);

  const isOrgAdmin =
    activeOrganization?.role === "OWNER" || activeOrganization?.role === "ADMIN";

  const breadcrumbs = buildBreadcrumbs(pathname, activeOrganization?.name ?? null);
  const isWideWorkbench =
    /^\/app\/projects\/[^/]+\/(ide|tasks)(\/|$)/.test(pathname) ||
    pathname.startsWith("/app/tasks");
  const displayName = user.name?.trim() || user.email;
  const safeImage = user.image && /^https:\/\//.test(user.image) ? user.image : null;

  function handleOrgSwitch(orgId: string) {
    setSwitcherOpen(false);
    setDrawerOpen(false);
    setSwitchError(null);
    if (orgId === activeOrganization?.id) return;
    startSwitch(async () => {
      const result = await switchOrganizationAction(orgId);
      if (result?.error) {
        setSwitchError(result.error);
      }
    });
  }

  function isActive(href: string) {
    if (href === "/app") return pathname === "/app";
    return pathname === href || pathname.startsWith(`${href}/`);
  }

  return (
    <div className="app-shell" data-sidebar-collapsed={sidebarCollapsed}>
      <div
        className="sidebar-backdrop"
        data-open={drawerOpen}
        onClick={() => {
          restoreDrawerFocus.current = true;
          setDrawerOpen(false);
        }}
        aria-hidden="true"
      />

      <aside
        id="workspace-sidebar"
        className="app-sidebar"
        data-open={drawerOpen}
        aria-label="Workspace navigation"
      >
        <div className="sidebar-brand-row">
          <div className="sidebar-wordmark">
            <Wordmark href="/app" onNavigate={() => setDrawerOpen(false)} />
          </div>
          <button
            type="button"
            className="sidebar-collapse"
            aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
            title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!sidebarCollapsed}
            aria-controls="workspace-navigation"
            onClick={() => { setSwitcherOpen(false); setSidebarCollapsed(!sidebarCollapsed); }}
          >
            {sidebarCollapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
          </button>
          <button
            ref={closeDrawerRef}
            type="button"
            className="sidebar-close"
            aria-label="Close navigation"
            onClick={() => {
              restoreDrawerFocus.current = true;
              setDrawerOpen(false);
            }}
          >
            <X size={18} />
          </button>
        </div>

        <div className="org-switcher" ref={switcherRef}>
          <button
            type="button"
            className="org-switcher-trigger"
            aria-expanded={switcherOpen}
            aria-haspopup="menu"
            aria-busy={isSwitching}
            aria-label={`Switch organization${activeOrganization ? `: ${activeOrganization.name}` : ""}`}
            title="Switch organization"
            disabled={isSwitching}
            onClick={() => {
              if (sidebarCollapsed && !drawerOpen) setSidebarCollapsed(false);
              setSwitcherOpen((prev) => !prev);
            }}
          >
            <Building2 className="sidebar-org-icon" size={17} />
            <span className="org-switcher-meta">
              <strong>
                {isSwitching
                  ? "Switching…"
                  : activeOrganization
                    ? activeOrganization.name
                    : "No organization"}
              </strong>
              <span>
                {activeOrganization
                  ? `${formatRoleLabel(activeOrganization.role)} · ${activeOrganization.slug}`
                  : "Create or join an organization"}
              </span>
            </span>
            <ChevronsUpDown size={15} />
          </button>

          {switcherOpen && (
            <div className="org-switcher-menu" role="menu" aria-label="Switch organization">
              {organizations.map((org) => (
                <button
                  key={org.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={org.id === activeOrganization?.id}
                  data-active={org.id === activeOrganization?.id}
                  className="org-switcher-item"
                  onClick={() => handleOrgSwitch(org.id)}
                >
                  <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
                    {org.name}
                  </span>
                  <span className="inline-actions" style={{ gap: ".3rem" }}>
                    <span className="badge">{formatRoleLabel(org.role)}</span>
                    {org.id === activeOrganization?.id && <Check size={14} />}
                  </span>
                </button>
              ))}
              {organizations.length > 0 && <div className="org-switcher-divider" />}
              <PendingLink
                href="/app/organizations/new"
                role="menuitem"
                className="org-switcher-item"
                onClick={() => {
                  setSwitcherOpen(false);
                  setDrawerOpen(false);
                }}
              >
                <span className="inline-actions" style={{ gap: ".45rem" }}>
                  <Plus size={15} />
                  Create organization
                </span>
              </PendingLink>
            </div>
          )}
        </div>

        {switchError && (
          <p className="banner banner-error" role="alert" style={{ fontSize: ".8rem", padding: ".55rem .7rem" }}>
            {switchError}
          </p>
        )}

        <nav id="workspace-navigation" className="sidebar-section" aria-label="Primary workspace sections">
          <p className="sidebar-heading">
            {activeOrganization ? (isOrgAdmin ? "Organization" : "Developer Workspace") : "Onboarding"}
          </p>

          {!activeOrganization ? (
            <>
              <PendingLink
                href="/app"
                className="sidebar-link"
                title="Setup organization"
                aria-current={isActive("/app") ? "page" : undefined}
                onClick={() => setDrawerOpen(false)}
              >
                <Building2 size={17} />
                <span className="sidebar-label">Setup organization</span>
              </PendingLink>
              <PendingLink
                href="/app/organizations/new"
                className="sidebar-link"
                title="Create organization"
                aria-current={isActive("/app/organizations/new") ? "page" : undefined}
                onClick={() => setDrawerOpen(false)}
              >
                <Plus size={17} />
                <span className="sidebar-label">Create organization</span>
              </PendingLink>
            </>
          ) : (
            <>
              <PendingLink
                href="/app"
                className="sidebar-link"
                title={isOrgAdmin ? "Overview" : "Workspace"}
                aria-current={isActive("/app") ? "page" : undefined}
                onClick={() => setDrawerOpen(false)}
              >
                <LayoutDashboard size={17} />
                <span className="sidebar-label">{isOrgAdmin ? "Overview" : "Workspace"}</span>
              </PendingLink>
              <PendingLink
                href="/app/projects"
                className="sidebar-link"
                title="Projects"
                aria-current={isActive("/app/projects") ? "page" : undefined}
                onClick={() => setDrawerOpen(false)}
              >
                <FolderGit2 size={17} />
                <span className="sidebar-label">Projects</span>
              </PendingLink>
              <PendingLink
                href="/app/tasks"
                className="sidebar-link"
                title="Tasks"
                aria-current={isActive("/app/tasks") ? "page" : undefined}
                onClick={() => setDrawerOpen(false)}
              >
                <ListTodo size={17} />
                <span className="sidebar-label">Tasks</span>
              </PendingLink>
              <PendingLink
                href="/app/members"
                className="sidebar-link"
                title="Members"
                aria-current={isActive("/app/members") ? "page" : undefined}
                onClick={() => setDrawerOpen(false)}
              >
                <UsersRound size={17} />
                <span className="sidebar-label">Members</span>
              </PendingLink>
              {isOrgAdmin && (
                <>
                  <PendingLink
                    href="/app/analytics"
                    className="sidebar-link"
                    title="Analytics"
                    aria-current={isActive("/app/analytics") ? "page" : undefined}
                    onClick={() => setDrawerOpen(false)}
                  >
                    <BarChart3 size={17} />
                    <span className="sidebar-label">Analytics</span>
                  </PendingLink>
                  <PendingLink
                    href="/app/invitations"
                    className="sidebar-link"
                    title="Invitations"
                    aria-current={isActive("/app/invitations") ? "page" : undefined}
                    onClick={() => setDrawerOpen(false)}
                  >
                    <MailPlus size={17} />
                    <span className="sidebar-label">Invitations</span>
                  </PendingLink>
                  <PendingLink
                    href="/app/settings"
                    className="sidebar-link"
                    title="Organization settings"
                    aria-current={isActive("/app/settings") ? "page" : undefined}
                    onClick={() => setDrawerOpen(false)}
                  >
                    <Settings size={17} />
                    <span className="sidebar-label">Organization settings</span>
                  </PendingLink>
                </>
              )}
            </>
          )}
        </nav>

        {activeOrganization && managedProjects.length > 0 && (
          <nav className="sidebar-section" aria-label="Managed project dashboards">
            <p className="sidebar-heading">Project Management</p>
            {managedProjects.slice(0, 5).map((project) => {
              const href = `/app/projects/${project.id}/manage`;
              return (
                <PendingLink
                  key={project.id}
                  href={href}
                  className="sidebar-link"
                  title={project.name}
                  aria-current={pathname === href ? "page" : undefined}
                  onClick={() => setDrawerOpen(false)}
                >
                  <ShieldCheck size={16} />
                  <span className="sidebar-label">
                    {project.name}
                    <small className="sidebar-link-key">Project key: {project.key}</small>
                  </span>
                </PendingLink>
              );
            })}
          </nav>
        )}

        <nav className="sidebar-section" aria-label="Account">
          <p className="sidebar-heading">Account</p>
          <PendingLink
            href="/app/profile"
            className="sidebar-link"
            title="Profile"
            aria-current={isActive("/app/profile") ? "page" : undefined}
            onClick={() => setDrawerOpen(false)}
          >
            <UserRound size={17} />
            <span className="sidebar-label">Profile</span>
          </PendingLink>
        </nav>

        <div className="sidebar-footer">
          <strong style={{ color: "var(--foreground)" }}>{displayName}</strong>
          <span>
            {activeOrganization
              ? `${activeOrganization.name} · ${formatRoleLabel(activeOrganization.role)}`
              : "Authenticated account"}
          </span>
        </div>
      </aside>

      <div className="app-content-col" inert={drawerOpen}>
        <header className="app-topbar">
          <div className="topbar-left">
            <button
              ref={drawerBtnRef}
              type="button"
              className="mobile-drawer-btn"
              aria-label="Open workspace navigation"
              aria-expanded={drawerOpen}
              aria-controls="workspace-sidebar"
              onClick={() => setDrawerOpen(true)}
            >
              <Menu size={18} />
            </button>

            <nav aria-label="Breadcrumb" className="breadcrumbs">
              {breadcrumbs.map((crumb, index) => {
                const isLast = index === breadcrumbs.length - 1;
                return (
                  <span key={`${crumb.label}-${index}`} className="inline-actions" style={{ gap: ".4rem" }}>
                    {index > 0 && <span aria-hidden="true">/</span>}
                    {crumb.href && !isLast ? (
                      <PendingLink href={crumb.href}>{crumb.label}</PendingLink>
                    ) : (
                      <span aria-current={isLast ? "page" : undefined}>{crumb.label}</span>
                    )}
                  </span>
                );
              })}
            </nav>
          </div>

          <div className="topbar-right">
            <button
              type="button"
              className="theme-pill-btn"
              onClick={toggleTheme}
              aria-label={`Switch to ${theme === "dark" ? "warm light" : "dark"} theme`}
            >
              {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
              <span>{theme === "dark" ? "Warm Light" : "Dark"}</span>
            </button>
            <AccountMenu name={displayName} email={user.email} image={safeImage} />
          </div>
        </header>

        <main id="main" className={isWideWorkbench ? "app-main app-main-wide" : "app-main"}>
          {activeOrganization?.lifecycleStatus === "COMPLETED" && (
            <p className="banner">This organization is completed. Its workspace is read-only.</p>
          )}
          {children}
        </main>
      </div>
    </div>
  );
}
