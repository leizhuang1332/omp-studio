import type { ApprovalMode } from "@omp-studio/studio-protocol";
import type { WorkspaceId } from "./ids.js";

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

/** Optional CLI features probed from `--help`, so the panel can gate controls honestly. */
export interface MulticaCapabilities {
  /** `issue comment add --suppress-agent` exists: a mentioned agent can skip starting. */
  readonly suppressAgentRun: boolean;
}

/** CLI installation and login facts. Reads local config and two read-only CLI commands. */
export interface MulticaStatusReadModel {
  readonly installed: boolean;
  readonly version?: string;
  readonly serverUrl?: string;
  readonly appUrl?: string;
  readonly workspaceId?: string;
  readonly user?: MulticaUserRef;
  readonly capabilities?: MulticaCapabilities;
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
  readonly creatorId: string | null;
  readonly creatorType: string | null;
  readonly ownerId: string | null;
  readonly position: number;
  readonly workspaceId: string | null;
}

export interface MulticaPullRequest {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly state: string;
  readonly repository: string | null;
  readonly branch: string | null;
  readonly draft: boolean;
}

export interface MulticaSubscriber {
  readonly userId: string;
  readonly userType: string;
  readonly reason: string;
  readonly createdAt: string;
}

export interface MulticaReaction {
  readonly emoji: string;
  readonly count: number;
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
  /** Task that produced this comment, when the CLI exposes it. */
  readonly sourceTaskId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly replyCount: number;
  readonly type: string;
  readonly resolved: boolean;
  readonly resolvedAt: string | null;
  readonly resolvedById: string | null;
  readonly resolvedByType: string | null;
  readonly reactions: readonly MulticaReaction[];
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
  readonly dispatchedAt: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly error: string | null;
  readonly output?: string;
  readonly sessionId?: string;
  readonly pullRequestUrl?: string;
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly kind: string;
  readonly executionMode: string;
  readonly priority: number;
  readonly initiatorName: string | null;
  readonly triggerCommentId: string | null;
  readonly triggerSummary: string | null;
  readonly runtimeId: string | null;
  readonly relativeWorkDir: string | null;
  readonly canSupplement: boolean;
  readonly startClaimSupported: boolean;
  readonly prepareLeaseSupported: boolean;
  readonly workspaceId: string | null;
}

export interface MulticaRunMessage {
  readonly seq: number;
  readonly taskId: string;
  readonly issueId: string;
  readonly type: string;
  readonly content: string;
  readonly createdAt: string;
  readonly occurredAt: string | null;
  /** Tool name on `tool_use` and `tool_result` messages. */
  readonly tool?: string;
  /** Pairs a `tool_result` with the `tool_use` that called it. */
  readonly callId?: string;
  /** Arguments of a `tool_use` message, as the CLI returns them. */
  readonly input?: unknown;
  /** Output text of a `tool_result` message. */
  readonly output?: string;
  readonly outputTruncated?: boolean;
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
  /** Returns the N most recently active threads with all their replies, for a complete inline brief. */
  readonly recent?: number;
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
  | {
      readonly kind: "issue.comment.add";
      readonly issueId: string;
      readonly body: string;
      readonly parentId?: string;
      /** Mentioned agent ids that must not start a run for this comment. */
      readonly suppressAgentIds?: readonly string[];
    }
  | {
      readonly kind: "issue.metadata.set";
      readonly issueId: string;
      readonly key: string;
      readonly value: string;
      /** CLI `--type`; default string. */
      readonly valueType?: "string" | "number" | "bool";
    }
  | { readonly kind: "issue.metadata.delete"; readonly issueId: string; readonly key: string }
  | { readonly kind: "issue.label.add"; readonly issueId: string; readonly labelId: string }
  | { readonly kind: "issue.label.remove"; readonly issueId: string; readonly labelId: string }
  | { readonly kind: "issue.subscriber.add"; readonly issueId: string; readonly userId: string }
  | { readonly kind: "issue.subscriber.remove"; readonly issueId: string; readonly userId: string }
  | {
      /**
       * One `multica project create`, title only. The remote is attached by a
       * separate `project.resource.add`, which is also the call that carries the
       * branch hint; `--repo` here would make that second call a conflict.
       */
      readonly kind: "project.create";
      readonly title: string;
    }
  | {
      /** One `multica project resource add` for a repository URL. */
      readonly kind: "project.resource.add";
      readonly projectId: string;
      readonly type?: "github_repo";
      readonly url: string;
      readonly defaultBranchHint?: string;
      readonly label?: string;
    }
  | {
      /** One `multica project resource add` for a local directory owned by the Host's Multica daemon. */
      readonly kind: "project.resource.add";
      readonly projectId: string;
      readonly type: "local_directory";
      readonly localPath: string;
    };

export interface MulticaOperationResult {
  readonly operation: MulticaOperation["kind"];
  readonly message: string;
  readonly issue?: MulticaIssueSummary;
  /** The created comment's id, when the CLI reports it for `issue.comment.add`. */
  readonly commentId?: string;
  /** The created project, for `project.create`. */
  readonly project?: MulticaProject;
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

/** A Multica project resource this fork attaches. `github_repo` is Multica's name for any git URL. */
export type MulticaLinkResource =
  | {
      readonly type: "github_repo";
      readonly url: string;
      readonly branchHint?: string;
    }
  | {
      readonly type: "local_directory";
      /** Absolute directory path on the Host machine. */
      readonly localPath: string;
    };

/** A resource attach that failed while the link itself was still saved. A code, never copy. */
export type MulticaLinkWarning = "remote" | "local_directory";

/**
 * Which Multica project a local workspace stands for. Host-owned, kept in
 * `<stateRoot>/multica/links.json`, keyed by `workspaceId`: one local project
 * maps to one Multica project, while one Multica project may serve several.
 */
export interface MulticaProjectLink {
  readonly workspaceId: WorkspaceId;
  readonly multicaWorkspaceId: string;
  /** Multica project id as the CLI returns it. */
  readonly projectId: string;
  readonly via: "created" | "existing";
  readonly resources: readonly MulticaLinkResource[];
  /** Resources that did not attach. The link is still saved and the failed calls can be retried. */
  readonly warnings?: readonly MulticaLinkWarning[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** One report written back to a Multica issue, kept in order. */
export interface MulticaDeliveryRecord {
  /** 1-based delivery number; comments carry `[omp-studio-deliver #N]`. */
  readonly no: number;
  readonly deliveredAt: string;
  /** Status written with this delivery. */
  readonly status: string;
  readonly branch?: string;
  /** Short HEAD oid as sent to metadata. */
  readonly commit?: string;
  readonly prUrl?: string;
  readonly summary?: string;
}

/** Which conversation works on which Multica issue. One binding per issue. */
export interface MulticaIssueBinding {
  /** Multica issue id as the CLI returns it. */
  readonly issueId: string;
  /** Display only, e.g. `SPM-412`. */
  readonly issueKey: string;
  readonly issueTitle: string;
  readonly multicaWorkspaceId: string;
  /** Local workspace the conversation lives in. */
  readonly workspaceId: WorkspaceId;
  /** Known as soon as the issue is claimed; the session id only after the first submit. */
  readonly draftId: string;
  readonly sessionId?: string;
  readonly createdAt: string;
  /** Latest delivery time; kept alongside `deliveries` for existing records. */
  readonly deliveredAt?: string;
  /** Null/absent on records saved before delivery history existed. */
  readonly deliveries?: readonly MulticaDeliveryRecord[];
}

export interface MulticaLinksReadModel {
  readonly links: readonly MulticaProjectLink[];
  readonly bindings: readonly MulticaIssueBinding[];
}

export type MulticaLinkWriteInput =
  | ({ readonly kind: "project" } & MulticaProjectLink)
  | ({ readonly kind: "issue" } & MulticaIssueBinding);

export interface MulticaLinkRemoveInput {
  readonly kind: "project" | "issue";
  /** Required when `kind` is `project`. */
  readonly workspaceId?: WorkspaceId;
  /** Required when `kind` is `issue`. */
  readonly issueId?: string;
}
