import assert from "node:assert/strict";
import test from "node:test";

import { buildGraph, prepareGraph, type Graph, type GraphCommitInput, type GraphRef } from "../src/idea-git-graph.js";

const commit = (id: string, parents: readonly string[] = [], timestamp = 0): GraphCommitInput => ({ id, parents, timestamp });
// IDEA 的 GitBranchLayoutComparator：master 或 main 排在其他本地分支前面。
const ref = (oid: string, name: string): GraphRef => ({ oid, name, labelRank: 0, layoutRank: name === "master" || name === "main" ? 2 : 3 });
const originMain = (oid: string): GraphRef => ({ oid, name: "origin/main", labelRank: 1, layoutRank: 0 });
// IDEA 用引用名字的 Java 哈希当颜色：`"main".hashCode()` 是 3343801，`"feature".hashCode()` 是 -979207434，`"hello".hashCode()` 是 99162322。
const MAIN = 3343801;
const FEATURE = -979207434;
const HELLO = 99162322;
/** 去掉颜色之后的图：顺序、位置、连线合起来叫形状。 */
const shape = (graph: Graph): unknown => JSON.parse(JSON.stringify(graph, (key, value) => (key === "color" ? undefined : value)));

/**
 * main：P0 ← P1 ← M ← A；feature：P0 ← F1 ← F2；M 的父提交是 P1 和 F2。
 * 输入顺序是 `git log --date-order` 给出的顺序。
 */
function mergeRepository(): GraphCommitInput[] {
  return [
    commit("A", ["M"], 60), commit("M", ["P1", "F2"], 50), commit("F2", ["F1"], 45),
    commit("F1", ["P0"], 30), commit("P1", ["P0"], 20), commit("P0", [], 10),
  ];
}

// 两条互不相干的线：left ← leftBase ← root 和 right ← rightBase ← root，最后汇到 root。
function twoLines(): GraphCommitInput[] {
  return [commit("left", ["leftBase"], 60), commit("right", ["rightBase"], 50), commit("leftBase", ["root"], 30), commit("rightBase", ["root"], 20), commit("root", [], 10)];
}

const shownIds = (graph: Graph, commits: readonly GraphCommitInput[]): string[] => graph.order.map(node => commits[node]?.id ?? "?");

test("IdeaGit draws a straight line for a linear history", () => {
  const commits = [commit("c3", ["c2"]), commit("c2", ["c1"]), commit("c1", ["c0"]), commit("c0")];
  const graph = buildGraph(commits, [ref("c3", "main")]);
  assert.deepEqual(shownIds(graph, commits), ["c3", "c2", "c1", "c0"]);
  assert.equal(graph.width, 1);
  assert.deepEqual(graph.rows.map(row => [row.lane, row.above.length, row.through.length, row.below.length]), [[0, 0, 0, 1], [0, 1, 0, 1], [0, 1, 0, 1], [0, 1, 0, 0]]);
});

test("IdeaGit puts a merged branch right below the merge and routes its line around the main line", () => {
  const commits = mergeRepository();
  const graph = buildGraph(commits, [ref("A", "main"), ref("F2", "feature")]);
  assert.deepEqual(shownIds(graph, commits), ["A", "M", "F2", "F1", "P1", "P0"]);
  assert.equal(graph.width, 2);
  // 连线编号按「上端提交在输入里的位置、父提交顺序」递增：
  // 0 A→M，1 M→P1，2 M→F2，3 F2→F1，4 F1→P0，5 P1→P0。
  assert.deepEqual(graph.rows, [
    { lane: 0, color: MAIN, above: [], through: [], below: [{ position: 0, color: MAIN, edge: 0 }] },
    { lane: 0, color: MAIN, above: [{ position: 0, color: MAIN, edge: 0 }], through: [], below: [{ position: 0, color: MAIN, edge: 1 }, { position: 1, color: FEATURE, edge: 2 }] },
    { lane: 1, color: FEATURE, above: [{ position: 0, color: FEATURE, edge: 2 }], through: [{ from: 0, at: 0, to: 0, color: MAIN, edge: 1 }], below: [{ position: 1, color: FEATURE, edge: 3 }] },
    { lane: 1, color: FEATURE, above: [{ position: 1, color: FEATURE, edge: 3 }], through: [{ from: 0, at: 0, to: 0, color: MAIN, edge: 1 }], below: [{ position: 1, color: FEATURE, edge: 4 }] },
    { lane: 0, color: MAIN, above: [{ position: 0, color: MAIN, edge: 1 }], through: [{ from: 1, at: 1, to: 0, color: FEATURE, edge: 4 }], below: [{ position: 0, color: MAIN, edge: 5 }] },
    { lane: 0, color: MAIN, above: [{ position: 1, color: FEATURE, edge: 4 }, { position: 0, color: MAIN, edge: 5 }], through: [], below: [] },
  ]);
});

test("IdeaGit gives a merged branch without any ref the same shape, colored by its lane", () => {
  const commits = mergeRepository();
  const unnamed = buildGraph(commits, [ref("A", "main")]);
  const named = buildGraph(commits, [ref("A", "main"), ref("F2", "feature")]);
  assert.deepEqual(shape(unnamed), shape(named));
  // 它不是头提交所在的泳道：没有引用时颜色是泳道号 2，叫 feature 之后是 "feature" 的哈希。
  assert.equal(unnamed.rows[2]?.color, 2);
  assert.equal(named.rows[2]?.color, FEATURE);
});

test("IdeaGit colors a line by the hash of its branch name, whatever lane it is drawn in", () => {
  const rowOf = (graph: Graph, commits: readonly GraphCommitInput[], id: string) => graph.rows[graph.order.indexOf(commits.findIndex(commit => commit.id === id))];
  const commits = twoLines();
  const alone = buildGraph(commits, [ref("left", "main"), ref("right", "hello")]);
  // 中间多一条分支，right 就落到更靠右的泳道；颜色只跟名字有关，不会跟着变。往前翻页多出几条泳道时也是这样。
  const busyCommits = [commits[0]!, commit("mid", ["root"], 55), commits[1]!, commits[2]!, commits[3]!, commits[4]!];
  const busy = buildGraph(busyCommits, [ref("left", "main"), ref("mid", "dev"), ref("right", "hello")]);
  assert.notDeepEqual(rowOf(alone, commits, "right"), rowOf(busy, busyCommits, "right"));
  assert.equal(rowOf(alone, commits, "right")?.color, HELLO);
  assert.equal(rowOf(busy, busyCommits, "right")?.color, HELLO);
  assert.equal(rowOf(busy, busyCommits, "left")?.color, MAIN);
  assert.equal(rowOf(busy, busyCommits, "mid")?.color, 99349); // "dev".hashCode()
});

test("IdeaGit colors a head that only has a tag by the tag's name, without treating the tag as a head", () => {
  const commits = twoLines();
  const mainOnly = buildGraph(commits, [ref("left", "main")]);
  // 头提交上没有引用的线是默认颜色 0。
  assert.equal(mainOnly.rows[1]?.color, 0);
  const tagged = buildGraph(commits, [ref("left", "main"), { oid: "right", name: "v0.9.0", labelRank: 3, layoutRank: 4 }]);
  assert.equal(tagged.rows[1]?.color, -870971833); // "v0.9.0".hashCode()
  assert.deepEqual(shape(tagged), shape(mainOnly));
});

test("IdeaGit shows independent branches one after another instead of interleaving them by time", () => {
  const commits = [commit("A", ["P1"], 50), commit("F2", ["F1"], 45), commit("F1", ["R"], 25), commit("P1", ["R"], 20), commit("R", [], 10)];
  const graph = buildGraph(commits, [ref("A", "main"), ref("F2", "feature")]);
  assert.deepEqual(shownIds(graph, commits), ["F2", "F1", "A", "P1", "R"]);
  assert.equal(graph.width, 2);
  // 0 A→P1，1 F2→F1，2 F1→R，3 P1→R。
  assert.deepEqual(graph.rows.map(row => [row.lane, row.above.map(arc => arc.position), row.through.map(line => [line.edge, line.from, line.at, line.to]), row.below.map(arc => arc.position)]), [
    [0, [], [], [0]],
    [0, [0], [], [1]],
    [0, [], [[2, 0, 1, 1]], [0]],
    [0, [0], [[2, 1, 1, 0]], [0]],
    [0, [1, 0], [], []],
  ]);
});

test("IdeaGit keeps origin/main on the left of other local branches", () => {
  const commits = twoLines();
  // 连线编号：0 left→leftBase，1 right→rightBase，2 leftBase→root，3 rightBase→root。
  const originOnRight = buildGraph(commits, [ref("left", "dev"), originMain("right")]);
  assert.deepEqual(shownIds(originOnRight, commits), ["left", "leftBase", "right", "rightBase", "root"]);
  assert.deepEqual(originOnRight.rows.map(row => [row.lane, row.through.map(line => line.edge)]), [[0, []], [0, []], [0, [2]], [0, [2]], [0, []]]);

  const originOnLeft = buildGraph(commits, [originMain("left"), ref("right", "dev")]);
  assert.deepEqual(shownIds(originOnLeft, commits), ["right", "rightBase", "left", "leftBase", "root"]);
  assert.deepEqual(originOnLeft.rows.map(row => [row.lane, row.through.map(line => line.edge)]), [[0, []], [0, []], [0, [3]], [0, [3]], [0, []]]);
});

test("IdeaGit keeps every line continuous and parents below children on random histories", () => {
  // 固定种子的随机数：结果可复现。
  let seed = 0x1dea_6172;
  const random = (): number => {
    seed = (seed + 0x6d2b_79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
  for (let round = 0; round < 60; round += 1) {
    const size = 5 + Math.floor(random() * 50);
    const oldestFirst: GraphCommitInput[] = [];
    for (let node = 0; node < size; node += 1) {
      const parents = node === 0 ? [] : [node - 1];
      // 随机并入另一个更早的提交，形成合并；偶尔断开父提交，形成多个根。
      if (node > 2 && random() < 0.3) parents.push(node - 2 - Math.floor(random() * (node - 2)));
      if (random() < 0.05) parents.splice(0, parents.length, ...(random() < 0.5 && node > 0 ? [node - 1] : []));
      oldestFirst.push(commit(`c${node}`, parents.map(parent => `c${parent}`), node * 10 + Math.floor(random() * 5)));
    }
    // 翻成 git log --date-order 的顺序：最新的在前，父提交排在子提交后面。
    const commits: GraphCommitInput[] = oldestFirst.slice().reverse();
    const tips = commits.filter(candidate => !commits.some(other => other.parents.includes(candidate.id)));
    const refs = tips.map((tip, index): GraphRef => ({ oid: tip.id, name: `branch-${index}`, labelRank: index % 2, layoutRank: index % 2 === 0 ? 3 : 1 }));
    const graph = buildGraph(commits, refs);
    const label = `round ${round} (${size} commits)`;
    const edgeIds = new Map<string, number>();
    commits.forEach((entry, up) => entry.parents.forEach(parent => edgeIds.set(`${up}>${commits.findIndex(candidate => candidate.id === parent)}`, edgeIds.size)));
    const endsOf = new Map([...edgeIds].map(([key, id]) => [id, key.split(">").map(Number)] as const));

    assert.deepEqual([...graph.order].sort((left, right) => left - right), commits.map((_, index) => index), `${label}: every commit is shown exactly once`);
    assert.equal(graph.rows.length, size, `${label}: one row per commit`);
    assert.equal(JSON.stringify(buildGraph(commits, refs)), JSON.stringify(graph), `${label}: same input, same picture`);
    const rowOf = new Map(graph.order.map((node, row) => [node, row] as const));

    // 每行的位置数不一样：穿过的线在本行占 at，两端分别落在上一行和下一行的位置里。
    const sizeOf = (index: number): number => (graph.rows[index]?.through.length ?? -1) + 1;
    for (const [index, row] of graph.rows.entries()) {
      assert.ok(row.lane < sizeOf(index), `${label}: row ${index} node fits`);
      assert.ok(row.through.every(line => line.at < sizeOf(index) && line.from < sizeOf(index - 1) && line.to < sizeOf(index + 1)), `${label}: row ${index} lines fit: ${JSON.stringify(row)}`);
      assert.ok(row.above.every(arc => arc.position < sizeOf(index - 1)), `${label}: row ${index} arcs from above fit: ${JSON.stringify(row)}`);
      assert.ok(row.below.every(arc => arc.position < sizeOf(index + 1)), `${label}: row ${index} arcs to below fit: ${JSON.stringify(row)}`);
    }
    // 每条线在它经过的每一行都有一个位置：两端是节点的位置，中间是穿过线的 at。
    // 相邻两行之间画一段「中心到中心」的线，所以 below、through.to、above 记录的就是下一行或上一行的那个位置。
    for (const [row, entry] of graph.rows.entries()) {
      for (const line of entry.through) {
        const [edgeUp, edgeDown] = endsOf.get(line.edge) ?? [];
        assert.ok((rowOf.get(edgeUp ?? -1) ?? 0) < row && row < (rowOf.get(edgeDown ?? -1) ?? 0), `${label}: line ${line.edge} only passes rows between its commits`);
      }
    }
    for (const [up, entry] of commits.entries()) {
      for (const parent of entry.parents) {
        const down = commits.findIndex(candidate => candidate.id === parent);
        const edge = edgeIds.get(`${up}>${down}`) ?? -1;
        const upRow = rowOf.get(up) ?? -1;
        const downRow = rowOf.get(down) ?? -1;
        assert.ok(downRow > upRow, `${label}: parent ${parent} is below child c${up}`);
        const positionIn = (row: number): number => (row === upRow || row === downRow ? graph.rows[row]?.lane ?? -1 : graph.rows[row]?.through.find(line => line.edge === edge)?.at ?? -1);
        assert.equal(graph.rows[upRow]?.below.find(arc => arc.edge === edge)?.position, positionIn(upRow + 1), `${label}: line ${edge} leaves c${up}`);
        for (let between = upRow + 1; between < downRow; between += 1) {
          const line = graph.rows[between]?.through.find(candidate => candidate.edge === edge);
          assert.ok(line !== undefined, `${label}: line ${edge} passes row ${between}`);
          assert.equal(line.from, positionIn(between - 1), `${label}: line ${edge} enters row ${between} where the row above left it`);
          assert.equal(line.to, positionIn(between + 1), `${label}: line ${edge} leaves row ${between} where the row below expects it`);
        }
        assert.equal(graph.rows[downRow]?.above.find(arc => arc.edge === edge)?.position, positionIn(downRow - 1), `${label}: line ${edge} arrives at ${parent}`);
      }
    }
  }
});

test("IdeaGit draws nothing for an empty history", () => {
  assert.deepEqual(buildGraph([]), { order: [], rows: [], width: 0 });
});

test("IdeaGit returns the same rows from a window as from the whole graph, however often the same graph is asked", () => {
  const commits = mergeRepository();
  const refs = [ref("A", "main"), ref("F2", "feature")];
  const graph = prepareGraph(commits, refs);
  const whole = graph.rows(commits.length);
  // 同一份图反复取窗口：推连线用的工作区是复用的，上一次留下的线不能混进这一次，上一行的位置也不能记串。
  const windows: readonly (readonly [number, number])[] = [[2, 2], [0, 6], [5, 1], [1, 4], [3, 10], [0, 1], [2, 2]];
  for (const [offset, count] of windows) {
    graph.window(offset, count);
  }
  assert.deepEqual(graph.rows(3), whole.slice(0, 3));
  // 窗口之前的行只推位置；窗口第一行里的线要接得上它上面那一行的位置。
  assert.deepEqual(graph.window(2, 2)[0]?.through, whole[2]?.through);
  // 要 0 行，或者起点已经过了末尾：空的。
  assert.deepEqual(graph.window(0, 0), []);
  assert.deepEqual(graph.window(6, 4), []);
  assert.deepEqual(prepareGraph([], refs).window(0, 3), []);
});
