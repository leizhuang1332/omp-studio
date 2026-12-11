import { useMemo, useState, type CSSProperties, type MouseEvent } from "react";
import type { IdeaGitRepositoryUnit } from "../../../../desktop/src/idea-git-shared";
import { AppSelect } from "../../AppSelect";
import { MenuEntries, Popover, type BrowserMenuEntry } from "../../fileBrowser/FileBrowserChrome";
import { Icon, type IconName } from "../../icons";
import { useI18n } from "../../i18n";
import { useActions, type ActionsApi } from "../actions/ActionsContext";
import { ACTIONS, type ActionId, type ActionTarget } from "../actions/operations";
import { unitNames } from "../units";
import { branchLabel, buildBranchTree, type BranchGrouping, type BranchLeaf, type BranchOrigin, type BranchTreeNode } from "./branchTree";

interface BranchesPaneProps {
  /** 参与的单元，保持发现顺序。 */
  readonly units: readonly IdeaGitRepositoryUnit[];
  readonly grouping: BranchGrouping;
  readonly onGrouping: (grouping: BranchGrouping) => void;
}

interface Picked {
  readonly kind: "local" | "remote" | "tag";
  /** 完整的名字：`feat/zoom`、`origin/main`、`v1`。 */
  readonly name: string;
  /** 它落在哪些单元里，各自的提交号和是不是当前分支。 */
  readonly repositories: readonly BranchOrigin[];
  readonly anchor: HTMLElement;
}

interface TreeProps {
  readonly node: BranchTreeNode;
  readonly depth: number;
  readonly icon: IconName;
  readonly pick: ((event: MouseEvent<HTMLButtonElement>, leaf: BranchLeaf) => void) | undefined;
}

/** 叶子之外的节点都是一个能折叠的标题：文件夹、远程、仓库、目录。 */
const GROUP_ICONS: Record<Exclude<BranchTreeNode["kind"], "leaf">, IconName | undefined> = { folder: undefined, remote: undefined, repository: "worktree", directory: "folder" };

function TreeNode({ node, depth, icon, pick }: TreeProps) {
  const [open, setOpen] = useState(true);
  // 缩进用的深度不是一个标准的样式属性，所以断言一次。
  const indent = { "--idea-git-depth": depth } as CSSProperties;
  if (node.kind === "leaf") {
    const mark = <><Icon name={icon} /><span className="idea-git-label">{node.label}</span>{node.detail ? <span className="idea-git-detail">{node.detail}</span> : null}</>;
    // 能做写操作时，分支那一行是一个按钮：点开针对它的菜单。演示模式和单独测试时就是普通的一行。
    return pick === undefined ? (
      <div className="idea-git-row" data-current={node.current ? "" : undefined} style={indent}>{mark}</div>
    ) : (
      <button type="button" className="idea-git-row idea-git-folder" data-current={node.current ? "" : undefined} style={indent} onClick={event => pick(event, node)}>{mark}</button>
    );
  }
  const label = node.kind === "remote" ? node.remote : node.label;
  const groupIcon = GROUP_ICONS[node.kind];
  return (
    <>
      <button type="button" className="idea-git-row idea-git-folder" aria-expanded={open} style={indent} onClick={() => setOpen(value => !value)}>
        <Icon name={open ? "chevron-d" : "chevron-r"} />
        {groupIcon === undefined ? null : <Icon name={groupIcon} />}
        <span className="idea-git-label">{label}</span>
      </button>
      {open ? node.children.map((child, index) => <TreeNode key={`${branchLabel(child)}:${index}`} node={child} depth={depth + 1} icon={icon} pick={pick} />) : null}
    </>
  );
}

/** 针对一个分支、远程分支或标签能做的操作。当前分支不能切换、合并、变基到自己，也不能删。 */
function entriesFor(picked: Picked, label: (id: ActionId) => string, hint: string, open: ActionsApi["open"]): readonly BrowserMenuEntry[] {
  // 同名的引用在各个仓库里可以指向不同的提交：目标是提交号的操作（在提交上建标签）带上每个仓库自己的提交号（adrs/007）；
  // 按名字做的操作（删标签）只说落在哪些仓库，不带提交号——带了面板会把提交号当成标签名。
  const named: readonly ActionTarget[] = picked.repositories.map(repository => ({ unit: repository.unit }));
  const targets: readonly ActionTarget[] = picked.kind === "tag"
    ? picked.repositories.map(repository => ({ unit: repository.unit, oid: repository.oid }))
    : picked.repositories.map(repository => ({ unit: repository.unit, current: repository.current }));
  const item = (id: ActionId, target = picked.name, blocked = false, aim = targets): BrowserMenuEntry => ({ label: label(id), danger: ACTIONS[id].danger, disabled: blocked ? hint : undefined, run: () => open(id, target, aim) });
  // 任一仓库里它是当前分支，就不能切换、合并、变基到它，也不能删。
  const current = picked.repositories.some(repository => repository.current);
  if (picked.kind === "tag") return [item("tagCreate", picked.repositories[0]?.oid ?? ""), "sep", item("tagDelete", picked.name, false, named)];
  if (picked.kind === "remote") return [item("branchCheckoutRemote"), item("merge", picked.name, current), item("rebase", picked.name, current)];
  return [
    item("branchSwitch", picked.name, current),
    item("branchCreate"),
    item("merge", picked.name, current),
    item("rebase", picked.name, current),
    "sep",
    item("branchRename"),
    item("branchDelete", picked.name, current),
  ];
}

/**
 * [fork] 左栏：本地分支、按远程分组的远程分支、标签，若干个日志单元的引用叠在一起（adrs/007）。
 * 不分组时同名的分支是一个节点，带着它在哪些仓库里；也可以按仓库、按目录分组。分组方式在标题旁选。
 * 当前分支高亮；分离 HEAD 每个单元各占一行。点一行给出针对它的操作，操作先选目标仓库。
 */
export function BranchesPane({ units, grouping, onGrouping }: BranchesPaneProps) {
  const { t } = useI18n();
  const actions = useActions();
  const tree = useMemo(() => buildBranchTree(units, grouping), [units, grouping]);
  const names = useMemo(() => unitNames(units), [units]);
  const [picked, setPicked] = useState<Picked | undefined>(undefined);
  const pickFor = (kind: Picked["kind"]) => (event: MouseEvent<HTMLButtonElement>, leaf: BranchLeaf) =>
    setPicked({ kind, name: leaf.name, repositories: leaf.repositories, anchor: event.currentTarget });
  // 演示模式没有桌面桥，写操作一律不开放。
  const pick = actions?.enabled === true ? pickFor("local") : undefined;
  const remotePick = actions?.enabled === true ? pickFor("remote") : undefined;
  const tagPick = actions?.enabled === true ? pickFor("tag") : undefined;
  const detached = units.filter(unit => unit.refs.head.oid !== undefined && unit.refs.head.branch === undefined);
  return (
    <div className="idea-git-branches">
      <div className="idea-git-pane-head">
        <span className="idea-git-title">{t("forkExt.ideaGit.branchesTitle")}</span>
        {units.length > 1 ? (
          <AppSelect className="select" aria-label={t("forkExt.ideaGit.groupingTitle")} value={grouping} onChange={event => onGrouping(event.target.value as BranchGrouping)}>
            <option value="none">{t("forkExt.ideaGit.groupingNone")}</option>
            <option value="repository">{t("forkExt.ideaGit.groupingRepository")}</option>
            <option value="directory">{t("forkExt.ideaGit.groupingDirectory")}</option>
          </AppSelect>
        ) : null}
      </div>
      <section className="idea-git-section">
        <h3 className="idea-git-section-title"><Icon name="branch" />{t("forkExt.ideaGit.localBranches")}</h3>
        {detached.map(unit => (
          <div key={unit.key} className="idea-git-row" data-current="">
            <Icon name="history" />
            {/* 几个单元时写明是哪个仓库的 HEAD。 */}
            <span className="idea-git-label">{units.length > 1 ? `${names.get(unit.key) ?? unit.label} · ` : ""}{t("forkExt.ideaGit.detachedHead")}</span>
            <span className="idea-git-detail">{unit.refs.head.oid?.slice(0, 7)}</span>
          </div>
        ))}
        {tree.local.length > 0
          ? tree.local.map((node, index) => <TreeNode key={`${branchLabel(node)}:${index}`} node={node} depth={0} icon="branch" pick={pick} />)
          : <p className="idea-git-hint">{units.every(unit => unit.refs.head.oid === undefined) ? t("forkExt.ideaGit.noCommits") : t("forkExt.ideaGit.noBranches")}</p>}
      </section>
      {tree.remote.length === 0 ? null : (
        <section className="idea-git-section">
          <h3 className="idea-git-section-title"><Icon name="globe" />{t("forkExt.ideaGit.remoteBranches")}</h3>
          {tree.remote.map((node, index) => <TreeNode key={`${branchLabel(node)}:${index}`} node={node} depth={0} icon="branch" pick={remotePick} />)}
        </section>
      )}
      <section className="idea-git-section">
        <h3 className="idea-git-section-title"><Icon name="tag" />{t("forkExt.ideaGit.tags")}</h3>
        {tree.tags.length > 0
          ? tree.tags.map((node, index) => <TreeNode key={`${branchLabel(node)}:${index}`} node={node} depth={0} icon="tag" pick={tagPick} />)
          : <p className="idea-git-hint">{t("forkExt.ideaGit.noTags")}</p>}
      </section>
      {picked === undefined || actions === undefined ? null : (
        <Popover anchor={picked.anchor} onClose={() => setPicked(undefined)} label={picked.name}>
          <MenuEntries entries={entriesFor(picked, id => t(`forkExt.ideaGit.actions.${id}`), t("forkExt.ideaGit.currentBranchHint"), actions.open)} onClose={() => setPicked(undefined)} />
        </Popover>
      )}
    </div>
  );
}
