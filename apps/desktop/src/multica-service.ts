import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";

import type {
  CommandRequestId,
  MulticaAgent,
  MulticaComment,
  MulticaIssuePage,
  MulticaIssueListInput,
  MulticaIssueSummary,
  MulticaLabel,
  MulticaMember,
  MulticaOperation,
  MulticaOperationResult,
  MulticaProject,
  MulticaPullRequest,
  MulticaReaction,
  MulticaRun,
  MulticaRunMessage,
  MulticaRuntimeInfo,
  MulticaSettings,
  MulticaSettingsPatch,
  MulticaSquad,
  MulticaStatusReadModel,
  MulticaSubscriber,
  MulticaWorkspace,
} from "@omp-studio/client-contract";
import type { HostMulticaService } from "@omp-studio/host-client-api";
import { StudioHostError } from "@omp-studio/studio-host";

import { desktopText } from "./desktop-language-shared.js";
import { readMulticaLocalConfig, type MulticaLocalConfig } from "./multica-app-url.js";
import { MulticaCli } from "./multica-cli.js";
import { MulticaLinksStore } from "./multica-links-store.js";
import { HostProcessRunner } from "./git-process.js";

const SETTINGS_VERSION = 1;

const DEFAULT_SETTINGS: MulticaSettings = Object.freeze({
  autoClaim: false,
  claimApprovalMode: "write",
  claimMaxConcurrent: 1,
  claimPollSeconds: 15,
  claimTimeoutMinutes: 120,
});

class MulticaSettingsStore {
  #loaded = false;
  #last: MulticaSettings = DEFAULT_SETTINGS;

  constructor(readonly path: string) {}

  get last(): MulticaSettings {
    return this.#last;
  }

  async get(): Promise<MulticaSettings> {
    await this.#load();
    return this.#last;
  }

  async patch(patch: MulticaSettingsPatch): Promise<MulticaSettings> {
    await this.#load();
    const next: Record<string, unknown> = { ...this.#last };
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) next[key] = value;
    }
    this.#last = normalizeSettings(next);
    await this.#write();
    return this.#last;
  }

  async #load(): Promise<void> {
    if (this.#loaded) return;
    this.#loaded = true;
    try {
      const parsed: unknown = JSON.parse(await readFile(this.path, "utf8"));
      if (parsed !== null && typeof parsed === "object" && (parsed as { version?: unknown }).version === SETTINGS_VERSION) {
        const settings = (parsed as { settings?: unknown }).settings;
        if (settings !== null && typeof settings === "object" && !Array.isArray(settings)) {
          this.#last = normalizeSettings(settings as Record<string, unknown>);
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  async #write(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const temporary = `${this.path}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(temporary, `${JSON.stringify({ version: SETTINGS_VERSION, settings: this.#last }, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    await rename(temporary, this.path);
  }
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function normalizeSettings(raw: Record<string, unknown>): MulticaSettings {
  const base = DEFAULT_SETTINGS;
  const number = (key: keyof MulticaSettings, fallback: number, minimum: number): number => {
    const value = raw[key];
    return typeof value === "number" && Number.isFinite(value) && value >= minimum ? value : fallback;
  };
  const approval = raw.claimApprovalMode;
  return {
    ...(optionalString(raw.appUrl) === undefined ? {} : { appUrl: optionalString(raw.appUrl)! }),
    ...(optionalString(raw.cliPath) === undefined ? {} : { cliPath: optionalString(raw.cliPath)! }),
    ...(optionalString(raw.workspaceId) === undefined ? {} : { workspaceId: optionalString(raw.workspaceId)! }),
    ...(optionalString(raw.claimAgentId) === undefined ? {} : { claimAgentId: optionalString(raw.claimAgentId)! }),
    ...(optionalString(raw.claimWorkspacePath) === undefined ? {} : { claimWorkspacePath: optionalString(raw.claimWorkspacePath)! }),
    autoClaim: raw.autoClaim === true,
    claimApprovalMode: approval === "yolo" || approval === "write" || approval === "always-ask" || approval === "always-ask-cached" ? approval : base.claimApprovalMode,
    claimMaxConcurrent: number("claimMaxConcurrent", base.claimMaxConcurrent, 1),
    claimPollSeconds: number("claimPollSeconds", base.claimPollSeconds, 5),
    claimTimeoutMinutes: number("claimTimeoutMinutes", base.claimTimeoutMinutes, 1),
  };
}

interface RawIssue {
  readonly id?: unknown;
  readonly identifier?: unknown;
  readonly number?: unknown;
  readonly title?: unknown;
  readonly status?: unknown;
  readonly priority?: unknown;
  readonly description?: unknown;
  readonly project_id?: unknown;
  readonly assignee_id?: unknown;
  readonly assignee_type?: unknown;
  readonly parent_issue_id?: unknown;
  readonly created_at?: unknown;
  readonly updated_at?: unknown;
  readonly start_date?: unknown;
  readonly due_date?: unknown;
  readonly labels?: unknown;
  readonly metadata?: unknown;
  readonly creator_id?: unknown;
  readonly creator_type?: unknown;
  readonly owner_id?: unknown;
  readonly position?: unknown;
  readonly workspace_id?: unknown;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new StudioHostError("INTERNAL_ERROR", desktopText(
      `Multica 返回的 issue 缺少 ${field}；CLI 版本可能已变化`,
      `The Multica issue is missing ${field}; the CLI output may have changed`,
    ));
  }
  return value;
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** One project from the CLI, or undefined when it carries no id. */
function mapProject(raw: Record<string, unknown>, fallbackWorkspaceId: string | undefined): MulticaProject | undefined {
  const id = optionalString(raw.id);
  if (id === undefined) return undefined;
  return {
    id,
    name: optionalString(raw.title) ?? id,
    status: optionalString(raw.status) ?? "",
    priority: optionalString(raw.priority) ?? "none",
    issueCount: typeof raw.issue_count === "number" ? raw.issue_count : 0,
    doneCount: typeof raw.done_count === "number" ? raw.done_count : 0,
    updatedAt: optionalString(raw.updated_at) ?? "",
    workspaceId: optionalString(raw.workspace_id) ?? fallbackWorkspaceId ?? "",
  };
}

/**
 * Multica answers 409 when the resource is already on the project. The CLI
 * renders it as "Request conflict: this resource is already attached to the
 * project" (the lead-in is localized, the server message is not), so the
 * server's words are what can be recognized.
 */
function isAlreadyAttached(error: unknown): boolean {
  return error instanceof StudioHostError && /already\s+attached/iu.test(error.message);
}

/** Whether the project already carries this exact resource. The CLI's 409 text varies, so the list is the fact. */
function resourceMatches(raw: unknown, target: { readonly type: "local_directory"; readonly localPath: string } | { readonly type: "github_repo"; readonly url: string }): boolean {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return false;
  const entry = raw as Record<string, unknown>;
  if (entry.resource_type !== target.type) return false;
  const ref = entry.resource_ref;
  if (ref === null || typeof ref !== "object" || Array.isArray(ref)) return false;
  const payload = ref as Record<string, unknown>;
  if (target.type === "local_directory") {
    if (typeof payload.local_path !== "string") return false;
    const clean = (value: string) => value.trim().replace(/[\\/]+$/u, "");
    const left = clean(payload.local_path);
    const right = clean(target.localPath);
    return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
  }
  return typeof payload.url === "string" && payload.url.trim() === target.url.trim();
}

function mapLabel(value: unknown): MulticaLabel | undefined {
  if (typeof value === "string" && value.length > 0) return { id: value };
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const id = optionalString(record.id);
  if (id === undefined) return undefined;
  return {
    id,
    ...(optionalString(record.name) === undefined ? {} : { name: optionalString(record.name)! }),
    ...(optionalString(record.color) === undefined ? {} : { color: optionalString(record.color)! }),
  };
}

function mapMetadata(value: unknown): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function mapIssue(raw: RawIssue): MulticaIssueSummary {
  const labels = Array.isArray(raw.labels) ? raw.labels.map(mapLabel).filter((label): label is MulticaLabel => label !== undefined) : [];
  return {
    id: requiredString(raw.id, "id"),
    identifier: requiredString(raw.identifier, "identifier"),
    number: typeof raw.number === "number" ? raw.number : 0,
    title: requiredString(raw.title, "title"),
    status: requiredString(raw.status, "status"),
    priority: typeof raw.priority === "string" ? raw.priority : "none",
    description: nullableString(raw.description),
    projectId: nullableString(raw.project_id),
    assigneeId: nullableString(raw.assignee_id),
    assigneeType: nullableString(raw.assignee_type),
    parentIssueId: nullableString(raw.parent_issue_id),
    createdAt: typeof raw.created_at === "string" ? raw.created_at : "",
    updatedAt: typeof raw.updated_at === "string" ? raw.updated_at : "",
    startDate: nullableString(raw.start_date),
    dueDate: nullableString(raw.due_date),
    labels,
    metadata: mapMetadata(raw.metadata),
    creatorId: nullableString(raw.creator_id),
    creatorType: nullableString(raw.creator_type),
    ownerId: nullableString(raw.owner_id),
    position: typeof raw.position === "number" ? raw.position : 0,
    workspaceId: nullableString(raw.workspace_id),
  };
}

function mapIssuePage(raw: { readonly issues?: unknown; readonly total?: unknown; readonly has_more?: unknown; readonly offset?: unknown }): MulticaIssuePage {
  const items = Array.isArray(raw.issues) ? raw.issues.map(issue => mapIssue(issue as RawIssue)) : [];
  const offset = typeof raw.offset === "number" ? raw.offset : 0;
  const total = typeof raw.total === "number" ? raw.total : items.length;
  const hasMore = raw.has_more === true;
  return { items, total, hasMore, nextOffset: offset + items.length };
}

function mapReactions(value: unknown): readonly MulticaReaction[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(entry => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return [];
    const record = entry as Record<string, unknown>;
    const emoji = optionalString(record.emoji) ?? optionalString(record.content) ?? "";
    const count = typeof record.count === "number" ? record.count : Array.isArray(record.user_ids) ? record.user_ids.length : 1;
    return emoji === "" || count <= 0 ? [] : [{ emoji, count }];
  });
}

function mapComment(raw: Record<string, unknown>): MulticaComment {
  const resolvedAt = nullableString(raw.resolved_at);
  const reactions = mapReactions(raw.reactions);
  return {
    id: requiredString(raw.id, "id"),
    parentId: nullableString(raw.parent_id),
    authorId: typeof raw.author_id === "string" ? raw.author_id : "",
    authorType: typeof raw.author_type === "string" ? raw.author_type : "",
    body: typeof raw.content === "string" ? raw.content : typeof raw.body === "string" ? raw.body : "",
    sourceTaskId: nullableString(raw.source_task_id),
    createdAt: typeof raw.created_at === "string" ? raw.created_at : "",
    updatedAt: typeof raw.updated_at === "string" ? raw.updated_at : typeof raw.created_at === "string" ? raw.created_at : "",
    replyCount: typeof raw.reply_count === "number" ? raw.reply_count : 0,
    type: optionalString(raw.type) ?? "comment",
    resolved: raw.resolved === true || resolvedAt !== null,
    resolvedAt,
    resolvedById: nullableString(raw.resolved_by_id),
    resolvedByType: nullableString(raw.resolved_by_type),
    reactions,
  };
}

function mapLabelList(raw: unknown): MulticaLabel[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(mapLabel).filter((label): label is MulticaLabel => label !== undefined);
}

function mapPullRequest(raw: Record<string, unknown>): MulticaPullRequest | undefined {
  const url = optionalString(raw.url) ?? optionalString(raw.html_url) ?? optionalString(raw.pr_url);
  const id = optionalString(raw.id) ?? optionalString(raw.pr_id) ?? url;
  if (id === undefined) return undefined;
  return {
    id,
    number: typeof raw.number === "number" ? raw.number : typeof raw.pr_number === "number" ? raw.pr_number : 0,
    title: optionalString(raw.title) ?? optionalString(raw.pr_title) ?? id,
    url: url ?? "",
    state: optionalString(raw.state) ?? optionalString(raw.status) ?? "",
    repository: optionalString(raw.repository) ?? optionalString(raw.repo) ?? optionalString(raw.repo_full_name) ?? null,
    branch: optionalString(raw.branch) ?? optionalString(raw.head_branch) ?? null,
    draft: raw.draft === true || raw.is_draft === true,
  };
}

function mapSubscriber(raw: Record<string, unknown>): MulticaSubscriber | undefined {
  const userId = optionalString(raw.user_id);
  if (userId === undefined) return undefined;
  return {
    userId,
    userType: optionalString(raw.user_type) ?? "",
    reason: optionalString(raw.reason) ?? "",
    createdAt: typeof raw.created_at === "string" ? raw.created_at : "",
  };
}

export interface DesktopMulticaServiceOptions {
  readonly stateRoot: string;
  readonly runner?: HostProcessRunner;
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly readText?: (path: string) => Promise<string>;
  readonly now?: () => number;
}

export interface DesktopMulticaService extends HostMulticaService {
  dispose(): void;
}

/** Read TTLs; short enough that external edits converge, long enough to skip repeat CLI spawns. */
const CACHE_TTL = {
  list: 20_000,
  detail: 20_000,
  config: 60_000,
  catalog: 300_000,
  status: 30_000,
  localConfig: 30_000,
} as const;

const CACHE_CAPACITY = 64;

/**
 * `run-messages` prints every message as pretty JSON. A measured 40-minute run
 * emitted 12,359 messages, 5.0 MB, about 2 KB/s, so 64 MiB covers many hours; a
 * shorter cap is the 4 MiB default and cuts a long run off mid-transfer.
 */
const RUN_MESSAGES_OUTPUT_LIMIT = 64 * 1024 * 1024;

interface CacheEntry {
  readonly value: unknown;
  readonly expiresAt: number;
}

/**
 * Bounded TTL cache with in-flight coalescing and prefix invalidation.
 * Writes and explicit refresh bypass and re-populate it; failures are never cached.
 */
class MulticaReadCache {
  readonly #entries = new Map<string, CacheEntry>();
  readonly #inflight = new Map<string, Promise<unknown>>();
  readonly #generation = new Map<string, number>();

  constructor(private readonly capacity: number, private readonly now: () => number) {}

  async read<T>(key: string, ttlMs: number, refresh: boolean, load: () => Promise<T>): Promise<T> {
    if (!refresh) {
      const hit = this.#entries.get(key);
      if (hit !== undefined && hit.expiresAt > this.now()) {
        // Refresh LRU order.
        this.#entries.delete(key);
        this.#entries.set(key, hit);
        return hit.value as T;
      }
      if (hit !== undefined) this.#entries.delete(key);
      const pending = this.#inflight.get(key);
      if (pending !== undefined) return await pending as T;
    } else {
      this.#bump(key);
    }
    const generation = this.#generation.get(key) ?? 0;
    const promise = (async () => {
      const value = await load();
      if ((this.#generation.get(key) ?? 0) === generation) this.#store(key, value, ttlMs);
      return value;
    })();
    if (refresh || !this.#inflight.has(key)) this.#inflight.set(key, promise);
    const cleanup = () => { if (this.#inflight.get(key) === promise) this.#inflight.delete(key); };
    promise.then(cleanup, cleanup);
    return await promise;
  }

  put<T>(key: string, value: T, ttlMs: number): void {
    this.#bump(key);
    this.#store(key, value, ttlMs);
  }

  invalidate(prefix: string): void {
    for (const key of [...this.#entries.keys()]) if (key.startsWith(prefix)) this.#entries.delete(key);
    for (const key of [...this.#inflight.keys()]) {
      if (!key.startsWith(prefix)) continue;
      this.#bump(key);
      this.#inflight.delete(key);
    }
  }

  clear(): void {
    this.#entries.clear();
    this.#inflight.clear();
    this.#generation.clear();
  }

  #store(key: string, value: unknown, ttlMs: number): void {
    this.#entries.delete(key);
    this.#entries.set(key, { value, expiresAt: this.now() + ttlMs });
    while (this.#entries.size > this.capacity) {
      const oldest = this.#entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.#entries.delete(oldest);
    }
  }

  #bump(key: string): void {
    this.#generation.set(key, (this.#generation.get(key) ?? 0) + 1);
  }
}

function issueListKey(workspaceId: string | undefined, input: MulticaIssueListInput): string {
  const filters = JSON.stringify({
    status: input.status ?? null,
    assigneeId: input.assigneeId ?? null,
    projectId: input.projectId ?? null,
    priority: input.priority ?? null,
    metadata: Object.entries(input.metadata ?? {}).sort(([left], [right]) => left.localeCompare(right)),
    search: input.search?.trim() || null,
    limit: input.limit ?? 50,
    offset: input.offset ?? 0,
  });
  return `issues:${workspaceId ?? ""}:${filters}`;
}

/** Host-owned Multica adapter: CLI reads/writes plus panel settings. */
export function createDesktopMulticaService(options: DesktopMulticaServiceOptions): DesktopMulticaService {
  const dir = join(options.stateRoot, "multica");
  const store = new MulticaSettingsStore(join(dir, "settings.json"));
  const links = new MulticaLinksStore(join(dir, "links.json"));
  const runner = options.runner ?? new HostProcessRunner();
  const env = options.env ?? process.env;
  const home = options.home;
  const now = options.now ?? Date.now;
  const cache = new MulticaReadCache(CACHE_CAPACITY, now);
  const active = new Set<CommandRequestId>();
  let localCache: { readonly at: number; readonly value: MulticaLocalConfig } | undefined;

  const cli = new MulticaCli({
    runner,
    workDir: join(dir, "work"),
    cliPath: () => store.last.cliPath,
    env,
    ...(home === undefined ? {} : { home }),
  });

  const localConfig = async (refresh = false): Promise<MulticaLocalConfig> => {
    const time = now();
    if (!refresh && localCache !== undefined && time - localCache.at < CACHE_TTL.localConfig) return localCache.value;
    const value = await readMulticaLocalConfig({
      env,
      ...(home === undefined ? {} : { home }),
      ...(options.readText === undefined ? {} : { readText: options.readText }),
    });
    localCache = { at: time, value };
    return value;
  };

  const context = async (workspaceId?: string): Promise<{ workspaceId?: string; appUrl: string | null }> => {
    const [settings, local] = await Promise.all([store.get(), localConfig()]);
    const effective = workspaceId ?? settings.workspaceId ?? local.workspaceId;
    return {
      ...(effective === undefined ? {} : { workspaceId: effective }),
      appUrl: settings.appUrl ?? local.appUrl.url,
    };
  };

  const read = async <T>(args: ReadonlyArray<string>, workspaceId?: string): Promise<T> =>
    cli.json<T>(args, workspaceId === undefined ? {} : { workspaceId });

  const write = async (args: ReadonlyArray<string>, workspaceId: string | undefined, requestId: CommandRequestId, phase: string): Promise<string> => {
    active.add(requestId);
    try {
      return await cli.run(args, { ...(workspaceId === undefined ? {} : { workspaceId }), write: true, requestId, phase });
    } finally {
      active.delete(requestId);
    }
  };

  const isHttpUrl = (value: string): boolean => {
    try {
      const parsed = new URL(value);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  };

  const issueKey = (issueId: string): string => `issue:${issueId}`;

  const invalidateIssue = (issueId: string, extra: { project?: boolean } = {}): void => {
    cache.invalidate(issueKey(issueId));
    cache.invalidate(`comments:${issueId}:`);
    cache.invalidate(`issue-labels:${issueId}`);
    cache.invalidate(`subscribers:${issueId}`);
    cache.invalidate(`pull-requests:${issueId}`);
    cache.invalidate(`runs:${issueId}`);
    cache.invalidate(`run-messages:${issueId}:`);
    cache.invalidate("issues:");
    if (extra.project === true) cache.invalidate("projects:");
  };

  const refreshIssue = async (issueId: string, workspaceId: string | undefined): Promise<MulticaIssueSummary> => {
    const raw = await cli.json<RawIssue>(["issue", "get", issueId], workspaceId === undefined ? {} : { workspaceId });
    const issue = mapIssue(raw);
    cache.put(issueKey(issueId), { issue }, CACHE_TTL.detail);
    return issue;
  };

  const service: DesktopMulticaService = {
    appUrl: async () => {
      const settings = await store.get();
      const local = await localConfig();
      const override = settings.appUrl?.trim();
      if (override === undefined || override === "") return local.appUrl;
      return isHttpUrl(override)
        ? { url: override, source: "settings" }
        : { url: null, source: null, error: desktopText("设置中的 Multica 地址不是 http(s)", "The Multica URL in settings is not http(s)") };
    },

    status: async (input = {}): Promise<MulticaStatusReadModel> => cache.read("status", CACHE_TTL.status, input.refresh === true, async () => {
      // Read the settings file first so `cliPath` and the workspace override apply
      // to this very first status call.
      const settings = await store.get();
      const local = await localConfig(input.refresh === true);
      const appUrl = settings.appUrl ?? local.appUrl.url;
      const workspaceId = settings.workspaceId ?? local.workspaceId;
      const base = {
        ...(local.serverUrl === undefined ? {} : { serverUrl: local.serverUrl }),
        ...(appUrl === null || appUrl === undefined ? {} : { appUrl }),
        ...(workspaceId === undefined ? {} : { workspaceId }),
      };
      const [versionResult, profileResult, suppressHelpResult] = await Promise.allSettled([
        cli.json<{ version?: unknown }>(["version"]),
        cli.json<{ id?: unknown; name?: unknown }>(["user", "profile", "get"]),
        cli.help(["issue", "comment", "add"]),
      ]);
      const versionError = versionResult.status === "rejected" ? versionResult.reason : undefined;
      if (versionError instanceof StudioHostError && versionError.code === "CAPABILITY_UNAVAILABLE") {
        return { installed: false, ...base, error: versionError.message };
      }
      const version = versionResult.status === "fulfilled" ? optionalString(versionResult.value.version) : undefined;
      const profile = profileResult.status === "fulfilled" ? profileResult.value : undefined;
      const profileError = profileResult.status === "rejected" ? profileResult.reason : undefined;
      const userId = profile === undefined ? undefined : optionalString(profile.id);
      const userName = profile === undefined ? undefined : optionalString(profile.name);
      const failure = versionError ?? profileError;
      return {
        installed: true,
        ...(version === undefined ? {} : { version }),
        ...base,
        ...(userId === undefined ? {} : { user: { id: userId, name: userName ?? userId } }),
        capabilities: {
          suppressAgentRun: suppressHelpResult.status === "fulfilled" && suppressHelpResult.value.includes("--suppress-agent"),
        },
        ...(failure === undefined ? {} : { error: failure instanceof Error ? failure.message : desktopText("Multica 状态读取失败", "Could not read the Multica status") }),
      };
    }),

    workspaces: async () => cache.read("workspaces", CACHE_TTL.config, false, async () => {
      const raw = await read<ReadonlyArray<Record<string, unknown>> | null>(["workspace", "list"]);
      const workspaces: MulticaWorkspace[] = (raw ?? []).flatMap(entry => {
        const id = optionalString(entry.id);
        if (id === undefined) return [];
        return [{
          id,
          name: optionalString(entry.name) ?? id,
          slug: optionalString(entry.slug) ?? id,
          ...(optionalString(entry.role) === undefined ? {} : { role: optionalString(entry.role)! }),
        }];
      });
      return { workspaces };
    }),

    projects: async input => {
      const ctx = await context(input.workspaceId);
      return cache.read(`projects:${ctx.workspaceId ?? ""}`, CACHE_TTL.config, input.refresh === true, async () => {
        const raw = await read<ReadonlyArray<Record<string, unknown>> | null>(["project", "list"], ctx.workspaceId);
        const projects: MulticaProject[] = (raw ?? []).flatMap(entry => {
          const project = mapProject(entry, ctx.workspaceId);
          // Never let an unrelated workspace leak into the project picker even
          // if the CLI stops filtering by the global workspace flag.
          if (project === undefined || (ctx.workspaceId !== undefined && project.workspaceId !== ctx.workspaceId)) return [];
          return [project];
        });
        return { projects };
      });
    },

    issues: async input => {
      const ctx = await context(input.workspaceId);
      return cache.read(issueListKey(ctx.workspaceId, input), CACHE_TTL.list, input.refresh === true, async () => {
        const limit = input.limit ?? 50;
        if (input.search !== undefined && input.search.trim().length > 0) {
          const raw = await read<{ issues?: unknown; total?: unknown }>(["issue", "search", input.search.trim(), "--limit", String(limit)], ctx.workspaceId);
          return mapIssuePage(raw);
        }
        const args = ["issue", "list", "--limit", String(limit), "--offset", String(input.offset ?? 0)];
        if (input.status !== undefined) args.push("--status", input.status);
        if (input.assigneeId !== undefined) args.push("--assignee-id", input.assigneeId);
        if (input.projectId !== undefined) args.push("--project", input.projectId);
        if (input.priority !== undefined) args.push("--priority", input.priority);
        for (const [key, value] of Object.entries(input.metadata ?? {})) args.push("--metadata", `${key}=${value}`);
        const raw = await read<Record<string, unknown>>(args, ctx.workspaceId);
        return mapIssuePage(raw);
      });
    },

    issue: async input => {
      const ctx = await context();
      return cache.read(issueKey(input.issueId), CACHE_TTL.detail, input.refresh === true, async () => {
        const raw = await read<RawIssue>(["issue", "get", input.issueId], ctx.workspaceId);
        return { issue: mapIssue(raw) };
      });
    },

    comments: async input => {
      const ctx = await context();
      const scope = input.recent !== undefined ? `recent:${input.recent}` : input.threadId ?? "roots";
      const key = `comments:${input.issueId}:${scope}:${input.limit ?? 30}`;
      return cache.read(key, CACHE_TTL.detail, input.refresh === true, async () => {
        const args = ["issue", "comment", "list", input.issueId, "--compact"];
        if (input.recent !== undefined) args.push("--recent", String(input.recent));
        else if (input.threadId !== undefined) args.push("--thread", input.threadId, "--tail", String(input.limit ?? 30));
        else args.push("--roots-only", "--page-size", String(input.limit ?? 30));
        const raw = await read<ReadonlyArray<Record<string, unknown>> | null>(args, ctx.workspaceId);
        return {
          items: (raw ?? []).map(mapComment),
          ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
        };
      });
    },

    agents: async (input = {}) => {
      const ctx = await context(input.workspaceId);
      return cache.read(`agents:${ctx.workspaceId ?? ""}`, CACHE_TTL.catalog, false, async () => {
        const raw = await read<ReadonlyArray<Record<string, unknown>> | null>(["agent", "list"], ctx.workspaceId);
        const agents: MulticaAgent[] = (raw ?? []).flatMap(entry => {
          const id = optionalString(entry.id);
          if (id === undefined) return [];
          return [{
            id,
            name: optionalString(entry.name) ?? id,
            description: optionalString(entry.description) ?? "",
            status: optionalString(entry.status) ?? "",
            provider: optionalString(entry.runtime_provider) ?? "",
            runtimeId: nullableString(entry.runtime_id),
            visibility: optionalString(entry.visibility) ?? "",
          }];
        });
        return { agents };
      });
    },

    squads: async (input = {}) => {
      const ctx = await context(input.workspaceId);
      return cache.read(`squads:${ctx.workspaceId ?? ""}`, CACHE_TTL.catalog, false, async () => {
        const raw = await read<ReadonlyArray<Record<string, unknown>> | null>(["squad", "list"], ctx.workspaceId);
        const squads: MulticaSquad[] = (raw ?? []).flatMap(entry => {
          const id = optionalString(entry.id);
          if (id === undefined) return [];
          return [{
            id,
            name: optionalString(entry.name) ?? id,
            ...(optionalString(entry.description) === undefined ? {} : { description: optionalString(entry.description)! }),
            ...(optionalString(entry.status) === undefined ? {} : { status: optionalString(entry.status)! }),
          }];
        });
        return { squads };
      });
    },

    members: async (input = {}) => {
      const ctx = await context(input.workspaceId);
      return cache.read(`members:${ctx.workspaceId ?? ""}`, CACHE_TTL.catalog, false, async () => {
        const raw = await read<ReadonlyArray<Record<string, unknown>> | null>(
          ctx.workspaceId === undefined ? ["workspace", "member", "list"] : ["workspace", "member", "list", ctx.workspaceId],
        );
        const members: MulticaMember[] = (raw ?? []).flatMap(entry => {
          const id = optionalString(entry.id);
          if (id === undefined) return [];
          return [{
            id,
            name: optionalString(entry.name) ?? id,
            role: optionalString(entry.role) ?? "",
            ...(optionalString(entry.user_id) === undefined ? {} : { userId: optionalString(entry.user_id)! }),
            ...(optionalString(entry.email) === undefined ? {} : { email: optionalString(entry.email)! }),
          }];
        });
        return { members };
      });
    },

    runtimes: async (input = {}) => {
      const ctx = await context(input.workspaceId);
      return cache.read(`runtimes:${ctx.workspaceId ?? ""}`, CACHE_TTL.catalog, false, async () => {
        const raw = await read<ReadonlyArray<Record<string, unknown>> | null>(["runtime", "list"], ctx.workspaceId);
        const runtimes: MulticaRuntimeInfo[] = (raw ?? []).flatMap(entry => {
          const id = optionalString(entry.id);
          if (id === undefined) return [];
          return [{
            id,
            name: optionalString(entry.name) ?? id,
            status: optionalString(entry.status) ?? "",
            provider: optionalString(entry.provider) ?? "",
            runtimeMode: optionalString(entry.runtime_mode) ?? "",
            lastSeenAt: optionalString(entry.last_seen_at) ?? "",
          }];
        });
        return { runtimes };
      });
    },

    runs: async input => {
      const ctx = await context();
      return cache.read(`runs:${input.issueId}`, CACHE_TTL.detail, input.refresh === true, async () => {
        const raw = await read<unknown>(["issue", "runs", input.issueId], ctx.workspaceId);
        const list = Array.isArray(raw) ? raw as ReadonlyArray<Record<string, unknown>> : [];
        const runs: MulticaRun[] = list.flatMap(entry => {
          const id = optionalString(entry.id);
          if (id === undefined) return [];
          const result = entry.result !== null && typeof entry.result === "object" && !Array.isArray(entry.result)
            ? entry.result as Record<string, unknown>
            : {};
          return [{
            id,
            issueId: optionalString(entry.issue_id) ?? input.issueId,
            agentId: optionalString(entry.agent_id) ?? "",
            status: optionalString(entry.status) ?? "",
            createdAt: optionalString(entry.created_at) ?? "",
            dispatchedAt: nullableString(entry.dispatched_at),
            startedAt: nullableString(entry.started_at),
            completedAt: nullableString(entry.completed_at),
            error: nullableString(entry.error),
            ...(optionalString(result.output) === undefined ? {} : { output: optionalString(result.output)! }),
            ...(optionalString(result.session_id) === undefined ? {} : { sessionId: optionalString(result.session_id)! }),
            ...(optionalString(result.pr_url) === undefined ? {} : { pullRequestUrl: optionalString(result.pr_url)! }),
            attempt: typeof entry.attempt === "number" ? entry.attempt : 0,
            maxAttempts: typeof entry.max_attempts === "number" ? entry.max_attempts : 0,
            kind: optionalString(entry.kind) ?? "",
            executionMode: optionalString(entry.execution_mode) ?? "",
            priority: typeof entry.priority === "number" ? entry.priority : 0,
            initiatorName: nullableString(entry.initiator_name),
            triggerCommentId: nullableString(entry.trigger_comment_id),
            triggerSummary: nullableString(entry.trigger_summary),
            runtimeId: nullableString(entry.runtime_id),
            relativeWorkDir: nullableString(entry.relative_work_dir),
            canSupplement: entry.can_supplement === true,
            startClaimSupported: entry.start_claim_supported === true,
            prepareLeaseSupported: entry.prepare_lease_supported === true,
            workspaceId: nullableString(entry.workspace_id),
          }];
        });
        return { runs };
      });
    },

    labels: async (input = {}) => {
      const ctx = await context(input.workspaceId);
      return cache.read(`labels:${ctx.workspaceId ?? ""}`, CACHE_TTL.config, input.refresh === true, async () => {
        const raw = await read<unknown>(["label", "list"], ctx.workspaceId);
        return { labels: mapLabelList(raw) };
      });
    },

    issueLabels: async input => {
      const ctx = await context();
      return cache.read(`issue-labels:${input.issueId}`, CACHE_TTL.detail, input.refresh === true, async () => {
        const raw = await read<unknown>(["issue", "label", "list", input.issueId], ctx.workspaceId);
        return { labels: mapLabelList(raw) };
      });
    },

    subscribers: async input => {
      const ctx = await context();
      return cache.read(`subscribers:${input.issueId}`, CACHE_TTL.detail, input.refresh === true, async () => {
        const raw = await read<unknown>(["issue", "subscriber", "list", input.issueId], ctx.workspaceId);
        const list = Array.isArray(raw) ? raw as ReadonlyArray<Record<string, unknown>> : [];
        return {
          subscribers: list.map(mapSubscriber).filter((subscriber): subscriber is MulticaSubscriber => subscriber !== undefined),
        };
      });
    },

    pullRequests: async input => {
      const ctx = await context();
      return cache.read(`pull-requests:${input.issueId}`, CACHE_TTL.detail, input.refresh === true, async () => {
        const raw = await read<unknown>(["issue", "pull-requests", input.issueId], ctx.workspaceId);
        const record = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? raw as { pull_requests?: unknown } : undefined;
        const list = Array.isArray(raw) ? raw as ReadonlyArray<Record<string, unknown>>
          : Array.isArray(record?.pull_requests) ? record.pull_requests as ReadonlyArray<Record<string, unknown>> : [];
        return {
          pullRequests: list.map(mapPullRequest).filter((pullRequest): pullRequest is MulticaPullRequest => pullRequest !== undefined),
        };
      });
    },

    runMessages: async input => {
      const ctx = await context();
      const key = `run-messages:${input.issueId}:${input.taskId}:${input.since ?? 0}`;
      return cache.read(key, CACHE_TTL.detail, input.refresh === true, async () => {
        const args = ["issue", "run-messages", input.taskId, "--issue", input.issueId];
        if (input.since !== undefined) args.push("--since", String(input.since));
        const raw = await cli.json<unknown>(args, {
          ...(ctx.workspaceId === undefined ? {} : { workspaceId: ctx.workspaceId }),
          outputLimit: RUN_MESSAGES_OUTPUT_LIMIT,
        });
        const list = Array.isArray(raw) ? raw as ReadonlyArray<Record<string, unknown>> : [];
        const messages: MulticaRunMessage[] = list.flatMap(entry => {
          const seq = typeof entry.seq === "number" ? entry.seq : undefined;
          if (seq === undefined) return [];
          const tool = optionalString(entry.tool);
          const callId = optionalString(entry.call_id);
          return [{
            seq,
            taskId: optionalString(entry.task_id) ?? input.taskId,
            issueId: optionalString(entry.issue_id) ?? input.issueId,
            type: optionalString(entry.type) ?? "",
            content: typeof entry.content === "string" ? entry.content : "",
            createdAt: optionalString(entry.created_at) ?? "",
            occurredAt: nullableString(entry.occurred_at),
            ...(tool === undefined ? {} : { tool }),
            ...(callId === undefined ? {} : { callId }),
            ...(entry.input === undefined || entry.input === null ? {} : { input: entry.input }),
            ...(typeof entry.output === "string" ? { output: entry.output } : {}),
            ...(entry.output_truncated === true ? { outputTruncated: true } : {}),
          }];
        });
        return { messages };
      });
    },

    settings: () => store.get(),

    setSettings: async input => {
      const previous = await store.get();
      const saved = await store.patch(input);
      if (saved.cliPath !== previous.cliPath) {
        // A different executable invalidates every resolved fact.
        cache.clear();
        localCache = undefined;
      } else if (saved.workspaceId !== previous.workspaceId || saved.appUrl !== previous.appUrl) {
        // Workspace-scoped reads are keyed by workspaceId, so other workspaces
        // stay cached; only the unscoped status snapshot changes.
        cache.invalidate("status");
      }
      return saved;
    },

    // Project links and issue bindings are this Host's own records: no CLI, no token.
    links: () => cache.read("links", CACHE_TTL.config, false, () => links.list()),

    setLink: async input => {
      const next = input.kind === "project"
        ? await links.putProject(input)
        : await links.putIssue(input);
      cache.invalidate("links");
      return next;
    },

    removeLink: async input => {
      if (input.kind === "project" && input.workspaceId === undefined) {
        throw new StudioHostError("INVALID_ARGUMENT", desktopText("解除关联需要指定项目", "Choose the project to unlink"));
      }
      if (input.kind === "issue" && (input.issueId ?? "").trim() === "") {
        throw new StudioHostError("INVALID_ARGUMENT", desktopText("解除绑定需要指定任务", "Choose the issue to unbind"));
      }
      const next = input.kind === "project"
        ? await links.removeProject(input.workspaceId!)
        : await links.removeIssue(input.issueId!.trim());
      cache.invalidate("links");
      return next;
    },

    execute: async (operation: MulticaOperation, requestId: CommandRequestId): Promise<MulticaOperationResult> => {
      const ctx = await context();
      const workspaceId = ctx.workspaceId;
      const writable = (args: ReadonlyArray<string>, phase: string): Promise<string> => write(args, workspaceId, requestId, phase);
      switch (operation.kind) {
        case "issue.create": {
          const create = async (name?: string): Promise<RawIssue> => {
            const args = ["issue", "create", "--title", operation.title];
            if (operation.description === undefined) {
              // no body
            } else if (name !== undefined) args.push("--description-file", name);
            if (operation.projectId !== undefined) args.push("--project", operation.projectId);
            if (operation.priority !== undefined) args.push("--priority", operation.priority);
            if (operation.status !== undefined) args.push("--status", operation.status);
            if (operation.assigneeId !== undefined) args.push("--assignee-id", operation.assigneeId);
            if (operation.parentIssueId !== undefined) args.push("--parent", operation.parentIssueId);
            if (operation.allowDuplicate === true) args.push("--allow-duplicate");
            return cli.json<RawIssue>(args, {
              ...(workspaceId === undefined ? {} : { workspaceId }),
              write: true,
              requestId,
              phase: "creating-issue",
            });
          };
          const raw = operation.description === undefined
            ? await create()
            : await cli.withContentFile(operation.description, name => create(name));
          const issue = mapIssue((raw as { issue?: RawIssue }).issue ?? raw);
          cache.invalidate("issues:");
          cache.invalidate("projects:");
          cache.put(issueKey(issue.id), { issue }, CACHE_TTL.detail);
          return {
            operation: operation.kind,
            message: desktopText(`已创建 ${issue.identifier}`, `Created ${issue.identifier}`),
            issue,
          };
        }
        case "issue.update": {
          const args = ["issue", "update", operation.issueId];
          if (operation.title !== undefined) args.push("--title", operation.title);
          if (operation.priority !== undefined) args.push("--priority", operation.priority);
          if (operation.startDate !== undefined) args.push("--start-date", operation.startDate);
          if (operation.dueDate !== undefined) args.push("--due-date", operation.dueDate);
          if (operation.parentIssueId !== undefined) args.push("--parent", operation.parentIssueId);
          const runUpdate = async (name?: string): Promise<void> => {
            if (operation.description !== undefined && name !== undefined) args.push("--description-file", name);
            await writable(args, "updating-issue");
          };
          if (operation.description === undefined) await runUpdate();
          else await cli.withContentFile(operation.description, name => runUpdate(name));
          invalidateIssue(operation.issueId);
          const issue = await refreshIssue(operation.issueId, workspaceId);
          return { operation: operation.kind, message: desktopText(`已更新 ${issue.identifier}`, `Updated ${issue.identifier}`), issue };
        }
        case "issue.status": {
          const args = ["issue", "status", operation.issueId, operation.status];
          if (operation.noStart !== false) args.push("--no-start");
          await writable(args, "updating-status");
          invalidateIssue(operation.issueId, { project: true });
          const issue = await refreshIssue(operation.issueId, workspaceId);
          return { operation: operation.kind, message: desktopText(`状态已改为 ${issue.status}`, `Status changed to ${issue.status}`), issue };
        }
        case "issue.assign": {
          if (operation.unassign !== true && operation.assigneeId === undefined) {
            throw new StudioHostError("INVALID_ARGUMENT", desktopText("请选择指派人或取消指派", "Choose an assignee or clear the assignment"));
          }
          const args = ["issue", "assign", operation.issueId];
          if (operation.unassign === true) args.push("--unassign");
          else args.push("--to-id", operation.assigneeId!);
          if (operation.noStart !== false) args.push("--no-start");
          await writable(args, "assigning-issue");
          invalidateIssue(operation.issueId);
          const issue = await refreshIssue(operation.issueId, workspaceId);
          return {
            operation: operation.kind,
            message: operation.unassign === true ? desktopText(`已取消 ${issue.identifier} 的指派`, `Cleared the assignee on ${issue.identifier}`) : desktopText(`已指派 ${issue.identifier}`, `Assigned ${issue.identifier}`),
            issue,
          };
        }
        case "issue.comment.add": {
          const add = async (name: string): Promise<string | undefined> => {
            const args = ["issue", "comment", "add", operation.issueId, "--content-file", name];
            if (operation.parentId !== undefined) args.push("--parent", operation.parentId);
            for (const agentId of operation.suppressAgentIds ?? []) args.push("--suppress-agent", agentId);
            const stdout = await writable(args, "adding-comment");
            try {
              const raw: unknown = JSON.parse(stdout);
              const record = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined;
              const nested = record?.comment;
              const id = optionalString(record?.id)
                ?? (nested !== null && typeof nested === "object" && !Array.isArray(nested)
                  ? optionalString((nested as Record<string, unknown>).id)
                  : undefined);
              return id;
            } catch {
              return undefined;
            }
          };
          const commentId = await cli.withContentFile(operation.body, add);
          invalidateIssue(operation.issueId);
          return {
            operation: operation.kind,
            message: desktopText("评论已发送", "Comment sent"),
            ...(commentId === undefined ? {} : { commentId }),
          };
        }
        case "issue.metadata.set": {
          await writable(["issue", "metadata", "set", operation.issueId, "--key", operation.key, "--value", operation.value, "--type", operation.valueType ?? "string"], "setting-metadata");
          invalidateIssue(operation.issueId);
          const issue = await refreshIssue(operation.issueId, workspaceId);
          return { operation: operation.kind, message: desktopText(`已写入 ${operation.key}`, `Saved ${operation.key}`), issue };
        }
        case "issue.metadata.delete": {
          await writable(["issue", "metadata", "delete", operation.issueId, "--key", operation.key], "deleting-metadata");
          invalidateIssue(operation.issueId);
          const issue = await refreshIssue(operation.issueId, workspaceId);
          return { operation: operation.kind, message: desktopText(`已删除 ${operation.key}`, `Deleted ${operation.key}`), issue };
        }
        case "issue.label.add": {
          await writable(["issue", "label", "add", operation.issueId, operation.labelId], "adding-label");
          invalidateIssue(operation.issueId);
          const issue = await refreshIssue(operation.issueId, workspaceId);
          return { operation: operation.kind, message: desktopText("标签已添加", "Label added"), issue };
        }
        case "issue.label.remove": {
          await writable(["issue", "label", "remove", operation.issueId, operation.labelId], "removing-label");
          invalidateIssue(operation.issueId);
          const issue = await refreshIssue(operation.issueId, workspaceId);
          return { operation: operation.kind, message: desktopText("标签已移除", "Label removed"), issue };
        }
        case "issue.subscriber.add": {
          if (operation.userId.trim() === "") {
            throw new StudioHostError("INVALID_ARGUMENT", desktopText("请选择要订阅的成员或 Agent", "Choose a member or agent to subscribe"));
          }
          await writable(["issue", "subscriber", "add", operation.issueId, "--user-id", operation.userId], "subscribing-issue");
          invalidateIssue(operation.issueId);
          const issue = await refreshIssue(operation.issueId, workspaceId);
          return { operation: operation.kind, message: desktopText("已添加订阅者", "Subscriber added"), issue };
        }
        case "issue.subscriber.remove": {
          if (operation.userId.trim() === "") {
            throw new StudioHostError("INVALID_ARGUMENT", desktopText("请选择要取消订阅的成员或 Agent", "Choose a member or agent to unsubscribe"));
          }
          await writable(["issue", "subscriber", "remove", operation.issueId, "--user-id", operation.userId], "unsubscribing-issue");
          invalidateIssue(operation.issueId);
          const issue = await refreshIssue(operation.issueId, workspaceId);
          return { operation: operation.kind, message: desktopText("已取消订阅", "Subscriber removed"), issue };
        }
        case "project.create": {
          // The one place a project write is checked, where the argv is assembled.
          // No description: the CLI takes it only inline, and bodies never travel in argv.
          const title = operation.title.trim();
          if (title === "") {
            throw new StudioHostError("INVALID_ARGUMENT", desktopText("请填写项目标题", "Enter a project title"));
          }
          const args = ["project", "create", "--title", title];
          const raw = await cli.json<Record<string, unknown>>(args, {
            ...(workspaceId === undefined ? {} : { workspaceId }),
            write: true,
            requestId,
            phase: "creating-project",
          });
          const project = mapProject(raw, workspaceId);
          cache.invalidate("projects:");
          const name = project?.name ?? title;
          return {
            operation: operation.kind,
            message: desktopText(`已创建项目「${name}」`, `Created project “${name}”`),
            ...(project === undefined ? {} : { project }),
          };
        }
        case "project.resource.add": {
          const projectId = operation.projectId.trim();
          let args: string[];
          let alreadyMessage: string;
          let doneMessage: string;
          if (operation.type === "local_directory") {
            const localPath = operation.localPath.trim();
            if (projectId === "" || localPath === "") {
              throw new StudioHostError("INVALID_ARGUMENT", desktopText("请选择项目并填写本地目录路径", "Choose a project and enter the local directory path"));
            }
            if (!isAbsolute(localPath)) {
              throw new StudioHostError("INVALID_ARGUMENT", desktopText("本地目录路径必须是绝对路径", "The local directory path must be absolute"));
            }
            // Multica requires both the local path and the id of the daemon that owns it.
            const daemon = await cli.json<Record<string, unknown>>(["daemon", "status"], workspaceId === undefined ? {} : { workspaceId });
            const daemonId = optionalString(daemon.daemon_id);
            if (daemonId === undefined) {
              throw new StudioHostError("CAPABILITY_UNAVAILABLE", desktopText(
                "Multica 本地守护进程未运行；请先启动 multica daemon",
                "The Multica local daemon is not running; start `multica daemon` first",
              ));
            }
            args = ["project", "resource", "add", projectId, "--type", "local_directory", "--local-path", localPath, "--daemon-id", daemonId];
            // Multica's web page labels a local directory with the folder name by default.
            const refLabel = basename(localPath.replace(/[\\/]+$/u, ""));
            if (refLabel !== "") args.push("--ref-label", refLabel);
            alreadyMessage = desktopText("本地目录之前已经挂在这个项目上", "The local directory was already attached to this project");
            doneMessage = desktopText("本地目录已挂到项目", "Attached the local directory to the project");
          } else {
            const url = operation.url.trim();
            if (projectId === "" || url === "") {
              throw new StudioHostError("INVALID_ARGUMENT", desktopText("请选择项目并填写远端地址", "Choose a project and enter the remote URL"));
            }
            args = ["project", "resource", "add", projectId, "--type", "github_repo", "--url", url];
            if (operation.defaultBranchHint !== undefined) args.push("--default-branch-hint", operation.defaultBranchHint);
            if (operation.label !== undefined) args.push("--label", operation.label);
            alreadyMessage = desktopText("远端之前已经挂在这个项目上", "The remote was already attached to this project");
            doneMessage = desktopText("远端已挂到项目", "Attached the remote to the project");
          }
          try {
            await writable(args, "attaching-remote");
          } catch (error) {
            if (!isAlreadyAttached(error)) {
              // Some CLI builds print only the generic conflict copy for 409. Read the
              // project's resources to tell "already attached" from a real refusal.
              let already = false;
              try {
                const raw = await cli.json<unknown>(["project", "resource", "list", projectId], workspaceId === undefined ? {} : { workspaceId });
                const target = operation.type === "local_directory"
                  ? { type: "local_directory" as const, localPath: operation.localPath.trim() }
                  : { type: "github_repo" as const, url: operation.url.trim() };
                already = Array.isArray(raw) && raw.some(entry => resourceMatches(entry, target));
              } catch {
                already = false;
              }
              if (!already) throw error;
            }
            return { operation: operation.kind, message: alreadyMessage };
          }
          return { operation: operation.kind, message: doneMessage };
        }
      }
    },

    onProgress: listener => runner.onProgress(progress => {
      if (progress.domain === "multica") listener(progress);
    }),

    cancelAll: () => {
      for (const requestId of [...active]) runner.cancel(requestId);
    },

    dispose: () => {
      service.cancelAll?.();
      cache.clear();
    },
  };

  return service;
}
