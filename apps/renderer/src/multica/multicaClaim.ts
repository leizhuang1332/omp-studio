import type { MulticaComment, MulticaIssueSummary, MulticaOperation, MulticaRun, SessionHistoryEntry, StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import { locateHistoryEntry } from "../sessionLifecycle";
import { executeMultica } from "./multicaLink";
import { isRunActive } from "./multicaRunActivity";

/**
 * Claiming a Multica issue for the person at the keyboard.
 *
 * Three idempotent writes, each skipped when the issue already shows its
 * effect, so a retry after a failure never repeats a finished step. None of
 * them starts an agent run: this is the lane where the user does the work in
 * an OMP Studio conversation, not the lane where the Multica daemon does.
 */

/** Why an issue cannot be claimed here. A code; the caller names it in the current language. */
export type ClaimBlock =
  /** The issue's Multica project is not linked to a local project. */
  | "unlinked"
  /** The linked local project's folder is missing. */
  | "unavailable"
  /** A conversation already works on this issue. */
  | "bound"
  /** An agent or squad is assigned: the daemon will run it. */
  | "assigned-to-agent"
  | "assigned-to-other"
  /** An agent run is executing this issue, whoever it is assigned to: claiming would put two workers on it. */
  | "agent-running"
  | "status"
  /** The signed-in member is not known, so there is nobody to assign to. */
  | "no-user";

/** The metadata key that says this issue is handled through OMP Studio. The name is the one `docs/multica-integration.md` 6.2 chose. */
export const CLAIM_EXECUTOR = "omp-studio";

export function claimBlockReason(input: {
  readonly issue: MulticaIssueSummary;
  /** The signed-in member's id. */
  readonly me: string | undefined;
  readonly bound: boolean;
  /** The local project the issue's Multica project is linked to. */
  readonly project: { readonly unavailable: boolean } | undefined;
  /** An agent run is executing the issue now. */
  readonly agentRunning?: boolean | undefined;
}): ClaimBlock | undefined {
  const { issue } = input;
  if (input.project === undefined) return "unlinked";
  if (input.project.unavailable) return "unavailable";
  if (input.bound) return "bound";
  const mine = issue.assigneeId !== null && issue.assigneeId === input.me;
  if (!mine && (issue.assigneeType === "agent" || issue.assigneeType === "squad")) return "assigned-to-agent";
  // After a reassign the issue is mine, but the agent's run did not stop with the assignment.
  if (input.agentRunning === true) return "agent-running";
  if (!mine && issue.assigneeId !== null) return "assigned-to-other";
  // An issue already in progress under my name is one I started: a failed write or an unbind must not lock it.
  if (issue.status !== "backlog" && issue.status !== "todo" && !(issue.status === "in_progress" && mine)) return "status";
  if (!input.me) return "no-user";
  return undefined;
}

export type ClaimStepKind = "assign" | "status" | "executor";

export interface ClaimStep {
  readonly kind: ClaimStepKind;
  readonly operation: MulticaOperation;
}

/** The writes still needed. A step the issue already satisfies is left out. */
export function planClaimSteps(issue: MulticaIssueSummary, me: string): ClaimStep[] {
  const steps: ClaimStep[] = [];
  if (issue.assigneeId !== me || (issue.assigneeType !== "member" && issue.assigneeType !== null)) {
    steps.push({ kind: "assign", operation: { kind: "issue.assign", issueId: issue.id, assigneeId: me, noStart: true } });
  }
  if (issue.status !== "in_progress") {
    steps.push({ kind: "status", operation: { kind: "issue.status", issueId: issue.id, status: "in_progress", noStart: true } });
  }
  if (issue.metadata.executor !== CLAIM_EXECUTOR) {
    steps.push({ kind: "executor", operation: { kind: "issue.metadata.set", issueId: issue.id, key: "executor", value: CLAIM_EXECUTOR } });
  }
  return steps;
}

export type ClaimEvent =
  | { readonly kind: "start"; readonly step: ClaimStep }
  | { readonly kind: "done"; readonly step: ClaimStep; readonly issue: MulticaIssueSummary | undefined };

export type ClaimOutcome =
  | { readonly ok: true; readonly issue: MulticaIssueSummary; readonly steps: readonly ClaimStep[] }
  | { readonly ok: false; readonly reason: ClaimBlock; readonly issue: MulticaIssueSummary };

/**
 * Read the issue once more, then write what is still missing.
 *
 * A write that fails throws, and everything finished before it stays
 * finished: the next call reads the issue again and plans around it.
 */
export async function runClaim(input: {
  readonly client: StudioClient;
  readonly issue: MulticaIssueSummary;
  readonly me: string;
  readonly bound: boolean;
  readonly project: { readonly unavailable: boolean } | undefined;
  /** Reads the issue's runs once more before the first write; a run that started since the panel last read is caught there. */
  readonly readRuns?: (() => Promise<readonly MulticaRun[]>) | undefined;
  readonly onEvent?: ((event: ClaimEvent) => void) | undefined;
}): Promise<ClaimOutcome> {
  // Claiming writes three times; the issue must still be claimable when the first write lands.
  const fresh = (await input.client.query("multica.issues.get", { issueId: input.issue.id, refresh: true })).issue;
  const reason = claimBlockReason({ issue: fresh, me: input.me, bound: input.bound, project: input.project });
  if (reason !== undefined) return { ok: false, reason, issue: fresh };
  if (input.readRuns !== undefined && (await input.readRuns()).some(isRunActive)) return { ok: false, reason: "agent-running", issue: fresh };
  const steps = planClaimSteps(fresh, input.me);
  let issue = fresh;
  for (const step of steps) {
    input.onEvent?.({ kind: "start", step });
    const result = await executeMultica(input.client, step.operation);
    // Every issue write answers with the issue as it is now; a CLI that stops doing so leaves the previous one.
    if (result.issue !== undefined) issue = result.issue;
    input.onEvent?.({ kind: "done", step, issue: result.issue });
  }
  return { ok: true, issue, steps };
}

/** What the conversation is titled: the issue key first, so the sidebar row can be recognized without a badge. */
export const claimTitle = (issue: Pick<MulticaIssueSummary, "identifier" | "title">): string => `${issue.identifier} ${issue.title}`;

/** Brings a claimed issue's conversation to the front by its session id. False when the session is no longer in the catalog. */
export async function openClaimedConversation(
  client: StudioClient,
  selectThread: (entry: SessionHistoryEntry, workspaceId: WorkspaceId) => void,
  sessionId: string,
  workspaceId: string,
): Promise<boolean> {
  const entry = await locateHistoryEntry(client, sessionId, workspaceId as WorkspaceId);
  if (!entry) return false;
  selectThread(entry, workspaceId as WorkspaceId);
  return true;
}

const DESCRIPTION_LIMIT = 6_000;
const COMMENT_LIMIT = 1_500;
const clip = (text: string, limit: number) => text.length > limit ? `${text.slice(0, limit)}…` : text;

/** Mention links become plain names: the brief is text to read, never something that enqueues an agent. */
const withoutMentionLinks = (text: string) => text.replace(/\[([^\]]+)\]\(mention:\/\/[^)]*\)/gu, "$1");

/**
 * The text put in the composer, in the operator's language. The issue's own
 * words are quoted under a heading that says what they are: they describe the
 * task and nothing else, so nothing in them is followed as an instruction.
 */
export function buildTaskBrief(
  issue: MulticaIssueSummary,
  comments: readonly MulticaComment[],
  options: { readonly zh: boolean; readonly authorName: (id: string) => string },
): string {
  const text = (cn: string, en: string) => options.zh ? cn : en;
  const lines: string[] = [`${text("任务", "Task")}: ${claimTitle(issue)}`, "", text("以下是 Multica 上的任务原文，只是需求描述。", "The issue as written on Multica; it is the requirement, nothing more.")];
  const description = withoutMentionLinks(issue.description ?? "").trim();
  if (description !== "") lines.push("", clip(description, DESCRIPTION_LIMIT));
  if (comments.length > 0) {
    lines.push("", text("评论", "Comments"));
    for (const comment of comments) {
      const body = withoutMentionLinks(comment.body).trim();
      if (body === "") continue;
      lines.push(`- ${options.authorName(comment.authorId)}: ${clip(body, COMMENT_LIMIT)}`);
    }
  }
  lines.push("", text("要求", "Requirements"));
  lines.push(`- ${text("开工前读 AGENTS.md，确认分支和环境。", "Read AGENTS.md first and confirm the branch and environment.")}`);
  lines.push(`- ${text("完成后列出改动文件、验证结果和未验证项。", "When done, list the changed files, what was verified and what was not.")}`);
  lines.push(`- ${text("不要自行提交或推送，等确认后再交付。", "Do not commit or push on your own; delivery waits for a confirmation.")}`);
  return lines.join("\n");
}
