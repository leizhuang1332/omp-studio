import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { handleIdeaGitMessage, type IdeaGitSender } from "../src/idea-git-ipc.js";
import {
  IDEA_GIT_CHANNELS,
  type IdeaGitBlame,
  type IdeaGitCommitDetails,
  type IdeaGitLogResult,
  type IdeaGitRefs,
  type IdeaGitRepositories,
} from "../src/idea-git-shared.js";

const execFileAsync = promisify(execFile);
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

async function hasGit(): Promise<boolean> {
  try { await execFileAsync("git", ["--version"]); return true; } catch { return false; }
}

/** 在 `root` 里建一个仓库，返回在它里面跑 git 的函数。 */
async function initRepository(root: string): Promise<(...args: string[]) => Promise<string>> {
  const git = async (...args: string[]) => (await execFileAsync("git", args, { cwd: root })).stdout.trim();
  await git("init", "-q", "-b", "main");
  await git("config", "user.email", "idea-git@example.invalid");
  await git("config", "user.name", "IdeaGit Test");
  await git("config", "commit.gpgsign", "false");
  return git;
}

/** 等到 `done` 成立；等到超时还不成立返回 false。 */
async function until(done: () => boolean, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!done() && Date.now() < deadline) await sleep(50);
  return done();
}

test("IdeaGit IPC answers through the engine thread and rejects malformed input", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const root = await mkdtemp(join(tmpdir(), "omp-idea-git-ipc-"));
  const plain = await mkdtemp(join(tmpdir(), "omp-idea-git-ipc-plain-"));
  await writeFile(join(root, "a.txt"), "one\n");
  const git = await initRepository(root);
  await git("add", "a.txt");
  await git("commit", "-q", "-m", "first");
  await git("commit", "-q", "--allow-empty", "-m", "second");
  const sent: [string, unknown][] = [];
  const sender: IdeaGitSender = { isDestroyed: () => false, send: (channel, payload) => { sent.push([channel, payload]); } };
  const call = (request: unknown) => handleIdeaGitMessage(sender, { type: "call", request });
  try {
    const refs = await call({ kind: "refs", requestId: "refs-1", repositoryRoot: root }) as IdeaGitRefs | undefined;
    assert.equal(refs?.head.branch, "main");
    assert.equal(await call({ kind: "refs", requestId: "refs-2", repositoryRoot: plain }), undefined);
    await assert.rejects(call({ kind: "repositories", requestId: "repos-0", workspaceRoot: "relative" }), /absolute path/);

    const found = await call({ kind: "repositories", requestId: "repos-1", workspaceRoot: root }) as IdeaGitRepositories;
    const unit = found.units[0];
    assert.ok(unit);
    let sequence = 0;
    const log = (request: Record<string, unknown> = {}) => call({
      kind: "log", requestId: `log-${++sequence}`, workspaceRoot: root, view: "merged",
      units: [{ key: unit.key, root: unit.root, commonDir: unit.commonDir }],
      fingerprints: { [unit.key]: unit.refs.fingerprint },
      windows: [{ unit: undefined, offset: 0, count: 1 }],
      ...request,
    });
    const page = await log() as IdeaGitLogResult;
    assert.equal(page.repositories[0]?.key, unit.key);
    assert.deepEqual(page.sections[0]?.page.commits.map(commit => commit.subject), ["second"]);
    assert.equal(page.sections[0]?.page.hasMore, true);
    assert.equal(page.sections[0]?.page.rows.length, 1);

    const head = await git("rev-parse", "HEAD");
    const details = await call({ kind: "details", requestId: "details-1", repositoryRoot: root, oid: head }) as IdeaGitCommitDetails;
    // 最新的提交是 --allow-empty 做出来的，没有变更文件。
    assert.deepEqual(details.changes, []);
    await assert.rejects(call({ kind: "details", requestId: "details-2", repositoryRoot: root, oid: "abc" }), /full commit hash/);
    await assert.rejects(call({ kind: "diff", requestId: "diff-1", repositoryRoot: root, oid: head, path: "" }), /file path/);
    await assert.rejects(call({ kind: "diff", requestId: "diff-2", repositoryRoot: root, oid: head, path: "a.txt", oldPath: "" }), /oldPath must be a file path/);
    const blame = await call({ kind: "blame", requestId: "blame-1", repositoryRoot: root, path: "a.txt" }) as IdeaGitBlame;
    assert.deepEqual(blame.lines.map(line => [line.number, line.text, line.author]), [[1, "one", "IdeaGit Test"]]);
    await assert.rejects(call({ kind: "blame", requestId: "blame-2", repositoryRoot: root, path: "" }), /file path/);
    await assert.rejects(call({ kind: "blame", requestId: "blame-3", repositoryRoot: root, path: "a.txt", oid: "abc" }), /full commit hash/);

    const all = { windows: [{ unit: undefined, offset: 0, count: 5 }] };
    const filtered = await log({ ...all, filters: { text: "  second  " } }) as IdeaGitLogResult;
    assert.deepEqual(filtered.sections[0]?.page.commits.map(commit => commit.subject), ["second"]);
    await assert.rejects(log({ filters: "second" }), /filters must be an object/);
    await assert.rejects(log({ filters: { text: 5 } }), /filter text must be a string/);
    await assert.rejects(log({ fingerprints: 5 }), /fingerprints must be an object/);
    await assert.rejects(log({ fingerprints: { [unit.key]: 5 } }), /fingerprints must map a unit key/);
    await assert.rejects(log({ fingerprints: { abc: "x" } }), /fingerprints must map a unit key/);
    await assert.rejects(log({ units: [] }), /units must be a non-empty array/);
    await assert.rejects(log({ units: [{ key: "abc", root: unit.root, commonDir: unit.commonDir }] }), /unit key must be a unit key/);
    await assert.rejects(log({ units: [{ key: unit.key, root: "relative", commonDir: unit.commonDir }] }), /absolute paths/);
    await assert.rejects(log({ units: [{ key: unit.key, root: unit.root, commonDir: unit.commonDir }, { key: unit.key, root: unit.root, commonDir: unit.commonDir }] }), /must not repeat a unit/);
    await assert.rejects(log({ view: "tree" }), /view must be merged or sections/);
    await assert.rejects(log({ windows: [] }), /windows must be a non-empty array/);
    await assert.rejects(log({ windows: [{ unit: undefined, offset: 0, count: 0 }] }), /count must be an integer/);
    await assert.rejects(log({ windows: [{ unit: undefined, offset: -1, count: 1 }] }), /offset must be an integer/);
    await assert.rejects(log({ windows: [{ unit: undefined, offset: 1.5, count: 1 }] }), /offset must be an integer/);
    // 合并视图的窗口不带单元，分段视图的窗口必须带。
    await assert.rejects(log({ windows: [{ unit: unit.key, offset: 0, count: 1 }] }), /merged view windows must not name a unit/);
    await assert.rejects(log({ view: "sections", windows: [{ unit: undefined, offset: 0, count: 1 }] }), /sections view windows must name a unit/);
    const section = await log({ view: "sections", windows: [{ unit: unit.key, offset: 1, count: 5 }] }) as IdeaGitLogResult;
    assert.deepEqual(section.sections.map(entry => [entry.unit, entry.page.offset, entry.page.commits.map(commit => commit.subject)]), [[unit.key, 1, ["first"]]]);

    // 取消一个已经结束的读取是无害的；输入不合法时在到达引擎之前就拒绝。
    await handleIdeaGitMessage(sender, { type: "cancel", requestId: "refs-1" });
    await assert.rejects(call({ kind: "refs", requestId: "", repositoryRoot: root }), /requestId/);
    await assert.rejects(call({ kind: "refs", requestId: "refs-3", repositoryRoot: "relative/path" }), /absolute path/);
    await assert.rejects(call({ kind: "stash", requestId: "refs-4", repositoryRoot: root }), /Unknown IdeaGit request/);
    await assert.rejects(call({ requestId: "refs-5" }), /Unknown IdeaGit request/);
    await assert.rejects(handleIdeaGitMessage(sender, { type: "unknown" }), /Unknown IdeaGit message/);
    assert.deepEqual(sent, []);

    // 传入状态目录时，引擎把索引写到它的 idea-git/ 下。索引是第一次用过滤器时才读写的，所以这里带一个关键字。
    const stateRoot = await mkdtemp(join(tmpdir(), "omp-idea-git-ipc-state-"));
    try {
      await handleIdeaGitMessage(sender, { type: "call", request: {
        kind: "log", requestId: "log-state", workspaceRoot: root, view: "merged",
        units: [{ key: unit.key, root: unit.root, commonDir: unit.commonDir }], fingerprints: { [unit.key]: unit.refs.fingerprint },
        windows: [{ unit: undefined, offset: 0, count: 5 }], filters: { text: "second" },
      } }, stateRoot);
      // 引擎等索引落盘之后才应答。
      assert.equal((await readdir(join(stateRoot, "idea-git"))).length, 1);
    } finally {
      await rm(stateRoot, { recursive: true, force: true });
    }
    assert.deepEqual(sent, []);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(plain, { recursive: true, force: true });
  }
});

test("IdeaGit forwards unit changes on their own channel, only to the windows that asked for them", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const root = await mkdtemp(join(tmpdir(), "omp-idea-git-ipc-watch-"));
  const git = await initRepository(root);
  await git("commit", "-q", "--allow-empty", "-m", "first");
  const watching: [string, unknown][] = [];
  const bystanderLog: [string, unknown][] = [];
  const watcher: IdeaGitSender = { isDestroyed: () => false, send: (channel, payload) => { watching.push([channel, payload]); } };
  const bystander: IdeaGitSender = { isDestroyed: () => false, send: (channel, payload) => { bystanderLog.push([channel, payload]); } };
  const call = (sender: IdeaGitSender, request: unknown) => handleIdeaGitMessage(sender, { type: "call", request });
  const changes = (): [string, unknown][] => watching.filter(([channel]) => channel === IDEA_GIT_CHANNELS.changed);
  try {
    const found = await call(watcher, { kind: "repositories", requestId: "watch-repos", workspaceRoot: root }) as IdeaGitRepositories;
    const unit = found.units[0];
    assert.ok(unit);
    const watched = { key: unit.key, commonDir: unit.commonDir, gitDirs: unit.worktrees.map(worktree => worktree.gitDir) };
    assert.deepEqual(await call(watcher, { kind: "watch", requestId: "watch-1", workspaceRoot: root, units: [watched] }), { watching: 1 });
    await git("commit", "-q", "--allow-empty", "-m", "later");
    assert.ok(await until(() => changes().length >= 1), `changes: ${JSON.stringify(watching)}`);
    assert.deepEqual(changes().map(([, payload]) => payload), [{ workspaceRoot: root, unit: unit.key }]);
    assert.deepEqual(bystanderLog, []);
    // 变更通知不针对哪一个请求：没有在飞的请求，也没有应答混进来。
    assert.deepEqual(watching.filter(([channel]) => channel !== IDEA_GIT_CHANNELS.changed), []);
    // 全部松开之后，再提交也不通知了。
    assert.deepEqual(await call(watcher, { kind: "watch", requestId: "watch-2", workspaceRoot: root, units: [] }), { watching: 0 });
    await git("commit", "-q", "--allow-empty", "-m", "quiet");
    await sleep(1_500);
    assert.equal(changes().length, 1);
    // 监视名单的形状不对：在到达引擎之前就拒绝。
    await assert.rejects(call(watcher, { kind: "watch", requestId: "watch-3", workspaceRoot: root, units: [{ ...watched, gitDirs: [] }] }), /gitDirs must be a non-empty array/);
    await assert.rejects(call(watcher, { kind: "watch", requestId: "watch-4", workspaceRoot: root, units: [{ ...watched, key: "abc" }] }), /unit key must be a unit key/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
