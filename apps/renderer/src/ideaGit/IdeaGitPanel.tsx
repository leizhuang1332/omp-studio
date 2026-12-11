import { useCallback, useMemo, useState } from "react";
import type { WorkspaceId } from "@omp-studio/client-contract";

import type { MenuEntry } from "../fileBrowser/FileBrowserChrome";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import type { ClientStateSource } from "../workbench/types";
import { ActionDialog } from "./actions/ActionDialog";
import { ActionMenu } from "./actions/ActionMenu";
import { ActionsProvider, type ActionsApi } from "./actions/ActionsContext";
import { ACTIONS, type ActionContext, type ActionId } from "./actions/operations";
import { useGitAction } from "./actions/useGitAction";
import { BranchesPane } from "./branches/BranchesPane";
import { DetailsPane } from "./details/DetailsPane";
import { filterKey } from "./filters/filterState";
import { FilterBar } from "./filters/FilterBar";
import { useIdeaGitFilters } from "./filters/useIdeaGitFilters";
import { LogPane } from "./log/LogPane";
import { useIdeaGitLog } from "./log/useIdeaGitLog";
import { useIdeaGitRepository, type IdeaGitRepositoryState } from "./useIdeaGitRepository";
import "./ideaGit.css";

interface IdeaGitPanelProps {
  readonly client: ClientStateSource;
  readonly workspaceId: WorkspaceId | undefined;
  /** 当前工作区根目录；没有打开工作区时缺省。 */
  readonly repositoryRoot: string | undefined;
  readonly visible: boolean;
}

/** 工具栏下面一排操作菜单：不针对某个具体分支的操作。针对某个分支、标签、提交的操作在它们各自的行上。 */
const TOOLBAR_MENUS: readonly (readonly [menu: string, actions: readonly ActionId[]])[] = [
  ["branch", ["branchCreate"]],
  ["tag", ["tagCreate"]],
  ["remote", ["fetch", "pull", "push", "remoteAdd", "remoteSetUrl", "remoteRemove"]],
  ["stash", ["stashPush", "stashApply", "stashDrop"]],
];

const PROGRESS_LABEL: Record<NonNullable<ActionContext["inProgress"]>, string> = { merge: "inProgressMerge", rebase: "inProgressRebase", "cherry-pick": "inProgressCherry", revert: "inProgressRevert" };

/**
 * [fork] IdeaGit 面板：工具栏、操作菜单、过滤栏，下面左边分支树、中间提交日志、右边选中提交的详情（可以收起来给日志让地方）。
 * 写操作全部交给上游的写入口（actions/gitExecute.ts），成功后分支树、工作区、提交日志一起刷新。
 */
export function IdeaGitPanel({ client, workspaceId, repositoryRoot, visible }: IdeaGitPanelProps) {
  const { t } = useI18n();
  const { preview, marks } = usePreviewMode();
  const repository = useIdeaGitRepository(client, workspaceId, repositoryRoot, visible);
  const filter = useIdeaGitFilters();
  // 分支读出来才有仓库的指纹，提交日志跟着指纹和过滤器走。
  const log = useIdeaGitLog(repositoryRoot, repository.refs?.fingerprint, visible, filter.filters);
  // 选中的提交只属于选出它的那个仓库：换了工作区就当作没选，免得拿旧仓库的提交号去读新仓库（git 会报 bad object）。
  const [selection, setSelection] = useState<{ readonly root: string | undefined; readonly oid: string | undefined }>();
  const selected = selection !== undefined && selection.root === repositoryRoot ? selection.oid : undefined;
  const setSelected = useCallback((oid: string | undefined) => setSelection({ root: repositoryRoot, oid }), [repositoryRoot]);
  const [detailsOpen, setDetailsOpen] = useState(true);
  const action = useGitAction(client, workspaceId);
  const refreshAll = repository.refresh;
  // 在归属里点了一行：右栏换成那个提交；它不在已经取到的日志里（更早，或者被筛掉了）就按提交号筛出来。
  const jumpTo = (oid: string) => {
    setSelected(oid);
    if (!log.page?.commits.some(commit => commit.oid === oid)) { filter.clear(); filter.set("text", oid.slice(0, 12)); }
  };
  // 强推时拿它核对远程：每个远程分支现在指向的提交。
  const remoteOids = useMemo(() => Object.fromEntries((repository.refs?.remote ?? []).map(branch => [branch.name, branch.oid])), [repository.refs]);
  // 发起操作时仓库的样子：写操作带着它，上游据此拒绝已经过期的破坏性操作。
  const context: ActionContext = {
    currentBranch: repository.refs?.head.branch,
    headOid: repository.refs?.head.oid,
    revision: repository.workTree?.revision,
    inProgress: repository.workTree?.operation,
    remoteOids,
  };
  const api: ActionsApi = { open: action.open, enabled: !preview };
  const entriesOf = (ids: readonly ActionId[]): readonly MenuEntry[] => ids.map(id => ({ label: t(`forkExt.ideaGit.actions.${id}`), danger: ACTIONS[id].danger, run: () => action.open(id, "") }));
  const message: Record<IdeaGitRepositoryState, string> = {
    ready: "",
    loading: t("forkExt.ideaGit.loading"),
    "not-a-repository": t("forkExt.ideaGit.noRepository"),
    failed: t("forkExt.ideaGit.loadFailed", { message: repository.error ?? "" }),
    unavailable: t("forkExt.ideaGit.unavailable"),
  };
  const logMessage = log.state === "failed"
    ? t("forkExt.ideaGit.logFailed", { message: log.error ?? "" })
    : log.state === "ready"
      ? (filter.active ? t("forkExt.ideaGit.noMatches") : t("forkExt.ideaGit.noCommits"))
      : t("forkExt.ideaGit.loading");
  const progress = repository.workTree?.operation;
  return (
    <ActionsProvider api={api}>
      <div className="idea-git">
        <div className="idea-git-toolbar">
          <span className="idea-git-title">{t("forkExt.ideaGit.title")}</span>
          {preview && marks ? <span className="idea-git-demo">{t("common.demo")}</span> : null}
          <span className="idea-git-toolbar-tools">
            <button type="button" className="btn small outline" aria-pressed={detailsOpen} onClick={() => setDetailsOpen(value => !value)}>
              {t("forkExt.ideaGit.details")}
            </button>
            <button type="button" className="btn small outline" onClick={() => { refreshAll(); log.reload(); }} disabled={repository.state === "loading" || repository.state === "unavailable"}>
              {t("forkExt.ideaGit.refresh")}
            </button>
          </span>
        </div>
        {repository.refs ? (
          <>
            {preview ? null : (
              <div className="idea-git-actions" role="toolbar" aria-label={t("forkExt.ideaGit.actionsTitle")}>
                {TOOLBAR_MENUS.map(([name, ids]) => <ActionMenu key={name} label={t(`forkExt.ideaGit.menu.${name}`)} entries={entriesOf(ids)} />)}
              </div>
            )}
            <FilterBar
              refs={repository.refs}
              values={filter.values}
              active={filter.active}
              count={log.page?.commits.length}
              hasMore={log.page?.hasMore ?? false}
              onSet={filter.set}
              onClear={filter.clear}
            />
            {progress === undefined ? null : (
              <div className="idea-git-progress" role="status">
                <span>{t(`forkExt.ideaGit.${PROGRESS_LABEL[progress]}`)}</span>
                {preview ? null : (
                  <span className="idea-git-toolbar-tools">
                    <button type="button" className="btn small outline" onClick={() => action.open("continueOp", "")}>{t("forkExt.ideaGit.actions.continueOp")}</button>
                    <button type="button" className="btn small outline" onClick={() => action.open("abortOp", "")}>{t("forkExt.ideaGit.actions.abortOp")}</button>
                  </span>
                )}
              </div>
            )}
            {action.notice === undefined ? null : (
              <p className="idea-git-notice" role="status">
                <span>{action.notice}</span>
                <button type="button" className="btn small ghost" onClick={action.dismissNotice}>{t("forkExt.ideaGit.dismiss")}</button>
              </p>
            )}
            {/* 换了仓库：三栏里的滚动位置、选中的文件、看了一半的差异都作废。 */}
            <div key={repositoryRoot} className="idea-git-body" data-details={detailsOpen ? "" : undefined}>
              <BranchesPane refs={repository.refs} />
              {log.page && log.page.commits.length > 0
                // 换了过滤器就换一个列表：滚动位置回到顶部。
                ? <LogPane
                  key={filterKey(filter.filters)}
                  page={log.page}
                  refs={repository.refs}
                  loadingMore={log.loadingMore}
                  stalled={log.stalled}
                  loadMore={log.loadMore}
                  selected={selected}
                  onSelect={setSelected}
                />
                : <div className="empty" role="status"><p>{logMessage}</p></div>}
              {detailsOpen ? (
                <DetailsPane
                  client={client}
                  workspaceId={workspaceId}
                  repositoryRoot={repositoryRoot}
                  oid={selected}
                  visible={visible}
                  workTree={repository.workTree}
                  workTreeFailed={repository.workTreeFailed}
                  actionsEnabled={!preview}
                  onChanged={refreshAll}
                  onSelectCommit={jumpTo}
                  onShowChanges={() => setSelected(undefined)}
                />
              ) : null}
            </div>
          </>
        ) : <div className="empty" role="status"><p>{message[repository.state]}</p></div>}
        {action.dialog === undefined ? null : (
          <ActionDialog
            key={`${action.dialog.spec.id}:${action.dialog.target}`}
            request={action.dialog}
            running={action.running}
            error={action.error}
            onCancel={action.close}
            onConfirm={values => { void action.confirm(values, context, refreshAll); }}
          />
        )}
      </div>
    </ActionsProvider>
  );
}
