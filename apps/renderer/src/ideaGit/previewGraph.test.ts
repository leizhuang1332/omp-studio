import { expect, it } from "vitest";
import { buildGraph } from "../../../desktop/src/idea-git-graph";
import { headRefsOf } from "../../../desktop/src/idea-git-log";
import type { IdeaGitFilters, IdeaGitLogView, IdeaGitLogWindow } from "../../../desktop/src/idea-git-shared";
import { getPreviewIdeaGitLog, getPreviewIdeaGitRepositories, getPreviewIdeaGitRefs, previewHistoryOf, previewLogCommits, previewLogGraph, previewMergedGraph } from "../preview/ideaGitPreview";

const { units } = getPreviewIdeaGitRepositories();
const refs = units.map(unit => ({ key: unit.key, root: unit.root, commonDir: unit.commonDir }));
const [root, vendor, devkit] = units.map(unit => unit.key) as [string, string, string];
const input = (commit: { readonly oid: string; readonly parents: readonly string[]; readonly authoredAt: string }) =>
  ({ id: commit.oid, parents: commit.parents, timestamp: Date.parse(commit.authoredAt) / 1000 });
const window = (unit: string | undefined, offset = 0): IdeaGitLogWindow => ({ unit, offset, count: 1000 });
const pageOf = (view: IdeaGitLogView, unit: string | undefined, filters?: IdeaGitFilters) => getPreviewIdeaGitLog(view, refs, [window(unit)], filters).sections[0]?.page;
const subjects = (filters?: IdeaGitFilters): string[] => pageOf("merged", undefined, filters)?.commits.map(commit => commit.subject) ?? [];

// 演示的提交图是从引擎抄下来的静态数据。改了演示提交或者引擎的排法，这里会失败：用引擎重算一遍，把结果抄回 ideaGitPreview.ts。
it("keeps each demo repository's graph identical to what the engine draws for its commits", () => {
  // 根仓库：引擎给出的显示顺序就是演示提交的排列顺序。
  expect(buildGraph(previewLogCommits.map(input), headRefsOf(getPreviewIdeaGitRefs()))).toEqual({ order: previewLogCommits.map((_, index) => index), rows: previewLogGraph.rows, width: previewLogGraph.width });
  // 另外两个仓库在分段视图里各用自己的泳道。
  for (const unit of units.slice(1)) {
    const history = previewHistoryOf(unit.key);
    const graph = buildGraph(history.map(input), headRefsOf(unit.refs));
    const page = pageOf("sections", unit.key);
    expect(graph.order, unit.label).toEqual(history.map((_, index) => index));
    expect(page?.rows, unit.label).toEqual(graph.rows);
    expect(page?.width, unit.label).toBe(graph.width);
  }
});

it("interleaves the demo repositories by author time, with the graph the engine draws for all of them together", () => {
  // 合并视图：各单元的历史按单元拼接，交给引擎排一次（和 idea-git-log-view.ts 的做法一样）。
  const history = units.flatMap(unit => previewHistoryOf(unit.key));
  const graph = buildGraph(history.map(input), units.flatMap(unit => headRefsOf(unit.refs)));
  const page = pageOf("merged", undefined);
  // 显示顺序：按作者时间从新到旧，同一秒保持单元顺序。
  const newestFirst = [...history].sort((left, right) => Date.parse(right.authoredAt) - Date.parse(left.authoredAt));
  expect(page?.commits.map(commit => commit.oid)).toEqual(newestFirst.map(commit => commit.oid));
  expect(graph.order.map(node => history[node]?.oid)).toEqual(page?.commits.map(commit => commit.oid));
  expect(page?.rows).toEqual(previewMergedGraph.rows);
  expect(page?.rows).toEqual(graph.rows);
  expect(page?.width).toBe(graph.width);
  // 每个提交说自己是第几个仓库，下标就是请求里单元的顺序。
  expect(getPreviewIdeaGitLog("merged", refs, [window(undefined)]).repositories.map(repository => repository.label)).toEqual(["omp-studio", "oh-my-pi", "devkit"]);
  expect(page?.commits.find(commit => commit.subject === "初始化项目骨架")?.repository).toBe(0);
  expect(page?.commits.find(commit => commit.subject === "导入上游 pi-web 基线")?.repository).toBe(1);
  expect(page?.commits.find(commit => commit.subject === "添加 devkit")?.repository).toBe(2);
});

it("answers each window with its own page, the way the engine does", () => {
  const result = getPreviewIdeaGitLog("sections", refs, [window(root, 0), { unit: devkit, offset: 1, count: 5 }]);
  expect(result.sections.map(section => [section.unit, section.page.offset, section.page.commits.length, section.page.hasMore])).toEqual([[root, 0, 11, false], [devkit, 1, 2, false]]);
  expect(result.sections[0]?.page.rows).toEqual(previewLogGraph.rows.slice(0, 11));
  expect(result.sections[1]?.page.commits.map(commit => commit.repository)).toEqual([2, 2]);
  expect(result.stale).toEqual([]);
  // 只参加一部分单元时，下标跟着请求走。
  expect(getPreviewIdeaGitLog("merged", [refs[2]!, refs[0]!], [window(undefined)]).sections[0]?.page.commits.map(commit => commit.repository).slice(0, 3)).toEqual([1, 0, 0]);
});

it("filters the demo log the way the engine does, drawn as one straight line", () => {
  // 作者不分大小写；五类都空时和不过滤一样。
  expect(subjects({ user: " upstream " })).toEqual([
    "Merge branch 'feat/mcp-resources'", "release: 准备 2026.1 发布", "修复窄终端下的换行", "会话导出带上工具调用", "mermaid: 修复缩放后模糊", "mermaid: 支持点击放大", "导入上游 pi-web 基线",
  ]);
  expect(subjects({ text: "  " })).toEqual(subjects());
  // 分支给出它能到达的提交，按名字在每个单元里各自求值：main 三个仓库都有，v0.9.0 只有根仓库有。
  expect(subjects({ branch: "feat/mermaid-zoom" })).toEqual(["mermaid: 修复缩放后模糊", "mermaid: 支持点击放大", "添加对话列表", "初始化项目骨架"]);
  expect(subjects({ branch: "v0.9.0" })).toHaveLength(4);
  expect(subjects({ branch: "main" })).toHaveLength(9 + 5 + 3);
  // 路径相对工作区：落进嵌套仓库的路径，在那个仓库里按它自己的相对路径去查。
  expect(subjects({ path: "apps/renderer/src" })).toHaveLength(9);
  expect(subjects({ path: "package.json" })).toHaveLength(3);
  expect(subjects({ path: "tools/devkit/src" })).toEqual(["devkit: 生成补丁清单", "devkit: 校验接缝白名单"]);
  expect(subjects({ path: "tools/devkit" })).toEqual(["devkit: 生成补丁清单", "devkit: 校验接缝白名单", "添加 devkit"]);
  // 五类取交集；日期含两头。
  expect(subjects({ from: "2026-12-10", to: "2026-12-10", text: "导出" })).toEqual(["会话导出带上工具调用", "修复导出时丢失图片", "添加会话导出"]);
  expect(subjects({ text: "mermaid", user: "Lei" })).toEqual(["mermaid: 统一主题色", "Merge branch 'feat/mermaid-zoom'"]);
  // 什么都没剩：空的一页，形状和真的应答一样。
  expect(getPreviewIdeaGitLog("merged", refs, [window(undefined)], { text: "zzz" })).toEqual({ repositories: expect.any(Array), sections: [{ unit: undefined, page: { offset: 0, commits: [], rows: [], width: 0, hasMore: false } }], stale: [] });
  // 过滤后的图没有引擎来排，每行一个节点、没有连线。
  const filtered = pageOf("merged", undefined, { user: "upstream" });
  expect(filtered?.width).toBe(1);
  expect(filtered?.rows.every(row => row.lane === 0 && row.above.length === 0 && row.through.length === 0 && row.below.length === 0)).toBe(true);
});
