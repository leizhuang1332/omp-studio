import type { GitOperation, GitOperationResult, WorkspaceId } from "@omp-studio/client-contract";

import { waitReceipt } from "../../hostError";
import type { ClientStateSource } from "../../workbench/types";

/**
 * [fork] IdeaGit 唯一调用上游 `git.execute` 的地方（adrs/002）。每个 Host 只有一个写队列，
 * 所以 IdeaGit 不私自发写命令：交给上游，上游 Git 面板和 IdeaGit 就会一起更新。
 * `repositoryPath` 永远显式带：操作落在工作区里的哪个仓库（adrs/008），根仓库带工作区根目录；
 * 路径校验只在上游的 git-service.ts 里做。成功返回上游的结果；失败抛出上游给的原因。
 */
export async function gitExecute(client: ClientStateSource, workspaceId: WorkspaceId | undefined, repositoryPath: string, operation: GitOperation): Promise<GitOperationResult> {
  const handle = await client.command("git.execute", { ...(workspaceId === undefined ? {} : { workspaceId }), repositoryPath, operation });
  return waitReceipt<GitOperationResult>(client, handle.requestId, 120_000);
}
