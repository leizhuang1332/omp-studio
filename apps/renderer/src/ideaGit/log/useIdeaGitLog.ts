import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { IdeaGitFilters, IdeaGitLogPage } from "../../../../desktop/src/idea-git-shared";
import { hostErrorMessage } from "../../hostError";
import { getPreviewIdeaGitLog } from "../../preview/ideaGitPreview";
import { usePreviewMode } from "../../preview/PreviewContext";

/** 一批取多少个提交。 */
export const LOG_PAGE_SIZE = 200;
/** 离底部还有这么多行时开始取下一批。 */
export const LOAD_AHEAD = 20;

/** `idle`：还不知道读哪个仓库，还没有读过。 */
export type IdeaGitLogState = "idle" | "loading" | "ready" | "failed";

interface Snapshot {
  readonly state: IdeaGitLogState;
  /** `page` 是哪个仓库、哪一组过滤器下的。 */
  readonly scope: string | undefined;
  readonly page: IdeaGitLogPage | undefined;
  /** 只有第一次读失败时才有值。 */
  readonly error: string | undefined;
  /** 正在取更早的提交。 */
  readonly loadingMore: boolean;
  /** 上一批更早的提交没取下来。不再自动重试，等用户点了重试再取。 */
  readonly stalled: boolean;
}

export interface IdeaGitLogRead {
  readonly state: IdeaGitLogState;
  readonly page: IdeaGitLogPage | undefined;
  readonly error: string | undefined;
  readonly loadingMore: boolean;
  readonly stalled: boolean;
  /** 取下一批更早的提交。取的过程中和取完之后列表都不会缩回去。 */
  readonly loadMore: () => void;
  /** 重新读一遍，数量和已经取到的一样。 */
  readonly reload: () => void;
}

const IDLE: Snapshot = { state: "idle", scope: undefined, page: undefined, error: undefined, loadingMore: false, stalled: false };

let sequence = 0;

/**
 * [fork] IdeaGit 的提交日志：预览读演示数据，真实读 Main 私有桥。
 * 仓库的指纹变了（新的提交、切了分支、外部工具改了仓库）就重读，数量不变；滚动到底部由 loadMore 往前翻。
 * 换了过滤器就从第一批重新读，原来的提交不留着。
 */
export function useIdeaGitLog(repositoryRoot: string | undefined, fingerprint: string | undefined, active: boolean, filters?: IdeaGitFilters | undefined): IdeaGitLogRead {
  const { preview } = usePreviewMode();
  const bridge = preview ? undefined : globalThis.ompStudioIdeaGit;
  // 传进来的过滤器每次渲染都可能是新的对象：按内容算一份稳定的，否则每渲染一次就重读一次。
  // 仓库加过滤器定了「哪一份提交」；指纹变了只是这一份要重读，已取到的行数照旧。
  const filterScope = JSON.stringify(filters ?? null);
  const applied = useMemo(() => {
    // 过滤器只有字符串字段，从 JSON 读回来的就是原来的对象。
    return (JSON.parse(filterScope) as IdeaGitFilters | null) ?? undefined;
  }, [filterScope]);
  const scope = `${repositoryRoot ?? ""}\n${filterScope}`;
  const [snapshot, setSnapshot] = useState<Snapshot>(() =>
    preview ? { ...IDLE, state: "ready", page: getPreviewIdeaGitLog(applied) } : IDLE);
  const [attempt, setAttempt] = useState(0);
  // 已经取到多少个提交：刷新时按这个数重读。换了仓库、过滤器、指纹，翻页、卸载，都会让还在路上的结果作废。
  const loaded = useRef(0);
  const scopeRef = useRef<string | undefined>(undefined);
  const generation = useRef(0);
  const inflight = useRef<string | undefined>(undefined);

  const cancel = useCallback(() => {
    if (bridge !== undefined && inflight.current !== undefined) {
      void bridge.cancel(inflight.current);
      inflight.current = undefined;
    }
  }, [bridge]);

  /** 发一次请求。发出去之后要是换过了一代，结果不再生效。 */
  const request = useCallback((count: number, settle: (page: IdeaGitLogPage | undefined) => void, fail: (cause: unknown) => void) => {
    if (bridge === undefined || repositoryRoot === undefined) return;
    const mine = generation.current;
    const requestId = `idea-git:log:${++sequence}`;
    inflight.current = requestId;
    // 带上指纹：引擎上次见过的也是它，就不用再读分支和全部提交号。
    void bridge.request({ kind: "log", requestId, repositoryRoot, count, ...(applied === undefined ? {} : { filters: applied }), ...(fingerprint === undefined ? {} : { fingerprint }) }).then(
      page => { if (inflight.current === requestId) inflight.current = undefined; if (mine === generation.current) settle(page); },
      (cause: unknown) => { if (inflight.current === requestId) inflight.current = undefined; if (mine === generation.current) fail(cause); },
    );
  }, [bridge, repositoryRoot, applied, fingerprint]);

  useEffect(() => {
    if (preview) { setSnapshot({ ...IDLE, state: "ready", page: getPreviewIdeaGitLog(applied) }); return; }
    generation.current += 1;
    cancel();
    // 没有桥、还不知道是哪个仓库：不读。面板没打开：已经读到的原样留着，打开时再读。
    if (bridge === undefined || repositoryRoot === undefined || fingerprint === undefined) { setSnapshot(IDLE); return; }
    if (!active) return;
    if (scopeRef.current !== scope) {
      scopeRef.current = scope;
      loaded.current = 0;
    }
    setSnapshot(previous => (previous.page !== undefined && previous.scope === scope && previous.state !== "failed"
      ? { ...previous, state: "ready", error: undefined, loadingMore: false, stalled: false }
      : { ...IDLE, state: "loading", scope }));
    request(Math.max(LOG_PAGE_SIZE, loaded.current),
      page => {
        loaded.current = page?.commits.length ?? 0;
        setSnapshot({ ...IDLE, state: "ready", scope, page });
      },
      cause => setSnapshot(previous => ({ ...previous, state: previous.page !== undefined ? "ready" : "failed", error: previous.page !== undefined ? undefined : hostErrorMessage(cause, String(cause)) })),
    );
    return () => { generation.current += 1; cancel(); };
  }, [bridge, preview, repositoryRoot, fingerprint, scope, active, attempt, applied, request, cancel]);

  const { page, loadingMore, stalled } = snapshot;
  const loadMore = useCallback(() => {
    if (bridge === undefined || repositoryRoot === undefined || page === undefined || !page.hasMore || loadingMore) return;
    setSnapshot(previous => ({ ...previous, loadingMore: true, stalled: false, error: undefined }));
    request(page.commits.length + LOG_PAGE_SIZE,
      next => {
        if (next !== undefined) loaded.current = next.commits.length;
        setSnapshot({ ...IDLE, state: "ready", scope, page: next ?? page, stalled: next === undefined });
      },
      () => setSnapshot(previous => ({ ...previous, loadingMore: false, stalled: true })),
    );
  }, [bridge, repositoryRoot, page, loadingMore, scope, request]);

  const reload = useCallback(() => setAttempt(value => value + 1), []);

  return { state: snapshot.state, page, error: snapshot.error, loadingMore, stalled, loadMore, reload };
}
