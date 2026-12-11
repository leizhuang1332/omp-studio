import { expect, it } from "vitest";
import type { IdeaGitCommit, IdeaGitLogPage } from "../../../../desktop/src/idea-git-shared";
import { unitOf } from "../testing/ideaGitUnits";
import { buildLogRows } from "./logRows";

const app = unitOf({ key: "app", root: "C:/ws", path: ".", label: "app" });
const vendor = unitOf({ key: "vendor", root: "C:/ws/vendor/lib", path: "vendor/lib", label: "lib" });
const tools = unitOf({ key: "tools", root: "C:/ws/tools/devkit", path: "tools/devkit", label: "devkit" });
const units = [app, vendor, tools];

const commit = (repository: number, oid: string): IdeaGitCommit => ({ repository, oid, parents: [], subject: oid, author: "", authoredAt: "", decorations: "" });
const emptyRow = { lane: 0, color: 0, above: [], through: [], below: [] };
/** 时间线的一页：连线都是空的一条泳道。 */
const page = (commits: readonly IdeaGitCommit[]): IdeaGitLogPage => ({ offset: 0, commits, rows: commits.map(() => emptyRow), width: 1, hasMore: commits.length > 0 });

it("turns a page of the timeline into commit rows, each belonging to its repository", () => {
  const commits = [commit(2, "t1"), commit(0, "a1"), commit(1, "v1")];
  const rows = buildLogRows(units, page(commits));
  // 提交说自己是第几个仓库，下标就是请求里单元的顺序；行属于哪个单元、仓库列写什么名字都从它来。
  expect(rows.map(row => [row.unit, row.key, row.repositoryLabel])).toEqual([
    [tools.key, `${tools.key}:t1`, "devkit"],
    [app.key, `${app.key}:a1`, "app"],
    [vendor.key, `${vendor.key}:v1`, "lib"],
  ]);
  expect(rows.map(row => row.commit)).toEqual(commits);
  expect(rows.map(row => row.graphRow)).toEqual([emptyRow, emptyRow, emptyRow]);
});

it("leaves the repository column out when only one repository takes part, and fills in a missing row", () => {
  const [only] = buildLogRows([app], { offset: 3, commits: [commit(0, "a1")], rows: [], width: 0, hasMore: true });
  expect(only).toEqual({ key: `${app.key}:a1`, unit: app.key, commit: commit(0, "a1"), graphRow: emptyRow, repositoryLabel: undefined });
  // 提交指着一个不在名单里的仓库：行还在，只是说不出它属于谁。
  expect(buildLogRows([app], page([commit(5, "x")]))[0]).toMatchObject({ key: ":x", unit: "", repositoryLabel: undefined });
  expect(buildLogRows(units, page([]))).toEqual([]);
});
