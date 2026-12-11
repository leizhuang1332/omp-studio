import { useState } from "react";
import type { GitRepositoryReadModel, WorkspaceId } from "@omp-studio/client-contract";

import type { IdeaGitChange } from "../../../../desktop/src/idea-git-shared";
import type { MenuEntry } from "../../fileBrowser/FileBrowserChrome";
import { useI18n } from "../../i18n";
import type { ClientStateSource } from "../../workbench/types";
import { ActionMenu } from "../actions/ActionMenu";
import { useActions } from "../actions/ActionsContext";
import type { ActionId } from "../actions/operations";
import { BlameView } from "../blame/BlameView";
import { ChangesPane } from "../changes/ChangesPane";
import { commitDateLabel } from "../log/commitDate";
import { ChangesTree } from "./ChangesTree";
import { DiffView } from "./DiffView";
import { readFailure, useIdeaGitBlame, useIdeaGitDetails, useIdeaGitDiff } from "./useIdeaGitQuery";

const CLOCK_LOCALE = { zh: "zh-CN", en: "en-US" } as const;
const NO_CHANGES: readonly IdeaGitChange[] = [];
/** 针对选中的提交能做的操作；重置会丢提交，所以是危险操作。 */
const COMMIT_ACTIONS: readonly ActionId[] = ["branchCreate", "tagCreate", "checkout", "reset", "cherryPick", "revert", "rebase"];
const NO_DIFF: Parameters<typeof DiffView>[0]["diff"] = { state: "idle", data: undefined, error: undefined };

export interface DetailsPaneProps {
  readonly client: ClientStateSource;
  readonly workspaceId: WorkspaceId | undefined;
  readonly repositoryRoot: string | undefined;
  /** 选中的提交；没有选中时显示未提交的更改。 */
  readonly oid: string | undefined;
  readonly visible: boolean;
  /** 上游的工作区读模型：没有选中提交时显示的就是它。 */
  readonly workTree: GitRepositoryReadModel | undefined;
  readonly workTreeFailed: string | undefined;
  /** 演示模式没有桌面桥，写操作不开放。 */
  readonly actionsEnabled: boolean;
  /** 一项写操作成功之后：刷新分支树、提交日志和未提交的更改。 */
  readonly onChanged: () => void;
  /** 在归属里点了一行：日志跳到写下它的提交。 */
  readonly onSelectCommit: (oid: string) => void;
  /** 回到未提交的更改：日志里不再选中提交。 */
  readonly onShowChanges: () => void;
}

/** 选中的文件，和它在右栏下面用哪种方式看。 */
interface Picked {
  readonly oid: string;
  readonly path: string;
  readonly oldPath: string | undefined;
  readonly view: "diff" | "blame";
}

/**
 * [fork] 右栏：选中提交的说明、变更文件和针对它的操作；点文件在下面看差异或逐行归属。
 * 没有选中提交时是未提交的更改，每一行可以点「归属」。
 * 选中的文件记着是哪个提交的：换了提交就不再选中。
 */
export function DetailsPane({ client, workspaceId, repositoryRoot, oid, visible, workTree, workTreeFailed, actionsEnabled, onChanged, onSelectCommit, onShowChanges }: DetailsPaneProps) {
  const { t, resolvedLanguage } = useI18n();
  const actions = useActions();
  const details = useIdeaGitDetails(repositoryRoot, oid, visible);
  const [picked, setPicked] = useState<Picked | undefined>(undefined);
  const [blamed, setBlamed] = useState<string | undefined>(undefined);
  const change = picked !== undefined && picked.oid === oid ? picked : undefined;
  // 提交里选中的文件看归属时用它；没选中提交时看的是工作区里点过「归属」的那个文件。
  const blamePath = change?.view === "blame" ? change.path : oid === undefined ? blamed : undefined;
  const diff = useIdeaGitDiff(repositoryRoot, oid, change?.view === "diff" ? change.path : undefined, change?.oldPath, visible);
  const blame = useIdeaGitBlame(repositoryRoot, blamePath, oid, visible && blamePath !== undefined);

  if (oid === undefined) {
    return (
      <div className="idea-git-details idea-git-uncommitted">
        <ChangesPane client={client} workspaceId={workspaceId} repository={workTree} failed={workTreeFailed} enabled={actionsEnabled} onChanged={onChanged} onBlame={setBlamed} />
        {blamed === undefined ? null : <BlameView path={blamed} blame={blame} onPickCommit={onSelectCommit} onClose={() => setBlamed(undefined)} />}
      </div>
    );
  }

  const data = details.data;
  const when = data === undefined ? "" : commitDateLabel(data.authoredAt, CLOCK_LOCALE[resolvedLanguage]).title;
  const commitActions: readonly MenuEntry[] = COMMIT_ACTIONS.map(id => ({ label: t(`forkExt.ideaGit.actions.${id}`), danger: id === "reset", run: () => { if (data !== undefined) actions?.open(id, data.oid); } }));
  const viewAs = (view: Picked["view"]) => change === undefined ? undefined : () => setPicked({ ...change, view });
  return (
    <div className="idea-git-details">
      {data === undefined ? (
        <p className="idea-git-hint" role="status">
          {details.state === "failed" ? readFailure(t, details.error ?? "") : t("forkExt.ideaGit.reading")}
        </p>
      ) : (
        <header className="idea-git-details-head">
          <div className="idea-git-details-meta">
            <span className="idea-git-hash">{data.oid.slice(0, 10)}</span>
            <span title={data.authorEmail}>{data.author}</span>
            <span title={`${when}（作者 ${data.author} <${data.authorEmail}>，提交者 ${data.committer} ${data.committedAt}）`}>{when}</span>
            {actions === undefined ? null : <ActionMenu className="btn small ghost" label={t("forkExt.ideaGit.commitActions")} entries={commitActions} />}
            <button type="button" className="btn small ghost" onClick={onShowChanges}>{t("forkExt.ideaGit.workTree")}</button>
          </div>
          <pre className="idea-git-details-message" title={data.message}>{data.message}</pre>
        </header>
      )}
      <section className="idea-git-changes" aria-label={t("forkExt.ideaGit.changes")}>
        <h3 className="idea-git-section-title">
          {t("forkExt.ideaGit.changes")}
          {data === undefined ? null : <span className="idea-git-detail">{data.changes.length}</span>}
        </h3>
        {data === undefined ? null : (
          <ChangesTree
            changes={data.changes.length > 0 ? data.changes : NO_CHANGES}
            selected={change?.path}
            onSelect={entry => setPicked({ oid: data.oid, path: entry.path, oldPath: entry.oldPath, view: "diff" })}
          />
        )}
      </section>
      <div className="idea-git-file">
        {change === undefined ? null : (
          <div className="idea-git-file-tabs" role="tablist" aria-label={t("forkExt.ideaGit.fileView")}>
            <button type="button" role="tab" className="idea-git-file-tab" aria-selected={change.view === "diff"} onClick={viewAs("diff")}>{t("forkExt.ideaGit.diffTab")}</button>
            <button type="button" role="tab" className="idea-git-file-tab" aria-selected={change.view === "blame"} onClick={viewAs("blame")}>{t("forkExt.ideaGit.blame")}</button>
          </div>
        )}
        {change === undefined || change.view === "diff"
          ? <DiffView path={change?.path} oldPath={change?.oldPath} diff={change === undefined ? NO_DIFF : diff} />
          : <BlameView path={change.path} blame={blame} onPickCommit={onSelectCommit} />}
      </div>
    </div>
  );
}
