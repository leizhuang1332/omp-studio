/**
 * [fork] 左栏的分支树：把若干个日志单元的引用叠成本地分支、远程分支、标签三组（adrs/007）。纯函数，BranchesPane 只管画。
 * 不分组时同名的引用合成一个节点，节点带着它在哪些单元里；按仓库、按目录分组时每个单元一个仓库节点，里面是它自己的树。
 */
import type { IdeaGitBranch, IdeaGitRepositoryUnit } from "../../../../desktop/src/idea-git-shared";
import { unitNames, worktreeName } from "../units";

export type BranchGrouping = "none" | "repository" | "directory";

/** 一个引用落在哪个单元里。同名分支在不同仓库里可以指向不同的提交。 */
export interface BranchOrigin {
  readonly unit: string;
  readonly oid: string;
  readonly current: boolean;
  /** 本地分支的上游，例如 `origin/main`；没有上游时缺省。 */
  readonly upstream?: string | undefined;
}

export type BranchTreeNode =
  | {
      readonly kind: "leaf";
      /** 显示用的名字：折叠进文件夹的部分不显示。 */
      readonly label: string;
      /** 完整的名字（`feat/zoom`、`origin/main`、`v1`）：操作针对的是它。 */
      readonly name: string;
      /** 它落在哪些单元里；不分组时同一个名字可以出自好几个单元。 */
      readonly repositories: readonly BranchOrigin[];
      /** 任一单元里它是当前分支。 */
      readonly current: boolean;
      /** 与上游的差距，或者在别的工作树里检出时那个工作树的目录名；几个单元各不相同时用逗号隔开。 */
      readonly detail?: string | undefined;
    }
  | { readonly kind: "folder"; readonly label: string; readonly children: readonly BranchTreeNode[] }
  /** 一个远程名下面是这个远程的分支（去掉了 `远程名/` 前缀）。 */
  | { readonly kind: "remote"; readonly remote: string; readonly children: readonly BranchTreeNode[] }
  /** 一个单元：按仓库、按目录分组时的仓库节点；不分组时和文件夹撞名的那一层也退回成它。 */
  | { readonly kind: "repository"; readonly unit: string; readonly label: string; readonly children: readonly BranchTreeNode[] }
  /** 单元所在的目录，按目录分组时用。 */
  | { readonly kind: "directory"; readonly label: string; readonly children: readonly BranchTreeNode[] };

export type BranchLeaf = Extract<BranchTreeNode, { kind: "leaf" }>;

export interface BranchTreeModel {
  readonly local: readonly BranchTreeNode[];
  readonly remote: readonly BranchTreeNode[];
  readonly tags: readonly BranchTreeNode[];
}

/** 某个单元里的一个引用。`prefix` 是远程名，`parts` 是名字拆开之后这一层以下还剩的部分。 */
interface Item {
  readonly unit: IdeaGitRepositoryUnit;
  readonly prefix: readonly string[];
  readonly parts: readonly string[];
  readonly oid: string;
  readonly current: boolean;
  readonly detail: string | undefined;
  /** 本地分支的上游；远程分支、标签没有。 */
  readonly upstream?: string | undefined;
}

/** 节点显示的名字：远程节点是远程名，其余是它自己的 label。 */
export function branchLabel(node: BranchTreeNode): string {
  return node.kind === "remote" ? node.remote : node.label;
}

const byLabel = (left: BranchTreeNode, right: BranchTreeNode): number => {
  const leftLabel = branchLabel(left);
  const rightLabel = branchLabel(right);
  return leftLabel < rightLabel ? -1 : leftLabel > rightLabel ? 1 : 0;
};

/** 把一项加进「名字 → 这几项」的表，保持第一次出现的顺序。 */
function addTo(groups: Map<string, Item[]>, key: string, item: Item): void {
  const group = groups.get(key);
  if (group) group.push(item);
  else groups.set(key, [item]);
}

/** 与上游的差距优先；在别的工作树里检出时显示那个工作树的目录名。 */
const detailOf = (branch: IdeaGitBranch): string | undefined => branch.track ?? (branch.worktreePath ? worktreeName(branch.worktreePath) : undefined);

const localItems = (unit: IdeaGitRepositoryUnit): Item[] => unit.refs.local
  .map(branch => ({ unit, prefix: [], parts: branch.name.split("/"), oid: branch.oid, current: branch.current, detail: detailOf(branch), upstream: branch.upstream }));

const remoteItems = (unit: IdeaGitRepositoryUnit, remote: string): Item[] => unit.refs.remote
  .filter(branch => branch.name.startsWith(`${remote}/`))
  .map(branch => ({ unit, prefix: [remote], parts: branch.name.slice(remote.length + 1).split("/"), oid: branch.oid, current: branch.current, detail: detailOf(branch) }));

const tagItems = (unit: IdeaGitRepositoryUnit): Item[] => unit.refs.tags
  .map(tag => ({ unit, prefix: [], parts: tag.name.split("/"), oid: tag.oid, current: false, detail: undefined }));

/**
 * 把这一层上的引用折成树，和 IDEA 的分支树一样按 `/` 折叠，只有一个子层的文件夹不合并。`path` 是这一层上面的部分，和 `prefix` 一起拼回完整的名字。
 * 叶子和文件夹在这一层重名、而且不是出自同一个单元时（一个仓库有 `release`，另一个有 `release/1.0`），这一整层退回按仓库分组：
 * 每个单元一个子节点，里面是这个单元在这一层上的子树，两边都不丢。出自同一个单元时照旧并列（一个分支叫 `feature`，另有 `feature/login`）。
 */
function fold(items: readonly Item[], path: readonly string[], names: ReadonlyMap<string, string>): BranchTreeNode[] {
  const leaves = new Map<string, Item[]>();
  const folders = new Map<string, Item[]>();
  for (const item of items) {
    const [head, ...rest] = item.parts;
    if (head !== undefined) addTo(rest.length === 0 ? leaves : folders, head, item);
  }
  const clashes = [...leaves].some(([label, leafItems]) => folders.has(label) && new Set([...leafItems, ...folders.get(label)!].map(item => item.unit.key)).size > 1);
  if (clashes) {
    const groups = new Map<string, Item[]>();
    for (const item of items) addTo(groups, item.unit.key, item);
    return [...groups.values()].map(group => repositoryNode(group[0]!.unit, fold(group, path, names), names));
  }
  const nodes: BranchTreeNode[] = [...leaves].map(([label, leafItems]) => {
    const details = [...new Set(leafItems.flatMap(item => (item.detail === undefined ? [] : [item.detail])))];
    return {
      kind: "leaf",
      label,
      name: [...leafItems[0]!.prefix, ...path, label].join("/"),
      repositories: leafItems.map(item => ({ unit: item.unit.key, oid: item.oid, current: item.current, ...(item.upstream === undefined ? {} : { upstream: item.upstream }) })),
      current: leafItems.some(item => item.current),
      ...(details.length > 0 ? { detail: details.join(", ") } : {}),
    };
  });
  for (const [label, folderItems] of folders) {
    nodes.push({ kind: "folder", label, children: fold(folderItems.map(item => ({ ...item, parts: item.parts.slice(1) })), [...path, label], names) });
  }
  return nodes.sort(byLabel);
}

const repositoryNode = (unit: IdeaGitRepositoryUnit, children: readonly BranchTreeNode[], names: ReadonlyMap<string, string>): BranchTreeNode =>
  ({ kind: "repository", unit: unit.key, label: names.get(unit.key) ?? unit.label, children });

/** 按目录分组时的一个目录：`entries` 里是这个目录下的目录和仓库节点，按出现的先后。仓库节点用单元的键存，不会和目录名撞上。 */
interface Directory {
  readonly label: string;
  readonly entries: Map<string, Directory | BranchTreeNode>;
}

/**
 * 分支树。`units` 是参与的单元，保持发现顺序。
 * `none`：所有单元的引用叠成三组，远程分支按远程名分组，同名引用合成一个节点。
 * `repository`：每个单元一个仓库节点，里面是它自己的树；单元里没有这一类引用就不出这个组。
 * `directory`：先按单元的 `path` 折成目录节点，最底下是仓库节点，再里面是单元自己的树。
 */
export function buildBranchTree(units: readonly IdeaGitRepositoryUnit[], grouping: BranchGrouping): BranchTreeModel {
  const names = unitNames(units);
  if (grouping === "none") {
    return {
      local: fold(units.flatMap(localItems), [], names),
      remote: [...new Set(units.flatMap(unit => unit.refs.remotes))].map(remote => ({ kind: "remote", remote, children: fold(units.flatMap(unit => remoteItems(unit, remote)), [], names) })),
      tags: fold(units.flatMap(tagItems), [], names),
    };
  }
  /** 每个有这一类引用的单元包成一个仓库节点，按分组方式再包上目录。 */
  const wrap = (nodeOf: (unit: IdeaGitRepositoryUnit) => BranchTreeNode | undefined): BranchTreeNode[] => {
    const members = units.flatMap(unit => { const node = nodeOf(unit); return node === undefined ? [] : [{ unit, node }]; });
    if (grouping === "repository") return members.map(member => member.node);
    const root: Directory = { label: "", entries: new Map() };
    for (const { unit, node } of members) {
      let directory = root;
      for (const segment of unit.path === "." ? [] : unit.path.split("/").filter(part => part !== "")) {
        let next = directory.entries.get(segment);
        if (!next || !("entries" in next)) {
          next = { label: segment, entries: new Map() };
          directory.entries.set(segment, next);
        }
        directory = next;
      }
      directory.entries.set(unit.key, node);
    }
    const nodesOf = (directory: Directory): BranchTreeNode[] => [...directory.entries.values()].map(entry => ("entries" in entry ? { kind: "directory", label: entry.label, children: nodesOf(entry) } : entry));
    return nodesOf(root);
  };
  return {
    local: wrap(unit => (unit.refs.local.length > 0 ? repositoryNode(unit, fold(localItems(unit), [], names), names) : undefined)),
    remote: wrap(unit => (unit.refs.remote.length > 0
      ? repositoryNode(unit, unit.refs.remotes.map(remote => ({ kind: "remote", remote, children: fold(remoteItems(unit, remote), [], names) })), names)
      : undefined)),
    tags: wrap(unit => (unit.refs.tags.length > 0 ? repositoryNode(unit, fold(tagItems(unit), [], names), names) : undefined)),
  };
}
