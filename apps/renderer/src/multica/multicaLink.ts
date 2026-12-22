import type {
  GitRemoteRecord,
  MulticaLinkResource,
  MulticaLinkWarning,
  MulticaLinkWriteInput,
  MulticaLinksReadModel,
  MulticaOperation,
  MulticaOperationResult,
  MulticaProject,
  MulticaProjectLink,
  StudioClient,
  WorkspaceId,
} from "@omp-studio/client-contract";
import { waitReceipt } from "../hostError";

/**
 * Linking a local project to a Multica project, as plain steps.
 *
 * Every step is one Multica CLI write and each is safe to run again. A link is
 * saved even when attaching the remote fails: the project then exists on
 * Multica, and the badge offers a retry of that single call.
 */

export type GitHubLinkResource = Extract<MulticaLinkResource, { type: "github_repo" }>;

/** The remote a link attaches: `origin` when there is one, else the first remote with a URL. */
export function detectLinkResource(remotes: readonly GitRemoteRecord[] | undefined, branch: string | undefined): GitHubLinkResource | undefined {
  const remote = remotes?.find(entry => entry.name === "origin") ?? remotes?.find(entry => entry.fetchUrl !== "" || entry.pushUrl !== "");
  const url = remote?.fetchUrl || remote?.pushUrl;
  if (!remote || !url) return undefined;
  return { type: "github_repo", url, ...(branch ? { branchHint: branch } : {}) };
}

/**
 * A project in the Multica workspace that already has the local project's
 * name. Multica does not dedupe titles, so this check is the only thing
 * standing between a second click and a second project.
 */
export function findDuplicateProject(projects: readonly MulticaProject[], title: string): MulticaProject | undefined {
  const wanted = title.trim().toLowerCase();
  if (wanted === "") return undefined;
  return projects.find(project => project.name.trim().toLowerCase() === wanted);
}

/** How many issues of a project are neither done nor cancelled, from the two counts the list read model carries. */
export function openIssueCount(project: Pick<MulticaProject, "issueCount" | "doneCount">): number {
  return Math.max(0, project.issueCount - project.doneCount);
}

/** The project page in the embedded Multica page, shaped like the issue link the panel already builds. */
export function multicaProjectUrl(appUrl: string | null | undefined, workspaceSlug: string | undefined, projectId: string): string | undefined {
  if (!appUrl || !workspaceSlug) return undefined;
  return `${appUrl.replace(/\/$/u, "")}/${encodeURIComponent(workspaceSlug)}/projects/${encodeURIComponent(projectId)}`;
}

export async function executeMultica(client: StudioClient, operation: MulticaOperation): Promise<MulticaOperationResult> {
  const handle = await client.command("multica.execute", operation);
  return waitReceipt<MulticaOperationResult>(client, handle.requestId, 90_000);
}

/** A failure the flow recognizes by itself; the caller names it in the current language. */
export class MulticaLinkError extends Error {
  constructor(readonly code: "noProject" | "noResource") {
    super(code);
    this.name = "MulticaLinkError";
  }
}

export type LinkMode = "create" | "existing";
export type LinkStep = "creating" | "attaching";

function resourceWarning(resource: MulticaLinkResource): MulticaLinkWarning {
  return resource.type === "local_directory" ? "local_directory" : "remote";
}

async function attachResource(client: StudioClient, projectId: string, resource: MulticaLinkResource): Promise<void> {
  if (resource.type === "local_directory") {
    await executeMultica(client, { kind: "project.resource.add", projectId, type: "local_directory", localPath: resource.localPath });
    return;
  }
  await executeMultica(client, {
    kind: "project.resource.add",
    projectId,
    url: resource.url,
    ...(resource.branchHint === undefined ? {} : { defaultBranchHint: resource.branchHint }),
  });
}

export interface LinkProjectInput {
  readonly client: StudioClient;
  readonly mode: LinkMode;
  readonly workspaceId: WorkspaceId;
  readonly multicaWorkspaceId: string;
  /** `create`: the new project's title. */
  readonly title?: string | undefined;
  /** `existing`: the project to link to. */
  readonly project?: MulticaProject | undefined;
  readonly resource?: MulticaLinkResource | undefined;
  /** Absolute local directory to attach as a `local_directory` resource, on create and on existing links. */
  readonly localPath?: string | undefined;
  /** `existing`: also attach the local remote to that project. */
  readonly attachRemote?: boolean | undefined;
  /** Persists the link through the links store, so every reader sees it. */
  readonly save: (input: MulticaLinkWriteInput) => Promise<MulticaLinksReadModel>;
  readonly onStep?: ((step: LinkStep) => void) | undefined;
}

export interface LinkProjectResult {
  readonly link: MulticaProjectLink;
  /** Set when one or more resources did not attach; the link is still saved. */
  readonly warnings?: readonly MulticaLinkWarning[];
}

export async function linkProject(input: LinkProjectInput): Promise<LinkProjectResult> {
  const { client } = input;
  const now = new Date().toISOString();
  let projectId: string;
  let via: "created" | "existing";
  if (input.mode === "create") {
    const title = (input.title ?? "").trim();
    if (title === "") throw new MulticaLinkError("noProject");
    input.onStep?.("creating");
    // The project is created with its title alone. Resources go in through
    // their own calls, which are also the ones that carry hints.
    const result = await executeMultica(client, { kind: "project.create", title });
    if (!result.project) throw new MulticaLinkError("noProject");
    projectId = result.project.id;
    via = "created";
  } else {
    if (!input.project) throw new MulticaLinkError("noProject");
    projectId = input.project.id;
    via = "existing";
  }

  const localPath = input.localPath?.trim() ?? "";
  const localResource: MulticaLinkResource | undefined = localPath === "" ? undefined : { type: "local_directory", localPath };
  const resources: MulticaLinkResource[] = [
    ...(input.resource ? [input.resource] : []),
    ...(localResource ? [localResource] : []),
  ];
  const toAttach: MulticaLinkResource[] = [
    ...(input.resource && (input.mode === "create" || input.attachRemote === true) ? [input.resource] : []),
    ...(localResource ? [localResource] : []),
  ];
  const warnings: MulticaLinkWarning[] = [];
  if (toAttach.length > 0) {
    input.onStep?.("attaching");
    for (const resource of toAttach) {
      try {
        await attachResource(client, projectId, resource);
      } catch {
        // The project exists and the link will be saved; only this resource is
        // missing. That is worth a retry, not a rollback.
        warnings.push(resourceWarning(resource));
      }
    }
  }

  const link: MulticaProjectLink = {
    workspaceId: input.workspaceId,
    multicaWorkspaceId: input.multicaWorkspaceId,
    projectId,
    via,
    resources,
    ...(warnings.length === 0 ? {} : { warnings }),
    createdAt: now,
    updatedAt: now,
  };
  await input.save({ kind: "project", ...link });
  return { link, ...(warnings.length === 0 ? {} : { warnings }) };
}

/** Run only the resource attaches that failed last time, then clear those warnings. Nothing else is repeated. */
export async function retryLinkResources(
  client: StudioClient,
  link: MulticaProjectLink,
  save: (input: MulticaLinkWriteInput) => Promise<MulticaLinksReadModel>,
): Promise<MulticaProjectLink> {
  const missing = new Set(link.warnings ?? []);
  const failed = link.resources.filter(resource => missing.has(resourceWarning(resource)));
  if (failed.length === 0) throw new MulticaLinkError("noResource");
  const remaining: MulticaLinkWarning[] = [];
  let firstError: unknown;
  for (const resource of failed) {
    try {
      await attachResource(client, link.projectId, resource);
    } catch (error) {
      firstError ??= error;
      remaining.push(resourceWarning(resource));
    }
  }
  if (remaining.length === failed.length) throw firstError;
  // Built field by field on purpose: a spread would carry the old warnings along.
  const next: MulticaProjectLink = {
    workspaceId: link.workspaceId,
    multicaWorkspaceId: link.multicaWorkspaceId,
    projectId: link.projectId,
    via: link.via,
    resources: link.resources,
    ...(remaining.length === 0 ? {} : { warnings: remaining }),
    createdAt: link.createdAt,
    updatedAt: new Date().toISOString(),
  };
  await save({ kind: "project", ...next });
  return next;
}
