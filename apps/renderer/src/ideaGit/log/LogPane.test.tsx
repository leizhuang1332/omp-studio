/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { IdeaGitGraphRow, IdeaGitLogPage, IdeaGitLogSection, IdeaGitRepositoryUnit, IdeaGitUnitRef } from "../../../../desktop/src/idea-git-shared";
import { getPreviewIdeaGitLog, getPreviewIdeaGitRefs, getPreviewIdeaGitRepositories } from "../../preview/ideaGitPreview";
import { LogPane, type LogPaneProps } from "./LogPane";

const [root, vendor, devkit] = getPreviewIdeaGitRepositories().units as readonly [IdeaGitRepositoryUnit, IdeaGitRepositoryUnit, IdeaGitRepositoryUnit];
const ref = (unit: IdeaGitRepositoryUnit): IdeaGitUnitRef => ({ key: unit.key, root: unit.root, commonDir: unit.commonDir });
const refs = getPreviewIdeaGitRefs();
// 显示顺序：fix/mermaid-theme、main（HEAD）、release/2026.1、origin/main……
const oidNamed = (name: string) => refs.local.concat(refs.remote).find(branch => branch.name === name)?.oid;
const fix = oidNamed("fix/mermaid-theme");
const main = oidNamed("main");
const release = oidNamed("release/2026.1");
const originMain = oidNamed("origin/main");
const pick = (unit: IdeaGitRepositoryUnit, oid: string | undefined) => ({ unit: unit.key, oid: oid ?? "" });
const firstWindow = [{ unit: undefined, offset: 0, count: 200 }] as const;
const everySection = getPreviewIdeaGitLog("sections", [root, vendor, devkit].map(ref), [root, vendor, devkit].map(unit => ({ unit: unit.key, offset: 0, count: 200 }))).sections;

/**
 * jsdom 里元素没有尺寸。虚拟列表从 offsetWidth / offsetHeight 读滚动区的大小，再靠 ResizeObserver 跟着变；
 * 这里给它一个 1200×400 的可视区并补上 ResizeObserver，行才会排出来。
 */
function sizedViewport() {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(400);
}

/** 只看根仓库的合并时间线：只有提交行，没有标题行。 */
function renderPane(overrides: Partial<LogPaneProps> = {}) {
  const onSelect = vi.fn();
  const onToggle = vi.fn();
  const onTarget = vi.fn();
  const props: LogPaneProps = {
    view: "merged",
    grouping: "repository",
    units: [root],
    sections: getPreviewIdeaGitLog("merged", [ref(root)], [...firstWindow]).sections,
    collapsed: new Set(),
    onToggle,
    loadingMore: new Set(),
    stalled: new Set(),
    loadMore: () => undefined,
    selected: undefined,
    onSelect,
    targets: new Map(),
    onTarget,
    ...overrides,
  };
  const view = render(<LogPane {...props} />);
  const rows = async () => (await screen.findAllByRole("treeitem")) as HTMLElement[];
  return { ...view, rows, onSelect, onToggle, onTarget };
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("lists the commits in display order with their refs and author", async () => {
  sizedViewport();
  const { rows } = renderPane();
  const [first, second, , onOriginMain] = await rows();
  expect(await rows()).toHaveLength(11);
  expect(first?.getAttribute("role")).toBe("treeitem");
  expect(first?.textContent).toContain("mermaid: 统一主题色");
  expect(first?.textContent).toContain("fix/mermaid-theme");
  expect(first?.textContent).toContain("Lei Zhuang");
  // 日期的短写法跟着今天变，由 commitDate.test.ts 检查；这里只看悬停提示里的完整时间。
  expect(first?.querySelector(".idea-git-date")?.getAttribute("title")).toContain("2026");
  expect(second?.textContent).toContain("跟踪上游 pi-web 更新到 omp-web");
  expect(onOriginMain?.textContent).toContain("origin/main");
  expect(onOriginMain?.textContent).toContain("v0.9.0");
  // HEAD -> main 只写出 main，按当前分支标出来。
  expect(second?.querySelector(".idea-git-ref")?.getAttribute("data-kind")).toBe("head");
  expect(second?.textContent).not.toContain("HEAD");
  expect(onOriginMain?.querySelector('.idea-git-ref[data-kind="tag"]')?.textContent).toBe("v0.9.0");
  // 只有一个单元参加：没有仓库列。
  expect(first?.querySelector(".idea-git-repository")).toBeNull();
});

it("names the repository on every row of a merged timeline that mixes several of them", async () => {
  sizedViewport();
  const { rows } = renderPane({ units: [root, vendor, devkit], sections: getPreviewIdeaGitLog("merged", [root, vendor, devkit].map(ref), [...firstWindow]).sections });
  const listed = await rows();
  expect(listed).toHaveLength(19);
  expect(listed.every(row => row.querySelector(".idea-git-repository") !== null)).toBe(true);
  // 第一个提交是根仓库的，写 omp-studio；三个仓库的提交都在，各标各的。
  expect(listed[0]?.querySelector(".idea-git-repository")?.textContent).toBe("omp-studio");
  expect(new Set(listed.map(row => row.querySelector(".idea-git-repository")?.textContent))).toEqual(new Set(["omp-studio", "oh-my-pi", "devkit"]));
});

it("draws the current commit hollow and marks the selected row", async () => {
  sizedViewport();
  const { rows } = renderPane({ selected: pick(root, release) });
  const [, current, selected] = await rows();
  expect(current?.querySelector(".idea-git-node-current")).not.toBeNull();
  expect(selected?.querySelector(".idea-git-node-current")).toBeNull();
  expect(selected?.getAttribute("aria-selected")).toBe("true");
  expect(current?.getAttribute("aria-selected")).toBe("false");
  expect(screen.getByRole("tree").getAttribute("aria-activedescendant")).toBe(selected?.id);
});

it("selects a row on click and moves the selection with the arrow keys", async () => {
  sizedViewport();
  const { rows, onSelect } = renderPane({ selected: pick(root, main) });
  fireEvent.click((await rows())[3]!);
  expect(onSelect).toHaveBeenLastCalledWith(pick(root, originMain));

  const list = screen.getByRole("tree");
  fireEvent.keyDown(list, { key: "ArrowDown" });
  expect(onSelect).toHaveBeenLastCalledWith(pick(root, release));
  fireEvent.keyDown(list, { key: "ArrowUp" });
  expect(onSelect).toHaveBeenLastCalledWith(pick(root, fix));
  // 到顶之后不再往上走。
  fireEvent.keyDown(list, { key: "ArrowUp" });
  expect(onSelect).toHaveBeenLastCalledWith(pick(root, fix));
});

it("gives every repository a header row in the sectioned view, and folds its commits away", async () => {
  sizedViewport();
  const { rows, onSelect, onToggle, onTarget } = renderPane({ view: "sections", units: [root, vendor, devkit], sections: everySection });
  const listed = await rows();
  expect(listed).toHaveLength(22);
  const headers = listed.filter(row => row.dataset.kind === "repository");
  expect(headers.map(header => header.querySelector(".idea-git-label")?.textContent)).toEqual(["omp-studio", "oh-my-pi", "devkit"]);
  expect(headers.map(header => header.getAttribute("aria-expanded")).every(value => value === "true")).toBe(true);
  // 标题行写着这个仓库当前的分支；选中的提交属于哪个仓库按「仓库 + 提交号」认。
  expect(headers[0]?.textContent).toContain("main");
  // 提交行认的是「仓库 + 提交号」：点 oh-my-pi 那一段的第一个提交。
  fireEvent.click(listed[13]!);
  expect(onSelect).toHaveBeenLastCalledWith(pick(vendor, vendor.refs.head.oid));
  // 根仓库有两个 worktree：标题行上能切换操作目标，切换、检出、暂存都落在选中的那个上面。
  const target = within(headers[0]!).getByRole("combobox", { name: "操作目标" });
  expect(target.textContent).toContain("omp-studio");
  fireEvent.click(target);
  fireEvent.click(screen.getByRole("option", { name: "omp-studio-ui" }));
  expect(onTarget).toHaveBeenLastCalledWith(root.key, "/preview/omp-studio-ui");
  // 只有一个 worktree 的仓库没有这个选择。
  expect(within(headers[1]!).queryByRole("combobox")).toBeNull();
  // 点标题行折叠它。
  fireEvent.click(headers[1]!);
  expect(onToggle).toHaveBeenLastCalledWith(vendor.key);
  // 点标题行上的箭头也折叠它。
  fireEvent.click(within(screen.getAllByRole("treeitem")[0]!).getByRole("button", { name: "折叠" }));
  expect(onToggle).toHaveBeenLastCalledWith(root.key);
});

it("folds a repository's commits and the folder rows under it when a group is collapsed", async () => {
  sizedViewport();
  const { rows, unmount } = renderPane({ view: "sections", grouping: "directory", units: [root, vendor, devkit], sections: everySection, collapsed: new Set(["omp-patch"]) });
  const listed = await rows();
  // 根目录自己没有目录标题行；vendor 上的 omp-patch 折叠了，它下面的 vendor、oh-my-pi 两个标题行和提交都不画。
  expect(listed.filter(row => row.dataset.kind !== undefined).map(row => `${row.dataset.kind}:${row.querySelector(".idea-git-label")?.textContent}`)).toEqual([
    "repository:omp-studio", "directory:omp-patch", "directory:tools", "repository:devkit",
  ]);
  expect(listed).toHaveLength(11 + 4 + 3);
  expect(listed.find(row => row.getAttribute("aria-expanded") === "false")?.querySelector(".idea-git-label")?.textContent).toBe("omp-patch");
  unmount();

  const open = renderPane({ view: "sections", grouping: "directory", units: [root, vendor, devkit], sections: everySection });
  expect((await open.rows()).filter(row => row.dataset.kind !== undefined).map(row => `${row.dataset.kind}:${row.querySelector(".idea-git-label")?.textContent}`)).toEqual([
    "repository:omp-studio", "directory:omp-patch", "directory:vendor", "repository:oh-my-pi", "directory:tools", "repository:devkit",
  ]);
});

it("shows an empty message without commits and a retry after a failed batch", async () => {
  const empty = renderPane({ sections: [{ unit: undefined, page: { offset: 0, commits: [], rows: [], width: 0, hasMore: false } }] });
  expect(screen.getByRole("status").textContent).toBe("还没有提交");
  empty.unmount();

  sizedViewport();
  const loadMore = vi.fn();
  renderPane({ stalled: new Set([undefined]), loadMore });
  await screen.findAllByRole("treeitem");
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(loadMore).toHaveBeenCalledTimes(1);
  expect(loadMore).toHaveBeenLastCalledWith(undefined);
});

it("asks for earlier commits once the last rows come into view, and not before", async () => {
  const paged = (count: number): IdeaGitLogPage => {
    const commits = Array.from({ length: count }, (_, index) => ({ repository: 0, oid: `c${index}`, parents: [], subject: `commit ${index}`, author: "", authoredAt: "", decorations: "" }));
    return { offset: 0, commits, rows: commits.map(() => ({ lane: 0, color: 0, above: [], through: [], below: [] })), width: 1, hasMore: true };
  };
  sizedViewport();
  // 400px 的可视区加上预取只排到第 25 行前后，300 行的日志离底部还远。
  const farFromEnd = vi.fn();
  const long = renderPane({ sections: [{ unit: undefined, page: paged(300) }], loadMore: farFromEnd });
  await screen.findAllByRole("treeitem");
  expect(farFromEnd).not.toHaveBeenCalled();
  long.unmount();
  // 只剩 30 行时，排出来的行已经到底部附近。
  const nearEnd = vi.fn();
  renderPane({ sections: [{ unit: undefined, page: paged(30) }], loadMore: nearEnd });
  await screen.findAllByRole("treeitem");
  expect(nearEnd).toHaveBeenCalledTimes(1);
  expect(nearEnd).toHaveBeenLastCalledWith(undefined);
});

it("does not page a section that is folded away, and offers only the worktrees that can be written", async () => {
  const paged = (unit: string, count: number): IdeaGitLogSection => {
    const commits = Array.from({ length: count }, (_, index) => ({ repository: 0, oid: `c${index}`, parents: [], subject: `commit ${index}`, author: "", authoredAt: "", decorations: "" }));
    return { unit, page: { offset: 0, commits, rows: commits.map(() => ({ lane: 0, color: 0, above: [], through: [], below: [] })), width: 1, hasMore: true } };
  };
  sizedViewport();
  // 根仓库登记的另一个主工作树在工作区外面：读得到提交，写不了。
  const [inside, linked] = root.worktrees as readonly [IdeaGitRepositoryUnit["worktrees"][number], IdeaGitRepositoryUnit["worktrees"][number]];
  const outside = { root: "/elsewhere/omp-studio", gitDir: "/elsewhere/omp-studio/.git", main: true, workspaceRoot: false, writable: false };
  const loadMore = vi.fn();
  const { rows } = renderPane({
    view: "sections",
    units: [{ ...root, worktrees: [inside, linked, outside] }, vendor, devkit],
    sections: [{ unit: root.key, page: { ...paged(root.key, 1).page, hasMore: false } }, paged(vendor.key, 30), paged(devkit.key, 30)],
    collapsed: new Set([devkit.key]),
    loadMore,
  });
  await screen.findAllByRole("treeitem");
  // 最后一段折叠着：不翻它，翻的是它前面还展开着的那一段。
  expect(loadMore).toHaveBeenCalledTimes(1);
  expect(loadMore).toHaveBeenLastCalledWith(vendor.key);
  // 操作目标只列能写的两个。
  const listed = await rows();
  fireEvent.click(within(listed[0]!).getByRole("combobox", { name: "操作目标" }));
  expect(screen.getAllByRole("option").map(option => option.textContent)).toEqual(["omp-studio", "omp-studio-ui"]);
});

it("keeps the text in view when a row has more lanes than the pane can show, and still draws its node", async () => {
  sizedViewport();
  const page = getPreviewIdeaGitLog("merged", [ref(root)], [...firstWindow]).sections[0]!.page;
  // 第一行连着 150 条泳道：大仓库按关键字过滤以后，一个提交连出上百条线就是这个样子。
  const wide: IdeaGitGraphRow = { lane: 150, color: 0, above: [], through: Array.from({ length: 150 }, (_, at) => ({ edge: at, from: at, at, to: at, color: 0 })), below: [] };
  const { container } = renderPane({ sections: [{ unit: undefined, page: { ...page, commits: [page.commits[0]!, ...page.commits], rows: [wide, ...page.rows], width: 151, hasMore: false } }] });
  const [first] = (await screen.findAllByRole("treeitem")) as HTMLElement[];
  // 日志一栏宽 1200（上面补的可视区）：右边四栏留够以后是 43 条泳道，提交号、说明、作者、日期都还在面板里。
  expect((container.querySelector(".idea-git-log") as HTMLElement).style.getPropertyValue("--idea-git-lanes")).toBe("43");
  const graph = first!.querySelector("svg")!;
  expect(graph.getAttribute("width")).toBe(String(43 * 20));
  // 泳道画不下的那个提交，节点落在最右边一条泳道上，不会整个看不见。
  expect(graph.querySelector("circle")!.getAttribute("cx")).toBe(String(42 * 20 + 10));
});
