import type { CommandRequestId, GitOperationResult, StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import { waitReceipt } from "../hostError";

export interface CloneIntoProjectInput {
  readonly client: StudioClient;
  readonly workspaceId: WorkspaceId;
  readonly url: string;
  /** 接收克隆的项目目录（工作区相对路径）；undefined = 项目根。 */
  readonly parentPath: string | undefined;
  /** 可选目录名；留空时由 Host 从仓库地址推导。 */
  readonly directoryName: string | undefined;
  /** 可选源分支；留空时检出仓库默认分支。 */
  readonly fromBranch: string | undefined;
  /** 可选新分支；留空时不新建也不切换。 */
  readonly toBranch: string | undefined;
  /** 命令被 Host 接受后回报它的 requestId，供 cancelGitCommand() 使用。 */
  readonly onStarted?: (requestId: CommandRequestId) => void;
}

/**
 * 通过 Host 的 `git.execute`（`cloneInto`）把仓库克隆进项目，等克隆命令的终态回执。
 * 成功时返回新目录的工作区相对路径；失败（包括被取消）时带着 Host 的错误 reject。
 */
export async function cloneIntoProject(input: CloneIntoProjectInput): Promise<string> {
  const { client, workspaceId, url } = input;
  const handle = await client.command("git.execute", {
    workspaceId,
    operation: {
      kind: "cloneInto",
      url,
      ...(input.parentPath ? { parentPath: input.parentPath } : {}),
      ...(input.directoryName ? { directoryName: input.directoryName } : {}),
      ...(input.fromBranch ? { fromBranch: input.fromBranch } : {}),
      ...(input.toBranch ? { toBranch: input.toBranch } : {}),
    },
  });
  input.onStarted?.(handle.requestId);
  // 克隆没有合适的协议期限：git 进程的超时由 Host 自己掌握。
  const result = await waitReceipt<GitOperationResult>(client, handle.requestId, null);
  if (result.path === undefined) throw new Error("cloneInto receipt did not report the cloned path");
  return result.path;
}

/** 请求 Host 中止正在运行的 Git 命令；那条命令自己的回执随之失败。 */
export async function cancelGitCommand(client: StudioClient, workspaceId: WorkspaceId, requestId: CommandRequestId): Promise<void> {
  const handle = await client.command("git.execute", { workspaceId, operation: { kind: "cancel", requestId } });
  await waitReceipt(client, handle.requestId, 30_000);
}
