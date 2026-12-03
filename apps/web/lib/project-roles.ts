import type {
  PredefinedProjectRoleKey,
  ProjectCapabilities,
  ProjectRole,
  ProjectRoleTemplateKey,
} from "@devcollab/shared";

export interface PredefinedProjectRoleMeta {
  key: PredefinedProjectRoleKey;
  label: string;
  description: string;
  baseRole: ProjectRole;
  templateKey: ProjectRoleTemplateKey;
  capabilities: ProjectCapabilities;
}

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

export const PREDEFINED_PROJECT_ROLES: PredefinedProjectRoleMeta[] = [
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

export const PROJECT_CAPABILITY_DESCRIPTIONS: Array<{
  key: keyof ProjectCapabilities;
  label: string;
  description: string;
  sensitive?: boolean;
}> = [
  { key: "viewProject", label: "View project", description: "Access project overview and summaries." },
  { key: "viewTaskSummaries", label: "View shared task summaries", description: "See task titles, priorities, and assignees in shared views." },
  { key: "openAssignedTasks", label: "Open assigned tasks", description: "Open full details, comments, and status updates for tasks assigned to the user." },
  { key: "manageTasks", label: "Manage tasks", description: "Create, edit, archive, and open any task in the project.", sensitive: true },
  { key: "assignTasks", label: "Assign tasks", description: "Assign or reassign tasks across team members.", sensitive: true },
  { key: "reviewCode", label: "Review code", description: "Submit PR internal reviews, review comments, and resolve threads." },
  { key: "accessIde", label: "Access IDE", description: "Create and open browser IDE workspaces for permitted tasks." },
  { key: "collaborate", label: "Participate in collaboration", description: "Join live CRDT editing rooms and session chats." },
  { key: "requestAi", label: "Request AI assistance", description: "Use the contextual IDE AI assistant." },
  { key: "initiateAiRuns", label: "Initiate AI agent runs", description: "Queue, approve, and review autonomous AI coding agent runs.", sensitive: true },
  { key: "viewAnalytics", label: "View analytics", description: "Inspect project delivery metrics and charts." },
  { key: "manageSettings", label: "Manage project settings", description: "Configure project details, roles, and policies (Owner/Admin grant only).", sensitive: true },
];

export const TEMPLATE_CAPABILITIES_MAP: Record<ProjectRoleTemplateKey, ProjectCapabilities> = {
  VIEWER: VIEWER_CAPABILITIES,
  CONTRIBUTOR: CONTRIBUTOR_CAPABILITIES,
  REVIEWER: REVIEWER_CAPABILITIES,
  LEAD: TECHNICAL_LEAD_CAPABILITIES,
  PROJECT_MANAGER: PROJECT_MANAGER_CAPABILITIES,
  CUSTOM: CONTRIBUTOR_CAPABILITIES,
};
