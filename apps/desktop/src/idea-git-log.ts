/**
 * [fork] IdeaGit 引擎：一个日志单元的提交日志。和 IDEA 的 GitLogProvider 一样分两步：
 *   readAllHashes  先读全部提交的提交号、提交时间和父提交，图一次排完。往前翻页只是多显示几行，已经显示的行不会变。
 *   readMetadata   再只读用得上的提交说明；读过的放进磁盘索引，第二次打开不用再读。
 * 过滤器在内存里的这份历史上求值（idea-git-filter.ts），不为过滤器再起 git 进程。
 * 一个单元是同一个公共目录的几个 worktree（adrs/007）：读提交可以从任何一个 worktree 读，磁盘索引按公共目录存一份。
 * 字段用 NUL 分隔（log 认 `%x00`），记录用 %x1e 分隔，和上游 git-log.ts 的做法一致。
 */
import type { CommandRequestId } from "@omp-studio/client-contract";

import { activeFilters, comparesMetadata, filterHistory, reachableFrom } from "./idea-git-filter.js";
import { prepareGraph, type GraphCommitInput, type GraphRef, type PreparedGraph } from "./idea-git-graph.js";
import { indexKey, pruneIndex, type IdeaGitIndex, type IndexedCommit } from "./idea-git-index.js";
import { IdeaGitGitError, type IdeaGitProcess, type IdeaGitRunOptions } from "./idea-git-process.js";
import { readRefs } from "./idea-git-refs.js";
import { pathKey, unitKey as unitKeyOf } from "./idea-git-repositories.js";
import type { IdeaGitFilters, IdeaGitGraphRow, IdeaGitRefs } from "./idea-git-shared.js";

const RECORD = "\u001e";
// IDEA 的 GitLogUtil.LOG_ALL：不带 --all，这样不包含贮藏之类的其他引用。
const LOG_REFS = ["--date-order", "HEAD", "--branches", "--remotes", "--tags"];
const HASH_FORMAT = "%H %ct %P";
const META_FORMAT = "%H%x00%aI%x00%an%x00%s%x1e";
/** 一次读全部提交号、全部提交说明，或者按路径找提交时，输出可能有好几兆；64 MB 大约够六十万个提交的提交号。 */
const LARGE_OUTPUT = 64 * 1024 * 1024;
/** 内存里最多留几个单元：第 5 个再被看到时要重读它的全部提交号（git/git 的克隆约 0.4 秒）。 */
export const CACHE_UNITS = 4;
/** 一页最多这么重（按 JSON 的大小估，见 fitPage）：行里横穿的线多的时候，要的行数给不全就少给几行。 */
export const PAGE_BYTES = 900 * 1024;

const words = (value: string | undefined): string => (value ?? "").trim();
const runOptions = (options: UnitOptions): IdeaGitRunOptions => (options.requestId === undefined ? {} : { requestId: options.requestId });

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

export interface UnitOptions {
  readonly requestId?: CommandRequestId;
  /** 磁盘索引：第一次用过滤器时才读（首屏读它比问 git 要几十行说明还慢）。读过的说明下次打开不用再问 git，路径过滤器的结果也留着。 */
  readonly index?: IdeaGitIndex | undefined;
  /** 内存缓存：同一个单元、引用没变时，接着用上次读进来的历史和顺序，不再问 git。 */
  readonly cache?: IdeaGitLogCache | undefined;
  /** 调用方手里的单元指纹（IdeaGitRefs.fingerprint）。和缓存里的一样，就不用再读一遍分支和提交号。 */
  readonly fingerprint?: string | undefined;
  /** 调用方刚读到的引用（发现那一步读的），和 `fingerprint` 配套。内存里还没有这个单元的缓存时，有它就不用再读一遍。 */
  readonly refs?: IdeaGitRefs | undefined;
}

/** 一个日志单元读进内存的东西。只活在 worker 线程里，应用关掉就没了；要留到下次的走磁盘索引。 */
export interface IdeaGitUnitHistory {
  /** 单元的键：公共目录的哈希。 */
  readonly key: string;
  /** 读它用的那个工作树：读提交说明、按路径找提交都在这里跑。同一个单元换一个工作树读，提交和顺序都一样。 */
  readonly repositoryRoot: string;
  readonly fingerprint: string;
  readonly refs: IdeaGitRefs;
  readonly history: readonly GraphCommitInput[];
  /** 不过滤时的显示顺序。 */
  readonly graph: PreparedGraph;
  /** 读过的提交说明。 */
  readonly meta: Map<string, IndexedCommit>;
  /** 路径（相对 `repositoryRoot`）→ 改过它的提交。只对写下它时的那份引用有效。 */
  paths: Record<string, readonly string[]>;
  /** 磁盘索引的样子：上次写进去的有多少提交、哪份路径结果；和现在的对不上就该再写一次。还没读过索引时是 undefined，这时也不写。 */
  saved: { commits: number; paths: Record<string, readonly string[]> } | undefined;
}

/** 内存缓存有上限（硬性要求 19）：最近用过的 CACHE_UNITS 个单元。合并视图自己留着它用到的单元（idea-git-log-view.ts）。 */
export class IdeaGitLogCache {
  readonly #units = new Map<string, IdeaGitUnitHistory>();
  /** 读过的单元里，工作树目录 → 单元的键。只给了目录（没带单元）的调用靠它找到单元。 */
  readonly #keys = new Map<string, string>();

  /** 这个单元上次读进来的那一版，不管引用变没变。 */
  last(key: string, root: string): IdeaGitUnitHistory | undefined {
    return this.#units.get(key) ?? this.#units.get(this.#keys.get(pathKey(root)) ?? "");
  }

  /** 调用方给的指纹和上次这个单元的一样：上次的东西都还能用。 */
  peek(key: string, root: string, fingerprint: string | undefined): IdeaGitUnitHistory | undefined {
    const unit = this.last(key, root);
    if (unit === undefined || fingerprint === undefined || unit.fingerprint !== fingerprint) return undefined;
    // 刚用过的放到最后：淘汰从最久没用的开始。
    this.#units.delete(unit.key);
    this.#units.set(unit.key, unit);
    return unit;
  }

  remember(unit: IdeaGitUnitHistory): void {
    this.#units.delete(unit.key);
    this.#units.set(unit.key, unit);
    this.#keys.set(pathKey(unit.repositoryRoot), unit.key);
    for (const key of this.#units.keys()) {
      if (this.#units.size <= CACHE_UNITS) break;
      this.#units.delete(key);
    }
  }
}

/**
 * 把一个日志单元读进内存。缓存里有引用没变的那一份就接着用；没有就读引用和全部提交号，排一次图。
 * 这个目录不属于任何 Git 仓库时返回 undefined。
 */
export async function loadUnit(git: IdeaGitProcess, target: { readonly key?: string | undefined; readonly root: string }, options: UnitOptions = {}): Promise<IdeaGitUnitHistory | undefined> {
  const key = target.key ?? "";
  const hit = options.cache?.peek(key, target.root, options.fingerprint);
  if (hit !== undefined) return hit;
  const fresh = options.refs !== undefined && options.refs.fingerprint === options.fingerprint ? options.refs : await readRefs(git, target.root, options.requestId);
  if (fresh === undefined) return undefined;
  const previous = options.cache?.last(key, target.root);
  let history: readonly GraphCommitInput[];
  try {
    history = parseHashes(await git.git("log", target.root, { ...runOptions(options), outputLimit: LARGE_OUTPUT, args: [...LOG_REFS, `--format=${HASH_FORMAT}`] }));
  } catch (error) {
    // 还没有任何提交的仓库解析不了 HEAD，这是正常状态。
    if (error instanceof IdeaGitGitError && error.kind === "exit" && /does not have any commits yet|bad revision|ambiguous argument 'HEAD'/u.test(error.stderr)) history = [];
    else throw error;
  }
  const live = new Set(history.map(commit => commit.id));
  const unit: IdeaGitUnitHistory = {
    key: unitKeyOf(fresh.commonDir),
    repositoryRoot: target.root,
    fingerprint: fresh.fingerprint,
    refs: fresh,
    history,
    graph: prepareGraph(history, headRefsOf(fresh)),
    // 提交说明不会变：上一个版本里读过的说明接着用，只留还在历史里的。
    meta: new Map([...previous?.meta ?? []].filter(([oid]) => live.has(oid))),
    paths: previous !== undefined && previous.fingerprint === fresh.fingerprint ? previous.paths : {},
    saved: previous?.saved,
  };
  options.cache?.remember(unit);
  return unit;
}

/** 过滤器在一个单元上求值的结果。 */
export interface UnitScope {
  /** 过滤后留下的提交，还是 `git log --date-order` 的顺序；没有过滤器时就是全部历史。 */
  readonly reduced: readonly GraphCommitInput[];
  /** 说明、作者、日期三类过滤器要拿每一个提交的说明来比：这时全部说明都已读齐。 */
  readonly comparing: boolean;
}

/** 读这些提交的说明，补进内存。提交号从标准输入给，不受命令行长度限制；--no-walk=unsorted 按给出的顺序输出。 */
export async function readMeta(git: IdeaGitProcess, unit: IdeaGitUnitHistory, ids: readonly string[], options: UnitOptions = {}): Promise<void> {
  if (ids.length === 0) return;
  const output = await git.git("log", unit.repositoryRoot, { ...runOptions(options), outputLimit: LARGE_OUTPUT, args: ["--no-walk=unsorted", `--format=${META_FORMAT}`, "--stdin"], input: `${ids.join("\n")}\n` });
  for (const [oid, commit] of parseMeta(output)) unit.meta.set(oid, commit);
}

/** 磁盘索引读过才写：没读过时手里只有几行说明，写下去会把整份索引冲掉。 */
export function settleIndex(unit: IdeaGitUnitHistory, index: IdeaGitIndex | undefined): void {
  if (index === undefined || unit.saved === undefined || (unit.saved.commits === unit.meta.size && unit.saved.paths === unit.paths)) return;
  index.save(indexKey(unit.refs.commonDir), { version: 1, fingerprint: unit.fingerprint, commits: Object.fromEntries(unit.meta), paths: unit.paths });
  unit.saved.commits = unit.meta.size;
  unit.saved.paths = unit.paths;
}

/**
 * 在一个单元上求过滤器：留下同时符合五类条件的提交，再把它们连成一张图，被过滤掉的提交不会把线截断。
 * 顺带把要比的说明读齐（先看磁盘索引，不够再问 git），路径过滤器的结果问一次 git 之后留在内存里。
 * 分支按名字在这个单元里求值（硬性要求 14）：它没有这个名字，就一个提交也不留。
 */
export async function scopeOf(git: IdeaGitProcess, unit: IdeaGitUnitHistory, filters: IdeaGitFilters, options: UnitOptions = {}): Promise<UnitScope> {
  const filtering = activeFilters(filters);
  const comparing = comparesMetadata(filters);
  const path = words(filters.path);
  // 磁盘索引首屏不读：大仓库的索引有十几 MB，读一遍比问 git 要几十行说明还慢。第一次按说明、作者、时间或路径过滤时才读；
  // 读的时候引用变了，就删掉已经不在历史里的提交、清空路径结果（pruneIndex），整份重写。内存里有的以内存为准，索引只补缺的。
  const stored = options.index !== undefined && (comparing || path !== "") && unit.saved === undefined ? options.index.load(indexKey(unit.refs.commonDir)) : undefined;
  const pruned = stored === undefined ? undefined : pruneIndex(stored, new Set(unit.history.map(commit => commit.id)), unit.fingerprint);
  for (const [oid, commit] of Object.entries(pruned?.commits ?? {})) if (!unit.meta.has(oid)) unit.meta.set(oid, commit);
  if (pruned !== undefined) unit.paths = { ...pruned.paths, ...unit.paths };
  if (unit.saved === undefined && stored !== undefined) unit.saved = { commits: stored.fingerprint !== unit.fingerprint ? -1 : unit.meta.size, paths: unit.paths };
  if (!filtering) return { reduced: unit.history, comparing };

  // 说明、作者、日期三类过滤器要拿每一个提交的说明来比，先把全部说明读齐；分支、路径两类只读显示出来的行。
  if (comparing) await readMeta(git, unit, unit.history.filter(commit => !unit.meta.has(commit.id)).map(commit => commit.id), options);
  let within: ReadonlySet<string> | undefined;
  const branch = words(filters.branch);
  if (branch !== "") {
    const tip = [...unit.refs.local, ...unit.refs.remote].find(ref => ref.name === branch)?.oid ?? unit.refs.tags.find(tag => tag.name === branch)?.oid;
    within = tip === undefined ? new Set<string>() : reachableFrom(tip, new Map(unit.history.map(commit => [commit.id, commit.parents] as const)));
  }
  let touching: ReadonlySet<string> | undefined;
  if (path !== "") {
    if (unit.paths[path] === undefined) {
      const found = (await git.git("log", unit.repositoryRoot, { ...runOptions(options), outputLimit: LARGE_OUTPUT, args: [...LOG_REFS, "--format=%H", "--", path] })).split("\n").map(line => line.trim()).filter(line => line !== "");
      unit.paths = { ...unit.paths, [path]: found };
    }
    touching = new Set(unit.paths[path]);
  }
  return { reduced: filterHistory(unit.history, unit.meta, filters, within, touching), comparing };
}

/** 一段里的一行。还没标它属于哪个仓库：合并、分段的视图按自己的仓库列表来标。 */
export interface IdeaGitUnitCommit {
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

/** 一个单元里的一段：从第 `offset` 行起的几行。 */
export interface IdeaGitUnitPage {
  /** 这一页从这一段的第几行开始。 */
  readonly offset: number;
  readonly commits: readonly IdeaGitUnitCommit[];
  readonly rows: readonly IdeaGitGraphRow[];
  /** 这一页所有行里最大的位置数。 */
  readonly width: number;
  /** 这一段还有更早的提交没取。 */
  readonly hasMore: boolean;
}

/**
 * 一个单元里从第 `offset` 行起的 `count` 行，按显示顺序。位置和连线只给这一窗口算（adrs/006）：翻到哪一页算到哪一页。
 * 窗口前面的行只推连线的状态，不建对象。
 */
export async function windowOf(git: IdeaGitProcess, unit: IdeaGitUnitHistory, scope: UnitScope, offset: number, count: number, options: UnitOptions = {}): Promise<IdeaGitUnitPage> {
  const { reduced } = scope;
  // 不过滤时的顺序只取决于引用，引用没变就还是上次的；过滤后的历史每次可能不一样，它的顺序现算。
  const view = reduced === unit.history ? unit.graph : prepareGraph(reduced, headRefsOf(unit.refs));
  const first = Math.min(reduced.length, Math.max(0, offset));
  const shown = view.order.slice(first, first + count);
  // 说明、作者、日期三类过滤器要全部说明都读过；其余情况只读显示出来的行。
  if (!scope.comparing) await readMeta(git, unit, shown.map(node => reduced[node]?.id ?? "").filter(id => id !== "" && !unit.meta.has(id)), options);
  settleIndex(unit, options.index);
  const rows = view.window(first, shown.length);
  // git 没有给出说明的提交也占一行，说明留空。
  const commits = shown.map((node): IdeaGitUnitCommit => {
    const entry = reduced[node];
    const commit = entry === undefined ? undefined : unit.meta.get(entry.id);
    return entry === undefined
      ? { oid: "", parents: [], subject: "", author: "", authoredAt: "", decorations: "" }
      : { oid: entry.id, parents: entry.parents, subject: commit?.subject ?? "", author: commit?.author ?? "", authoredAt: commit?.authoredAt ?? "", decorations: decorationsOf(entry.id, unit.refs) };
  });
  const kept = fitPage(rows, commits.map(commitWeight));
  return {
    offset: first,
    commits: commits.slice(0, kept),
    rows: rows.slice(0, kept),
    width: rows.slice(0, kept).reduce((widest, row) => Math.max(widest, row.through.length + 1), 0),
    hasMore: reduced.length > first + kept,
  };
}

/** 一个单元的一段：先求过滤器，再取窗口。 */
export async function readUnitWindow(git: IdeaGitProcess, unit: IdeaGitUnitHistory, filters: IdeaGitFilters, offset: number, count: number, options: UnitOptions = {}): Promise<IdeaGitUnitPage> {
  return windowOf(git, unit, await scopeOf(git, unit, filters, options), offset, count, options);
}

export interface ReadLogOptions extends UnitOptions {
  /** 从这一段的第几行开始。 */
  readonly offset?: number | undefined;
  readonly filters?: IdeaGitFilters | undefined;
}

/**
 * 只读一个仓库：第 `offset` 行起的 `count` 行提交，按显示顺序；这个目录不属于任何 Git 仓库时返回 undefined。
 * 面板经 idea-git-log-view.ts 按单元读；这个入口给一次只看一个仓库的调用方和测试。
 */
export async function readLog(git: IdeaGitProcess, repositoryRoot: string, count: number, options: ReadLogOptions = {}): Promise<IdeaGitUnitPage | undefined> {
  const unit = await loadUnit(git, { root: repositoryRoot }, options);
  return unit === undefined ? undefined : readUnitWindow(git, unit, options.filters ?? {}, options.offset ?? 0, count, options);
}

/** 一个提交的说明、作者、装饰在 JSON 里大概占多少字节。 */
export const commitWeight = (commit: { readonly subject: string; readonly author: string; readonly decorations: string; readonly parents: readonly string[] }): number =>
  commit.subject.length + commit.author.length + commit.decorations.length + 40 * commit.parents.length;

/**
 * 这一页给到第几行。行里横穿的线多的时候（大仓库按关键字过滤以后，一个提交连出上百条线），要的 200 行能有一两兆；
 * 按 JSON 的大小估超过 PAGE_BYTES 就截断，剩下的下一页接着取。至少给一行。
 */
export function fitPage(rows: readonly IdeaGitGraphRow[], weights: readonly number[]): number {
  let total = 0;
  for (let index = 0; index < weights.length; index += 1) {
    const row = rows[index];
    total += 240 + (weights[index] ?? 0) + 56 * (row?.through.length ?? 0) + 48 * ((row?.above.length ?? 0) + (row?.below.length ?? 0));
    if (total > PAGE_BYTES && index > 0) return index;
  }
  return weights.length;
}
