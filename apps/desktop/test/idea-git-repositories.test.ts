import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { IdeaGitProcess } from "../src/idea-git-process.js";
import { discoverRepositories, parseGitModules, unitKey } from "../src/idea-git-repositories.js";
import { readLog } from "../src/idea-git-log.js";

const execFileAsync = promisify(execFile);

async function hasGit(): Promise<boolean> {
  try { await execFileAsync("git", ["--version"]); return true; } catch { return false; }
}

/** 在 `directory` 里建一个仓库并提交一次。 */
async function initRepository(directory: string, message: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  const git = async (...args: string[]) => (await execFileAsync("git", args, { cwd: directory })).stdout.trim();
  await git("init", "-q", "-b", "main");
  await git("config", "user.email", "idea-git@example.invalid");
  await git("config", "user.name", "IdeaGit Test");
  await git("config", "commit.gpgsign", "false");
  await git("commit", "-q", "--allow-empty", "-m", message);
}

/** 工作区根目录是一个仓库，里面套着别的仓库：扫描找得到的、靠 .gitmodules 带出来的、该跳过的、坏的都有。 */
async function createWorkspace(): Promise<{ workspace: string; linked: string; source: string; cleanup(): Promise<void> }> {
  const area = await mkdtemp(join(tmpdir(), "omp-idea-git-repositories-"));
  const workspace = join(area, "ws");
  try {
    await initRepository(workspace, "root");
    await initRepository(join(workspace, "apps", "inner"), "inner");
    await initRepository(join(workspace, "node_modules", "dep"), "ignored");
    // 真 submodule：目录在 vendor 下（扫描跳过），靠 .gitmodules 带出来；它的 .git 是一个文件。
    const source = join(area, "sub-source");
    await initRepository(source, "sub");
    const git = async (...args: string[]) => (await execFileAsync("git", ["-c", "protocol.file.allow=always", ...args], { cwd: workspace })).stdout.trim();
    await git("submodule", "add", "-q", "--name", "sub", source, "vendor/sub");
    // 根目录里登记的链接 worktree，建在工作区外面。
    const linked = join(area, "wt-inner");
    await execFileAsync("git", ["worktree", "add", "-q", "-b", "side", linked], { cwd: join(workspace, "apps", "inner") });
    // 坏候选：有 .git，但 git 认不出它是仓库。
    await mkdir(join(workspace, "broken", ".git"), { recursive: true });
    // 深度正好 12 层的仓库找得到，第 13 层的找不到。
    const deep = Array.from({ length: 12 }, (_, index) => `d${index + 1}`).join("/");
    await initRepository(join(workspace, deep), "deep12");
    await initRepository(join(workspace, deep, "d13"), "deep13");
    return { workspace, linked, source, cleanup: () => rm(area, { recursive: true, force: true }) };
  } catch (error) {
    await rm(area, { recursive: true, force: true });
    throw error;
  }
}

test("IdeaGit discovers nested repositories and submodules, merges worktrees into one unit, and reports what it skipped", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const { workspace, linked, cleanup } = await createWorkspace();
  try {
    const found = await discoverRepositories(new IdeaGitProcess(), workspace);
    // 根目录自己排第一，其余按路径排；node_modules 里的、第 13 层的不找，到了深度上界要说一声。
    assert.deepEqual(found.units.map(unit => unit.path), [".", "apps/inner", "d1/d2/d3/d4/d5/d6/d7/d8/d9/d10/d11/d12", "vendor/sub"]);
    assert.equal(found.truncated, true);
    assert.equal(found.skipped, 1);

    const [root, inner, deep, sub] = found.units;
    assert.equal(root?.label, basename(workspace));
    assert.equal(root?.insideWorkspace, true);
    assert.equal(root?.refs.head.branch, "main");
    // 同一个公共目录的 worktree 合成一个单元（硬性要求 12）：工作区外的链接 worktree 也在里面，提交只出一份。
    assert.equal(inner?.worktrees.length, 2);
    // 两个都能写：一个在工作区里，一个是它登记的、公共目录在工作区里的链接 worktree（adrs/008）。
    assert.deepEqual(inner?.worktrees.map(worktree => [worktree.root, worktree.main, worktree.workspaceRoot, worktree.writable]), [[await realpath(join(workspace, "apps", "inner")), true, false, true], [await realpath(linked), false, false, true]]);
    // 操作目标是主工作树：根目录不是它的 worktree。
    assert.equal(inner?.root, await realpath(join(workspace, "apps", "inner")));
    assert.equal(inner?.insideWorkspace, true);
    assert.equal(deep?.label, "d12");
    // submodule 的 .git 是一个文件，公共目录在根仓库的 .git/modules 下，所以是另一个单元。
    assert.equal(sub?.worktrees.length, 1);
    assert.equal(sub?.worktrees[0]?.main, true);
    assert.equal(sub?.key, unitKey(sub.commonDir));
    assert.notEqual(sub?.key, unitKey(root?.commonDir ?? ""));
    for (const unit of found.units) {
      assert.equal(unit.key, unitKey(unit.commonDir));
    }
  } finally {
    await cleanup();
  }
});

test("IdeaGit keeps one unit when the workspace root is itself a linked worktree, and targets the root", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const area = await mkdtemp(join(tmpdir(), "omp-idea-git-worktree-root-"));
  try {
    const main = join(area, "main");
    await initRepository(main, "main");
    const workspace = join(area, "linked");
    await execFileAsync("git", ["worktree", "add", "-q", "-b", "topic", workspace], { cwd: main });
    const found = await discoverRepositories(new IdeaGitProcess(), workspace);
    // 根目录是它的 worktree，所以操作目标就是根目录；主工作树在工作区外面，也并进同一个单元。
    assert.equal(found.units.length, 1);
    const [unit] = found.units;
    assert.equal(unit?.path, ".");
    assert.equal(unit?.root, await realpath(workspace));
    assert.equal(unit?.worktrees.length, 2);
    assert.deepEqual(unit?.worktrees.map(worktree => worktree.workspaceRoot), [true, false]);
    // 工作区里的那个能写；主工作树在工作区外面，公共目录也在外面，只能读。
    assert.deepEqual(unit?.worktrees.map(worktree => worktree.writable), [true, false]);
    assert.equal(unit?.worktrees.find(worktree => worktree.main)?.root, await realpath(main));
    assert.equal(unit?.refs.head.branch, "topic");
  } finally {
    await rm(area, { recursive: true, force: true });
  }
});

test("IdeaGit keeps the repository when the workspace is a subdirectory of it, reading and writing from the workspace root", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const area = await mkdtemp(join(tmpdir(), "omp-idea-git-repositories-subdir-"));
  try {
    const repository = join(area, "repo");
    await initRepository(repository, "root");
    const workspace = join(repository, "packages", "app");
    await initRepository(join(workspace, "tools"), "tools");
    const found = await discoverRepositories(new IdeaGitProcess(), workspace);
    // 根目录自己没有 .git：git 往上找到外层的仓库，它就是根目录这个单元，操作目标是工作区根目录；子目录里的仓库照常找得到。
    assert.deepEqual(found.units.map(unit => [unit.path, unit.label]), [[".", "app"], ["tools", "tools"]]);
    const [outer, tools] = found.units;
    assert.equal(outer?.root, await realpath(workspace));
    assert.equal(outer?.commonDir, await realpath(join(repository, ".git")));
    assert.deepEqual(outer?.worktrees, [{ root: await realpath(workspace), gitDir: await realpath(join(repository, ".git")), main: true, workspaceRoot: true, writable: true }]);
    assert.equal(outer?.refs.head.branch, "main");
    // 从工作区根目录读得到整个仓库的提交。
    assert.deepEqual((await readLog(new IdeaGitProcess(), outer!.root, 10))?.commits.map(commit => commit.subject), ["root"]);
    assert.deepEqual(tools?.worktrees.map(worktree => worktree.writable), [true]);
  } finally {
    await rm(area, { recursive: true, force: true });
  }
});

test("IdeaGit reports an empty workspace and reads submodule paths out of .gitmodules", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const workspace = await mkdtemp(join(tmpdir(), "omp-idea-git-repositories-empty-"));
  try {
    assert.deepEqual(await discoverRepositories(new IdeaGitProcess(), workspace), { units: [], truncated: false, skipped: 0 });
    // 一节一个 submodule，只认 path；别的节里的 path 不算。引号去掉，值两边的空白去掉。
    assert.deepEqual(parseGitModules('[submodule "a"]\n\tpath = deps/a\n\turl = https://example.invalid/a.git\n[core]\n\tpath = nope\n[submodule "b"]\n  path = "deps/b"\n[submodule "c"]\n'), ["deps/a", "deps/b"]);
    assert.deepEqual(parseGitModules(""), []);
    await writeFile(join(workspace, ".gitmodules"), '[submodule "gone"]\npath = nowhere\n');
    // .gitmodules 里登记的 submodule 还没检出：不算仓库，也不算坏候选。
    assert.deepEqual(await discoverRepositories(new IdeaGitProcess(), workspace), { units: [], truncated: false, skipped: 0 });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
