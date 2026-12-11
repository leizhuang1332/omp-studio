/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { IdeaGitApi, IdeaGitFilters, IdeaGitLogPage, IdeaGitLogResult, IdeaGitLogWindow, IdeaGitRequest, IdeaGitUnitRef } from "../../../../desktop/src/idea-git-shared";
import { unitOf } from "../testing/ideaGitUnits";
import { LOG_PAGE_SIZE, useIdeaGitLog, type IdeaGitLogInput, type LogWindow } from "./useIdeaGitLog";

const root = "C:/ws";
const app = unitOf({ key: "app", root: `${root}/app` });
const lib = unitOf({ key: "lib", root: `${root}/lib` });
const appRef: IdeaGitUnitRef = { key: app.key, root: app.root, commonDir: app.commonDir };
const libRef: IdeaGitUnitRef = { key: lib.key, root: lib.root, commonDir: lib.commonDir };

/** 一页：提交号是 `marker-序号`，连线都是空的一条泳道。 */
function page(offset: number, count: number, hasMore: boolean, marker = "commit"): IdeaGitLogPage {
  const commits = Array.from({ length: count }, (_, index) => ({ repository: 0, oid: `${marker}-${offset + index}`, parents: [], subject: `${marker} ${offset + index}`, author: "", authoredAt: "", decorations: "" }));
  return { offset, commits, rows: commits.map(() => ({ lane: 0, color: 0, above: [], through: [], below: [] })), width: 1, hasMore };
}

/** 一个存了 `total` 个提交的窗口：按要的起点和行数给一段。 */
const window = (total: number, marker = "commit") => (request: IdeaGitLogWindow): IdeaGitLogPage =>
  page(request.offset, Math.min(request.count, Math.max(0, total - request.offset)), request.offset + request.count < total, marker);

function fixture(answer: (request: IdeaGitLogWindow) => IdeaGitLogPage | Promise<IdeaGitLogPage>, stale: readonly string[] = []) {
  const request = vi.fn(async (request: IdeaGitRequest): Promise<unknown> => {
    if (request.kind !== "log") return undefined;
    const sections = await Promise.all(request.windows.map(async window => ({ unit: window.unit, page: await answer(window) })));
    return { repositories: request.units.map(unit => ({ key: unit.key, label: unit.key, path: unit.root })), sections, stale } satisfies IdeaGitLogResult;
  });
  const cancel = vi.fn(async () => undefined);
  // 模拟的桥只按请求种类分流，对不上 request 的泛型签名，断言一次。
  const bridge = { request, cancel, onProgress: () => () => undefined, onChanged: () => () => undefined } as unknown as IdeaGitApi;
  const windows = (): IdeaGitLogWindow[] => request.mock.calls.flatMap(call => (call[0]?.kind === "log" ? call[0].windows : []));
  return { request, windows, bridge };
}

const input = (overrides: Partial<IdeaGitLogInput> = {}): IdeaGitLogInput => ({
  workspaceRoot: root, view: "merged", units: [appRef], fingerprints: { app: "abc" }, expanded: [app.key], visible: true, onStale: () => undefined, ...overrides,
});
const commits = (read: { readonly result?: IdeaGitLogResult | undefined }) => read.result?.sections[0]?.page.commits ?? [];

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

// 预览开关默认关闭，所以这些用例读的都是真实路径。
it("reads the first page and fetches earlier commits from where the last window ended", async () => {
  const setup = fixture(window(1000));
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result } = renderHook(() => useIdeaGitLog(input()));
  expect(result.current.state).toBe("loading");
  await waitFor(() => expect(result.current.state).toBe("ready"));
  expect(commits(result.current)).toHaveLength(LOG_PAGE_SIZE);
  // 请求带着面板手里的指纹：引擎上次见过的也是它，就不用再读分支和全部提交号。
  expect(setup.request.mock.calls.map(call => call[0])).toEqual([expect.objectContaining({ kind: "log", fingerprints: { app: "abc" }, windows: [{ unit: undefined, offset: 0, count: LOG_PAGE_SIZE }] })]);

  act(() => { result.current.loadMore(); });
  // 取的过程中原来那页还在，列表不会先变空。
  expect(commits(result.current)).toHaveLength(LOG_PAGE_SIZE);
  expect(result.current.loadingMore.has(undefined)).toBe(true);
  await waitFor(() => expect(commits(result.current)).toHaveLength(2 * LOG_PAGE_SIZE));
  expect(result.current.loadingMore.size).toBe(0);
  // 接在后面，不是换一份：第一批还在最前面。
  expect(commits(result.current)[0]?.subject).toBe("commit 0");

  act(() => { result.current.loadMore(); });
  await waitFor(() => expect(commits(result.current)).toHaveLength(3 * LOG_PAGE_SIZE));
  expect(setup.windows().map(window => [window.offset, window.count])).toEqual([[0, 200], [200, 200], [400, 200]]);
  expect(result.current.result?.sections[0]?.page.hasMore).toBe(true);
});

it("keeps the commits it has when the next batch fails, and only tries again after a retry", async () => {
  let failing = true;
  const setup = fixture(request => {
    if (request.offset > 0 && failing) throw new Error("git died");
    return window(450)(request);
  });
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result } = renderHook(() => useIdeaGitLog(input()));
  await waitFor(() => expect(result.current.state).toBe("ready"));

  act(() => { result.current.loadMore(); });
  await waitFor(() => expect(result.current.stalled.has(undefined)).toBe(true));
  expect(commits(result.current)).toHaveLength(LOG_PAGE_SIZE);
  expect(result.current.loadingMore.size).toBe(0);
  // 卡住了就不再自己重试：没有新的请求，等用户点了重试再取。
  expect(setup.windows()).toHaveLength(2);

  failing = false;
  act(() => { result.current.loadMore(); });
  await waitFor(() => expect(commits(result.current)).toHaveLength(2 * LOG_PAGE_SIZE));
  expect(result.current.stalled.size).toBe(0);
});

it("asks for as many commits as it already has when the fingerprint changes, and ignores a late answer", async () => {
  const waiting: Array<(page: IdeaGitLogPage) => void> = [];
  const setup = fixture(request => (request.offset === 0
    ? new Promise<IdeaGitLogPage>(resolve => { waiting.push(resolve); })
    : window(1000)(request)));
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result, rerender } = renderHook(({ fingerprint }) => useIdeaGitLog(input({ fingerprints: { app: fingerprint } })), { initialProps: { fingerprint: "abc" } });

  // 第一次读还没回来仓库就变了：两次读都在路上，后发的那次先回来。
  rerender({ fingerprint: "def" });
  expect(setup.windows().map(window => window.count)).toEqual([200, 200]);
  await act(async () => { waiting[1]?.(page(0, 200, true, "newer")); });
  expect(commits(result.current)[0]?.subject).toBe("newer 0");
  await act(async () => { waiting[0]?.(page(0, 200, true, "stale")); });
  expect(commits(result.current)[0]?.subject).toBe("newer 0");

  act(() => { result.current.loadMore(); });
  await waitFor(() => expect(commits(result.current)).toHaveLength(400));
  // 指纹又变了：从头读，数量和已经取到的一样，列表不会缩回去。
  rerender({ fingerprint: "ghi" });
  expect(setup.windows().map(window => [window.offset, window.count])).toEqual([[0, 200], [0, 200], [200, 200], [0, 400]]);
  await act(async () => { waiting[2]?.(page(0, 400, true, "newest")); });
  expect(commits(result.current)).toHaveLength(400);
  expect(commits(result.current)[0]?.subject).toBe("newest 0");
});

it("reports a failed first read, does not read while the panel is hidden, and reads nothing without units", async () => {
  const broken = fixture(() => { throw new Error("git is unavailable"); });
  vi.stubGlobal("ompStudioIdeaGit", broken.bridge);
  const failed = renderHook(() => useIdeaGitLog(input()));
  await waitFor(() => expect(failed.result.current.state).toBe("failed"));
  expect(failed.result.current.error).toBe("git is unavailable");

  const setup = fixture(window(100));
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result, rerender } = renderHook(({ visible }) => useIdeaGitLog(input({ visible })), { initialProps: { visible: false } });
  expect(result.current.state).toBe("idle");
  expect(setup.request).not.toHaveBeenCalled();
  rerender({ visible: true });
  await waitFor(() => expect(result.current.state).toBe("ready"));

  const noUnits = renderHook(() => useIdeaGitLog(input({ units: [], fingerprints: {}, expanded: [] })));
  expect(noUnits.result.current.state).toBe("idle");
  const noWorkspace = renderHook(() => useIdeaGitLog(input({ workspaceRoot: undefined })));
  expect(noWorkspace.result.current.state).toBe("idle");
  expect(setup.request).toHaveBeenCalledTimes(1);
});

it("sends the filters with the request and starts over from the first page when they change", async () => {
  let finish: ((page: IdeaGitLogPage) => void) | undefined;
  const setup = fixture(() => new Promise<IdeaGitLogPage>(resolve => { finish = resolve; }));
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result, rerender } = renderHook(({ filters }) => useIdeaGitLog(input({ filters })), { initialProps: { filters: undefined as IdeaGitFilters | undefined } });
  await act(async () => { finish?.(page(0, LOG_PAGE_SIZE, true, "all")); });
  await waitFor(() => expect(commits(result.current)).toHaveLength(LOG_PAGE_SIZE));

  rerender({ filters: { text: "mer", user: "lei" } });
  // 新的过滤器还在读：不拿上一批提交充数。
  await waitFor(() => expect(result.current.state).toBe("loading"));
  expect(result.current.result).toBeUndefined();
  await act(async () => { finish?.(page(0, 2, false, "filtered")); });
  await waitFor(() => expect(commits(result.current)[0]?.subject).toBe("filtered 0"));
  // 过滤器变了就从第一批重新取；请求里只带有内容的类别。
  expect(setup.request.mock.calls.map(call => call[0])).toEqual([
    expect.objectContaining({ kind: "log", windows: [{ unit: undefined, offset: 0, count: LOG_PAGE_SIZE }] }),
    expect.objectContaining({ kind: "log", windows: [{ unit: undefined, offset: 0, count: LOG_PAGE_SIZE }], filters: { text: "mer", user: "lei" } }),
  ]);
});

it("asks only for the sections that are expanded, and reports the units the engine says changed underneath it", async () => {
  const onStale = vi.fn();
  const setup = fixture(window(1000), [lib.key]);
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const sections = { view: "sections" as const, units: [appRef, libRef], fingerprints: { app: "abc", lib: "def" } };
  const { result, rerender } = renderHook(({ expanded }) => useIdeaGitLog(input({ ...sections, expanded, onStale })), { initialProps: { expanded: [app.key] } });
  await waitFor(() => expect(result.current.state).toBe("ready"));
  expect(setup.windows()).toEqual([{ unit: app.key, offset: 0, count: LOG_PAGE_SIZE }]);
  expect(result.current.result?.sections.map(section => section.unit)).toEqual([app.key]);

  // 展开另一段：只补这一段的窗口，已经读过的那段不再要。
  rerender({ expanded: [app.key, lib.key] });
  await waitFor(() => expect(result.current.result?.sections.map(section => section.unit)).toEqual([app.key, lib.key]));
  expect(setup.windows()).toEqual([{ unit: app.key, offset: 0, count: LOG_PAGE_SIZE }, { unit: lib.key, offset: 0, count: LOG_PAGE_SIZE }]);
  expect(result.current.result?.sections[1]?.page.commits).toHaveLength(LOG_PAGE_SIZE);
  // 引擎说 lib 在读的过程中变了：交给面板去重读它的引用。
  expect(onStale).toHaveBeenCalledWith([lib.key]);

  act(() => { result.current.loadMore(lib.key); });
  await waitFor(() => expect(result.current.result?.sections[1]?.page.commits).toHaveLength(2 * LOG_PAGE_SIZE));
  expect(setup.windows()[2]).toEqual({ unit: lib.key, offset: 200, count: LOG_PAGE_SIZE });
  expect(result.current.result?.sections[0]?.page.commits).toHaveLength(LOG_PAGE_SIZE);
});

it("shows each section as soon as its own answer arrives", async () => {
  const waiting = new Map<LogWindow | undefined, (page: IdeaGitLogPage) => void>();
  const setup = fixture(request => new Promise<IdeaGitLogPage>(resolve => { waiting.set(request.unit, resolve); }));
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result } = renderHook(() => useIdeaGitLog(input({ view: "sections", units: [appRef, libRef], fingerprints: { app: "abc", lib: "def" }, expanded: [app.key, lib.key] })));
  // 分段视图一个窗口一个请求。
  expect(setup.windows()).toEqual([{ unit: app.key, offset: 0, count: LOG_PAGE_SIZE }, { unit: lib.key, offset: 0, count: LOG_PAGE_SIZE }]);
  expect(result.current.state).toBe("loading");
  // lib 先回来：先显示 lib 那一段，app 还在读。
  await act(async () => { waiting.get(lib.key)?.(page(0, 5, false, "lib")); });
  expect(result.current.state).toBe("ready");
  expect(result.current.result?.sections.map(section => section.unit)).toEqual([lib.key]);
  await act(async () => { waiting.get(app.key)?.(page(0, 3, false, "app")); });
  expect(result.current.result?.sections.map(section => [section.unit, section.page.commits.length])).toEqual([[lib.key, 5], [app.key, 3]]);
});

it("keeps the sections that arrived when another one fails to read, and offers a retry on that one", async () => {
  const setup = fixture(request => {
    if (request.unit === lib.key) throw new Error("git died");
    return window(1000)(request);
  });
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result } = renderHook(() => useIdeaGitLog(input({ view: "sections", units: [appRef, libRef], fingerprints: { app: "abc", lib: "def" }, expanded: [app.key, lib.key] })));
  // 读出来的那一段照常显示；没读出来的留一个空壳，标题行上有「重试」。这一次读不算失败。
  await waitFor(() => expect(result.current.result?.sections.map(section => section.unit)).toEqual([app.key, lib.key]));
  expect(result.current.state).toBe("ready");
  expect(result.current.error).toBeUndefined();
  expect(result.current.result?.sections[0]?.page.commits).toHaveLength(LOG_PAGE_SIZE);
  expect(result.current.result?.sections[1]?.page.hasMore).toBe(true);
  expect(result.current.stalled.has(lib.key)).toBe(true);
});

it("keeps only a few section requests in flight at once, and sends the rest as they settle", async () => {
  const waiting = new Map<LogWindow | undefined, (page: IdeaGitLogPage) => void>();
  const setup = fixture(request => (request.unit === "c"
    ? Promise.reject(new Error("git died"))
    : new Promise<IdeaGitLogPage>(resolve => { waiting.set(request.unit, resolve); })));
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const many = ["a", "b", "c", "d", "e", "f"].map(key => ({ key, root: `${root}/${key}`, commonDir: `${root}/${key}/.git` }));
  const { result } = renderHook(() => useIdeaGitLog(input({
    view: "sections", units: many, fingerprints: Object.fromEntries(many.map(unit => [unit.key, unit.key])), expanded: many.map(unit => unit.key),
  })));
  const asked = () => setup.windows().map(window => window.unit);
  const shown = () => (result.current.result?.sections.map(section => section.unit) ?? []).sort();
  // 六段一起展开：先发前四个，别的等它们回来。
  expect(asked()).toEqual(["a", "b", "c", "d"]);
  // c 没读出来，让出位置：接着发 e。
  await waitFor(() => expect(asked()).toEqual(["a", "b", "c", "d", "e"]));
  // a 回来了：马上显示它那一段，接着发 f。
  await act(async () => { waiting.get("a")?.(page(0, 2, false, "a")); });
  await waitFor(() => expect(asked()).toEqual(["a", "b", "c", "d", "e", "f"]));
  expect(shown()).toEqual(["a", "c"]);
  await act(async () => { for (const key of ["b", "d", "e", "f"]) waiting.get(key)?.(page(0, 2, false, key)); });
  await waitFor(() => expect(shown()).toEqual(["a", "b", "c", "d", "e", "f"]));
  expect(result.current.stalled.has("c")).toBe(true);
});
