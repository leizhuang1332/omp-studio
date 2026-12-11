import { useMemo, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { IdeaGitDiff } from "../../../../desktop/src/idea-git-shared";
import { useI18n } from "../../i18n";
import { parseDiff } from "./parseDiff";
import { readFailure, type IdeaGitQueryRead } from "./useIdeaGitQuery";

const LINE_HEIGHT = 20;
/** 超过这么多行才只画看得到的；更少的直接全部画出来（关掉虚拟列表它一行也不画）。 */
const VIRTUAL_AFTER = 300;
const MARK: Record<string, string> = { add: "+", delete: "−", context: "" };

interface DiffViewProps {
  /** 选中的文件；没有选中时缺省。 */
  readonly path: string | undefined;
  readonly oldPath: string | undefined;
  readonly diff: IdeaGitQueryRead<IdeaGitDiff>;
}

const basename = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** 改名前后共有的目录不重复写，从第一个不同的目录开始写，例如 `old/src/index.ts → new/src/index.ts`。 */
function renameLabel(oldPath: string, path: string): string {
  const before = oldPath.split("/");
  const after = path.split("/");
  let shared = 0;
  while (shared < before.length - 1 && shared < after.length - 1 && before[shared] === after[shared]) shared += 1;
  return `${before.slice(shared).join("/")} → ${after.slice(shared).join("/")}`;
}

/** [fork] 选中文件的差异：统一差异，一行一行画，旧、新行号在左边。 */
export function DiffView({ path, oldPath, diff }: DiffViewProps) {
  const { t } = useI18n();
  const lines = useMemo(() => parseDiff(diff.data?.text ?? ""), [diff.data]);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const virtual = useVirtualizer({ count: lines.length, getScrollElement: () => element, estimateSize: () => LINE_HEIGHT, overscan: 16, getItemKey: (index: number) => index });
  const virtualized = lines.length > VIRTUAL_AFTER;
  const items = virtualized
    ? virtual.getVirtualItems()
    : lines.map((_, index) => ({ key: index, index, start: index * LINE_HEIGHT }));

  let notice: string | undefined;
  if (path === undefined) notice = t("forkExt.ideaGit.selectFile");
  else if (diff.state === "loading") notice = t("forkExt.ideaGit.reading");
  else if (diff.state === "failed") notice = readFailure(t, diff.error ?? "");
  else if (diff.data === undefined) notice = t("forkExt.ideaGit.selectFile");
  else if (diff.data.truncated) notice = t("forkExt.ideaGit.diffTooLarge");
  else if (diff.data.binary) notice = t("forkExt.ideaGit.binaryDiff");
  else if (lines.length === 0) notice = t("forkExt.ideaGit.noTextChanges");

  return (
    <section className="idea-git-diff" aria-label={t("forkExt.ideaGit.diffTitle")}>
      <div className="idea-git-diff-head" title={path}>
        {path === undefined ? null : oldPath === undefined ? basename(path) : renameLabel(oldPath, path)}
      </div>
      {notice !== undefined
        ? <p className="idea-git-note" role="status">{notice}</p>
        : (
          <div ref={setElement} className="idea-git-diff-scroll" tabIndex={0}>
            <div className="idea-git-diff-body" style={{ height: virtualized ? virtual.getTotalSize() : lines.length * LINE_HEIGHT }}>
              {items.map(item => {
                const line = lines[item.index];
                if (line === undefined) return null;
                return (
                  <div key={item.key} className="idea-git-diff-line" data-kind={line.kind} style={{ top: item.start }}>
                    <span className="idea-git-diff-no">{line.oldNumber ?? ""}</span>
                    <span className="idea-git-diff-no">{line.newNumber ?? ""}</span>
                    <span className="idea-git-diff-mark">{MARK[line.kind] ?? ""}</span>
                    <span className={line.kind === "hunk" ? "idea-git-diff-text idea-git-diff-hunk" : "idea-git-diff-text"}>{line.text}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
    </section>
  );
}
