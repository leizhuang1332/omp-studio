import type { IdeaGitRefs, IdeaGitRepositoryUnit, IdeaGitWorktree } from "../../../../desktop/src/idea-git-shared";
import { worktreeName } from "../units";

interface UnitOptions {
  readonly key: string;
  readonly root: string;
  readonly path?: string | undefined;
  readonly label?: string | undefined;
  readonly local?: readonly string[] | undefined;
  /** 本地分支的上游，按分支名给。 */
  readonly upstreams?: Readonly<Record<string, string>> | undefined;
  readonly remote?: readonly string[] | undefined;
  readonly tags?: readonly string[] | undefined;
  /** 分离 HEAD 时指向的提交号；缺省在本地分支的第一个上。 */
  readonly head?: string | undefined;
  /** 这个单元的工作树里有没有工作区根目录自己（操作目标默认落在它上面）。 */
  readonly workspaceRoot?: boolean | undefined;
  readonly worktrees?: readonly IdeaGitWorktree[] | undefined;
  readonly fingerprint?: string | undefined;
  readonly shallow?: boolean | undefined;
}

/** [fork] 测试用的日志单元：引用按给的名字造，提交号是「键:名字」（只是测试在用）。 */
export function unitOf({ key, root, path, label, local = [], upstreams = {}, remote = [], tags = [], head, workspaceRoot = false, worktrees, fingerprint = `${key}-fingerprint`, shallow = false }: UnitOptions): IdeaGitRepositoryUnit {
  const oid = (name: string): string => `${key}:${name}`;
  const main: IdeaGitWorktree = { root, gitDir: `${root}/.git`, main: true, workspaceRoot, writable: true };
  const refs: IdeaGitRefs = {
    commonDir: `${root}/.git`,
    head: head === undefined ? (local[0] === undefined ? {} : { oid: oid(local[0]), branch: local[0] }) : local.includes(head) ? { oid: oid(head), branch: head } : { oid: oid(head) },
    local: local.map((name, index) => ({ name, oid: oid(name), current: (head === undefined && index === 0) || name === head, ...(upstreams[name] === undefined ? {} : { upstream: upstreams[name] }) })),
    remote: remote.map(name => ({ name, oid: oid(name), current: false })),
    tags: tags.map(name => ({ name, oid: oid(name), annotated: false })),
    remotes: [...new Set(remote.map(name => name.split("/")[0] ?? ""))],
    shallow,
    fingerprint,
  };
  return { key, commonDir: `${root}/.git`, root, gitDir: `${root}/.git`, worktrees: worktrees ?? [main], path: path ?? worktreeName(root), label: label ?? worktreeName(root), insideWorkspace: true, refs };
}
