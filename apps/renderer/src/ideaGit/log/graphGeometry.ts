import type { IdeaGitGraphRow } from "../../../../desktop/src/idea-git-shared";

/** 一行的高度。行高固定，列表不用逐行测量；ideaGit.css 里的 .idea-git-commit 用同一个数。 */
export const ROW_HEIGHT = 28;
/** 一条泳道的宽度。 */
export const LANE_WIDTH = 20;
/** 节点的半径。 */
const NODE_RADIUS = 4.5;
/** 提交号、说明、作者、日期四栏，加上图后面的留白，一共要的地方；数字和 ideaGit.css 里 .idea-git-commit 的列宽一致。 */
const TEXT_COLUMNS = 62 + 80 + 112 + 64 + 8;
/** 合并视图里多出来的仓库列；数字和 ideaGit.css 里 .idea-git-commit[data-repository] 的列宽一致。 */
const REPOSITORY_COLUMN = 88;

/**
 * 提交图最多画几条泳道：把右边几栏的文字留够之后剩下的地方。
 * 过滤以后一个提交可能连出上百条线，全画出来会把文字挤出面板；放不下的泳道不画。
 */
export function laneRoom(paneWidth: number | undefined, repositoryColumn = false): number {
  return Math.max(1, Math.floor(((paneWidth ?? 640) - TEXT_COLUMNS - (repositoryColumn ? REPOSITORY_COLUMN : 0)) / LANE_WIDTH));
}

export interface GraphPath {
  readonly d: string;
  /** CSS 颜色。 */
  readonly color: string;
  readonly key: string;
}

export interface LogAnchor {
  /** 那一行的键：提交行是「单元:提交号」，组行是「group:组的 id」。 */
  readonly key: string;
  /** 那一行顶端离可视区顶部的距离。 */
  readonly offset: number;
  /** 记下来的时候列表就停在顶部。新提交进来后留在顶部，把它们显示出来。 */
  readonly atTop: boolean;
}

const colors = new Map<number, string>();

/**
 * 颜色编号变成颜色，照搬 IDEA 的 DefaultColorGenerator.calcColor：由编号算出一个色相，饱和度 0.4、明度 0.65，
 * 也就是 HSL 的 27%、52%。0 是默认颜色，用主题的次要文字色。
 */
export function graphColor(id: number): string {
  let color = colors.get(id);
  if (color === undefined) {
    color = id === 0 ? "var(--text-2)" : `hsl(${hueOf(id)} 27% 52%)`;
    colors.set(id, color);
  }
  return color;
}

/** IDEA 的 calcColor：编号按三个不同的步长放大、取模、挪进 70 到 169 之间，当作 RGB 取出色相（Java 的 RGBtoHSB）。 */
function hueOf(id: number): number {
  const rangeFix = (value: number): number => Math.abs(value % 100) + 70;
  const red = rangeFix((Math.imul(id, 200) + 30) | 0);
  const green = rangeFix((Math.imul(id, 130) + 50) | 0);
  const blue = rangeFix((Math.imul(id, 90) + 100) | 0);
  const max = Math.max(red, green, blue);
  const span = max - Math.min(red, green, blue);
  const turn = max === red ? (green - blue) / span : max === green ? 2 + (blue - red) / span : 4 + (red - green) / span;
  return span === 0 ? 0 : ((turn * 60) % 360 + 360) % 360;
}

const x = (position: number) => position * LANE_WIDTH + LANE_WIDTH / 2;
const round = (value: number) => Math.round(value * 100) / 100;
const middle = ROW_HEIGHT / 2;

/**
 * 一行的连线，画法和 IDEA 相同：进节点的线在上半行竖直落下，出节点的线在下半行斜着走到下一行里它的位置。
 * 相邻两行之间的一段由上下两行各画一半，在行的边界上接起来：上一行的 `out-边号` 止于哪里，下一行的 `in-边号`、`through-边号` 就从同一条竖线上开始。
 * `hollow`：节点画成空心圈，接到节点的线在离圆心一个半径的地方停住，不从圈里穿过去。
 */
export function rowPaths(row: IdeaGitGraphRow, hollow = false): readonly GraphPath[] {
  const leave = (to: number): string => {
    if (!hollow) return `M${x(row.lane)} ${middle}`;
    const dx = x(to) - x(row.lane);
    const dy = ROW_HEIGHT - middle;
    const scale = NODE_RADIUS / Math.hypot(dx, dy);
    return `M${round(x(row.lane) + dx * scale)} ${round(middle + dy * scale)}`;
  };
  return [
    ...row.above.map(arc => ({ d: `M${x(row.lane)} 0V${hollow ? middle - NODE_RADIUS : middle}`, color: graphColor(arc.color), key: `in-${arc.edge}` })),
    ...row.through.map(line => ({ d: `M${x(line.at)} 0V${middle}`, color: graphColor(line.color), key: `through-${line.edge}` })),
    ...row.through.map(line => ({ d: `M${x(line.at)} ${middle}L${x(line.to)} ${ROW_HEIGHT}`, color: graphColor(line.color), key: `out-${line.edge}` })),
    ...row.below.map(arc => ({ d: `${leave(arc.position)}L${x(arc.position)} ${ROW_HEIGHT}`, color: graphColor(arc.color), key: `out-${arc.edge}` })),
  ];
}

/** 列表被替换（取到更早的提交、刷新、折叠）之后的滚动位置。`order` 是替换后每一行的键；没有要恢复的位置时返回 undefined。 */
export function restoredScrollTop(order: readonly string[], anchor: LogAnchor | undefined): number | undefined {
  if (anchor === undefined) return undefined;
  if (anchor.atTop) return 0;
  const index = order.indexOf(anchor.key);
  // 提交被改写，原来那一行不在了：回到顶部。
  return index < 0 ? 0 : index * ROW_HEIGHT - anchor.offset;
}
