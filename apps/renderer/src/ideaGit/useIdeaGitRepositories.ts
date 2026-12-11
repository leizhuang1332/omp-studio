import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkspaceId } from "@omp-studio/client-contract";
import type { IdeaGitApi, IdeaGitRepositories, IdeaGitRepositoryUnit, IdeaGitWatchUnit } from "../../../desktop/src/idea-git-shared";
import { hostErrorMessage } from "../hostError";
import { getPreviewIdeaGitRepositories } from "../preview/ideaGitPreview";
import { usePreviewMode } from "../preview/PreviewContext";
import type { ClientStateSource } from "../workbench/types";

/** `idle`：没有工作区可读；`unavailable`：这个形态没有桌面桥。 */
export type IdeaGitRepositoriesState = "idle" | "loading" | "ready" | "failed" | "unavailable";

/** `changed` 通道的事件在这段时间内合并：每个变了的单元只重读一次引用。 */
export const REFS_DEBOUNCE_MS = 300;

export interface IdeaGitRepositoriesRead {
  readonly state: IdeaGitRepositoriesState;
  /** `ready` 时有值；重读期间和读失败之后留着上一次的。 */
  readonly units: readonly IdeaGitRepositoryUnit[];
  /** 扫描到了上界，更深处没有找。 */
  readonly truncated: boolean;
  /** 跳过了几个认不出的仓库。 */
  readonly skipped: number;
  /** 只有 `failed` 时有值。 */
  readonly error: string | undefined;
  /** 重做发现：面板变得可见、手动刷新、上游说仓库变了（硬性要求 17）。写操作成功之后上游自己会说一声，不另外重做。 */
  readonly reload: () => void;
  /** 只重读这几个单元自己的引用：`changed` 通道点名了它们，或者日志的应答说它们变了。读不出来的单元靠重做发现去掉。 */
  readonly reread: (keys: readonly string[]) => void;
}

interface Snapshot {
  readonly state: IdeaGitRepositoriesState;
  readonly units: readonly IdeaGitRepositoryUnit[];
  readonly truncated: boolean;
  readonly skipped: number;
  readonly error: string | undefined;
}

const IDLE: Snapshot = { state: "idle", units: [], truncated: false, skipped: 0, error: undefined };
const UNAVAILABLE: Snapshot = { ...IDLE, state: "unavailable" };
const LOADING: Snapshot = { ...IDLE, state: "loading" };
const discovered = (repositories: IdeaGitRepositories): Snapshot =>
  ({ state: "ready", units: repositories.units, truncated: repositories.truncated, skipped: repositories.skipped, error: undefined });

let sequence = 0;

/**
 * [fork] IdeaGit 的发现：预览读演示数据，真实读 Main 私有桥，找出工作区里的仓库和 worktree，按公共目录合并成日志单元（adrs/007）。
 * 发现只在面板变得可见、手动刷新、上游的 `git.repository.changed` 时重做，不轮询。
 * 某个单元自己变了（提交、切分支、抓取）走 `changed` 通道：合并 300 毫秒内的事件，只重读变了的单元的引用，不重扫工作区；
 * 同时告诉面板（`onChanged`），未提交的更改跟着重读——上游只盯着工作区根目录那个仓库，嵌套仓库的变化只有这里知道。
 * 发现之后告诉引擎盯住这些单元的 `.git`；面板隐藏或卸载时全部松开。
 */
export function useIdeaGitRepositories(client: ClientStateSource, workspaceId: WorkspaceId | undefined, workspaceRoot: string | undefined, visible: boolean, onChanged?: () => void): IdeaGitRepositoriesRead {
  const { preview } = usePreviewMode();
  const bridge = preview ? undefined : globalThis.ompStudioIdeaGit;
  const [snapshot, setSnapshot] = useState<Snapshot>(() => (preview ? discovered(getPreviewIdeaGitRepositories()) : bridge ? LOADING : UNAVAILABLE));
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt(value => value + 1), []);
  // 最新的单元：`changed` 事件和日志的 `stale` 来的时候按它找单元。
  const latest = useRef(snapshot);
  useEffect(() => { latest.current = snapshot; });
  // `changed` 通道合并完之后告诉面板；面板传进来的函数每次渲染都可能是新的，按最新的一份调。
  const changed = useRef(onChanged);
  useEffect(() => { changed.current = onChanged; });
  // 在路上的请求：发现、引用、监视各记各的请求号，重发之前先取消，换工作区和卸载时全部取消。
  const inflight = useRef({ discovery: undefined as string | undefined, refs: new Set<string>(), watch: undefined as string | undefined });
  // 同一个工作区里第几代读取：换了一代，晚到的引用不再生效。
  const generation = useRef(0);
  // 盯着的是哪个工作区；引擎那边是不是真的有它的监视要松开。
  const watched = useRef<{ readonly root: string | undefined; readonly established: boolean }>({ root: undefined, established: false });
  const latestWatch = useRef<string | undefined>(undefined);

  const sendWatch = useCallback((root: string, units: readonly IdeaGitWatchUnit[]) => {
    if (bridge === undefined) return;
    if (inflight.current.watch !== undefined) void bridge.cancel(inflight.current.watch);
    const requestId = `idea-git:watch:${++sequence}`;
    inflight.current.watch = requestId;
    latestWatch.current = requestId;
    watched.current = { root, established: true };
    const forget = () => { if (inflight.current.watch === requestId) inflight.current.watch = undefined; };
    // 没盯成（引擎出错）：记成没盯过，下次名单变了再发；面板还有手动刷新兜底。
    void bridge.request({ kind: "watch", requestId, workspaceRoot: root, units }).then(forget, () => {
      forget();
      if (latestWatch.current === requestId) watched.current = { root, established: false };
    });
  }, [bridge]);

  useEffect(() => {
    if (preview) { setSnapshot(discovered(getPreviewIdeaGitRepositories())); return; }
    if (bridge === undefined) { setSnapshot(UNAVAILABLE); return; }
    generation.current += 1;
    const mine = generation.current;
    if (workspaceRoot === undefined) { setSnapshot(IDLE); return; }
    // 面板没打开：已经发现的留着，打开时再读。
    if (!visible) return;
    // 重读期间继续显示已有的单元。
    setSnapshot(previous => ({ ...previous, state: "loading", error: undefined }));
    const requestId = `idea-git:repositories:${++sequence}`;
    inflight.current.discovery = requestId;
    const forget = () => { if (inflight.current.discovery === requestId) inflight.current.discovery = undefined; };
    void bridge.request({ kind: "repositories", requestId, workspaceRoot }).then(
      repositories => { forget(); if (mine === generation.current) setSnapshot(discovered(repositories)); },
      (cause: unknown) => {
        forget();
        if (mine === generation.current) setSnapshot(previous => ({ ...previous, state: "failed", error: hostErrorMessage(cause, String(cause)) }));
      },
    );
    return () => {
      generation.current += 1;
      if (inflight.current.discovery !== undefined) void bridge.cancel(inflight.current.discovery);
      inflight.current.discovery = undefined;
    };
  }, [bridge, preview, workspaceRoot, visible, attempt]);

  /** 只重读这些单元自己的引用，用它替换 `units` 里那一个单元的 `refs`；不认识或者已经读不出来的单元靠重做发现。 */
  const reread = useCallback((keys: readonly string[]) => {
    if (preview || bridge === undefined) return;
    const mine = generation.current;
    for (const key of keys) {
      const unit = latest.current.units.find(candidate => candidate.key === key);
      // 日志说它变了，可发现的结果里已经没有它：发现的结果旧了。
      if (unit === undefined) { reload(); continue; }
      const requestId = `idea-git:refs:${++sequence}`;
      inflight.current.refs.add(requestId);
      void bridge.request({ kind: "refs", requestId, repositoryRoot: unit.root }).then(
        refs => {
          inflight.current.refs.delete(requestId);
          // 目录不在了、不再是仓库：重做发现把它去掉。
          if (refs === undefined) { if (mine === generation.current) reload(); return; }
          if (mine !== generation.current) return;
          // 指纹没变就还是原来那个对象：靠它判断要不要重读日志的 hook 不会白重读一次。
          setSnapshot(previous => ({
            ...previous,
            units: previous.units.map(candidate => (candidate.key === key && candidate.refs.fingerprint !== refs.fingerprint ? { ...candidate, refs } : candidate)),
          }));
        },
        () => {
          inflight.current.refs.delete(requestId);
          if (mine === generation.current) reload();
        },
      );
    }
  }, [bridge, preview, reload]);

  // 某个单元的 `.git` 变了：合并 300 毫秒内的事件，对每个变了的单元只重读它自己的引用。
  useEffect(() => {
    if (preview || bridge === undefined) return;
    const pending = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = bridge.onChanged(event => {
      if (event.workspaceRoot !== workspaceRoot) return;
      pending.add(event.unit);
      clearTimeout(timer);
      timer = setTimeout(() => { const keys = [...pending]; pending.clear(); changed.current?.(); reread(keys); }, REFS_DEBOUNCE_MS);
    });
    return () => { clearTimeout(timer); unsubscribe(); };
  }, [bridge, preview, workspaceRoot, reread]);
  // 上游说这个工作区里有仓库变了（别的面板、外部工具）：重做发现。
  useEffect(() => {
    if (preview || bridge === undefined || workspaceId === undefined) return;
    return client.subscribe({ scope: "all" }, event => {
      if (event.kind === "git.repository.changed" && event.repository.workspaceId === workspaceId) reload();
    });
  }, [client, workspaceId, preview, bridge, reload]);

  // 盯住发现的单元：每个工作树的 git 目录各盯一份 HEAD，公共目录的引用大家共用。面板隐藏时全部松开。
  const watchScope = JSON.stringify([visible, snapshot.units.map(unit => [unit.key, unit.commonDir, unit.worktrees.map(worktree => worktree.gitDir)])]);
  useEffect(() => {
    if (preview || bridge === undefined) return;
    // 换了工作区：先把上一个工作区的监视松开。
    if (watched.current.established && watched.current.root !== workspaceRoot && watched.current.root !== undefined) sendWatch(watched.current.root, []);
    if (workspaceRoot === undefined) { watched.current = { root: undefined, established: false }; return; }
    // 从来没盯过、现在也不用盯：不必发一个空的。
    if (!visible && !(watched.current.established && watched.current.root === workspaceRoot)) return;
    // 还没发现出单元：等发现了再盯，不先发一个空的（已经盯着的照常更新名单）。
    if (visible && latest.current.units.length === 0 && !watched.current.established) return;
    sendWatch(workspaceRoot, visible
      ? latest.current.units.map(unit => ({ key: unit.key, commonDir: unit.commonDir, gitDirs: unit.worktrees.map(worktree => worktree.gitDir) }))
      : []);
  }, [bridge, preview, workspaceRoot, watchScope, visible, sendWatch]);

  // 卸载：取消还在路上的请求，松开全部监视。
  useEffect(() => {
    if (preview || bridge === undefined) return;
    return () => {
      for (const requestId of [inflight.current.discovery, inflight.current.watch, ...inflight.current.refs]) {
        if (requestId !== undefined) void bridge.cancel(requestId);
      }
      inflight.current = { discovery: undefined, refs: new Set(), watch: undefined };
      const { root, established } = watched.current;
      if (root !== undefined && established) void bridge.request({ kind: "watch", requestId: `idea-git:watch:${++sequence}`, workspaceRoot: root, units: [] });
    };
  }, [bridge, preview]);
  return { state: snapshot.state, units: snapshot.units, truncated: snapshot.truncated, skipped: snapshot.skipped, error: snapshot.error, reload, reread };
}
