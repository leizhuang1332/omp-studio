import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { IdeaGitFilters, IdeaGitLogResult, IdeaGitLogView, IdeaGitLogWindow, IdeaGitUnitRef } from "../../../../desktop/src/idea-git-shared";
import { hostErrorMessage } from "../../hostError";
import { getPreviewIdeaGitLog } from "../../preview/ideaGitPreview";
import { usePreviewMode } from "../../preview/PreviewContext";

/** 一批取多少个提交。 */
export const LOG_PAGE_SIZE = 200;
/** 离底部还有这么多行时开始取下一批。 */
export const LOAD_AHEAD = 20;
/** 一个窗口一次最多要多少行，和 Main 的 IPC 上限一致：刷新时已经取到的再多，一次也只要这么多。 */
export const MAX_LOG_COUNT = 20_000;
/** 分段视图一次最多几个请求在路上：每个请求要起好几个 git 进程，单元多时排着队发。 */
export const MAX_IN_FLIGHT = 4;

/** `idle`：还不知道读哪些单元，或者还没有读过。 */
export type IdeaGitLogState = "idle" | "loading" | "ready" | "failed";

/** 一个窗口：合并视图里是 `undefined`，分段视图里是单元的键。 */
export type LogWindow = string | undefined;

export interface IdeaGitLogInput {
  readonly workspaceRoot: string | undefined;
  readonly view: IdeaGitLogView;
  /** 参与的单元（按仓库过滤之后），保持发现顺序；合并视图按这个顺序拼接。 */
  readonly units: readonly IdeaGitUnitRef[];
  /** 各单元的指纹（`IdeaGitRepositoryUnit.refs.fingerprint`）：和引擎上次见到的一样，引擎就不用再读分支和提交号。 */
  readonly fingerprints: Readonly<Record<string, string>>;
  /** 分段视图里要了行的单元，也就是展开着的段。 */
  readonly expanded: readonly string[];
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
  /** 正在取更早的提交的窗口。 */
  readonly loadingMore: ReadonlySet<LogWindow>;
  /** 上一批更早的提交没取下来的窗口。不再自动重试，等用户点了重试再取。 */
  readonly stalled: ReadonlySet<LogWindow>;
  /** 取某个窗口接下来的 `LOG_PAGE_SIZE` 行；合并视图只有一个窗口，不用给。 */
  readonly loadMore: (unit?: LogWindow) => void;
  /** 重新读一遍，每个窗口的数量和已经取到的一样。 */
  readonly reload: () => void;
}

interface Snapshot {
  readonly state: IdeaGitLogState;
  /** `result` 是哪个作用域（哪些单元、哪个视图、哪些过滤器）下的。 */
  readonly scope: string | undefined;
  readonly result: IdeaGitLogResult | undefined;
  readonly error: string | undefined;
  readonly loadingMore: ReadonlySet<LogWindow>;
  readonly stalled: ReadonlySet<LogWindow>;
}

const NONE: ReadonlySet<LogWindow> = new Set();
const IDLE: Snapshot = { state: "idle", scope: undefined, result: undefined, error: undefined, loadingMore: NONE, stalled: NONE };

const without = (values: ReadonlySet<LogWindow>, value: LogWindow): ReadonlySet<LogWindow> => {
  const next = new Set(values);
  next.delete(value);
  return next;
};

/** 没读出来的窗口各留一个空壳：分段视图里标题行上有「重试」。结果里已经有这一段的留着原来的。 */
function shelled(result: IdeaGitLogResult, failed: readonly LogWindow[]): IdeaGitLogResult {
  return {
    ...result,
    sections: [...result.sections, ...failed.filter(unit => !result.sections.some(section => section.unit === unit)).map(unit => ({ unit, page: { offset: 0, commits: [], rows: [], width: 0, hasMore: true } }))],
  };
}

/**
 * 把一次应答累加到已有的结果上：同一个窗口的提交、连线接在后面，`offset` 保持这一段起点的 0，
 * `width` 取最大，`hasMore` 取这一页的，`repositories` 取应答里的（按请求里的顺序）。
 */
function accumulate(base: IdeaGitLogResult | undefined, answer: IdeaGitLogResult): IdeaGitLogResult {
  if (base === undefined) return answer;
  const sections = [...base.sections];
  for (const section of answer.sections) {
    const at = sections.findIndex(existing => existing.unit === section.unit);
    const page = sections[at]?.page;
    sections[at < 0 ? sections.length : at] = page === undefined ? section : {
      unit: section.unit,
      page: { commits: [...page.commits, ...section.page.commits], rows: [...page.rows, ...section.page.rows], offset: 0, width: Math.max(page.width, section.page.width), hasMore: section.page.hasMore },
    };
  }
  return { repositories: answer.repositories, sections, stale: [...new Set([...base.stale, ...answer.stale])] };
}

let sequence = 0;

/**
 * [fork] IdeaGit 的提交日志，按窗口累加（adrs/007）：预览读演示数据，真实读 Main 私有桥。
 * 合并视图只有一个窗口；分段视图每个展开的单元一个窗口，一个窗口一个请求，哪一段先回来先显示。第一次各要 `LOG_PAGE_SIZE` 行，`loadMore` 只多要那个窗口接下来的行。
 * 作用域（哪些单元、各自的指纹、视图、过滤器）变了就从第一页重新读；刷新时每个窗口的数量和已经取到的一样，列表不会缩回去。
 * 只是展开或折叠了段：只补上新要的窗口，已在路上的翻页不打断。
 * 翻页、换作用域、卸载时，还在路上的结果作废。
 */
export function useIdeaGitLog({ workspaceRoot, view, units, fingerprints, expanded, filters, visible, onStale }: IdeaGitLogInput): IdeaGitLogRead {
  const { preview } = usePreviewMode();
  const bridge = preview ? undefined : globalThis.ompStudioIdeaGit;
  // 传进来的单元、指纹、过滤器每次渲染都可能是新的对象：按内容算一份稳定的，否则每渲染一次就重读一次。
  const unitScope = JSON.stringify(units);
  const version = JSON.stringify(fingerprints);
  const filterScope = JSON.stringify(filters ?? null);
  // 分段视图里要了行的窗口：展开着的、还在参与的那些。合并视图只有一个窗口，不带单元；没有参与的单元就什么都不读。
  const plannedScope = units.length === 0 ? "[]" : view === "merged" ? "[null]" : JSON.stringify(expanded.filter(key => key in fingerprints));
  const participating = useMemo(() => JSON.parse(unitScope) as IdeaGitUnitRef[], [unitScope]);
  const prints = useMemo(() => JSON.parse(version) as Record<string, string>, [version]);
  // 过滤器只有字符串字段，从 JSON 读回来的就是原来的对象。
  const applied = useMemo(() => (JSON.parse(filterScope) as IdeaGitFilters | null) ?? undefined, [filterScope]);
  const planned = useMemo<readonly LogWindow[]>(() => (JSON.parse(plannedScope) as (string | null)[]).map(key => key ?? undefined), [plannedScope]);
  const scope = JSON.stringify([workspaceRoot ?? "", view, unitScope, filterScope]);
  const firstPage = useCallback((keys: readonly LogWindow[], count: (unit: LogWindow) => number): IdeaGitLogWindow[] =>
    keys.map(unit => ({ unit, offset: 0, count: count(unit) })), []);

  const [snapshot, setSnapshot] = useState<Snapshot>(() =>
    preview ? { ...IDLE, state: "ready", scope, result: getPreviewIdeaGitLog(view, participating, firstPage(planned, () => LOG_PAGE_SIZE), applied) } : IDLE);
  const [attempt, setAttempt] = useState(0);
  // 最新的结果：loadMore 从它取已经拿到多少行。
  const latest = useRef(snapshot);
  useEffect(() => { latest.current = snapshot; });
  const scopeRef = useRef<string | undefined>(undefined);
  const plannedRef = useRef<string | undefined>(undefined);
  // 这个作用域里已经要过行的窗口：应答里没有这一段（这个单元没有提交）也不会再要。
  const requested = useRef(new Set<LogWindow>());
  // 正在取下一批的窗口：同一个窗口不会同时发两次。
  const loading = useRef(new Set<LogWindow>());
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
   * 发请求。合并视图只有一个窗口，一个请求；分段视图一个窗口一个请求，哪一段先回来先显示（adrs/007）。
   * 发出去之后要是换过了一代，结果不再生效。`fail` 收到没读出来的那几个窗口。返回发出去几个请求。
   */
  const ask = useCallback((windows: readonly IdeaGitLogWindow[], settle: (answer: IdeaGitLogResult) => void, fail: (failed: readonly IdeaGitLogWindow[], cause: unknown) => void): number => {
    if (bridge === undefined || workspaceRoot === undefined || windows.length === 0) return 0;
    const mine = generation.current;
    const batches: readonly (readonly IdeaGitLogWindow[])[] = view === "sections" ? windows.map(window => [window]) : [windows];
    let next = 0;
    // 一次最多几个请求在路上：每个请求要起好几个 git 进程，单元多时排着队发，回来一个再发下一个。
    const send = (): void => {
      const batch = batches[next];
      if (batch === undefined) return;
      next += 1;
      const requestId = `idea-git:log:${++sequence}`;
      inflight.current.add(requestId);
      void bridge.request({ kind: "log", requestId, workspaceRoot, view, units: participating, fingerprints: prints, windows: batch, ...(applied === undefined ? {} : { filters: applied }) }).then(
        answer => { inflight.current.delete(requestId); if (mine === generation.current) { settle(answer); send(); } },
        (cause: unknown) => { inflight.current.delete(requestId); if (mine === generation.current) { fail(batch, cause); send(); } },
      );
    };
    for (let at = 0; at < Math.min(MAX_IN_FLIGHT, batches.length); at += 1) send();
    return batches.length;
  }, [bridge, workspaceRoot, view, participating, prints, applied]);

  // 预览没有引擎：每一段都直接给。折叠、展开只影响界面，不改要读的窗口，折叠了的段展开时还在。
  useEffect(() => {
    if (!preview) return;
    const windows: IdeaGitLogWindow[] = view === "merged" ? [{ unit: undefined, offset: 0, count: LOG_PAGE_SIZE }] : participating.map(unit => ({ unit: unit.key, offset: 0, count: LOG_PAGE_SIZE }));
    setSnapshot({ ...IDLE, state: "ready", scope, result: getPreviewIdeaGitLog(view, participating, windows, applied) });
  }, [preview, scope, view, participating, applied]);

  useEffect(() => {
    // 预览的结果在上面那个 effect 里给了，这里不发请求。
    if (preview) return;
    const sameScope = scopeRef.current === scope;
    const samePlan = plannedRef.current === plannedScope;
    // 只是展开或者折叠了段：只补上新要的窗口。已在路上的翻页不打断，也不开新的一代。
    if (visible && sameScope && !samePlan && bridge !== undefined && workspaceRoot !== undefined) {
      plannedRef.current = plannedScope;
      const missing = planned.filter(unit => !requested.current.has(unit));
      if (missing.length === 0) return;
      // 先记下：同一段还在路上时不会再要一次。
      for (const unit of missing) requested.current.add(unit);
      ask(firstPage(missing, () => LOG_PAGE_SIZE),
        answer => {
          if (answer.stale.length > 0) onStaleRef.current(answer.stale);
          setSnapshot(previous => ({ ...previous, result: previous.result === undefined ? answer : accumulate(previous.result, answer) }));
        },
        failed => setSnapshot(previous => ({
          ...previous,
          // 没读出来的那一段也留一个空壳：标题行上有「重试」。
          result: shelled(previous.result ?? { repositories: [], sections: [], stale: [] }, failed.map(window => window.unit)),
          stalled: new Set([...previous.stalled, ...failed.map(window => window.unit)]),
        })));
      return;
    }
    // 换了一代：还在路上的结果（包括翻页）作废。
    generation.current += 1;
    cancel();
    loading.current.clear();
    // 没有桥、还不知道是哪个工作区、没有参与的单元：不读。
    if (bridge === undefined || workspaceRoot === undefined || planned.length === 0) {
      scopeRef.current = undefined;
      plannedRef.current = undefined;
      requested.current = new Set();
      setSnapshot(IDLE);
      return;
    }
    // 面板没打开：已经读到的原样留着，打开时再读。
    if (!visible) {
      setSnapshot(previous => (previous.loadingMore.size === 0 && previous.stalled.size === 0 ? previous : { ...previous, loadingMore: NONE, stalled: NONE }));
      return;
    }
    scopeRef.current = scope;
    plannedRef.current = plannedScope;
    // 刷新（手动刷新、指纹变了、面板重新可见）：每个窗口的数量和已经取到的一样，列表不会缩回去。换了作用域就从第一批取。
    const loaded = sameScope && latest.current.scope === scope
      ? new Map(latest.current.result?.sections.map(section => [section.unit, section.page.commits.length] as const))
      : new Map<LogWindow, number>();
    if (!sameScope) requested.current = new Set();
    // 先记下这一轮要了行的窗口：段还在路上时不会再要一次。
    for (const unit of planned) requested.current.add(unit);
    setSnapshot(previous => (sameScope && previous.scope === scope && previous.result !== undefined
      ? { ...previous, state: "ready", error: undefined, loadingMore: NONE, stalled: NONE }
      : { ...IDLE, state: "loading", scope }));
    // 应答到了就显示：这一轮到了的累加成一份。刷新时还没回来的窗口先留着上一次的，段不会先消失再出现。
    let arrived: IdeaGitLogResult | undefined;
    const settled = new Set<LogWindow>();
    const failed: LogWindow[] = [];
    let pending = ask(firstPage(planned, unit => Math.min(MAX_LOG_COUNT, Math.max(LOG_PAGE_SIZE, loaded.get(unit) ?? 0))),
      answer => {
        if (answer.stale.length > 0) onStaleRef.current(answer.stale);
        for (const section of answer.sections) settled.add(section.unit);
        arrived = accumulate(arrived, answer);
        setSnapshot(previous => {
          const kept = sameScope && previous.scope === scope && previous.result !== undefined
            ? { ...previous.result, sections: previous.result.sections.filter(section => !settled.has(section.unit)) }
            : undefined;
          return { ...previous, state: "ready", error: undefined, result: shelled(accumulate(kept, arrived as IdeaGitLogResult), failed), stalled: new Set([...previous.stalled, ...failed]) };
        });
      },
      (windows, cause) => {
        pending -= 1;
        failed.push(...windows.map(window => window.unit));
        setSnapshot(previous => {
          // 一个都没读出来：全都读不出来才算这一次读失败；刷新时上一次的结果还在，就留着它。
          if (arrived === undefined) {
            if (pending > 0) return previous;
            return sameScope && previous.scope === scope && previous.result !== undefined ? previous : { ...IDLE, state: "failed", scope, error: hostErrorMessage(cause, String(cause)) };
          }
          return { ...previous, result: shelled(previous.result ?? arrived, failed), stalled: new Set([...previous.stalled, ...failed]) };
        });
      });
    return () => { generation.current += 1; cancel(); };
  }, [bridge, preview, workspaceRoot, scope, version, plannedScope, visible, attempt, view, participating, planned, applied, firstPage, ask, cancel]);

  const loadMore = useCallback((unit?: LogWindow) => {
    const page = latest.current.result?.sections.find(section => section.unit === unit)?.page;
    if (page === undefined || !page.hasMore || loading.current.has(unit)) return;
    // 预览没有引擎：按窗口再取一段演示数据，接在后面。
    if (preview) {
      setSnapshot(previous => ({ ...previous, result: accumulate(previous.result, getPreviewIdeaGitLog(view, participating, [{ unit, offset: page.commits.length, count: LOG_PAGE_SIZE }], applied)) }));
      return;
    }
    loading.current.add(unit);
    setSnapshot(previous => ({ ...previous, loadingMore: new Set(previous.loadingMore).add(unit), stalled: without(previous.stalled, unit) }));
    ask([{ unit, offset: page.commits.length, count: LOG_PAGE_SIZE }],
      answer => {
        loading.current.delete(unit);
        if (answer.stale.length > 0) onStaleRef.current(answer.stale);
        setSnapshot(previous => ({ ...previous, result: previous.result === undefined ? answer : accumulate(previous.result, answer), loadingMore: without(previous.loadingMore, unit) }));
      },
      () => {
        loading.current.delete(unit);
        setSnapshot(previous => ({ ...previous, loadingMore: without(previous.loadingMore, unit), stalled: new Set(previous.stalled).add(unit) }));
      });
  }, [ask, preview, view, participating, applied]);

  const reload = useCallback(() => setAttempt(value => value + 1), []);

  return { state: snapshot.state, result: snapshot.result, error: snapshot.error, loadingMore: snapshot.loadingMore, stalled: snapshot.stalled, loadMore, reload };
}
