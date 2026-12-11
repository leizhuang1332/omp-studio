/**
 * [fork] IdeaGit：渲染层与 Main 进程之间的私有桥契约。只有常量和类型，preload 只 import 这个文件。
 * 读请求经 Main 转给 worker 线程里的引擎；写操作不走这里，用上游的 `git.execute`（带 `repositoryPath` 指到目标仓库，见 adrs/008）。
 * 边界见 architecture.md，接缝清单见 doc/fork-seams.md。
 */

/** `request` 在 main.ts 的接缝里另有一份通道名字面量，两处必须一致。 */
export const IDEA_GIT_CHANNELS = {
  request: "omp-studio:idea-git:request",
  progress: "omp-studio:idea-git:progress",
  /** worker → 面板：某个日志单元的 `.git` 变了（adrs/007）。不在飞的请求也收得到。 */
  changed: "omp-studio:idea-git:changed",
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

/** 一个工作树。 */
export interface IdeaGitWorktree {
  readonly root: string;
  /** 这个工作树自己的 git 目录：主工作树就是公共目录，链接工作树是公共目录下的 `worktrees/<名字>`。 */
  readonly gitDir: string;
  /** 公共目录就在这个工作树的 `.git` 里。 */
  readonly main: boolean;
  /** 工作区根目录本身。 */
  readonly workspaceRoot: boolean;
  /**
   * 写操作能不能落在它上面，规则和上游 `git-service.ts` 一致（adrs/008）：在工作区根目录里面，或者是公共目录在工作区里面的仓库登记的链接 worktree。
   * 读提交不受它限制：面板只让把操作目标切到能写的那些。
   */
  readonly writable: boolean;
}

/**
 * 日志单元：一个公共目录对应一个（adrs/007）。同一个仓库的几个 worktree 合成一个单元，同一批提交只出现一遍。
 * 读提交可以从任何一个 worktree 读；写操作落在 `root`。
 */
export interface IdeaGitRepositoryUnit {
  /** 规范化后的公共目录再做哈希，稳定不变。日志、过滤、监视、写操作都用它指代这个单元。 */
  readonly key: string;
  readonly commonDir: string;
  /** 操作默认落到的 worktree：根目录本身是它的 worktree 就用根目录，否则用主工作树。 */
  readonly root: string;
  /** `root` 这个工作树自己的 git 目录。 */
  readonly gitDir: string;
  readonly worktrees: readonly IdeaGitWorktree[];
  /** 相对工作区根目录的路径；根目录自己是 `.`；在工作区外时是绝对路径。一律用正斜杠。 */
  readonly path: string;
  /** 显示用：目录名；几个单元重名时改用 `path`。 */
  readonly label: string;
  readonly insideWorkspace: boolean;
  /** `root` 这个工作树的引用。 */
  readonly refs: IdeaGitRefs;
}

export interface IdeaGitRepositories {
  readonly units: readonly IdeaGitRepositoryUnit[];
  /** 扫描到了上界（深度或条目数），更深处没有找。 */
  readonly truncated: boolean;
  /** 跳过了几个坏候选：里面有 `.git`，但 git 认不出它是仓库。 */
  readonly skipped: number;
}

/** 日志请求里指代一个单元要带的几项。 */
export interface IdeaGitUnitRef {
  readonly key: string;
  readonly root: string;
  readonly commonDir: string;
}

/** 要监视的单元：每个工作树的 git 目录各盯一份 HEAD，公共目录的引用大家共用。 */
export interface IdeaGitWatchUnit {
  readonly key: string;
  readonly commonDir: string;
  readonly gitDirs: readonly string[];
}

export interface IdeaGitCommit {
  /** 这个提交属于第几个仓库：`IdeaGitLogResult.repositories` 的下标。提交的身份是「仓库 + 提交号」。 */
  readonly repository: number;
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

/**
 * 一段日志。合并视图里是合并时间线的一个窗口；分段视图里是某个单元自己那段的一个窗口。
 * 翻页只传窗口（adrs/007）：`commits[k]` 是这一段的第 `offset + k` 行，连线在 `rows[k]`。
 */
export interface IdeaGitLogPage {
  /** 这一页从这一段的第几行开始。 */
  readonly offset: number;
  readonly commits: readonly IdeaGitCommit[];
  readonly rows: readonly IdeaGitGraphRow[];
  /** 这一页所有行里最大的位置数。 */
  readonly width: number;
  /** 这一段还有更早的提交没取。 */
  readonly hasMore: boolean;
}

export interface IdeaGitRepositorySummary {
  readonly key: string;
  readonly label: string;
  readonly path: string;
}

export interface IdeaGitLogSection {
  /** 分段视图里这一段属于哪个单元；合并视图里没有。 */
  readonly unit: string | undefined;
  readonly page: IdeaGitLogPage;
}

export interface IdeaGitLogResult {
  /**
   * 请求里的仓库，按请求里的顺序；没读出来的单元（列在 `stale` 里的）也占一个位置，只有键、名字和路径。
   * `IdeaGitCommit.repository` 是它在里的下标。
   */
  readonly repositories: readonly IdeaGitRepositorySummary[];
  /** 合并视图只有一个；分段视图每个要了行的单元一个。 */
  readonly sections: readonly IdeaGitLogSection[];
  /** 读的过程中指纹变了的单元，或者已经读不出来的单元。调用方重读它们的引用再来。 */
  readonly stale: readonly string[];
}

/** `merged`：各单元的提交交错成一条时间线。`sections`：每个单元自成一段。 */
export type IdeaGitLogView = "merged" | "sections";

export interface IdeaGitLogWindow {
  /** 分段视图里要哪个单元的那一段；合并视图不用。 */
  readonly unit: string | undefined;
  /** 从这一段的第几行开始。 */
  readonly offset: number;
  /** 最多取多少行；这一页太重时引擎可以少给几行，`hasMore` 说明这一段还有。 */
  readonly count: number;
}

/**
 * 五类过滤器，每一类都可以留空；留空的那一类不过滤。
 * 分支按名字在每个单元里各自求值；路径是相对工作区根目录的，引擎把它换成每个单元自己的相对路径。
 */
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
  /** 改过这个路径或它下面的文件的提交。相对工作区根目录；落在哪个单元里，就按那个单元的相对路径去查。 */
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
   * 找出工作区里的仓库和 worktree，按公共目录合并成日志单元（adrs/007）。带上了每个单元的引用和指纹。
   * 调用方在面板可见、手动刷新、上游 `git.repository.changed`、worktree 操作之后重做；不在每次写操作之后重做。
   */
  | { readonly kind: "repositories"; readonly requestId: string; readonly workspaceRoot: string }
  /**
   * 取日志的若干个窗口。合并视图只有一个窗口（不带 `unit`）；分段视图每个要了行的单元一个窗口。
   * `fingerprints` 是调用方手里每个单元的指纹（`IdeaGitRepositoryUnit.refs.fingerprint`）：和引擎上次见到的一样，
   * 引擎就不用再读分支和提交号；不一样或者读不出来，单元会出现在应答的 `stale` 里。
   */
  | {
      readonly kind: "log";
      readonly requestId: string;
      readonly workspaceRoot: string;
      readonly view: IdeaGitLogView;
      /** 参与的单元。合并视图按这个顺序拼接；`repositories` 也按这个顺序。 */
      readonly units: readonly IdeaGitUnitRef[];
      readonly fingerprints: Readonly<Record<string, string>>;
      readonly windows: readonly IdeaGitLogWindow[];
      readonly filters?: IdeaGitFilters | undefined;
    }
  /** 盯住这些单元的 `.git`；变了经 `changed` 通道通知。给空数组就全部松开。 */
  | { readonly kind: "watch"; readonly requestId: string; readonly workspaceRoot: string; readonly units: readonly IdeaGitWatchUnit[] }
  | { readonly kind: "details"; readonly requestId: string; readonly repositoryRoot: string; readonly oid: string }
  /** 某个文件在这个提交里的差异。 */
  | { readonly kind: "diff"; readonly requestId: string; readonly repositoryRoot: string; readonly oid: string; readonly path: string; readonly oldPath?: string | undefined }
  /** 一个文件的逐行归属；不带 oid 就是工作区里的这个文件。 */
  | { readonly kind: "blame"; readonly requestId: string; readonly repositoryRoot: string; readonly path: string; readonly oid?: string | undefined };

export interface IdeaGitResponseMap {
  /** 目录不属于任何 Git 仓库时为 undefined。 */
  refs: IdeaGitRefs | undefined;
  repositories: IdeaGitRepositories;
  log: IdeaGitLogResult;
  /** 现在盯着的单元个数。 */
  watch: { readonly watching: number };
  details: IdeaGitCommitDetails;
  diff: IdeaGitDiff;
  blame: IdeaGitBlame;
}

export interface IdeaGitProgress {
  readonly requestId: string;
  readonly phase: string;
}

/** 某个单元的 `.git` 变了（提交、切分支、抓取）。已经防抖过；面板比对指纹后只重读变了的单元。 */
export interface IdeaGitChanged {
  readonly workspaceRoot: string;
  readonly unit: string;
}

/** 其他失败一律 reject。 */
export interface IdeaGitApi {
  request<K extends IdeaGitRequest["kind"]>(request: Extract<IdeaGitRequest, { readonly kind: K }>): Promise<IdeaGitResponseMap[K]>;
  cancel(requestId: string): Promise<void>;
  onProgress(listener: (event: IdeaGitProgress) => void): () => void;
  /** 订阅单元变更。返回的函数退订。 */
  onChanged(listener: (event: IdeaGitChanged) => void): () => void;
}
