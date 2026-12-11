/**
 * [fork] IdeaGit 引擎：多个日志单元的日志视图（adrs/007）。
 *
 * `merged`   各单元的提交交错成一条时间线：每个单元内部保持 `git log --date-order`，按单元拼接后交给 prepareGraph
 *            （IDEA 的 Bek 移植）按时间块交错，排一次。不按提交时间给跨单元的提交排全序：时间戳倒置的历史会把父提交排到子提交前面。
 * `sections` 每个单元自成一段，各排各的；窗口按单元给。
 * IDEA 2025.2 的对应物（plugins/vcs-git/lib/vcs-git.jar 的反编译）：GitLogProvider.readAllHashes、readMetadata 按仓库根各读一份提交，
 * 提交装进同一个日志模型，身份是「仓库 + 提交号」。IDEA 2025.2 的日志树没有分组（按目录分组只剩分支面板的
 * BranchesDashboardActions），分段视图是这里自己的设计。
 *
 * 翻页只传窗口（硬性要求 19）：合并时间线连同它用到的单元只留当前这一份，键是各单元的指纹加过滤器。
 * 翻下一页时键不变：不读单元、不重排，只补读窗口里缺的提交说明。
 */
import { basename, relative } from "node:path";

import { comparesMetadata } from "./idea-git-filter.js";
import { prepareGraph, type GraphCommitInput, type GraphRef, type PreparedGraph } from "./idea-git-graph.js";
import {
  commitWeight,
  decorationsOf,
  fitPage,
  headRefsOf,
  loadUnit,
  readMeta,
  readUnitWindow,
  scopeOf,
  settleIndex,
  type IdeaGitUnitHistory,
  type IdeaGitUnitPage,
  type UnitOptions,
  type UnitScope,
} from "./idea-git-log.js";
import { mapLimit, pathKey } from "./idea-git-repositories.js";
import type { IdeaGitProcess } from "./idea-git-process.js";
import type {
  IdeaGitCommit,
  IdeaGitFilters,
  IdeaGitLogPage,
  IdeaGitLogResult,
  IdeaGitLogSection,
  IdeaGitLogView,
  IdeaGitLogWindow,
  IdeaGitRefs,
  IdeaGitRepositorySummary,
  IdeaGitRepositoryUnit,
  IdeaGitUnitRef,
} from "./idea-git-shared.js";

/** 一次最多同时读几个单元：每个单元读起来有好几个 git 进程。 */
const LOAD_CONCURRENCY = 4;

export interface LogViewRequest {
  readonly workspaceRoot: string;
  readonly view: IdeaGitLogView;
  readonly units: readonly IdeaGitUnitRef[];
  readonly fingerprints: Readonly<Record<string, string>>;
  readonly windows: readonly IdeaGitLogWindow[];
  readonly filters?: IdeaGitFilters | undefined;
}

export type LogViewOptions = UnitOptions & {
  readonly merged?: IdeaGitMergedGraphs | undefined;
  /** 发现那一步的结果：里面的引用和调用方给的指纹对得上时，单元第一次读就不用再读一遍分支。 */
  readonly discovered?: readonly IdeaGitRepositoryUnit[] | undefined;
};

interface Member {
  /** 在请求的单元名单里排第几个：提交说自己是第几个仓库，说的就是它。 */
  readonly seat: number;
  readonly ref: IdeaGitUnitRef;
  readonly unit: IdeaGitUnitHistory;
  readonly scope: UnitScope;
}

/** 一份合并时间线。`owners`、`locals` 把合并后的第 n 个提交指回它所属的成员，和它在成员自己历史里的位置。 */
interface MergedView {
  readonly key: string;
  readonly members: readonly Member[];
  readonly graph: PreparedGraph;
  readonly owners: Int32Array;
  readonly locals: Int32Array;
}

/** 合并时间线只留当前这一份。它攥着自己用到的单元，这些单元被内存缓存淘汰了也还能接着翻页。 */
export class IdeaGitMergedGraphs {
  #view: MergedView | undefined;

  get(key: string): MergedView | undefined {
    return this.#view?.key === key ? this.#view : undefined;
  }

  /** 最近排好的那一份，键对不对都给：重排时它用到的单元还能接着用。 */
  latest(): MergedView | undefined {
    return this.#view;
  }

  remember(view: MergedView): void {
    this.#view = view;
  }
}

const words = (value: string | undefined): string => (value ?? "").trim();
const isStale = (unit: IdeaGitUnitHistory, expected: string | undefined): boolean => expected !== undefined && expected !== unit.fingerprint;

/** 合并时间线的键：参与的单元、调用方手里它们的指纹、过滤器。哪一项变了都得重排。 */
function mergedKey(request: LogViewRequest, filters: IdeaGitFilters): string {
  return JSON.stringify([
    request.units.map(ref => [pathKey(ref.root), request.fingerprints[ref.key] ?? null]),
    words(filters.branch), words(filters.user), words(filters.from), words(filters.to), words(filters.text), words(filters.path),
  ]);
}

/** 发现那一步刚读过的引用：指纹对得上才给。 */
function discoveredFor(request: LogViewRequest, options: LogViewOptions, ref: IdeaGitUnitRef): IdeaGitRefs | undefined {
  const expected = request.fingerprints[ref.key];
  return options.discovered?.find(unit => unit.key === ref.key && unit.refs.fingerprint === expected)?.refs;
}

/** 这个单元相对工作区根目录的路径，一律用正斜杠；在工作区外时是绝对路径。 */
function unitPath(request: LogViewRequest, ref: IdeaGitUnitRef): string {
  const path = relative(request.workspaceRoot, ref.root).replaceAll("\\", "/");
  if (path === "") return ".";
  // `..` 开头的路径指到工作区外面去了。
  return path === ".." || path.startsWith("../") ? ref.root.replaceAll("\\", "/") : path;
}

/**
 * 路径过滤器相对工作区根目录，换成这个单元自己的相对路径（adrs/007：最里层的单元和上层的都查）。
 * 路径不落在这个单元里时返回 undefined：这个单元里没有它。
 */
export function unitPathOf(path: string, unit: string): string | undefined {
  const target = words(path).replace(/^\.\//u, "").replace(/\/+$/u, "");
  if (target === "") return undefined;
  if (unit === ".") return target;
  if (target === unit) return ".";
  if (target.startsWith(`${unit}/`)) return target.slice(unit.length + 1);
  // 过滤的路径是单元的上层目录：单元里的任何改动都算。
  return unit.startsWith(`${target}/`) ? "." : undefined;
}

/** 这个单元自己的过滤器：路径换成单元的相对路径。路径不落在这个单元里时返回 undefined：这个单元一段都不留。 */
function filtersFor(filters: IdeaGitFilters, request: LogViewRequest, ref: IdeaGitUnitRef): IdeaGitFilters | undefined {
  if (words(filters.path) === "") return filters;
  const mapped = unitPathOf(filters.path ?? "", unitPath(request, ref));
  return mapped === undefined ? undefined : { ...filters, path: mapped };
}

/** 给一页里的提交标上它属于第几个仓库。 */
function withRepository(repository: number, page: IdeaGitUnitPage): IdeaGitLogPage {
  return { ...page, commits: page.commits.map(commit => ({ repository, ...commit })) };
}

/** 仓库列表里的一项。单元没读出来时只有调用方给的根目录。 */
const summaryOf = (ref: IdeaGitUnitRef, unit: IdeaGitUnitHistory | undefined): IdeaGitRepositorySummary => ({ key: ref.key, label: basename(unit?.repositoryRoot ?? ref.root), path: unit?.repositoryRoot ?? ref.root });

/** 读一个成员：指纹变了的、读不出来的返回 undefined。`reusable` 是上一份合并时间线里同一个单元的历史，指纹没变就接着用。 */
async function loadMember(git: IdeaGitProcess, request: LogViewRequest, filters: IdeaGitFilters, ref: IdeaGitUnitRef, seat: number, reusable: IdeaGitUnitHistory | undefined, options: LogViewOptions): Promise<Member | undefined> {
  const expected = request.fingerprints[ref.key];
  const unit = reusable !== undefined && reusable.fingerprint === expected
    ? reusable
    : await loadUnit(git, ref, { ...options, fingerprint: expected, refs: discoveredFor(request, options, ref) });
  if (unit === undefined || isStale(unit, expected)) return undefined;
  const own = filtersFor(filters, request, ref);
  // 路径过滤器不落在这个单元里：它一行都不出，不用求值。
  const scope: UnitScope = own === undefined ? { reduced: [], comparing: comparesMetadata(filters) } : await scopeOf(git, unit, own, options);
  return { seat, ref, unit, scope };
}

/**
 * 有没有哪个提交号被两个成员都用到：自己的提交、父提交、引用指的提交都算。图按提交号建索引，重样了就得给提交号带上单元，
 * 一个单元里的提交才会和另一个单元里同一个提交号（克隆出来的仓库）连到一起去。一发现就返回。
 */
function sharesIds(members: readonly Member[]): boolean {
  const owner = new Map<string, number>();
  const visit = (id: string, index: number): boolean => {
    const first = owner.get(id);
    if (first === undefined) {
      owner.set(id, index);
      return false;
    }
    return first !== index;
  };
  return members.some((member, index) => {
    let previous: string | undefined;
    for (const commit of member.scope.reduced) {
      if (visit(commit.id, index)) return true;
      // 显示顺序上紧挨着的上一个提交就是第一父提交，是自己的，不用再查。
      for (const parent of commit.parents) if (parent !== previous && visit(parent, index)) return true;
      previous = commit.id;
    }
    return headRefsOf(member.unit.refs).some(ref => visit(ref.oid, index));
  });
}

/** 把各成员的历史拼成一份，排一次。 */
function merge(key: string, members: readonly Member[]): MergedView {
  // 提交的身份是「单元 + 提交号」（硬性要求 10）。两个单元用到同一个提交号时，交给图的提交号带上单元；
  // 各用各的时候原样交给 prepareGraph，不为几十万个提交再拷一份。
  const scoped = members.length > 1 && sharesIds(members);
  const total = members.reduce((sum, member) => sum + member.scope.reduced.length, 0);
  const input: GraphCommitInput[] = new Array(total);
  const owners = new Int32Array(total);
  const locals = new Int32Array(total);
  const heads: GraphRef[] = [];
  let at = 0;
  members.forEach((member, index) => {
    const prefix = scoped ? `${index}\u0000` : undefined;
    for (const [local, commit] of member.scope.reduced.entries()) {
      input[at] = prefix === undefined ? commit : { ...commit, id: prefix + commit.id, parents: commit.parents.map(parent => prefix + parent) };
      owners[at] = index;
      locals[at] = local;
      at += 1;
    }
    heads.push(...headRefsOf(member.unit.refs).map(ref => (prefix === undefined ? ref : { ...ref, oid: prefix + ref.oid })));
  });
  return { key, members, graph: prepareGraph(input, heads), owners, locals };
}

/** 分段视图里一段是空的：路径过滤器不落在这个单元里，它一行都不出。 */
const nothing = (window: IdeaGitLogWindow): IdeaGitLogPage => ({ offset: window.offset, commits: [], rows: [], width: 0, hasMore: false });

/**
 * 分段视图：每个窗口是一个单元的一段，按请求的顺序逐个取。
 * 仓库列表按请求的顺序给全，没读出来的也占一个位置：提交说自己是第几个仓库，下标就是请求里单元的顺序。
 */
async function sections(git: IdeaGitProcess, request: LogViewRequest, filters: IdeaGitFilters, options: LogViewOptions, stale: string[]): Promise<IdeaGitLogResult> {
  const seats = new Map(request.units.map((ref, seat) => [ref.key, seat] as const));
  const loaded = new Map<string, IdeaGitUnitHistory>();
  const result: IdeaGitLogSection[] = [];
  for (const window of request.windows) {
    const seat = window.unit === undefined ? undefined : seats.get(window.unit);
    const ref = seat === undefined ? undefined : request.units[seat];
    const unit = ref === undefined ? undefined : await loadUnit(git, ref, { ...options, fingerprint: request.fingerprints[ref.key], refs: discoveredFor(request, options, ref) });
    if (ref === undefined || seat === undefined || unit === undefined || isStale(unit, request.fingerprints[ref.key])) {
      stale.push(window.unit ?? "");
      continue;
    }
    const own = filtersFor(filters, request, ref);
    result.push({ unit: ref.key, page: withRepository(seat, own === undefined ? nothing(window) : await readUnitWindow(git, unit, own, window.offset, window.count, options)) });
    loaded.set(ref.key, unit);
  }
  return { repositories: request.units.map(ref => summaryOf(ref, loaded.get(ref.key))), sections: result, stale };
}

/** 合并视图：一个窗口。合并时间线按缓存里的键复用，键变了才重读单元、重排。 */
async function merged(git: IdeaGitProcess, request: LogViewRequest, filters: IdeaGitFilters, options: LogViewOptions, stale: string[]): Promise<IdeaGitLogResult> {
  const key = mergedKey(request, filters);
  let view = options.merged?.get(key);
  if (view === undefined) {
    const previous = options.merged?.latest();
    const loaded = await mapLimit(request.units.map((_, seat) => seat), LOAD_CONCURRENCY, seat => {
      const ref = request.units[seat]!;
      return loadMember(git, request, filters, ref, seat, previous?.members.find(member => member.ref.key === ref.key)?.unit, options);
    });
    const members: Member[] = [];
    for (const [seat, member] of loaded.entries()) {
      if (member === undefined) stale.push(request.units[seat]!.key);
      else members.push(member);
    }
    view = merge(key, members);
    options.merged?.remember(view);
  }

  const timeline: MergedView = view;
  const window = request.windows[0];
  const first = Math.min(timeline.graph.count, Math.max(0, window?.offset ?? 0));
  const end = Math.min(timeline.graph.count, first + Math.max(0, window?.count ?? 0));
  const rows = timeline.graph.window(first, end - first);
  // 窗口里缺的提交说明按单元补读。按说明、作者、时间过滤时，求过滤器那一步已经读齐了。
  if (!comparesMetadata(filters)) {
    const pending = new Map<number, string[]>();
    for (let row = first; row < end; row += 1) {
      const node = timeline.graph.order[row] ?? 0;
      const owner = timeline.owners[node] ?? 0;
      const entry = timeline.members[owner]?.scope.reduced[timeline.locals[node] ?? 0];
      if (entry === undefined || timeline.members[owner]?.unit.meta.has(entry.id) !== false) continue;
      const ids = pending.get(owner);
      if (ids === undefined) pending.set(owner, [entry.id]);
      else ids.push(entry.id);
    }
    await Promise.all([...pending].map(([owner, ids]) => readMeta(git, timeline.members[owner]!.unit, ids, options)));
  }
  // 磁盘索引读过才写：求过滤器时读进来的说明、这一窗口补读的说明，都该落盘。
  for (const member of timeline.members) settleIndex(member.unit, options.index);
  const commits: IdeaGitCommit[] = [];
  for (let row = first; row < end; row += 1) {
    const node = timeline.graph.order[row] ?? 0;
    const owner = timeline.owners[node] ?? 0;
    const member = timeline.members[owner];
    const entry = member?.scope.reduced[timeline.locals[node] ?? 0];
    const commit = entry === undefined ? undefined : member?.unit.meta.get(entry.id);
    commits.push(entry === undefined || member === undefined
      ? { repository: timeline.members[owner]?.seat ?? owner, oid: "", parents: [], subject: "", author: "", authoredAt: "", decorations: "" }
      : { repository: member.seat, oid: entry.id, parents: entry.parents, subject: commit?.subject ?? "", author: commit?.author ?? "", authoredAt: commit?.authoredAt ?? "", decorations: decorationsOf(entry.id, member.unit.refs) });
  }
  const kept = fitPage(rows, commits.map(commitWeight));
  // 仓库列表按请求的顺序给全，没读出来的也占一个位置：提交说自己是第几个仓库，下标就是请求里单元的顺序。
  const seated = new Map(timeline.members.map(member => [member.seat, member]));
  return {
    repositories: request.units.map((ref, seat) => summaryOf(ref, seated.get(seat)?.unit)),
    sections: [{
      unit: undefined,
      page: { offset: first, commits: commits.slice(0, kept), rows: rows.slice(0, kept), width: rows.slice(0, kept).reduce((widest, row) => Math.max(widest, row.through.length + 1), 0), hasMore: timeline.graph.count > first + kept },
    }],
    stale,
  };
}

/** 取日志的若干个窗口，交给面板（adrs/007）。指纹变了的单元、读不出来的单元列在 `stale` 里，调用方重读它们的引用再来。 */
export async function readLogView(git: IdeaGitProcess, request: LogViewRequest, options: LogViewOptions = {}): Promise<IdeaGitLogResult> {
  const filters = request.filters ?? {};
  const stale: string[] = [];
  return request.view === "sections" ? sections(git, request, filters, options, stale) : merged(git, request, filters, options, stale);
}
