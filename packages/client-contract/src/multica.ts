import type { ApprovalMode } from "@omp-studio/studio-protocol";

/**
 * Multica app URL facts. The Host never returns credentials: `url` is the
 * browser-facing app origin only, and `source` names which local config
 * supplied it so the Renderer can explain where the address came from.
 */
export type MulticaAppUrlSource = "settings" | "env" | "cli-config" | "desktop-config";

export interface MulticaAppUrlReadModel {
  readonly url: string | null;
  readonly source: MulticaAppUrlSource | null;
  /** Human-readable reason when no usable http(s) URL was found. */
  readonly error?: string;
}

export interface MulticaUserRef {
  readonly id: string;
  readonly name: string;
}

/** CLI installation and login facts. Reads local config and two read-only CLI commands. */
export interface MulticaStatusReadModel {
  readonly installed: boolean;
  readonly version?: string;
  readonly serverUrl?: string;
  readonly appUrl?: string;
  readonly workspaceId?: string;
  readonly user?: MulticaUserRef;
  /** Reason the status is incomplete; the panel still renders what was resolved. */
  readonly error?: string;
}

export interface MulticaWorkspace {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly role?: string;
}

export interface MulticaProject {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly priority: string;
  readonly issueCount: number;
  readonly doneCount: number;
  readonly updatedAt: string;
  readonly workspaceId: string;
}

export interface MulticaLabel {
  readonly id: string;
  readonly name?: string;
  readonly color?: string;
}

export interface MulticaIssueSummary {
  readonly id: string;
  readonly identifier: string;
  readonly number: number;
  readonly title: string;
  readonly status: string;
  readonly priority: string;
  readonly description: string | null;
  readonly projectId: string | null;
  readonly assigneeId: string | null;
  readonly assigneeType: string | null;
  readonly parentIssueId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly startDate: string | null;
  readonly dueDate: string | null;
  readonly labels: readonly MulticaLabel[];
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface MulticaIssuePage {
  readonly items: readonly MulticaIssueSummary[];
  readonly total: number;
  readonly hasMore: boolean;
  readonly nextOffset: number;
}

export interface MulticaComment {
  readonly id: string;
  readonly parentId: string | null;
  readonly authorId: string;
  readonly authorType: string;
  readonly body: string;
  readonly createdAt: string;
  readonly replyCount: number;
  readonly resolved?: boolean;
}

export interface MulticaCommentPage {
  readonly items: readonly MulticaComment[];
  /** Thread root/focus the Host resolved when the caller asked for a thread. */
  readonly threadId?: string;
}

export interface MulticaAgent {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly status: string;
  readonly provider: string;
  readonly runtimeId: string | null;
  readonly visibility: string;
}

export interface MulticaSquad {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly status?: string;
}

export interface MulticaMember {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly userId?: string;
  readonly email?: string;
}

export interface MulticaRuntimeInfo {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly provider: string;
  readonly runtimeMode: string;
  readonly lastSeenAt: string;
}

export interface MulticaRun {
  readonly id: string;
  readonly issueId: string;
  readonly agentId: string;
  readonly status: string;
  readonly createdAt: string;
  readonly completedAt: string | null;
  readonly error: string | null;
  readonly output?: string;
  readonly sessionId?: string;
  readonly pullRequestUrl?: string;
}

export interface MulticaIssueListInput {
  readonly workspaceId?: string;
  readonly status?: string;
  readonly assigneeId?: string;
  readonly projectId?: string;
  readonly priority?: string;
  readonly metadata?: Readonly<Record<string, string>>;
  /** Searches title and description; the CLI has a separate search command. */
  readonly search?: string;
  readonly limit?: number;
  readonly offset?: number;
  /** Bypass the Host read cache for this request and refresh the cached value. */
  readonly refresh?: boolean;
}

export interface MulticaCommentListInput {
  readonly issueId: string;
  /** When set, returns that comment's whole thread instead of root summaries. */
  readonly threadId?: string;
  readonly limit?: number;
  readonly refresh?: boolean;
}

/** One Multica write. Every operation maps to exactly one CLI invocation. */
export type MulticaOperation =
  | {
      readonly kind: "issue.create";
      readonly title: string;
      readonly description?: string;
      readonly projectId?: string;
      readonly priority?: string;
      readonly status?: string;
      readonly assigneeId?: string;
      readonly parentIssueId?: string;
      readonly allowDuplicate?: boolean;
    }
  | {
      readonly kind: "issue.update";
      readonly issueId: string;
      readonly title?: string;
      readonly description?: string;
      readonly priority?: string;
      readonly startDate?: string;
      readonly dueDate?: string;
      readonly parentIssueId?: string;
    }
  | { readonly kind: "issue.status"; readonly issueId: string; readonly status: string; readonly noStart?: boolean }
  | {
      readonly kind: "issue.assign";
      readonly issueId: string;
      readonly assigneeId?: string;
      readonly unassign?: boolean;
      readonly noStart?: boolean;
    }
  | { readonly kind: "issue.comment.add"; readonly issueId: string; readonly body: string; readonly parentId?: string }
  | { readonly kind: "issue.metadata.set"; readonly issueId: string; readonly key: string; readonly value: string }
  | { readonly kind: "issue.metadata.delete"; readonly issueId: string; readonly key: string }
  | { readonly kind: "issue.label.add"; readonly issueId: string; readonly labelId: string }
  | { readonly kind: "issue.label.remove"; readonly issueId: string; readonly labelId: string };

export interface MulticaOperationResult {
  readonly operation: MulticaOperation["kind"];
  readonly message: string;
  readonly issue?: MulticaIssueSummary;
  readonly url?: string;
}

export interface MulticaSettings {
  readonly appUrl?: string;
  readonly cliPath?: string;
  readonly workspaceId?: string;
  readonly autoClaim: boolean;
  readonly claimAgentId?: string;
  readonly claimWorkspacePath?: string;
  readonly claimApprovalMode: ApprovalMode;
  readonly claimMaxConcurrent: number;
  readonly claimPollSeconds: number;
  readonly claimTimeoutMinutes: number;
}

export type MulticaSettingsPatch = Partial<MulticaSettings>;
