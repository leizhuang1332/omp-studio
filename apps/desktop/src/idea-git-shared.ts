/**
 * [fork] IdeaGit：渲染层与 Main 进程之间的私有桥契约。只有常量和类型，preload 只 import 这个文件。
 * 读请求经 Main 转给 worker 线程里的引擎；写操作不走这里，用上游的 `git.execute`。
 * 边界见 architecture.md，接缝清单见 doc/fork-seams.md。
 */

/** `request` 在 main.ts 的接缝里另有一份通道名字面量，两处必须一致。 */
export const IDEA_GIT_CHANNELS = {
  request: "omp-studio:idea-git:request",
  progress: "omp-studio:idea-git:progress",
} as const;

export interface IdeaGitBranch {
  readonly name: string;
  readonly oid: string;
  /** 当前检出的分支。 */
  readonly current: boolean;
  /** 上游分支，例如 `origin/main`；没有上游时缺省。 */
  readonly upstream?: string | undefined;
  /** 与上游的差距，例如 `ahead 1, behind 2`；没有差距时缺省。 */
  readonly track?: string | undefined;
  /** 在另一个工作树里检出时，那个工作树的路径。 */
  readonly worktreePath?: string | undefined;
}

export interface IdeaGitTag {
  readonly name: string;
  /** 标签最终指向的提交。 */
  readonly oid: string;
  readonly annotated: boolean;
}

export interface IdeaGitRefs {
  readonly commonDir: string;
  /** 还没有任何提交时两者都缺省；分离 HEAD 时只有 `oid`。 */
  readonly head: { readonly oid?: string | undefined; readonly branch?: string | undefined };
  readonly local: readonly IdeaGitBranch[];
  /** 名字形如 `origin/main`。 */
  readonly remote: readonly IdeaGitBranch[];
  readonly tags: readonly IdeaGitTag[];
  readonly remotes: readonly string[];
  readonly shallow: boolean;
  /** HEAD 与全部引用的摘要；没变就不必重读提交日志。 */
  readonly fingerprint: string;
}

export interface IdeaGitCommit {
  readonly oid: string;
  /** 父提交号，第一父提交在前。 */
  readonly parents: readonly string[];
  readonly subject: string;
  readonly author: string;
  /** ISO 8601 的作者时间。 */
  readonly authoredAt: string;
  /** `git log` 的 `%D` 的样子，例如 `HEAD -> main, origin/main, tag: v1.0`；没有装饰时是空串。 */
  readonly decorations: string;
}

/** 进出节点的线。position 是它在相邻那一行里的位置，color 是颜色编号（算法见 idea-git-graph.ts）。 */
export interface IdeaGitGraphArc {
  readonly position: number;
  readonly color: number;
  readonly edge: number;
}

/** 穿过一行的线：from 是上一行的位置，at 是本行的位置，to 是下一行的位置。 */
export interface IdeaGitGraphLine {
  readonly from: number;
  readonly at: number;
  readonly to: number;
  readonly color: number;
  readonly edge: number;
}

export interface IdeaGitGraphRow {
  /** 节点在本行的位置。 */
  readonly lane: number;
  /** 节点的颜色编号。 */
  readonly color: number;
  readonly above: readonly IdeaGitGraphArc[];
  readonly through: readonly IdeaGitGraphLine[];
  readonly below: readonly IdeaGitGraphArc[];
}

export interface IdeaGitLogPage {
  /** 按显示顺序：第 k 行显示 commits[k]，连线在 rows[k]。 */
  readonly commits: readonly IdeaGitCommit[];
  readonly rows: readonly IdeaGitGraphRow[];
  /** 所有行里最大的位置数。 */
  readonly width: number;
  /** 还有更早的提交没取。 */
  readonly hasMore: boolean;
}

/** 五类过滤器，每一类都可以留空；留空的那一类不过滤。 */
export interface IdeaGitFilters {
  /** 只看这个引用能到达的提交：分支或标签的名字，例如 main、origin/main、v1.0。 */
  readonly branch?: string | undefined;
  /** 作者名字包含这段文字，不分大小写。 */
  readonly user?: string | undefined;
  /** 作者日期不早于这一天，形如 2026-12-10。 */
  readonly from?: string | undefined;
  /** 作者日期不晚于这一天，形如 2026-12-10。 */
  readonly to?: string | undefined;
  /** 提交说明或提交号包含这段文字，不分大小写。 */
  readonly text?: string | undefined;
  /** 改过这个路径或它下面的文件的提交。 */
  readonly path?: string | undefined;
}

/** 变更文件的状态，对应 `git diff-tree --name-status` 的首字母。 */
export type IdeaGitChangeStatus = "added" | "modified" | "deleted" | "renamed" | "copied" | "unmerged" | "unknown";

export interface IdeaGitChange {
  /** 提交之后的路径；改名时是新路径。 */
  readonly path: string;
  /** 改名或复制之前的路径。 */
  readonly oldPath?: string | undefined;
  readonly status: IdeaGitChangeStatus;
  /** 增加、删除的行数；二进制文件没有。 */
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
}

/** 选中提交的详情：完整的说明和变更的文件。 */
export interface IdeaGitCommitDetails {
  readonly oid: string;
  readonly parents: readonly string[];
  readonly message: string;
  readonly author: string;
  readonly authorEmail: string;
  /** ISO 8601。 */
  readonly authoredAt: string;
  readonly committer: string;
  /** ISO 8601。 */
  readonly committedAt: string;
  /** 合并提交列的是相对第一父提交的变更。 */
  readonly changes: readonly IdeaGitChange[];
}

/** 一个文件相对第一父提交的统一差异。 */
export interface IdeaGitDiff {
  readonly binary: boolean;
  /** 统一差异的原文，只有各个 hunk；`parseDiff` 负责拆成行。 */
  readonly text: string;
  /** 差异太大，没有取原文。 */
  readonly truncated: boolean;
}

/** 一行的归属：它是哪次提交写下的。 */
export interface IdeaGitBlameLine {
  /** 行号，从 1 开始。 */
  readonly number: number;
  readonly text: string;
  /** 写下这一行的提交；还没提交的行是 40 个 0。 */
  readonly oid: string;
  readonly author: string;
  /** ISO 8601 的作者时间。 */
  readonly authoredAt: string;
  /** 那次提交的标题。 */
  readonly summary: string;
  /** 这一行在那次提交里的路径；之后改过名就不一样。 */
  readonly path: string;
}

/** 一个文件在工作区或某个提交里的逐行归属。 */
export interface IdeaGitBlame {
  readonly lines: readonly IdeaGitBlameLine[];
  /** 二进制文件，没有逐行归属。 */
  readonly binary: boolean;
  /** 文件太大，没有取到。 */
  readonly truncated: boolean;
}

export type IdeaGitRequest =
  | { readonly kind: "refs"; readonly requestId: string; readonly repositoryRoot: string }
  /**
   * 取最新的 count 个提交并排好图；带了过滤器就只留符合的提交。
   * fingerprint 是调用方手里的仓库指纹（IdeaGitRefs.fingerprint）：和引擎上次见到的一样，引擎就不用再读分支和提交号。
   */
  | { readonly kind: "log"; readonly requestId: string; readonly repositoryRoot: string; readonly count: number; readonly filters?: IdeaGitFilters | undefined; readonly fingerprint?: string | undefined }
  | { readonly kind: "details"; readonly requestId: string; readonly repositoryRoot: string; readonly oid: string }
  /** 某个文件在这个提交里的差异。 */
  | { readonly kind: "diff"; readonly requestId: string; readonly repositoryRoot: string; readonly oid: string; readonly path: string; readonly oldPath?: string | undefined }
  /** 一个文件的逐行归属；不带 oid 就是工作区里的这个文件。 */
  | { readonly kind: "blame"; readonly requestId: string; readonly repositoryRoot: string; readonly path: string; readonly oid?: string | undefined };

export interface IdeaGitResponseMap {
  /** 目录不属于任何 Git 仓库时为 undefined。 */
  refs: IdeaGitRefs | undefined;
  log: IdeaGitLogPage | undefined;
  details: IdeaGitCommitDetails;
  diff: IdeaGitDiff;
  blame: IdeaGitBlame;
}

export interface IdeaGitProgress {
  readonly requestId: string;
  readonly phase: string;
}

/** 其他失败一律 reject。 */
export interface IdeaGitApi {
  request<K extends IdeaGitRequest["kind"]>(request: Extract<IdeaGitRequest, { readonly kind: K }>): Promise<IdeaGitResponseMap[K]>;
  cancel(requestId: string): Promise<void>;
  onProgress(listener: (event: IdeaGitProgress) => void): () => void;
}
