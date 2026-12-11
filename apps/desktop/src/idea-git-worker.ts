/**
 * [fork] IdeaGit 引擎的 worker 入口：一次读取一条消息，取消另发一条。
 * 引擎模块只在这里加载，面板第一次请求之前不存在这个线程。
 */
import { parentPort, workerData } from "node:worker_threads";
import type { CommandRequestId } from "@omp-studio/client-contract";

import { readDetails, readDiff } from "./idea-git-details.js";
import { readBlame } from "./idea-git-blame.js";
import { IdeaGitIndex } from "./idea-git-index.js";
import { IdeaGitLogCache, readLog } from "./idea-git-log.js";
import { IdeaGitProcess } from "./idea-git-process.js";
import { readRefs } from "./idea-git-refs.js";
import type { IdeaGitRefs, IdeaGitRequest } from "./idea-git-shared.js";

const git = new IdeaGitProcess();
// 磁盘索引放在 Main 传进来的状态目录下；没有传就不建索引，只是每次都重新问 git。
const stateRoot: unknown = typeof workerData === "object" && workerData !== null ? Reflect.get(workerData, "stateRoot") : undefined;
const index = typeof stateRoot === "string" && stateRoot !== "" ? new IdeaGitIndex(stateRoot) : undefined;
// 读进内存的历史和顺序只留在这个线程里；引用没变（指纹相同）时接着用，不再问 git。
const logCache = new IdeaGitLogCache();
// 面板先读分支和标签（拿指纹），紧接着要第一页日志：把刚读到的那一份留给下一步，首屏不用再读一遍（大仓库上要几百毫秒）。
let lastRefs: { readonly repositoryRoot: string; readonly refs: IdeaGitRefs } | undefined;

export type IdeaGitWorkerRequest = { readonly id: number; readonly request: IdeaGitRequest };
export type IdeaGitWorkerCancel = { readonly cancel: string };
export type IdeaGitWorkerReply =
  | { readonly id: number; readonly ok: true; readonly result: unknown }
  | { readonly id: number; readonly ok: false; readonly message: string };

/** git 进程登记在渲染层给的 requestId 下，取消消息就是按它杀进程的。 */
function run(request: IdeaGitRequest): Promise<unknown> {
  const requestId = request.requestId as CommandRequestId;
  switch (request.kind) {
    case "refs": return readRefs(git, request.repositoryRoot, requestId).then(refs => {
      if (refs !== undefined) lastRefs = { repositoryRoot: request.repositoryRoot, refs };
      return refs;
    });
    case "log": {
      const refs = lastRefs?.repositoryRoot === request.repositoryRoot && lastRefs.refs.fingerprint === request.fingerprint ? lastRefs.refs : undefined;
      return readLog(git, request.repositoryRoot, request.count, { requestId, index, cache: logCache, fingerprint: request.fingerprint, filters: request.filters, refs }).then(async page => {
        // 索引落盘之后再应答：应答回来，索引就一定在磁盘上了。
        await index?.flush();
        return page;
      });
    }
    case "details": return readDetails(git, request.repositoryRoot, request.oid, requestId);
    case "diff": return readDiff(git, request.repositoryRoot, request.oid, request.path, request.oldPath, requestId);
    case "blame": return readBlame(git, request.repositoryRoot, request.path, request.oid, requestId);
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
