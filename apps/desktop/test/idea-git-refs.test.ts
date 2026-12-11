import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { IdeaGitProcess } from "../src/idea-git-process.js";
import { parseBranches, parseRemoteBranches, parseTags, readRefs } from "../src/idea-git-refs.js";

const execFileAsync = promisify(execFile);

async function hasGit(): Promise<boolean> {
  try { await execFileAsync("git", ["--version"]); return true; } catch { return false; }
}

interface Repository {
  readonly root: string;
  git(...args: string[]): Promise<string>;
  cleanup(): Promise<void>;
}

/** main 领先 origin/main 一个提交，另有三个本地分支、一个轻量标签和一个附注标签。 */
async function createRepository(prefix: string, empty = false): Promise<Repository> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  const git = async (...args: string[]) => (await execFileAsync("git", args, { cwd: root })).stdout.trim();
  const cleanup = () => rm(root, { recursive: true, force: true });
  await git("init", "-q", "-b", "main");
  await git("config", "user.email", "idea-git@example.invalid");
  await git("config", "user.name", "IdeaGit Test");
  await git("config", "commit.gpgsign", "false");
  if (empty) return { root, git, cleanup };
  await git("commit", "-q", "--allow-empty", "-m", "first");
  await git("tag", "v1.0");
  await git("update-ref", "refs/remotes/origin/main", "HEAD");
  await git("remote", "add", "origin", "https://example.invalid/app.git");
  await git("branch", "--set-upstream-to=origin/main", "main");
  await git("commit", "-q", "--allow-empty", "-m", "second");
  await git("branch", "feature/login");
  await git("branch", "release/2026/12");
  await git("branch", "特性/中文分支");
  await git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  await git("tag", "-a", "v2.0", "-m", "annotated");
  return { root, git, cleanup };
}

test("IdeaGit reads HEAD, branches, remotes and tags", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const repository = await createRepository("omp-idea-git-refs-");
  const git = new IdeaGitProcess();
  try {
    const first = await repository.git("rev-parse", "HEAD~1");
    const head = await repository.git("rev-parse", "HEAD");
    const refs = await readRefs(git, repository.root);
    assert.ok(refs);
    assert.deepEqual(refs.head, { oid: head, branch: "main" });
    assert.deepEqual(refs.local.map(branch => branch.name), ["feature/login", "main", "release/2026/12", "特性/中文分支"]);
    assert.deepEqual(refs.local.find(branch => branch.name === "main"), { name: "main", oid: head, current: true, upstream: "origin/main", track: "ahead 1" });
    assert.deepEqual(refs.local.find(branch => branch.name === "feature/login"), { name: "feature/login", oid: head, current: false });
    // origin/HEAD 只是指向默认分支的符号引用，不算远程分支。
    assert.deepEqual(refs.remote, [{ name: "origin/main", oid: first, current: false }]);
    assert.deepEqual(refs.remotes, ["origin"]);
    assert.deepEqual(refs.tags, [{ name: "v1.0", oid: first, annotated: false }, { name: "v2.0", oid: head, annotated: true }]);
    assert.equal(refs.shallow, false);
    assert.ok(refs.commonDir.endsWith(".git"));

    // 没有变化时摘要不变；有新提交时摘要变化。
    assert.equal((await readRefs(git, repository.root))?.fingerprint, refs.fingerprint);
    await repository.git("commit", "-q", "--allow-empty", "-m", "third");
    assert.notEqual((await readRefs(git, repository.root))?.fingerprint, refs.fingerprint);
  } finally {
    await repository.cleanup();
  }
});

test("IdeaGit tells a non-repository apart and reads from a subdirectory", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const repository = await createRepository("omp-idea-git-nested-");
  const plain = await mkdtemp(join(tmpdir(), "omp-idea-git-plain-"));
  const git = new IdeaGitProcess();
  try {
    assert.equal(await readRefs(git, plain), undefined);
    const nested = join(repository.root, "packages", "app");
    await mkdir(nested, { recursive: true });
    assert.equal((await readRefs(git, nested))?.head.branch, "main");
  } finally {
    await repository.cleanup();
    await rm(plain, { recursive: true, force: true });
  }
});

test("IdeaGit reads an empty repository and a detached HEAD", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const empty = await createRepository("omp-idea-git-empty-", true);
  const detached = await createRepository("omp-idea-git-detached-");
  const git = new IdeaGitProcess();
  try {
    const unborn = await readRefs(git, empty.root);
    assert.ok(unborn);
    assert.deepEqual(unborn.head, {});
    assert.deepEqual([unborn.local, unborn.remote, unborn.tags, unborn.remotes], [[], [], [], []]);

    const first = await detached.git("rev-parse", "HEAD~1");
    await detached.git("checkout", "-q", "--detach", "HEAD~1");
    const checkedOut = await readRefs(git, detached.root);
    assert.ok(checkedOut);
    assert.deepEqual(checkedOut.head, { oid: first });
    assert.equal(checkedOut.local.some(branch => branch.current), false);
  } finally {
    await empty.cleanup();
    await detached.cleanup();
  }
});

test("IdeaGit parsers keep unusual names and peel annotated tags", () => {
  const row = (fields: string[]) => fields.join("\0") + "\n";
  assert.deepEqual(parseBranches(""), []);
  assert.deepEqual(parseRemoteBranches(""), []);
  assert.deepEqual(parseTags(""), []);
  assert.deepEqual(parseBranches(row(["发布/\"引号\"", "c0", "*", "origin/release", "behind 2", "C:\\worktrees\\other"]) + "\r\n"), [
    { name: "发布/\"引号\"", oid: "c0", current: true, upstream: "origin/release", track: "behind 2", worktreePath: "C:\\worktrees\\other" },
  ]);
  assert.deepEqual(parseRemoteBranches(row(["refs/remotes/origin/HEAD", "origin/HEAD", "c0"]) + row(["refs/remotes/origin/中文分支", "origin/中文分支", "c1"])), [
    { name: "origin/中文分支", oid: "c1", current: false },
  ]);
  assert.deepEqual(parseTags(row(["light", "c1", "", "commit"]) + row(["heavy", "t2", "c2", "tag"])), [
    { name: "light", oid: "c1", annotated: false },
    { name: "heavy", oid: "c2", annotated: true },
  ]);
});
