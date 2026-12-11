/**
 * [fork] IdeaGit：Main 进程里的私有 IPC。由 main.ts 的引导通道在第一次调用时动态加载。
 * 不依赖 Electron，发送方只需要 `send`。渲染层传来的输入只在这里校验一次；
 * 引擎在 worker 线程里，首次请求时才启动，崩溃后下一次请求会重新启动。
 */
import { isAbsolute } from "node:path";
import { Worker } from "node:worker_threads";

import { IDEA_GIT_CHANNELS, type IdeaGitFilters, type IdeaGitProgress, type IdeaGitRequest } from "./idea-git-shared.js";

export interface IdeaGitSender {
  isDestroyed(): boolean;
  send(channel: string, payload: unknown): void;
}

type WorkerReply =
  | { readonly id: number; readonly ok: true; readonly result: unknown }
  | { readonly id: number; readonly ok: false; readonly message: string }
  | { readonly id: number; readonly progress: IdeaGitProgress };

interface Pending {
  readonly sender: IdeaGitSender;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

/** 一次最多取多少个提交。再多的靠滚动分批取。 */
const MAX_LOG_COUNT = 20_000;
const MAX_PATH_LENGTH = 4096;
const COMMIT_OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u;
/** 过滤器每一类最长多少个字符。 */
const FILTER_LIMITS = { branch: 512, user: 256, from: 10, to: 10, text: 256, path: MAX_PATH_LENGTH } as const;

const isFilePath = (value: unknown): value is string => typeof value === "string" && value !== "" && value.length <= MAX_PATH_LENGTH && !value.includes("\0");

let worker: Worker | undefined;
let workerStateRoot: string | undefined;
let sequence = 0;
const pending = new Map<number, Pending>();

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
  // 引擎不负责让进程活着；窗口都关了，它随进程一起结束。挂完监听再 unref，监听会把端口重新 ref 回去。
  started.unref();
  return started;
}

function parseFilters(value: unknown): IdeaGitFilters | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null) throw new Error("IdeaGit filters must be an object");
  const filters: Record<string, string> = {};
  for (const [name, limit] of Object.entries(FILTER_LIMITS)) {
    const field: unknown = Reflect.get(value, name);
    if (field === undefined) continue;
    if (typeof field !== "string" || field.length > limit) throw new Error(`IdeaGit filter ${name} must be a string of at most ${limit} characters`);
    filters[name] = field.trim();
  }
  return filters;
}

/** IPC 不带类型：在这里确认用到的字段，之后只流通 IdeaGitRequest。 */
function parseRequest(value: unknown): IdeaGitRequest {
  if (typeof value !== "object" || value === null || !("kind" in value) || !("requestId" in value) || !("repositoryRoot" in value)) throw new Error("Unknown IdeaGit request");
  const { requestId, repositoryRoot } = value;
  if (typeof requestId !== "string" || !requestId) throw new Error("IdeaGit requestId is required");
  if (typeof repositoryRoot !== "string" || !isAbsolute(repositoryRoot)) throw new Error("IdeaGit repositoryRoot must be an absolute path");
  if (value.kind === "refs") return { kind: "refs", requestId, repositoryRoot };
  if (value.kind === "log") {
    if (!("count" in value)) throw new Error("Malformed IdeaGit request");
    const { count } = value;
    if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > MAX_LOG_COUNT) throw new Error("IdeaGit count must be an integer between 1 and " + MAX_LOG_COUNT);
    const filters = "filters" in value ? parseFilters(value.filters) : undefined;
    const fingerprint = "fingerprint" in value && value.fingerprint !== undefined ? value.fingerprint : undefined;
    if (fingerprint !== undefined && (typeof fingerprint !== "string" || fingerprint.length > 512)) throw new Error("IdeaGit fingerprint must be a string of at most 512 characters");
    return { kind: "log", requestId, repositoryRoot, count, ...(filters === undefined ? {} : { filters }), ...(fingerprint === undefined ? {} : { fingerprint }) };
  }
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
      const id = ++sequence;
      pending.set(id, { sender, resolve, reject });
      target.postMessage({ id, request });
    });
  }
  throw new Error("Unknown IdeaGit message");
}
