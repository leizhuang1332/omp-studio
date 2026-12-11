import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { filterHistory, reachableFrom } from "../src/idea-git-filter.js";
import type { GraphCommitInput } from "../src/idea-git-graph.js";
import { IdeaGitIndex, indexKey, pruneIndex } from "../src/idea-git-index.js";
import { readLog } from "../src/idea-git-log.js";
import { IdeaGitProcess, type IdeaGitRunOptions, type ReadOnlySubcommand } from "../src/idea-git-process.js";
import type { IdeaGitFilters } from "../src/idea-git-shared.js";

const execFileAsync = promisify(execFile);

async function hasGit(): Promise<boolean> {
  try { await execFileAsync("git", ["--version"]); return true; } catch { return false; }
}

interface Repository {
  readonly root: string;
  /** 提交号，键是说明。 */
  readonly oids: Readonly<Record<string, string>>;
  git(...args: string[]): Promise<string>;
  cleanup(): Promise<void>;
}

const ME = "IdeaGit Test";
const DOCS = "Docs Bot";
const day = (number: number): string => `2026-01-0${number}T12:00:00+08:00`;

/** r0 ← r1 ← m ← a，feature 是 r1 ← f1 ← f2，m 合并了 feature。r1 和 a 是 Docs Bot 写的。 */
async function createRepository(): Promise<Repository> {
  const root = await mkdtemp(join(tmpdir(), "omp-idea-git-filter-"));
  const git = async (...args: string[]) => (await execFileAsync("git", args, { cwd: root })).stdout.trim();
  try {
    await git("init", "-q", "-b", "main");
    await git("config", "user.email", "idea-git@example.invalid");
    await git("config", "user.name", ME);
    await git("config", "commit.gpgsign", "false");
    const oids: Record<string, string> = {};
    const commit = async (message: string, author: string, date: string, file: string): Promise<void> => {
      await writeFile(join(root, file), `${message}\n`);
      await git("add", "-A");
      await execFileAsync("git", ["commit", "-q", "-m", message], {
        cwd: root,
        env: { ...process.env, GIT_AUTHOR_NAME: author, GIT_COMMITTER_NAME: author, GIT_AUTHOR_EMAIL: "author@example.invalid", GIT_COMMITTER_EMAIL: "author@example.invalid", GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      });
      oids[message] = await git("rev-parse", "HEAD");
    };
    await commit("r0", ME, day(1), "base.txt");
    await commit("r1", DOCS, day(2), "docs.md");
    await git("checkout", "-q", "-b", "feature");
    await commit("f1", ME, day(3), "feature.txt");
    await commit("f2", ME, day(4), "feature.txt");
    await git("checkout", "-q", "main");
    await git("merge", "-q", "--no-ff", "-m", "Merge branch 'feature'", "feature");
    oids.merge = await git("rev-parse", "HEAD");
    await commit("a", DOCS, day(6), "docs.md");
    return { root, oids, git, cleanup: () => rm(root, { recursive: true, force: true }) };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

test("IdeaGit keeps the commits that match every filter and reconnects them to their nearest kept ancestor", () => {
  // git log --date-order 的顺序。
  const entry = (id: string, parents: string[]): GraphCommitInput => ({ id, parents, timestamp: 0 });
  const history = [entry("a", ["m"]), entry("m", ["r1", "f2"]), entry("f2", ["f1"]), entry("f1", ["r1"]), entry("r1", ["r0"]), entry("r0", [])];
  const meta = new Map(history.map((commit, index) => [commit.id, { subject: `subject ${index}`, author: ["Docs Bot", "IdeaGit Test", "IdeaGit Test", "IdeaGit Test", "Docs Bot", "IdeaGit Test"][index] ?? "", authoredAt: `2026-01-0${6 - index}T12:00:00+08:00` }] as const));
  const ids = (commits: readonly GraphCommitInput[]): string[] => commits.map(commit => commit.id);
  const none = undefined;

  // 作者不分大小写，两头的空格不算。a 的父提交变成 r1：中间的合并提交和它带进来的分支都被过滤掉了，线不断。
  const docs = filterHistory(history, meta, { user: " docs bot " }, none);
  assert.deepEqual(ids(docs), ["a", "r1"]);
  assert.deepEqual(docs[0]?.parents, ["r1"]);
  assert.deepEqual(docs[1]?.parents, []);
  // 分支给出范围，日期在范围里再筛；日期含两头。
  const onFeature = reachableFrom("f2", new Map(history.map(commit => [commit.id, commit.parents] as const)));
  assert.deepEqual([...onFeature].sort(), ["f1", "f2", "r0", "r1"]);
  assert.deepEqual(ids(filterHistory(history, meta, { from: "2026-01-03", to: "2026-01-03" }, onFeature)), ["f1"]);
  assert.deepEqual(ids(filterHistory(history, meta, { to: "2026-01-02" }, none)), ["r1", "r0"]);
  // 关键字匹配说明，也匹配提交号的开头。
  assert.deepEqual(ids(filterHistory(history, meta, { text: "SUBJECT 1" }, none)), ["m"]);
  assert.deepEqual(ids(filterHistory(history, meta, { text: "r0" }, none)), ["r0"]);
  // 没有过滤器时原样返回；一个都不符合时是空的；不存在的分支什么都不留。
  assert.equal(filterHistory(history, meta, {}, none), history);
  assert.deepEqual(filterHistory(history, meta, { text: "zzz" }, none), []);
  assert.deepEqual(filterHistory(history, meta, { branch: "nope" }, new Set()), []);
});

test("IdeaGit reconnects along first parents, forking at the hidden merges on the way, and side lines do not fork again", () => {
  const entry = (id: string, parents: string[]): GraphCommitInput => ({ id, parents, timestamp: 0 });
  // 主线 k1 ← h2（合并了 b）← m2 ← h1（合并了 a）← m1 ← k0；b 那条线自己也是个合并（b3 合并了 c）。
  const history = [entry("k1", ["h2"]), entry("a1", ["m1"]), entry("c1", ["m1"]), entry("h2", ["m2", "b3"]), entry("m2", ["h1"]), entry("h1", ["m1", "a1"]), entry("b3", ["b1", "c1"]), entry("b1", ["m1"]), entry("m1", ["k0"]), entry("k0", [])];
  const noMeta = new Map<string, { subject: string; author: string; authoredAt: string }>();
  const shown = filterHistory(history, noMeta, {}, new Set(["k1", "b1", "a1", "c1", "k0"]));
  const parentsOf = (id: string): readonly string[] | undefined => shown.find(commit => commit.id === id)?.parents;
  // k1 往下沿第一父提交走到 k0；路上的两个合并各带进来一条线：出发时的 h2 连到 b1，途中的 h1 连到 a1。
  assert.deepEqual(parentsOf("k1"), ["k0", "b1", "a1"]);
  // c1 藏在侧线里的合并下面：往下的线还在，往上的那条不画。
  assert.deepEqual(parentsOf("c1"), ["k0"]);
  assert.deepEqual(parentsOf("b1"), ["k0"]);
  // 中间没有被过滤掉的提交时原样返回。
  assert.equal(filterHistory(history, noMeta, {}, new Set(history.map(commit => commit.id))), history);
});

test("IdeaGit applies the four filters to the log, combinable, and keeps the lines connected", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const repository = await createRepository();
  const git = new IdeaGitProcess();
  try {
    // 每一行是说明和父提交（用说明的头两个字母代称）。
    const shown = async (filters: IdeaGitFilters): Promise<string[][]> => {
      const page = await readLog(git, repository.root, 100, { filters });
      return (page?.commits ?? []).map(commit => [commit.subject, ...commit.parents.map(parent => Object.entries(repository.oids).find(([, oid]) => oid === parent)?.[0].slice(0, 2) ?? "?")]);
    };
    // 不带过滤器时是完整的六行。
    assert.deepEqual((await shown({})).map(entry => entry[0]), ["a", "Merge branch 'feature'", "f2", "f1", "r1", "r0"]);
    assert.deepEqual(await shown({ user: "docs" }), [["a", "r1"], ["r1"]]);
    assert.deepEqual(await shown({ branch: "feature" }), [["f2", "f1"], ["f1", "r1"], ["r1", "r0"], ["r0"]]);
    assert.deepEqual(await shown({ from: "2026-01-03", to: "2026-01-03" }), [["f1"]]);
    assert.deepEqual(await shown({ text: "merge" }), [["Merge branch 'feature'"]]);
    // 组合：取交集。
    assert.deepEqual(await shown({ branch: "feature", from: "2026-01-03", to: "2026-01-03" }), [["f1"]]);
    assert.deepEqual(await shown({ branch: "feature", user: "Docs Bot" }), [["r1"]]);
    assert.deepEqual(await shown({ text: "zzz" }), []);
    assert.equal((await readLog(git, repository.root, 2, { filters: { branch: "feature" } }))?.hasMore, true);
  } finally {
    await repository.cleanup();
  }
});

test("IdeaGit keeps commit metadata in its index and drops what the history no longer has", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const repository = await createRepository();
  const git = new IdeaGitProcess();
  const stateRoot = await mkdtemp(join(tmpdir(), "omp-idea-git-index-"));
  // 数一数引擎一共起了哪些 git 命令。
  const original = IdeaGitProcess.prototype.git;
  const commands: Array<[ReadOnlySubcommand, readonly string[]]> = [];
  context.mock.method(IdeaGitProcess.prototype, "git", function (this: IdeaGitProcess, subcommand: ReadOnlySubcommand, cwd: string, options: IdeaGitRunOptions = {}) {
    commands.push([subcommand, options.args ?? []]);
    return original.call(this, subcommand, cwd, options);
  });
  const count = (marker: string): number => commands.filter(([subcommand, args]) => subcommand === "log" && args.includes(marker)).length;
  try {
    const index = new IdeaGitIndex(stateRoot);
    // 首屏不读索引：显示出来的那两行的说明照常问 git。
    await readLog(git, repository.root, 2, { index });
    assert.equal(count("--no-walk=unsorted"), 1);
    // 第一次按关键字过滤才读索引。索引里还没有的，这一次把全部说明读齐。
    await readLog(git, repository.root, 10, { index, filters: { text: "merge" } });
    assert.equal(count("--no-walk=unsorted"), 2);
    await index.flush();

    // 关掉应用再打开：新的实例只认磁盘上的文件。首屏还是不读索引。
    const reopened = new IdeaGitIndex(stateRoot);
    const page = await readLog(git, repository.root, 4, { index: reopened });
    assert.deepEqual(page?.commits.map(commit => commit.subject), ["a", "Merge branch 'feature'", "f2", "f1"]);
    assert.equal(count("--no-walk=unsorted"), 3);
    // 按关键字过滤时读索引：说明都在，不用再问 git。
    const byKeyword = await readLog(git, repository.root, 10, { index: reopened, filters: { text: "merge" } });
    assert.deepEqual(byKeyword?.commits.map(commit => commit.subject), ["Merge branch 'feature'"]);
    assert.equal(count("--no-walk=unsorted"), 3);
    // 只按分支过滤不比说明：不读索引，只读显示出来的行。
    await readLog(git, repository.root, 10, { index: reopened, filters: { branch: "feature" } });
    assert.equal(count("--no-walk=unsorted"), 4);

    // 最后一个提交被改写：下一次按关键字过滤读索引时，旧的提交号从索引里消失，新提交重新读。
    await repository.git("commit", "-q", "--amend", "-m", "a rewritten");
    const rewritten = await readLog(git, repository.root, 10, { index: reopened, filters: { text: "rewritten" } });
    await reopened.flush();
    assert.deepEqual(rewritten?.commits.map(commit => commit.subject), ["a rewritten"]);
    assert.equal(count("--no-walk=unsorted"), 5);
    const file = JSON.parse(await readFile(join(stateRoot, "idea-git", `${indexKey(`${repository.root}/.git`)}.json`), "utf8")) as { commits: Record<string, { subject: string }> };
    assert.equal(file.commits[repository.oids.a ?? ""], undefined);
    assert.equal(file.commits[rewritten?.commits[0]?.oid ?? ""]?.subject, "a rewritten");
  } finally {
    await repository.cleanup();
    await rm(stateRoot, { recursive: true, force: true });
  }
});

test("IdeaGit reads an index an earlier version wrote, leaving out what it no longer keeps", async () => {
  const stateRoot = await mkdtemp(join(tmpdir(), "omp-idea-git-index-"));
  const key = indexKey("/repos/one/.git");
  try {
    await mkdir(join(stateRoot, "idea-git"), { recursive: true });
    // 早先的版本还给路径过滤器存过一份结果。
    await writeFile(join(stateRoot, "idea-git", `${key}.json`), JSON.stringify({ version: 1, fingerprint: "abc", commits: { a: { subject: "a", author: "", authoredAt: "" } }, paths: { src: ["a"] } }), "utf8");
    const index = new IdeaGitIndex(stateRoot);
    assert.deepEqual(index.load(key), { version: 1, fingerprint: "abc", commits: { a: { subject: "a", author: "", authoredAt: "" } } });
    // 写回去就不带它了。
    index.save(key, { ...index.load(key), fingerprint: "def" });
    await index.flush();
    assert.deepEqual(JSON.parse(await readFile(join(stateRoot, "idea-git", `${key}.json`), "utf8")), { version: 1, fingerprint: "def", commits: { a: { subject: "a", author: "", authoredAt: "" } } });
  } finally {
    await rm(stateRoot, { recursive: true, force: true });
  }
});

test("IdeaGit index keys do not depend on case or slash direction, and pruning keeps only live commits", () => {
  assert.equal(indexKey("C:\\Repos\\App\\.git"), indexKey("c:/repos/app/.git/"));
  const b = { subject: "b", author: "", authoredAt: "" };
  assert.deepEqual(pruneIndex({ version: 1, fingerprint: "old", commits: { a: { subject: "a", author: "", authoredAt: "" }, b } }, new Set(["b"])), { version: 1, fingerprint: "old", commits: { b } });
});

test("IdeaGit keeps only a few parsed indexes in memory and reads an evicted one back from disk", async () => {
  const stateRoot = await mkdtemp(join(tmpdir(), "omp-idea-git-index-"));
  const index = new IdeaGitIndex(stateRoot);
  try {
    const key = indexKey("/repos/one/.git");
    const file = (fingerprint: string) => ({ version: 1 as const, fingerprint, commits: {} });
    index.save(key, file("first"));
    await index.flush();
    // 磁盘上的内容换了：内存里那一份还是读进来时的。
    await writeFile(join(stateRoot, "idea-git", `${key}.json`), JSON.stringify(file("on disk")), "utf8");
    assert.equal(index.load(key).fingerprint, "first");
    // 另外四个仓库的索引进来，最早的那份让出位置；再读它就是磁盘上的了。
    for (const name of ["two", "three", "four", "five"]) index.save(indexKey(`/repos/${name}/.git`), file(name));
    assert.equal(index.load(key).fingerprint, "on disk");
  } finally {
    // 还有索引在往磁盘上写：等它写完再删。
    await index.flush();
    await rm(stateRoot, { recursive: true, force: true });
  }
});

test("IdeaGit treats a missing or broken index file as empty", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const repository = await createRepository();
  const git = new IdeaGitProcess();
  const stateRoot = await mkdtemp(join(tmpdir(), "omp-idea-git-index-"));
  try {
    const key = indexKey(`${repository.root}/.git`);
    const index = new IdeaGitIndex(stateRoot);
    assert.deepEqual(index.load(key), { version: 1, fingerprint: "", commits: {} });
    await mkdir(join(stateRoot, "idea-git"), { recursive: true });
    await writeFile(join(stateRoot, "idea-git", `${key}.json`), "{not json", "utf8");
    assert.deepEqual(new IdeaGitIndex(stateRoot).load(key), { version: 1, fingerprint: "", commits: {} });
    // 坏文件不影响读取；索引是第一次用过滤器时才读的，那一次写入把它覆盖成好的。
    assert.ok(await readLog(git, repository.root, 2, { index, filters: { text: "a" } }));
    await index.flush();
    assert.match(await readFile(join(stateRoot, "idea-git", `${key}.json`), "utf8"), /"version":1/u);
  } finally {
    await repository.cleanup();
    await rm(stateRoot, { recursive: true, force: true });
  }
});
