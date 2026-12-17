import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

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
  MulticaRun,
  MulticaRuntimeInfo,
  MulticaSettings,
  MulticaSettingsPatch,
  MulticaSquad,
  MulticaStatusReadModel,
  MulticaWorkspace,
} from "@omp-studio/client-contract";
import type { HostMulticaService } from "@omp-studio/host-client-api";
import { StudioHostError } from "@omp-studio/studio-host";

import { desktopText } from "./desktop-language-shared.js";
import { readMulticaLocalConfig, type MulticaLocalConfig } from "./multica-app-url.js";
import { MulticaCli } from "./multica-cli.js";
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
  #value: MulticaSettings = DEFAULT_SETTINGS;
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
  };
}

function mapIssuePage(raw: { readonly issues?: unknown; readonly total?: unknown; readonly has_more?: unknown; readonly offset?: unknown }): MulticaIssuePage {
  const items = Array.isArray(raw.issues) ? raw.issues.map(issue => mapIssue(issue as RawIssue)) : [];
  const offset = typeof raw.offset === "number" ? raw.offset : 0;
  const total = typeof raw.total === "number" ? raw.total : items.length;
  const hasMore = raw.has_more === true;
  return { items, total, hasMore, nextOffset: offset + items.length };
}

function mapComment(raw: Record<string, unknown>): MulticaComment {
  return {
    id: requiredString(raw.id, "id"),
    parentId: nullableString(raw.parent_id),
    authorId: typeof raw.author_id === "string" ? raw.author_id : "",
    authorType: typeof raw.author_type === "string" ? raw.author_type : "",
    body: typeof raw.content === "string" ? raw.content : typeof raw.body === "string" ? raw.body : "",
    createdAt: typeof raw.created_at === "string" ? raw.created_at : "",
    replyCount: typeof raw.reply_count === "number" ? raw.reply_count : 0,
    ...(typeof raw.resolved === "boolean" ? { resolved: raw.resolved } : {}),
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

  const write = async (args: ReadonlyArray<string>, workspaceId: string | undefined, requestId: CommandRequestId, phase: string): Promise<void> => {
    active.add(requestId);
    try {
      await cli.run(args, { ...(workspaceId === undefined ? {} : { workspaceId }), write: true, requestId, phase });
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
      const [versionResult, profileResult] = await Promise.allSettled([
        cli.json<{ version?: unknown }>(["version"]),
        cli.json<{ id?: unknown; name?: unknown }>(["user", "profile", "get"]),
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
          const id = optionalString(entry.id);
          if (id === undefined) return [];
          const entryWorkspaceId = optionalString(entry.workspace_id) ?? ctx.workspaceId ?? "";
          // Never let an unrelated workspace leak into the project picker even
          // if the CLI stops filtering by the global workspace flag.
          if (ctx.workspaceId !== undefined && entryWorkspaceId !== ctx.workspaceId) return [];
          return [{
            id,
            name: optionalString(entry.title) ?? id,
            status: optionalString(entry.status) ?? "",
            priority: optionalString(entry.priority) ?? "none",
            issueCount: typeof entry.issue_count === "number" ? entry.issue_count : 0,
            doneCount: typeof entry.done_count === "number" ? entry.done_count : 0,
            updatedAt: optionalString(entry.updated_at) ?? "",
            workspaceId: entryWorkspaceId,
          }];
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
      const key = `comments:${input.issueId}:${input.threadId ?? "roots"}:${input.limit ?? 30}`;
      return cache.read(key, CACHE_TTL.detail, input.refresh === true, async () => {
        const args = ["issue", "comment", "list", input.issueId, "--compact"];
        if (input.threadId !== undefined) args.push("--thread", input.threadId, "--tail", String(input.limit ?? 30));
        else args.push("--roots-only", "--summary", "--page-size", String(input.limit ?? 30));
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
        const raw = await read<ReadonlyArray<Record<string, unknown>> | null>(["issue", "runs", input.issueId], ctx.workspaceId);
        const runs: MulticaRun[] = (raw ?? []).flatMap(entry => {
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
            completedAt: nullableString(entry.completed_at),
            error: nullableString(entry.error),
            ...(optionalString(result.output) === undefined ? {} : { output: optionalString(result.output)! }),
            ...(optionalString(result.session_id) === undefined ? {} : { sessionId: optionalString(result.session_id)! }),
            ...(optionalString(result.pr_url) === undefined ? {} : { pullRequestUrl: optionalString(result.pr_url)! }),
          }];
        });
        return { runs };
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

    execute: async (operation: MulticaOperation, requestId: CommandRequestId): Promise<MulticaOperationResult> => {
      const ctx = await context();
      const workspaceId = ctx.workspaceId;
      const writable = async (args: ReadonlyArray<string>, phase: string): Promise<void> => write(args, workspaceId, requestId, phase);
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
          const add = async (name: string): Promise<void> => {
            const args = ["issue", "comment", "add", operation.issueId, "--content-file", name];
            if (operation.parentId !== undefined) args.push("--parent", operation.parentId);
            await writable(args, "adding-comment");
          };
          await cli.withContentFile(operation.body, add);
          invalidateIssue(operation.issueId);
          const issue = await refreshIssue(operation.issueId, workspaceId);
          return { operation: operation.kind, message: desktopText("评论已发送", "Comment sent"), issue };
        }
        case "issue.metadata.set": {
          await writable(["issue", "metadata", "set", operation.issueId, "--key", operation.key, "--value", operation.value, "--type", "string"], "setting-metadata");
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
