/**
 * [fork] IdeaGit 引擎：提交日志。和 IDEA 的 GitLogProvider 一样分两步：
 *   readAllHashes  先读全部提交的提交号、提交时间和父提交，图一次排完。往前翻页只是多显示几行，已经显示的行不会变。
 *   readMetadata   再只读用得上的提交说明；读过的放进磁盘索引，第二次打开不用再读。
 * 过滤器在内存里的这份历史上求值（idea-git-filter.ts），不为过滤器再起 git 进程。
 * 字段用 NUL 分隔（log 认 `%x00`），记录用 %x1e 分隔，和上游 git-log.ts 的做法一致。
 */
import type { CommandRequestId } from "@omp-studio/client-contract";

import { activeFilters, comparesMetadata, filterHistory, reachableFrom } from "./idea-git-filter.js";
import { prepareGraph, type GraphCommitInput, type GraphRef, type PreparedGraph } from "./idea-git-graph.js";
import { indexKey, pruneIndex, type IdeaGitIndex, type IndexedCommit } from "./idea-git-index.js";
import { IdeaGitGitError, type IdeaGitProcess, type IdeaGitRunOptions } from "./idea-git-process.js";
import { readRefs } from "./idea-git-refs.js";
import type { IdeaGitCommit, IdeaGitFilters, IdeaGitLogPage, IdeaGitRefs } from "./idea-git-shared.js";

const RECORD = "\u001e";
// IDEA 的 GitLogUtil.LOG_ALL：不带 --all，这样不包含贮藏之类的其他引用。
const LOG_REFS = ["--date-order", "HEAD", "--branches", "--remotes", "--tags"];
const HASH_FORMAT = "%H %ct %P";
const META_FORMAT = "%H%x00%aI%x00%an%x00%s%x1e";
const EMPTY_PAGE: IdeaGitLogPage = { commits: [], rows: [], width: 0, hasMore: false };
/** 一次读全部提交号、全部提交说明，或者按路径找提交时，输出可能有好几兆；64 MB 大约够六十万个提交的提交号。 */
const LARGE_OUTPUT = 64 * 1024 * 1024;

const words = (value: string | undefined): string => (value ?? "").trim();

/** `git log --format=%H %ct %P` 的输出：一行一个提交，依次是提交号、提交时间、父提交。 */
export function parseHashes(stdout: string): GraphCommitInput[] {
  return stdout.split("\n").map(line => line.trim()).filter(line => line !== "").map(line => {
    const [id = "", committedAt = "0", ...rest] = line.split(" ");
    return { id, parents: rest.filter(parent => parent !== ""), timestamp: Number(committedAt) || 0 };
  }).filter(commit => commit.id !== "");
}

/** `git log --format=%H%x00%aI%x00%an%x00%s` 的输出：提交号、作者时间、作者、说明。 */
export function parseMeta(stdout: string): Map<string, IndexedCommit> {
  return new Map(stdout.split(RECORD).map(text => text.replace(/^\n/, "")).filter(text => text !== "").map(text => {
    const [oid = "", authoredAt = "", author = "", subject = ""] = text.split("\0");
    return [oid, { subject, author, authoredAt }] as const;
  }).filter(([oid]) => oid !== ""));
}

/** 头提交和颜色用的引用。`%(refname:short)` 给出的远程分支名自带 `远程名/` 前缀；标签只参与定颜色。 */
export function headRefsOf(refs: IdeaGitRefs): GraphRef[] {
  const layoutRank = (name: string, remote: boolean): number => (remote ? (/^origin\/(master|main)$/u.test(name) ? 0 : 1) : (name === "master" || name === "main" ? 2 : 3));
  const detached = refs.head.oid !== undefined && refs.head.branch === undefined;
  return [
    ...refs.local.map(branch => ({ oid: branch.oid, labelRank: 0, layoutRank: layoutRank(branch.name, false), name: branch.name })),
    ...refs.remote.map(branch => ({ oid: branch.oid, labelRank: 1, layoutRank: layoutRank(branch.name, true), name: branch.name })),
    ...(detached && refs.head.oid !== undefined ? [{ oid: refs.head.oid, labelRank: 2, layoutRank: 5, name: "HEAD" }] : []),
    ...refs.tags.map(tag => ({ oid: tag.oid, labelRank: 3, layoutRank: 4, name: tag.name })),
  ];
}

/** 这个提交上的装饰，和 `git log --format=%D` 一个样子：`HEAD -> main, origin/main, tag: v1.0`。引用都在手上，不用再问 git。 */
export function decorationsOf(oid: string, refs: IdeaGitRefs): string {
  const byName = (left: { readonly name: string }, right: { readonly name: string }): number => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
  const head = refs.head.oid !== oid ? [] : [refs.head.branch === undefined ? "HEAD" : `HEAD -> ${refs.head.branch}`];
  return [
    ...head,
    // 和 git 的 %D 一样：当前分支已经写在 HEAD -> 后面，不再重复列一遍。
    ...refs.local.filter(branch => branch.oid === oid && branch.name !== (refs.head.oid === oid ? refs.head.branch : undefined)).sort(byName).map(branch => branch.name),
    ...refs.remote.filter(branch => branch.oid === oid).sort(byName).map(branch => branch.name),
    ...refs.tags.filter(tag => tag.oid === oid).sort(byName).map(tag => `tag: ${tag.name}`),
  ].join(", ");
}

export interface ReadLogOptions {
  readonly requestId?: CommandRequestId;
  /** 磁盘索引：第一次用过滤器时才读（首屏读它比问 git 要几十行说明还慢）。读过的说明下次打开不用再问 git，路径过滤器的结果也留着。 */
  readonly index?: IdeaGitIndex | undefined;
  /** 内存缓存：同一个仓库、引用没变时，接着用上次读进来的历史和顺序，不再问 git。 */
  readonly cache?: IdeaGitLogCache | undefined;
  /** 调用方手里的仓库指纹（IdeaGitRefs.fingerprint）。和缓存里的一样，就不用再读一遍分支和提交号。 */
  readonly fingerprint?: string | undefined;
  /** 调用方刚读到的分支和标签，和 `fingerprint` 配套。内存里还没有这个仓库的缓存时，有它就不用再读一遍。 */
  readonly refs?: IdeaGitRefs | undefined;
  readonly filters?: IdeaGitFilters | undefined;
}

/** 一个仓库读进内存的东西。只活在 worker 线程里，应用关掉就没了；要留到下次的走磁盘索引。 */
interface Loaded {
  readonly repositoryRoot: string;
  readonly fingerprint: string;
  readonly refs: IdeaGitRefs;
  readonly history: readonly GraphCommitInput[];
  /** 不过滤时的显示顺序。 */
  readonly graph: PreparedGraph;
  /** 读过的提交说明。 */
  readonly meta: Map<string, IndexedCommit>;
  /** 路径 → 改过它的提交。 */
  paths: Record<string, readonly string[]>;
  /** 磁盘索引的样子：上次写进去的有多少提交、哪份路径结果；和现在的对不上就该再写一次。还没读过索引时是 undefined，这时也不写。 */
  saved: { commits: number; paths: Record<string, readonly string[]> } | undefined;
}

/** 只记最近一个仓库：面板一次只看一个仓库，换仓库再换。 */
export class IdeaGitLogCache {
  #loaded: Loaded | undefined;

  /** 调用方给的指纹和上次这个仓库的一样：上次的东西都还能用。 */
  peek(repositoryRoot: string, fingerprint: string | undefined): Loaded | undefined {
    const loaded = this.#loaded;
    return loaded !== undefined && fingerprint !== undefined && loaded.repositoryRoot === repositoryRoot && loaded.fingerprint === fingerprint ? loaded : undefined;
  }

  remember(loaded: Loaded): void {
    this.#loaded = loaded;
  }
}

/**
 * 最新的 count 行提交，按显示顺序；这个目录不属于任何 Git 仓库时返回 undefined。
 * 带了过滤器时，只留下同时符合五类条件的提交，再把它们连成一张图。
 * 位置和连线只给这次要的行算（adrs/006）：翻到哪一页算到哪一页。
 */
export async function readLog(git: IdeaGitProcess, repositoryRoot: string, count: number, options: ReadLogOptions = {}): Promise<IdeaGitLogPage | undefined> {
  const { requestId, index, cache, filters = {} } = options;
  const run: IdeaGitRunOptions = requestId === undefined ? {} : { requestId };
  const hit = cache?.peek(repositoryRoot, options.fingerprint);
  let refs: IdeaGitRefs;
  let history: readonly GraphCommitInput[];
  if (hit !== undefined) {
    refs = hit.refs;
    history = hit.history;
  } else {
    // 调用方刚读过分支和标签（拿指纹的那一次），首屏不用再读一遍。
    const fresh = options.refs !== undefined && options.refs.fingerprint === options.fingerprint ? options.refs : await readRefs(git, repositoryRoot, requestId);
    if (fresh === undefined) return undefined;
    refs = fresh;
    try {
      history = parseHashes(await git.git("log", repositoryRoot, { ...run, outputLimit: LARGE_OUTPUT, args: [...LOG_REFS, `--format=${HASH_FORMAT}`] }));
    } catch (error) {
      // 还没有任何提交的仓库解析不了 HEAD，这是正常状态。
      if (error instanceof IdeaGitGitError && error.kind === "exit" && /does not have any commits yet|bad revision|ambiguous argument 'HEAD'/u.test(error.stderr)) return EMPTY_PAGE;
      throw error;
    }
  }

  const key = indexKey(refs.commonDir, repositoryRoot);
  const filtering = activeFilters(filters);
  const comparing = comparesMetadata(filters);
  const path = words(filters.path);
  // 磁盘索引首屏不读：大仓库的索引有十几 MB，读一遍比问 git 要几十行说明还慢。第一次按说明、作者、时间或路径过滤时才读；
  // 读的时候引用变了，就删掉已经不在历史里的提交、清空路径结果（pruneIndex），整份重写。内存里有的以内存为准，索引只补缺的。
  const stored = index !== undefined && (comparing || path !== "") && hit?.saved === undefined ? index.load(key) : undefined;
  const pruned = stored === undefined ? undefined : pruneIndex(stored, new Set(history.map(commit => commit.id)), refs.fingerprint);
  const meta = hit?.meta ?? new Map<string, IndexedCommit>();
  for (const [oid, commit] of Object.entries(pruned?.commits ?? {})) if (!meta.has(oid)) meta.set(oid, commit);
  let paths: Record<string, readonly string[]> = pruned === undefined ? hit?.paths ?? {} : { ...pruned.paths, ...hit?.paths };
  let saved = hit?.saved ?? (stored === undefined ? undefined : { commits: stored.fingerprint !== refs.fingerprint ? -1 : meta.size, paths });
  const readMeta = async (ids: readonly string[]): Promise<void> => {
    if (ids.length === 0) return;
    // 提交号从标准输入给，不受命令行长度限制；--no-walk=unsorted 按给出的顺序输出。
    const output = await git.git("log", repositoryRoot, { ...run, outputLimit: LARGE_OUTPUT, args: ["--no-walk=unsorted", `--format=${META_FORMAT}`, "--stdin"], input: `${ids.join("\n")}\n` });
    for (const [oid, commit] of parseMeta(output)) meta.set(oid, commit);
  };

  // 说明、作者、日期三类过滤器要拿每一个提交的说明来比，先把全部说明读齐；分支、路径两类各自算出一个范围，只读显示出来的行。
  if (comparing) await readMeta(history.filter(commit => !meta.has(commit.id)).map(commit => commit.id));
  let within: ReadonlySet<string> | undefined;
  const branch = words(filters.branch);
  if (branch !== "") {
    const tip = [...refs.local, ...refs.remote].find(ref => ref.name === branch)?.oid ?? refs.tags.find(tag => tag.name === branch)?.oid;
    within = tip === undefined ? new Set<string>() : reachableFrom(tip, new Map(history.map(commit => [commit.id, commit.parents] as const)));
  }
  let touching: ReadonlySet<string> | undefined;
  if (path !== "") {
    if (paths[path] === undefined) {
      const found = (await git.git("log", repositoryRoot, { ...run, outputLimit: LARGE_OUTPUT, args: [...LOG_REFS, "--format=%H", "--", path] })).split("\n").map(line => line.trim()).filter(line => line !== "");
      paths = { ...paths, [path]: found };
    }
    touching = new Set(paths[path]);
  }
  const reduced = filtering ? filterHistory(history, meta, filters, within, touching) : history;
  const heads = headRefsOf(refs);
  // 不过滤时的顺序只取决于引用，引用没变就还是上次的；过滤后的历史每次可能不一样，它的顺序现算。
  const graph = hit?.graph ?? prepareGraph(history, heads);
  const view = filtering ? prepareGraph(reduced, heads) : graph;
  const shown = view.order.slice(0, count);
  if (!comparing) await readMeta(shown.map(node => reduced[node]?.id ?? "").filter(id => id !== "" && !meta.has(id)));

  // 磁盘索引读过才写：没读过时手里只有几行说明，写下去会把整份索引冲掉。
  if (index !== undefined && saved !== undefined && (saved.commits !== meta.size || saved.paths !== paths)) {
    index.save(key, { version: 1, fingerprint: refs.fingerprint, commits: Object.fromEntries(meta), paths });
    saved.commits = meta.size;
    saved.paths = paths;
  }
  if (cache !== undefined) {
    // 缓存里记着最新的路径结果和磁盘索引的样子，下次接着用。
    if (hit === undefined) cache.remember({ repositoryRoot, fingerprint: refs.fingerprint, refs, history, graph, meta, paths, saved });
    else Object.assign(hit, { paths, saved });
  }

  const rows = view.rows(shown.length);
  return {
    // git 没有给出说明的提交也占一行，说明留空。
    commits: shown.map((node): IdeaGitCommit => {
      const entry = reduced[node];
      const commit = entry === undefined ? undefined : meta.get(entry.id);
      return entry === undefined
        ? { oid: "", parents: [], subject: "", author: "", authoredAt: "", decorations: "" }
        : { oid: entry.id, parents: entry.parents, subject: commit?.subject ?? "", author: commit?.author ?? "", authoredAt: commit?.authoredAt ?? "", decorations: decorationsOf(entry.id, refs) };
    }),
    rows,
    width: rows.reduce((widest, row) => Math.max(widest, row.through.length + 1), 0),
    hasMore: reduced.length > shown.length,
  };
}
