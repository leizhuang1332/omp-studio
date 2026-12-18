import { useState } from "react";
import type { GitFileChange, GitOperation, GitRepositoryReadModel, WorkspaceId } from "@omp-studio/client-contract";

import { hostErrorMessage } from "../../hostError";
import { useI18n } from "../../i18n";
import type { ClientStateSource } from "../../workbench/types";
import { gitExecute } from "../actions/gitExecute";

export type ChangeGroupId = "staged" | "unstaged" | "untracked";

/** 和上游 Git 面板一样的三组：已经暂存的、改了还没暂存的、还没跟踪的。 */
export function groupChanges(changes: readonly GitFileChange[]): readonly (readonly [id: ChangeGroupId, changes: readonly GitFileChange[]])[] {
  return [
    ["staged", changes.filter(change => change.index !== "unmodified")],
    ["unstaged", changes.filter(change => change.index === "unmodified" && change.worktree !== "unmodified" && change.worktree !== "untracked")],
    ["untracked", changes.filter(change => change.index === "unmodified" && change.worktree === "untracked")],
  ];
}

interface ChangesPaneProps {
  readonly client: ClientStateSource;
  readonly workspaceId: WorkspaceId | undefined;
  /** 这些更改属于哪个仓库：读模型和暂存、取消暂存、丢弃、提交都针对它（单元当前的操作目标 worktree）。 */
  readonly repositoryPath: string;
  readonly repository: GitRepositoryReadModel | undefined;
  /** 只有上游读取失败时才有值。 */
  readonly failed: string | undefined;
  /** 演示模式没有桌面桥：按钮画着但不能点。 */
  readonly enabled: boolean;
  /** 一项写操作成功之后：刷新分支树、提交日志和这里。 */
  readonly onChanged: () => void;
  /** 点了文件本身：在差异浮窗里打开它的差异。 */
  readonly onOpenFile?: ((change: GitFileChange, group: ChangeGroupId) => void) | undefined;
  /** 当前在差异浮窗里看的文件（`组:路径`），用来高亮这一行。 */
  readonly selected?: string | undefined;
}

const EMPTY: readonly GitFileChange[] = [];

/**
 * [fork] 未提交的更改：暂存、取消暂存、丢弃、提交（可以修改上一条提交）。
 * 全部经 actions/gitExecute.ts 交给上游；丢弃和上游一样带着工作区的版本号，仓库变了上游会拒绝。
 */
export function ChangesPane({ client, workspaceId, repositoryPath, repository, failed, enabled, onChanged, onOpenFile, selected }: ChangesPaneProps) {
  const { t } = useI18n();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  // 丢弃是不可撤销的：第一次点只是把这一行的按钮变成「确认丢弃」，再点一次才执行。
  const [armed, setArmed] = useState<string | undefined>(undefined);
  const changes = repository?.changes ?? EMPTY;
  const revision = repository?.revision;
  const canDiscard = enabled && !busy && revision !== undefined;

  /** 成功返回 true。失败的原因留在界面上。 */
  const run = async (operation: GitOperation): Promise<boolean> => {
    setBusy(true);
    setArmed(undefined);
    try {
      await gitExecute(client, workspaceId, repositoryPath, operation);
      setError(undefined);
      onChanged();
      return true;
    } catch (cause) {
      setError(hostErrorMessage(cause, String(cause)));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const commit = async (amend: boolean) => {
    // 提交成功了才清空说明；失败了说明还留着，改一改可以再提交。
    if (await run({ kind: "commit", message, amend })) setMessage("");
  };
  const staged = changes.some(change => change.index !== "unmodified");
  const canCommit = enabled && !busy && staged && message.trim() !== "";

  return (
    <div className="idea-git-changes-pane">
      <h3 className="idea-git-section-title">
        {t("forkExt.ideaGit.workTree")}
        {repository === undefined ? null : <span className="idea-git-detail">{changes.length}</span>}
        {repository?.branch === undefined ? null : <span className="idea-git-detail idea-git-ellipsis">{repository.branch}</span>}
      </h3>
      {failed === undefined ? null : <p className="idea-git-dialog-error" role="alert">{t("forkExt.ideaGit.readFailed", { message: failed })}</p>}
      {error === undefined ? null : <p className="idea-git-dialog-error" role="alert">{t("forkExt.ideaGit.actionFailed", { message: error })}</p>}
      <div className="idea-git-change-list" aria-label={t("forkExt.ideaGit.workTree")}>
        {repository !== undefined && changes.length === 0 ? <p className="idea-git-hint">{t("forkExt.ideaGit.cleanWorkTree")}</p> : null}
        {groupChanges(changes).map(([group, files]) => files.length === 0 ? null : (
          <div key={group} className="idea-git-change-group" role="group" aria-label={t(`forkExt.ideaGit.${group}`)}>
            <h4 className="idea-git-change-heading">{t(`forkExt.ideaGit.${group}`)}</h4>
            {files.map(change => (
              <div
                key={change.path}
                className="idea-git-change-row"
                data-group={group}
                data-conflicted={change.conflicted ? "" : undefined}
                data-selected={selected === `${group}:${change.path}` ? "" : undefined}
                data-clickable={onOpenFile === undefined ? undefined : ""}
                title={change.originalPath === undefined ? change.path : `${change.originalPath} → ${change.path}`}
                onClick={event => {
                  if (onOpenFile !== undefined && !(event.target instanceof Element && event.target.closest("button") !== null)) onOpenFile(change, group);
                }}
              >
                <span className="idea-git-label">{change.path}</span>
                {change.conflicted ? <span className="idea-git-detail">{t("forkExt.ideaGit.conflicted")}</span> : null}
                {group === "staged"
                  ? <button type="button" className="btn small ghost" disabled={!enabled || busy} onClick={() => void run({ kind: "unstage", paths: [change.path] })}>{t("forkExt.ideaGit.unstage")}</button>
                  : (
                    <>
                      <button type="button" className="btn small ghost" disabled={!enabled || busy} onClick={() => void run({ kind: "stage", paths: [change.path] })}>{t("forkExt.ideaGit.stage")}</button>
                      <button
                        type="button"
                        className={armed === change.path ? "btn small danger" : "btn small ghost"}
                        disabled={!canDiscard}
                        title={revision === undefined ? t("forkExt.ideaGit.noRevision") : undefined}
                        onClick={() => {
                          if (armed !== change.path) setArmed(change.path);
                          else void run({ kind: "discard", paths: [change.path], expectedRevision: revision ?? "" });
                        }}
                      >
                        {armed === change.path ? t("forkExt.ideaGit.discardConfirm") : t("forkExt.ideaGit.discard")}
                      </button>
                    </>
                  )}
              </div>
            ))}
          </div>
        ))}
      </div>
      <textarea
        className="input idea-git-commit-message"
        aria-label={t("forkExt.ideaGit.commitMessage")}
        placeholder={t("forkExt.ideaGit.commitMessage")}
        rows={3}
        value={message}
        disabled={!enabled || busy}
        onChange={event => setMessage(event.target.value)}
      />
      <div className="idea-git-commit-actions">
        <button type="button" className="btn small primary" disabled={!canCommit} onClick={() => void commit(false)}>{t("forkExt.ideaGit.commit")}</button>
        <button
          type="button"
          className="btn small outline"
          disabled={!canCommit || repository?.headOid === undefined}
          title={t("forkExt.ideaGit.amendHint")}
          onClick={() => void commit(true)}
        >
          {t("forkExt.ideaGit.amend")}
        </button>
      </div>
    </div>
  );
}
