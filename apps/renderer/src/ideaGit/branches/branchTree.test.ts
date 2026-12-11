import { expect, it } from "vitest";
import type { IdeaGitBranch } from "../../../../desktop/src/idea-git-shared";
import { unitOf } from "../testing/ideaGitUnits";
import { buildBranchTree, type BranchTreeNode } from "./branchTree";

/** 一层的轮廓：文件夹是 `名字/[…]`，远程是 `远程/[…]`，仓库节点是 `名字:[…]`，目录节点是 `名字{…}`。 */
const outline = (nodes: readonly BranchTreeNode[]): string[] => nodes.map(node => {
  switch (node.kind) {
    case "leaf": return node.label;
    case "folder": return `${node.label}/[${outline(node.children).join(", ")}]`;
    case "remote": return `${node.remote}/[${outline(node.children).join(", ")}]`;
    case "repository": return `${node.label}:[${outline(node.children).join(", ")}]`;
    case "directory": return `${node.label}{${outline(node.children).join(", ")}}`;
    default: return "?";
  }
});
const names = (nodes: readonly BranchTreeNode[]): string[] =>
  nodes.flatMap(function walk(node): string[] { return node.kind === "leaf" ? [node.name] : node.children.flatMap(walk); }).sort();
const leaves = (nodes: readonly BranchTreeNode[]): BranchTreeNode[] =>
  nodes.flatMap(function walk(node): BranchTreeNode[] { return node.kind === "leaf" ? [node] : node.children.flatMap(walk); });

it("folds slash-separated names into nested folders and keeps single-child levels", () => {
  const tree = buildBranchTree([unitOf({ key: "a", root: "C:/ws", local: ["main", "release/2026/12", "feature/search", "feature/login", "release/2026/11"] })], "none");
  expect(outline(tree.local)).toEqual(["feature/[login, search]", "main", "release/[2026/[11, 12]]"]);
  // 折叠只改显示：叶子上留着完整的名字，操作针对的是它。
  expect(names(tree.local)).toEqual(["feature/login", "feature/search", "main", "release/2026/11", "release/2026/12"]);
});

it("keeps a branch named like a folder next to that folder's children when both are in one repository", () => {
  const tree = buildBranchTree([unitOf({ key: "a", root: "C:/ws", local: ["feature", "feature/login"] })], "none");
  expect(outline(tree.local)).toEqual(["feature", "feature/[login]"]);
});

it("groups remote branches under their remote without the remote prefix", () => {
  const tree = buildBranchTree([unitOf({ key: "a", root: "C:/ws", local: ["main"], remote: ["origin/HEAD", "origin/main", "upstream/topic/one"] })], "none");
  expect(outline(tree.remote)).toEqual(["origin/[HEAD, main]", "upstream/[topic/[one]]"]);
  expect(tree.remote.map(group => (group.kind === "remote" ? names(group.children) : []))).toEqual([["origin/HEAD", "origin/main"], ["upstream/topic/one"]]);
});

it("shows the distance to upstream first and the other worktree otherwise", () => {
  const local: IdeaGitBranch[] = [
    { name: "main", oid: "c0", current: true, track: "ahead 2", worktreePath: "C:/wt/other" },
    { name: "spare", oid: "c1", current: false, worktreePath: "C:/wt/other" },
  ];
  const base = unitOf({ key: "a", root: "C:/ws", local: ["main"] });
  const tree = buildBranchTree([{ ...base, refs: { ...base.refs, local } }], "none");
  expect(tree.local.map(node => node.kind === "leaf" && node.detail)).toEqual(["ahead 2", "other"]);
});

it("keeps each local branch's upstream on its node, so Push can go to that remote", () => {
  const a = unitOf({ key: "a", root: "C:/ws/a", local: ["main"], upstreams: { main: "upstream/main" } });
  const b = unitOf({ key: "b", root: "C:/ws/b", local: ["main", "feat"], upstreams: { feat: "origin/feat" } });
  const tree = buildBranchTree([a, b], "none");
  const main = tree.local.find(node => node.kind === "leaf" && node.name === "main");
  const feat = tree.local.find(node => node.kind === "leaf" && node.name === "feat");
  // 同名的 main 合成一个节点，带着它在两个仓库里各自的上游（b 的没有）。
  expect(main?.kind === "leaf" && main.repositories).toEqual([{ unit: "a", oid: "a:main", current: true, upstream: "upstream/main" }, { unit: "b", oid: "b:main", current: true }]);
  expect(feat?.kind === "leaf" && feat.repositories).toEqual([{ unit: "b", oid: "b:feat", current: false, upstream: "origin/feat" }]);
});

it("merges same-named refs across repositories, keeping where each of them lives", () => {
  const a = unitOf({ key: "a", root: "C:/ws/a", local: ["main", "dev"], tags: ["v1"] });
  const b = unitOf({ key: "b", root: "C:/ws/b", local: ["main", "topic"], tags: ["v1", "v2"] });
  const tree = buildBranchTree([a, b], "none");
  expect(outline(tree.local)).toEqual(["dev", "main", "topic"]);
  expect(outline(tree.tags)).toEqual(["v1", "v2"]);
  expect(tree.local[1]).toMatchObject({
    kind: "leaf", name: "main", current: true,
    // 同名分支在两个仓库里指向不同的提交；两个仓库里它都是当前分支。
    repositories: [{ unit: "a", oid: "a:main", current: true }, { unit: "b", oid: "b:main", current: true }],
  });
  expect(tree.local[0]).toMatchObject({ kind: "leaf", name: "dev", current: false, repositories: [{ unit: "a", oid: "a:dev", current: false }] });
});

it("falls back to one node per repository on a level where a branch and a folder clash across repositories", () => {
  const a = unitOf({ key: "a", root: "C:/ws/a", local: ["release", "dev"] });
  const b = unitOf({ key: "b", root: "C:/ws/b", local: ["release/1.0"] });
  const tree = buildBranchTree([a, b], "none");
  // 两边都不丢：这一层上 a 有分支 release、b 有文件夹 release，整层退回按仓库分组，没撞名的 dev 也跟着归到 a 的节点里。
  expect(outline(tree.local)).toEqual(["a:[dev, release]", "b:[release/[1.0]]"]);
  expect(tree.local[0]).toMatchObject({ kind: "repository", unit: "a" });
  expect(names(tree.local)).toEqual(["dev", "release", "release/1.0"]);
});

it("gives each repository its own node when grouped by repository, and only where it has refs of that kind", () => {
  const a = unitOf({ key: "a", root: "C:/ws/a", local: ["main", "dev"], remote: ["origin/main"], tags: ["v1"] });
  const b = unitOf({ key: "b", root: "C:/ws/b", local: ["main", "feature/x"], tags: [] });
  const tree = buildBranchTree([a, b], "repository");
  expect(outline(tree.local)).toEqual(["a:[dev, main]", "b:[feature/[x], main]"]);
  expect(outline(tree.remote)).toEqual(["a:[origin/[main]]"]);
  expect(outline(tree.tags)).toEqual(["a:[v1]"]);
  expect(leaves(tree.local).map(node => node.kind === "leaf" && node.repositories)).toEqual([[{ unit: "a", oid: "a:dev", current: false }], [{ unit: "a", oid: "a:main", current: true }], [{ unit: "b", oid: "b:feature/x", current: false }], [{ unit: "b", oid: "b:main", current: true }]]);
});

it("nests repository nodes under their folders when grouped by directory", () => {
  const a = unitOf({ key: "a", root: "C:/ws/libs/a", path: "libs/a", label: "alpha", local: ["main"] });
  const b = unitOf({ key: "b", root: "C:/ws", path: ".", local: ["main", "dev"] });
  const c = unitOf({ key: "c", root: "C:/ws/libs/c", path: "libs/c", local: ["topic"] });
  const tree = buildBranchTree([a, b, c], "directory");
  // 路径有几段就有几层目录节点，最底下是仓库节点；根目录自己的仓库直接在最上面。仓库节点用的是单元的 label。
  expect(outline(tree.local)).toEqual(["libs{a{alpha:[main]}, c{c:[topic]}}", "ws:[dev, main]"]);
  expect(tree.local[0]).toMatchObject({ kind: "directory", label: "libs" });
});
