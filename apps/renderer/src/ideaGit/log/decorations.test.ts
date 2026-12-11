import { expect, it } from "vitest";
import type { IdeaGitRefs } from "../../../../desktop/src/idea-git-shared";
import { getPreviewIdeaGitRefs } from "../../preview/ideaGitPreview";
import { parseDecorations } from "./decorations";

const refs: IdeaGitRefs = {
  commonDir: "C:/repo/.git",
  head: { oid: "c2", branch: "main" },
  local: [{ name: "main", oid: "c2", current: true }, { name: "feature/zoom", oid: "c1", current: false }],
  remote: [{ name: "origin/main", oid: "c2", current: false }],
  tags: [],
  remotes: ["origin"],
  shallow: false,
  fingerprint: "abc",
};

it("separates the current branch, remote branches and tags", () => {
  expect(parseDecorations("HEAD -> main, origin/main, tag: v1.0", refs)).toEqual([
    { kind: "head", name: "main" },
    { kind: "remote", name: "origin/main" },
    { kind: "tag", name: "v1.0" },
  ]);
});

it("tells a local branch with a slash in its name apart from a remote branch", () => {
  expect(parseDecorations("feature/zoom", refs)).toEqual([{ kind: "local", name: "feature/zoom" }]);
  // 引用列表里没有的分支，名字以远程名开头就算远程分支。
  expect(parseDecorations("origin/dev", refs)).toEqual([{ kind: "remote", name: "origin/dev" }]);
  // 预览仓库里 feat/mermaid-zoom 同时有本地和远程两个名字。
  expect(parseDecorations("feat/mermaid-zoom, origin/feat/mermaid-zoom", getPreviewIdeaGitRefs())).toEqual([
    { kind: "local", name: "feat/mermaid-zoom" },
    { kind: "remote", name: "origin/feat/mermaid-zoom" },
  ]);
});

it("hides the remote's HEAD pointer, reads a detached HEAD and an empty decoration", () => {
  expect(parseDecorations("HEAD -> main, origin/main, origin/HEAD", refs)).toEqual([
    { kind: "head", name: "main" },
    { kind: "remote", name: "origin/main" },
  ]);
  // 不是已知远程的 HEAD 就原样显示，它可能是一个真的分支。
  expect(parseDecorations("upstream/HEAD", refs)).toEqual([{ kind: "local", name: "upstream/HEAD" }]);
  expect(parseDecorations("HEAD", refs)).toEqual([{ kind: "head", name: "HEAD" }]);
  expect(parseDecorations("", refs)).toEqual([]);
});
