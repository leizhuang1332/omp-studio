/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { ClientEvent, WorkspaceId } from "@omp-studio/client-contract";
import type { IdeaGitRepositories, IdeaGitRequest } from "../../../desktop/src/idea-git-shared";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { getPreviewIdeaGitRepositories } from "../preview/ideaGitPreview";
import { gitClientFixture } from "./testing/gitClientFixture";
import { ideaGitBridgeFixture } from "./testing/ideaGitBridge";
import { unitOf } from "./testing/ideaGitUnits";
import { REFS_DEBOUNCE_MS, useIdeaGitRepositories } from "./useIdeaGitRepositories";

const workspaceId = "workspace" as WorkspaceId;
const root = "C:/ws";
const app = unitOf({ key: "app", root });
const lib = unitOf({ key: "lib", root: `${root}/lib`, local: ["main", "dev"] });
const found: IdeaGitRepositories = { units: [app, lib], truncated: true, skipped: 2 };
/** lib 有了新提交之后的样子：指纹变了，当前分支换成 dev。 */
const moved = { ...lib.refs, fingerprint: "lib-moved", head: { oid: "lib:dev", branch: "dev" } };

function fixture(outcome: { readonly discovered?: () => Promise<unknown>; readonly refs?: (repositoryRoot: string) => Promise<unknown> } = {}) {
  const setup = gitClientFixture(async () => { throw new Error("这些用例不写仓库"); });
  const bridge = ideaGitBridgeFixture(request => {
    if (request.kind === "repositories") return (outcome.discovered ?? (async () => found))();
    if (request.kind === "refs") return (outcome.refs ?? (async () => app.refs))(request.repositoryRoot);
    return { watching: request.kind === "watch" ? request.units.length : 0 };
  });
  vi.stubGlobal("ompStudioIdeaGit", bridge.bridge);
  return { ...setup, ...bridge };
}
/** 桥收到的某一种请求，收窄到那一种。 */
function requestsOf<Kind extends IdeaGitRequest["kind"]>(requests: readonly IdeaGitRequest[], kind: Kind): Extract<IdeaGitRequest, { readonly kind: Kind }>[] {
  return requests.filter((request): request is Extract<IdeaGitRequest, { readonly kind: Kind }> => request.kind === kind);
}
const upstreamChanged = (setup: ReturnType<typeof fixture>) =>
  act(async () => { setup.emit({ kind: "git.repository.changed", repository: { workspaceId, reason: "external" } } as ClientEvent); });

// 预览开关默认关闭，所以这些用例读的都是真实路径。
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

it("discovers the units through the bridge, arms the watcher and lets go when the panel is hidden", async () => {
  const setup = fixture();
  const { result, rerender } = renderHook(({ visible }) => useIdeaGitRepositories(setup.client, workspaceId, root, visible), { initialProps: { visible: true } });
  await waitFor(() => expect(result.current.state).toBe("ready"));
  expect(result.current.units.map(unit => unit.key)).toEqual(["app", "lib"]);
  expect(result.current.truncated).toBe(true);
  expect(result.current.skipped).toBe(2);
  expect(requestsOf(setup.requests, "repositories")).toEqual([expect.objectContaining({ kind: "repositories", workspaceRoot: root })]);
  // 发现之后让引擎盯住这些单元：公共目录一份，每个工作树自己的 git 目录各一份。
  expect(requestsOf(setup.requests, "watch")).toEqual([{ kind: "watch", requestId: expect.any(String), workspaceRoot: root, units: [
    { key: "app", commonDir: app.commonDir, gitDirs: [app.gitDir] },
    { key: "lib", commonDir: lib.commonDir, gitDirs: [lib.gitDir] },
  ] }]);

  // 面板隐藏：松开全部监视，不再读；已经发现的留着。
  rerender({ visible: false });
  await waitFor(() => expect(requestsOf(setup.requests, "watch").at(-1)?.units).toEqual([]));
  expect(result.current.units).toHaveLength(2);
  expect(requestsOf(setup.requests, "repositories")).toHaveLength(1);
  // 再打开：重做一次发现，再盯上。
  rerender({ visible: true });
  await waitFor(() => expect(requestsOf(setup.requests, "repositories")).toHaveLength(2));
  await waitFor(() => expect(requestsOf(setup.requests, "watch").at(-1)?.units).toHaveLength(2));
});

it("redoes the discovery when upstream says a repository changed, keeping what it found while rereading", async () => {
  let hanging = false;
  const setup = fixture({ discovered: async () => (hanging ? new Promise(() => undefined) : found) });
  const { result } = renderHook(() => useIdeaGitRepositories(setup.client, workspaceId, root, true));
  await waitFor(() => expect(result.current.state).toBe("ready"));

  hanging = true;
  await upstreamChanged(setup);
  await waitFor(() => expect(result.current.state).toBe("loading"));
  // 重读期间上一次的单元还在界面上。
  expect(result.current.units.map(unit => unit.key)).toEqual(["app", "lib"]);
  expect(requestsOf(setup.requests, "repositories")).toHaveLength(2);

  hanging = false;
  act(() => result.current.reload());
  await waitFor(() => expect(result.current.state).toBe("ready"));
  expect(requestsOf(setup.requests, "repositories")).toHaveLength(3);
});

it("rereads only the changed unit's refs after a burst of change events, without rescanning the workspace", async () => {
  const setup = fixture({ refs: async repositoryRoot => (repositoryRoot === lib.root ? moved : app.refs) });
  const onChanged = vi.fn();
  const { result } = renderHook(() => useIdeaGitRepositories(setup.client, workspaceId, root, true, onChanged));
  await waitFor(() => expect(result.current.state).toBe("ready"));

  await act(async () => {
    setup.changed({ workspaceRoot: root, unit: lib.key });
    setup.changed({ workspaceRoot: root, unit: lib.key });
    // 别的工作区的事件不算。
    setup.changed({ workspaceRoot: "C:/elsewhere", unit: app.key });
  });
  // 300 毫秒内的事件合在一起，之后才读。
  expect(requestsOf(setup.requests, "refs")).toHaveLength(0);
  await waitFor(() => expect(requestsOf(setup.requests, "refs")).toHaveLength(1));
  expect(requestsOf(setup.requests, "refs")).toEqual([expect.objectContaining({ kind: "refs", repositoryRoot: lib.root })]);
  await waitFor(() => expect(result.current.units[1]?.refs.fingerprint).toBe("lib-moved"));
  expect(result.current.units[1]?.refs.head.branch).toBe("dev");
  // 没变的单元还是原来那个对象。
  expect(result.current.units[0]).toBe(app);
  expect(requestsOf(setup.requests, "repositories")).toHaveLength(1);
  expect(REFS_DEBOUNCE_MS).toBe(300);
  // 同时告诉面板一次：未提交的更改跟着重读。
  expect(onChanged).toHaveBeenCalledTimes(1);
});

it("redoes the discovery when a changed unit cannot be read, or when the log names a unit it never found", async () => {
  const setup = fixture({ refs: async () => undefined });
  const { result } = renderHook(() => useIdeaGitRepositories(setup.client, workspaceId, root, true));
  await waitFor(() => expect(result.current.state).toBe("ready"));
  await act(async () => { setup.changed({ workspaceRoot: root, unit: lib.key }); });
  // 目录不在了：靠重做发现把它去掉。
  await waitFor(() => expect(requestsOf(setup.requests, "repositories")).toHaveLength(2));
  // 日志的应答说它变了，可发现的结果里没有它：发现的结果旧了。
  act(() => result.current.reread(["gone"]));
  await waitFor(() => expect(requestsOf(setup.requests, "repositories")).toHaveLength(3));
});

it("shows the failure and keeps the units it already had", async () => {
  let failing = false;
  const setup = fixture({ discovered: async () => { if (failing) throw new Error("git is unavailable"); return found; } });
  const { result } = renderHook(() => useIdeaGitRepositories(setup.client, workspaceId, root, true));
  await waitFor(() => expect(result.current.state).toBe("ready"));
  failing = true;
  act(() => result.current.reload());
  await waitFor(() => expect(result.current.state).toBe("failed"));
  expect(result.current.error).toBe("git is unavailable");
  expect(result.current.units).toHaveLength(2);
});

it("is unavailable without the desktop bridge, idle without a workspace root, and reads nothing while hidden", async () => {
  vi.stubGlobal("ompStudioIdeaGit", undefined);
  const bare = gitClientFixture(async () => { throw new Error("no writes"); });
  const none = renderHook(() => useIdeaGitRepositories(bare.client, workspaceId, root, true));
  expect(none.result.current.state).toBe("unavailable");
  expect(none.result.current.units).toEqual([]);

  const setup = fixture();
  const { result, rerender } = renderHook(({ visible, workspaceRoot }) => useIdeaGitRepositories(setup.client, workspaceId, workspaceRoot, visible), { initialProps: { visible: true, workspaceRoot: undefined as string | undefined } });
  expect(result.current.state).toBe("idle");
  rerender({ visible: false, workspaceRoot: root });
  expect(result.current.state).toBe("idle");
  expect(requestsOf(setup.requests, "repositories")).toHaveLength(0);
  expect(requestsOf(setup.requests, "watch")).toHaveLength(0);
});

it("cancels what is in flight and releases the watcher when unmounted", async () => {
  let finish: ((repositories: IdeaGitRepositories) => void) | undefined;
  const hanging = fixture({ discovered: () => new Promise<IdeaGitRepositories>(resolve => { finish = resolve; }) });
  const first = renderHook(() => useIdeaGitRepositories(hanging.client, workspaceId, root, true));
  await waitFor(() => expect(requestsOf(hanging.requests, "repositories")).toHaveLength(1));
  first.unmount();
  expect(hanging.cancelled).toEqual([requestsOf(hanging.requests, "repositories")[0]?.requestId]);

  const setup = fixture();
  const second = renderHook(() => useIdeaGitRepositories(setup.client, workspaceId, root, true));
  await waitFor(() => expect(requestsOf(setup.requests, "watch")).toHaveLength(1));
  second.unmount();
  // 松开监视的请求照常发出去、等它应答：引擎那边把监视清掉。
  await waitFor(() => expect(requestsOf(setup.requests, "watch").at(-1)?.units).toEqual([]));
  expect(requestsOf(setup.requests, "watch").at(-1)?.requestId).toBeDefined();
});

it("reads the demo units in preview, with neither a bridge nor a client", async () => {
  vi.stubGlobal("ompStudioIdeaGit", undefined);
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const setup = gitClientFixture(async () => { throw new Error("这些用例不写仓库"); });
  const wrapper = ({ children }: { children?: ReactNode }) => <PreviewModeProvider switchEnabled>{children}</PreviewModeProvider>;
  const { result } = renderHook(() => useIdeaGitRepositories(setup.client, workspaceId, root, true), { wrapper });
  expect(result.current.state).toBe("ready");
  expect(result.current.units).toEqual(getPreviewIdeaGitRepositories().units);
  expect(setup.commands).toEqual([]);
});
