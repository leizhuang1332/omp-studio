import { expect, it } from "vitest";
import { previewLogGraph } from "../../preview/ideaGitPreview";
import { graphColor, laneRoom, restoredScrollTop, ROW_HEIGHT, rowPaths, type GraphPath } from "./graphGeometry";

const rows = previewLogGraph.rows;
// 引擎给的颜色编号是引用名字的 Java 哈希。
const MAIN = 3343801;
const ORIGIN_MAIN = 1685401346;
const FIX = -307809013;
const FEATURE = -71724460;

// 出去的线（out-边号）在行的底边止于哪个 x；进来的线（in-、through-边号）在行的顶边从哪个 x 开始。
const leaving = (paths: readonly GraphPath[]) => new Map(paths.flatMap(path => {
  const leaving = /^out-(\d+)$/u.exec(path.key);
  return leaving ? [[leaving[1], /^M[\d.]+ [\d.]+L(\d+) 28$/u.exec(path.d)?.[1]] as const] : [];
}));
const entering = (paths: readonly GraphPath[]) => new Map(paths.flatMap(path => {
  const entering = /^(?:in|through)-(\d+)$/u.exec(path.key);
  return entering ? [[entering[1], /^M(\d+) 0V/u.exec(path.d)?.[1]] as const] : [];
}));

it("draws the lines of a merge so each one ends where the next row picks it up", () => {
  // 泳道宽 20，行高 28：泳道 0 的中心是 x=10，泳道 1 是 x=30，泳道 2 是 x=50。
  // 第 5 行是合并提交：fix 的线（边 0）从泳道 1 让到泳道 2，两个父提交分别在下一行的泳道 0 和泳道 1。
  expect(rowPaths(rows[5]!).map(path => [path.key, path.d, path.color])).toEqual([
    ["in-4", "M10 0V14", graphColor(ORIGIN_MAIN)],
    ["through-0", "M30 0V14", graphColor(FIX)],
    ["out-0", "M30 14L50 28", graphColor(FIX)],
    ["out-5", "M10 14L10 28", graphColor(ORIGIN_MAIN)],
    ["out-6", "M10 14L30 28", graphColor(FEATURE)],
  ]);
  // 第 6 行是第二个父提交：它的线从上一行停下的地方（泳道 1 的顶端）竖直落进节点，主线和让开的线接着往下走。
  expect(rowPaths(rows[6]!).map(path => [path.key, path.d])).toEqual([
    ["in-6", "M30 0V14"],
    ["through-5", "M10 0V14"],
    ["through-0", "M50 0V14"],
    ["out-5", "M10 14L10 28"],
    ["out-0", "M50 14L50 28"],
    ["out-7", "M30 14L30 28"],
  ]);
});

it("joins every line of the demo log to the rows above and below it", () => {
  rows.forEach((row, index) => {
    const paths = rowPaths(row);
    const above = index === 0 ? new Map<string, string | undefined>() : leaving(rowPaths(rows[index - 1]!));
    const below = index === rows.length - 1 ? new Map<string, string | undefined>() : entering(rowPaths(rows[index + 1]!));
    // 进来的线在上一行有出去的一半，出去的线在下一行有进来的一半：边号和落点都对得上。
    for (const [edge, x] of entering(paths)) expect(above.get(edge), `row ${index}: line ${edge} entering from nowhere`).toBe(x);
    for (const [edge, x] of leaving(paths)) expect(below.get(edge), `row ${index}: line ${edge} leading nowhere`).toBe(x);
  });
});

it("stops the lines at the rim of a hollow node instead of crossing its centre", () => {
  // 第 3 行是 origin/main 指向的提交：上面进来的线停在离圆心 4.5px 的地方。
  expect(rowPaths(rows[3]!, true)[0]).toEqual({ d: "M10 0V9.5", color: graphColor(MAIN), key: "in-1" });
  // 斜着出去的线沿着自己的方向挪出去：从 (10,14) 到 (30,28) 的线上离圆心 4.5px 的点是 (13.69,16.58)。
  expect(rowPaths({ lane: 0, color: 1, above: [], through: [], below: [{ position: 1, color: 1, edge: 6 }] }, true))
    .toEqual([{ d: "M13.69 16.58L30 28", color: graphColor(1), key: "out-6" }]);
});

it("turns a color id into the hue IDEA's DefaultColorGenerator gives it", () => {
  // 期望值是拿 JDK 的 java.awt.Color 按 IDEA 的 calcColor 算出来的；3343801 是 "main".hashCode()。
  const hue = (id: number): number => Number(/^hsl\(([\d.]+) 27% 52%\)$/u.exec(graphColor(id))?.[1]);
  expect(hue(MAIN)).toBeCloseTo(190, 0);
  expect(hue(FIX)).toBeCloseTo(195.88, 1);
  expect(hue(ORIGIN_MAIN)).toBeCloseTo(250.43, 1);
  expect(hue(FEATURE)).toBeCloseTo(282.35, 1);
  expect(hue(3)).toBeCloseTo(225, 0);
  // 0 是默认颜色。
  expect(graphColor(0)).toBe("var(--text-2)");
});

it("puts the scroll position back on the same row after the list is replaced", () => {
  const before = ["repo:d", "repo:c", "repo:b", "repo:a"];
  const after = Array.from({ length: 60 }, (_, index) => `repo:new${index}`);
  // 40 行新提交排在最前面，原来在最上面的 b 现在在第 42 行。
  after.splice(40, 0, ...before);
  const anchor = { key: "repo:b", offset: 12, atTop: false };
  expect(restoredScrollTop(after, anchor)).toBe(42 * ROW_HEIGHT - 12);
  // 停在顶部时留在顶部，把新提交显示出来；原来的那一行被改写没了也回到顶部。
  expect(restoredScrollTop(after, { ...anchor, atTop: true })).toBe(0);
  expect(restoredScrollTop(["x", "y"], anchor)).toBe(0);
  expect(restoredScrollTop(after, undefined)).toBeUndefined();
});

it("leaves room for the text columns however many lanes the graph has", () => {
  // 646 宽的面板：右边四栏要 326，剩 320 给提交图，正好 16 条泳道。
  expect(laneRoom(646)).toBe(16);
  expect(laneRoom(458)).toBe(6);
  // 还没量到面板多宽时按 640 算；窄到文字都放不下也留一条泳道。
  expect(laneRoom(undefined)).toBe(15);
  expect(laneRoom(300)).toBe(1);
  // 合并视图里多一列仓库（88px）：剩 232，11 条泳道。
  expect(laneRoom(646, true)).toBe(11);
});
