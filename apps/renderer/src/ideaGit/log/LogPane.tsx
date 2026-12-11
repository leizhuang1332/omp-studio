import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { IdeaGitGraphRow, IdeaGitLogPage, IdeaGitRefs } from "../../../../desktop/src/idea-git-shared";
import { useI18n } from "../../i18n";
import { commitDateLabel } from "./commitDate";
import { parseDecorations } from "./decorations";
import { GraphCell } from "./GraphCell";
import { laneRoom, restoredScrollTop, ROW_HEIGHT, type LogAnchor } from "./graphGeometry";
import { LOAD_AHEAD } from "./useIdeaGitLog";

export interface LogPaneProps {
  readonly page: IdeaGitLogPage;
  /** 用来区分装饰里的本地分支和远程分支，并认出当前检出的提交。 */
  readonly refs: IdeaGitRefs | undefined;
  /** 正在取更早的提交。 */
  readonly loadingMore: boolean;
  /** 上一批更早的提交没取下来，不再自动重试。 */
  readonly stalled: boolean;
  readonly loadMore: () => void;
  /** 选中的提交号。 */
  readonly selected: string | undefined;
  readonly onSelect: (oid: string) => void;
}

const EMPTY_ROW: IdeaGitGraphRow = { lane: 0, color: 0, above: [], through: [], below: [] };
const CLOCK_LOCALE = { zh: "zh-CN", en: "en-US" } as const;

/** [fork] 中栏：提交日志。固定行高的虚拟列表，每行左边是提交图，右边是提交号、引用、说明、作者、日期。 */
export function LogPane({ page, refs, loadingMore, stalled, loadMore, selected, onSelect }: LogPaneProps) {
  const { t, resolvedLanguage } = useI18n();
  const baseId = useId();
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const oids = useMemo(() => page.commits.map(commit => commit.oid), [page]);
  const virtual = useVirtualizer({ count: oids.length, getScrollElement: () => element, estimateSize: () => ROW_HEIGHT, overscan: 10, getItemKey: (index: number) => oids[index] ?? index });
  const items = virtual.getVirtualItems();
  const first = items[0]?.index ?? 0;
  const last = items[items.length - 1]?.index ?? -1;

  // 记住最上面一行是哪个提交、离顶部多远。列表被替换（取到更早的提交、刷新）时按提交号把滚动位置放回去：
  // 往前翻页后上面几行的泳道可能变，眼前的提交不能跟着跳走。
  const anchor = useRef<LogAnchor | undefined>(undefined);
  const remember = () => {
    if (element === null) return;
    const index = Math.min(oids.length - 1, Math.max(0, Math.floor(element.scrollTop / ROW_HEIGHT)));
    anchor.current = { oid: oids[index] ?? "", offset: index * ROW_HEIGHT - element.scrollTop, atTop: element.scrollTop <= 0 };
  };
  useEffect(() => { remember(); });
  useLayoutEffect(() => {
    if (element === null) return;
    const top = restoredScrollTop(oids, anchor.current);
    if (top !== undefined && top !== element.scrollTop) element.scrollTop = top;
  }, [page, oids, element]);

  // 快到底部时取下一批。
  const more = page.hasMore;
  useEffect(() => {
    if (more && !stalled && !loadingMore && last >= oids.length - LOAD_AHEAD) loadMore();
  }, [more, stalled, loadingMore, last, oids.length, loadMore]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const current = selected === undefined ? -1 : oids.indexOf(selected);
    const from = current < 0 ? first : current;
    const next = Math.min(oids.length - 1, Math.max(0, from + (event.key === "ArrowDown" ? 1 : -1)));
    const oid = oids[next];
    if (oid === undefined || oid === "") return;
    onSelect(oid);
    virtual.scrollToIndex(next, { align: "auto" });
  };

  if (oids.length === 0) return <div className="empty" role="status"><p>{t("forkExt.ideaGit.noCommits")}</p></div>;

  // 提交图的宽度按画出来的这几行算，和 IDEA 一样：整页里偶尔有一行泳道很多，不给它留着地方。
  // 但最多宽到把右边的文字挤出去为止：过滤以后一个提交可能连出上百条线，说明、作者、日期还得看得见。
  // 自定义属性不在 CSSProperties 的类型里。
  const lanes = Math.min(Math.max(1, ...items.map(item => (page.rows[item.index] ?? EMPTY_ROW).through.length + 1)), laneRoom(virtual.scrollRect?.width));
  const laneStyle = { "--idea-git-lanes": lanes } as CSSProperties;
  return (
    <div
      ref={setElement}
      className="idea-git-log"
      role="listbox"
      aria-label={t("forkExt.ideaGit.commitLog")}
      aria-activedescendant={selected === undefined ? undefined : `${baseId}-${selected}`}
      tabIndex={0}
      style={laneStyle}
      onScroll={remember}
      onKeyDown={onKeyDown}
    >
      <div className="idea-git-log-body" style={{ height: virtual.getTotalSize() }}>
        {items.map(item => {
          const commit = page.commits[item.index];
          if (commit === undefined) return null;
          const isSelected = commit.oid === selected;
          const date = commitDateLabel(commit.authoredAt, CLOCK_LOCALE[resolvedLanguage]);
          return (
            <div key={item.key} id={`${baseId}-${commit.oid}`} role="option" aria-selected={isSelected} data-selected={isSelected ? "" : undefined} className="idea-git-commit" style={{ top: item.start }} onClick={() => onSelect(commit.oid)}>
              <GraphCell row={page.rows[item.index] ?? EMPTY_ROW} width={lanes} current={commit.oid === refs?.head.oid} />
              <span className="idea-git-hash">{commit.oid.slice(0, 10)}</span>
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
      {stalled ? (
        <div className="idea-git-log-foot" role="status">
          <span>{t("forkExt.ideaGit.loadMoreFailed")}</span>
          <button type="button" className="btn small outline" onClick={loadMore}>{t("forkExt.ideaGit.retry")}</button>
        </div>
      ) : loadingMore ? (
        <div className="idea-git-log-foot" role="status">{t("forkExt.ideaGit.loadingMore")}</div>
      ) : null}
    </div>
  );
}
