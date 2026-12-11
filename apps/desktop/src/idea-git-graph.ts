/**
 * [fork] IdeaGit 提交图：把提交 DAG 排成每一行的节点位置和连线。纯函数，在 worker 里跑。
 *
 * 移植自 IntelliJ IDEA 2025.2.6.1 的 Linear Bek 管线。反编译依据：
 *   lib/modules/intellij.platform.vcs.log.impl.jar
 *     GraphLayoutBuilder                               每个提交属于哪条泳道
 *     BekBranchCreator、BekBranchMerger、BekBranch     泳道按时间块交错成显示顺序
 *     EdgesInRowGenerator、GraphElementComparatorByLayoutIndex
 *                                                      每一行里节点和穿过它的连线各占哪个位置
 *     DfsUtilKt.walk                                   带栈的深度优先，回溯到同一个节点时会再问一次
 *     GraphColorGetterByHead、GraphColorManagerImpl     颜色：泳道的头提交上有引用就是引用名字的哈希，否则是 0；别的泳道是泳道号
 *   plugins/vcs-git/lib/vcs-git.jar
 *     GitLogUtil.LOG_ALL、GitLogProvider               HEAD --branches --remotes --tags --date-order
 *     GitRefManager.GitBranchLayoutComparator          头提交的先后
 * 没有移植：LinearBekGraphBuilder / LinearBekController 的合并片段折叠，以及超长连线中段的隐藏。
 */
import type { IdeaGitGraphArc as GraphArc, IdeaGitGraphLine as GraphLine, IdeaGitGraphRow as GraphRow } from "./idea-git-shared.js";

export interface GraphCommitInput {
  readonly id: string;
  /** 父提交号，第一父提交在前。 */
  readonly parents: readonly string[];
  /** 提交时间，秒。 */
  readonly timestamp: number;
}

/** 头提交排序用的引用。同一个提交上取 labelRank 最小的那个，再按 layoutRank 排先后。 */
export interface GraphRef {
  readonly oid: string;
  /** 本地分支 0、远程分支 1、分离的 HEAD 2、标签 3。标签只用来定颜色，不算头提交。 */
  readonly labelRank: number;
  /** origin/master 或 origin/main 0、其他远程分支 1、master 或 main 2、其他本地分支 3、HEAD 5。 */
  readonly layoutRank: number;
  readonly name: string;
}

export interface Graph {
  /** 第 k 行显示输入里的第几个提交。 */
  readonly order: readonly number[];
  readonly rows: readonly GraphRow[];
  /** 所有行里最大的位置数。 */
  readonly width: number;
}

const THREE_DAYS = 3 * 86_400;
const FOUR_HOURS = 4 * 3_600;
const MAX_BLOCK_SIZE = 20;
const NO_REF_RANK = 6;
const TAG_RANK = 3;

/** Java 的 String.hashCode()。IDEA 用引用名字的哈希当颜色编号，这里保持一致。 */
function javaHash(text: string): number {
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) hash = (Math.imul(31, hash) + (text.charCodeAt(index) ?? 0)) | 0;
  return hash;
}

/** IDEA 的 DfsUtilKt.walk：next 返回下一个节点，返回 -1 就出栈。 */
function walk(start: number, next: (node: number) => number): void {
  const stack = [start];
  while (stack.length > 0) {
    const following = next(stack[stack.length - 1] ?? start);
    if (following === -1) stack.pop();
    else stack.push(following);
  }
}

interface BekBranch {
  readonly nodes: number[];
  /** 还没排进结果的节点数，从 nodes 的末尾往前数。 */
  pending: number;
  prepared: readonly number[] | undefined;
}

interface RowUnderConstruction {
  readonly lane: number;
  readonly color: number;
  readonly above: readonly GraphArc[];
  readonly through: (GraphLine & { to: number })[];
  below: readonly GraphArc[];
}

interface Element {
  readonly edge: number;
  readonly lane: number;
  readonly upLane: number;
  readonly upRow: number;
  readonly downRow: number;
}

/** 排好的历史：顺序对所有提交都定了，位置和连线只给要显示的那几行算。 */
export interface PreparedGraph {
  readonly count: number;
  /** 第 k 行显示输入里的第几个提交。 */
  readonly order: readonly number[];
  /** 从头算起，前 `visible` 行的位置和连线。 */
  rows(visible: number): readonly GraphRow[];
}

/**
 * 和 IDEA 的 LinearBek 一样，先给全部提交定顺序。位置和连线是在这个顺序上从上往下一行一行推出来的，
 * 所以只给用得上的前几行算：大仓库整个算一遍有几百万个对象，翻到哪一页算到哪一页就够了。
 */
export function prepareGraph(commits: readonly GraphCommitInput[], refs: readonly GraphRef[] = []): PreparedGraph {
  const count = commits.length;
  if (count === 0) return { count: 0, order: [], rows: () => [] };
  const indexOf = new Map<string, number>();
  commits.forEach((commit, index) => indexOf.set(commit.id, index));
  // down 是父提交，up 是子提交；还没加载进来的父提交不连线。
  const down: number[][] = [];
  const up: number[][] = Array.from({ length: count }, () => []);
  for (const [node, commit] of commits.entries()) {
    const parents: number[] = [];
    for (const parent of commit.parents) {
      const candidate = indexOf.get(parent);
      if (candidate !== undefined && candidate !== node && !parents.includes(candidate)) {
        parents.push(candidate);
        up[candidate]?.push(node);
      }
    }
    down.push(parents);
  }

  // GraphLayoutBuilder：头 = 没有子提交的节点 + 分支引用指向的提交（标签不算），按 GitBranchLayoutComparator 排。
  const best = new Map<number, GraphRef>();
  for (const ref of refs) {
    const node = indexOf.get(ref.oid);
    if (node === undefined) continue;
    const known = best.get(node);
    if (known === undefined || ref.labelRank < known.labelRank || (ref.labelRank === known.labelRank && ref.name < known.name)) best.set(node, ref);
  }
  const tips: number[] = [];
  for (let node = 0; node < count; node += 1) if (up[node]?.length === 0) tips.push(node);
  const byName = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);
  // 标签不算头提交，也不参与头提交的排序。
  const headRef = (node: number): GraphRef | undefined => ((best.get(node)?.labelRank ?? TAG_RANK) < TAG_RANK ? best.get(node) : undefined);
  const heads = [...new Set([...tips, ...[...best.keys()].filter(node => headRef(node) !== undefined)])].sort((left, right) =>
    (headRef(left)?.layoutRank ?? NO_REF_RANK) - (headRef(right)?.layoutRank ?? NO_REF_RANK)
    || byName(headRef(left)?.name ?? "", headRef(right)?.name ?? "")
    || left - right);
  const layout = new Int32Array(count);
  const headNodes: number[] = [];
  let current = 1;
  for (const head of heads) {
    if (layout[head] !== 0) continue;
    headNodes.push(head);
    walk(head, node => {
      const firstVisit = layout[node] === 0;
      if (firstVisit) layout[node] = current;
      const child = down[node]?.find(candidate => layout[candidate] === 0) ?? -1;
      // 第一次走到线头才换下一条泳道；回溯时发现的其他分支接着用新的编号。
      if (child === -1 && firstVisit) current += 1;
      return child;
    });
  }

  // BekBranchCreator：每条泳道排成一条分支。通向更左泳道的线记为限制，合并时要等那条线先落地。
  const done = new Uint8Array(count);
  // 交叉的限制和等待不常见：用到哪个节点才给它建集合，不给每个提交都建一个空集合。
  const restrictions: (Set<number> | undefined)[] = new Array(count);
  const blockedBy: (Set<number> | undefined)[] = new Array(count);
  // 每个节点属于哪条分支：限制解除时才知道该让哪条分支接着备块。
  const branchOf = new Int32Array(count).fill(-1);
  const branches: BekBranch[] = [];
  for (const head of headNodes) {
    if (done[head] === 1) continue;
    done[head] = 1;
    const nodes = [head];
    const startLayout = layout[head] ?? 1;
    walk(head, node => {
      const nodeLayout = layout[node] ?? 0;
      const downs = down[node] ?? [];
      for (let index = downs.length - 1; index >= 0; index -= 1) {
        const candidate = downs[index] ?? -1;
        const candidateLayout = layout[candidate] ?? 0;
        if (done[candidate] === 1) {
          if (candidateLayout < startLayout) {
            (restrictions[node] ??= new Set<number>()).add(candidate);
            (blockedBy[candidate] ??= new Set<number>()).add(node);
          }
        } else if (nodeLayout <= candidateLayout) {
          const blocked = (up[candidate] ?? []).some(child => done[child] === 0 && (layout[child] ?? 0) <= candidateLayout);
          if (!blocked) {
            done[candidate] = 1;
            nodes.push(candidate);
            return candidate;
          }
        }
      }
      return -1;
    });
    branches.push({ nodes, pending: nodes.length, prepared: undefined });
    for (const node of nodes) branchOf[node] = branches.length - 1;
  }

  // BekBranchMerger：每次从各分支末尾取一小块，谁的那块最新谁先排。结果从旧到新攒，最后整个反过来。
  const timestamps = commits.map(commit => commit.timestamp);
  const prepare = (branch: BekBranch): void => {
    const nodes = branch.nodes;
    const size = branch.pending;
    const last = nodes[size - 1];
    if (last === undefined || (restrictions[last]?.size ?? 0) > 0) return;
    let previous = size - 1;
    while (previous > 0) {
      const upper = nodes[previous - 1] ?? last;
      const lower = nodes[previous] ?? last;
      if ((restrictions[upper]?.size ?? 0) > 0) break;
      const downs = down[upper] ?? [];
      // 合并提交（多个下节点）不做时间检查；单线上相邻两个提交隔得太久就在这里断开。
      if (downs.length <= 1 || !downs.includes(lower)) {
        if (!downs.includes(lower)) break;
        const delta = Math.abs((timestamps[upper] ?? 0) - (timestamps[lower] ?? 0));
        if (delta > THREE_DAYS || (previous < size - MAX_BLOCK_SIZE && delta > FOUR_HOURS)) break;
      }
      previous -= 1;
    }
    branch.prepared = nodes.slice(previous, size);
  };
  const partTimestamp = (branch: BekBranch): number => (branch.prepared === undefined ? Number.MAX_SAFE_INTEGER : timestamps[branch.prepared[0] ?? 0] ?? 0);
  // 小顶堆：备好块的分支按块的先后排队，时间一样按分支的先后。每次只看堆顶，不用每一轮把所有分支都扫一遍：
  // 大仓库有几万轮、几千条分支，每轮都扫就是平方级的。
  const idle: BekBranch = { nodes: [], pending: 0, prepared: undefined };
  const queue: number[] = [];
  const earlier = (left: number, right: number): boolean => {
    const difference = partTimestamp(branches[left] ?? idle) - partTimestamp(branches[right] ?? idle);
    return difference !== 0 ? difference < 0 : left < right;
  };
  const swap = (left: number, right: number): void => {
    const value = queue[left] ?? -1;
    queue[left] = queue[right] ?? -1;
    queue[right] = value;
  };
  const push = (branch: number): void => {
    queue.push(branch);
    let at = queue.length - 1;
    while (at > 0) {
      const parent = (at - 1) >> 1;
      if (!earlier(queue[at] ?? -1, queue[parent] ?? -1)) break;
      swap(at, parent);
      at = parent;
    }
  };
  const pop = (): number => {
    const top = queue[0] ?? -1;
    const last = queue.pop() ?? -1;
    if (queue.length > 0) {
      queue[0] = last;
      let at = 0;
      for (;;) {
        const left = at * 2 + 1;
        const right = left + 1;
        let smallest = at;
        if (left < queue.length && earlier(queue[left] ?? -1, queue[smallest] ?? -1)) smallest = left;
        if (right < queue.length && earlier(queue[right] ?? -1, queue[smallest] ?? -1)) smallest = right;
        if (smallest === at) break;
        swap(at, smallest);
        at = smallest;
      }
    }
    return top;
  };
  /** 这个分支还有没排的，就备好它的下一块；备好了就排队。 */
  const arm = (branch: number): void => {
    const current = branches[branch];
    if (current === undefined || current.pending === 0 || current.prepared !== undefined) return;
    prepare(current);
    if (current.prepared !== undefined) push(branch);
  };
  const oldestFirst: number[] = [];
  for (let branch = 0; branch < branches.length; branch += 1) arm(branch);
  while (queue.length > 0) {
    const selected = pop();
    const branch = branches[selected];
    const part = branch?.prepared;
    if (branch === undefined || part === undefined) continue;
    for (let index = part.length - 1; index >= 0; index -= 1) oldestFirst.push(part[index] ?? 0);
    // 这一块落地了，等它的限制就解除；等着的分支现在可以备块。
    const waiting = new Set<number>();
    for (const node of part) {
      for (const upper of blockedBy[node] ?? []) {
        restrictions[upper]?.delete(node);
        const owner = branchOf[upper] ?? -1;
        if (owner >= 0) waiting.add(owner);
      }
    }
    branch.pending -= part.length;
    branch.prepared = undefined;
    arm(selected);
    for (const owner of waiting) arm(owner);
  }
  if (oldestFirst.length < count) {
    // 每落下一块都解除限制，正常不会卡住。万一都卡在限制上，剩下的按分支顺序排完，不能死循环。
    for (const branch of branches) for (let index = branch.pending - 1; index >= 0; index -= 1) oldestFirst.push(branch.nodes[index] ?? 0);
  }
  const order = oldestFirst.reverse();

  // EdgesInRowGenerator：某一行的连线 = 上面传下来的 + 本行节点发出的 − 下一行节点接收的。
  // 连线是从上往下一行一行推出来的，只能从头算到要的最后一行；后面的等翻到那一页再算。
  const rows = (visible: number): GraphRow[] => {
    const rowOf = new Int32Array(count);
    order.forEach((node, row) => { rowOf[node] = row; });
    const edgeUps: number[] = [];
    const edgeDowns: number[] = [];
    // 没有连线进出的节点不给它建数组。
    const leaving: (number[] | undefined)[] = new Array(count);
    const arriving: (number[] | undefined)[] = new Array(count);
    for (let up = 0; up < count; up += 1) {
      for (const downNode of down[up] ?? []) {
        const edge = edgeUps.length;
        edgeUps.push(up);
        edgeDowns.push(downNode);
        (leaving[up] ??= []).push(edge);
        (arriving[downNode] ??= []).push(edge);
      }
    }
    const layoutOf = (node: number): number => layout[node] ?? 0;
    // 线的泳道取它两端里靠右的那条。
    const laneOf = (edge: number): number => Math.max(layoutOf(edgeUps[edge] ?? 0), layoutOf(edgeDowns[edge] ?? 0));
    // GraphColorGetterByHead、GraphColorManagerImpl：泳道的头提交上有引用，颜色就是引用名字的哈希，没有引用是 0；
    // 不是头提交所在的泳道，颜色就是泳道号。颜色只看引用名字，所以往前翻页多出几条泳道时，已有的线不变色。
    const headOfLane = new Map<number, number>();
    for (const head of heads) if (layoutOf(head) !== 0 && !headOfLane.has(layoutOf(head))) headOfLane.set(layoutOf(head), head);
    const laneColors = new Map<number, number>();
    const nodeColor = (node: number): number => {
      const lane = layoutOf(node);
      let color = laneColors.get(lane);
      if (color === undefined) {
        const head = headOfLane.get(lane);
        color = head === undefined ? lane : javaHash(best.get(head)?.name ?? "");
        laneColors.set(lane, color);
      }
      return color;
    };
    // 线的颜色跟着它两端里靠右的那个节点（PrintElementPresentationManagerImpl.getColorId）。
    const colorOf = (edge: number): number => (laneOf(edge) === layoutOf(edgeUps[edge] ?? 0) ? nodeColor(edgeUps[edge] ?? 0) : nodeColor(edgeDowns[edge] ?? 0));

    // GraphElementComparatorByLayoutIndex：先比泳道（线取两端里靠右的），同一泳道里线在节点左边，线之间比上端。
    const compareElements = (left: Element, right: Element): number => left.lane - right.lane
      || (left.edge === -1 ? 1 : 0) - (right.edge === -1 ? 1 : 0)
      || left.upLane - right.upLane
      || left.upRow - right.upRow
      || left.downRow - right.downRow;

    const active = new Set<number>();
    const built: RowUnderConstruction[] = [];
    let previous: { nodePos: number; edgePos: Map<number, number> } | undefined;
    // 多画一行：最后一行往下走的弧和线的终点，要看下一行才定得下来。多画的那行不交出去。
    for (let row = 0; row < Math.min(count, visible + 1); row += 1) {
      const node = order[row] ?? 0;
      const elements: Element[] = [{ edge: -1, lane: layoutOf(node), upLane: 0, upRow: 0, downRow: 0 }];
      for (const edge of active) {
        elements.push({ edge, lane: laneOf(edge), upLane: layoutOf(edgeUps[edge] ?? 0), upRow: rowOf[edgeUps[edge] ?? 0] ?? 0, downRow: rowOf[edgeDowns[edge] ?? 0] ?? 0 });
      }
      elements.sort(compareElements);
      const edgePos = new Map<number, number>();
      let nodePos = 0;
      const through: (GraphLine & { to: number })[] = [];
      elements.forEach((element, position) => {
        if (element.edge === -1) {
          nodePos = position;
          return;
        }
        edgePos.set(element.edge, position);
        through.push({ from: previous?.edgePos.get(element.edge) ?? previous?.nodePos ?? position, at: position, to: position, color: colorOf(element.edge), edge: element.edge });
      });
      const above: GraphArc[] = (arriving[node] ?? []).map(edge => ({ position: previous?.edgePos.get(edge) ?? previous?.nodePos ?? nodePos, color: colorOf(edge), edge }));
      // 上一行等着本行位置的线和弧，现在知道了。
      const upper = built[built.length - 1];
      if (upper !== undefined) {
        for (const line of upper.through) line.to = edgePos.get(line.edge) ?? nodePos;
        upper.below = (leaving[order[row - 1] ?? 0] ?? []).map(edge => ({ position: edgePos.get(edge) ?? nodePos, color: colorOf(edge), edge }));
      }
      built.push({ lane: nodePos, color: nodeColor(node), above, through, below: [] });
      for (const edge of leaving[node] ?? []) active.add(edge);
      for (const edge of arriving[order[row + 1] ?? -1] ?? []) active.delete(edge);
      previous = { nodePos, edgePos };
    }
    return built.slice(0, Math.min(count, visible)).map(row => ({ lane: row.lane, color: row.color, above: row.above, through: row.through, below: row.below }));
  };
  return { count, order, rows };
}

/** 全部提交的顺序，加上前 `visibleRows` 行的位置和连线。 */
export function buildGraph(commits: readonly GraphCommitInput[], refs: readonly GraphRef[] = [], visibleRows = Number.POSITIVE_INFINITY): Graph {
  const prepared = prepareGraph(commits, refs);
  const rows = prepared.rows(visibleRows);
  return { order: prepared.order, rows, width: rows.reduce((widest, row) => Math.max(widest, row.through.length + 1), 0) };
}
