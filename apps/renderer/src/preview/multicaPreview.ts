import type {
  MulticaAgent,
  MulticaCommentPage,
  MulticaIssuePage,
  MulticaIssueSummary,
  MulticaLabel,
  MulticaLinksReadModel,
  MulticaMember,
  MulticaProject,
  MulticaPullRequest,
  MulticaRun,
  MulticaRunMessage,
  MulticaSettings,
  MulticaSquad,
  MulticaStatusReadModel,
  MulticaSubscriber,
  MulticaWorkspace,
  WorkspaceId,
} from "@omp-studio/client-contract";

const WORKSPACE_ID = "preview-multica-workspace";

/**
 * The demo project `p1` (the first one in `fixtures.ts`) stands for the Multica
 * project "Internal tools", so the sidebar shows its link badge.
 */
export const previewMulticaLinks: MulticaLinksReadModel = {
  links: [{
    workspaceId: "p1" as WorkspaceId,
    multicaWorkspaceId: WORKSPACE_ID,
    projectId: "preview-project-tools",
    via: "existing",
    resources: [{ type: "github_repo", url: "https://git.example/preview/omp-web.git", branchHint: "main" }],
    createdAt: "2026-12-17T09:00:00+08:00",
    updatedAt: "2026-12-17T09:00:00+08:00",
  }],
  bindings: [],
};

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
    description: [
      "## Symptom",
      "",
      "Failed statement rows are dropped without a trace. Keep the raw row, the parser error, and the import batch ID so support can replay it.",
      "",
      "## Steps",
      "",
      "1. Import the `statement_1216.csv` batch.",
      "2. Wait for validation to finish.",
      "3. Open **Import history**: the rejected rows are missing.",
      "",
      "## Expected",
      "",
      "- Every rejected row is **stored with its parser error**.",
      "- Support can replay a single row by batch ID.",
      "",
      "## Reproduction",
      "",
      "| Row | Amount | Parser error |",
      "| --- | --- | --- |",
      "| 14 | (empty) | `INVALID_AMOUNT` |",
      "| 27 | `-1.00` | `NEGATIVE_AMOUNT` |",
      "",
      "Batch `BATCH-2026-1216-04` was imported at 23:40 and reported 2 rejections in the CLI summary, but neither row reached `statement_import_reject`.",
    ].join("\n"),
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
    creatorId: "preview-member-1",
    creatorType: "member",
    ownerId: "preview-member-1",
    position: 0,
    workspaceId: WORKSPACE_ID,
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
    parentIssueId: "preview-issue-1",
    createdAt: "2026-12-15T14:20:00+08:00",
    updatedAt: "2026-12-17T08:45:00+08:00",
    startDate: "2026-12-16",
    dueDate: "2026-12-20",
    labels: [],
    metadata: {},
    creatorId: "preview-member-2",
    creatorType: "member",
    ownerId: "preview-member-1",
    position: 1,
    workspaceId: WORKSPACE_ID,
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
    creatorId: "preview-member-1",
    creatorType: "member",
    ownerId: null,
    position: 2,
    workspaceId: WORKSPACE_ID,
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

export const previewMulticaLabels: readonly MulticaLabel[] = [
  { id: "preview-label-backend", name: "backend", color: "#4f8cff" },
  { id: "preview-label-bug", name: "bug", color: "#d9534f" },
  { id: "preview-label-ux", name: "ux", color: "#6e56cf" },
];

export const previewMulticaIssueLabels: readonly MulticaLabel[] = [
  { id: "preview-label-backend", name: "backend", color: "#4f8cff" },
];

export const previewMulticaSubscribers: readonly MulticaSubscriber[] = [
  { userId: "preview-member-1", userType: "member", reason: "creator", createdAt: "2026-12-16T10:05:00+08:00" },
  { userId: "preview-agent-1", userType: "agent", reason: "assignee", createdAt: "2026-12-16T10:06:00+08:00" },
];

export const previewMulticaPullRequests: readonly MulticaPullRequest[] = [
  {
    id: "preview-pr-1",
    number: 128,
    title: "fix(settlement): keep raw rows on import failure",
    url: "https://gitlab.example/jt-cn-settlement/-/merge_requests/128",
    state: "open",
    repository: "jt-cn-settlement",
    branch: "fix/import-failures",
    draft: false,
  },
];

export const previewMulticaComments: MulticaCommentPage = {
  items: [
    {
      id: "preview-comment-1",
      parentId: null,
      authorId: "preview-member-1",
      authorType: "member",
      body: [
        "Support reproduced this with two rows from the 12-16 statement:",
        "",
        "- Row 14: the amount column is **empty**",
        "- Row 27: `statement_1216.csv` reports `INVALID_AMOUNT`",
        "",
        "The batch ID is in the [import log](https://multica.example/logs/BATCH-2026-1216-04).",
      ].join("\n"),
      sourceTaskId: null,
      createdAt: "2026-12-16T15:40:00+08:00",
      updatedAt: "2026-12-16T15:40:00+08:00",
      replyCount: 1,
      type: "comment",
      resolved: false,
      resolvedAt: null,
      resolvedById: null,
      resolvedByType: null,
      reactions: [{ emoji: "👍", count: 1 }],
    },
    {
      id: "preview-comment-2",
      parentId: "preview-comment-1",
      authorId: "preview-agent-1",
      authorType: "agent",
      body: [
        "Checked the parser: the amount column is empty for those rows, so validation fails **before** persistence.",
        "",
        "- Row 14 reaches the amount parser with an empty field.",
        "- Row 27 reaches the same parser with a negative value.",
        "- Validation runs before the repository writes anything.",
        "- The import batch summary still counts both rows as accepted.",
        "- Support can replay both rows from the attached CSV file.",
        "- The fix keeps the raw row and the parser error together.",
        "- The import batch ID stays on the rejection record.",
        "- Replaying a rejection uses the original batch metadata.",
        "- The export page shows the rejection count after refresh.",
        "- The nightly job writes one summary per imported batch.",
        "- Operators can filter rejected rows by parser error code.",
        "- No schema change is needed for the rejection table.",
        "- The retry action reads the stored batch identifier.",
        "- The final check compares imported and rejected counts.",
      ].join("\n"),
      sourceTaskId: "preview-run-1",
      createdAt: "2026-12-16T16:05:00+08:00",
      updatedAt: "2026-12-16T16:05:00+08:00",
      replyCount: 0,
      type: "comment",
      resolved: false,
      resolvedAt: null,
      resolvedById: null,
      resolvedByType: null,
      reactions: [],
    },
  ],
};

export const previewMulticaAgents: readonly MulticaAgent[] = [
  { id: "preview-agent-1", name: "资深 Java 工程师", description: "Backend fixes and reviews", status: "working", provider: "oms", runtimeId: null, visibility: "private" },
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
    issueId: "preview-issue-1",
    agentId: "preview-agent-1",
    status: "completed",
    createdAt: "2026-12-16T20:47:00+08:00",
    dispatchedAt: "2026-12-16T20:47:00+08:00",
    startedAt: "2026-12-16T20:47:05+08:00",
    completedAt: "2026-12-16T20:48:00+08:00",
    error: null,
    output: "Added the retry action and last-run timestamp.",
    sessionId: "preview-session-1",
    pullRequestUrl: "https://gitlab.example/jt-cn-settlement/-/merge_requests/128",
    attempt: 1,
    maxAttempts: 2,
    kind: "comment",
    executionMode: "normal",
    priority: 0,
    initiatorName: "张洋",
    triggerCommentId: "preview-comment-1",
    triggerSummary: "Support reproduced this with two rows from the 12-16 statement.",
    runtimeId: null,
    relativeWorkDir: "multica_workspaces/preview/demo-12/workdir",
    canSupplement: false,
    startClaimSupported: true,
    prepareLeaseSupported: true,
    workspaceId: WORKSPACE_ID,
  },
  // A run in flight: assigned work the daemon is executing, with no comment to hang on yet.
  {
    id: "preview-run-2",
    issueId: "preview-issue-1",
    agentId: "preview-agent-1",
    status: "running",
    createdAt: "2026-12-17T09:00:00+08:00",
    dispatchedAt: "2026-12-17T09:00:00+08:00",
    startedAt: "2026-12-17T09:00:05+08:00",
    completedAt: null,
    error: null,
    attempt: 1,
    maxAttempts: 2,
    kind: "direct",
    executionMode: "normal",
    priority: 0,
    initiatorName: "陈伟伟",
    triggerCommentId: null,
    triggerSummary: null,
    runtimeId: null,
    relativeWorkDir: "multica_workspaces/preview/demo-12/workdir",
    canSupplement: true,
    startClaimSupported: true,
    prepareLeaseSupported: true,
    workspaceId: WORKSPACE_ID,
  },
];

export const previewMulticaRunMessages: readonly MulticaRunMessage[] = [
  { seq: 1, taskId: "preview-run-1", issueId: "preview-issue-1", type: "system", content: "Task started: DEMO-12", createdAt: "2026-12-16T20:47:06+08:00", occurredAt: "2026-12-16T20:47:06+08:00" },
  { seq: 2, taskId: "preview-run-1", issueId: "preview-issue-1", type: "thinking", content: "Inspecting the import parser and its ", createdAt: "2026-12-16T20:47:10+08:00", occurredAt: "2026-12-16T20:47:10+08:00" },
  { seq: 3, taskId: "preview-run-1", issueId: "preview-issue-1", type: "thinking", content: "validation path.", createdAt: "2026-12-16T20:47:10+08:00", occurredAt: "2026-12-16T20:47:10+08:00" },
  { seq: 4, taskId: "preview-run-1", issueId: "preview-issue-1", type: "tool_use", content: "", tool: "Read", callId: "call-1", input: { file_path: "src/import/statementParser.ts" }, createdAt: "2026-12-16T20:47:12+08:00", occurredAt: "2026-12-16T20:47:12+08:00" },
  { seq: 5, taskId: "preview-run-1", issueId: "preview-issue-1", type: "tool_result", content: "", tool: "Read", callId: "call-1", output: "export function parseRow(row: RawRow): ParsedRow | undefined { ... }", createdAt: "2026-12-16T20:47:13+08:00", occurredAt: "2026-12-16T20:47:13+08:00" },
  { seq: 6, taskId: "preview-run-1", issueId: "preview-issue-1", type: "tool_use", content: "", tool: "Bash", callId: "call-2", input: { command: "npm test -- statementParser" }, createdAt: "2026-12-16T20:47:20+08:00", occurredAt: "2026-12-16T20:47:20+08:00" },
  { seq: 7, taskId: "preview-run-1", issueId: "preview-issue-1", type: "tool_result", content: "", tool: "Bash", callId: "call-2", output: "All 12 tests passed.", createdAt: "2026-12-16T20:47:30+08:00", occurredAt: "2026-12-16T20:47:30+08:00" },
  { seq: 8, taskId: "preview-run-1", issueId: "preview-issue-1", type: "text", content: "Inspecting the import parser and its validation path.", createdAt: "2026-12-16T20:47:30+08:00", occurredAt: "2026-12-16T20:47:30+08:00" },
];
