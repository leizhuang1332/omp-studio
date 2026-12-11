/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { ClientEvent, GitRepositoryReadModel, WorkspaceId } from "@omp-studio/client-contract";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { getPreviewIdeaGitWorkTree } from "../preview/ideaGitPreview";
import { gitClientFixture } from "./testing/gitClientFixture";
import { useIdeaGitWorkTrees } from "./useIdeaGitWorkTrees";

const workspaceId = "workspace" as WorkspaceId;
const model = (branch: string): GitRepositoryReadModel => ({ workspaceId, isRepository: true, branch, detached: false, unborn: false, ahead: 0, behind: 0, stashCount: 0, changes: [], revision: `rev-${branch}` });
type Query = (name: string, input: { readonly repositoryPath?: string | undefined }) => Promise<unknown>;
const noWrites = async (): Promise<never> => { throw new Error("这些用例不写仓库"); };

// 预览开关默认关闭，所以这些用例读的都是真实路径。
afterEach(() => { cleanup(); localStorage.clear(); });

it("reads each repository's model once with its own path, keeps it while rereading, and forgets repositories it no longer needs", async () => {
  const read = vi.fn<Query>(async (_name, input) => (input.repositoryPath === "C:/ws/lib" ? Promise.reject(new Error("host is busy")) : model("main")));
  const setup = gitClientFixture(noWrites, read);
  const { result, rerender } = renderHook(({ paths }) => useIdeaGitWorkTrees(setup.client, workspaceId, paths, true), { initialProps: { paths: ["C:/ws"] } });
  await waitFor(() => expect(result.current.get("C:/ws").state).toBe("ready"));
  expect(result.current.get("C:/ws").repository).toEqual(model("main"));
  expect(result.current.get("C:/ws").error).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledWith("git.repository.get", { workspaceId, repositoryPath: "C:/ws" });
  // 没要读的仓库是 idle，不是读失败。
  expect(result.current.get("C:/elsewhere")).toEqual({ state: "idle", repository: undefined, error: undefined });

  // 写操作成功之后作废重读：重读期间上次的读模型还在，状态是 loading。
  read.mockImplementationOnce(() => new Promise(() => undefined));
  act(() => result.current.invalidate());
  expect(result.current.get("C:/ws").state).toBe("loading");
  expect(result.current.get("C:/ws").repository).toEqual(model("main"));

  // 对话框换了别的仓库：之前那个不再需要，读模型不留；读不出来的带着原因。
  rerender({ paths: ["C:/ws/lib"] });
  await waitFor(() => expect(result.current.get("C:/ws/lib").state).toBe("failed"));
  expect(result.current.get("C:/ws/lib").error).toBe("host is busy");
  expect(result.current.get("C:/ws").state).toBe("idle");
});

it("starts over when the workspace changes, and follows upstream's repository-changed event", async () => {
  const read = vi.fn<Query>(async (_name, input) => model(input.repositoryPath ?? "?"));
  const setup = gitClientFixture(noWrites, read);
  const { result, rerender } = renderHook(({ workspace }) => useIdeaGitWorkTrees(setup.client, workspace, ["C:/ws"], true), { initialProps: { workspace: workspaceId } });
  await waitFor(() => expect(result.current.get("C:/ws").state).toBe("ready"));
  // 上游说这个工作区里有仓库变了（面板自己的写操作、外部工具）：重读。
  await act(async () => { setup.emit({ kind: "git.repository.changed", repository: { workspaceId, reason: "external" } } as ClientEvent); });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));

  // 换了工作区：上一个工作区的读模型不带过去，按新的工作区号重读。
  rerender({ workspace: "other" as WorkspaceId });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
  expect(read.mock.calls.at(-1)?.[1]).toEqual({ workspaceId: "other", repositoryPath: "C:/ws" });
  await waitFor(() => expect(result.current.get("C:/ws").repository).toEqual(model("C:/ws")));
});

it("gives the demo working tree in preview, reading nothing", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const read = vi.fn<Query>(async () => model("main"));
  const setup = gitClientFixture(noWrites, read);
  const wrapper = ({ children }: { children?: ReactNode }) => <PreviewModeProvider switchEnabled>{children}</PreviewModeProvider>;
  const { result } = renderHook(() => useIdeaGitWorkTrees(setup.client, workspaceId, ["/preview/omp-studio/tools/devkit"], true), { wrapper });
  expect(result.current.get("/preview/omp-studio/tools/devkit")).toEqual({ state: "ready", repository: getPreviewIdeaGitWorkTree("/preview/omp-studio/tools/devkit"), error: undefined });
  expect(read).not.toHaveBeenCalled();
  expect(setup.commands).toEqual([]);
});
