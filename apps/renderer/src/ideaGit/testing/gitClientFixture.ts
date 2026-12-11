import type { ClientEvent, GitOperation, GitOperationResult } from "@omp-studio/client-contract";

import type { ClientStateSource } from "../../workbench/types";

export interface GitCommand {
  readonly workspaceId: string | undefined;
  /** 操作落在哪个仓库（adrs/008）；根仓库带工作区根目录。 */
  readonly repositoryPath: string | undefined;
  readonly operation: GitOperation;
}

export interface GitClientFixture {
  /** 上游写入口收到的每一次操作，按先后顺序。 */
  readonly commands: readonly GitCommand[];
  readonly client: ClientStateSource;
  /** 把一个事件发给订阅者，和 Host 发事件一样。 */
  readonly emit: (event: ClientEvent) => void;
}

/**
 * [fork] 假的上游客户端，写操作的测试用（只是测试在用）：记下上游写入口收到的操作，按 `reply` 回执；
 * `read` 回答查询（比如读某个仓库的工作区），拿得到查询名和输入。
 * 回执走真实的 waitReceipt，而且和真的 Host 一样晚一拍才到：订阅之后才发。
 */
export function gitClientFixture(reply: (operation: GitOperation) => Promise<GitOperationResult>, read?: (name: string, input: { readonly repositoryPath?: string | undefined }) => Promise<unknown>): GitClientFixture {
  const commands: GitCommand[] = [];
  const listeners = new Set<(event: ClientEvent) => void>();
  let sequence = 0;
  const emit = (event: ClientEvent) => { for (const listener of listeners) listener(event); };
  const command = async (_name: string, input: { readonly workspaceId?: string; readonly repositoryPath?: string; readonly operation: GitOperation }) => {
    const requestId = `request-${++sequence}`;
    commands.push({ workspaceId: input.workspaceId, repositoryPath: input.repositoryPath, operation: input.operation });
    setTimeout(() => {
      void reply(input.operation).then(
        result => {
          emit({ kind: "command.receipt", receipt: { requestId, status: "completed", result, observedAt: "" } } as unknown as ClientEvent);
          // 和真的 Host 一样（facade 的 onCompleted）：做成了的 Git 命令改了本地仓库，说一声仓库变了。
          emit({ kind: "git.repository.changed", repository: { workspaceId: input.workspaceId, reason: "command" } } as unknown as ClientEvent);
        },
        (error: { code: string; message: string }) => emit({ kind: "command.receipt", receipt: { requestId, status: "failed", error, observedAt: "" } } as unknown as ClientEvent),
      );
    }, 0);
    return { requestId, status: "local_pending", idempotencyKey: "", issuedAt: "" };
  };
  const subscribe = (_scope: unknown, listener: (event: ClientEvent) => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };
  const query = async (name: string, input: { readonly repositoryPath?: string | undefined }) => {
    if (read === undefined) throw new Error("这个用例没有给查询准备数据");
    return read(name, input);
  };
  // 只实现了写入口和查询用到的方法，对不上完整的 StudioClient，断言一次。
  return { commands, emit, client: { command, subscribe, query } as unknown as ClientStateSource };
}
