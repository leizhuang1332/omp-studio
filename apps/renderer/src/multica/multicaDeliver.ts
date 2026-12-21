import type { GitRepositoryReadModel, MulticaOperation, MulticaPullRequest } from "@omp-studio/client-contract";

/**
 * Delivering a claimed issue: what is still missing before the result goes
 * back to Multica, and the writes that report it.
 */

export type DeliverCheck = "committed" | "pushed" | "merge-request";
export type DeliverChecklist = Readonly<Record<DeliverCheck, boolean>>;

export const DELIVER_CHECKS: readonly DeliverCheck[] = ["committed", "pushed", "merge-request"];

/** Read off the repository and the issue's pull requests. A repository that has not been read counts as nothing done. */
export function deliverChecks(input: {
  readonly repository: GitRepositoryReadModel | undefined;
  readonly pullRequests: readonly MulticaPullRequest[] | undefined;
}): DeliverChecklist {
  const repository = input.repository;
  return {
    committed: repository !== undefined && repository.changes.length === 0,
    pushed: repository !== undefined && repository.upstream !== undefined && repository.ahead === 0,
    "merge-request": (input.pullRequests?.length ?? 0) > 0,
  };
}

export const mergeRequestTitle = (issue: { readonly identifier: string; readonly title: string }): string => `${issue.identifier}: ${issue.title}`;

/** `git@host:group/repo.git` and `https://host/group/repo.git` both become `https://host/group/repo`. */
export function remoteWebUrl(remote: string | undefined): string | undefined {
  if (!remote) return undefined;
  const ssh = /^git@([^:/]+)[:/](.+?)(?:\.git)?\/?$/u.exec(remote);
  if (ssh) return `https://${ssh[1]}/${ssh[2]}`;
  const web = /^(https?:\/\/[^/]+)\/(.+?)(?:\.git)?\/?$/u.exec(remote);
  return web ? `${web[1]}/${web[2]}` : undefined;
}

/**
 * Where the forge opens a merge request for `branch`.
 *
 * GitHub takes a compare page and lets the user pick the base. Everything
 * else gets GitLab's new-merge-request page with the source branch filled in:
 * GitHub is the one host that can be told apart by name, and a self-hosted
 * GitLab (the common case inside a company) cannot.
 */
export function newMergeRequestUrl(webUrl: string, branch: string): string {
  const base = webUrl.replace(/\/$/u, "");
  let github = false;
  try {
    const host = new URL(base).host.toLowerCase();
    github = host === "github.com" || host.endsWith(".github.com");
  } catch {
    github = false;
  }
  return github ? `${base}/compare` : `${base}/-/merge_requests/new?merge_request[source_branch]=${encodeURIComponent(branch)}`;
}

export const DELIVER_STATUSES = ["in_review", "blocked", "in_progress"] as const;
export type DeliverStatus = (typeof DELIVER_STATUSES)[number];

/** The writes, in order. A missing merge request costs nothing here: Multica links it by the issue key when it exists. */
export function deliverSteps(issueId: string, input: { readonly comment: string; readonly status: DeliverStatus }): MulticaOperation[] {
  const steps: MulticaOperation[] = [];
  const comment = input.comment.trim();
  if (comment !== "") steps.push({ kind: "issue.comment.add", issueId, body: comment });
  steps.push({ kind: "issue.status", issueId, status: input.status, noStart: true });
  return steps;
}
