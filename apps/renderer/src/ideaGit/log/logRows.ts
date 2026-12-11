/**
 * [fork] 提交日志的行：合并时间线的一页，一行一个提交（adrs/007）。纯函数，LogPane 只管画。
 */
import type { IdeaGitCommit, IdeaGitGraphRow, IdeaGitLogPage, IdeaGitRepositoryUnit } from "../../../../desktop/src/idea-git-shared";
import { unitNames } from "../units";

/** 选中的提交：单元加提交号。提交的身份是「仓库 + 提交号」，两个仓库里可以有同一个提交号。 */
export interface LogSelection {
  readonly unit: string;
  readonly oid: string;
}

export interface LogRow {
  /** 「单元:提交号」。虚拟列表和滚动锚点都按它认行。 */
  readonly key: string;
  readonly unit: string;
  readonly commit: IdeaGitCommit;
  readonly graphRow: IdeaGitGraphRow;
  /** 参与的单元多于一个时仓库列写的名字；只有一个单元时不用。 */
  readonly repositoryLabel: string | undefined;
}

const EMPTY_ROW: IdeaGitGraphRow = { lane: 0, color: 0, above: [], through: [], below: [] };

/**
 * 时间线的一页摊成行。`units` 是参与的单元，保持发现顺序；提交说自己是第几个仓库，下标就是请求里单元的顺序。
 * 只有一个单元参加时不算显示名、不出仓库列。提交指着一个不在名单里的仓库时行还在，只是说不出它属于谁。
 */
export function buildLogRows(units: readonly IdeaGitRepositoryUnit[], page: IdeaGitLogPage): readonly LogRow[] {
  const names = units.length > 1 ? unitNames(units) : undefined;
  return page.commits.map((commit, index) => {
    const unit = units[commit.repository];
    return { key: `${unit?.key ?? ""}:${commit.oid}`, unit: unit?.key ?? "", commit, graphRow: page.rows[index] ?? EMPTY_ROW, repositoryLabel: unit === undefined || names === undefined ? undefined : names.get(unit.key) };
  });
}
