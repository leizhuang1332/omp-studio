/**
 * [fork] 提交日志的行：把按窗口累加的日志摊平成一串固定行高的行（adrs/007）。纯函数，LogPane 只管画。
 * 合并视图只有提交行；分段视图在每个单元前面加一个仓库标题行，按目录分组时再加上目录标题行。
 */
import type { IdeaGitCommit, IdeaGitGraphRow, IdeaGitLogSection, IdeaGitLogView, IdeaGitRepositoryUnit } from "../../../../desktop/src/idea-git-shared";
import { unitNames } from "../units";

/** 分段视图的分组方式。 */
export type LogGrouping = "repository" | "directory";

/** 选中的提交：单元加提交号。提交的身份是「仓库 + 提交号」，两个仓库里可以有同一个提交号。 */
export interface LogSelection {
  readonly unit: string;
  readonly oid: string;
}

export type LogRow =
  | {
      readonly kind: "commit";
      /** 「单元:提交号」。 */
      readonly key: string;
      readonly unit: string;
      readonly commit: IdeaGitCommit;
      readonly graphRow: IdeaGitGraphRow;
      /** 合并视图里仓库列写的名字；分段视图里不用。 */
      readonly repositoryLabel: string | undefined;
    }
  | {
      readonly kind: "group";
      /** 仓库标题行是单元的键，目录标题行是目录的路径。 */
      readonly id: string;
      readonly depth: number;
      readonly label: string;
      /** 仓库标题行是单元的键；目录标题行没有。 */
      readonly unit: string | undefined;
      /** 已经取到的行数；目录标题行是它下面所有单元的和。 */
      readonly count: number;
      readonly hasMore: boolean;
      readonly open: boolean;
    };

/** 行的键：提交行是「单元:提交号」，组行是「group:组的 id」。虚拟列表和滚动锚点都按它认行。 */
export function rowKey(row: LogRow): string {
  return row.kind === "commit" ? row.key : `group:${row.id}`;
}

const EMPTY_ROW: IdeaGitGraphRow = { lane: 0, color: 0, above: [], through: [], below: [] };

/**
 * 单元所在的各级目录，从外到里。最后一段是单元自己的目录，它就是仓库标题行，不算上级目录；
 * 根目录自己（`.`）没有目录；在工作区外的单元 `path` 是绝对路径，开头的斜杠留着。
 */
export function directoriesOf(path: string): readonly { readonly id: string; readonly label: string; readonly depth: number }[] {
  if (path === ".") return [];
  const prefix = path.startsWith("/") ? "/" : "";
  let id = "";
  return path.split("/").filter(segment => segment !== "").slice(0, -1).map((segment, depth) => {
    id = id === "" ? `${prefix}${segment}` : `${id}/${segment}`;
    return { id, label: segment, depth };
  });
}

/**
 * 摊平成的行。`units` 是参与的单元，保持发现顺序；`sections` 是各个窗口已经取到的提交。
 * 没有取到任何提交、也没有更多可取的单元不出段（比如按分支过滤后没有这个分支的仓库）。
 * `collapsed` 里的组（仓库标题行、目录标题行）不画它的子孙行。
 */
export function buildLogRows(view: IdeaGitLogView, grouping: LogGrouping, units: readonly IdeaGitRepositoryUnit[], sections: readonly IdeaGitLogSection[], collapsed: ReadonlySet<string>): readonly LogRow[] {
  const pageOf = new Map<string | undefined, IdeaGitLogSection["page"]>(sections.map(section => [section.unit, section.page]));
  const names = unitNames(units);
  if (view === "merged") {
    const page = pageOf.get(undefined);
    if (page === undefined) return [];
    // 仓库列：提交说自己是第几个仓库，下标就是请求里单元的顺序。
    return page.commits.map((commit, index) => {
      const unit = units[commit.repository];
      return {
        kind: "commit",
        key: `${unit?.key ?? ""}:${commit.oid}`,
        unit: unit?.key ?? "",
        commit,
        graphRow: page.rows[index] ?? EMPTY_ROW,
        repositoryLabel: unit === undefined ? undefined : names.get(unit.key),
      } satisfies LogRow;
    });
  }
  const shown = units.filter(unit => {
    const page = pageOf.get(unit.key);
    return page !== undefined && (page.commits.length > 0 || page.hasMore);
  });
  const rows: LogRow[] = [];
  // 已经画过的目录：几个单元在同一个目录下，目录标题行只画一次。
  const drawn = new Set<string>();
  for (const unit of shown) {
    const page = pageOf.get(unit.key);
    if (page === undefined) continue;
    const directories = grouping === "directory" ? directoriesOf(unit.path) : [];
    // 目录从外到里：每一级的标题行只画一次；哪一级折叠了，它下面的标题行、仓库标题行、提交行都不画。
    let folded = false;
    for (const directory of directories) {
      if (folded) break;
      if (!drawn.has(directory.id)) {
        drawn.add(directory.id);
        const under = shown.filter(candidate => candidate.path === directory.id || candidate.path.startsWith(`${directory.id}/`));
        rows.push({
          kind: "group",
          id: directory.id,
          depth: directory.depth,
          label: directory.label,
          unit: undefined,
          count: under.reduce((count, candidate) => count + (pageOf.get(candidate.key)?.commits.length ?? 0), 0),
          hasMore: under.some(candidate => pageOf.get(candidate.key)?.hasMore === true),
          open: !collapsed.has(directory.id),
        });
      }
      folded = collapsed.has(directory.id);
    }
    if (folded) continue;
    rows.push({ kind: "group", id: unit.key, depth: directories.length, label: names.get(unit.key) ?? unit.label, unit: unit.key, count: page.commits.length, hasMore: page.hasMore, open: !collapsed.has(unit.key) });
    if (collapsed.has(unit.key)) continue;
    for (const [index, commit] of page.commits.entries()) {
      rows.push({ kind: "commit", key: `${unit.key}:${commit.oid}`, unit: unit.key, commit, graphRow: page.rows[index] ?? EMPTY_ROW, repositoryLabel: undefined });
    }
  }
  return rows;
}
