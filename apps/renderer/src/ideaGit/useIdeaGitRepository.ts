import { useCallback, useEffect, useState } from "react";
import type { GitRepositoryReadModel, WorkspaceId } from "@omp-studio/client-contract";
import type { IdeaGitRefs } from "../../../desktop/src/idea-git-shared";
import { hostErrorMessage } from "../hostError";
import { usePreviewMode } from "../preview/PreviewContext";
import { getPreviewIdeaGitRefs, getPreviewWorkTree } from "../preview/ideaGitPreview";
import type { ClientStateSource } from "../workbench/types";

/** `unavailable`：这个形态没有桌面桥；`not-a-repository`：工作区不在 Git 仓库里。 */
export type IdeaGitRepositoryState = "loading" | "ready" | "not-a-repository" | "failed" | "unavailable";

export interface IdeaGitRepositoryRead {
  readonly state: IdeaGitRepositoryState;
  /** 只有 `ready` 时有值。 */
  readonly refs: IdeaGitRefs | undefined;
  /** 只有 `failed` 时有值。 */
  readonly error: string | undefined;
  /**
   * 上游的工作区读模型（`git.repository.get`）：当前分支、HEAD、每个文件的状态、版本号、进行中的操作。
   * 不是 Git 仓库、没有工作区或还没读到时缺省。
   */
  readonly workTree: GitRepositoryReadModel | undefined;
  /** 只有上游读取失败时才有值。分支树的读取不受影响。 */
  readonly workTreeFailed: string | undefined;
  /** 分支树和工作区一起重读。 */
  readonly refresh: () => void;
}

interface Snapshot {
  readonly state: IdeaGitRepositoryState;
  readonly refs: IdeaGitRefs | undefined;
  readonly error: string | undefined;
}

/** 没有工作区、或者还没读到时的工作区读取结果。始终是同一个对象，React 不会为它重画。 */
const NO_WORK_TREE = { repository: undefined, failed: undefined };

let sequence = 0;

/**
 * [fork] IdeaGit 的仓库读取：预览读演示数据，真实读 Main 私有桥；另外读上游的工作区读模型，给未提交的更改和写操作用。
 * 自动刷新靠上游的 `git.repository.changed`。Host 要先对这个工作区读过或写过才监视它的 `.git`，
 * 所以分支树读出来之后先读一次工作区。
 */
export function useIdeaGitRepository(client: ClientStateSource, workspaceId: WorkspaceId | undefined, repositoryRoot: string | undefined, active: boolean): IdeaGitRepositoryRead {
  const { preview } = usePreviewMode();
  const bridge = preview ? undefined : globalThis.ompStudioIdeaGit;
  const [snapshot, setSnapshot] = useState<Snapshot>(() =>
    preview ? { state: "ready", refs: getPreviewIdeaGitRefs(), error: undefined }
      : bridge ? { state: "loading", refs: undefined, error: undefined }
        : { state: "unavailable", refs: undefined, error: undefined });
  const [workTree, setWorkTree] = useState<{ readonly repository: GitRepositoryReadModel | undefined; readonly failed: string | undefined }>(() =>
    preview ? { repository: getPreviewWorkTree(), failed: undefined } : NO_WORK_TREE);
  const [attempt, setAttempt] = useState(0);
  const refresh = useCallback(() => setAttempt(value => value + 1), []);

  useEffect(() => {
    if (preview) { setSnapshot({ state: "ready", refs: getPreviewIdeaGitRefs(), error: undefined }); return; }
    if (bridge === undefined) { setSnapshot({ state: "unavailable", refs: undefined, error: undefined }); return; }
    if (repositoryRoot === undefined) { setSnapshot({ state: "not-a-repository", refs: undefined, error: undefined }); return; }
    if (!active) return;
    // 刷新期间继续显示已有的分支；第一次读或上次失败时显示加载中。
    setSnapshot(previous => (previous.refs ? previous : { ...previous, state: "loading" }));
    const requestId = `idea-git:refs:${++sequence}`;
    let alive = true;
    void bridge.request({ kind: "refs", requestId, repositoryRoot }).then(
      refs => { if (alive) setSnapshot({ state: refs ? "ready" : "not-a-repository", refs, error: undefined }); },
      (cause: unknown) => { if (alive) setSnapshot({ state: "failed", refs: undefined, error: hostErrorMessage(cause, String(cause)) }); },
    );
    // 卸载、换仓库、再刷新都会走到这里：晚到的结果不生效，还在跑的 git 进程被取消。
    return () => { alive = false; void bridge.cancel(requestId); };
  }, [bridge, preview, repositoryRoot, active, attempt]);

  useEffect(() => {
    if (preview) { setWorkTree({ repository: getPreviewWorkTree(), failed: undefined }); return; }
    if (workspaceId === undefined) { setWorkTree(NO_WORK_TREE); return; }
    if (!active) return;
    let alive = true;
    void client.query("git.repository.get", { workspaceId }).then(
      repository => { if (alive) setWorkTree({ repository: repository.isRepository ? repository : undefined, failed: undefined }); },
      (cause: unknown) => { if (alive) setWorkTree({ repository: undefined, failed: hostErrorMessage(cause, String(cause)) }); },
    );
    return () => { alive = false; };
  }, [client, workspaceId, preview, active, attempt]);

  useEffect(() => {
    if (preview || workspaceId === undefined || !active) return;
    return client.subscribe({ scope: "all" }, event => {
      if (event.kind === "git.repository.changed" && event.repository.workspaceId === workspaceId) refresh();
    });
  }, [client, workspaceId, preview, active, refresh]);

  return { state: snapshot.state, refs: snapshot.refs, error: snapshot.error, workTree: workTree.repository, workTreeFailed: workTree.failed, refresh };
}
