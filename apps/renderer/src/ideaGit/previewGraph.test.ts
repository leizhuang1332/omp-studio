import { expect, it } from "vitest";
import { buildGraph } from "../../../desktop/src/idea-git-graph";
import { headRefsOf } from "../../../desktop/src/idea-git-log";
import { getPreviewIdeaGitLog, getPreviewIdeaGitRefs, previewLogCommits, previewLogGraph } from "../preview/ideaGitPreview";

// 演示的提交图是从引擎抄下来的静态数据。改了演示提交或者引擎的排法，这里会失败：用引擎重算一遍，把结果抄回 ideaGitPreview.ts。
it("keeps the demo graph identical to what the engine draws for the demo commits", () => {
  const graph = buildGraph(
    previewLogCommits.map(commit => ({ id: commit.oid, parents: commit.parents, timestamp: Date.parse(commit.authoredAt) / 1000 })),
    headRefsOf(getPreviewIdeaGitRefs()),
  );
  // 引擎给出的显示顺序就是演示提交的排列顺序。
  expect(graph).toEqual({ order: previewLogCommits.map((_, index) => index), rows: previewLogGraph.rows, width: previewLogGraph.width });
});

it("filters the demo log the way the engine does, drawn as one straight line", () => {
  const subjects = (filters: Parameters<typeof getPreviewIdeaGitLog>[0]) => getPreviewIdeaGitLog(filters).commits.map(commit => commit.subject);
  // 作者不分大小写；五类都空时和不过滤一样。
  expect(subjects({ user: " upstream " })).toEqual(["release: 准备 2026.1 发布", "mermaid: 修复缩放后模糊", "mermaid: 支持点击放大"]);
  expect(getPreviewIdeaGitLog({ text: "  " })).toEqual(getPreviewIdeaGitLog());
  // 分支给出它能到达的提交；路径匹配这个路径和它下面的文件。
  expect(subjects({ branch: "feat/mermaid-zoom" })).toEqual(["mermaid: 修复缩放后模糊", "mermaid: 支持点击放大", "添加对话列表", "初始化项目骨架"]);
  expect(subjects({ branch: "v0.9.0" })).toHaveLength(4);
  expect(subjects({ path: "apps/renderer/src" })).toHaveLength(9);
  expect(subjects({ path: "package.json" })).toHaveLength(3);
  // 五类取交集；日期含两头。
  expect(subjects({ from: "2026-12-10", to: "2026-12-10", text: "导出" })).toEqual(["修复导出时丢失图片", "添加会话导出"]);
  expect(subjects({ text: "mermaid", user: "Lei" })).toEqual(["mermaid: 统一主题色", "Merge branch 'feat/mermaid-zoom'"]);
  expect(getPreviewIdeaGitLog({ text: "zzz" })).toEqual({ commits: [], rows: [], width: 1, hasMore: false });
  // 过滤后的图没有引擎来排，每行一个节点、没有连线。
  expect(getPreviewIdeaGitLog({ user: "upstream" })).toMatchObject({ width: 1, rows: [{ lane: 0, above: [], through: [], below: [] }, { lane: 0 }, { lane: 0 }] });
});
