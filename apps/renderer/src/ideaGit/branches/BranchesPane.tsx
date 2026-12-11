import { useState, type CSSProperties, type MouseEvent } from "react";
import type { IdeaGitRefs } from "../../../../desktop/src/idea-git-shared";
import { MenuEntries, Popover, type BrowserMenuEntry } from "../../fileBrowser/FileBrowserChrome";
import { Icon, type IconName } from "../../icons";
import { useI18n } from "../../i18n";
import { useActions } from "../actions/ActionsContext";
import { ACTIONS, type ActionId } from "../actions/operations";
import { buildBranchTree, type BranchLeaf, type BranchTreeNode } from "./branchTree";

interface Picked {
  readonly kind: "local" | "remote" | "tag";
  /** 完整的名字：`feat/zoom`、`origin/main`、`v1`。 */
  readonly name: string;
  readonly oid: string;
  readonly current: boolean;
  readonly anchor: HTMLElement;
}

interface TreeProps {
  readonly node: BranchTreeNode;
  readonly depth: number;
  readonly icon: IconName;
  readonly pick: ((event: MouseEvent<HTMLButtonElement>, leaf: BranchLeaf) => void) | undefined;
}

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
  return (
    <>
      <button type="button" className="idea-git-row idea-git-folder" aria-expanded={open} style={indent} onClick={() => setOpen(value => !value)}>
        <Icon name={open ? "chevron-d" : "chevron-r"} />
        <span className="idea-git-label">{node.label}</span>
      </button>
      {open ? node.children.map((child, index) => <TreeNode key={`${child.label}:${index}`} node={child} depth={depth + 1} icon={icon} pick={pick} />) : null}
    </>
  );
}

/** 针对一个分支、远程分支或标签能做的操作。当前分支不能切换、合并、变基到自己，也不能删。 */
function entriesFor(picked: Picked, label: (id: ActionId) => string, hint: string, open: (id: ActionId, target: string) => void): readonly BrowserMenuEntry[] {
  const item = (id: ActionId, target = picked.name, blocked = false): BrowserMenuEntry => ({ label: label(id), danger: ACTIONS[id].danger, disabled: blocked ? hint : undefined, run: () => open(id, target) });
  if (picked.kind === "tag") return [item("tagCreate", picked.oid), "sep", item("tagDelete")];
  if (picked.kind === "remote") return [item("branchCheckoutRemote"), item("merge", picked.name, picked.current), item("rebase", picked.name, picked.current)];
  return [
    item("branchSwitch", picked.name, picked.current),
    item("branchCreate"),
    item("merge", picked.name, picked.current),
    item("rebase", picked.name, picked.current),
    "sep",
    item("branchRename"),
    item("branchDelete", picked.name, picked.current),
  ];
}

/** [fork] 左栏：本地分支、按远程分组的远程分支、标签。当前分支高亮，分离 HEAD 单独一行。点一行给出针对它的操作。 */
export function BranchesPane({ refs }: { readonly refs: IdeaGitRefs }) {
  const { t } = useI18n();
  const actions = useActions();
  const tree = buildBranchTree(refs);
  const detached = refs.head.oid !== undefined && refs.head.branch === undefined;
  const [picked, setPicked] = useState<Picked | undefined>(undefined);
  const pickFor = (kind: Picked["kind"]) => (event: MouseEvent<HTMLButtonElement>, leaf: BranchLeaf) =>
    setPicked({ kind, name: leaf.name, oid: leaf.oid, current: leaf.current, anchor: event.currentTarget });
  // 演示模式没有桌面桥，写操作一律不开放。
  const pick = actions?.enabled === true ? pickFor("local") : undefined;
  const remotePick = actions?.enabled === true ? pickFor("remote") : undefined;
  const tagPick = actions?.enabled === true ? pickFor("tag") : undefined;
  return (
    <div className="idea-git-branches">
      <section className="idea-git-section">
        <h3 className="idea-git-section-title"><Icon name="branch" />{t("forkExt.ideaGit.localBranches")}</h3>
        {detached ? (
          <div className="idea-git-row" data-current="">
            <Icon name="history" />
            <span className="idea-git-label">{t("forkExt.ideaGit.detachedHead")}</span>
            <span className="idea-git-detail">{refs.head.oid?.slice(0, 7)}</span>
          </div>
        ) : null}
        {tree.local.length > 0
          ? tree.local.map((node, index) => <TreeNode key={`${node.label}:${index}`} node={node} depth={0} icon="branch" pick={pick} />)
          : <p className="idea-git-hint">{refs.head.oid === undefined ? t("forkExt.ideaGit.noCommits") : t("forkExt.ideaGit.noBranches")}</p>}
      </section>
      {tree.remotes.length === 0 ? null : (
        <section className="idea-git-section">
          <h3 className="idea-git-section-title"><Icon name="globe" />{t("forkExt.ideaGit.remoteBranches")}</h3>
          {tree.remotes.map(group => (
            <TreeNode key={group.remote} node={{ kind: "folder", label: group.remote, children: group.children }} depth={0} icon="branch" pick={remotePick} />
          ))}
        </section>
      )}
      <section className="idea-git-section">
        <h3 className="idea-git-section-title"><Icon name="tag" />{t("forkExt.ideaGit.tags")}</h3>
        {tree.tags.length > 0
          ? tree.tags.map((node, index) => <TreeNode key={`${node.label}:${index}`} node={node} depth={0} icon="tag" pick={tagPick} />)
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
