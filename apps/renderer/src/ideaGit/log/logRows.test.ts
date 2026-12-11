import { expect, it } from "vitest";
import type { IdeaGitLogSection } from "../../../../desktop/src/idea-git-shared";
import { unitOf } from "../testing/ideaGitUnits";
import { buildLogRows, directoriesOf, rowKey, type LogRow } from "./logRows";

const app = unitOf({ key: "app", root: "C:/ws", path: ".", label: "app" });
const vendor = unitOf({ key: "vendor", root: "C:/ws/vendor/lib", path: "vendor/lib", label: "lib" });
const tools = unitOf({ key: "tools", root: "C:/ws/tools/devkit", path: "tools/devkit", label: "devkit" });
const units = [app, vendor, tools];

const commit = (repository: number, oid: string) => ({ repository, oid, parents: [], subject: oid, author: "", authoredAt: "", decorations: "" });
/** 一个窗口里的一页：提交号是 `a`、`b`……，连线都是空的一条泳道。 */
function section(unit: string | undefined, count: number, hasMore = false, repository = 0): IdeaGitLogSection {
  const commits = Array.from({ length: count }, (_, index) => commit(repository, `${unit ?? "merged"}-${index}`));
  return { unit, page: { offset: 0, commits, rows: commits.map(() => ({ lane: 0, color: 0, above: [], through: [], below: [] })), width: 1, hasMore } };
}
const outline = (rows: readonly LogRow[]): string[] => rows.map(row => (row.kind === "commit" ? `· ${row.commit.oid}` : `${"  ".repeat(row.depth)}${row.label}${row.hasMore ? "+" : ""}(${row.count})${row.open ? "" : "×"}`));
const labels = (rows: readonly LogRow[]): string[] => rows.flatMap(row => (row.kind === "commit" ? [row.repositoryLabel ?? ""] : []));

it("flattens the merged timeline into commit rows alone, each naming its repository", () => {
  const rows = buildLogRows("merged", "repository", units, [{ unit: undefined, page: { offset: 0, commits: [commit(2, "t1"), commit(0, "a1"), commit(1, "v1")], rows: [], width: 1, hasMore: false } }], new Set());
  expect(labels(rows)).toEqual(["devkit", "app", "lib"]);
  expect(rows.map(rowKey)).toEqual([`${tools.key}:t1`, `${app.key}:a1`, `${vendor.key}:v1`]);
  expect(buildLogRows("merged", "directory", units, [], new Set())).toEqual([]);
});

it("gives every repository a header row followed by its commits, and hides a collapsed repository's rows", () => {
  const sections = [section(app.key, 2), section(vendor.key, 1, true, 1), section(tools.key, 0, true, 2)];
  const rows = buildLogRows("sections", "repository", units, sections, new Set());
  // 两边都不丢：空的、也没有更多可取的单元不出段；还有更多可取的只有标题行。
  expect(outline(rows)).toEqual(["app(2)", "· app-0", "· app-1", "lib+(1)", "· vendor-0", "devkit+(0)"]);
  expect(rows[0]).toMatchObject({ kind: "group", id: app.key, unit: app.key, depth: 0, open: true });
  expect(rows[1]).toMatchObject({ kind: "commit", unit: app.key, repositoryLabel: undefined });

  const collapsed = buildLogRows("sections", "repository", units, sections, new Set([app.key]));
  expect(outline(collapsed)).toEqual(["app(2)×", "lib+(1)", "· vendor-0", "devkit+(0)"]);
});

it("nests repositories under their folders when grouped by directory, drawing each folder once", () => {
  const sibling = unitOf({ key: "sibling", root: "C:/ws/vendor/other", path: "vendor/other", label: "other" });
  const sections = [section(app.key, 1), section(vendor.key, 2, true, 1), section(sibling.key, 3), section(tools.key, 1, false, 3)];
  const rows = buildLogRows("sections", "directory", [app, vendor, sibling, tools], sections, new Set());
  expect(outline(rows)).toEqual([
    "app(1)", "· app-0",
    "vendor+(5)", "  lib+(2)", "· vendor-0", "· vendor-1",
    "  other(3)", "· sibling-0", "· sibling-1", "· sibling-2",
    "tools(1)", "  devkit(1)", "· tools-0",
  ]);
  // 折叠目录：它下面的目录标题行、仓库标题行、提交行都不画。
  expect(outline(buildLogRows("sections", "directory", [app, vendor, sibling, tools], sections, new Set(["vendor"])))).toEqual([
    "app(1)", "· app-0", "vendor+(5)×", "tools(1)", "  devkit(1)", "· tools-0",
  ]);
});

it("names the folders a repository sits in, leaving out its own folder", () => {
  expect(directoriesOf(".")).toEqual([]);
  expect(directoriesOf("tools/devkit").map(directory => [directory.id, directory.label, directory.depth])).toEqual([["tools", "tools", 0]]);
  expect(directoriesOf("a/b/c").map(directory => [directory.id, directory.label, directory.depth])).toEqual([["a", "a", 0], ["a/b", "b", 1]]);
  // 在工作区外的单元是绝对路径：开头的斜杠留着。
  expect(directoriesOf("/mnt/wt/ui").map(directory => [directory.id, directory.depth])).toEqual([["/mnt", 0], ["/mnt/wt", 1]]);
});
