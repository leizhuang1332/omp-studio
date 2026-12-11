import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { IdeaGitProcess } from "../src/idea-git-process.js";
import { IdeaGitLogCache, decorationsOf, fitPage, headRefsOf, loadUnit, parseHashes, parseMeta, readLog } from "../src/idea-git-log.js";
import { readRefs } from "../src/idea-git-refs.js";
import type { IdeaGitRefs } from "../src/idea-git-shared.js";

const execFileAsync = promisify(execFile);

async function hasGit(): Promise<boolean> {
  try { await execFileAsync("git", ["--version"]); return true; } catch { return false; }
}

/**
 * main：r0 ← r1（标签 v1.0，也是 origin/main）← m ← a；feature：r1 ← f1 ← f2；m 合并了 feature。
 */
async function createRepository(): Promise<{ root: string; git(...args: string[]): Promise<string>; cleanup(): Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), "omp-idea-git-log-"));
  const git = async (...args: string[]) => (await execFileAsync("git", args, { cwd: root })).stdout.trim();
  try {
    await git("init", "-q", "-b", "main");
    await git("config", "user.email", "idea-git@example.invalid");
    await git("config", "user.name", "IdeaGit Test");
    await git("config", "commit.gpgsign", "false");
    await git("commit", "-q", "--allow-empty", "-m", "r0");
    await git("commit", "-q", "--allow-empty", "-m", "r1");
    await git("tag", "v1.0");
    await git("checkout", "-q", "-b", "feature");
    await git("commit", "-q", "--allow-empty", "-m", "f1");
    await git("commit", "-q", "--allow-empty", "-m", "f2");
    await git("checkout", "-q", "main");
    await git("merge", "-q", "--no-ff", "-m", "Merge branch 'feature'", "feature");
    await git("commit", "-q", "--allow-empty", "-m", "a");
    await git("remote", "add", "origin", "https://example.invalid/app.git");
    await git("update-ref", "refs/remotes/origin/main", "main~2");
    return { root, git, cleanup: () => rm(root, { recursive: true, force: true }) };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

test("IdeaGit reads the commit log newest first and draws the merged branch under the merge", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const repository = await createRepository();
  const git = new IdeaGitProcess();
  try {
    const page = await readLog(git, repository.root, 100);
    assert.ok(page);
    assert.equal(page.hasMore, false);
    // 提交按显示顺序：合并的分支紧跟在合并提交下面。
    assert.deepEqual(page.commits.map(entry => entry.subject), ["a", "Merge branch 'feature'", "f2", "f1", "r1", "r0"]);
    assert.equal(page.width, 2);

    const newest = page.commits[0];
    assert.equal(newest?.author, "IdeaGit Test");
    assert.match(newest?.authoredAt ?? "", /^\d{4}-\d{2}-\d{2}T/u);
    assert.equal(newest?.decorations, "HEAD -> main");
    const merge = page.commits.find(entry => entry.subject.startsWith("Merge"));
    const r1 = page.commits.find(entry => entry.subject === "r1");
    const f2 = page.commits.find(entry => entry.subject === "f2");
    const r0 = page.commits.find(entry => entry.subject === "r0");
    assert.deepEqual(merge?.parents, [r1?.oid, f2?.oid]);
    assert.deepEqual(r1?.parents, [r0?.oid]);
    assert.match(r1?.decorations ?? "", /tag: v1\.0/u);
    assert.match(r1?.decorations ?? "", /origin\/main/u);
    assert.match(f2?.decorations ?? "", /feature/u);
  } finally {
    await repository.cleanup();
  }
});

test("IdeaGit pages the commit log from the top and reports whether more is left", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const repository = await createRepository();
  const plain = await mkdtemp(join(tmpdir(), "omp-idea-git-log-plain-"));
  const git = new IdeaGitProcess();
  try {
    const page = await readLog(git, repository.root, 2);
    assert.ok(page);
    assert.equal(page.hasMore, true);
    assert.deepEqual(page.commits.map(entry => entry.subject), ["a", "Merge branch 'feature'"]);
    // 图是按全部提交排的：合并的两个父提交虽然还没显示，连线的位置已经定好。
    assert.deepEqual(page.rows.map(row => [row.lane, row.above.length, row.below.length]), [[0, 0, 1], [0, 1, 2]]);
    // 往前翻页只是往后加行：已经显示的行一个字都不变。
    const all = await readLog(git, repository.root, 100);
    assert.deepEqual(all?.rows.slice(0, 2), page.rows);
    assert.equal(all?.hasMore, false);
    assert.equal(await readLog(git, plain, 10), undefined);

    assert.equal(all?.hasMore, false);
    // 翻页只传窗口（adrs/007）：从第几行起取几行，前面的行只推连线、不建对象，连线和整页里的一样。
    const window = await readLog(git, repository.root, 2, { offset: 2 });
    assert.equal(window?.offset, 2);
    assert.deepEqual(window?.commits.map(entry => entry.subject), ["f2", "f1"]);
    assert.deepEqual(window?.rows, all?.rows.slice(2, 4));
    assert.equal(window?.hasMore, true);
    const tail = await readLog(git, repository.root, 10, { offset: 4 });
    assert.deepEqual(tail?.commits.map(entry => entry.subject), ["r1", "r0"]);
    assert.equal(tail?.hasMore, false);
    assert.deepEqual(await readLog(git, repository.root, 10, { offset: 9 }), { offset: 6, commits: [], rows: [], width: 0, hasMore: false });
    const unborn = await mkdtemp(join(tmpdir(), "omp-idea-git-log-empty-"));
    try {
      await execFileAsync("git", ["init", "-q", "-b", "main"], { cwd: unborn });
      const empty = await readLog(git, unborn, 10);
      assert.deepEqual(empty, { offset: 0, commits: [], rows: [], width: 0, hasMore: false });
    } finally {
      await rm(unborn, { recursive: true, force: true });
    }
  } finally {
    await repository.cleanup();
    await rm(plain, { recursive: true, force: true });
  }
});

test("IdeaGit parses NUL-separated commit records and ranks branch heads like IDEA", () => {
  assert.deepEqual([...parseMeta("")], []);
  // 字段里的冒号、逗号、空格都不会被拆开；说明里的换行保留。
  const records = [["a1", "2026-12-10T08:00:00+08:00", "张 三", "提交: 主题, 带标点"], ["a2", "2026-12-10T09:00:00+08:00", "Me", ""]].map(record => `${record.join("\0")}\u001e\n`).join("");
  assert.deepEqual(Object.fromEntries(parseMeta(records)), {
    a1: { subject: "提交: 主题, 带标点", author: "张 三", authoredAt: "2026-12-10T08:00:00+08:00" },
    a2: { subject: "", author: "Me", authoredAt: "2026-12-10T09:00:00+08:00" },
  });

  assert.deepEqual(parseHashes(["a1 1700000000 p1 p2", "b2 1700000001", ""].join("\r\n")), [
    { id: "a1", parents: ["p1", "p2"], timestamp: 1700000000 },
    { id: "b2", parents: [], timestamp: 1700000001 },
  ]);

  const refs = {
    commonDir: "/repo/.git",
    head: { oid: "d0", branch: "main" },
    local: [{ name: "main", oid: "l0", current: false }, { name: "dev", oid: "d0", current: false }],
    remote: [{ name: "origin/main", oid: "r0", current: false }, { name: "origin/release", oid: "r1", current: false }],
    tags: [{ name: "v1", oid: "t0", annotated: false }],
    remotes: ["origin"],
    shallow: false,
    fingerprint: "x",
  } satisfies IdeaGitRefs;
  // 装饰和 git 的 %D 一个样子，直接从引用算出来：HEAD 在最前，然后是本地分支、远程分支、标签，各自按名字排。
  assert.equal(decorationsOf("d0", refs), "HEAD -> main, dev");
  assert.equal(decorationsOf("l0", refs), "main");
  assert.equal(decorationsOf("t0", refs), "tag: v1");
  assert.equal(decorationsOf("x1", { ...refs, head: { oid: "x1" } }), "HEAD");
  assert.equal(decorationsOf("zz", refs), "");
  assert.deepEqual(headRefsOf(refs), [
    { oid: "l0", labelRank: 0, layoutRank: 2, name: "main" },
    { oid: "d0", labelRank: 0, layoutRank: 3, name: "dev" },
    { oid: "r0", labelRank: 1, layoutRank: 0, name: "origin/main" },
    { oid: "r1", labelRank: 1, layoutRank: 1, name: "origin/release" },
    { oid: "t0", labelRank: 3, layoutRank: 4, name: "v1" },
  ]);
  assert.deepEqual(headRefsOf({ ...refs, head: { oid: "x1" } }).find(entry => entry.name === "HEAD"), { oid: "x1", labelRank: 2, layoutRank: 5, name: "HEAD" });
});

test("IdeaGit raises the output limit when it reads every commit hash", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const repository = await createRepository();
  const real = new IdeaGitProcess();
  // 读全部提交号的输出有好几兆，比进程默认的 4 MB 还大（八万多个提交的仓库就是这样）。这里把 log 的默认上限压到 10 个字节来模拟：
  // 调用方自己把上限提上去，才读得下来。
  const git: IdeaGitProcess["git"] = (subcommand, cwd, options = {}) =>
    real.git(subcommand, cwd, subcommand === "log" && options.outputLimit === undefined ? { ...options, outputLimit: 10 } : options);
  // 只有 git() 的替身，对不上完整的 IdeaGitProcess，断言一次。
  const tinyDefault = { git } as unknown as IdeaGitProcess;
  try {
    const page = await readLog(tinyDefault, repository.root, 100);
    assert.deepEqual(page?.commits.map(entry => entry.subject), ["a", "Merge branch 'feature'", "f2", "f1", "r1", "r0"]);
  } finally {
    await repository.cleanup();
  }
});

test("IdeaGit keeps what it read in memory while the refs stay the same, and rereads once they change", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const repository = await createRepository();
  const real = new IdeaGitProcess();
  let calls: string[] = [];
  const git: IdeaGitProcess["git"] = (subcommand, cwd, options = {}) => {
    calls.push(subcommand);
    return real.git(subcommand, cwd, options);
  };
  // 只有 git() 的替身，对不上完整的 IdeaGitProcess，断言一次。
  const counted = { git } as unknown as IdeaGitProcess;
  const cache = new IdeaGitLogCache();
  try {
    // 调用方把刚读到的分支和标签一起给过来：内存里还没有缓存，也不用再读一遍。
    const refs = await readRefs(real, repository.root);
    assert.ok(refs);
    calls = [];
    const first = await readLog(counted, repository.root, 2, { cache, fingerprint: refs.fingerprint, refs });
    assert.deepEqual(first?.commits.map(entry => entry.subject), ["a", "Merge branch 'feature'"]);
    assert.equal(calls.includes("for-each-ref"), false);
    calls = [];
    const more = await readLog(counted, repository.root, 4, { cache, fingerprint: refs.fingerprint });
    // 分支、提交号和顺序都还在内存里：只读了多出来那两个提交的说明。
    assert.deepEqual(calls, ["log"]);
    assert.deepEqual(more?.commits.map(entry => entry.subject), ["a", "Merge branch 'feature'", "f2", "f1"]);

    // 过滤要拿全部说明来比：历史用的还是内存里的；读过的说明也留着，换个关键字不用再读。
    calls = [];
    const byAuthor = await readLog(counted, repository.root, 10, { cache, fingerprint: refs.fingerprint, filters: { user: "IdeaGit Test" } });
    assert.deepEqual(calls, ["log"]);
    assert.equal(byAuthor?.commits.length, 6);
    calls = [];
    const keyword = await readLog(counted, repository.root, 10, { cache, fingerprint: refs.fingerprint, filters: { text: "f1" } });
    assert.deepEqual(calls, []);
    assert.deepEqual(keyword?.commits.map(entry => entry.subject), ["f1"]);

    // 路径过滤器的结果也留在内存里：同一个路径第二次不用再问 git（这个仓库的提交都是空的，所以结果是空的）。
    const byPath = { cache, fingerprint: refs.fingerprint, filters: { path: "nothing.txt" } };
    const empty = { offset: 0, commits: [], rows: [], width: 0, hasMore: false };
    calls = [];
    assert.deepEqual(await readLog(counted, repository.root, 10, byPath), empty);
    assert.deepEqual(calls, ["log"]);
    calls = [];
    assert.deepEqual(await readLog(counted, repository.root, 10, byPath), empty);
    assert.deepEqual(calls, []);

    // 不带指纹，或者指纹变了（新提交让 HEAD 挪了）：重新读。
    calls = [];
    await readLog(counted, repository.root, 2, { cache });
    assert.ok(calls.includes("for-each-ref"));
    await repository.git("commit", "-q", "--allow-empty", "-m", "b");
    const moved = await readRefs(real, repository.root);
    assert.ok(moved);
    const fresh = await readLog(counted, repository.root, 2, { cache, fingerprint: moved.fingerprint });
    assert.deepEqual(fresh?.commits.map(entry => entry.subject), ["b", "a"]);
  } finally {
    await repository.cleanup();
  }
});

/** 只有一个提交的仓库，拿来看缓存淘汰。 */
async function tinyRepository(): Promise<{ root: string; cleanup(): Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), "omp-idea-git-tiny-"));
  const git = async (...args: string[]) => (await execFileAsync("git", args, { cwd: root })).stdout.trim();
  try {
    await git("init", "-q", "-b", "main");
    await git("config", "user.email", "idea-git@example.invalid");
    await git("config", "user.name", "IdeaGit Test");
    await git("config", "commit.gpgsign", "false");
    await git("commit", "-q", "--allow-empty", "-m", "only");
    return { root, cleanup: () => rm(root, { recursive: true, force: true }) };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

test("IdeaGit keeps the four units used most recently and rereads the fifth one", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const roots: string[] = [];
  const cleanups: (() => Promise<void>)[] = [];
  const real = new IdeaGitProcess();
  let calls: string[] = [];
  const git: IdeaGitProcess["git"] = (subcommand, cwd, options = {}) => {
    calls.push(`${subcommand} ${cwd}`);
    return real.git(subcommand, cwd, options);
  };
  // 只有 git() 的替身，对不上完整的 IdeaGitProcess，断言一次。
  const counted = { git } as unknown as IdeaGitProcess;
  const cache = new IdeaGitLogCache();
  try {
    for (let index = 0; index < 5; index += 1) {
      const repository = await tinyRepository();
      roots.push(repository.root);
      cleanups.push(repository.cleanup);
    }
    for (const root of roots) await loadUnit(counted, { root }, { cache });
    const hashReads = (root: string): number => calls.filter(call => call.startsWith("log ") && call.endsWith(root)).length;
    // 第 5 个单元读进来时，最久没用的第 1 个被淘汰（硬性要求 19）：再读它要重新读提交号，最近用过的第 5 个不用。
    calls = [];
    // 调用方手里有指纹的，按指纹找缓存；被淘汰的那个找不到，只能重读。
    await Promise.all([roots[0]!, roots[4]!].map(root => loadUnit(counted, { root }, { cache, fingerprint: cache.last("", root)?.fingerprint })));
    assert.equal(hashReads(roots[0]!), 1);
    assert.equal(hashReads(roots[4]!), 0);
  } finally {
    for (const cleanup of cleanups) await cleanup();
  }
});

test("IdeaGit cuts a page short when its rows would be too heavy to carry, but never to nothing", () => {
  const narrow = { lane: 0, color: 0, above: [], through: [], below: [] };
  const wide = { lane: 100, color: 0, above: [], through: Array.from({ length: 150 }, (_, at) => ({ edge: at, from: at, at, to: at, color: 0 })), below: [] };
  const zero = Array.from({ length: 400 }, () => 0);
  // 窄行：要多少给多少。
  assert.equal(fitPage(Array.from({ length: 400 }, () => narrow), zero), 400);
  // 每行 150 条横穿的线，约 8.6 KB：一页 900 KB，截在一百行上下；剩下的下一页接着取。
  const kept = fitPage(Array.from({ length: 400 }, () => wide), zero);
  assert.ok(kept > 90 && kept < 115, String(kept));
  // 再重也至少给一行。
  assert.equal(fitPage([wide], [10_000_000]), 1);
  assert.equal(fitPage([], []), 0);
});
