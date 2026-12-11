/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { ClientEvent, GitFileChange, GitOperation, GitRepositoryReadModel, WorkspaceId } from "@omp-studio/client-contract";
import type { IdeaGitApi, IdeaGitBlame, IdeaGitRequest } from "../../../desktop/src/idea-git-shared";

import { I18nProvider } from "../i18n";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { getPreviewIdeaGitBlame, getPreviewIdeaGitDiff, getPreviewIdeaGitDetails, getPreviewIdeaGitLog, getPreviewIdeaGitRefs } from "../preview/ideaGitPreview";
import type { ClientStateSource } from "../workbench/types";
import { gitClientFixture } from "./testing/gitClientFixture";
import { IdeaGitPanel } from "./IdeaGitPanel";

const workspaceId = "workspace" as WorkspaceId;
const root = "C:/repos/app";
const refs = getPreviewIdeaGitRefs();
const oidOf = (name: string): string => [...refs.local, ...refs.remote].find(branch => branch.name === name)?.oid ?? "";
const modified: GitFileChange = { path: "package.json", index: "unmodified", worktree: "modified", conflicted: false };
const untracked: GitFileChange = { path: "notes.md", index: "unmodified", worktree: "untracked", conflicted: false };
const ok = (operation: GitOperation) => Promise.resolve({ operation: operation.kind, message: `${operation.kind} completed` });

/** jsdom 里元素没有尺寸。虚拟列表从 offsetWidth / offsetHeight 读滚动区的大小，再靠 ResizeObserver 跟着变；这里补上，行才会排出来。 */
function sizedViewport() {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(400);
}

/** 桥直接拿演示数据回答，走的是真实的请求路径。 */
function stubBridge(blame: (path: string, oid: string | undefined) => IdeaGitBlame = (path, oid) => getPreviewIdeaGitBlame(path, oid)) {
  const request = vi.fn((request: IdeaGitRequest) => {
    if (request.kind === "refs") return Promise.resolve(refs);
    if (request.kind === "log") return Promise.resolve(getPreviewIdeaGitLog());
    if (request.kind === "details") return Promise.resolve(getPreviewIdeaGitDetails(request.oid));
    if (request.kind === "diff") return Promise.resolve(getPreviewIdeaGitDiff(request.oid, request.path));
    if (request.kind === "blame") return Promise.resolve(blame(request.path, request.oid));
    return Promise.resolve(undefined);
  });
  // 模拟的桥只按请求种类分流，对不上 request 的泛型签名，断言一次。
  const bridge = { request, cancel: async () => undefined, onProgress: () => () => undefined } as unknown as IdeaGitApi;
  vi.stubGlobal("ompStudioIdeaGit", bridge);
  return request;
}

function workTree(changes: readonly GitFileChange[], operation?: GitRepositoryReadModel["operation"]): GitRepositoryReadModel {
  return { workspaceId, isRepository: true, branch: "main", headOid: oidOf("main"), detached: false, unborn: false, ahead: 0, behind: 0, stashCount: 0, changes, revision: "rev1", ...(operation ? { operation } : {}) };
}

const zh = (pane: ReactNode) => <I18nProvider forcedLanguage="zh">{pane}</I18nProvider>;
const panel = (client: ClientStateSource) => <IdeaGitPanel client={client} workspaceId={workspaceId} repositoryRoot={root} visible />;
const menuItems = () => (screen.getAllByRole("menuitem") as HTMLElement[]).map(item => item.textContent);
const groups = () => screen.getAllByRole("group").map(group => group.getAttribute("aria-label"));
const confirmIn = (dialog: HTMLElement, name: string) => within(dialog).getByRole("button", { name }) as HTMLButtonElement;

afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("offers the action menus, runs an operation end to end, then rereads the branches and the working tree", async () => {
  sizedViewport();
  const request = stubBridge();
  const read = vi.fn(async () => workTree([modified, untracked]));
  const setup = gitClientFixture(ok, read);
  render(zh(panel(setup.client)));

  const toolbar = await screen.findByRole("toolbar", { name: "Git 操作" });
  expect(within(toolbar).getAllByRole("button").map(button => button.textContent)).toEqual(["分支", "标签", "远程", "贮藏"]);
  // 没有选中提交时，右栏是未提交的更改，内容来自上游的仓库读模型。
  await waitFor(() => expect(groups()).toEqual(["未暂存", "未跟踪"]));

  fireEvent.click(within(toolbar).getByRole("button", { name: "贮藏" }));
  expect(menuItems()).toEqual(["贮藏更改", "应用最近一条贮藏", "丢弃最近一条贮藏"]);
  fireEvent.click(screen.getByRole("menuitem", { name: "贮藏更改" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("贮藏更改");
  fireEvent.click(screen.getByRole("checkbox", { name: "带上未跟踪的文件" }));
  fireEvent.click(confirmIn(dialog, "贮藏更改"));
  await waitFor(() => expect(setup.commands.map(entry => entry.operation)).toEqual([{ kind: "stash.push", includeUntracked: true }]));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByText("完成：贮藏更改")).toBeDefined();
  // 成功之后分支树和工作区各重读一次。
  expect(request.mock.calls.filter(call => call[0].kind === "refs")).toHaveLength(2);
  expect(read).toHaveBeenCalledTimes(2);
}, 10_000);

it("acts on the selected commit, and makes a destructive one confirm first", async () => {
  sizedViewport();
  stubBridge();
  const setup = gitClientFixture(ok, async () => workTree([modified]));
  render(zh(panel(setup.client)));

  const [, current] = await screen.findAllByRole("option");
  fireEvent.click(current!);
  await waitFor(() => expect(screen.getByRole("button", { name: "操作" })).toBeDefined());
  fireEvent.click(screen.getByRole("button", { name: "操作" }));
  expect(menuItems()).toEqual(["新建分支", "新建标签", "检出这个提交（分离 HEAD）", "把当前分支重置到这里", "拣选这个提交", "还原这个提交", "把当前分支变基到这里"]);

  fireEvent.click(screen.getByRole("menuitem", { name: "把当前分支重置到这里" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain(oidOf("main").slice(0, 10));
  expect(confirmIn(dialog, "把当前分支重置到这里").disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: "我知道这个操作会丢东西，继续" }));
  fireEvent.click(confirmIn(dialog, "把当前分支重置到这里"));
  await waitFor(() => expect(setup.commands.map(entry => entry.operation)).toEqual([{ kind: "reset", mode: "mixed", ref: oidOf("main"), expectedRevision: "rev1" }]));
}, 10_000);

it("follows upstream's repository-changed event and offers to continue or abort an operation that is in progress", async () => {
  sizedViewport();
  const request = stubBridge();
  let rebasing = false;
  const read = vi.fn(async () => workTree([], rebasing ? "rebase" : undefined));
  const setup = gitClientFixture(ok, read);
  render(zh(panel(setup.client)));
  await screen.findByRole("toolbar", { name: "Git 操作" });
  expect(screen.queryByText("有一个变基还没有做完")).toBeNull();

  rebasing = true;
  await act(async () => { setup.emit({ kind: "git.repository.changed", repository: { workspaceId, reason: "external" } } as ClientEvent); });
  await waitFor(() => expect(screen.getByText("有一个变基还没有做完")).toBeDefined());
  expect(request.mock.calls.filter(call => call[0].kind === "refs")).toHaveLength(2);
  expect(read).toHaveBeenCalledTimes(2);

  // 「中止」针对的就是上下文里那个进行中的操作。
  fireEvent.click(screen.getByRole("button", { name: "中止" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("丢掉进行中的操作留下的改动，回到开始之前。");
  fireEvent.click(screen.getByRole("checkbox", { name: "我知道这个操作会丢东西，继续" }));
  fireEvent.click(confirmIn(dialog, "中止"));
  await waitFor(() => expect(setup.commands.map(entry => entry.operation)).toEqual([{ kind: "abort", operation: "rebase" }]));
}, 10_000);

it("goes from a blamed line to its commit, filtering the log to it when it is not loaded", async () => {
  sizedViewport();
  const outside = "f".repeat(40);
  const request = stubBridge(path => ({ binary: false, truncated: false, lines: [{ number: 1, text: "old line", oid: outside, author: "Ann", authoredAt: "2026-01-01T00:00:00+08:00", summary: "ancient", path }] }));
  render(zh(panel(gitClientFixture(ok).client)));
  const [, current] = await screen.findAllByRole("option");
  fireEvent.click(current!);
  fireEvent.click((await screen.findAllByRole("treeitem")).find(row => row.textContent?.includes("package.json+1−1"))!);
  fireEvent.click(screen.getByRole("tab", { name: "归属" }));
  fireEvent.click(await screen.findByRole("button", { name: "old line" }));

  // 右栏换成了那个提交，读的是它的详情。
  await waitFor(() => expect(request.mock.calls.some(call => call[0].kind === "details" && call[0].oid === outside)).toBe(true));
  // 它不在已经取到的日志里：清掉别的过滤器，按提交号把它筛出来。
  await waitFor(() => expect(request.mock.calls.some(call => call[0].kind === "log" && call[0].filters?.text === outside.slice(0, 12))).toBe(true));
}, 10_000);

it("hides the action menus and draws the buttons disabled in preview", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  render(zh(<PreviewModeProvider switchEnabled>{panel(gitClientFixture(ok).client)}</PreviewModeProvider>));
  await screen.findByText("演示");
  expect(screen.queryByRole("toolbar", { name: "Git 操作" })).toBeNull();
  await waitFor(() => expect(groups()).toEqual(["已暂存", "未暂存", "未跟踪"]));
  const writeButtons = (screen.getAllByRole("button") as HTMLButtonElement[]).filter(button => /暂存|丢弃|提交/u.test(button.textContent ?? ""));
  expect(writeButtons.length).toBeGreaterThan(0);
  for (const button of writeButtons) expect(button.disabled).toBe(true);
});

it("says so when this build has no desktop bridge", async () => {
  render(zh(panel(gitClientFixture(ok).client)));
  expect(await screen.findByText("当前环境没有桌面桥，IdeaGit 无法读取仓库。")).toBeDefined();
});

it("returns to the uncommitted changes from a selected commit", async () => {
  sizedViewport();
  stubBridge();
  render(zh(panel(gitClientFixture(ok, async () => workTree([modified])).client)));
  const [, current] = await screen.findAllByRole("option");
  fireEvent.click(current!);
  fireEvent.click(await screen.findByRole("button", { name: "未提交的更改" }));
  await waitFor(() => expect(groups()).toEqual(["未暂存"]));
});

it("forgets the selected commit when the workspace changes to another repository", async () => {
  sizedViewport();
  stubBridge();
  const setup = gitClientFixture(ok, async () => workTree([modified]));
  const pane = (repositoryRoot: string) => zh(<IdeaGitPanel client={setup.client} workspaceId={workspaceId} repositoryRoot={repositoryRoot} visible />);
  const view = render(pane(root));
  const [, current] = await screen.findAllByRole("option");
  fireEvent.click(current!);
  await waitFor(() => expect(screen.getByRole("button", { name: "操作" })).toBeDefined());

  // 换了工作区就是换了仓库：旧仓库里选中的提交不带过去，右栏回到未提交的更改。
  view.rerender(pane("C:/repos/other"));
  await waitFor(() => expect(groups()).toEqual(["未暂存"]));
  expect(screen.queryByRole("button", { name: "操作" })).toBeNull();
}, 10_000);
