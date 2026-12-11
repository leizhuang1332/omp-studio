/**
 * [fork] IdeaGit：Main 进程里的私有 IPC。由 main.ts 的引导通道在第一次调用时动态加载。
 * 不依赖 Electron，发送方只需要 `send`。渲染层传来的输入只在这里校验一次；
 * 引擎在 worker 线程里，首次请求时才启动，崩溃后下一次请求会重新启动。
 * 单元变更（adrs/007）不针对哪一个请求：worker 发来的 `changed` 转给正在盯着单元的窗口。
 */
import { isAbsolute } from "node:path";
import { Worker } from "node:worker_threads";

import {
  IDEA_GIT_CHANNELS,
  type IdeaGitChanged,
  type IdeaGitFilters,
  type IdeaGitLogView,
  type IdeaGitLogWindow,
  type IdeaGitProgress,
  type IdeaGitRequest,
  type IdeaGitUnitRef,
  type IdeaGitWatchUnit,
} from "./idea-git-shared.js";

export interface IdeaGitSender {
  isDestroyed(): boolean;
  send(channel: string, payload: unknown): void;
}

type WatchRequest = Extract<IdeaGitRequest, { readonly kind: "watch" }>;

type WorkerReply =
  | { readonly id: number; readonly ok: true; readonly result: unknown }
  | { readonly id: number; readonly ok: false; readonly message: string }
  | { readonly id: number; readonly progress: IdeaGitProgress }
  | { readonly changed: IdeaGitChanged };

interface Pending {
  readonly sender: IdeaGitSender;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

/** 一次最多取多少行；再多的靠滚动分批取。 */
const MAX_LOG_COUNT = 20_000;
/** 窗口从哪一行开始的上界。 */
const MAX_LOG_OFFSET = 5_000_000;
/** 一次日志请求最多带几个单元、几个窗口；监视请求最多带几个单元。 */
const MAX_UNITS = 200;
const MAX_WINDOWS = 200;
const MAX_PATH_LENGTH = 4096;
const COMMIT_OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u;
/** 发现给每个单元的键是公共目录的 SHA-256。 */
const UNIT_KEY = /^[0-9a-f]{64}$/u;
/** 过滤器每一类最长多少个字符。 */
const FILTER_LIMITS = { branch: 512, user: 256, from: 10, to: 10, text: 256, path: MAX_PATH_LENGTH } as const;

const field = (value: object, name: string): unknown => Reflect.get(value, name);
const isText = (value: unknown, limit: number): value is string => typeof value === "string" && value.length <= limit;
const isFilePath = (value: unknown): value is string => typeof value === "string" && value !== "" && value.length <= MAX_PATH_LENGTH && !value.includes("\0");
const isDirectory = (value: unknown): value is string => typeof value === "string" && isAbsolute(value) && value.length <= MAX_PATH_LENGTH && !value.includes("\0");

let worker: Worker | undefined;
let workerStateRoot: string | undefined;
let sequence = 0;
const pending = new Map<number, Pending>();
/** 正在盯着单元的窗口：单元变更通知只发给它们。 */
const watching = new Set<IdeaGitSender>();
/** 每个窗口最近一次的监视请求：引擎线程重启之后原样再发一遍。 */
const armed = new Map<IdeaGitSender, WatchRequest>();

function failAll(error: Error): void {
  for (const entry of pending.values()) entry.reject(error);
  pending.clear();
}

function engine(stateRoot: string): Worker {
  // 状态目录变了（只在测试里会发生）就换一个线程。
  if (worker && workerStateRoot === stateRoot) return worker;
  // 旧线程上还在跑的请求等不到结果了，先让它们失败。
  if (worker) failAll(new Error("IdeaGit engine was restarted"));
  void worker?.terminate();
  const started = new Worker(new URL("./idea-git-worker.js", import.meta.url), { name: "idea-git", workerData: { stateRoot } });
  worker = started;
  workerStateRoot = stateRoot;
  started.on("message", (reply: WorkerReply) => {
    if ("changed" in reply) {
      for (const sender of watching) if (!sender.isDestroyed()) sender.send(IDEA_GIT_CHANNELS.changed, reply.changed);
      return;
    }
    const entry = pending.get(reply.id);
    if (!entry) return;
    if ("progress" in reply) {
      if (!entry.sender.isDestroyed()) entry.sender.send(IDEA_GIT_CHANNELS.progress, reply.progress);
      return;
    }
    pending.delete(reply.id);
    if (reply.ok) entry.resolve(reply.result);
    else entry.reject(new Error(reply.message));
  });
  const lost = (error: Error): void => {
    // 只有当前这个线程出事才让等待中的请求失败；被换下去的旧线程不算。
    if (worker !== started) return;
    worker = undefined;
    workerStateRoot = undefined;
    failAll(error);
  };
  started.on("error", lost);
  started.on("exit", (code) => lost(new Error(`IdeaGit engine exited with code ${code}`)));
  // 新线程里一个监视都没有：把各窗口最近一次的监视请求原样再发一遍。它们没有等着的应答，回执来了查不到请求号，直接丢掉。
  for (const request of armed.values()) started.postMessage({ id: ++sequence, request });
  // 引擎不负责让进程活着；窗口都关了，它随进程一起结束。挂完监听再 unref，监听会把端口重新 ref 回去。
  started.unref();
  return started;
}

function parseFilters(value: unknown): IdeaGitFilters | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null) throw new Error("IdeaGit filters must be an object");
  const filters: Record<string, string> = {};
  for (const [name, limit] of Object.entries(FILTER_LIMITS)) {
    const entry: unknown = Reflect.get(value, name);
    if (entry === undefined) continue;
    if (!isText(entry, limit)) throw new Error(`IdeaGit filter ${name} must be a string of at most ${limit} characters`);
    filters[name] = entry.trim();
  }
  return filters;
}

function parseUnitRef(value: unknown): IdeaGitUnitRef {
  if (typeof value !== "object" || value === null) throw new Error("IdeaGit unit must be an object");
  const key = field(value, "key");
  const root = field(value, "root");
  const commonDir = field(value, "commonDir");
  if (typeof key !== "string" || !UNIT_KEY.test(key)) throw new Error("IdeaGit unit key must be a unit key");
  if (!isDirectory(root) || !isDirectory(commonDir)) throw new Error("IdeaGit unit root and commonDir must be absolute paths");
  return { key, root, commonDir };
}

function parseWatchUnit(value: unknown): IdeaGitWatchUnit {
  if (typeof value !== "object" || value === null) throw new Error("IdeaGit unit must be an object");
  const key = field(value, "key");
  const commonDir = field(value, "commonDir");
  const gitDirs = field(value, "gitDirs");
  if (typeof key !== "string" || !UNIT_KEY.test(key)) throw new Error("IdeaGit unit key must be a unit key");
  if (!isDirectory(commonDir)) throw new Error("IdeaGit unit commonDir must be an absolute path");
  if (!Array.isArray(gitDirs) || gitDirs.length === 0 || gitDirs.length > MAX_UNITS || !gitDirs.every(isDirectory)) throw new Error("IdeaGit unit gitDirs must be a non-empty array of absolute paths");
  return { key, commonDir, gitDirs };
}

function parseWindow(value: unknown, view: IdeaGitLogView): IdeaGitLogWindow {
  if (typeof value !== "object" || value === null) throw new Error("IdeaGit window must be an object");
  const unit = field(value, "unit");
  // 合并视图只有一个窗口、不带单元；分段视图的窗口必须说清是哪个单元的。
  if (view === "merged" ? unit !== undefined : typeof unit !== "string" || !UNIT_KEY.test(unit)) {
    throw new Error(view === "merged" ? "IdeaGit merged view windows must not name a unit" : "IdeaGit sections view windows must name a unit");
  }
  const offset = field(value, "offset") ?? 0;
  const count = field(value, "count");
  if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0 || offset > MAX_LOG_OFFSET) throw new Error("IdeaGit offset must be an integer between 0 and " + MAX_LOG_OFFSET);
  if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > MAX_LOG_COUNT) throw new Error("IdeaGit count must be an integer between 1 and " + MAX_LOG_COUNT);
  return { unit: typeof unit === "string" ? unit : undefined, offset, count };
}

function parseLog(value: object, requestId: string): IdeaGitRequest {
  const workspaceRoot = field(value, "workspaceRoot");
  const view = field(value, "view");
  if (!isDirectory(workspaceRoot)) throw new Error("IdeaGit workspaceRoot must be an absolute path");
  if (view !== "merged" && view !== "sections") throw new Error("IdeaGit view must be merged or sections");
  const units = field(value, "units");
  if (!Array.isArray(units) || units.length === 0 || units.length > MAX_UNITS) throw new Error(`IdeaGit units must be a non-empty array of at most ${MAX_UNITS} units`);
  const parsed = units.map(parseUnitRef);
  if (new Set(parsed.map(unit => unit.key)).size !== parsed.length) throw new Error("IdeaGit units must not repeat a unit");
  const stored = field(value, "fingerprints");
  if (typeof stored !== "object" || stored === null) throw new Error("IdeaGit fingerprints must be an object");
  const fingerprints: Record<string, string> = {};
  for (const [key, fingerprint] of Object.entries(stored)) {
    if (!UNIT_KEY.test(key) || !isText(fingerprint, 512)) throw new Error("IdeaGit fingerprints must map a unit key to a string of at most 512 characters");
    fingerprints[key] = fingerprint;
  }
  const windows = field(value, "windows");
  if (!Array.isArray(windows) || windows.length === 0 || windows.length > MAX_WINDOWS) throw new Error(`IdeaGit windows must be a non-empty array of at most ${MAX_WINDOWS} windows`);
  const raw = field(value, "filters");
  const filters = raw === undefined ? undefined : parseFilters(raw);
  return { kind: "log", requestId, workspaceRoot, view, units: parsed, fingerprints, windows: windows.map(window => parseWindow(window, view)), ...(filters === undefined ? {} : { filters }) };
}

/** IPC 不带类型：在这里确认用到的字段，之后只流通 IdeaGitRequest。 */
function parseRequest(value: unknown): IdeaGitRequest {
  if (typeof value !== "object" || value === null || !("kind" in value) || !("requestId" in value)) throw new Error("Unknown IdeaGit request");
  const { requestId } = value;
  if (typeof requestId !== "string" || !requestId) throw new Error("IdeaGit requestId is required");
  if (value.kind === "repositories") {
    const workspaceRoot = field(value, "workspaceRoot");
    if (!isDirectory(workspaceRoot)) throw new Error("IdeaGit workspaceRoot must be an absolute path");
    return { kind: "repositories", requestId, workspaceRoot };
  }
  if (value.kind === "log") return parseLog(value, requestId);
  if (value.kind === "watch") {
    const workspaceRoot = field(value, "workspaceRoot");
    const units = field(value, "units");
    if (!isDirectory(workspaceRoot)) throw new Error("IdeaGit workspaceRoot must be an absolute path");
    if (!Array.isArray(units) || units.length > MAX_UNITS) throw new Error(`IdeaGit units must be an array of at most ${MAX_UNITS} units`);
    return { kind: "watch", requestId, workspaceRoot, units: units.map(parseWatchUnit) };
  }
  // 其余请求都对着一个仓库目录。
  const repositoryRoot = field(value, "repositoryRoot");
  if (!isDirectory(repositoryRoot)) throw new Error("IdeaGit repositoryRoot must be an absolute path");
  if (value.kind === "refs") return { kind: "refs", requestId, repositoryRoot };
  if (value.kind === "details" || value.kind === "diff") {
    if (!("oid" in value) || typeof value.oid !== "string" || !COMMIT_OID.test(value.oid)) throw new Error("IdeaGit oid must be a full commit hash");
    if (value.kind === "details") return { kind: "details", requestId, repositoryRoot, oid: value.oid };
    if (!("path" in value) || !isFilePath(value.path)) throw new Error("IdeaGit path must be a file path");
    const oldPath = "oldPath" in value && value.oldPath !== undefined ? value.oldPath : undefined;
    if (oldPath !== undefined && !isFilePath(oldPath)) throw new Error("IdeaGit oldPath must be a file path");
    return { kind: "diff", requestId, repositoryRoot, oid: value.oid, path: value.path, ...(oldPath === undefined ? {} : { oldPath }) };
  }
  if (value.kind === "blame") {
    if (!("path" in value) || !isFilePath(value.path)) throw new Error("IdeaGit path must be a file path");
    const oid = "oid" in value && value.oid !== undefined ? value.oid : undefined;
    if (oid !== undefined && (typeof oid !== "string" || !COMMIT_OID.test(oid))) throw new Error("IdeaGit oid must be a full commit hash");
    return { kind: "blame", requestId, repositoryRoot, path: value.path, ...(oid === undefined ? {} : { oid }) };
  }
  throw new Error("Unknown IdeaGit request");
}

/**
 * main.ts 的引导通道把每条消息交给这里；信任检查在加载本模块之前已经做完。
 * `stateRoot` 是磁盘索引的上一级目录（里面会建 `idea-git/`）；没有它就不建索引。
 */
export async function handleIdeaGitMessage(sender: IdeaGitSender, message: unknown, stateRoot = ""): Promise<unknown> {
  if (typeof message !== "object" || message === null || !("type" in message)) throw new Error("Unknown IdeaGit message");
  if (message.type === "cancel") {
    if (!("requestId" in message) || typeof message.requestId !== "string" || !message.requestId) throw new Error("IdeaGit requestId is required");
    worker?.postMessage({ cancel: message.requestId });
    return;
  }
  if (message.type === "call" && "request" in message) {
    const request = parseRequest(message.request);
    // Promise.withResolvers 需要 ES2024 的类型库，本包是 ES2022。
    return new Promise((resolve, reject) => {
      // 先拿到线程再登记：换线程时旧请求失败，不能把这一条新请求也带进去。
      const target = engine(stateRoot);
      // 盯着单元的窗口才收变更通知；给空数组就是全部松开。
      if (request.kind === "watch") {
        if (request.units.length > 0) {
          watching.add(sender);
          armed.set(sender, request);
        } else {
          watching.delete(sender);
          armed.delete(sender);
        }
      }
      const id = ++sequence;
      pending.set(id, { sender, resolve, reject });
      target.postMessage({ id, request });
    });
  }
  throw new Error("Unknown IdeaGit message");
}
