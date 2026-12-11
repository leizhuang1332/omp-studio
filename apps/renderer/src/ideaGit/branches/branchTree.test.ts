import { expect, it } from "vitest";
import type { IdeaGitRefs } from "../../../../desktop/src/idea-git-shared";
import { buildBranchTree, type BranchTreeNode } from "./branchTree";

function refs(local: string[], remote: string[] = [], tags: string[] = []): IdeaGitRefs {
  return {
    commonDir: "/repo/.git",
    head: { oid: "c3", branch: "main" },
    local: local.map((name, index) => ({ name, oid: `c${index}`, current: name === "main" })),
    remote: remote.map((name, index) => ({ name, oid: `r${index}`, current: false })),
    tags: tags.map((name, index) => ({ name, oid: `t${index}`, annotated: false })),
    remotes: [...new Set(remote.map(name => name.split("/")[0] ?? ""))],
    shallow: false,
    fingerprint: "test",
  };
}

const labels = (nodes: readonly BranchTreeNode[]): string[] =>
  nodes.map(node => (node.kind === "folder" ? `${node.label}/[${labels(node.children).join(", ")}]` : node.label));
const names = (nodes: readonly BranchTreeNode[]): string[] =>
  nodes.flatMap(node => (node.kind === "folder" ? names(node.children) : [node.name])).sort();

it("folds slash-separated names into nested folders and keeps single-child levels", () => {
  const tree = buildBranchTree(refs(["main", "release/2026/12", "feature/search", "feature/login", "release/2026/11"]));
  expect(labels(tree.local)).toEqual(["feature/[login, search]", "main", "release/[2026/[11, 12]]"]);
  // 折叠只改显示：叶子上留着完整的名字，操作针对的是它。
  expect(names(tree.local)).toEqual(["feature/login", "feature/search", "main", "release/2026/11", "release/2026/12"]);
});

it("keeps a branch named like a folder next to that folder's children", () => {
  expect(labels(buildBranchTree(refs(["feature", "feature/login"])).local)).toEqual(["feature", "feature/[login]"]);
});

it("groups remote branches under their remote without the remote prefix", () => {
  const tree = buildBranchTree(refs(["main"], ["origin/HEAD", "origin/main", "upstream/topic/one"]));
  expect(tree.remotes.map(group => [group.remote, labels(group.children)])).toEqual([["origin", ["HEAD", "main"]], ["upstream", ["topic/[one]"]]]);
  expect(tree.remotes.map(group => names(group.children))).toEqual([["origin/HEAD", "origin/main"], ["upstream/topic/one"]]);
});

it("shows the distance to upstream first and the other worktree otherwise", () => {
  const base = refs(["main"]);
  const tree = buildBranchTree({
    ...base,
    local: [
      { name: "main", oid: "c0", current: true, track: "ahead 2", worktreePath: "C:/wt/other" },
      { name: "spare", oid: "c1", current: false, worktreePath: "C:/wt/other" },
    ],
  });
  expect(tree.local.map(node => node.kind === "leaf" && node.detail)).toEqual(["ahead 2", "other"]);
});
