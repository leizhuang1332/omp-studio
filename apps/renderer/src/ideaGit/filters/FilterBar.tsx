import type { IdeaGitRefs } from "../../../../desktop/src/idea-git-shared";
import { AppSelect } from "../../AppSelect";
import { useI18n } from "../../i18n";
import type { IdeaGitFilterField, IdeaGitFilterValues } from "./filterState";

interface FilterBarProps {
  readonly refs: IdeaGitRefs;
  readonly values: IdeaGitFilterValues;
  readonly active: boolean;
  /** 过滤后提交的行数；还没读出来时缺省。 */
  readonly count: number | undefined;
  readonly hasMore: boolean;
  readonly onSet: (field: IdeaGitFilterField, value: string) => void;
  readonly onClear: () => void;
}

/** [fork] 过滤栏：分支、用户、日期、关键字、路径五类，可以组合。输入停下来之后才交给引擎。 */
export function FilterBar({ refs, values, active, count, hasMore, onSet, onClear }: FilterBarProps) {
  const { t } = useI18n();
  return (
    <div className="idea-git-filters" role="search" aria-label={t("forkExt.ideaGit.filterTitle")}>
      <AppSelect className="select" aria-label={t("forkExt.ideaGit.filterBranch")} value={values.branch} onChange={event => onSet("branch", event.target.value)}>
        <option value="">{t("forkExt.ideaGit.filterAnyRef")}</option>
        {refs.local.length > 0 ? (
          <optgroup label={t("forkExt.ideaGit.localBranches")}>
            {refs.local.map(branch => <option key={branch.name} value={branch.name}>{branch.name}</option>)}
          </optgroup>
        ) : null}
        {refs.remote.length > 0 ? (
          <optgroup label={t("forkExt.ideaGit.remoteBranches")}>
            {refs.remote.map(branch => <option key={branch.name} value={branch.name}>{branch.name}</option>)}
          </optgroup>
        ) : null}
        {refs.tags.length > 0 ? (
          <optgroup label={t("forkExt.ideaGit.tags")}>
            {refs.tags.map(tag => <option key={tag.name} value={tag.name}>{tag.name}</option>)}
          </optgroup>
        ) : null}
      </AppSelect>
      {([
        ["user", "text"], ["from", "date"], ["to", "date"], ["text", "text"], ["path", "text"],
      ] as const).map(([field, kind]) => (
        <input
          key={field}
          className={field === "path" ? "input mono" : "input"}
          type={kind === "date" ? "date" : "text"}
          aria-label={t(`forkExt.ideaGit.filter${field[0]?.toUpperCase() ?? ""}${field.slice(1)}`)}
          placeholder={t(`forkExt.ideaGit.filter${field[0]?.toUpperCase() ?? ""}${field.slice(1)}`)}
          value={values[field]}
          onChange={event => onSet(field, event.target.value)}
        />
      ))}
      {active ? <button type="button" className="btn small outline" onClick={onClear}>{t("forkExt.ideaGit.filterClear")}</button> : null}
      {refs.shallow ? <span className="idea-git-shallow" role="status">{t("forkExt.ideaGit.shallowClone")}</span> : null}
      {count === undefined ? null : <span className="idea-git-filter-count">{t("forkExt.ideaGit.matchCount", { count: hasMore ? `${count}+` : String(count) })}</span>}
    </div>
  );
}
