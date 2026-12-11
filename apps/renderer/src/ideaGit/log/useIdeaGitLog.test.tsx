/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { IdeaGitApi, IdeaGitFilters, IdeaGitLogPage, IdeaGitLogResult, IdeaGitLogWindow, IdeaGitRequest, IdeaGitUnitRef } from "../../../../desktop/src/idea-git-shared";
import { unitOf } from "../testing/ideaGitUnits";
import { LOG_PAGE_SIZE, useIdeaGitLog, type IdeaGitLogInput } from "./useIdeaGitLog";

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

/** 一个存了 `total` 个提交的时间线：按要的起点和行数给一段。 */
const window = (total: number, marker = "commit") => (request: IdeaGitLogWindow): IdeaGitLogPage =>
  page(request.offset, Math.min(request.count, Math.max(0, total - request.offset)), request.offset + request.count < total, marker);

function fixture(answer: (request: IdeaGitLogWindow) => IdeaGitLogPage | Promise<IdeaGitLogPage>, stale: readonly string[] = []) {
  const request = vi.fn(async (request: IdeaGitRequest): Promise<unknown> => {
    if (request.kind !== "log") return undefined;
    return { repositories: request.units.map(unit => ({ key: unit.key, label: unit.key, path: unit.root })), page: await answer(request.window), stale } satisfies IdeaGitLogResult;
  });
  const cancel = vi.fn(async () => undefined);
  // 模拟的桥只按请求种类分流，对不上 request 的泛型签名，断言一次。
  const bridge = { request, cancel, onProgress: () => () => undefined, onChanged: () => () => undefined } as unknown as IdeaGitApi;
  const asked = (): IdeaGitLogWindow[] => request.mock.calls.flatMap(call => (call[0]?.kind === "log" ? [call[0].window] : []));
  return { request, asked, cancel, bridge };
}

const input = (overrides: Partial<IdeaGitLogInput> = {}): IdeaGitLogInput => ({
  workspaceRoot: root, units: [appRef, libRef], fingerprints: { app: "abc", lib: "def" }, visible: true, onStale: () => undefined, ...overrides,
});
const commits = (read: { readonly result?: IdeaGitLogResult | undefined }) => read.result?.page.commits ?? [];

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

// 预览开关默认关闭，所以这些用例读的都是真实路径。
it("reads the first page and fetches earlier commits from where the last page ended", async () => {
  const setup = fixture(window(1000));
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result } = renderHook(() => useIdeaGitLog(input()));
  expect(result.current.state).toBe("loading");
  await waitFor(() => expect(result.current.state).toBe("ready"));
  expect(commits(result.current)).toHaveLength(LOG_PAGE_SIZE);
  // 请求带着面板手里的指纹：引擎上次见过的也是它，就不用再读分支和全部提交号。参与的单元按发现的顺序给。
  expect(setup.request.mock.calls.map(call => call[0])).toEqual([expect.objectContaining({ kind: "log", units: [appRef, libRef], fingerprints: { app: "abc", lib: "def" }, window: { offset: 0, count: LOG_PAGE_SIZE } })]);

  act(() => { result.current.loadMore(); });
  // 取的过程中原来那页还在，列表不会先变空。
  expect(commits(result.current)).toHaveLength(LOG_PAGE_SIZE);
  expect(result.current.loadingMore).toBe(true);
  // 还在取：再点一次也不会重复发。
  act(() => { result.current.loadMore(); });
  expect(setup.asked()).toHaveLength(2);
  await waitFor(() => expect(commits(result.current)).toHaveLength(2 * LOG_PAGE_SIZE));
  expect(result.current.loadingMore).toBe(false);
  // 接在后面，不是换一份：第一批还在最前面。
  expect(commits(result.current)[0]?.subject).toBe("commit 0");

  act(() => { result.current.loadMore(); });
  await waitFor(() => expect(commits(result.current)).toHaveLength(3 * LOG_PAGE_SIZE));
  expect(setup.asked().map(window => [window.offset, window.count])).toEqual([[0, 200], [200, 200], [400, 200]]);
  expect(result.current.result?.page.hasMore).toBe(true);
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
  await waitFor(() => expect(result.current.stalled).toBe(true));
  expect(commits(result.current)).toHaveLength(LOG_PAGE_SIZE);
  expect(result.current.loadingMore).toBe(false);
  // 这次读不算失败：已经有提交在显示。
  expect(result.current.state).toBe("ready");
  expect(result.current.error).toBeUndefined();
  // 卡住了就不再自己重试：没有新的请求，等用户点了重试再取。
  expect(setup.asked()).toHaveLength(2);

  failing = false;
  act(() => { result.current.loadMore(); });
  await waitFor(() => expect(commits(result.current)).toHaveLength(2 * LOG_PAGE_SIZE));
  expect(result.current.stalled).toBe(false);
});

it("drops a batch of earlier commits that lands after the filters changed", async () => {
  const late = Promise.withResolvers<IdeaGitLogPage>();
  const setup = fixture(request => (request.offset === 0 ? window(1000)(request) : late.promise));
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result, rerender } = renderHook(({ filters }) => useIdeaGitLog(input({ filters })), { initialProps: { filters: undefined as IdeaGitFilters | undefined } });
  await waitFor(() => expect(result.current.state).toBe("ready"));
  act(() => { result.current.loadMore(); });
  await waitFor(() => expect(result.current.loadingMore).toBe(true));

  // 更早的提交还在路上，过滤器换了：那一批作废，路上的请求也取消。
  rerender({ filters: { text: "mer" } });
  await waitFor(() => expect(result.current.loadingMore).toBe(false));
  expect(setup.cancel).toHaveBeenCalledTimes(1);
  await act(async () => { late.resolve(page(200, 200, true, "stale batch")); });
  expect(commits(result.current)).toHaveLength(LOG_PAGE_SIZE);
  expect(commits(result.current).every(commit => commit.subject.startsWith("commit "))).toBe(true);
});

it("asks for as many commits as it already has when the fingerprint changes, and ignores a late answer", async () => {
  const answers = Array.from({ length: 3 }, () => Promise.withResolvers<IdeaGitLogPage>());
  let asked = 0;
  const setup = fixture(request => (request.offset === 0 ? answers[asked++]!.promise : window(1000)(request)));
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result, rerender } = renderHook(({ fingerprint }) => useIdeaGitLog(input({ fingerprints: { app: fingerprint, lib: "def" } })), { initialProps: { fingerprint: "abc" } });

  // 第一次读还没回来仓库就变了：两次读都在路上，后发的那次先回来。
  rerender({ fingerprint: "def" });
  expect(setup.asked().map(window => window.count)).toEqual([200, 200]);
  await act(async () => { answers[1]!.resolve(page(0, 200, true, "newer")); });
  expect(commits(result.current)[0]?.subject).toBe("newer 0");
  await act(async () => { answers[0]!.resolve(page(0, 200, true, "stale")); });
  expect(commits(result.current)[0]?.subject).toBe("newer 0");

  act(() => { result.current.loadMore(); });
  await waitFor(() => expect(commits(result.current)).toHaveLength(400));
  // 指纹又变了：从头读，数量和已经取到的一样，列表不会缩回去。
  rerender({ fingerprint: "ghi" });
  expect(setup.asked().map(window => [window.offset, window.count])).toEqual([[0, 200], [0, 200], [200, 200], [0, 400]]);
  await act(async () => { answers[2]!.resolve(page(0, 400, true, "newest")); });
  expect(commits(result.current)).toHaveLength(400);
  expect(commits(result.current)[0]?.subject).toBe("newest 0");
});

it("reports a failed first read, does not read while the panel is hidden, and reads nothing without units", async () => {
  const broken = fixture(() => { throw new Error("git is unavailable"); });
  vi.stubGlobal("ompStudioIdeaGit", broken.bridge);
  const failed = renderHook(() => useIdeaGitLog(input()));
  await waitFor(() => expect(failed.result.current.state).toBe("failed"));
  expect(failed.result.current.error).toBe("git is unavailable");

  const setup = fixture(window(1000));
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result, rerender } = renderHook(({ visible }) => useIdeaGitLog(input({ visible })), { initialProps: { visible: false } });
  expect(result.current.state).toBe("idle");
  expect(setup.request).not.toHaveBeenCalled();
  rerender({ visible: true });
  await waitFor(() => expect(result.current.state).toBe("ready"));
  // 藏起来再打开：同一个作用域，重新读一遍，已经取到的行数不缩回去。
  rerender({ visible: false });
  rerender({ visible: true });
  await waitFor(() => expect(setup.asked()).toHaveLength(2));
  expect(setup.asked().at(-1)?.count).toBe(LOG_PAGE_SIZE);

  const noUnits = renderHook(() => useIdeaGitLog(input({ units: [], fingerprints: {} })));
  expect(noUnits.result.current.state).toBe("idle");
  const noWorkspace = renderHook(() => useIdeaGitLog(input({ workspaceRoot: undefined })));
  expect(noWorkspace.result.current.state).toBe("idle");
});

it("sends the filters with the request and starts over from the first page when they change", async () => {
  let pending = Promise.withResolvers<IdeaGitLogPage>();
  const setup = fixture(() => pending.promise);
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result, rerender } = renderHook(({ filters }) => useIdeaGitLog(input({ filters })), { initialProps: { filters: undefined as IdeaGitFilters | undefined } });
  await act(async () => { pending.resolve(page(0, LOG_PAGE_SIZE, true, "all")); });
  await waitFor(() => expect(commits(result.current)).toHaveLength(LOG_PAGE_SIZE));

  pending = Promise.withResolvers<IdeaGitLogPage>();
  rerender({ filters: { text: "mer", user: "lei" } });
  // 新的过滤器还在读：不拿上一批提交充数。
  await waitFor(() => expect(result.current.state).toBe("loading"));
  expect(result.current.result).toBeUndefined();
  await act(async () => { pending.resolve(page(0, 2, false, "filtered")); });
  await waitFor(() => expect(commits(result.current)[0]?.subject).toBe("filtered 0"));
  // 过滤器变了就从第一批重新取；请求里只带有内容的类别。
  expect(setup.request.mock.calls.map(call => call[0])).toEqual([
    expect.objectContaining({ kind: "log", window: { offset: 0, count: LOG_PAGE_SIZE } }),
    expect.objectContaining({ kind: "log", window: { offset: 0, count: LOG_PAGE_SIZE }, filters: { text: "mer", user: "lei" } }),
  ]);
});

it("reports the units the engine says changed while it was reading", async () => {
  const onStale = vi.fn();
  const setup = fixture(window(1000), [lib.key]);
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result } = renderHook(() => useIdeaGitLog(input({ onStale })));
  await waitFor(() => expect(result.current.state).toBe("ready"));
  // 交给面板去重读它的引用；读到的提交照常显示。
  expect(onStale).toHaveBeenCalledTimes(1);
  expect(onStale).toHaveBeenCalledWith([lib.key]);
  expect(commits(result.current)).toHaveLength(LOG_PAGE_SIZE);
});
