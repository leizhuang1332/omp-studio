import { lstat, realpath } from "node:fs/promises";
import type { Stats } from "node:fs";
import { resolve } from "node:path";

import type { ClientError, CommandRequestId, GitOperation, GitOperationResult, OperationProgress, WorkspaceId } from "@omp-studio/client-contract";
import { relativeWorkspacePath, type WorkspaceRegistry } from "@omp-studio/studio-host";

import { desktopText } from "./desktop-language-shared.js";
import { createGitProgressParser } from "./git-progress.js";
import type { ProcessRunResult } from "./git-process.js";

/**
 * [fork] Explorer「克隆到此处」的 Host 实现：把远程仓库克隆到某个项目内的目录下。
 * 结果只是该项目的一个普通子目录，不注册成新项目。
 *
 * 契约是 `GitOperation` 的 `cloneInto`。上游唯一的接入点在 git-service.ts 的
 * `execute()`（搜索 `[fork-seam]`），它把本模块需要的内部依赖在那一行注入进来。
 * 接缝清单见 doc/fork-seams.md。
 */

/** 克隆是长时间的网络传输，git-service 通用的网络超时对它太短。 */
const CLONE_TIMEOUT_MS = 10 * 60_000;
const CLONE_OUTPUT_LIMIT = 16 * 1024 * 1024;
/** 分支名预检和克隆后的建分支都是本地命令。 */
const BRANCH_TIMEOUT_MS = 60_000;
/** SSH 可达性探测：本机实测端口拒连约 2 秒失败、不可达地址 21 秒，超时卡在 10 秒。 */
const SSH_PROBE_TIMEOUT_MS = 10_000;

export type CloneIntoOperation = Extract<GitOperation, { kind: "cloneInto" }>;

/** git-service.ts 在接缝处交给本模块的全部依赖。 */
export interface CloneIntoDependencies {
  readonly registry: WorkspaceRegistry;
  /**
   * git-service 自己的 `git` 包装：参数直接作为 argv 执行、不经过 shell，
   * 并已把进程失败转换成带 Host 语义的 ClientError。
   */
  readonly git: (
    cwd: string,
    args: ReadonlyArray<string>,
    options: { readonly requestId: CommandRequestId; readonly timeoutMs: number; readonly outputLimit?: number; readonly phase: string; readonly onStderr?: (chunk: string) => void },
  ) => Promise<ProcessRunResult>;
  /** 克隆进度事件；批量克隆按 requestId 对应到各自的弹窗行。 */
  readonly onProgress: (progress: OperationProgress) => void;
  readonly assertRef: (value: string) => string;
  readonly assertRemoteUrl: (value: string) => string;
  readonly sanitizeDirectoryName: (value: string) => string;
  readonly normalizeRelativePath: (value: string) => string;
}

function invalidArgument(zh: string, en: string): ClientError {
  return { code: "INVALID_ARGUMENT", message: desktopText(zh, en) };
}

/** 目标父目录必须是项目内的真实目录：符号链接或越界目录会让克隆写到项目之外。 */
async function assertDestinationDirectory(root: string, candidate: string): Promise<void> {
  let metadata: Stats;
  try {
    metadata = await lstat(candidate);
  } catch {
    throw invalidArgument("克隆目标目录不存在", "The clone destination folder does not exist");
  }
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
    throw invalidArgument("克隆目标目录必须是项目内的真实目录", "The clone destination must be a real folder inside the project");
  }
  // realpath 同时覆盖根目录与目标目录之间被符号链接替换的中间路径段。
  if (relativeWorkspacePath(await realpath(root), await realpath(candidate)) === undefined) {
    throw invalidArgument("克隆目标目录不在当前项目内", "The clone destination is outside the project");
  }
}

/**
 * `git check-ref-format --branch` 是 git 自己的分支名规则。输出必须原样回显：
 * 在某个仓库里执行时，`@{-1}` 这类写法会被展开成别的分支名。
 */
async function isValidBranchName(deps: CloneIntoDependencies, cwd: string, name: string, requestId: CommandRequestId): Promise<boolean> {
  try {
    const checked = await deps.git(cwd, ["check-ref-format", "--branch", name], { requestId, timeoutMs: BRANCH_TIMEOUT_MS, phase: "validating" });
    return checked.stdout.trim() === name;
  } catch (error) {
    // 语法错误被 displayError 归为 INTERNAL_ERROR；git 不可用、取消、超时保留各自的语义。
    if ((error as ClientError).code === "INTERNAL_ERROR") return false;
    throw error;
  }
}

/**
 * 仓库池的仓库先探测 SSH：`git ls-remote` 失败（连不上、认证失败、无权限、超时）都算不通，
 * 回退到 HTTP。HTTP 不探测，克隆时才会弹登录框。探测期间的取消不用在这里识别，
 * 下一步克隆开始前 HostProcessRunner 会拒绝已取消的请求。
 */
async function sshReachable(deps: CloneIntoDependencies, cwd: string, url: string, requestId: CommandRequestId): Promise<boolean> {
  try {
    await deps.git(cwd, ["ls-remote", "--", url], { requestId, timeoutMs: SSH_PROBE_TIMEOUT_MS, phase: "probing" });
    return true;
  } catch {
    return false;
  }
}

/**
 * 克隆后从检出的提交新建并切到 `to`。克隆只带出一个本地分支，所以 `to` 与当前分支
 * 同名（含 To === From）就是不新建也不切换。
 */
async function switchToNewBranch(deps: CloneIntoDependencies, target: string, to: string, requestId: CommandRequestId, path: string): Promise<void> {
  const options = { requestId, timeoutMs: BRANCH_TIMEOUT_MS, phase: "creating-branch" };
  try {
    // detached HEAD 输出空串，空仓库输出未出生的分支名，退出码都是 0。
    const current = (await deps.git(target, ["branch", "--show-current"], options)).stdout.trim();
    if (current !== to) await deps.git(target, ["switch", "-c", to], options);
  } catch (error) {
    const failure = error as ClientError;
    // 取消、超时（UNAVAILABLE）和 git 不可用（CAPABILITY_UNAVAILABLE）保留原语义。
    if (failure.code === "UNAVAILABLE" || failure.code === "CAPABILITY_UNAVAILABLE") throw error;
    throw { code: failure.code, message: `${desktopText(`仓库已克隆到 ${path}，但未能创建分支 ${to}`, `Repository cloned to ${path}, but branch ${to} was not created`)}\n${failure.message}` };
  }
}

/**
 * 在 `workspaceId` 项目的 `parentPath` 目录（留空 = 项目根）下执行 `git clone`。
 * 地址有两种：手输的 `url` 原样克隆；仓库池的 `repository` 先探测 SSH，不通就走 HTTP。
 * 目录名取 `directoryName`，其次仓库池的名称，最后从地址推导。`fromBranch` 是检出的分支
 * （留空 = 仓库默认分支），`toBranch` 非空时在它之上新建该分支并切换。返回值里的 `path` 是
 * 新目录的工作区相对路径，文件树刷新后用它定位；`via` 是仓库池仓库实际使用的传输。
 */
export async function cloneIntoDirectory(
  operation: CloneIntoOperation,
  workspaceId: WorkspaceId,
  requestId: CommandRequestId,
  deps: CloneIntoDependencies,
): Promise<GitOperationResult> {
  const root = deps.registry.get(workspaceId)?.canonicalPath;
  if (root === undefined) throw invalidArgument("项目不存在", "Unknown workspace id");
  const parentPath = operation.parentPath ? deps.normalizeRelativePath(operation.parentPath) : "";
  const parent = parentPath ? resolve(root, ...parentPath.split("/")) : root;
  await assertDestinationDirectory(root, parent);
  const pool = operation.repository;
  const ssh = pool?.urlSsh || undefined;
  const http = pool?.urlHttp || undefined;
  const source = http ?? ssh ?? operation.url;
  if (source === undefined) throw invalidArgument("缺少仓库地址", "A repository URL is required");
  // 用 HTTP 那条地址推导目录名，换传输时目录名不变。
  const guessed = operation.directoryName ?? pool?.name ?? source.replace(/[\\/]$/u, "").split(/[\\/:]/u).pop()?.replace(/\.git$/u, "") ?? "repository";
  const name = deps.sanitizeDirectoryName(guessed);
  const from = operation.fromBranch || undefined;
  const to = operation.toBranch || undefined;
  // To 的失败发生在克隆之后：语法先挡在这里，不留「仓库已克隆、分支没建」的半成品。
  if (to !== undefined && !(await isValidBranchName(deps, parent, deps.assertRef(to), requestId))) {
    throw invalidArgument("分支名无效", "Invalid branch name");
  }
  const target = resolve(parent, name);
  // 同一批里已判定 SSH 不通时带 skipSsh，不再探测。
  const useSsh = ssh !== undefined && operation.skipSsh !== true && (await sshReachable(deps, parent, deps.assertRemoteUrl(ssh), requestId));
  const url = useSsh ? ssh : source;
  // `--progress` 即使在非 tty 下也会把进度写到 stderr；解析后按 `cloning.*` 阶段发出去。
  const parser = createGitProgressParser((update) => deps.onProgress({
    requestId,
    domain: "git",
    phase: `cloning.${update.phase}`,
    message: update.percent === undefined ? "" : `${update.percent}%`,
    ...(update.percent === undefined ? {} : { percent: update.percent }),
    ...(update.receivedBytes === undefined ? {} : { receivedBytes: update.receivedBytes }),
  }));
  await deps.git(parent, ["clone", "--progress", ...(from ? ["--branch", deps.assertRef(from)] : []), "--", deps.assertRemoteUrl(url), target], {
    requestId,
    timeoutMs: CLONE_TIMEOUT_MS,
    outputLimit: CLONE_OUTPUT_LIMIT,
    phase: "cloning",
    onStderr: parser,
  });
  const path = parentPath ? `${parentPath}/${name}` : name;
  if (to !== undefined) await switchToNewBranch(deps, target, to, requestId, path);
  const via = pool === undefined ? undefined : url === ssh ? "ssh" : "http";
  return { operation: operation.kind, message: "Repository cloned", workspaceId, path, ...(via ? { via } : {}) };
}
