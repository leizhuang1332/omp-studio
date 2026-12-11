import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { IdeaGitLogSection, IdeaGitLogView, IdeaGitRepositoryUnit } from "../../../../desktop/src/idea-git-shared";
import { AppSelect } from "../../AppSelect";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";
import { commitDateLabel } from "./commitDate";
import { parseDecorations } from "./decorations";
import { GraphCell } from "./GraphCell";
import { laneRoom, restoredScrollTop, ROW_HEIGHT, type LogAnchor } from "./graphGeometry";
import { buildLogRows, rowKey, type LogGrouping, type LogRow, type LogSelection } from "./logRows";
import { LOAD_AHEAD, type LogWindow } from "./useIdeaGitLog";

export interface LogPaneProps {
  readonly view: IdeaGitLogView;
  /** 分段视图按什么分组；合并视图不用。 */
  readonly grouping: LogGrouping;
  /** 参与的单元，保持发现顺序。 */
  readonly units: readonly IdeaGitRepositoryUnit[];
  /** 各个窗口已经取到的提交。 */
  readonly sections: readonly IdeaGitLogSection[];
  /** 已经折叠的组（仓库标题行、目录标题行）的 id。 */
  readonly collapsed: ReadonlySet<string>;
  readonly onToggle: (id: string) => void;
  readonly loadingMore: ReadonlySet<LogWindow>;
  readonly stalled: ReadonlySet<LogWindow>;
  readonly loadMore: (unit?: LogWindow) => void;
  /** 选中的提交：单元加提交号。 */
  readonly selected: LogSelection | undefined;
  readonly onSelect: (selection: LogSelection) => void;
  /** 各单元当前的操作目标 worktree；没有切换过的就是单元自己的 `root`。 */
  readonly targets: ReadonlyMap<string, string>;
  /** 切换某个单元的操作目标 worktree：切换、检出、暂存、贮藏落在它上面（adrs/007）。 */
  readonly onTarget: (unit: string, root: string) => void;
}

const CLOCK_LOCALE = { zh: "zh-CN", en: "en-US" } as const;
const basename = (path: string): string => path.split(/[\\/]/u).filter(segment => segment !== "").pop() ?? path;

/** 快到底部时要取下一批的窗口：最后一个还展开着、还有更多的那一组。合并视图就是唯一的窗口。 */
function nextWindow(view: IdeaGitLogView, rows: readonly LogRow[], sections: readonly IdeaGitLogSection[]): { readonly unit: LogWindow } | undefined {
  if (view === "merged") return sections.some(section => section.unit === undefined && section.page.hasMore) ? { unit: undefined } : undefined;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    // 折叠着的段不翻页：它一行也不显示，翻了也是白取。
    if (row?.kind === "group" && row.unit !== undefined && row.hasMore && row.open) return { unit: row.unit };
  }
  return undefined;
}

/**
 * [fork] 中栏：提交日志，一棵摊平的树（adrs/007）。固定行高的虚拟列表，标题行和提交行同高。
 * 合并视图只有提交行，带仓库列；分段视图每个单元一个仓库标题行（可以切换操作目标的 worktree），按目录分组时前面再加目录标题行。
 * 每个提交行左边是提交图，右边是提交号、引用、说明、作者、日期。
 */
export function LogPane({ view, grouping, units, sections, collapsed, onToggle, loadingMore, stalled, loadMore, selected, onSelect, onTarget, targets }: LogPaneProps) {
  const { t, resolvedLanguage } = useI18n();
  const baseId = useId();
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const rows = useMemo(() => buildLogRows(view, grouping, units, sections, collapsed), [view, grouping, units, sections, collapsed]);
  const keys = useMemo(() => rows.map(rowKey), [rows]);
  // 键盘上下移动时停得下的行：提交行，组行跳过。
  const stops = useMemo(() => rows.flatMap((row, index) => (row.kind === "commit" ? [index] : [])), [rows]);
  const byKey = useMemo(() => new Map(units.map(unit => [unit.key, unit])), [units]);
  const next = useMemo(() => nextWindow(view, rows, sections), [view, rows, sections]);
  const virtual = useVirtualizer({ count: rows.length, getScrollElement: () => element, estimateSize: () => ROW_HEIGHT, overscan: 10, getItemKey: (index: number) => keys[index] ?? index });
  const items = virtual.getVirtualItems();
  const first = items[0]?.index ?? 0;
  const last = items[items.length - 1]?.index ?? -1;
  // 合并视图里参与的单元多于一个时才有仓库列。
  const repositoryColumn = view === "merged" && units.length > 1;

  // 记住最上面一行是哪一行、离顶部多远。列表被替换（取到更早的提交、刷新、折叠）时按行的键把滚动位置放回去：
  // 往前翻页后上面几行的泳道可能变，眼前的那一行不能跟着跳走。
  const anchor = useRef<LogAnchor | undefined>(undefined);
  const remember = () => {
    if (element === null) return;
    const index = Math.min(keys.length - 1, Math.max(0, Math.floor(element.scrollTop / ROW_HEIGHT)));
    anchor.current = { key: keys[index] ?? "", offset: index * ROW_HEIGHT - element.scrollTop, atTop: element.scrollTop <= 0 };
  };
  useEffect(() => { remember(); });
  useLayoutEffect(() => {
    if (element === null) return;
    const top = restoredScrollTop(keys, anchor.current);
    if (top !== undefined && top !== element.scrollTop) element.scrollTop = top;
  }, [keys, element]);

  // 快到底部时取下一批。
  useEffect(() => {
    if (next === undefined || loadingMore.has(next.unit) || stalled.has(next.unit) || last < rows.length - LOAD_AHEAD) return;
    loadMore(next.unit);
  }, [next, last, rows.length, loadingMore, stalled, loadMore]);

  // 折叠或展开会挪动它后面的行：记住标题行自己的位置，它不会消失，眼前的内容不跳走。
  const toggle = (id: string) => {
    const index = keys.indexOf(`group:${id}`);
    if (element !== null && index >= 0) anchor.current = { key: keys[index] ?? "", offset: index * ROW_HEIGHT - element.scrollTop, atTop: element.scrollTop <= 0 };
    onToggle(id);
  };
  // 点标题行空着的地方也折叠或展开；行里的按钮（重试、选 worktree）各管各的，折叠按钮自己会冒泡上来。
  const onGroupClick = (id: string) => (event: MouseEvent<HTMLDivElement>) => {
    const control = (event.target as HTMLElement).closest("button");
    if (control !== null && !control.hasAttribute("data-toggle")) return;
    toggle(id);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const current = selected === undefined ? -1 : rows.findIndex(row => row.kind === "commit" && row.unit === selected.unit && row.commit.oid === selected.oid);
    const at = stops.indexOf(current);
    // 没有选中，或者选中的行是组行：从最上面看得见的提交行出发。
    const from = at >= 0 ? at : stops.findIndex(index => index >= first);
    const index = stops[Math.min(stops.length - 1, Math.max(0, from + (event.key === "ArrowDown" ? 1 : -1)))];
    const row = index === undefined ? undefined : rows[index];
    if (index === undefined || row?.kind !== "commit") return;
    onSelect({ unit: row.unit, oid: row.commit.oid });
    virtual.scrollToIndex(index, { align: "auto" });
  };

  if (rows.length === 0) return <div className="empty" role="status"><p>{t("forkExt.ideaGit.noCommits")}</p></div>;

  // 提交图的宽度按画出来的这几行算，和 IDEA 一样：整页里偶尔有一行泳道很多，不给它留着地方。
  // 但最多宽到把右边的文字挤出去为止：过滤以后一个提交可能连出上百条线，说明、作者、日期还得看得见。
  // 自定义属性不在 CSSProperties 的类型里。
  const lanes = Math.min(Math.max(1, ...items.flatMap(item => { const row = rows[item.index]; return row?.kind === "commit" ? [row.graphRow.through.length + 1] : []; })), laneRoom(virtual.scrollRect?.width, repositoryColumn));
  const laneStyle = { "--idea-git-lanes": lanes } as CSSProperties;
  const selectedKey = selected === undefined ? undefined : `${selected.unit}:${selected.oid}`;
  const stalledWindows = [...stalled];
  return (
    <div
      ref={setElement}
      className="idea-git-log"
      role="tree"
      aria-label={t("forkExt.ideaGit.commitLog")}
      aria-activedescendant={selectedKey === undefined ? undefined : `${baseId}-${selectedKey}`}
      tabIndex={0}
      style={laneStyle}
      onScroll={remember}
      onKeyDown={onKeyDown}
    >
      <div className="idea-git-log-body" style={{ height: virtual.getTotalSize() }}>
        {items.map(item => {
          const row = rows[item.index];
          if (row === undefined) return null;
          if (row.kind === "group") {
            const unit = row.unit === undefined ? undefined : byKey.get(row.unit);
            const head = unit?.refs.head;
            // 操作目标只列能写的 worktree（adrs/008）：工作区外面的主工作树、别的仓库的链接 worktree 只能读提交。
            const worktrees = unit?.worktrees.filter(worktree => worktree.writable) ?? [];
            // 缩进用的深度不是一个标准的样式属性，所以断言一次。
            const indent = { top: item.start, "--idea-git-depth": row.depth } as CSSProperties;
            return (
              <div
                key={item.key}
                id={`${baseId}-${keys[item.index]}`}
                role="treeitem"
                aria-expanded={row.open}
                data-kind={unit === undefined ? "directory" : "repository"}
                className="idea-git-group"
                style={indent}
                onClick={onGroupClick(row.id)}
              >
                <button type="button" className="idea-git-twisty" data-toggle="" aria-expanded={row.open} aria-label={row.open ? t("forkExt.ideaGit.collapse") : t("forkExt.ideaGit.expand")}>
                  <Icon name={row.open ? "chevron-d" : "chevron-r"} />
                </button>
                <Icon name={unit === undefined ? "folder" : "worktree"} />
                <span className="idea-git-label">{row.label}</span>
                {head?.oid === undefined ? null : <span className="idea-git-ref" data-kind="head">{head.branch ?? head.oid.slice(0, 7)}</span>}
                {unit === undefined ? null : stalled.has(unit.key)
                  ? <button type="button" className="btn small outline" onClick={() => loadMore(unit.key)}>{t("forkExt.ideaGit.retry")}</button>
                  : loadingMore.has(unit.key) ? <span className="idea-git-detail" role="status">{t("forkExt.ideaGit.loadingMore")}</span> : null}
                {unit === undefined || worktrees.length < 2 ? null : (
                  <AppSelect
                    className="select idea-git-target"
                    aria-label={t("forkExt.ideaGit.targetWorktree")}
                    value={targets.get(unit.key) ?? unit.root}
                    onClick={event => event.stopPropagation()}
                    onChange={event => onTarget(unit.key, event.target.value)}
                  >
                    {worktrees.map(worktree => <option key={worktree.root} value={worktree.root}>{basename(worktree.root)}</option>)}
                  </AppSelect>
                )}
              </div>
            );
          }
          const { commit, unit } = row;
          const refs = byKey.get(unit)?.refs;
          const isSelected = selected?.unit === unit && selected.oid === commit.oid;
          const date = commitDateLabel(commit.authoredAt, CLOCK_LOCALE[resolvedLanguage]);
          return (
            <div
              key={item.key}
              id={`${baseId}-${row.key}`}
              role="treeitem"
              aria-selected={isSelected}
              data-selected={isSelected ? "" : undefined}
              data-repository={repositoryColumn ? "" : undefined}
              className="idea-git-commit"
              style={{ top: item.start }}
              onClick={() => onSelect({ unit, oid: commit.oid })}
            >
              <GraphCell row={row.graphRow} width={lanes} current={refs?.head.oid === commit.oid} />
              <span className="idea-git-hash">{commit.oid.slice(0, 10)}</span>
              {repositoryColumn ? <span className="idea-git-repository" title={row.repositoryLabel}>{row.repositoryLabel}</span> : null}
              <span className="idea-git-summary">
                <span className="idea-git-refs">
                  {parseDecorations(commit.decorations, refs).map(decoration => (
                    <span key={`${decoration.kind}:${decoration.name}`} className="idea-git-ref" data-kind={decoration.kind}>{decoration.name}</span>
                  ))}
                </span>
                <span className="idea-git-subject" title={commit.subject}>{commit.subject}</span>
              </span>
              <span className="idea-git-author">{commit.author}</span>
              <span className="idea-git-date" title={date.title}>{date.label}</span>
            </div>
          );
        })}
      </div>
      {stalledWindows.length === 0 && loadingMore.size === 0 ? null : (
        <div className="idea-git-log-foot" role="status">
          {stalledWindows.map(unit => (
            <span key={unit ?? ""} className="idea-git-log-stalled">
              {unit === undefined ? null : <span className="idea-git-detail">{byKey.get(unit)?.label}</span>}
              <span>{t("forkExt.ideaGit.loadMoreFailed")}</span>
              <button type="button" className="btn small outline" onClick={() => loadMore(unit)}>{t("forkExt.ideaGit.retry")}</button>
            </span>
          ))}
          {loadingMore.size === 0 ? null : <span>{t("forkExt.ideaGit.loadingMore")}</span>}
        </div>
      )}
    </div>
  );
}
