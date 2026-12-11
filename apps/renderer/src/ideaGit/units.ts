/**
 * [fork] IdeaGit 的单元信息：三个栏都要的「当前仓库」和显示名（adrs/007）。纯函数。
 */
import type { IdeaGitRepositoryUnit } from "../../../desktop/src/idea-git-shared";

/** 当前仓库：根目录本身是它的 worktree 的那个单元，没有就取第一个。写操作默认勾它，右栏默认看它的未提交更改。 */
export function currentUnit(units: readonly IdeaGitRepositoryUnit[]): IdeaGitRepositoryUnit | undefined {
  return units.find(unit => unit.worktrees.some(worktree => worktree.workspaceRoot)) ?? units[0];
}

/** 各单元显示用的名字：几个单元重名时改用路径，免得分不清（IdeaGitRepositoryUnit.label 的约定）。 */
export function unitNames(units: readonly IdeaGitRepositoryUnit[]): ReadonlyMap<string, string> {
  const named = new Map<string, number>();
  for (const unit of units) named.set(unit.label, (named.get(unit.label) ?? 0) + 1);
  return new Map(units.map(unit => [unit.key, (named.get(unit.label) ?? 0) > 1 ? unit.path : unit.label]));
}
