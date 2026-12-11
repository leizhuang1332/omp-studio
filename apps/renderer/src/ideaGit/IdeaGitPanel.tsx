import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { WorkspaceId } from "@omp-studio/client-contract";

import type { IdeaGitLogResult, IdeaGitLogView, IdeaGitRepositoryUnit, IdeaGitUnitRef } from "../../../desktop/src/idea-git-shared";
import type { MenuEntry } from "../fileBrowser/FileBrowserChrome";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import type { ClientStateSource } from "../workbench/types";
import { ActionDialog } from "./actions/ActionDialog";
import { ActionMenu } from "./actions/ActionMenu";
import { ActionsProvider, type ActionsApi } from "./actions/ActionsContext";
import { actionContext, ACTIONS, type ActionContext, type ActionId, type ActionRepository, type ActionTarget } from "./actions/operations";
import { useGitAction } from "./actions/useGitAction";
import { BranchesPane } from "./branches/BranchesPane";
import type { BranchGrouping } from "./branches/branchTree";
import { DetailsPane } from "./details/DetailsPane";
import { filterKey } from "./filters/filterState";
import { FilterBar } from "./filters/FilterBar";
import { useIdeaGitFilters } from "./filters/useIdeaGitFilters";
import { LogPane } from "./log/LogPane";
import { directoriesOf, type LogGrouping, type LogSelection } from "./log/logRows";
import { useIdeaGitLog } from "./log/useIdeaGitLog";
import { useIdeaGitRepositories, type IdeaGitRepositoriesState } from "./useIdeaGitRepositories";
import { useIdeaGitWorkTrees, type IdeaGitWorkTreeEntry } from "./useIdeaGitWorkTrees";
import { currentUnit, unitNames } from "./units";
import "./ideaGit.css";

interface IdeaGitPanelProps {
  readonly client: ClientStateSource;
  readonly workspaceId: WorkspaceId | undefined;
  /** 当前工作区根目录；没有打开工作区时缺省。 */
  readonly repositoryRoot: string | undefined;
  readonly visible: boolean;
}

/** 日志怎么看：合并成一条时间线；或者分段，按仓库、按目录分组。 */
type LogViewMode = "merged" | "repository" | "directory";

/** 只属于当前工作区的界面状态：换了工作区就当作没选、没折叠。 */
interface WorkspaceView {
  readonly root: string | undefined;
  /** 选中的提交：单元加提交号。 */
  readonly selection: LogSelection | undefined;
  /** 日志里折叠着的组：仓库标题行、目录标题行。 */
  readonly collapsed: ReadonlySet<string>;
  /** 仓库过滤里没勾的单元。 */
  readonly excluded: ReadonlySet<string>;
  /** 各单元自己选过的操作目标 worktree；没选过的用它自己的 `root`。 */
  readonly targets: ReadonlyMap<string, string>;
  /** 右栏「未提交的更改」看的是哪个单元；缺省是当前仓库。 */
  readonly changesUnit: string | undefined;
}

/** 工具栏下面一排操作菜单：不针对某个具体分支的操作。针对某个分支、标签、提交的操作在它们各自的行上。 */
const TOOLBAR_MENUS: readonly (readonly [menu: string, actions: readonly ActionId[]])[] = [
  ["branch", ["branchCreate"]],
  ["tag", ["tagCreate"]],
  ["remote", ["fetch", "pull", "push", "remoteAdd", "remoteSetUrl", "remoteRemove"]],
  ["stash", ["stashPush", "stashApply", "stashDrop"]],
];

const LOG_VIEWS: readonly (readonly [mode: LogViewMode, label: "viewMerged" | "viewSections" | "viewByDirectory"])[] = [
  ["merged", "viewMerged"], ["repository", "viewSections"], ["directory", "viewByDirectory"],
];

const PROGRESS_LABEL: Record<NonNullable<ActionContext["inProgress"]>, string> = { merge: "inProgressMerge", rebase: "inProgressRebase", "cherry-pick": "inProgressCherry", revert: "inProgressRevert" };

const NOTHING: ReadonlySet<string> = new Set();
const NO_TARGETS: ReadonlyMap<string, string> = new Map();

const freshView = (root: string | undefined): WorkspaceView => ({ root, selection: undefined, collapsed: NOTHING, excluded: NOTHING, targets: NO_TARGETS, changesUnit: undefined });

const toggled = (values: ReadonlySet<string>, value: string): ReadonlySet<string> => {
  const next = new Set(values);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
};

/** 日志里这个提交是不是已经取到了：分段视图里看它那个单元的那一段，合并视图里看提交说的是第几个仓库。 */
const isLoaded = (result: IdeaGitLogResult | undefined, units: readonly IdeaGitUnitRef[], selection: LogSelection): boolean => result?.sections.some(section =>
  section.page.commits.some(commit => commit.oid === selection.oid && (section.unit ?? units[commit.repository]?.key) === selection.unit)) ?? false;

/**
 * [fork] IdeaGit 面板：工具栏、操作菜单、过滤栏，下面左边分支树、中间提交日志、右边选中提交的详情（可以收起来给日志让地方）。
 * 一个工作区是若干个日志单元（adrs/007）：三个栏都认单元，日志可以合并成一条时间线，也可以分段；
 * 写操作全部交给上游的写入口（actions/gitExecute.ts），先选目标仓库，成功后分支树、工作区、提交日志一起刷新。
 */
export function IdeaGitPanel({ client, workspaceId, repositoryRoot, visible }: IdeaGitPanelProps) {
  const { t } = useI18n();
  const { preview, marks } = usePreviewMode();
  // `changed` 通道点名了单元（外面的提交、切分支、暂存）：未提交的更改跟着重读。工作区的读模型在下面才建，先占一个位置。
  const invalidateRef = useRef<() => void>(() => undefined);
  const changed = useCallback(() => invalidateRef.current(), []);
  const repositories = useIdeaGitRepositories(client, workspaceId, repositoryRoot, visible, changed);
  const action = useGitAction(client, workspaceId);
  const filter = useIdeaGitFilters();
  const [detailsOpen, setDetailsOpen] = useState(true);
  // 怎么看日志、分支怎么分组是使用者的偏好，换工作区也留着。
  const [mode, setMode] = useState<LogViewMode>("merged");
  const [branchGrouping, setBranchGrouping] = useState<BranchGrouping>("none");
  const [view, setView] = useState<WorkspaceView>(() => freshView(repositoryRoot));
  // 换了工作区就是换了一批仓库：上一个工作区里选中的提交、折叠、过滤都不带过去。
  const ui = view.root === repositoryRoot ? view : freshView(repositoryRoot);
  const update = useCallback((patch: Partial<WorkspaceView>) => setView(previous => ({ ...(previous.root === repositoryRoot ? previous : freshView(repositoryRoot)), ...patch })), [repositoryRoot]);

  const logView: IdeaGitLogView = mode === "merged" ? "merged" : "sections";
  const grouping: LogGrouping = mode === "directory" ? "directory" : "repository";
  const units = repositories.units;
  // 参与的单元：仓库过滤里勾中的那些，保持发现顺序。日志和分支面板只看它们。
  const participating = useMemo(() => units.filter(unit => !ui.excluded.has(unit.key)), [units, ui.excluded]);
  const byKey = useMemo(() => new Map(participating.map(unit => [unit.key, unit])), [participating]);
  const names = useMemo(() => unitNames(units), [units]);
  const current = useMemo(() => currentUnit(participating), [participating]);
  const targetOf = (unit: IdeaGitRepositoryUnit): string => ui.targets.get(unit.key) ?? unit.root;
  // 选中的提交只属于选出它的那个单元；那个单元已经不参与了（被仓库过滤筛掉）就当作没选。
  const selected = ui.selection !== undefined && byKey.has(ui.selection.unit) ? ui.selection : undefined;
  // 右栏「未提交的更改」看的是哪个单元：选了的那个，没有就当前仓库。
  const changesUnit = (ui.changesUnit === undefined ? undefined : byKey.get(ui.changesUnit)) ?? current;

  const unitRefs = useMemo(() => participating.map(unit => ({ key: unit.key, root: unit.root, commonDir: unit.commonDir })), [participating]);
  const fingerprints = useMemo(() => Object.fromEntries(participating.map(unit => [unit.key, unit.refs.fingerprint])), [participating]);
  // 分段视图里要了行的单元：展开着的，上级目录也没有折叠。
  const expanded = useMemo(() => participating
    .filter(unit => !ui.collapsed.has(unit.key) && !(grouping === "directory" ? directoriesOf(unit.path) : []).some(directory => ui.collapsed.has(directory.id)))
    .map(unit => unit.key), [participating, ui.collapsed, grouping]);
  // 日志跟着参与的单元和它们的指纹走；应答说有单元变了就让发现重读它们的引用。
  const log = useIdeaGitLog({ workspaceRoot: repositoryRoot, view: logView, units: unitRefs, fingerprints, expanded, filters: filter.filters, visible, onStale: repositories.reread });
  const commitCount = log.result?.sections.reduce((count, section) => count + section.page.commits.length, 0) ?? 0;
  const hasMore = log.result?.sections.some(section => section.page.hasMore) ?? false;

  // 各个入口打开操作时只说它落在哪些单元上；这里把单元换成候选仓库，`root` 取各单元当前的操作目标 worktree。
  const { open: openAction } = action;
  const open = useCallback((id: ActionId, target: string, targets: readonly ActionTarget[]) => {
    openAction(id, target, targets.flatMap(entry => {
      const unit = byKey.get(entry.unit);
      if (unit === undefined) return [];
      // 目标是提交号，而这个单元里它是另一个提交：这个仓库带上自己的提交号。
      return [{ key: unit.key, root: targetOf(unit), label: names.get(unit.key) ?? unit.label, preferred: entry.current === true, ...(entry.oid !== undefined && entry.oid !== target ? { target: entry.oid } : {}) }];
    }));
  }, [openAction, byKey, names, ui.targets]);
  const api = useMemo<ActionsApi>(() => ({ open, enabled: !preview }), [open, preview]);
  // 工具栏菜单里不针对具体分支的操作，候选是所有参与的单元，默认勾当前仓库。
  const toolbarTargets = useMemo(() => participating.map(unit => ({ unit: unit.key, current: unit.key === current?.key })), [participating, current]);
  const entriesOf = (ids: readonly ActionId[]): readonly MenuEntry[] => ids.map(id => ({ label: t(`forkExt.ideaGit.actions.${id}`), danger: ACTIONS[id].danger, run: () => open(id, "", toolbarTargets) }));

  // 对话框打开时给所有候选仓库读上游的读模型：版本号和进行中的操作从它来。
  const repositoryPaths = useMemo(() => [...new Set([
    ...(changesUnit === undefined ? [] : [targetOf(changesUnit)]),
    ...(action.dialog?.repositories ?? []).map(repository => repository.root),
  ])], [changesUnit, action.dialog, ui.targets]);
  const workTrees = useIdeaGitWorkTrees(client, workspaceId, repositoryPaths, visible);
  const states = useMemo<ReadonlyMap<string, IdeaGitWorkTreeEntry> | undefined>(() => {
    const repositories = action.dialog?.repositories;
    return repositories === undefined ? undefined : new Map(repositories.map(repository => [repository.key, workTrees.get(repository.root)]));
  }, [action.dialog, workTrees]);
  const contextOf = (repository: ActionRepository): ActionContext => actionContext(byKey.get(repository.key)?.refs, workTrees.get(repository.root).repository);

  const { reload: reloadRepositories, reread } = repositories;
  const { reload: reloadLog } = log;
  const { invalidate } = workTrees;
  useEffect(() => { invalidateRef.current = invalidate; }, [invalidate]);
  // 写操作之后（做成的、停在半路的都算）：重读日志和未提交的更改（硬性要求 17）。发现不用重做：做成的命令完成时上游已经发过
  // `git.repository.changed`，发现跟着重做了一次；没做成的命令不改引用，日志的应答会点名变了的单元。
  const afterWrite = useCallback(() => { reloadLog(); invalidate(); }, [reloadLog, invalidate]);
  // 在归属里点了一行：右栏换成那个提交，日志里把它那一段展开；它不在已经取到的日志里（更早，或者被筛掉了）就按提交号筛出来。
  const jumpTo = (selection: LogSelection) => {
    const unit = byKey.get(selection.unit);
    const hidden = [selection.unit, ...(unit === undefined || grouping !== "directory" ? [] : directoriesOf(unit.path)).map(directory => directory.id)];
    update({ selection, collapsed: new Set([...ui.collapsed].filter(id => !hidden.includes(id))) });
    if (!isLoaded(log.result, unitRefs, selection)) { filter.clear(); filter.set("text", selection.oid.slice(0, 12)); }
  };

  const message: Record<IdeaGitRepositoriesState, string> = {
    idle: t("forkExt.ideaGit.noRepositories"),
    ready: t("forkExt.ideaGit.noRepositories"),
    loading: t("forkExt.ideaGit.loading"),
    failed: t("forkExt.ideaGit.loadFailed", { message: repositories.error ?? "" }),
    unavailable: t("forkExt.ideaGit.unavailable"),
  };
  const emptyLog = filter.active || participating.length === 0 ? t("forkExt.ideaGit.noMatches") : t("forkExt.ideaGit.noCommits");
  const logMessage = log.state === "failed"
    ? t("forkExt.ideaGit.logFailed", { message: log.error ?? "" })
    : log.state === "ready" ? emptyLog : t("forkExt.ideaGit.loading");
  // 进行中的操作（合并、变基……）和「继续」「中止」都按右栏当前选中的仓库。
  const progressPath = changesUnit === undefined ? undefined : targetOf(changesUnit);
  const progress = progressPath === undefined ? undefined : workTrees.get(progressPath).repository?.operation;
  return (
    <ActionsProvider api={api}>
      <div className="idea-git">
        <div className="idea-git-toolbar">
          <span className="idea-git-title">{t("forkExt.ideaGit.title")}</span>
          {preview && marks ? <span className="idea-git-demo">{t("common.demo")}</span> : null}
          <span className="idea-git-toolbar-tools">
            {/* 只有一个单元时两种视图一样，不显示切换。 */}
            {participating.length > 1 ? (
              <span className="idea-git-views" role="group" aria-label={t("forkExt.ideaGit.viewTitle")}>
                {LOG_VIEWS.map(([value, label]) => (
                  <button key={value} type="button" className="btn small outline" aria-pressed={mode === value} onClick={() => setMode(value)}>{t(`forkExt.ideaGit.${label}`)}</button>
                ))}
              </span>
            ) : null}
            <button type="button" className="btn small outline" aria-pressed={detailsOpen} onClick={() => setDetailsOpen(value => !value)}>
              {t("forkExt.ideaGit.details")}
            </button>
            <button type="button" className="btn small outline" onClick={() => { reloadRepositories(); reloadLog(); invalidate(); }} disabled={repositories.state === "loading" || repositories.state === "unavailable"}>
              {t("forkExt.ideaGit.refresh")}
            </button>
          </span>
        </div>
        {units.length > 0 ? (
          <>
            {preview ? null : (
              <div className="idea-git-actions" role="toolbar" aria-label={t("forkExt.ideaGit.actionsTitle")}>
                {TOOLBAR_MENUS.map(([name, ids]) => <ActionMenu key={name} label={t(`forkExt.ideaGit.menu.${name}`)} entries={entriesOf(ids)} />)}
              </div>
            )}
            <FilterBar
              discovered={units}
              names={names}
              excluded={ui.excluded}
              units={participating}
              values={filter.values}
              active={filter.active || ui.excluded.size > 0}
              count={commitCount}
              hasMore={hasMore}
              onSet={filter.set}
              onExclude={(key, excluded) => update({ excluded: excluded ? new Set(ui.excluded).add(key) : new Set([...ui.excluded].filter(value => value !== key)) })}
              onClear={() => { filter.clear(); update({ excluded: NOTHING }); }}
            />
            {/* 发现没有找全时说一声。 */}
            {repositories.truncated ? <p className="idea-git-scan" role="status">{t("forkExt.ideaGit.scanTruncated")}</p> : null}
            {repositories.skipped > 0 ? <p className="idea-git-scan" role="status">{t("forkExt.ideaGit.scanSkipped", { count: repositories.skipped })}</p> : null}
            {repositories.state === "failed" && repositories.error !== undefined ? <p className="idea-git-scan" role="alert">{message.failed}</p> : null}
            {progress === undefined ? null : (
              <div className="idea-git-progress" role="status">
                <span>{t(`forkExt.ideaGit.${PROGRESS_LABEL[progress]}`)}</span>
                {preview || changesUnit === undefined ? null : (
                  <span className="idea-git-toolbar-tools">
                    <button type="button" className="btn small outline" onClick={() => open("continueOp", "", [{ unit: changesUnit.key }])}>{t("forkExt.ideaGit.actions.continueOp")}</button>
                    <button type="button" className="btn small outline" onClick={() => open("abortOp", "", [{ unit: changesUnit.key }])}>{t("forkExt.ideaGit.actions.abortOp")}</button>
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
            {/* 换了工作区：三栏里的滚动位置、选中的文件、看了一半的差异都作废。 */}
            <div key={repositoryRoot ?? ""} className="idea-git-body" data-details={detailsOpen ? "" : undefined}>
              <BranchesPane units={participating} grouping={branchGrouping} onGrouping={setBranchGrouping} />
              {log.result !== undefined && commitCount > 0
                // 换了过滤器、换了参与的仓库就换一个列表：滚动位置回到顶部。
                ? <LogPane
                  key={`${filterKey(filter.filters)}:${[...ui.excluded].sort().join(",")}`}
                  view={logView}
                  grouping={grouping}
                  units={participating}
                  sections={log.result.sections}
                  collapsed={ui.collapsed}
                  onToggle={id => update({ collapsed: toggled(ui.collapsed, id) })}
                  loadingMore={log.loadingMore}
                  stalled={log.stalled}
                  loadMore={log.loadMore}
                  selected={selected}
                  onSelect={selection => update({ selection })}
                  onTarget={(unit, root) => update({ targets: new Map(ui.targets).set(unit, root) })}
                  targets={ui.targets}
                />
                : <div className="empty" role="status"><p>{logMessage}</p></div>}
              {detailsOpen ? (
                <DetailsPane
                  client={client}
                  workspaceId={workspaceId}
                  units={participating}
                  targets={ui.targets}
                  selection={selected}
                  changesUnit={changesUnit?.key}
                  onChangesUnit={key => update({ changesUnit: key })}
                  visible={visible}
                  workTrees={workTrees}
                  actionsEnabled={!preview}
                  onChanged={afterWrite}
                  onSelectCommit={jumpTo}
                  onShowChanges={() => update({ selection: undefined })}
                />
              ) : null}
            </div>
          </>
        ) : <div className="empty" role="status"><p>{message[repositories.state]}</p></div>}
        {action.dialog === undefined ? null : (
          <ActionDialog
            key={`${action.dialog.spec.id}:${action.dialog.target}:${action.dialog.repositories.map(repository => repository.key).join(",")}`}
            request={action.dialog}
            running={action.running}
            results={action.results}
            states={states}
            onCancel={action.close}
            onConfirm={(values, repositories) => { void action.confirm(values, repositories, contextOf, afterWrite); }}
          />
        )}
      </div>
    </ActionsProvider>
  );
}
