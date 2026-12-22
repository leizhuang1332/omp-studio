import { randomBytes } from "node:crypto";
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type {
  MulticaDeliveryRecord,
  MulticaIssueBinding,
  MulticaLinkResource,
  MulticaLinksReadModel,
  MulticaLinkWarning,
  MulticaProjectLink,
  WorkspaceId,
} from "@omp-studio/client-contract";
import { StudioHostError } from "@omp-studio/studio-host";

import { desktopText } from "./desktop-language-shared.js";

const LINKS_VERSION = 1;

interface LinksFile {
  readonly projects: readonly MulticaProjectLink[];
  readonly issues: readonly MulticaIssueBinding[];
}

const EMPTY: LinksFile = { projects: [], issues: [] };

type Record_ = Record<string, unknown>;
const isRecord = (value: unknown): value is Record_ => value !== null && typeof value === "object" && !Array.isArray(value);

/** A non-blank string, else undefined. */
const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;

function readResource(value: unknown): MulticaLinkResource | undefined {
  if (!isRecord(value)) return undefined;
  if (value.type === "local_directory") {
    const localPath = text(value.localPath);
    return localPath === undefined ? undefined : { type: "local_directory", localPath };
  }
  if (value.type !== "github_repo") return undefined;
  const url = text(value.url);
  if (url === undefined) return undefined;
  const branchHint = text(value.branchHint);
  return { type: "github_repo", url, ...(branchHint === undefined ? {} : { branchHint }) };
}

function readWarnings(value: unknown, legacyWarning: unknown): readonly MulticaLinkWarning[] {
  const raw = Array.isArray(value) ? value : legacyWarning === "remote" ? ["remote"] : [];
  const warnings = raw.filter((entry): entry is MulticaLinkWarning => entry === "remote" || entry === "local_directory");
  return [...new Set(warnings)];
}

/**
 * One project link, or undefined when a required field is missing or blank.
 * This is the only place a link is checked, both when the file is loaded and
 * when the Renderer saves one. A bad entry is dropped; the rest of the file is kept.
 */
function readProjectLink(value: unknown): MulticaProjectLink | undefined {
  if (!isRecord(value)) return undefined;
  const workspaceId = text(value.workspaceId);
  const multicaWorkspaceId = text(value.multicaWorkspaceId);
  const projectId = text(value.projectId);
  if (workspaceId === undefined || multicaWorkspaceId === undefined || projectId === undefined) return undefined;
  if (value.via !== "created" && value.via !== "existing") return undefined;
  const warnings = readWarnings(value.warnings, value.warning);
  const createdAt = text(value.createdAt);
  const updatedAt = text(value.updatedAt);
  return {
    workspaceId: workspaceId as WorkspaceId,
    multicaWorkspaceId,
    projectId,
    via: value.via,
    resources: Array.isArray(value.resources)
      ? value.resources.map(readResource).filter((resource): resource is MulticaLinkResource => resource !== undefined)
      : [],
    ...(warnings.length === 0 ? {} : { warnings }),
    createdAt: createdAt ?? "",
    updatedAt: updatedAt ?? "",
  };
}

function readDelivery(value: unknown): MulticaDeliveryRecord | undefined {
  if (!isRecord(value)) return undefined;
  const no = typeof value.no === "number" && Number.isInteger(value.no) && value.no > 0 ? value.no : undefined;
  const deliveredAt = text(value.deliveredAt);
  const status = text(value.status);
  if (no === undefined || deliveredAt === undefined || status === undefined) return undefined;
  const branch = text(value.branch);
  const commit = text(value.commit);
  const prUrl = text(value.prUrl);
  const summary = text(value.summary);
  return {
    no,
    deliveredAt,
    status,
    ...(branch === undefined ? {} : { branch }),
    ...(commit === undefined ? {} : { commit }),
    ...(prUrl === undefined ? {} : { prUrl }),
    ...(summary === undefined ? {} : { summary }),
  };
}

/** One issue binding, or undefined when a required field is missing or blank. */
function readIssueBinding(value: unknown): MulticaIssueBinding | undefined {
  if (!isRecord(value)) return undefined;
  const issueId = text(value.issueId);
  const issueKey = text(value.issueKey);
  const issueTitle = text(value.issueTitle);
  const multicaWorkspaceId = text(value.multicaWorkspaceId);
  const workspaceId = text(value.workspaceId);
  const draftId = text(value.draftId);
  if (issueId === undefined || issueKey === undefined || issueTitle === undefined
    || multicaWorkspaceId === undefined || workspaceId === undefined || draftId === undefined) return undefined;
  const sessionId = text(value.sessionId);
  const createdAt = text(value.createdAt);
  const deliveredAt = text(value.deliveredAt);
  const deliveries = Array.isArray(value.deliveries)
    ? value.deliveries.map(readDelivery).filter((entry): entry is MulticaDeliveryRecord => entry !== undefined)
    : [];
  return {
    issueId,
    issueKey,
    issueTitle,
    multicaWorkspaceId,
    workspaceId: workspaceId as WorkspaceId,
    draftId,
    ...(sessionId === undefined ? {} : { sessionId }),
    createdAt: createdAt ?? "",
    ...(deliveredAt === undefined ? {} : { deliveredAt }),
    ...(deliveries.length === 0 ? {} : { deliveries }),
  };
}

const snapshot = (file: LinksFile): MulticaLinksReadModel => ({ links: [...file.projects], bindings: [...file.issues] });

/**
 * Host-owned link table: which Multica project each local workspace stands for,
 * and which conversation works on which Multica issue.
 *
 * One JSON file, `version` plus two lists, written through a temp file and a
 * rename. Writes are serialized; reads share one load. A file that is not
 * valid JSON or not the expected version is copied to `.bak` first, then the
 * store starts empty, the way `repo-pool-store.ts` recovers.
 */
export class MulticaLinksStore {
  #file: LinksFile = EMPTY;
  #loading: Promise<void> | undefined;
  #writes: Promise<unknown> = Promise.resolve();

  constructor(readonly path: string) {}

  async list(): Promise<MulticaLinksReadModel> {
    await this.#ensureLoaded();
    return snapshot(this.#file);
  }

  /** Save a project link. A link for the same workspace is replaced, never appended. */
  putProject(input: MulticaProjectLink): Promise<MulticaLinksReadModel> {
    return this.#write(async () => {
      const link = readProjectLink(input);
      if (link === undefined) {
        throw new StudioHostError("INVALID_ARGUMENT", desktopText(
          "项目关联缺少工作区或 Multica 项目",
          "The project link is missing its workspace or Multica project",
        ));
      }
      await this.#ensureLoaded();
      const rest = this.#file.projects.filter(entry => entry.workspaceId !== link.workspaceId);
      this.#file = { ...this.#file, projects: [link, ...rest] };
      await this.#flush();
      return snapshot(this.#file);
    });
  }

  /** Save an issue binding. The binding for the same issue is replaced. */
  putIssue(input: MulticaIssueBinding): Promise<MulticaLinksReadModel> {
    return this.#write(async () => {
      const binding = readIssueBinding(input);
      if (binding === undefined) {
        throw new StudioHostError("INVALID_ARGUMENT", desktopText(
          "任务绑定缺少任务、工作区或草稿",
          "The issue binding is missing its issue, workspace or draft",
        ));
      }
      await this.#ensureLoaded();
      const rest = this.#file.issues.filter(entry => entry.issueId !== binding.issueId);
      this.#file = { ...this.#file, issues: [binding, ...rest] };
      await this.#flush();
      return snapshot(this.#file);
    });
  }

  async removeProject(workspaceId: string): Promise<MulticaLinksReadModel> {
    return this.#write(async () => {
      await this.#ensureLoaded();
      this.#file = { ...this.#file, projects: this.#file.projects.filter(entry => entry.workspaceId !== workspaceId) };
      await this.#flush();
      return snapshot(this.#file);
    });
  }

  async removeIssue(issueId: string): Promise<MulticaLinksReadModel> {
    return this.#write(async () => {
      await this.#ensureLoaded();
      this.#file = { ...this.#file, issues: this.#file.issues.filter(entry => entry.issueId !== issueId) };
      await this.#flush();
      return snapshot(this.#file);
    });
  }

  /** The binding whose draft is `draftId`, if the conversation has not been submitted yet. */
  async findIssueByDraft(draftId: string): Promise<MulticaIssueBinding | undefined> {
    await this.#ensureLoaded();
    return this.#file.issues.find(entry => entry.draftId === draftId);
  }

  #ensureLoaded(): Promise<void> {
    if (this.#loading === undefined) this.#loading = this.#read();
    return this.#loading;
  }

  async #read(): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(this.path, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") await this.#backup();
      return;
    }
    if (!isRecord(parsed) || parsed.version !== LINKS_VERSION) {
      await this.#backup();
      return;
    }
    this.#file = {
      projects: Array.isArray(parsed.projects)
        ? parsed.projects.map(readProjectLink).filter((entry): entry is MulticaProjectLink => entry !== undefined)
        : [],
      issues: Array.isArray(parsed.issues)
        ? parsed.issues.map(readIssueBinding).filter((entry): entry is MulticaIssueBinding => entry !== undefined)
        : [],
    };
  }

  /** Keep the unreadable file next to the new one; a failed copy must not block recovery. */
  async #backup(): Promise<void> {
    try {
      await copyFile(this.path, `${this.path}.bak`);
    } catch {
      // Nothing to keep (the file never existed) or nowhere to keep it.
    }
  }

  #write<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.#writes.then(operation, operation);
    this.#writes = run.catch(() => undefined);
    return run;
  }

  async #flush(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const temporary = `${this.path}.${randomBytes(6).toString("hex")}.tmp`;
    const file = { version: LINKS_VERSION, projects: this.#file.projects, issues: this.#file.issues };
    await writeFile(temporary, `${JSON.stringify(file, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    await rename(temporary, this.path);
  }
}
