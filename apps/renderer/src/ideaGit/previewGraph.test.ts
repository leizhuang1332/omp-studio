import { expect, it } from "vitest";
import { buildGraph } from "../../../desktop/src/idea-git-graph";
import { headRefsOf } from "../../../desktop/src/idea-git-log";
import type { IdeaGitFilters, IdeaGitLogWindow } from "../../../desktop/src/idea-git-shared";
import { getPreviewIdeaGitLog, getPreviewIdeaGitRepositories, getPreviewIdeaGitRefs, previewHistoryOf, previewLogCommits, previewLogGraph, previewMergedGraph } from "../preview/ideaGitPreview";

const { units } = getPreviewIdeaGitRepositories();
const refs = units.map(unit => ({ key: unit.key, root: unit.root, commonDir: unit.commonDir }));
const input = (commit: { readonly oid: string; readonly parents: readonly string[]; readonly authoredAt: string }) =>
  ({ id: commit.oid, parents: commit.parents, timestamp: Date.parse(commit.authoredAt) / 1000 });
const window = (offset = 0): IdeaGitLogWindow => ({ offset, count: 1000 });
const pageOf = (filters?: IdeaGitFilters) => getPreviewIdeaGitLog(refs, window(), filters).page;
const subjects = (filters?: IdeaGitFilters): string[] => pageOf(filters)?.commits.map(commit => commit.subject) ?? [];

// 演示的提交图是从引擎抄下来的静态数据。改了演示提交或者引擎的排法，这里会失败：用引擎重算一遍，把结果抄回 ideaGitPreview.ts。
it("keeps the demo graph identical to what the engine draws for the demo commits", () => {
  // 根仓库自己的提交图：引擎给出的显示顺序就是演示提交的排列顺序。
  expect(buildGraph(previewLogCommits.map(input), headRefsOf(getPreviewIdeaGitRefs()))).toEqual({ order: previewLogCommits.map((_, index) => index), rows: previewLogGraph.rows, width: previewLogGraph.width });
  // 三个单元一起：各单元的历史按单元拼接，交给引擎排一次（和 idea-git-log-view.ts 的做法一样）。
  const history = units.flatMap(unit => previewHistoryOf(unit.key));
  const graph = buildGraph(history.map(input), units.flatMap(unit => headRefsOf(unit.refs)));
  const page = pageOf();
  // 显示顺序：按作者时间从新到旧，同一秒保持单元顺序。
  const newestFirst = [...history].sort((left, right) => Date.parse(right.authoredAt) - Date.parse(left.authoredAt));
  expect(page.commits.map(commit => commit.oid)).toEqual(newestFirst.map(commit => commit.oid));
  expect(graph.order.map(node => history[node]?.oid)).toEqual(page.commits.map(commit => commit.oid));
  expect(page.rows).toEqual(previewMergedGraph.rows);
  expect(page.rows).toEqual(graph.rows);
  expect(page.width).toBe(graph.width);
  // 每个提交说自己是第几个仓库，下标就是请求里单元的顺序。
  expect(getPreviewIdeaGitLog(refs, window()).repositories.map(repository => repository.label)).toEqual(["omp-studio", "oh-my-pi", "devkit"]);
  expect(page.commits.find(commit => commit.subject === "初始化项目骨架")?.repository).toBe(0);
  expect(page.commits.find(commit => commit.subject === "导入上游 pi-web 基线")?.repository).toBe(1);
  expect(page.commits.find(commit => commit.subject === "添加 devkit")?.repository).toBe(2);
});

it("answers a window with the rows it asks for, the way the engine does", () => {
  const result = getPreviewIdeaGitLog(refs, { offset: 5, count: 6 });
  expect([result.page.offset, result.page.commits.length, result.page.hasMore]).toEqual([5, 6, true]);
  expect(result.page.rows).toEqual(previewMergedGraph.rows.slice(5, 11));
  expect(result.stale).toEqual([]);
  // 只参加一部分单元时没有写好的图，画成一条直线；下标跟着请求走。
  const some = getPreviewIdeaGitLog([refs[2]!, refs[0]!], window());
  expect(some.page.commits.map(commit => commit.repository).slice(0, 3)).toEqual([1, 0, 0]);
  expect(some.page.rows.every(row => row.through.length === 0)).toBe(true);
});

it("filters the demo log the way the engine does, drawn as one straight line", () => {
  // 作者不分大小写；四类都空时和不过滤一样。
  expect(subjects({ user: " upstream " })).toEqual([
    "Merge branch 'feat/mcp-resources'", "release: 准备 2026.1 发布", "修复窄终端下的换行", "会话导出带上工具调用", "mermaid: 修复缩放后模糊", "mermaid: 支持点击放大", "导入上游 pi-web 基线",
  ]);
  expect(subjects({ text: "  " })).toEqual(subjects());
  // 分支给出它能到达的提交，按名字在每个单元里各自求值：main 三个仓库都有，v0.9.0 只有根仓库有。
  expect(subjects({ branch: "feat/mermaid-zoom" })).toEqual(["mermaid: 修复缩放后模糊", "mermaid: 支持点击放大", "添加对话列表", "初始化项目骨架"]);
  expect(subjects({ branch: "v0.9.0" })).toHaveLength(4);
  expect(subjects({ branch: "main" })).toHaveLength(9 + 5 + 3);
  // 四类取交集；日期含两头。
  expect(subjects({ from: "2026-12-10", to: "2026-12-10", text: "导出" })).toEqual(["会话导出带上工具调用", "修复导出时丢失图片", "添加会话导出"]);
  expect(subjects({ text: "mermaid", user: "Lei" })).toEqual(["mermaid: 统一主题色", "Merge branch 'feat/mermaid-zoom'"]);
  // 什么都没剩：空的一页，形状和真的应答一样。
  expect(getPreviewIdeaGitLog(refs, window(), { text: "zzz" })).toEqual({ repositories: expect.any(Array), page: { offset: 0, commits: [], rows: [], width: 0, hasMore: false }, stale: [] });
  // 过滤后的图没有引擎来排，每行一个节点、没有连线。
  const filtered = pageOf({ user: "upstream" });
  expect(filtered?.width).toBe(1);
  expect(filtered?.rows.every(row => row.lane === 0 && row.above.length === 0 && row.through.length === 0 && row.below.length === 0)).toBe(true);
});
