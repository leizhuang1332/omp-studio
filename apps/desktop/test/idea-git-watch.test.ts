import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import type { IdeaGitWatchUnit } from "../src/idea-git-shared.js";
import { WATCH_DEBOUNCE_MS, IdeaGitUnitWatchers } from "../src/idea-git-watch.js";

const execFileAsync = promisify(execFile);
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

async function hasGit(): Promise<boolean> {
  try { await execFileAsync("git", ["--version"]); return true; } catch { return false; }
}

/** 等到 `done` 成立；等到超时还不成立返回 false。 */
async function until(done: () => boolean, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!done() && Date.now() < deadline) await sleep(50);
  return done();
}
// Node 的内部接口，没有公开类型：进程里活着的句柄，有没有 unref 都算。
const activeHandles = Reflect.get(process, "_getActiveHandles") as () => readonly unknown[];
/** 活着的磁盘监视句柄数。 */
const aliveWatchHandles = (): number => activeHandles().filter(handle => handle instanceof Object && /FSEvent|FSWatcher|StatWatcher/u.test(handle.constructor.name)).length;

test("IdeaGit reports a changed unit once per burst, shares one watcher per directory and skips directories it cannot watch", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const root = await realpath(await mkdtemp(join(tmpdir(), "omp-idea-git-watch-")));
  const events: string[] = [];
  const watchers = new IdeaGitUnitWatchers(unit => events.push(unit));
  try {
    const git = async (...args: string[]) => (await execFileAsync("git", args, { cwd: root })).stdout.trim();
    await git("init", "-q", "-b", "main");
    await git("config", "user.email", "idea-git@example.invalid");
    await git("config", "user.name", "IdeaGit Test");
    await git("config", "commit.gpgsign", "false");
    const gitDir = join(root, ".git");
    const unit: IdeaGitWatchUnit = { key: "a", commonDir: gitDir, gitDirs: [gitDir] };
    // 两个单元共用同一个 git 目录：只盯公共目录和它下面的 refs 两份。不存在的目录盯不住，也不影响别的。
    const missing = join(root, "missing", ".git");
    watchers.sync([unit, { ...unit, key: "b" }, { key: "gone", commonDir: missing, gitDirs: [missing] }]);
    assert.equal(watchers.size, 2);
    // 同一份名单连续发 20 次：目录不重复盯，进程里的监视句柄也不增加（硬性要求 18）。
    for (let round = 0; round < 20; round += 1) watchers.sync([unit, { ...unit, key: "b" }, { key: "gone", commonDir: missing, gitDirs: [missing] }]);
    assert.equal(watchers.size, 2);
    // 盯着的句柄都 unref 了，不在活着的句柄里，20 次重发之后也一样（活着的句柄会拦着进程收尾）。
    // 盯不住的目录每次都会再试一下：Windows 上试失败的句柄要过一小会儿才收掉。
    assert.ok(await until(() => aliveWatchHandles() === 0), `ref'd watch handles: ${aliveWatchHandles()}`);
    // 一次提交连着改了好几个文件：防抖之后每个单元只通知一次（硬性要求 18）。
    await git("commit", "-q", "--allow-empty", "-m", "one");
    assert.ok(await until(() => events.length >= 2), `events: ${events.join(",")}`);
    await sleep(WATCH_DEBOUNCE_MS + 300);
    assert.deepEqual([...events].sort(), ["a", "b"]);
    // 只剩 b 要这个目录：目录还在盯，只通知 b。
    watchers.sync([{ ...unit, key: "b" }]);
    assert.equal(watchers.size, 2);
    await git("commit", "-q", "--allow-empty", "-m", "two");
    assert.ok(await until(() => events.length >= 3), `events: ${events.join(",")}`);
    await sleep(WATCH_DEBOUNCE_MS + 300);
    assert.deepEqual([...events].sort(), ["a", "b", "b"]);
    // 全部松开。
    watchers.sync([]);
    assert.equal(watchers.size, 0);
    watchers.sync([{ ...unit, key: "c" }]);
    watchers.release();
    assert.equal(watchers.size, 0);
  } finally {
    // 先松开监视再删目录：目录句柄开着的时候，这个测试进程收不了尾。
    watchers.release();
    await rm(root, { recursive: true, force: true });
  }
});
