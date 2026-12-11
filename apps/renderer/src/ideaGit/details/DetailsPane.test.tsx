/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { GitOperation, WorkspaceId } from "@omp-studio/client-contract";
import type { IdeaGitApi, IdeaGitRequest } from "../../../../desktop/src/idea-git-shared";

import { I18nProvider } from "../../i18n";
import { getPreviewIdeaGitBlame, getPreviewIdeaGitDiff, getPreviewIdeaGitDetails, getPreviewIdeaGitRefs, getPreviewIdeaGitRepositories, getPreviewIdeaGitWorkTree } from "../../preview/ideaGitPreview";
import { gitClientFixture } from "../testing/gitClientFixture";
import type { IdeaGitWorkTrees } from "../useIdeaGitWorkTrees";
import { DetailsPane, type DetailsPaneProps } from "./DetailsPane";

const refs = getPreviewIdeaGitRefs();
const unit = getPreviewIdeaGitRepositories().units[0]!;
const oidOf = (name: string): string => [...refs.local, ...refs.remote].find(branch => branch.name === name)?.oid ?? "";
const pick = (oid: string | undefined) => ({ unit: unit.key, oid: oid ?? "" });
const ok = (operation: GitOperation) => Promise.resolve({ operation: operation.kind, message: "ok" });
/** 根仓库的上游读模型到了。 */
const workTrees: IdeaGitWorkTrees = { get: () => ({ state: "ready", repository: getPreviewIdeaGitWorkTree(), error: undefined }), invalidate: () => undefined };

/** jsdom 里元素没有尺寸。虚拟列表从 offsetWidth / offsetHeight 读滚动区的大小，再靠 ResizeObserver 跟着变；这里补上，行才会排出来。 */
function sizedViewport() {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(400);
}

/** 桥直接拿演示数据回答，走的是真实的请求路径。 */
function stubBridge() {
  const request = vi.fn((request: IdeaGitRequest) => {
    if (request.kind === "details") return Promise.resolve(getPreviewIdeaGitDetails(request.oid));
    if (request.kind === "diff") return Promise.resolve(getPreviewIdeaGitDiff(request.oid, request.path));
    if (request.kind === "blame") return Promise.resolve(getPreviewIdeaGitBlame(request.path, request.oid));
    return Promise.resolve(undefined);
  });
  // 模拟的桥只按请求种类分流，对不上 request 的泛型签名，断言一次。
  const bridge = { request, cancel: async () => undefined, onProgress: () => () => undefined, onChanged: () => () => undefined } as unknown as IdeaGitApi;
  vi.stubGlobal("ompStudioIdeaGit", bridge);
  return request;
}

const props = (overrides: Partial<Omit<DetailsPaneProps, "onSelectCommit">> = {}): DetailsPaneProps => ({
  client: gitClientFixture(ok).client,
  workspaceId: "workspace" as WorkspaceId,
  units: [unit],
  selection: pick(oidOf("main")),
  changesUnit: undefined,
  onChangesUnit: vi.fn(),
  target: undefined,
  onTarget: vi.fn(),
  changesHeight: 220,
  onChangesHeight: vi.fn(),
  visible: true,
  workTrees,
  actionsEnabled: false,
  onChanged: vi.fn(),
  onSelectCommit: vi.fn(),
  onShowChanges: vi.fn(),
  ...overrides,
});
const pane = (value: DetailsPaneProps) => <I18nProvider forcedLanguage="zh"><DetailsPane {...value} /></I18nProvider>;

const names = () => screen.getAllByRole("treeitem").map(row => row.textContent).join("|");
const rowNamed = (name: string) => screen.getAllByRole("treeitem").find(row => row.querySelector(".idea-git-label")?.textContent === name);
const diffLines = (container: HTMLElement) => [...container.querySelectorAll(".idea-git-diff-line")].map(line => `${line.getAttribute("data-kind")}:${line.textContent}`).join("\n");
const diffText = (container: HTMLElement) => container.querySelector(".idea-git-diff")?.textContent ?? "";
const blameMeta = () => screen.getAllByRole("listitem").map(row => row.querySelector(".idea-git-blame-meta")?.textContent);
/** 未提交的更改里某一行的某个按钮。 */
function changeButton(path: string, name: string): HTMLElement {
  const row = [...document.querySelectorAll<HTMLElement>(".idea-git-change-row")].find(element => element.querySelector(".idea-git-label")?.textContent === path);
  const button = row === undefined ? undefined : [...row.querySelectorAll("button")].find(element => element.textContent === name);
  if (button === undefined) throw new Error(`no button "${name}" in the row of ${path}`);
  return button;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("shows the commit's message, author and changed files, and the diff of a file when it is clicked", async () => {
  sizedViewport();
  const request = stubBridge();
  const { container } = render(pane(props()));
  // 子目录在前、文件在后，都按名字排。
  await waitFor(() => expect(names(), names()).toBe("packages1|platform1|package.json+1−1|package.json+2−2"));
  expect(container.querySelector(".idea-git-details-meta")?.textContent).toContain("Lei Zhuang");
  expect(container.querySelector(".idea-git-details-message")?.textContent).toContain("冲突两处");
  // 详情、差异、归属都从选中提交所属的那个单元读。
  expect(request.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ kind: "details", repositoryRoot: unit.root, oid: oidOf("main") }));
  // 还没有选文件时，目录不能因为「都没有路径」被当成选中。
  expect(screen.queryAllByRole("treeitem", { selected: true })).toEqual([]);
  // 还没有选文件，也就不为差异发请求。
  expect(diffText(container)).toBe("选中一个文件，查看差异");
  expect(request).toHaveBeenCalledTimes(1);

  fireEvent.click(rowNamed("package.json")!);
  await waitFor(() => expect(diffLines(container), diffLines(container)).toBe([
    "hunk:@@ -12,7 +12,9 @@ export function render(source: string) {",
    "context:1212  const cache = readCache();",
    "delete:13−  return cache.get(source);",
    "add:13+  const entry = cache.get(source);",
    "add:14+  if (entry === undefined) return fallback(source);",
    "add:15+  return entry;",
    "context:1416}",
  ].join("\n")));
  expect(rowNamed("package.json")?.getAttribute("aria-selected")).toBe("true");
  expect(request.mock.calls.at(-1)?.[0], JSON.stringify(request.mock.calls.map(call => call[0]))).toEqual(expect.objectContaining({ kind: "diff", oid: oidOf("main"), path: "packages/platform/package.json" }));
});

it("blames the picked file at the selected commit, and jumps to the commit that wrote a line", async () => {
  sizedViewport();
  const request = stubBridge();
  const value = props();
  const onSelectCommit = vi.fn();
  render(pane({ ...value, onSelectCommit }));
  await waitFor(() => expect(names(), names()).toContain("packages1"));
  fireEvent.click(rowNamed("package.json")!);
  await waitFor(() => expect(screen.getAllByRole("tab").map(tab => [tab.textContent, tab.getAttribute("aria-selected")])).toEqual([["差异", "true"], ["归属", "false"]]));

  fireEvent.click(screen.getByRole("tab", { name: "归属" }));
  await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(9));
  expect(request.mock.calls.at(-1)?.[0]).toEqual({ kind: "blame", requestId: expect.any(String), repositoryRoot: unit.root, oid: oidOf("main"), path: "packages/platform/package.json" });
  // 这个文件只有一次提交改过：作者、日期和提交号只写在第一行上。
  expect(blameMeta()[0]).toMatch(new RegExp(`^Lei Zhuang · .+ · ${oidOf("main").slice(0, 8)}$`, "u"));
  expect(blameMeta().slice(1)).toEqual(new Array<string | undefined>(8).fill(""));
  expect(screen.getByRole("tab", { name: "归属" }).getAttribute("aria-selected")).toBe("true");

  // 跳回日志时带着单元：提交的身份是「仓库 + 提交号」。
  fireEvent.click(screen.getByRole("button", { name: /return entry;/u }));
  expect(onSelectCommit).toHaveBeenCalledWith(pick(oidOf("main")));
  fireEvent.click(screen.getByRole("tab", { name: "差异" }));
  await waitFor(() => expect(screen.queryAllByRole("listitem")).toEqual([]));
  expect(document.querySelector(".idea-git-diff")?.textContent).toContain("const cache = readCache();");
});

it("collapses a folder, and explains diffs that have no text", async () => {
  sizedViewport();
  const request = stubBridge();
  const first = render(pane(props({ selection: pick(oidOf("fix/mermaid-theme")) })));
  await waitFor(() => expect(names(), names()).toBe("apps2|renderer2|src2|diagram1|DiagramView.tsx+18−9|styles1|tokens.css+6−4"));
  // 折叠 apps，它下面的目录和文件都不画了。
  fireEvent.click(rowNamed("apps")!);
  expect(names()).toBe("apps2");
  first.unmount();

  const zoom = props({ selection: pick(oidOf("feat/mermaid-zoom")), workspaceId: undefined });
  const second = render(pane(zoom));
  const renamedTree = "apps1|renderer1|src1|diagram1|mermaidRender.ts+14−3|packages1|mermaid-zoom1|src1|index.ts← packages/diagram-zoom/src/index.ts+6−6";
  await waitFor(() => expect(names(), names()).toBe(renamedTree));
  // 纯改名：内容没有变化。共有的目录 packages 不重复写。
  fireEvent.click(rowNamed("index.ts")!);
  await waitFor(() => expect(diffText(second.container), diffText(second.container)).toBe("diagram-zoom/src/index.ts → mermaid-zoom/src/index.ts内容没有变化，只是改名或改了权限"));
  expect(request.mock.calls.at(-1)?.[0]).toEqual(expect.objectContaining({ kind: "diff", path: "packages/mermaid-zoom/src/index.ts", oldPath: "packages/diagram-zoom/src/index.ts" }));

  // 换了提交：原来选的文件不再选中。
  second.rerender(pane({ ...zoom, selection: pick(oidOf("origin/main")) }));
  await waitFor(() => expect(names(), names()).toContain("assets1|logo-dark.png二进制"));
  expect(diffText(second.container)).toBe("选中一个文件，查看差异");
  fireEvent.click(rowNamed("logo-dark.png")!);
  await waitFor(() => expect(diffText(second.container)).toBe("logo-dark.png二进制文件，没有文本差异"));
});

it("blames a file of the uncommitted changes in the working tree, and cannot jump from an uncommitted line", async () => {
  sizedViewport();
  const request = stubBridge();
  const onSelectCommit = vi.fn();
  render(pane({ ...props({ selection: undefined }), onSelectCommit }));
  await waitFor(() => expect(screen.getAllByRole("button", { name: "归属" })).toHaveLength(3));
  expect(request).not.toHaveBeenCalled();

  fireEvent.click(changeButton("package.json", "归属"));
  await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(9));
  // 不带提交号：读的是工作区里的文件。
  expect(request.mock.calls.at(-1)?.[0]).toEqual({ kind: "blame", requestId: expect.any(String), repositoryRoot: unit.root, path: "package.json" });
  expect(blameMeta()[7]).toBe("还没提交");
  expect(screen.getByText(/return entry;/u).tagName).toBe("SPAN");

  fireEvent.click(screen.getByRole("button", { name: /const entry = cache.get/u }));
  expect(onSelectCommit).toHaveBeenCalledWith(pick(oidOf("main")));
  fireEvent.click(screen.getByRole("button", { name: "关闭归属" }));
  expect(screen.queryByRole("list")).toBeNull();
});

it("goes back to the uncommitted changes when asked", async () => {
  stubBridge();
  const onShowChanges = vi.fn();
  render(pane({ ...props(), onShowChanges }));
  fireEvent.click(await screen.findByRole("button", { name: "未提交的更改" }));
  expect(onShowChanges).toHaveBeenCalledTimes(1);
});

it("resizes the changed-files list from the handle between it and the file view", async () => {
  sizedViewport();
  stubBridge();
  const onChangesHeight = vi.fn();
  const { container } = render(pane(props({ onChangesHeight })));
  await waitFor(() => expect(names(), names()).toContain("packages1"));
  const handle = screen.getByRole("separator", { name: "调整变更文件列表的高度" });
  // 手柄夹在变更文件列表和文件视图中间：拖它改的是列表的高。
  expect(handle.previousElementSibling).toBe(container.querySelector(".idea-git-changes"));
  expect(handle.nextElementSibling).toBe(container.querySelector(".idea-git-file"));
  // 列表的高、它和文件视图各自的最小值都写在各自的样式上，手柄从这里读。
  expect(container.querySelector<HTMLElement>(".idea-git-changes")?.style.flexBasis).toBe("220px");
  expect(container.querySelector<HTMLElement>(".idea-git-changes")?.style.minHeight).toBe("72px");
  expect(container.querySelector<HTMLElement>(".idea-git-file")?.style.minHeight).toBe("96px");
  // Enter 回到默认高度。
  fireEvent.keyDown(handle, { key: "Enter" });
  expect(onChangesHeight).toHaveBeenCalledWith(220, "y");
});

it("lets the uncommitted changes move to another worktree of the repository that can be written", async () => {
  sizedViewport();
  const request = stubBridge();
  // 读模型按仓库目录给：两个 worktree 各有各的。
  const models: IdeaGitWorkTrees = { get: repositoryPath => ({ state: "ready", repository: getPreviewIdeaGitWorkTree(repositoryPath), error: undefined }), invalidate: () => undefined };
  const onTarget = vi.fn();
  const view = render(pane({ ...props({ selection: undefined, workTrees: models }), onTarget }));
  await waitFor(() => expect(screen.getAllByRole("button", { name: "归属" })).toHaveLength(3));

  // 只列能写的 worktree（adrs/008）；没选过就是单元自己的那一个。
  const target = screen.getByRole("combobox", { name: "操作目标" });
  expect(target.textContent).toContain("omp-studio");
  fireEvent.click(target);
  expect(screen.getAllByRole("option").map(option => option.textContent)).toEqual(["omp-studio", "omp-studio-ui"]);
  fireEvent.click(screen.getByRole("option", { name: "omp-studio-ui" }));
  expect(onTarget).toHaveBeenCalledWith("/preview/omp-studio-ui");
  // 换了操作目标：读模型、归属都落在选中的那个 worktree 上。
  view.rerender(pane({ ...props({ selection: undefined, workTrees: models, target: "/preview/omp-studio-ui" }), onTarget }));
  fireEvent.click(changeButton("package.json", "归属"));
  await waitFor(() => expect(request.mock.calls.at(-1)?.[0]).toEqual({ kind: "blame", requestId: expect.any(String), repositoryRoot: "/preview/omp-studio-ui", path: "package.json" }));
});

it("offers no worktree to pick when the repository has only one that can be written", async () => {
  stubBridge();
  const only = unit.worktrees[0]!;
  render(pane({ ...props({ selection: undefined }), units: [{ ...unit, worktrees: [only] }] }));
  await waitFor(() => expect(screen.getAllByRole("button", { name: "归属" })).toHaveLength(3));
  expect(screen.queryByRole("combobox")).toBeNull();
});
