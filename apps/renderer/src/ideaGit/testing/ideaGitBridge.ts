import type { IdeaGitApi, IdeaGitChanged, IdeaGitRequest } from "../../../../desktop/src/idea-git-shared";

export interface IdeaGitBridgeFixture {
  /** 桥收到的每一个请求，按先后顺序。 */
  readonly requests: readonly IdeaGitRequest[];
  /** 取消过的请求号。 */
  readonly cancelled: readonly string[];
  readonly bridge: IdeaGitApi;
  /** 和引擎一样发一个 `changed` 事件：某个单元的 `.git` 变了。 */
  readonly changed: (event: IdeaGitChanged) => void;
}

/** [fork] 假的桌面桥（只是测试在用）：按 `answer` 回答读请求，记下请求和取消；`changed` 通道想发就发。 */
export function ideaGitBridgeFixture(answer: (request: IdeaGitRequest) => unknown): IdeaGitBridgeFixture {
  const requests: IdeaGitRequest[] = [];
  const cancelled: string[] = [];
  const listeners = new Set<(event: IdeaGitChanged) => void>();
  const bridge = {
    request: (request: IdeaGitRequest) => new Promise(resolve => { requests.push(request); resolve(answer(request)); }),
    cancel: async (requestId: string) => { cancelled.push(requestId); },
    onProgress: () => () => undefined,
    onChanged: (listener: (event: IdeaGitChanged) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  // 桥只按请求种类回答，对不上 request 的泛型签名，断言一次。
  return { requests, cancelled, bridge: bridge as unknown as IdeaGitApi, changed: event => { for (const listener of listeners) listener(event); } };
}
