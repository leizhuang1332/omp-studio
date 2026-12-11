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

/** 排好的历史：顺序对所有提交都定了，位置和连线只给要显示的那几行算。 */
export interface PreparedGraph {
  readonly count: number;
  /** 第 k 行显示输入里的第几个提交。 */
  readonly order: readonly number[];
  /** 从第 `offset` 行起的 `limit` 行的位置和连线；前面的行只推状态，不建对象。 */
  window(offset: number, limit: number): readonly GraphRow[];
  /** 从头算起，前 `visible` 行的位置和连线。 */
  rows(visible: number): readonly GraphRow[];
}

/**
 * 和 IDEA 的 LinearBek 一样，先给全部提交定顺序。位置和连线是在这个顺序上从上往下一行一行推出来的，
 * 所以只给用得上的前几行算：大仓库整个算一遍有几百万个对象，翻到哪一页算到哪一页就够了。
 */
export function prepareGraph(commits: readonly GraphCommitInput[], refs: readonly GraphRef[] = []): PreparedGraph {
  const count = commits.length;
  if (count === 0) return { count: 0, order: [], window: () => [], rows: () => [] };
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

  const layoutOf = (node: number): number => layout[node] ?? 0;
  /** 线和泳道的静态表。第一次取窗口时建一次，之后每一页都复用，不为每一页重新扫一遍全部提交。 */
  interface EdgeTable {
    readonly rowOf: Int32Array;
    readonly edgeUps: Int32Array;
    readonly edgeDowns: Int32Array;
    /** 线的泳道（两端里靠右的那条）和颜色。 */
    readonly lanes: Int32Array;
    readonly colors: Int32Array;
    /** 泳道的颜色。 */
    readonly laneColors: Int32Array;
    /** 节点 → 它往下发出的线在编号里的起点，下一段的起点就是这一段的终点。 */
    readonly leavingAt: Int32Array;
    /** 节点 → 到它这里来的线在 arriving 里的起止。 */
    readonly arrivingAt: Int32Array;
    readonly arriving: Int32Array;
  }
  /** 推连线时的工作区：按这份图建一次，之后只清不建。 */
  interface Work {
    /** 现在还活着的线，按先后排好。 */
    readonly sorted: number[];
    /** 线 → 它在 sorted 里的位置，不在就是 -1。 */
    readonly index: Int32Array;
    /** 线在上一行、这一行的位置，每过一行换一次。 */
    readonly positions: [Int32Array, Int32Array];
    /** 每一份位置是第几行写下的，和 positions 一起换。 */
    readonly stamps: [Int32Array, Int32Array];
  }
  const buildEdges = (): EdgeTable => {
    const rowOf = new Int32Array(count);
    order.forEach((node, row) => { rowOf[node] = row; });
    let total = 0;
    let widest = 0;
    for (let node = 0; node < count; node += 1) {
      total += down[node]?.length ?? 0;
      if (layoutOf(node) > widest) widest = layoutOf(node);
    }
    // 线的编号：按上端节点从前往后，同一个节点的几条线按 down 里的先后。
    const edgeUps = new Int32Array(total);
    const edgeDowns = new Int32Array(total);
    const leavingAt = new Int32Array(count + 1);
    const arrivingAt = new Int32Array(count + 1);
    for (let node = 0; node < count; node += 1) {
      leavingAt[node + 1] = (leavingAt[node] ?? 0) + (down[node]?.length ?? 0);
      for (const parent of down[node] ?? []) arrivingAt[parent + 1] = (arrivingAt[parent + 1] ?? 0) + 1;
    }
    for (let node = 0; node < count; node += 1) arrivingAt[node + 1] = (arrivingAt[node + 1] ?? 0) + (arrivingAt[node] ?? 0);
    const arriving = new Int32Array(total);
    const filled = new Int32Array(count);
    let edge = 0;
    for (let up = 0; up < count; up += 1) {
      for (const parent of down[up] ?? []) {
        edgeUps[edge] = up;
        edgeDowns[edge] = parent;
        arriving[(arrivingAt[parent] ?? 0) + (filled[parent] ?? 0)] = edge;
        filled[parent] = (filled[parent] ?? 0) + 1;
        edge += 1;
      }
    }
    // GraphColorGetterByHead、GraphColorManagerImpl：泳道的头提交上有引用，颜色就是引用名字的哈希，没有引用是 0；
    // 不是头提交所在的泳道，颜色就是泳道号。颜色只看引用名字，所以往前翻页多出几条泳道时，已有的线不变色。
    const headOfLane = new Map<number, number>();
    for (const head of heads) if (layoutOf(head) !== 0 && !headOfLane.has(layoutOf(head))) headOfLane.set(layoutOf(head), head);
    const laneColors = new Int32Array(widest + 1);
    for (let lane = 0; lane <= widest; lane += 1) {
      const head = headOfLane.get(lane);
      laneColors[lane] = head === undefined ? lane : javaHash(best.get(head)?.name ?? "");
    }
    // 线的泳道取它两端里靠右的那条；颜色跟着那个节点（PrintElementPresentationManagerImpl.getColorId）。
    const lanes = new Int32Array(total);
    const colors = new Int32Array(total);
    for (edge = 0; edge < total; edge += 1) {
      const lane = Math.max(layoutOf(edgeUps[edge] ?? 0), layoutOf(edgeDowns[edge] ?? 0));
      lanes[edge] = lane;
      colors[edge] = laneColors[lane] ?? 0;
    }
    return { rowOf, edgeUps, edgeDowns, lanes, colors, laneColors, leavingAt, arrivingAt, arriving };
  };
  let table: EdgeTable | undefined;
  let work: Work | undefined;
  // EdgesInRowGenerator：某一行的连线 = 上面传下来的 + 本行节点发出的 − 下一行节点接收的。
  // 连线是从上往下一行一行推出来的，只能从头推到要的最后一行；后面的等翻到那一页再算。
  // 窗口之前的行只推位置：不造交出去的对象，也不给每一行分配内存，翻到第 20 万行也在几百毫秒内（adrs/007）。
  const window = (offset: number, limit: number): GraphRow[] => {
    const first = Math.min(count, Math.max(0, offset));
    const last = Math.min(count, first + Math.max(0, limit));
    if (first >= last) return [];
    const { rowOf, edgeUps, edgeDowns, lanes, colors, laneColors, leavingAt, arrivingAt, arriving } = table ??= buildEdges();
    const scratch = work ??= {
      sorted: [],
      index: new Int32Array(edgeUps.length).fill(-1),
      positions: [new Int32Array(edgeUps.length), new Int32Array(edgeUps.length)],
      stamps: [new Int32Array(edgeUps.length).fill(-1), new Int32Array(edgeUps.length).fill(-1)],
    };
    const { sorted, index, positions, stamps } = scratch;
    // 工作区是复用的：上一次取窗口走到最后还活着的线先收干净，这次从头再放进去。
    for (const edge of sorted) index[edge] = -1;
    sorted.length = 0;
    let current = positions[0];
    let previous = positions[1];
    let currentStamp = stamps[0];
    let previousStamp = stamps[1];
    // GraphElementComparatorByLayoutIndex：先比泳道（线取两端里靠右的），线之间比上端的泳道、上端的行、下端的行。
    const compare = (left: number, right: number): number => (lanes[left] ?? 0) - (lanes[right] ?? 0)
      || layoutOf(edgeUps[left] ?? 0) - layoutOf(edgeUps[right] ?? 0)
      || (rowOf[edgeUps[left] ?? 0] ?? 0) - (rowOf[edgeUps[right] ?? 0] ?? 0)
      || (rowOf[edgeDowns[left] ?? 0] ?? 0) - (rowOf[edgeDowns[right] ?? 0] ?? 0);
    /** 新活起来的线插进排好的位置；排在它后面的线各往后挪一位。 */
    const take = (edge: number): void => {
      let at = sorted.length;
      while (at > 0 && compare(sorted[at - 1] ?? 0, edge) > 0) at -= 1;
      for (let cursor = sorted.length; cursor > at; cursor -= 1) index[sorted[cursor - 1] ?? 0] = cursor;
      sorted.splice(at, 0, edge);
      index[edge] = at;
    };
    /** 到站的线拿掉；排在它后面的线各往前挪一位。 */
    const drop = (edge: number): void => {
      const at = index[edge] ?? -1;
      if (at < 0) return;
      sorted.splice(at, 1);
      index[edge] = -1;
      for (let cursor = at; cursor < sorted.length; cursor += 1) index[sorted[cursor] ?? 0] = cursor;
    };
    const built: RowUnderConstruction[] = [];
    let previousNodePos = 0;
    // 多走一行：最后一行往下走的弧和线的终点，要看下一行才定得下来。多走的那行只取位置，不交出去。
    for (let row = 0; row < Math.min(count, last + 1); row += 1) {
      const swapped = current;
      current = previous;
      previous = swapped;
      const swappedStamp = currentStamp;
      currentStamp = previousStamp;
      previousStamp = swappedStamp;
      const node = order[row] ?? 0;
      const nodeLane = layoutOf(node);
      // 同一泳道里线排在节点前面：节点的位置就是泳道不超过它的线的条数。
      let nodePos = 0;
      while (nodePos < sorted.length && (lanes[sorted[nodePos] ?? 0] ?? 0) <= nodeLane) nodePos += 1;
      for (let at = 0; at < sorted.length; at += 1) {
        const edge = sorted[at] ?? 0;
        current[edge] = at < nodePos ? at : at + 1;
        currentStamp[edge] = row;
      }
      if (row >= first) {
        // 这一行的位置。这一行已经不在的线，终点落在节点上。
        const now = (edge: number): number => (currentStamp[edge] === row ? current[edge] ?? 0 : nodePos);
        const upper = built[built.length - 1];
        if (upper !== undefined) {
          for (const line of upper.through) line.to = now(line.edge);
          const below: GraphArc[] = [];
          const upperNode = order[row - 1] ?? 0;
          for (let edge = leavingAt[upperNode] ?? 0; edge < (leavingAt[upperNode + 1] ?? 0); edge += 1) below.push({ position: now(edge), color: colors[edge] ?? 0, edge });
          upper.below = below;
        }
        // 多走的那一行只用来定上一行的终点，不交出去。
        if (row < last) {
          // 上一行的位置。上一行还没有的线，是从上一行的节点出发的。
          const before = (edge: number): number => (row > 0 && previousStamp[edge] === row - 1 ? previous[edge] ?? 0 : previousNodePos);
          const through = sorted.map((edge): GraphLine & { to: number } => ({ from: before(edge), at: current[edge] ?? 0, to: current[edge] ?? 0, color: colors[edge] ?? 0, edge }));
          const above: GraphArc[] = [];
          for (let cursor = arrivingAt[node] ?? 0; cursor < (arrivingAt[node + 1] ?? 0); cursor += 1) {
            const edge = arriving[cursor] ?? 0;
            above.push({ position: before(edge), color: colors[edge] ?? 0, edge });
          }
          built.push({ lane: nodePos, color: laneColors[nodeLane] ?? 0, above, through, below: [] });
        }
      }
      for (let edge = leavingAt[node] ?? 0; edge < (leavingAt[node + 1] ?? 0); edge += 1) take(edge);
      const next = order[row + 1] ?? -1;
      for (let cursor = arrivingAt[next] ?? 0; cursor < (arrivingAt[next + 1] ?? 0); cursor += 1) drop(arriving[cursor] ?? 0);
      previousNodePos = nodePos;
    }
    return built.map(row => ({ lane: row.lane, color: row.color, above: row.above, through: row.through, below: row.below }));
  };
  return { count, order, window, rows: (visible) => window(0, visible) };
}

/** 全部提交的顺序，加上前 `visibleRows` 行的位置和连线。 */
export function buildGraph(commits: readonly GraphCommitInput[], refs: readonly GraphRef[] = [], visibleRows = Number.POSITIVE_INFINITY): Graph {
  const prepared = prepareGraph(commits, refs);
  const rows = prepared.rows(visibleRows);
  return { order: prepared.order, rows, width: rows.reduce((widest, row) => Math.max(widest, row.through.length + 1), 0) };
}
