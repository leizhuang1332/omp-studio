import { useI18n } from "../../i18n";

/** IdeaGit 自己保留状态徽章：IdeaGit 不 import 上游 Git 面板（architecture.md 禁止项 1）。 */
export type IdeaGitTreeStatus = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted";

const STATUS_META = {
  modified: { letter: "M", className: "m", zh: "已修改", en: "Modified" },
  added: { letter: "A", className: "a", zh: "已暂存新增", en: "Staged addition" },
  deleted: { letter: "D", className: "d", zh: "已删除", en: "Deleted" },
  renamed: { letter: "R", className: "r", zh: "已重命名", en: "Renamed" },
  untracked: { letter: "U", className: "u", zh: "未跟踪", en: "Untracked" },
  conflicted: { letter: "!", className: "x", zh: "存在冲突", en: "Conflicted" },
} as const satisfies Record<IdeaGitTreeStatus, { letter: string; className: string; zh: string; en: string }>;

export function IdeaGitStatusBadge({ status }: { status: IdeaGitTreeStatus | undefined }) {
  const { resolvedLanguage } = useI18n();
  if (!status) return null;
  const meta = STATUS_META[status];
  return (
    <span className={`fstat ${meta.className}`}>
      <span aria-hidden="true">{meta.letter}</span>
      <span className="sr-only"> {meta[resolvedLanguage]}</span>
    </span>
  );
}
