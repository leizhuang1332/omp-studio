import { useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from "react";
import type { IdeaGitRepositoryUnit } from "../../../../desktop/src/idea-git-shared";
import { AppSelect } from "../../AppSelect";
import { Popover } from "../../fileBrowser/FileBrowserChrome";
import { useI18n } from "../../i18n";
import type { IdeaGitFilterField, IdeaGitFilterValues } from "./filterState";

interface FilterBarProps {
  /** 发现的全部单元：仓库过滤列的是这些。 */
  readonly discovered: readonly IdeaGitRepositoryUnit[];
  /** 各单元显示用的名字。 */
  readonly names: ReadonlyMap<string, string>;
  /** 仓库过滤里没勾的单元；勾中的才参与日志和分支面板。 */
  readonly excluded: ReadonlySet<string>;
  /** 参与的单元：分支下拉列出它们的引用，同名的只列一次。 */
  readonly units: readonly IdeaGitRepositoryUnit[];
  readonly values: IdeaGitFilterValues;
  readonly active: boolean;
  /** 过滤后提交的行数；还没读出来时缺省。 */
  readonly count: number | undefined;
  readonly hasMore: boolean;
  readonly onSet: (field: IdeaGitFilterField, value: string) => void;
  /** 勾中的单元换成这一份：单个勾掉或勾上、全选、全不选、Ctrl + 单击只留一个，都报换完之后的那些。 */
  readonly onParticipating: (keys: readonly string[]) => void;
  readonly onClear: () => void;
  /** 行尾的内容：「刷新」，演示模式下前面还有演示标记。 */
  readonly tools?: ReactNode;
}

/** 上下方向键在仓库之间移动焦点（弹层自己只认菜单项）。 */
const onRepositoryKeys = (event: KeyboardEvent<HTMLDivElement>) => {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  event.stopPropagation();
  const boxes = [...event.currentTarget.querySelectorAll<HTMLInputElement>("input")];
  const at = boxes.indexOf(document.activeElement as HTMLInputElement);
  const next = at < 0 ? (event.key === "ArrowDown" ? 0 : boxes.length - 1) : (at + (event.key === "ArrowDown" ? 1 : -1) + boxes.length) % boxes.length;
  boxes[next]?.focus();
};

const labelOf = (field: IdeaGitFilterField): string => `forkExt.ideaGit.filter${field[0]?.toUpperCase() ?? ""}${field.slice(1)}`;

/** Ctrl + 单击（macOS 上是 Cmd + 单击）一个仓库：只留它一个。复选框的 change 用的就是那一下单击。 */
const soloClick = (event: ChangeEvent<HTMLInputElement>): boolean => (event.nativeEvent as MouseEvent).ctrlKey || (event.nativeEvent as MouseEvent).metaKey;

/**
 * [fork] 过滤栏：仓库、分支、用户、日期、关键字，可以组合。输入停下来之后才交给引擎。
 * 仓库过滤只对日志和分支面板生效：参与的单元就是勾中的那些。
 */
export function FilterBar({ discovered, names, excluded, units, values, active, count, hasMore, onSet, onParticipating, onClear, tools }: FilterBarProps) {
  const { t } = useI18n();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  // 分支按名字在每个单元里各自求值：下拉里列出参与的所有单元的引用，同名的只列一次。
  const local = [...new Set(units.flatMap(unit => unit.refs.local.map(branch => branch.name)))];
  const remote = [...new Set(units.flatMap(unit => unit.refs.remote.map(branch => branch.name)))];
  const tags = [...new Set(units.flatMap(unit => unit.refs.tags.map(tag => tag.name)))];
  // 勾中的单元；仓库那一栏里的每个复选框都报换完之后的这一份。
  const keys = discovered.map(unit => unit.key);
  const checkedKeys = keys.filter(key => !excluded.has(key));
  return (
    <div className="idea-git-filters" role="search" aria-label={t("forkExt.ideaGit.filterTitle")}>
      <button ref={button} type="button" className="btn small outline" aria-haspopup="dialog" aria-expanded={anchor !== null} onClick={() => setAnchor(button.current)}>
        {checkedKeys.length === discovered.length ? t("forkExt.ideaGit.allRepositories") : t("forkExt.ideaGit.someRepositories", { count: checkedKeys.length })}
      </button>
      {anchor === null ? null : (
        <Popover anchor={anchor} onClose={() => setAnchor(null)} label={t("forkExt.ideaGit.repositoryFilter")} className="idea-git-repository-filter">
          <div onKeyDown={onRepositoryKeys}>
            <label className="idea-git-check idea-git-check-all" htmlFor="idea-git-repository-all">
              <input
                id="idea-git-repository-all"
                type="checkbox"
                checked={checkedKeys.length === discovered.length}
                // 全选跟着各个仓库走：都勾了是勾上，一个没勾是空，勾了一部分是不定（一道横线）。
                ref={box => { if (box !== null) box.indeterminate = checkedKeys.length > 0 && checkedKeys.length < discovered.length; }}
                onChange={event => onParticipating(event.target.checked ? keys : [])}
              />
              <span>{t("forkExt.ideaGit.selectAll")}</span>
            </label>
            {discovered.map(unit => (
              <label key={unit.key} className="idea-git-check" htmlFor={`idea-git-repository-${unit.key}`} title={t("forkExt.ideaGit.soloHint")}>
                <input
                  id={`idea-git-repository-${unit.key}`}
                  type="checkbox"
                  checked={!excluded.has(unit.key)}
                  onChange={event => onParticipating(soloClick(event) ? [unit.key] : event.target.checked ? [...checkedKeys, unit.key] : checkedKeys.filter(key => key !== unit.key))}
                />
                {/* 几个单元重名时名字是路径，后面补上目录名。 */}
                <span>{names.get(unit.key) ?? unit.label}</span>
                {names.get(unit.key) === unit.label ? null : <span className="idea-git-detail">{unit.label}</span>}
              </label>
            ))}
          </div>
        </Popover>
      )}
      <AppSelect className="select" aria-label={t("forkExt.ideaGit.filterBranch")} value={values.branch} onChange={event => onSet("branch", event.target.value)}>
        <option value="">{t("forkExt.ideaGit.filterAnyRef")}</option>
        {local.length > 0 ? (
          <optgroup label={t("forkExt.ideaGit.localBranches")}>
            {local.map(name => <option key={name} value={name}>{name}</option>)}
          </optgroup>
        ) : null}
        {remote.length > 0 ? (
          <optgroup label={t("forkExt.ideaGit.remoteBranches")}>
            {remote.map(name => <option key={name} value={name}>{name}</option>)}
          </optgroup>
        ) : null}
        {tags.length > 0 ? (
          <optgroup label={t("forkExt.ideaGit.tags")}>
            {tags.map(name => <option key={name} value={name}>{name}</option>)}
          </optgroup>
        ) : null}
      </AppSelect>
      {([
        ["user", "text"], ["from", "date"], ["to", "date"], ["text", "text"],
      ] as const).map(([field, kind]) => (
        <input
          key={field}
          className={field === "text" ? "input idea-git-filter-text" : "input"}
          type={kind === "date" ? "date" : "text"}
          aria-label={t(labelOf(field))}
          placeholder={t(labelOf(field))}
          value={values[field]}
          onChange={event => onSet(field, event.target.value)}
        />
      ))}
      {active ? <button type="button" className="btn small outline" onClick={onClear}>{t("forkExt.ideaGit.filterClear")}</button> : null}
      {units.some(unit => unit.refs.shallow) ? <span className="idea-git-shallow" role="status">{t("forkExt.ideaGit.shallowClone")}</span> : null}
      {count === undefined ? null : <span className="idea-git-filter-count">{t("forkExt.ideaGit.matchCount", { count: hasMore ? `${count}+` : String(count) })}</span>}
      {tools}
    </div>
  );
}
