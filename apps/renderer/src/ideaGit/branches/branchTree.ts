import type { IdeaGitBranch, IdeaGitRefs } from "../../../../desktop/src/idea-git-shared";

export type BranchTreeNode =
  | {
      readonly kind: "leaf";
      /** 显示用的名字：折叠进文件夹的部分不显示。 */
      readonly label: string;
      /** 完整的名字（`feat/zoom`、`origin/main`、`v1`）：操作针对的是它。 */
      readonly name: string;
      readonly oid: string;
      readonly current: boolean;
      readonly detail?: string | undefined;
    }
  | { readonly kind: "folder"; readonly label: string; readonly children: readonly BranchTreeNode[] };

export type BranchLeaf = Extract<BranchTreeNode, { kind: "leaf" }>;

export interface BranchTreeModel {
  readonly local: readonly BranchTreeNode[];
  /** 每个远程一组；组内是去掉 `远程名/` 前缀之后的树。 */
  readonly remotes: readonly { readonly remote: string; readonly children: readonly BranchTreeNode[] }[];
  readonly tags: readonly BranchTreeNode[];
}

interface Stem {
  readonly label: string;
  readonly folders: Map<string, Stem>;
  /** 父路径正好是这一层的名字，例如和文件夹 `feature` 并列的 `release`。 */
  readonly leaves: BranchTreeNode[];
}

const byLabel = (left: BranchTreeNode, right: BranchTreeNode) => (left.label < right.label ? -1 : left.label > right.label ? 1 : 0);

function childrenOf(stem: Stem): BranchTreeNode[] {
  const nodes: BranchTreeNode[] = [
    ...stem.leaves,
    ...[...stem.folders].map(([label, folder]) => ({ kind: "folder", label, children: childrenOf(folder) } satisfies BranchTreeNode)),
  ];
  return nodes.sort(byLabel);
}

/** 把 `release/2026/12` 折成三层文件夹；和 IDEA 的分支树一样，只有一个子层的文件夹不合并。 */
function fold<T>(items: readonly T[], nameOf: (item: T) => string, leafOf: (item: T, label: string) => BranchTreeNode): BranchTreeNode[] {
  const root: Stem = { label: "", folders: new Map(), leaves: [] };
  for (const item of items) {
    const parts = nameOf(item).split("/");
    let stem = root;
    for (const part of parts.slice(0, -1)) {
      let next = stem.folders.get(part);
      if (!next) {
        next = { label: part, folders: new Map(), leaves: [] };
        stem.folders.set(part, next);
      }
      stem = next;
    }
    stem.leaves.push(leafOf(item, parts.at(-1) ?? nameOf(item)));
  }
  return childrenOf(root);
}

function branchLeaf(branch: IdeaGitBranch, label: string): BranchTreeNode {
  // 与上游的差距优先；在别的工作树里检出时显示那个工作树的目录名。
  const detail = branch.track ?? (branch.worktreePath ? branch.worktreePath.split(/[\\/]/).pop() : undefined);
  return { kind: "leaf", label, name: branch.name, oid: branch.oid, current: branch.current, ...(detail ? { detail } : {}) };
}

export function buildBranchTree(refs: IdeaGitRefs): BranchTreeModel {
  return {
    local: fold(refs.local, branch => branch.name, branchLeaf),
    remotes: refs.remotes.map(remote => ({
      remote,
      children: fold(refs.remote.filter(branch => branch.name.startsWith(`${remote}/`)), branch => branch.name.slice(remote.length + 1), branchLeaf),
    })),
    tags: fold(refs.tags, tag => tag.name, (tag, label) => ({ kind: "leaf", label, name: tag.name, oid: tag.oid, current: false })),
  };
}
