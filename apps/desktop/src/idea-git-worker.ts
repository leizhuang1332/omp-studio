/**
 * [fork] IdeaGit 引擎的 worker 入口：一次读取一条消息，取消另发一条，单元变更再发一条。
 * 引擎模块只在这里加载，面板第一次请求之前不存在这个线程。
 */
import { parentPort, workerData } from "node:worker_threads";
import type { CommandRequestId } from "@omp-studio/client-contract";

import { readDetails, readDiff, readWorktreeDiff } from "./idea-git-details.js";
import { IdeaGitIndex } from "./idea-git-index.js";
import { IdeaGitLogCache } from "./idea-git-log.js";
import { IdeaGitMergedGraphs, readLogView } from "./idea-git-log-view.js";
import { IdeaGitProcess } from "./idea-git-process.js";
import { discoverRepositories } from "./idea-git-repositories.js";
import { readRefs } from "./idea-git-refs.js";
import type { IdeaGitChanged, IdeaGitRefs, IdeaGitRepositoryUnit, IdeaGitRequest } from "./idea-git-shared.js";
import { IdeaGitUnitWatchers } from "./idea-git-watch.js";

const git = new IdeaGitProcess();
// 磁盘索引放在 Main 传进来的状态目录下；没有传就不建索引，只是每次都重新问 git。
const stateRoot: unknown = typeof workerData === "object" && workerData !== null ? Reflect.get(workerData, "stateRoot") : undefined;
const index = typeof stateRoot === "string" && stateRoot !== "" ? new IdeaGitIndex(stateRoot) : undefined;
// 读进内存的单元历史只留在这个线程里，最多留最近用过的几个；引用没变（指纹相同）时接着用，不再问 git。
const logCache = new IdeaGitLogCache();
// 合并时间线排好的图只留当前这一份：翻页时键不变就不重读、不重排（adrs/007）。
const mergedGraphs = new IdeaGitMergedGraphs();
// 最近一次发现的结果：日志请求第一次读某个单元时，用得上里面刚读过的引用，首屏不用再读一遍分支。
let discovered: { readonly workspaceRoot: string; readonly units: readonly IdeaGitRepositoryUnit[] } | undefined;
// 正在盯着哪个工作区的单元；变更通知带着工作区根目录发回去，面板只认自己那个工作区的。
let watching: string | undefined;
// 盯着单元的 git 目录，防抖之后通知面板（adrs/007）。
const watchers = new IdeaGitUnitWatchers(unit => {
  if (watching !== undefined) port?.postMessage({ changed: { workspaceRoot: watching, unit } } satisfies IdeaGitWorkerReply);
});

export type IdeaGitWorkerRequest = { readonly id: number; readonly request: IdeaGitRequest };
export type IdeaGitWorkerCancel = { readonly cancel: string };
export type IdeaGitWorkerReply =
  | { readonly id: number; readonly ok: true; readonly result: unknown }
  | { readonly id: number; readonly ok: false; readonly message: string }
  | { readonly changed: IdeaGitChanged };

/** git 进程登记在渲染层给的 requestId 下，取消消息就是按它杀进程的。 */
function run(request: IdeaGitRequest): Promise<unknown> {
  const requestId = request.requestId as CommandRequestId;
  switch (request.kind) {
    case "refs": return readRefs(git, request.repositoryRoot, requestId);
    case "repositories":
      return discoverRepositories(git, request.workspaceRoot, requestId).then(result => {
        discovered = { workspaceRoot: request.workspaceRoot, units: result.units };
        return result;
      });
    case "log":
      return readLogView(git, request, {
        requestId,
        index,
        cache: logCache,
        merged: mergedGraphs,
        discovered: discovered?.workspaceRoot === request.workspaceRoot ? discovered.units : undefined,
      }).then(async result => {
        // 索引落盘之后再应答：应答回来，索引就一定在磁盘上了。
        await index?.flush();
        return result;
      });
    case "watch":
      watchers.sync(request.units);
      watching = request.units.length > 0 ? request.workspaceRoot : undefined;
      return Promise.resolve({ watching: request.units.length });
    case "details": return readDetails(git, request.repositoryRoot, request.oid, requestId);
    case "diff": return request.oid === undefined
      ? readWorktreeDiff(git, request.repositoryRoot, request.scope, request.path, request.oldPath, requestId)
      : readDiff(git, request.repositoryRoot, request.oid, request.path, request.oldPath, requestId);
  }
}

const port = parentPort;
if (port) {
  port.on("message", (message: IdeaGitWorkerRequest | IdeaGitWorkerCancel) => {
    if ("cancel" in message) {
      git.cancel(message.cancel);
      return;
    }
    const { id } = message;
    void run(message.request).then(
      result => port.postMessage({ id, ok: true, result } satisfies IdeaGitWorkerReply),
      (error: unknown) => port.postMessage({ id, ok: false, message: error instanceof Error ? error.message : String(error) } satisfies IdeaGitWorkerReply),
    );
  });
}
