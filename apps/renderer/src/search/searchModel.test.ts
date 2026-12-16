import { describe, expect, it } from "vitest";
import type { WorkspaceId, WorkspaceSearchResult } from "@omp-studio/client-contract";
import type { UnifiedProjectItem } from "../workspaces/unifiedProjects";
import { buildSearchGroups, flattenSearchGroups, matchProjects, mergeSearchResults } from "./searchModel";

const workspaceId = "ws" as WorkspaceId;

const content = (path: string, line: number): WorkspaceSearchResult => ({
  kind: "content",
  workspaceId,
  path,
  name: path.split("/").pop() ?? path,
  line,
  column: 1,
  ranges: [[0, 2]],
  preview: "hi",
  score: 800,
});

const project = (key: string, name: string): UnifiedProjectItem => ({
  key,
  targetId: null,
  targetKind: "local",
  workspaceId: key as WorkspaceId,
  name,
  root: `/work/${name}`,
  active: false,
  live: true,
});

describe("search model", () => {
  it("deduplicates streamed batches by result identity", () => {
    const first = [content("src/a.ts", 3), { kind: "file" as const, workspaceId, path: "src/b.ts", name: "b.ts", score: 700 }];
    const merged = mergeSearchResults(first, [content("src/a.ts", 3), content("src/a.ts", 4)]);
    expect(merged).toHaveLength(3);
    expect(merged.filter(row => row.kind === "content" && row.line === 3)).toHaveLength(1);
  });

  it("groups content by file and keeps project rows first", () => {
    const results = [
      content("src/b.ts", 20),
      content("src/a.ts", 9),
      content("src/b.ts", 4),
      { kind: "directory" as const, workspaceId, path: "src", name: "src", score: 500 },
      { kind: "file" as const, workspaceId, path: "src/a.ts", name: "a.ts", score: 900 },
    ];
    const groups = buildSearchGroups(results, matchProjects([project("p1", "Alpha"), project("p2", "Beta")], "alp", false));
    expect(groups.map(group => group.kind)).toEqual(["projects", "directories", "files", "content", "content"]);
    const files = groups.filter(group => group.kind === "content");
    expect(files.map(group => group.path)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(files[1]!.rows.map(row => row.kind === "content" ? row.line : 0)).toEqual([4, 20]);
    expect(flattenSearchGroups(groups)).toHaveLength(6);
  });

  it("matches project names case-insensitively", () => {
    expect(matchProjects([project("p1", "Alpha")], "ALP", false).map(row => row.project.name)).toEqual(["Alpha"]);
    expect(matchProjects([project("p1", "Alpha")], "ALP", true)).toHaveLength(0);
  });
});
