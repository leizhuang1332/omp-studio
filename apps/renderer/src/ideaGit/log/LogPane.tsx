import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { IdeaGitLogPage, IdeaGitRepositoryUnit } from "../../../../desktop/src/idea-git-shared";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";
import { commitDateLabel } from "./commitDate";
import { parseDecorations } from "./decorations";
import { GraphCell } from "./GraphCell";
import { laneRoom, restoredScrollTop, ROW_HEIGHT, type LogAnchor } from "./graphGeometry";
import { buildLogRows, type LogSelection } from "./logRows";
import { LOAD_AHEAD } from "./useIdeaGitLog";

export interface LogPaneProps {
  /** 参与的单元，保持发现顺序。 */
  readonly units: readonly IdeaGitRepositoryUnit[];
  /** 已经取到的提交。 */
  readonly page: IdeaGitLogPage;
  readonly loadingMore: boolean;
  readonly stalled: boolean;
  readonly loadMore: () => void;
  /** 选中的提交：单元加提交号。 */
  readonly selected: LogSelection | undefined;
  readonly onSelect: (selection: LogSelection) => void;
}

const CLOCK_LOCALE = { zh: "zh-CN", en: "en-US" } as const;

/**
 * [fork] 中栏：提交日志，一条合并了工作区里各个仓库的时间线（adrs/007）。固定行高的虚拟列表。
 * 参与的单元多于一个时带仓库列。每个提交行左边是提交图，右边是提交号、引用、说明、作者、日期。
 */
export function LogPane({ units, page, loadingMore, stalled, loadMore, selected, onSelect }: LogPaneProps) {
  const { t, resolvedLanguage } = useI18n();
  const baseId = useId();
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const rows = useMemo(() => buildLogRows(units, page), [units, page]);
  const keys = useMemo(() => rows.map(row => row.key), [rows]);
  const byKey = useMemo(() => new Map(units.map(unit => [unit.key, unit])), [units]);
  const virtual = useVirtualizer({ count: rows.length, getScrollElement: () => element, estimateSize: () => ROW_HEIGHT, overscan: 10, getItemKey: (index: number) => keys[index] ?? index });
  const items = virtual.getVirtualItems();
  const first = items[0]?.index ?? 0;
  const last = items[items.length - 1]?.index ?? -1;
  // 参与的单元多于一个时才有仓库列。
  const repositoryColumn = units.length > 1;

  // 记住最上面一行是哪一行、离顶部多远。列表被替换（取到更早的提交、刷新）时按行的键把滚动位置放回去：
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
    if (!page.hasMore || loadingMore || stalled || last < rows.length - LOAD_AHEAD) return;
    loadMore();
  }, [page.hasMore, last, rows.length, loadingMore, stalled, loadMore]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const at = selected === undefined ? -1 : rows.findIndex(row => row.unit === selected.unit && row.commit.oid === selected.oid);
    // 没有选中：从最上面看得见的那一行出发。
    const from = at >= 0 ? at : first;
    const index = Math.min(rows.length - 1, Math.max(0, from + (event.key === "ArrowDown" ? 1 : -1)));
    const row = rows[index];
    if (row === undefined) return;
    onSelect({ unit: row.unit, oid: row.commit.oid });
    virtual.scrollToIndex(index, { align: "auto" });
  };

  if (rows.length === 0) return <div className="empty" role="status"><p>{t("forkExt.ideaGit.noCommits")}</p></div>;

  // 提交图的宽度按画出来的这几行算，和 IDEA 一样：整页里偶尔有一行泳道很多，不给它留着地方。
  // 但最多宽到把右边的文字挤出去为止：过滤以后一个提交可能连出上百条线，说明、作者、日期还得看得见。
  // 自定义属性不在 CSSProperties 的类型里。
  const lanes = Math.min(Math.max(1, ...items.flatMap(item => { const row = rows[item.index]; return row === undefined ? [] : [row.graphRow.through.length + 1]; })), laneRoom(virtual.scrollRect?.width, repositoryColumn));
  const laneStyle = { "--idea-git-lanes": lanes } as CSSProperties;
  const selectedKey = selected === undefined ? undefined : `${selected.unit}:${selected.oid}`;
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
      {!stalled && !loadingMore ? null : (
        <div className="idea-git-log-foot" role="status">
          {stalled ? (
            <span className="idea-git-log-stalled">
              <span>{t("forkExt.ideaGit.loadMoreFailed")}</span>
              <button type="button" className="btn small outline" onClick={() => loadMore()}>{t("forkExt.ideaGit.retry")}</button>
            </span>
          ) : null}
          {loadingMore ? <span>{t("forkExt.ideaGit.loadingMore")}</span> : null}
        </div>
      )}
    </div>
  );
}
