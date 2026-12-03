import { SetMetadata } from "@nestjs/common";
import type {
  OrganizationRole,
  PredefinedProjectRoleKey,
  ProjectCapabilities,
  ProjectRole,
  ProjectRoleKey,
  ProjectRoleTemplateKey,
} from "@devcollab/shared";
import type { IdentityRequest } from "../users/identity.guard";

export const ORG_ROLES_KEY = "devcollab:orgRoles";
export const PROJECT_MODE_KEY = "devcollab:projectMode";
export const PROJECT_CAPABILITIES_KEY = "devcollab:projectCapabilities";

export const RequireOrgRoles = (...roles: OrganizationRole[]) => SetMetadata(ORG_ROLES_KEY, roles);

export type ProjectAccessMode = "view" | "manage" | "ai";
export const RequireProjectAccess = (mode: ProjectAccessMode) => SetMetadata(PROJECT_MODE_KEY, mode);
export const RequireProjectCapabilities = (...caps: Array<keyof ProjectCapabilities>) =>
  SetMetadata(PROJECT_CAPABILITIES_KEY, caps);

export const PROJECT_CAPABILITY_KEYS: Array<keyof ProjectCapabilities> = [
  "viewProject",
  "viewTaskSummaries",
  "openAssignedTasks",
  "manageTasks",
  "assignTasks",
  "reviewCode",
  "accessIde",
  "collaborate",
  "requestAi",
  "initiateAiRuns",
  "viewAnalytics",
  "manageSettings",
];

export const OWNER_OR_ADMIN_CAPABILITIES: ProjectCapabilities = {
  viewProject: true,
  viewTaskSummaries: true,
  openAssignedTasks: true,
  manageTasks: true,
  assignTasks: true,
  reviewCode: true,
  accessIde: true,
  collaborate: true,
  requestAi: true,
  initiateAiRuns: true,
  viewAnalytics: true,
  manageSettings: true,
};

export const VIEWER_CAPABILITIES: ProjectCapabilities = {
  viewProject: true,
  viewTaskSummaries: true,
  openAssignedTasks: false,
  manageTasks: false,
  assignTasks: false,
  reviewCode: false,
  accessIde: false,
  collaborate: false,
  requestAi: false,
  initiateAiRuns: false,
  viewAnalytics: false,
  manageSettings: false,
};

export const CONTRIBUTOR_CAPABILITIES: ProjectCapabilities = {
  viewProject: true,
  viewTaskSummaries: true,
  openAssignedTasks: true,
  manageTasks: false,
  assignTasks: false,
  reviewCode: true,
  accessIde: true,
  collaborate: true,
  requestAi: true,
  initiateAiRuns: false,
  viewAnalytics: false,
  manageSettings: false,
};

export const DESIGNER_CAPABILITIES: ProjectCapabilities = {
  ...CONTRIBUTOR_CAPABILITIES,
  reviewCode: false,
};

export const REVIEWER_CAPABILITIES: ProjectCapabilities = {
  ...CONTRIBUTOR_CAPABILITIES,
  viewAnalytics: true,
};

export const TECHNICAL_LEAD_CAPABILITIES: ProjectCapabilities = {
  viewProject: true,
  viewTaskSummaries: true,
  openAssignedTasks: true,
  manageTasks: true,
  assignTasks: true,
  reviewCode: true,
  accessIde: true,
  collaborate: true,
  requestAi: true,
  initiateAiRuns: true,
  viewAnalytics: true,
  manageSettings: false,
};

export const PROJECT_MANAGER_CAPABILITIES: ProjectCapabilities = {
  ...TECHNICAL_LEAD_CAPABILITIES,
};

export const UNASSIGNED_MEMBER_CAPABILITIES: ProjectCapabilities = {
  viewProject: true,
  viewTaskSummaries: true,
  openAssignedTasks: false,
  manageTasks: false,
  assignTasks: false,
  reviewCode: false,
  accessIde: false,
  collaborate: false,
  requestAi: false,
  initiateAiRuns: false,
  viewAnalytics: false,
  manageSettings: false,
};

export interface PredefinedProjectRoleMeta {
  key: PredefinedProjectRoleKey;
  label: string;
  description: string;
  baseRole: ProjectRole;
  templateKey: ProjectRoleTemplateKey;
  capabilities: ProjectCapabilities;
}

export const PREDEFINED_PROJECT_ROLE_CATALOG: PredefinedProjectRoleMeta[] = [
  {
    key: "PROJECT_MANAGER",
    label: "Project Manager",
    description: "Leads delivery, manages tasks, assigns contributors, and coordinates AI runs.",
    baseRole: "PROJECT_MANAGER",
    templateKey: "PROJECT_MANAGER",
    capabilities: PROJECT_MANAGER_CAPABILITIES,
  },
  {
    key: "TECHNICAL_LEAD",
    label: "Technical Lead",
    description: "Architecture lead with task management, code review, analytics, and AI run access.",
    baseRole: "DEVELOPER",
    templateKey: "LEAD",
    capabilities: TECHNICAL_LEAD_CAPABILITIES,
  },
  {
    key: "SOFTWARE_DEVELOPER",
    label: "Software Developer",
    description: "Implements assigned tasks, opens IDE workspaces, collaborates, and reviews code.",
    baseRole: "DEVELOPER",
    templateKey: "CONTRIBUTOR",
    capabilities: CONTRIBUTOR_CAPABILITIES,
  },
  {
    key: "FRONTEND_DEVELOPER",
    label: "Frontend Developer",
    description: "Builds UI workflows on assigned tasks with IDE, collaboration, and code review access.",
    baseRole: "DEVELOPER",
    templateKey: "CONTRIBUTOR",
    capabilities: CONTRIBUTOR_CAPABILITIES,
  },
  {
    key: "BACKEND_DEVELOPER",
    label: "Backend Developer",
    description: "Builds APIs and data models on assigned tasks with IDE, collaboration, and review access.",
    baseRole: "DEVELOPER",
    templateKey: "CONTRIBUTOR",
    capabilities: CONTRIBUTOR_CAPABILITIES,
  },
  {
    key: "FULL_STACK_DEVELOPER",
    label: "Full-Stack Developer",
    description: "End-to-end product contributor across assigned tasks, IDE, collaboration, and reviews.",
    baseRole: "DEVELOPER",
    templateKey: "CONTRIBUTOR",
    capabilities: CONTRIBUTOR_CAPABILITIES,
  },
  {
    key: "QA_ENGINEER",
    label: "QA Engineer",
    description: "Tests assigned tasks, reviews pull requests, and inspects workspaces and AI runs.",
    baseRole: "DEVELOPER",
    templateKey: "CONTRIBUTOR",
    capabilities: CONTRIBUTOR_CAPABILITIES,
  },
  {
    key: "TESTER",
    label: "Tester",
    description: "Verifies assigned builds, posts task comments, and participates in collaboration.",
    baseRole: "DEVELOPER",
    templateKey: "CONTRIBUTOR",
    capabilities: CONTRIBUTOR_CAPABILITIES,
  },
  {
    key: "DEVOPS_ENGINEER",
    label: "DevOps Engineer",
    description: "Handles CI/CD, repository setups, IDE environments, and assigned tasks.",
    baseRole: "DEVELOPER",
    templateKey: "CONTRIBUTOR",
    capabilities: CONTRIBUTOR_CAPABILITIES,
  },
  {
    key: "UI_UX_DESIGNER",
    label: "UI/UX Designer",
    description: "Collaborates on assigned design tasks, workspace files, and AI ideation.",
    baseRole: "DEVELOPER",
    templateKey: "CONTRIBUTOR",
    capabilities: DESIGNER_CAPABILITIES,
  },
  {
    key: "CODE_REVIEWER",
    label: "Code Reviewer",
    description: "Reviews pull requests, resolves review threads, and views delivery analytics.",
    baseRole: "DEVELOPER",
    templateKey: "REVIEWER",
    capabilities: REVIEWER_CAPABILITIES,
  },
  {
    key: "SECURITY_ENGINEER",
    label: "Security Engineer",
    description: "Reviews code security, inspects workspaces, and handles assigned security tasks.",
    baseRole: "DEVELOPER",
    templateKey: "CONTRIBUTOR",
    capabilities: CONTRIBUTOR_CAPABILITIES,
  },
  {
    key: "VIEWER",
    label: "Viewer",
    description: "Read-only observer who can view project summaries and shared task summaries only.",
    baseRole: "DEVELOPER",
    templateKey: "VIEWER",
    capabilities: VIEWER_CAPABILITIES,
  },
];

export const PREDEFINED_PROJECT_ROLE_MAP = new Map<PredefinedProjectRoleKey, PredefinedProjectRoleMeta>(
  PREDEFINED_PROJECT_ROLE_CATALOG.map((item) => [item.key, item]),
);

export function normalizeCapabilitiesObject(
  input: unknown,
  fallback: ProjectCapabilities = CONTRIBUTOR_CAPABILITIES,
): ProjectCapabilities {
  if (!input || typeof input !== "object") {
    return { ...fallback };
  }
  const src = input as Record<string, unknown>;
  return {
    viewProject: typeof src.viewProject === "boolean" ? src.viewProject : true,
    viewTaskSummaries: typeof src.viewTaskSummaries === "boolean" ? src.viewTaskSummaries : true,
    openAssignedTasks:
      typeof src.openAssignedTasks === "boolean" ? src.openAssignedTasks : fallback.openAssignedTasks,
    manageTasks: typeof src.manageTasks === "boolean" ? src.manageTasks : fallback.manageTasks,
    assignTasks: typeof src.assignTasks === "boolean" ? src.assignTasks : fallback.assignTasks,
    reviewCode: typeof src.reviewCode === "boolean" ? src.reviewCode : fallback.reviewCode,
    accessIde: typeof src.accessIde === "boolean" ? src.accessIde : fallback.accessIde,
    collaborate: typeof src.collaborate === "boolean" ? src.collaborate : fallback.collaborate,
    requestAi: typeof src.requestAi === "boolean" ? src.requestAi : fallback.requestAi,
    initiateAiRuns:
      typeof src.initiateAiRuns === "boolean" ? src.initiateAiRuns : fallback.initiateAiRuns,
    viewAnalytics:
      typeof src.viewAnalytics === "boolean" ? src.viewAnalytics : fallback.viewAnalytics,
    manageSettings:
      typeof src.manageSettings === "boolean" ? src.manageSettings : fallback.manageSettings,
  };
}

export function resolveEffectiveProjectAssignment(input: {
  orgRole: OrganizationRole;
  allowDeveloperAiRuns?: boolean;
  assignment: {
    role: ProjectRole;
    roleKey?: string | null;
    roleLabel?: string | null;
    roleDefinitionId?: string | null;
    capabilities?: unknown;
    canRunAi?: boolean;
    roleDefinition?: { id: string; name: string; baseRole: ProjectRole; capabilities: unknown } | null;
  } | null;
}): {
  projectRole: ProjectRole | null;
  roleKey: ProjectRoleKey | null;
  roleLabel: string | null;
  roleDefinitionId: string | null;
  assignedCapabilities: ProjectCapabilities;
  effectiveCapabilities: ProjectCapabilities;
  canManage: boolean;
  canRunAi: boolean;
} {
  const isOrgAdmin = input.orgRole === "OWNER" || input.orgRole === "ADMIN";
  const a = input.assignment;
  if (!a) {
    const caps = isOrgAdmin ? { ...OWNER_OR_ADMIN_CAPABILITIES } : { ...UNASSIGNED_MEMBER_CAPABILITIES };
    return {
      projectRole: null,
      roleKey: null,
      roleLabel: null,
      roleDefinitionId: null,
      assignedCapabilities: { ...UNASSIGNED_MEMBER_CAPABILITIES },
      effectiveCapabilities: caps,
      canManage: isOrgAdmin,
      canRunAi: isOrgAdmin,
    };
  }

  let roleKey: ProjectRoleKey =
    a.role === "PROJECT_MANAGER" ? "PROJECT_MANAGER" : "SOFTWARE_DEVELOPER";
  let roleLabel = a.role === "PROJECT_MANAGER" ? "Project Manager" : "Software Developer";
  let baseCaps: ProjectCapabilities =
    a.role === "PROJECT_MANAGER" ? PROJECT_MANAGER_CAPABILITIES : CONTRIBUTOR_CAPABILITIES;

  if (a.roleDefinition) {
    roleKey = "CUSTOM";
    roleLabel = a.roleDefinition.name;
    baseCaps = normalizeCapabilitiesObject(
      a.roleDefinition.capabilities,
      a.roleDefinition.baseRole === "PROJECT_MANAGER"
        ? PROJECT_MANAGER_CAPABILITIES
        : CONTRIBUTOR_CAPABILITIES,
    );
  } else if (a.roleKey === "CUSTOM") {
    roleKey = "CUSTOM";
    roleLabel = a.roleLabel?.trim() || "Custom Role";
    baseCaps = normalizeCapabilitiesObject(a.capabilities, CONTRIBUTOR_CAPABILITIES);
  } else if (a.roleKey && PREDEFINED_PROJECT_ROLE_MAP.has(a.roleKey as PredefinedProjectRoleKey)) {
    const meta = PREDEFINED_PROJECT_ROLE_MAP.get(a.roleKey as PredefinedProjectRoleKey)!;
    roleKey = meta.key;
    roleLabel = a.roleLabel?.trim() || meta.label;
    baseCaps = a.capabilities ? normalizeCapabilitiesObject(a.capabilities, meta.capabilities) : meta.capabilities;
  }

  const isViewerOnly =
    roleKey === "VIEWER" ||
    (!baseCaps.openAssignedTasks && !baseCaps.accessIde && !baseCaps.collaborate && !baseCaps.manageTasks);
  const assignedAiGrant = !isViewerOnly && (Boolean(input.allowDeveloperAiRuns) || Boolean(a.canRunAi));

  const assignedCapabilities: ProjectCapabilities = {
    ...baseCaps,
    initiateAiRuns: Boolean(baseCaps.initiateAiRuns || assignedAiGrant),
  };

  // Organization OWNER and ADMIN always preserve their legitimate organization-level authority
  // regardless of which project-level role they hold on this project.
  const effectiveCapabilities: ProjectCapabilities = isOrgAdmin
    ? { ...OWNER_OR_ADMIN_CAPABILITIES }
    : assignedCapabilities;

  const canManage =
    isOrgAdmin ||
    a.role === "PROJECT_MANAGER" ||
    effectiveCapabilities.manageSettings;

  const canRunAi = isOrgAdmin || effectiveCapabilities.initiateAiRuns;

  return {
    projectRole: a.role,
    roleKey,
    roleLabel,
    roleDefinitionId: a.roleDefinition?.id ?? a.roleDefinitionId ?? null,
    assignedCapabilities,
    effectiveCapabilities,
    canManage,
    canRunAi,
  };
}

export interface OrgContext {
  organization: {
    id: string;
    name: string;
    slug: string;
    description: string | null;
    lifecycleStatus: "ACTIVE" | "COMPLETED" | "PENDING_DELETION" | "DELETED";
    completedAt: Date | null;
    deletionRequestedAt: Date | null;
    scheduledDeletionAt: Date | null;
    deletedAt: Date | null;
    createdAt: Date;
  };
  membership: {
    id: string;
    role: OrganizationRole;
    status: "ACTIVE" | "REVOKED";
    joinedAt: Date;
  };
}

export interface ProjectContext {
  project: {
    id: string;
    organizationId: string;
    name: string;
    key: string;
    slug: string;
    description: string | null;
    status: "ACTIVE" | "ARCHIVED";
    allowDeveloperAiRuns: boolean;
    allowSelfAssignUnassigned?: boolean;
    createdById: string | null;
    archivedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  };
  projectRole: ProjectRole | null;
  roleKey?: ProjectRoleKey | null;
  roleLabel?: string | null;
  roleDefinitionId?: string | null;
  capabilities?: ProjectCapabilities;
  canManage: boolean;
  canRunAi: boolean;
}

export interface ScopedRequest extends IdentityRequest {
  params: Record<string, string | undefined>;
  orgContext?: OrgContext;
  projectContext?: ProjectContext;
}
