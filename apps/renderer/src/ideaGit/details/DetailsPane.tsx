import { useMemo, useState } from "react";
import type { WorkspaceId } from "@omp-studio/client-contract";

import type { IdeaGitChange, IdeaGitDiff, IdeaGitRepositoryUnit } from "../../../../desktop/src/idea-git-shared";
import { AppSelect } from "../../AppSelect";
import type { MenuEntry } from "../../fileBrowser/FileBrowserChrome";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";
import type { ClientStateSource } from "../../workbench/types";
import { ActionMenu } from "../actions/ActionMenu";
import { useActions } from "../actions/ActionsContext";
import type { ActionId } from "../actions/operations";
import { BlameView } from "../blame/BlameView";
import { ChangesPane } from "../changes/ChangesPane";
import { commitDateLabel } from "../log/commitDate";
import type { LogSelection } from "../log/logRows";
import { currentUnit, unitNames } from "../units";
import type { IdeaGitWorkTrees } from "../useIdeaGitWorkTrees";
import { ChangesTree } from "./ChangesTree";
import { DiffView } from "./DiffView";
import { readFailure, useIdeaGitBlame, useIdeaGitDetails, useIdeaGitDiff, type IdeaGitQueryRead } from "./useIdeaGitQuery";

const CLOCK_LOCALE = { zh: "zh-CN", en: "en-US" } as const;
const NO_CHANGES: readonly IdeaGitChange[] = [];
/** 针对选中的提交能做的操作；重置会丢提交，所以是危险操作。 */
const COMMIT_ACTIONS: readonly ActionId[] = ["branchCreate", "tagCreate", "checkout", "reset", "cherryPick", "revert", "rebase"];
const NO_DIFF: IdeaGitQueryRead<IdeaGitDiff> = { state: "idle", data: undefined, error: undefined };

export interface DetailsPaneProps {
  readonly client: ClientStateSource;
  readonly workspaceId: WorkspaceId | undefined;
  /** 参与的单元，保持发现顺序：选中提交所属的单元从这里找；没有选中提交时在这里选一个看它的未提交更改。 */
  readonly units: readonly IdeaGitRepositoryUnit[];
  /** 各单元当前的操作目标 worktree。 */
  readonly targets: ReadonlyMap<string, string>;
  /** 选中的提交（单元加提交号）；没有时显示未提交的更改。 */
  readonly selection: LogSelection | undefined;
  /** 右栏「未提交的更改」看的是哪个单元；缺省是当前仓库。 */
  readonly changesUnit: string | undefined;
  readonly onChangesUnit: (key: string) => void;
  readonly visible: boolean;
  /** 各个仓库的上游读模型。 */
  readonly workTrees: IdeaGitWorkTrees;
  /** 演示模式没有桌面桥，写操作不开放。 */
  readonly actionsEnabled: boolean;
  /** 一项写操作成功之后：刷新分支树、提交日志和未提交的更改。 */
  readonly onChanged: () => void;
  /** 在归属里点了一行：日志跳到写下它的提交，带着它在哪个单元里。 */
  readonly onSelectCommit: (selection: LogSelection) => void;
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

interface UncommittedProps {
  readonly client: ClientStateSource;
  readonly workspaceId: WorkspaceId | undefined;
  /** 看的是哪个单元；一个参与的单元都没有时缺省。 */
  readonly unit: IdeaGitRepositoryUnit | undefined;
  /** 参与的单元，保持发现顺序：多于一个时出现仓库选择。 */
  readonly units: readonly IdeaGitRepositoryUnit[];
  readonly repositoryPath: string | undefined;
  readonly onChangesUnit: (key: string) => void;
  readonly visible: boolean;
  readonly workTrees: IdeaGitWorkTrees;
  readonly actionsEnabled: boolean;
  readonly onChanged: () => void;
  readonly onSelectCommit: (selection: LogSelection) => void;
}

/**
 * 没有选中提交时的右栏：某个仓库的未提交更改（adrs/007）。读写都针对这个单元当前的操作目标 worktree：
 * 读模型是 `git.repository.get` 带仓库目录，暂存、取消暂存、丢弃、提交和归属也都带着它。换了仓库，看了一半的归属作废。
 */
function UncommittedChanges({ client, workspaceId, unit, units, repositoryPath, onChangesUnit, visible, workTrees, actionsEnabled, onChanged, onSelectCommit }: UncommittedProps) {
  const { t } = useI18n();
  const names = useMemo(() => unitNames(units), [units]);
  const [blamed, setBlamed] = useState<string | undefined>(undefined);
  const workTree = repositoryPath === undefined ? undefined : workTrees.get(repositoryPath);
  const blame = useIdeaGitBlame(repositoryPath, blamed, undefined, visible && blamed !== undefined);
  return (
    <div className="idea-git-details idea-git-uncommitted">
      {units.length > 1 ? (
        <div className="idea-git-uncommitted-head">
          <AppSelect className="select" aria-label={t("forkExt.ideaGit.repository")} value={unit?.key ?? ""} onChange={event => onChangesUnit(event.target.value)}>
            {units.map(candidate => <option key={candidate.key} value={candidate.key}>{names.get(candidate.key) ?? candidate.label}</option>)}
          </AppSelect>
        </div>
      ) : null}
      {unit === undefined ? (
        <p className="idea-git-hint" role="status">{t("forkExt.ideaGit.noRepositories")}</p>
      ) : (
        <>
          {/* 还没读到读模型时先说一声，不显示「工作区是干净的」。 */}
          {workTree?.repository === undefined && workTree?.state === "loading" ? <p className="idea-git-hint" role="status">{t("forkExt.ideaGit.reading")}</p> : null}
          <ChangesPane
            client={client}
            workspaceId={workspaceId}
            repositoryPath={repositoryPath ?? unit.root}
            repository={workTree?.repository}
            failed={workTree?.state === "failed" ? workTree.error : undefined}
            enabled={actionsEnabled}
            onChanged={onChanged}
            onBlame={setBlamed}
          />
          {blamed === undefined ? null : (
            <BlameView path={blamed} blame={blame} onPickCommit={oid => onSelectCommit({ unit: unit.key, oid })} onClose={() => setBlamed(undefined)} />
          )}
        </>
      )}
    </div>
  );
}

/**
 * [fork] 右栏：选中提交的说明、变更文件和针对它的操作；点文件在下面看差异或逐行归属。
 * 选中的提交是「单元 + 提交号」：详情、差异、归属都用那个单元的根目录去读（从哪个 worktree 读都一样），操作也只落在那个单元上。
 * 没有选中提交时是未提交的更改，每一行可以点「归属」。
 * 选中的文件记着是哪个提交的：换了提交就不再选中。
 */
export function DetailsPane({ client, workspaceId, units, targets, selection, changesUnit, onChangesUnit, visible, workTrees, actionsEnabled, onChanged, onSelectCommit, onShowChanges }: DetailsPaneProps) {
  const { t, resolvedLanguage } = useI18n();
  const actions = useActions();
  const names = useMemo(() => unitNames(units), [units]);
  // 选中的提交所属的单元；它已经不参与了（被仓库过滤筛掉）就当作没有选中。
  const selectedUnit = selection?.unit;
  const selected = selectedUnit === undefined ? undefined : units.find(unit => unit.key === selectedUnit);
  const oid = selected === undefined ? undefined : selection?.oid;
  const repositoryRoot = selected?.root;
  const details = useIdeaGitDetails(repositoryRoot, oid, visible);
  const [picked, setPicked] = useState<Picked | undefined>(undefined);
  const change = picked !== undefined && picked.oid === oid ? picked : undefined;
  const diff = useIdeaGitDiff(repositoryRoot, oid, change?.view === "diff" ? change.path : undefined, change?.oldPath, visible);
  const blame = useIdeaGitBlame(repositoryRoot, change?.view === "blame" ? change.path : undefined, oid, visible && change?.view === "blame");
  // 未提交的更改看哪个仓库：选了的那个，没有就当前仓库。读写都落在它当前的操作目标 worktree 上。
  const changes = (changesUnit === undefined ? undefined : units.find(unit => unit.key === changesUnit)) ?? currentUnit(units);

  if (selected === undefined) {
    return (
      <UncommittedChanges
        key={changes?.key ?? ""}
        client={client}
        workspaceId={workspaceId}
        unit={changes}
        units={units}
        repositoryPath={changes === undefined ? undefined : targets.get(changes.key) ?? changes.root}
        onChangesUnit={onChangesUnit}
        visible={visible}
        workTrees={workTrees}
        actionsEnabled={actionsEnabled}
        onChanged={onChanged}
        onSelectCommit={onSelectCommit}
      />
    );
  }

  const data = details.data;
  const when = data === undefined ? "" : commitDateLabel(data.authoredAt, CLOCK_LOCALE[resolvedLanguage]).title;
  // 提交行上的操作只落在提交所属的那个单元上。
  const commitActions: readonly MenuEntry[] = COMMIT_ACTIONS.map(id => ({ label: t(`forkExt.ideaGit.actions.${id}`), danger: id === "reset", run: () => { if (data !== undefined) actions?.open(id, data.oid, [{ unit: selected.key }]); } }));
  const viewAs = (view: Picked["view"]) => change === undefined ? undefined : () => setPicked({ ...change, view });
  return (
    <div className="idea-git-details">
      {data === undefined ? (
        <p className="idea-git-hint" role="status">
          {details.state === "failed" ? readFailure(t, details.error ?? "") : t("forkExt.ideaGit.reading")}
        </p>
      ) : (
        <header className="idea-git-details-head">
          {/* 参与的单元多于一个时写明这个提交属于哪个仓库。 */}
          {units.length > 1 ? <div className="idea-git-details-repository"><Icon name="worktree" /><span className="idea-git-ellipsis" title={selected.path}>{names.get(selected.key) ?? selected.label}</span></div> : null}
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
          : <BlameView path={change.path} blame={blame} onPickCommit={oid => onSelectCommit({ unit: selected.key, oid })} />}
      </div>
    </div>
  );
}
