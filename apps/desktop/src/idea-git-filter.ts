/**
 * [fork] IdeaGit 过滤器：在已经读进内存的提交历史上求值，不为过滤器再起 git 进程（adrs/006）。
 * 纯函数：分支、路径两类的结果（哪些提交在范围内）由调用方算好传进来，这里只负责组合五类条件，
 * 再把留下的提交连成一张图。
 */
import type { GraphCommitInput } from "./idea-git-graph.js";
import type { IdeaGitFilters } from "./idea-git-shared.js";

export interface FilterableCommit {
  readonly subject: string;
  readonly author: string;
  /** ISO 8601。 */
  readonly authoredAt: string;
}

const words = (value: string | undefined): string => (value ?? "").trim();
const day = (iso: string): string => iso.slice(0, 10);

/** 有没有哪一类过滤器在起作用。 */
export function activeFilters(filters: IdeaGitFilters): boolean {
  return [filters.branch, filters.user, filters.from, filters.to, filters.text, filters.path].some(value => words(value) !== "");
}

/** 有没有哪一类过滤器要拿每一个提交的说明、作者、时间来比（分支、路径两类不用）。 */
export function comparesMetadata(filters: IdeaGitFilters): boolean {
  return [filters.user, filters.text, filters.from, filters.to].some(value => words(value) !== "");
}

/** 从 tip 沿着父提交能走到的前部提交。 */
export function reachableFrom(tip: string, parentsOf: ReadonlyMap<string, readonly string[]>): ReadonlySet<string> {
  const seen = new Set<string>();
  const stack = [tip];
  while (stack.length > 0) {
    const oid = stack.pop();
    if (oid === undefined || seen.has(oid)) continue;
    seen.add(oid);
    for (const parent of parentsOf.get(oid) ?? []) stack.push(parent);
  }
  return seen;
}

/**
 * 留下同时符合五类条件的提交，再把它们连成一张图，被过滤掉的提交不会把线截断。
 * 一个留下来的提交的父提交，从它原来的父提交往下找：沿第一父提交走，走到留下的提交为止；
 * 路上每个被过滤掉的合并，再从它其余的父提交各走一条线，同样沿第一父提交找到留下的提交为止，这些线自己不再分叉。
 * IDEA 的规则是所有路径都走：八万多个提交的仓库按关键字过滤时，一个提交会连出上千条线，画出来要二十多秒。
 * 这里丢掉的只是「藏在侧线里的合并下面」往上的那条线。
 * `history` 要按 git log --date-order 的顺序给（子提交在父提交前面）。
 */
export function filterHistory(
  history: readonly GraphCommitInput[],
  meta: ReadonlyMap<string, FilterableCommit>,
  filters: IdeaGitFilters,
  /** 分支过滤器选中的范围；`undefined` 表示没有这一类。 */
  within: ReadonlySet<string> | undefined,
  /** 路径过滤器选中的范围；`undefined` 表示没有这一类。 */
  touching: ReadonlySet<string> | undefined,
): readonly GraphCommitInput[] {
  const user = words(filters.user).toLowerCase();
  const keyword = words(filters.text).toLowerCase();
  const from = words(filters.from);
  const to = words(filters.to);
  const kept = history.filter(commit => {
    if (within !== undefined && !within.has(commit.id)) return false;
    if (touching !== undefined && !touching.has(commit.id)) return false;
    const info = meta.get(commit.id);
    if (user !== "" && !(info?.author ?? "").toLowerCase().includes(user)) return false;
    if (keyword !== "" && !(info?.subject ?? "").toLowerCase().includes(keyword) && !commit.id.startsWith(keyword)) return false;
    if (from !== "" && day(info?.authoredAt ?? "") < from) return false;
    if (to !== "" && day(info?.authoredAt ?? "") > to) return false;
    return true;
  });
  if (kept.length === history.length) return history;

  // 从留下的提交原来的父提交往下找。同一段被过滤掉的提交会被很多留下的提交走到，走过的每个提交都把结果记下来。
  const parentsOf = new Map(history.map(commit => [commit.id, commit.parents] as const));
  const keep = new Set(kept.map(commit => commit.id));
  /** 引出去的线：「自己这一段引出去的」，接上「后面那一段引出去的」。这样合起来不用复制整个集合。 */
  interface Sides { readonly own: readonly string[]; readonly rest: Sides | undefined }
  /** 沿第一父提交往下走的结果。 */
  interface Walk { readonly end: string | null; readonly sides: Sides | undefined }
  const ends = new Map<string, string | null>();
  const walks = new Map<string, Walk>();
  /**
   * 从 `start` 沿第一父提交往下走。`end` 是碰到的留下来的提交，走到根也没碰到是 null。
   * `sides` 是路上每个合并从它其余的父提交引出去的线的终点；这些线自己只沿第一父提交走，不再分叉。
   */
  const walk = (start: string): Walk => {
    const walked: string[] = [];
    let at = start;
    let result = walks.get(at);
    while (result === undefined) {
      if (keep.has(at)) {
        result = { end: at, sides: undefined };
        break;
      }
      const first = (parentsOf.get(at) ?? [])[0];
      if (first === undefined) {
        result = { end: null, sides: undefined };
        break;
      }
      walked.push(at);
      at = first;
      result = walks.get(at);
    }
    // 回头把走过的每一段接上它后面那一段。
    for (let index = walked.length - 1; index >= 0; index--) {
      const node = walked[index]!;
      const parents = parentsOf.get(node) ?? [];
      if (parents.length > 1) {
        const own: string[] = [];
        for (const side of parents.slice(1)) {
          const end = endOf(side);
          if (end !== null) own.push(end);
        }
        if (own.length > 0) result = { end: result.end, sides: { own, rest: result.sides } };
      }
      walks.set(node, result);
      ends.set(node, result.end);
    }
    return result;
  };
  /** 只沿第一父提交走，能碰到的留下来的提交。 */
  const endOf = (start: string): string | null => {
    const walked: string[] = [];
    let at = start;
    let end = ends.get(at);
    while (end === undefined) {
      if (keep.has(at)) {
        end = at;
        break;
      }
      const first = (parentsOf.get(at) ?? [])[0];
      if (first === undefined) {
        end = null;
        break;
      }
      walked.push(at);
      at = first;
      end = ends.get(at);
    }
    for (const oid of walked) ends.set(oid, end);
    return end ?? null;
  };
  return kept.map(commit => {
    const parents = [...new Set(commit.parents.flatMap(parent => {
      const { end, sides } = walk(parent);
      const targets: string[] = [];
      if (end !== null) targets.push(end);
      for (let rest = sides; rest !== undefined; rest = rest.rest) for (const oid of rest.own) targets.push(oid);
      return targets;
    }))];
    // 中间没有被过滤掉的提交时，父提交原样不动，连对象都是原来那个。
    return parents.length === commit.parents.length && parents.every((parent, index) => parent === commit.parents[index]) ? commit : { ...commit, parents };
  });
}
