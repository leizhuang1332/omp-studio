import { useMemo, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { IdeaGitBlame, IdeaGitBlameLine } from "../../../../desktop/src/idea-git-shared";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";
import { readFailure, type IdeaGitQueryRead } from "../details/useIdeaGitQuery";
import { commitDateLabel } from "../log/commitDate";

const LINE_HEIGHT = 20;
/** 超过这么多行才只画看得到的；更少的直接全部画出来（关掉虚拟列表它一行也不画）。 */
const VIRTUAL_AFTER = 300;
/** `git blame` 给还没提交的行的提交号是 40 个 0，这些行没有提交可跳。 */
const UNCOMMITTED = /^0{40}$/u;
const CLOCK_LOCALE = { zh: "zh-CN", en: "en-US" } as const;

interface BlameViewProps {
  /** 归属的是哪个文件；标题里写它的文件名。 */
  readonly path: string;
  readonly blame: IdeaGitQueryRead<IdeaGitBlame>;
  /** 点了一行：跳到写下它的提交。 */
  readonly onPickCommit: (oid: string) => void;
  /** 给出时标题右边有关闭按钮（未提交的更改下面那一块）。 */
  readonly onClose?: (() => void) | undefined;
}

/** 每一行是不是「同一次提交」的第一行：作者、时间和提交号只写在第一行上。 */
const withRunStarts = (lines: readonly IdeaGitBlameLine[]): readonly { readonly line: IdeaGitBlameLine; readonly first: boolean }[] =>
  lines.map((line, index) => ({ line, first: index === 0 || lines[index - 1]?.oid !== line.oid }));

const basename = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/**
 * [fork] 逐行归属（blame）：左边行号，中间是写下这段行的作者、日期和提交号，右边是这一行的内容。
 * 点一行跳到写下它的提交；还没提交的行点不了。行多的时候只画看得到的。
 */
export function BlameView({ path, blame, onPickCommit, onClose }: BlameViewProps) {
  const { t, resolvedLanguage } = useI18n();
  const rows = useMemo(() => withRunStarts(blame.data?.lines ?? []), [blame.data]);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const virtual = useVirtualizer({ count: rows.length, getScrollElement: () => element, estimateSize: () => LINE_HEIGHT, overscan: 16, getItemKey: (index: number) => index });
  const virtualized = rows.length > VIRTUAL_AFTER;
  const items = virtualized
    ? virtual.getVirtualItems()
    : rows.map((_, index) => ({ key: index, index, start: index * LINE_HEIGHT }));

  let notice: string | undefined;
  if (blame.state === "loading") notice = t("forkExt.ideaGit.reading");
  else if (blame.state === "failed") notice = readFailure(t, blame.error ?? "");
  else if (blame.data === undefined) notice = t("forkExt.ideaGit.reading");
  else if (blame.data.truncated) notice = t("forkExt.ideaGit.blameTooLarge");
  else if (blame.data.binary) notice = t("forkExt.ideaGit.blameBinary");
  else if (rows.length === 0) notice = t("forkExt.ideaGit.blameEmpty");

  return (
    <section className="idea-git-blame" aria-label={t("forkExt.ideaGit.blameTitle")}>
      <div className="idea-git-diff-head">
        <span className="idea-git-ellipsis" title={path}>{basename(path)}</span>
        {onClose === undefined ? null : <button type="button" className="icon-btn" aria-label={t("forkExt.ideaGit.blameClose")} onClick={onClose}><Icon name="x" /></button>}
      </div>
      {notice !== undefined
        ? <p className="idea-git-note" role="status">{notice}</p>
        : (
          <div ref={setElement} className="idea-git-diff-scroll" tabIndex={0} role="list">
            <div className="idea-git-diff-body" style={{ height: virtualized ? virtual.getTotalSize() : rows.length * LINE_HEIGHT }}>
              {items.map(item => {
                const row = rows[item.index];
                if (row === undefined) return null;
                const { line, first } = row;
                const committed = !UNCOMMITTED.test(line.oid);
                const when = commitDateLabel(line.authoredAt, CLOCK_LOCALE[resolvedLanguage]);
                return (
                  <div key={item.key} className="idea-git-blame-line" role="listitem" data-first={first ? "" : undefined} style={{ top: item.start }}>
                    <span className="idea-git-diff-no">{line.number}</span>
                    {first ? (
                      committed
                        ? <button type="button" className="idea-git-blame-meta" title={`${line.summary}（${when.title}）`} onClick={() => onPickCommit(line.oid)}>{line.author} · {when.label} · {line.oid.slice(0, 8)}</button>
                        : <span className="idea-git-blame-meta" title={line.summary}>{t("forkExt.ideaGit.blameUncommitted")}</span>
                    ) : <span className="idea-git-blame-meta" aria-hidden="true" />}
                    {committed
                      ? <button type="button" className="idea-git-blame-text" title={t("forkExt.ideaGit.blameJump")} onClick={() => onPickCommit(line.oid)}>{line.text}</button>
                      : <span className="idea-git-blame-text">{line.text}</span>}
                  </div>
                );
              })}
            </div>
          </div>
        )}
    </section>
  );
}
