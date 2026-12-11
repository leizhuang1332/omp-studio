import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { IdeaGitFilters, IdeaGitLogResult, IdeaGitLogWindow, IdeaGitUnitRef } from "../../../../desktop/src/idea-git-shared";
import { hostErrorMessage } from "../../hostError";
import { getPreviewIdeaGitLog } from "../../preview/ideaGitPreview";
import { usePreviewMode } from "../../preview/PreviewContext";

/** 一批取多少个提交。 */
export const LOG_PAGE_SIZE = 200;
/** 离底部还有这么多行时开始取下一批。 */
export const LOAD_AHEAD = 20;
/** 一次最多要多少行，和 Main 的 IPC 上限一致：刷新时已经取到的再多，一次也只要这么多。 */
export const MAX_LOG_COUNT = 20_000;

/** `idle`：还不知道读哪些单元，或者还没有读过。 */
export type IdeaGitLogState = "idle" | "loading" | "ready" | "failed";

export interface IdeaGitLogInput {
  readonly workspaceRoot: string | undefined;
  /** 参与的单元（按仓库过滤之后），保持发现顺序；合并时间线按这个顺序拼接。 */
  readonly units: readonly IdeaGitUnitRef[];
  /** 各单元的指纹（`IdeaGitRepositoryUnit.refs.fingerprint`）：和引擎上次见到的一样，引擎就不用再读分支和提交号。 */
  readonly fingerprints: Readonly<Record<string, string>>;
  readonly filters?: IdeaGitFilters | undefined;
  readonly visible: boolean;
  /** 应答说这些单元在读的过程中变了，或者已经读不出来：重读它们的引用再来。 */
  readonly onStale: (keys: readonly string[]) => void;
}

export interface IdeaGitLogRead {
  readonly state: IdeaGitLogState;
  /** 各次应答累加成的一份；`idle` 和第一次读失败时缺省。 */
  readonly result: IdeaGitLogResult | undefined;
  /** 只有第一次读失败时才有值。 */
  readonly error: string | undefined;
  /** 正在取更早的提交。 */
  readonly loadingMore: boolean;
  /** 上一批更早的提交没取下来。不再自动重试，等用户点了重试再取。 */
  readonly stalled: boolean;
  /** 取接下来的 `LOG_PAGE_SIZE` 行。 */
  readonly loadMore: () => void;
  /** 重新读一遍，数量和已经取到的一样。 */
  readonly reload: () => void;
}

interface Snapshot {
  readonly state: IdeaGitLogState;
  /** `result` 是哪个作用域（哪些单元、哪些过滤器）下的。 */
  readonly scope: string | undefined;
  readonly result: IdeaGitLogResult | undefined;
  readonly error: string | undefined;
  readonly loadingMore: boolean;
  readonly stalled: boolean;
}

const IDLE: Snapshot = { state: "idle", scope: undefined, result: undefined, error: undefined, loadingMore: false, stalled: false };

/**
 * 把一次应答累加到已有的结果上：提交、连线接在后面，`offset` 保持时间线起点的 0，
 * `width` 取最大，`hasMore` 取这一页的，`repositories` 取应答里的（按请求里的顺序）。
 */
function accumulate(base: IdeaGitLogResult | undefined, answer: IdeaGitLogResult): IdeaGitLogResult {
  if (base === undefined) return answer;
  return {
    ...answer,
    page: {
      commits: [...base.page.commits, ...answer.page.commits],
      rows: [...base.page.rows, ...answer.page.rows],
      offset: 0,
      width: Math.max(base.page.width, answer.page.width),
      hasMore: answer.page.hasMore,
    },
    stale: [...new Set([...base.stale, ...answer.stale])],
  };
}

let sequence = 0;

/**
 * [fork] IdeaGit 的提交日志，按窗口累加（adrs/007）：预览读演示数据，真实读 Main 私有桥。
 * 合并时间线只有一个窗口：第一次要 `LOG_PAGE_SIZE` 行，`loadMore` 只多要接下来的行。
 * 作用域（哪些单元、各自的指纹、过滤器）变了就从第一页重新读；刷新时数量和已经取到的一样，列表不会缩回去。
 * 翻页、换作用域、卸载时，还在路上的结果作废。
 */
export function useIdeaGitLog({ workspaceRoot, units, fingerprints, filters, visible, onStale }: IdeaGitLogInput): IdeaGitLogRead {
  const { preview } = usePreviewMode();
  const bridge = preview ? undefined : globalThis.ompStudioIdeaGit;
  // 传进来的单元、指纹、过滤器每次渲染都可能是新的对象：按内容算一份稳定的，否则每渲染一次就重读一次。
  const unitScope = JSON.stringify(units);
  const version = JSON.stringify(fingerprints);
  const filterScope = JSON.stringify(filters ?? null);
  const participating = useMemo(() => JSON.parse(unitScope) as IdeaGitUnitRef[], [unitScope]);
  const prints = useMemo(() => JSON.parse(version) as Record<string, string>, [version]);
  // 过滤器只有字符串字段，从 JSON 读回来的就是原来的对象。
  const applied = useMemo(() => (JSON.parse(filterScope) as IdeaGitFilters | null) ?? undefined, [filterScope]);
  const scope = JSON.stringify([workspaceRoot ?? "", unitScope, filterScope]);

  const [snapshot, setSnapshot] = useState<Snapshot>(() =>
    preview ? { ...IDLE, state: "ready", scope, result: getPreviewIdeaGitLog(participating, { offset: 0, count: LOG_PAGE_SIZE }, applied) } : IDLE);
  const [attempt, setAttempt] = useState(0);
  // 最新的结果：loadMore 从它取已经拿到多少行。
  const latest = useRef(snapshot);
  useEffect(() => { latest.current = snapshot; });
  const scopeRef = useRef<string | undefined>(undefined);
  // 正在取下一批：同一批不会同时发两次。
  const loading = useRef(false);
  const generation = useRef(0);
  const inflight = useRef(new Set<string>());
  const onStaleRef = useRef(onStale);
  useEffect(() => { onStaleRef.current = onStale; });

  const cancel = useCallback(() => {
    if (bridge === undefined) return;
    for (const requestId of inflight.current) void bridge.cancel(requestId);
    inflight.current.clear();
  }, [bridge]);

  /**
   * 发一个请求。发出去之后要是换过了一代，结果不再生效。
   * `fail` 收到失败的原因；第一次读失败才算这一次读失败，翻页失败只是卡住等重试。
   */
  const ask = useCallback((window: IdeaGitLogWindow, settle: (answer: IdeaGitLogResult) => void, fail: (cause: unknown) => void) => {
    if (bridge === undefined || workspaceRoot === undefined) return;
    const mine = generation.current;
    const requestId = `idea-git:log:${++sequence}`;
    inflight.current.add(requestId);
    void bridge.request({ kind: "log", requestId, workspaceRoot, units: participating, fingerprints: prints, window, ...(applied === undefined ? {} : { filters: applied }) }).then(
      answer => { inflight.current.delete(requestId); if (mine === generation.current) settle(answer); },
      (cause: unknown) => { inflight.current.delete(requestId); if (mine === generation.current) fail(cause); },
    );
  }, [bridge, workspaceRoot, participating, prints, applied]);

  // 预览没有引擎：直接给第一页。
  useEffect(() => {
    if (!preview) return;
    setSnapshot({ ...IDLE, state: "ready", scope, result: getPreviewIdeaGitLog(participating, { offset: 0, count: LOG_PAGE_SIZE }, applied) });
  }, [preview, scope, participating, applied]);

  useEffect(() => {
    // 预览的结果在上面那个 effect 里给了，这里不发请求。
    if (preview) return;
    const sameScope = scopeRef.current === scope;
    // 换了一代：还在路上的结果（包括翻页）作废。
    generation.current += 1;
    cancel();
    loading.current = false;
    // 没有桥、还不知道是哪个工作区、没有参与的单元：不读。
    if (bridge === undefined || workspaceRoot === undefined || participating.length === 0) {
      scopeRef.current = undefined;
      setSnapshot(IDLE);
      return;
    }
    // 面板没打开：已经读到的原样留着，打开时再读。
    if (!visible) {
      setSnapshot(previous => (previous.loadingMore || previous.stalled ? { ...previous, loadingMore: false, stalled: false } : previous));
      return;
    }
    scopeRef.current = scope;
    // 刷新（手动刷新、指纹变了、面板重新可见）：数量和已经取到的一样，列表不会缩回去。换了作用域就从第一批取。
    const loaded = sameScope && latest.current.scope === scope ? latest.current.result?.page.commits.length ?? 0 : 0;
    setSnapshot(previous => (sameScope && previous.scope === scope && previous.result !== undefined
      ? { ...previous, state: "ready", error: undefined, loadingMore: false, stalled: false }
      : { ...IDLE, state: "loading", scope }));
    ask({ offset: 0, count: Math.min(MAX_LOG_COUNT, Math.max(LOG_PAGE_SIZE, loaded)) },
      answer => {
        if (answer.stale.length > 0) onStaleRef.current(answer.stale);
        setSnapshot(previous => ({ ...previous, state: "ready", error: undefined, result: answer }));
      },
      cause => setSnapshot(previous => (sameScope && previous.scope === scope && previous.result !== undefined
        ? previous
        : { ...IDLE, state: "failed", scope, error: hostErrorMessage(cause, String(cause)) })));
    return () => { generation.current += 1; cancel(); };
  }, [bridge, preview, workspaceRoot, scope, participating, visible, attempt, ask, cancel]);

  const loadMore = useCallback(() => {
    const page = latest.current.result?.page;
    if (page === undefined || !page.hasMore || loading.current) return;
    const window = { offset: page.commits.length, count: LOG_PAGE_SIZE };
    // 预览没有引擎：再取一段演示数据，接在后面。
    if (preview) {
      setSnapshot(previous => ({ ...previous, result: accumulate(previous.result, getPreviewIdeaGitLog(participating, window, applied)) }));
      return;
    }
    loading.current = true;
    setSnapshot(previous => ({ ...previous, loadingMore: true, stalled: false }));
    ask(window,
      answer => {
        loading.current = false;
        if (answer.stale.length > 0) onStaleRef.current(answer.stale);
        setSnapshot(previous => ({ ...previous, result: previous.result === undefined ? answer : accumulate(previous.result, answer), loadingMore: false }));
      },
      () => {
        loading.current = false;
        setSnapshot(previous => ({ ...previous, loadingMore: false, stalled: true }));
      });
  }, [ask, preview, participating, applied]);

  const reload = useCallback(() => setAttempt(value => value + 1), []);

  return { state: snapshot.state, result: snapshot.result, error: snapshot.error, loadingMore: snapshot.loadingMore, stalled: snapshot.stalled, loadMore, reload };
}
