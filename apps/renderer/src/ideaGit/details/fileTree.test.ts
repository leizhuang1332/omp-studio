import { expect, it } from "vitest";
import type { IdeaGitChange } from "../../../../desktop/src/idea-git-shared";
import { changeRows } from "./fileTree";

const change = (path: string): IdeaGitChange => ({ path, status: "modified" });

it("groups changed files under their folders, folders first and everything by name", () => {
  const rows = changeRows([change("b.txt"), change("src/z.ts"), change("src/a.ts"), change("src/lib/x.ts"), change("a.txt")], new Set());
  expect(rows.map(row => [row.depth, row.name, row.change?.path ?? null, row.count])).toEqual([
    [0, "src", null, 3],
    [1, "lib", null, 1],
    [2, "x.ts", "src/lib/x.ts", 0],
    [1, "a.ts", "src/a.ts", 0],
    [1, "z.ts", "src/z.ts", 0],
    [0, "a.txt", "a.txt", 0],
    [0, "b.txt", "b.txt", 0],
  ]);
});

it("hides the children of a collapsed folder", () => {
  const changes = [change("src/lib/x.ts"), change("src/a.ts"), change("root.txt")];
  expect(changeRows(changes, new Set(["src"])).map(row => row.path)).toEqual(["src", "root.txt"]);
  expect(changeRows(changes, new Set(["src/lib"])).map(row => row.path)).toEqual(["src", "src/lib", "src/a.ts", "root.txt"]);
});

it("draws nothing for a commit without changes", () => {
  expect(changeRows([], new Set())).toEqual([]);
});
