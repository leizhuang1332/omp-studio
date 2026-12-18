import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { parseDetails, parseNameStatus, parseNumstat, readDetails, readDiff, readWorktreeDiff } from "../src/idea-git-details.js";
import { IdeaGitProcess } from "../src/idea-git-process.js";

const execFileAsync = promisify(execFile);

async function hasGit(): Promise<boolean> {
  try { await execFileAsync("git", ["--version"]); return true; } catch { return false; }
}

/**
 * 两次提交，第二次改了一个文件、删了一个、把带空格目录里的文件改名、改了一个二进制文件；然后把另一条分支合进来。
 */
async function createRepository(): Promise<{ root: string; oids: { first: string; second: string; merge: string; feature: string }; cleanup(): Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), "omp-idea-git-details-"));
  const git = async (...args: string[]) => (await execFileAsync("git", args, { cwd: root })).stdout.trim();
  const write = async (path: string, content: string | Uint8Array) => {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), content);
  };
  try {
    await git("init", "-q", "-b", "main");
    await git("config", "user.email", "idea-git@example.invalid");
    await git("config", "user.name", "IdeaGit Test");
    await git("config", "commit.gpgsign", "false");
    await write("keep.txt", "one\n");
    await write("src/old.txt", "a\nb\n");
    await write("dir with space/name.txt", "hello\n");
    await write("bin.dat", new Uint8Array([0, 1, 2, 0]));
    await git("add", "-A");
    await git("commit", "-q", "-m", "first");

    await write("keep.txt", "one\ntwo\n");
    await rm(join(root, "src/old.txt"));
    await git("mv", "dir with space/name.txt", "dir with space/renamed.txt");
    await write("bin.dat", new Uint8Array([0, 1, 3, 0]));
    await git("add", "-A");
    await git("commit", "-q", "-m", "second\n\n正文第二行\n");

    await git("checkout", "-q", "-b", "feature");
    await write("feature.txt", "from feature\n");
    await git("add", "-A");
    await git("commit", "-q", "-m", "feature work");
    const feature = await git("rev-parse", "HEAD");
    await git("checkout", "-q", "main");
    await git("merge", "-q", "--no-ff", "-m", "Merge branch 'feature'", "feature");
    return {
      root,
      oids: { first: await git("rev-parse", "main~2"), second: await git("rev-parse", "main~1"), merge: await git("rev-parse", "main"), feature },
      cleanup: () => rm(root, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

test("IdeaGit lists the files a commit changed with their status and line counts", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const repository = await createRepository();
  const git = new IdeaGitProcess();
  try {
    const second = await readDetails(git, repository.root, repository.oids.second);
    assert.equal(second.message, "second\n\n正文第二行");
    assert.equal(second.author, "IdeaGit Test");
    assert.match(second.authoredAt, /^\d{4}-\d{2}-\d{2}T/u);
    // 带空格的路径原样给出；改名给出新路径和原路径；二进制文件没有行数。
    assert.deepEqual(second.changes.map(change => [change.path, change.oldPath, change.status, change.additions, change.deletions]), [
      ["bin.dat", undefined, "modified", undefined, undefined],
      ["dir with space/renamed.txt", "dir with space/name.txt", "renamed", 0, 0],
      ["keep.txt", undefined, "modified", 1, 0],
      ["src/old.txt", undefined, "deleted", 0, 2],
    ]);

    const first = await readDetails(git, repository.root, repository.oids.first);
    assert.deepEqual(first.changes.map(change => change.status), ["added", "added", "added", "added"]);
    // 合并提交的变更相对第一父提交。
    const merge = await readDetails(git, repository.root, repository.oids.merge);
    assert.deepEqual(merge.changes, [{ path: "feature.txt", status: "added", additions: 1, deletions: 0 }]);
  } finally {
    await repository.cleanup();
  }
});

test("IdeaGit reads a file's diff against the first parent", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const repository = await createRepository();
  const git = new IdeaGitProcess();
  try {
    const modified = await readDiff(git, repository.root, repository.oids.second, "keep.txt", undefined);
    // 只留 hunk，没有 diff --git、index、---、+++ 这些头。
    assert.deepEqual(modified, { binary: false, text: "@@ -1 +1,2 @@\n one\n+two\n", truncated: false });

    const binary = await readDiff(git, repository.root, repository.oids.second, "bin.dat", undefined);
    assert.deepEqual(binary, { binary: true, text: "", truncated: false });

    // 纯改名没有 hunk，内容没变。原路径和新路径一起给，git 才认得出这是改名而不是一次新增加一次删除。
    const renamed = await readDiff(git, repository.root, repository.oids.second, "dir with space/renamed.txt", "dir with space/name.txt");
    assert.deepEqual(renamed, { binary: false, text: "", truncated: false });
    const asNewFile = await readDiff(git, repository.root, repository.oids.second, "dir with space/renamed.txt", undefined);
    assert.equal(asNewFile.text, "@@ -0,0 +1 @@\n+hello\n");
    const merge = await readDiff(git, repository.root, repository.oids.merge, "feature.txt", undefined);
    assert.match(merge.text, /^@@ -0,0 \+1 @@\n\+from feature\n$/u);
  } finally {
    await repository.cleanup();
  }
});

test("IdeaGit reads a commit's diff from the top level of the repository, whichever directory it is asked from", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const repository = await createRepository();
  const git = new IdeaGitProcess();
  try {
    // 打开的是仓库的子目录 src：变更文件还是相对仓库顶层的，仓库根下的和子目录里的都取得到差异。
    const inside = join(repository.root, "src");
    const details = await readDetails(git, inside, repository.oids.second);
    assert.deepEqual(details.changes.map(change => change.path), ["bin.dat", "dir with space/renamed.txt", "keep.txt", "src/old.txt"]);
    assert.deepEqual(await readDiff(git, inside, repository.oids.second, "keep.txt", undefined), { binary: false, text: "@@ -1 +1,2 @@\n one\n+two\n", truncated: false });
    assert.deepEqual(await readDiff(git, inside, repository.oids.second, "dir with space/renamed.txt", "dir with space/name.txt"), { binary: false, text: "", truncated: false });
    assert.equal((await readDiff(git, inside, repository.oids.second, "src/old.txt", undefined)).text, "@@ -1,2 +0,0 @@\n-a\n-b\n");
  } finally {
    await repository.cleanup();
  }
});

test("IdeaGit reads unstaged, staged and untracked working tree diffs", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const repository = await createRepository();
  const git = new IdeaGitProcess();
  const runGit = async (...args: string[]) => (await execFileAsync("git", args, { cwd: repository.root })).stdout;
  try {
    // 已暂存的 looked at index vs HEAD；之后工作区再改，未暂存看工作区 vs index。
    await writeFile(join(repository.root, "staged.txt"), "staged\n");
    await runGit("add", "staged.txt");
    await writeFile(join(repository.root, "staged.txt"), "staged\nworktree\n");
    await writeFile(join(repository.root, "keep.txt"), "one\ntwo\nthree\n");
    await writeFile(join(repository.root, "untracked.txt"), "hello\n");

    assert.deepEqual(await readWorktreeDiff(git, repository.root, "staged", "staged.txt", undefined), {
      binary: false, text: "@@ -0,0 +1 @@\n+staged\n", truncated: false,
    });
    assert.deepEqual(await readWorktreeDiff(git, repository.root, "unstaged", "staged.txt", undefined), {
      binary: false, text: "@@ -1 +1,2 @@\n staged\n+worktree\n", truncated: false,
    });
    assert.deepEqual(await readWorktreeDiff(git, repository.root, "unstaged", "keep.txt", undefined), {
      binary: false, text: "@@ -1,2 +1,3 @@\n one\n two\n+three\n", truncated: false,
    });
    assert.deepEqual(await readWorktreeDiff(git, repository.root, "untracked", "untracked.txt", undefined), {
      binary: false, text: "@@ -0,0 +1 @@\n+hello\n", truncated: false,
    });
    // 从仓库子目录问也一样，路径仍相对仓库顶层。
    const inside = join(repository.root, "src");
    assert.deepEqual(await readWorktreeDiff(git, inside, "unstaged", "keep.txt", undefined), {
      binary: false, text: "@@ -1,2 +1,3 @@\n one\n two\n+three\n", truncated: false,
    });
    assert.deepEqual(await readWorktreeDiff(git, inside, "untracked", "untracked.txt", undefined), {
      binary: false, text: "@@ -0,0 +1 @@\n+hello\n", truncated: false,
    });
    // 未跟踪的二进制文件也认得出是二进制。
    await writeFile(join(repository.root, "untracked.bin"), new Uint8Array([0, 1, 2, 0]));
    assert.deepEqual(await readWorktreeDiff(git, repository.root, "untracked", "untracked.bin", undefined), { binary: true, text: "", truncated: false });
  } finally {
    await repository.cleanup();
  }
});

test("IdeaGit details parsers keep unusual paths and strip the trailing blank lines of a message", () => {
  assert.deepEqual(parseNameStatus(["A", "新建 汉字.txt", "R100", "old name.txt", "new.txt", "M", "a\tb.txt", ""].join("\0")), [
    { path: "新建 汉字.txt", status: "added" },
    { path: "new.txt", oldPath: "old name.txt", status: "renamed" },
    { path: "a\tb.txt", status: "modified" },
  ]);
  assert.deepEqual(parseNumstat(["1\t0\ta.txt", "-\t-\tb.bin", "0\t0\t", "old.txt", "new.txt", ""].join("\0")), [
    { additions: 1, deletions: 0 },
    { additions: undefined, deletions: undefined },
    { additions: 0, deletions: 0 },
  ]);
  assert.deepEqual(parseDetails(["o1", "p1 p2", "2026-12-10T08:00:00+08:00", "Me", "me@example.invalid", "2026-12-10T09:00:00+08:00", "Committer", "committer@example.invalid", "title\n\nbody\n\n\n"].join("\0")), {
    oid: "o1", parents: ["p1", "p2"], message: "title\n\nbody", author: "Me", authorEmail: "me@example.invalid", authoredAt: "2026-12-10T08:00:00+08:00", committer: "Committer", committedAt: "2026-12-10T09:00:00+08:00",
  });
});
