import { lstat, realpath } from "node:fs/promises";
import type { Stats } from "node:fs";
import { resolve } from "node:path";

import type { ClientError, CommandRequestId, GitOperation, GitOperationResult, WorkspaceId } from "@omp-studio/client-contract";
import { relativeWorkspacePath, type WorkspaceRegistry } from "@omp-studio/studio-host";

import { desktopText } from "./desktop-language-shared.js";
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
    options: { readonly requestId: CommandRequestId; readonly timeoutMs: number; readonly outputLimit: number; readonly phase: string },
  ) => Promise<ProcessRunResult>;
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
 * 在 `workspaceId` 项目的 `parentPath` 目录（留空 = 项目根）下执行 `git clone`。
 * 目录名取 `directoryName`，没给时从仓库地址推导。返回值里的 `path` 是新目录的
 * 工作区相对路径，文件树刷新后用它定位。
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
  const guessed = operation.directoryName ?? operation.url.replace(/[\\/]$/u, "").split(/[\\/:]/u).pop()?.replace(/\.git$/u, "") ?? "repository";
  const name = deps.sanitizeDirectoryName(guessed);
  await deps.git(parent, ["clone", "--", deps.assertRemoteUrl(operation.url), resolve(parent, name)], {
    requestId,
    timeoutMs: CLONE_TIMEOUT_MS,
    outputLimit: CLONE_OUTPUT_LIMIT,
    phase: "cloning",
  });
  return { operation: operation.kind, message: "Repository cloned", workspaceId, path: parentPath ? `${parentPath}/${name}` : name };
}
