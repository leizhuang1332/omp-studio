import type { ClientEvent, CommandRequestId, GitOperationResult, OperationProgress, StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import { waitReceipt } from "../hostError";

/** 来自仓库池的仓库：Host 先探测 `urlSsh`，不通就走 `urlHttp`。 */
export interface CloneIntoRepository {
  readonly name?: string | undefined;
  readonly urlSsh?: string | undefined;
  readonly urlHttp?: string | undefined;
}

export interface CloneIntoProjectInput {
  readonly client: StudioClient;
  readonly workspaceId: WorkspaceId;
  /** 手输的仓库地址；与 `repository` 二选一，留空时不发。 */
  readonly url: string | undefined;
  readonly repository?: CloneIntoRepository | undefined;
  /** 同一批里已判定某主机的 SSH 不通时为 true：不再探测，直接走 HTTP。 */
  readonly skipSsh?: boolean | undefined;
  /** 接收克隆的项目目录（工作区相对路径）；undefined = 项目根。 */
  readonly parentPath: string | undefined;
  /** 可选目录名；留空时由 Host 取仓库池的名称，或从仓库地址推导。 */
  readonly directoryName: string | undefined;
  /** 可选源分支；留空时检出仓库默认分支。 */
  readonly fromBranch: string | undefined;
  /** 可选新分支；留空时不新建也不切换。 */
  readonly toBranch: string | undefined;
  /** 命令被 Host 接受后回报它的 requestId，供 cancelGitCommand() 使用。 */
  readonly onStarted?: (requestId: CommandRequestId) => void;
  /** 克隆期间 Host 推送的进度事件（`operation.progress`）。 */
  readonly onProgress?: (progress: OperationProgress) => void;
}

/** 克隆结果：新目录的工作区相对路径；仓库池的仓库还带实际使用的传输。 */
export interface CloneIntoResult {
  readonly path: string;
  readonly via?: "ssh" | "http" | undefined;
}

/**
 * 通过 Host 的 `git.execute`（`cloneInto`）把仓库克隆进项目，等克隆命令的终态回执。
 * 成功时返回新目录的工作区相对路径；失败（包括被取消）时带着 Host 的错误 reject。
 */
export async function cloneIntoProject(input: CloneIntoProjectInput): Promise<CloneIntoResult> {
  const { client, workspaceId, url, repository } = input;
  const handle = await client.command("git.execute", {
    workspaceId,
    operation: {
      kind: "cloneInto",
      ...(url ? { url } : {}),
      ...(repository ? { repository: {
        ...(repository.name ? { name: repository.name } : {}),
        ...(repository.urlSsh ? { urlSsh: repository.urlSsh } : {}),
        ...(repository.urlHttp ? { urlHttp: repository.urlHttp } : {}),
      } } : {}),
      ...(input.skipSsh === true ? { skipSsh: true } : {}),
      ...(input.parentPath ? { parentPath: input.parentPath } : {}),
      ...(input.directoryName ? { directoryName: input.directoryName } : {}),
      ...(input.fromBranch ? { fromBranch: input.fromBranch } : {}),
      ...(input.toBranch ? { toBranch: input.toBranch } : {}),
    },
  });
  input.onStarted?.(handle.requestId);
  // 克隆没有合适的协议期限：git 进程的超时由 Host 自己掌握。
  const result = await waitReceipt<GitOperationResult>(client, handle.requestId, null, {
    onEvent: (event: ClientEvent) => {
      if (event.kind === "operation.progress" && event.progress.requestId === handle.requestId) input.onProgress?.(event.progress);
    },
  });
  if (result.path === undefined) throw new Error("cloneInto receipt did not report the cloned path");
  return { path: result.path, ...(result.via ? { via: result.via } : {}) };
}

/** 请求 Host 中止正在运行的 Git 命令；那条命令自己的回执随之失败。 */
export async function cancelGitCommand(client: StudioClient, workspaceId: WorkspaceId, requestId: CommandRequestId): Promise<void> {
  const handle = await client.command("git.execute", { workspaceId, operation: { kind: "cancel", requestId } });
  await waitReceipt(client, handle.requestId, 30_000);
}
