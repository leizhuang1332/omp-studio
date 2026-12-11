import { useMemo, useState, type CSSProperties } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { IdeaGitChange } from "../../../../desktop/src/idea-git-shared";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";
import { changeRows } from "./fileTree";

const ROW_HEIGHT = 24;

interface ChangesTreeProps {
  readonly changes: readonly IdeaGitChange[];
  /** 选中的文件；没有选中或者选中的是别的提交里的文件时缺省。 */
  readonly selected: string | undefined;
  readonly onSelect: (change: IdeaGitChange) => void;
}

/** [fork] 变更文件树。目录默认全部展开，点目录折叠；上千个文件时只画看得到的行。 */
export function ChangesTree({ changes, selected, onSelect }: ChangesTreeProps) {
  const { t } = useI18n();
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const rows = useMemo(() => changeRows(changes, collapsed), [changes, collapsed]);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const virtual = useVirtualizer({ count: rows.length, getScrollElement: () => element, estimateSize: () => ROW_HEIGHT, overscan: 12, getItemKey: (index: number) => `${rows[index]?.change === undefined ? "d" : "f"}:${rows[index]?.path ?? index}` });
  const toggle = (path: string) => setCollapsed(previous => {
    const next = new Set(previous);
    if (!next.delete(path)) next.add(path);
    return next;
  });

  if (rows.length === 0) return <p className="idea-git-hint">{t("forkExt.ideaGit.noChanges")}</p>;
  return (
    <div ref={setElement} className="idea-git-tree" role="tree" aria-label={t("forkExt.ideaGit.changes")}>
      <div className="idea-git-tree-body" style={{ height: virtual.getTotalSize() }}>
        {virtual.getVirtualItems().map(item => {
          const row = rows[item.index];
          const change = row?.change;
          if (row === undefined) return null;
          const open = !collapsed.has(row.path);
          const isSelected = change !== undefined && change.path === selected;
          // 自定义属性不在 CSSProperties 的类型里。
          const position = { top: item.start, "--idea-git-depth": row.depth } as CSSProperties;
          return (
            <div
              key={item.key}
              role="treeitem"
              aria-level={row.depth + 1}
              aria-expanded={change === undefined ? open : undefined}
              aria-selected={isSelected ? true : undefined}
              data-selected={isSelected ? "" : undefined}
              data-status={change?.status}
              className="idea-git-tree-row"
              style={position}
              onClick={() => (change === undefined ? toggle(row.path) : onSelect(change))}
            >
              <Icon name={change === undefined ? (open ? "chevron-d" : "chevron-r") : "file-code"} />
              <span className="idea-git-label">{row.name}</span>
              {change === undefined
                ? <span className="idea-git-detail">{row.count}</span>
                : (
                  <span className="idea-git-counts">
                    {change.oldPath === undefined ? null : <span className="idea-git-old-path">← {change.oldPath}</span>}
                    {change.additions === undefined
                      ? <span>{t("forkExt.ideaGit.binary")}</span>
                      : <><span data-sign="add">+{change.additions}</span><span data-sign="del">−{change.deletions ?? 0}</span></>}
                  </span>
                )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
