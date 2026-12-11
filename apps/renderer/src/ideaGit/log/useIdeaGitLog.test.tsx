/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { IdeaGitApi, IdeaGitFilters, IdeaGitLogPage, IdeaGitRequest } from "../../../../desktop/src/idea-git-shared";
import { LOG_PAGE_SIZE, useIdeaGitLog } from "./useIdeaGitLog";

const root = "C:/repos/app";

function page(count: number, hasMore: boolean, marker = "commit"): IdeaGitLogPage {
  const commits = Array.from({ length: count }, (_, index) => ({ oid: `${marker}-${index}`, parents: [], subject: `${marker} ${index}`, author: "", authoredAt: "", decorations: "" }));
  return { commits, rows: commits.map(() => ({ lane: 0, color: 0, above: [], through: [], below: [] })), width: 1, hasMore };
}

function fixture(log: (count: number) => Promise<IdeaGitLogPage | undefined>) {
  const request = vi.fn((request: IdeaGitRequest) => (request.kind === "log" ? log(request.count) : Promise.resolve(undefined)));
  const cancel = vi.fn(async () => undefined);
  const counts = () => request.mock.calls.flatMap(call => (call[0]?.kind === "log" ? [call[0].count] : []));
  // 模拟的桥只按请求种类分流，对不上 request 的泛型签名，断言一次。
  const bridge = { request, cancel, onProgress: () => () => undefined } as unknown as IdeaGitApi;
  return { request, counts, bridge };
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

// 预览开关默认关闭，所以这些用例读的都是真实路径。
it("reads the first page and fetches earlier commits from where the last page ended", async () => {
  const setup = fixture(async count => page(count, count < 400));
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result } = renderHook(() => useIdeaGitLog(root, "abc", true));
  expect(result.current.state).toBe("loading");
  await waitFor(() => expect(result.current.state).toBe("ready"));
  expect(result.current.page?.commits).toHaveLength(LOG_PAGE_SIZE);
  // 请求带着面板手里的指纹：引擎上次见过的也是它，就不用再读分支和全部提交号。
  expect(setup.request.mock.calls.map(call => call[0])).toEqual([expect.objectContaining({ kind: "log", count: LOG_PAGE_SIZE, fingerprint: "abc" })]);

  act(() => { result.current.loadMore(); });
  // 取的过程中原来那页还在，列表不会先变空。
  expect(result.current.page?.commits).toHaveLength(LOG_PAGE_SIZE);
  expect(result.current.loadingMore).toBe(true);
  await waitFor(() => expect(result.current.page?.commits).toHaveLength(2 * LOG_PAGE_SIZE));
  expect(result.current.loadingMore).toBe(false);

  act(() => { result.current.loadMore(); });
  expect(setup.counts()).toEqual([200, 400]);
});

it("keeps the commits it has when the next batch fails, and only tries again after a retry", async () => {
  let failing = true;
  const setup = fixture(async count => {
    if (count > LOG_PAGE_SIZE && failing) throw new Error("git died");
    return page(count, count < 400);
  });
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result } = renderHook(() => useIdeaGitLog(root, "abc", true));
  await waitFor(() => expect(result.current.state).toBe("ready"));

  act(() => { result.current.loadMore(); });
  await waitFor(() => expect(result.current.stalled).toBe(true));
  expect(result.current.page?.commits).toHaveLength(LOG_PAGE_SIZE);
  expect(result.current.loadingMore).toBe(false);

  failing = false;
  act(() => { result.current.loadMore(); });
  await waitFor(() => expect(result.current.page?.commits).toHaveLength(2 * LOG_PAGE_SIZE));
  expect(result.current.stalled).toBe(false);
});

it("asks for as many commits as it already has when the repository changes, and ignores a late answer", async () => {
  const waiting: Array<(page: IdeaGitLogPage) => void> = [];
  const setup = fixture(async count => (count === LOG_PAGE_SIZE
    ? new Promise<IdeaGitLogPage>(resolve => { waiting.push(resolve); })
    : page(count, false, "older")));
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result, rerender } = renderHook(({ fingerprint }) => useIdeaGitLog(root, fingerprint, true), { initialProps: { fingerprint: "abc" } });

  // 第一次读还没回来仓库就变了：两次读都在路上，后发的那次先回来。
  rerender({ fingerprint: "def" });
  expect(setup.counts()).toEqual([200, 200]);
  await act(async () => { waiting[1]?.(page(200, true, "newer")); });
  expect(result.current.page?.commits[0]?.subject).toBe("newer 0");
  await act(async () => { waiting[0]?.(page(200, true, "stale")); });
  expect(result.current.page?.commits[0]?.subject).toBe("newer 0");

  act(() => { result.current.loadMore(); });
  await waitFor(() => expect(result.current.page?.commits).toHaveLength(400));
  rerender({ fingerprint: "ghi" });
  expect(setup.counts()).toEqual([200, 200, 400, 400]);
});

it("reports a failed first read, does not read while the panel is hidden, and reads nothing without a repository", async () => {
  const broken = fixture(async () => { throw new Error("git is unavailable"); });
  vi.stubGlobal("ompStudioIdeaGit", broken.bridge);
  const failed = renderHook(() => useIdeaGitLog(root, "abc", true));
  await waitFor(() => expect(failed.result.current.state).toBe("failed"));
  expect(failed.result.current.error).toBe("git is unavailable");

  const setup = fixture(async count => page(count, false));
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result, rerender } = renderHook(({ active }) => useIdeaGitLog(root, "abc", active), { initialProps: { active: false } });
  expect(result.current.state).toBe("idle");
  expect(setup.request).not.toHaveBeenCalled();
  rerender({ active: true });
  await waitFor(() => expect(result.current.state).toBe("ready"));

  const noRepository = renderHook(() => useIdeaGitLog(undefined, undefined, true));
  expect(noRepository.result.current.state).toBe("idle");
  expect(setup.request).toHaveBeenCalledTimes(1);
});

it("sends the filters with the request and starts over from the first page when they change", async () => {
  let finish: ((page: IdeaGitLogPage) => void) | undefined;
  const setup = fixture(() => new Promise<IdeaGitLogPage>(resolve => { finish = resolve; }));
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result, rerender } = renderHook(({ filters }) => useIdeaGitLog(root, "abc", true, filters), { initialProps: { filters: undefined as IdeaGitFilters | undefined } });
  await act(async () => { finish?.(page(LOG_PAGE_SIZE, true, "all")); });
  await waitFor(() => expect(result.current.page?.commits).toHaveLength(LOG_PAGE_SIZE));

  rerender({ filters: { text: "mer", user: "lei" } });
  // 新的过滤器还在读：不拿上一批提交充数。
  await waitFor(() => expect(result.current.state).toBe("loading"));
  expect(result.current.page).toBeUndefined();
  await act(async () => { finish?.(page(2, false, "filtered")); });
  await waitFor(() => expect(result.current.page?.commits[0]?.subject).toBe("filtered 0"));
  // 过滤器变了就从第一批重新取；请求里只带有内容的类别。
  expect(setup.request.mock.calls.map(call => call[0])).toEqual([
    expect.objectContaining({ kind: "log", count: LOG_PAGE_SIZE }),
    expect.objectContaining({ kind: "log", count: LOG_PAGE_SIZE, filters: { text: "mer", user: "lei" } }),
  ]);
});
