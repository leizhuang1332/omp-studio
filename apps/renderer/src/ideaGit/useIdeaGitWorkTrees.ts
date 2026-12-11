import { useCallback, useEffect, useRef, useState } from "react";
import type { GitRepositoryReadModel, WorkspaceId } from "@omp-studio/client-contract";
import { hostErrorMessage } from "../hostError";
import { getPreviewIdeaGitWorkTree } from "../preview/ideaGitPreview";
import { usePreviewMode } from "../preview/PreviewContext";
import type { ClientStateSource } from "../workbench/types";

export type IdeaGitWorkTreeState = "idle" | "loading" | "ready" | "failed";

export interface IdeaGitWorkTreeEntry {
  /** `idle`：没有要读这个仓库。重读期间是 `loading`，上次读到的数据还在。 */
  readonly state: IdeaGitWorkTreeState;
  /** 上游的仓库读模型（`git.repository.get`）：当前分支、HEAD、每个文件的状态、版本号、进行中的操作。不是 Git 仓库、还没读到或读失败时缺省。 */
  readonly repository: GitRepositoryReadModel | undefined;
  /** 只有 `failed` 时有值。 */
  readonly error: string | undefined;
}

export interface IdeaGitWorkTrees {
  /** 按仓库目录取读模型；没在 `repositoryPaths` 里的是 `idle`。 */
  readonly get: (repositoryPath: string) => IdeaGitWorkTreeEntry;
  /** 写操作成功之后：作废重读。 */
  readonly invalidate: () => void;
}

const IDLE: IdeaGitWorkTreeEntry = { state: "idle", repository: undefined, error: undefined };
const LOADING: IdeaGitWorkTreeEntry = { state: "loading", repository: undefined, error: undefined };
const NO_ENTRIES: ReadonlyMap<string, IdeaGitWorkTreeEntry> = new Map();

/**
 * [fork] 各个仓库的上游读模型（`git.repository.get` 带 `repositoryPath`，adrs/008）：给未提交的更改和写操作的对话框用。
 * 按 `repositoryPaths` 缓存，每个仓库只读一次；写操作成功之后 `invalidate()`，上游说仓库变了也重读。
 * 嵌套仓库不走上游的共享缓存，每次读都起 `git status`，所以只读对话框和右栏用得上的那几个。
 */
export function useIdeaGitWorkTrees(client: ClientStateSource, workspaceId: WorkspaceId | undefined, repositoryPaths: readonly string[], active: boolean): IdeaGitWorkTrees {
  const { preview } = usePreviewMode();
  const [entries, setEntries] = useState<ReadonlyMap<string, IdeaGitWorkTreeEntry>>(NO_ENTRIES);
  const [attempt, setAttempt] = useState(0);
  // 一轮读取的记号：作废、换工作区、面板重新可见都开新一轮，上一轮还在路上的结果不再生效。
  const round = useRef(0);
  const asked = useRef(new Set<string>());
  const pathsKey = JSON.stringify(repositoryPaths);

  const invalidate = useCallback(() => {
    // 重读期间上次的数据还在界面上，不清空。
    setEntries(previous => new Map([...previous].map(([repositoryPath, entry]) => [repositoryPath, { state: "loading", repository: entry.repository, error: undefined }])));
    setAttempt(value => value + 1);
  }, []);

  // 只留现在用得上的仓库；换了工作区或客户端，别的仓库的读模型不留。
  useEffect(() => { setEntries(NO_ENTRIES); }, [workspaceId, client]);
  useEffect(() => {
    const wanted: ReadonlySet<string> = new Set(JSON.parse(pathsKey) as string[]);
    setEntries(previous => ([...previous.keys()].every(repositoryPath => wanted.has(repositoryPath)) ? previous : new Map([...previous].filter(([repositoryPath]) => wanted.has(repositoryPath)))));
  }, [pathsKey]);

  useEffect(() => {
    asked.current.clear();
    return () => { round.current += 1; };
  }, [attempt, workspaceId, client, preview, active]);

  useEffect(() => {
    if (preview || workspaceId === undefined || !active) return;
    const mine = round.current;
    for (const repositoryPath of JSON.parse(pathsKey) as string[]) {
      if (asked.current.has(repositoryPath)) continue;
      asked.current.add(repositoryPath);
      setEntries(previous => (previous.has(repositoryPath) ? previous : new Map(previous).set(repositoryPath, LOADING)));
      void client.query("git.repository.get", { workspaceId, repositoryPath }).then(
        repository => {
          if (mine !== round.current) return;
          setEntries(previous => new Map(previous).set(repositoryPath, { state: "ready", repository: repository.isRepository ? repository : undefined, error: undefined }));
        },
        (cause: unknown) => {
          if (mine !== round.current) return;
          setEntries(previous => new Map(previous).set(repositoryPath, { state: "failed", repository: undefined, error: hostErrorMessage(cause, String(cause)) }));
        },
      );
    }
  }, [client, preview, workspaceId, active, pathsKey, attempt]);

  // 上游说这个工作区里有仓库变了（面板自己的写操作、别的面板、外部工具）：重读。
  useEffect(() => {
    if (preview || workspaceId === undefined || !active) return;
    return client.subscribe({ scope: "all" }, event => {
      if (event.kind === "git.repository.changed" && event.repository.workspaceId === workspaceId) invalidate();
    });
  }, [client, workspaceId, preview, active, invalidate]);

  const get = useCallback((repositoryPath: string): IdeaGitWorkTreeEntry =>
    preview ? { state: "ready", repository: getPreviewIdeaGitWorkTree(repositoryPath), error: undefined } : entries.get(repositoryPath) ?? IDLE, [preview, entries]);
  return { get, invalidate };
}
