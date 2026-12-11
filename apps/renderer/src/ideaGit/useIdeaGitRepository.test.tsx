/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { ClientEvent, GitRepositoryReadModel, WorkspaceId } from "@omp-studio/client-contract";
import type { IdeaGitApi, IdeaGitRefs, IdeaGitRequest } from "../../../desktop/src/idea-git-shared";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { getPreviewIdeaGitRefs, getPreviewWorkTree } from "../preview/ideaGitPreview";
import type { ClientStateSource } from "../workbench/types";
import { useIdeaGitRepository } from "./useIdeaGitRepository";

const workspaceId = "workspace" as WorkspaceId;
const root = "C:/repos/app";

const repository: IdeaGitRefs = {
  commonDir: `${root}/.git`,
  head: { oid: "c2", branch: "main" },
  local: [{ name: "main", oid: "c2", current: true }],
  remote: [],
  tags: [],
  remotes: [],
  shallow: false,
  fingerprint: "abc",
};

const clean: GitRepositoryReadModel = { workspaceId, isRepository: true, branch: "main", detached: false, unborn: false, ahead: 0, behind: 0, stashCount: 0, changes: [] };

function fixture(outcome: () => Promise<IdeaGitRefs | undefined>) {
  const listeners = new Set<(event: ClientEvent) => void>();
  const request = vi.fn((_request: IdeaGitRequest) => outcome());
  const cancel = vi.fn(async () => undefined);
  const query = vi.fn(async () => clean);
  const subscribe = vi.fn((_scope: unknown, listener: (event: ClientEvent) => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  });
  // 模拟的桥只按请求种类分流，对不上 request 的泛型签名，断言一次。
  const bridge = { request, cancel, onProgress: () => () => undefined } as unknown as IdeaGitApi;
  return {
    request,
    query,
    subscribe,
    bridge,
    client: { query, subscribe } as unknown as ClientStateSource,
    changed() {
      for (const listener of listeners) listener({ kind: "git.repository.changed", repository: { workspaceId, reason: "external" } } as ClientEvent);
    },
  };
}

// 预览开关默认关闭，所以这些用例读的都是真实路径。
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

it("reads refs through the private bridge and the working tree upstream, and rereads both when the repository changes", async () => {
  const setup = fixture(async () => repository);
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result } = renderHook(() => useIdeaGitRepository(setup.client, workspaceId, root, true));
  await waitFor(() => expect(result.current.state).toBe("ready"));
  expect(result.current.refs).toEqual(repository);
  expect(result.current.workTree).toEqual(clean);
  expect(result.current.workTreeFailed).toBeUndefined();
  expect(setup.query).toHaveBeenCalledTimes(1);

  await act(async () => { setup.changed(); });
  await waitFor(() => expect(setup.request).toHaveBeenCalledTimes(2));
  expect(setup.request.mock.calls.map(call => call[0])).toEqual([
    { kind: "refs", requestId: expect.any(String), repositoryRoot: root },
    { kind: "refs", requestId: expect.any(String), repositoryRoot: root },
  ]);
  expect(setup.query).toHaveBeenCalledTimes(2);
});

it("reports a directory outside any repository instead of failing", async () => {
  const setup = fixture(async () => undefined);
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result } = renderHook(() => useIdeaGitRepository(setup.client, workspaceId, root, true));
  await waitFor(() => expect(result.current.state).toBe("not-a-repository"));
  expect(result.current.refs).toBeUndefined();
});

it("shows the failure when the bridge rejects", async () => {
  const setup = fixture(async () => { throw new Error("git is unavailable"); });
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result } = renderHook(() => useIdeaGitRepository(setup.client, workspaceId, root, true));
  await waitFor(() => expect(result.current.state).toBe("failed"));
  expect(result.current.error).toBe("git is unavailable");
});

it("keeps the branches when the working tree cannot be read, and has none outside a repository", async () => {
  const setup = fixture(async () => repository);
  let failing = true;
  setup.query.mockImplementation(async () => {
    if (failing) throw new Error("host is busy");
    return { ...clean, isRepository: false };
  });
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result } = renderHook(() => useIdeaGitRepository(setup.client, workspaceId, root, true));
  await waitFor(() => expect(result.current.workTreeFailed).toBe("host is busy"));
  expect(result.current.state).toBe("ready");
  expect(result.current.workTree).toBeUndefined();

  failing = false;
  await act(async () => { result.current.refresh(); });
  await waitFor(() => expect(result.current.workTreeFailed).toBeUndefined());
  expect(result.current.workTree).toBeUndefined();
  // 一次刷新把分支树也重读了。
  expect(setup.request).toHaveBeenCalledTimes(2);
});

it("is unavailable without the desktop bridge and skips reading without a workspace root", async () => {
  const noBridge = fixture(async () => repository);
  const bare = renderHook(() => useIdeaGitRepository(noBridge.client, workspaceId, root, true));
  expect(bare.result.current.state).toBe("unavailable");
  expect(noBridge.request).not.toHaveBeenCalled();

  bare.unmount();
  const setup = fixture(async () => repository);
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result } = renderHook(() => useIdeaGitRepository(setup.client, undefined, undefined, true));
  await waitFor(() => expect(result.current.state).toBe("not-a-repository"));
  expect(setup.request).not.toHaveBeenCalled();
  expect(setup.query).not.toHaveBeenCalled();
  expect(result.current.workTree).toBeUndefined();
  expect(setup.subscribe).not.toHaveBeenCalled();
});

it("reads the demo branches and the demo working tree in preview, with neither a bridge nor a client", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const setup = fixture(async () => repository);
  const wrapper = ({ children }: { children?: ReactNode }) => <PreviewModeProvider switchEnabled>{children}</PreviewModeProvider>;
  const { result } = renderHook(() => useIdeaGitRepository(setup.client, workspaceId, root, true), { wrapper });
  expect(result.current.state).toBe("ready");
  expect(result.current.refs).toEqual(getPreviewIdeaGitRefs());
  expect(result.current.workTree).toEqual(getPreviewWorkTree());
  expect(setup.request).not.toHaveBeenCalled();
  expect(setup.query).not.toHaveBeenCalled();
  expect(setup.subscribe).not.toHaveBeenCalled();
});
