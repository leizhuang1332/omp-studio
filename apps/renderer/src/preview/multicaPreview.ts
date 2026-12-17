import type {
  MulticaAgent,
  MulticaCommentPage,
  MulticaIssuePage,
  MulticaIssueSummary,
  MulticaMember,
  MulticaProject,
  MulticaRun,
  MulticaSettings,
  MulticaSquad,
  MulticaStatusReadModel,
  MulticaWorkspace,
} from "@omp-studio/client-contract";

const WORKSPACE_ID = "preview-multica-workspace";

export const previewMulticaStatus: MulticaStatusReadModel = {
  installed: true,
  version: "release-preview",
  serverUrl: "https://multica.example",
  appUrl: "https://multica.example",
  workspaceId: WORKSPACE_ID,
  user: { id: "preview-user", name: "Preview operator" },
};

export const previewMulticaSettings: MulticaSettings = {
  workspaceId: WORKSPACE_ID,
  autoClaim: false,
  claimApprovalMode: "write",
  claimMaxConcurrent: 1,
  claimPollSeconds: 15,
  claimTimeoutMinutes: 120,
};

export const previewMulticaWorkspaces: readonly MulticaWorkspace[] = [
  { id: WORKSPACE_ID, name: "Preview workspace", slug: "preview", role: "member" },
];

export const previewMulticaProjects: readonly MulticaProject[] = [
  { id: "preview-project-settlement", name: "Settlement platform", status: "planned", priority: "high", issueCount: 3, doneCount: 1, updatedAt: "2026-12-17T09:40:00+08:00", workspaceId: WORKSPACE_ID },
  { id: "preview-project-tools", name: "Internal tools", status: "in_progress", priority: "none", issueCount: 1, doneCount: 0, updatedAt: "2026-12-16T18:12:00+08:00", workspaceId: WORKSPACE_ID },
];

const ISSUES: readonly MulticaIssueSummary[] = [
  {
    id: "preview-issue-1",
    identifier: "DEMO-12",
    number: 12,
    title: "Reconcile bank statement import failures",
    status: "todo",
    priority: "high",
    description: "Failed statement rows are dropped without a trace. Keep the raw row, the parser error, and the import batch ID so support can replay it.",
    projectId: "preview-project-settlement",
    assigneeId: "preview-agent-1",
    assigneeType: "agent",
    parentIssueId: null,
    createdAt: "2026-12-16T10:05:00+08:00",
    updatedAt: "2026-12-17T09:12:00+08:00",
    startDate: null,
    dueDate: null,
    labels: [{ id: "preview-label-backend", name: "backend", color: "#4f8cff" }],
    metadata: { executor: "omp-studio", priority_hint: "customer" },
  },
  {
    id: "preview-issue-2",
    identifier: "DEMO-11",
    number: 11,
    title: "Add retry controls to nightly settlement export",
    status: "in_progress",
    priority: "medium",
    description: "Operators need a visible retry action and a last-run timestamp on the export page.",
    projectId: "preview-project-settlement",
    assigneeId: "preview-member-1",
    assigneeType: "member",
    parentIssueId: null,
    createdAt: "2026-12-15T14:20:00+08:00",
    updatedAt: "2026-12-17T08:45:00+08:00",
    startDate: null,
    dueDate: "2026-12-20",
    labels: [],
    metadata: {},
  },
  {
    id: "preview-issue-3",
    identifier: "DEMO-9",
    number: 9,
    title: "Document the statement parser decision table",
    status: "in_review",
    priority: "low",
    description: "Write down which bank formats map to which parser and who owns each one.",
    projectId: "preview-project-tools",
    assigneeId: null,
    assigneeType: null,
    parentIssueId: null,
    createdAt: "2026-12-12T11:00:00+08:00",
    updatedAt: "2026-12-16T17:30:00+08:00",
    startDate: null,
    dueDate: null,
    labels: [],
    metadata: {},
  },
];

export const previewMulticaIssues: MulticaIssuePage = {
  items: ISSUES,
  total: ISSUES.length,
  hasMore: false,
  nextOffset: ISSUES.length,
};

export function previewMulticaIssuePage(projectId?: string, search?: string): MulticaIssuePage {
  const needle = search?.trim().toLocaleLowerCase() ?? "";
  const items = ISSUES.filter(issue =>
    (projectId === undefined || issue.projectId === projectId)
    && (needle.length === 0 || `${issue.identifier} ${issue.title} ${issue.description ?? ""}`.toLocaleLowerCase().includes(needle)));
  return { items, total: items.length, hasMore: false, nextOffset: items.length };
}

export const previewMulticaComments: MulticaCommentPage = {
  items: [
    {
      id: "preview-comment-1",
      parentId: null,
      authorId: "preview-member-1",
      authorType: "member",
      body: "Support reproduced this with two rows from the 12-16 statement. The batch ID is in the attached log.",
      createdAt: "2026-12-16T15:40:00+08:00",
      replyCount: 1,
    },
    {
      id: "preview-comment-2",
      parentId: "preview-comment-1",
      authorId: "preview-agent-1",
      authorType: "agent",
      body: "Checked the parser: the amount column is empty for those rows, so validation fails before persistence.",
      createdAt: "2026-12-16T16:05:00+08:00",
      replyCount: 0,
    },
  ],
};

export const previewMulticaAgents: readonly MulticaAgent[] = [
  { id: "preview-agent-1", name: "资深 Java 工程师", description: "Backend fixes and reviews", status: "idle", provider: "oms", runtimeId: null, visibility: "private" },
  { id: "preview-agent-2", name: "Docs helper", description: "Writes and edits documentation", status: "idle", provider: "claude", runtimeId: "preview-runtime-1", visibility: "workspace" },
];

export const previewMulticaSquads: readonly MulticaSquad[] = [
  { id: "preview-squad-1", name: "Settlement crew", status: "idle" },
];

export const previewMulticaMembers: readonly MulticaMember[] = [
  { id: "preview-member-row-1", userId: "preview-member-1", name: "张洋", role: "owner" },
  { id: "preview-member-row-2", userId: "preview-member-2", name: "陈伟伟", role: "member" },
];

export const previewMulticaRuns: readonly MulticaRun[] = [
  {
    id: "preview-run-1",
    issueId: "preview-issue-2",
    agentId: "preview-agent-1",
    status: "completed",
    createdAt: "2026-12-16T20:47:00+08:00",
    completedAt: "2026-12-16T20:48:00+08:00",
    error: null,
    output: "Added the retry action and last-run timestamp.",
    sessionId: "preview-session-1",
  },
];
