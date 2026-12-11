import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { IdeaGitLogCache } from "../src/idea-git-log.js";
import { IdeaGitMergedGraphs, readLogView, unitPathOf, type LogViewRequest } from "../src/idea-git-log-view.js";
import { IdeaGitProcess } from "../src/idea-git-process.js";
import { discoverRepositories } from "../src/idea-git-repositories.js";
import type { IdeaGitLogResult, IdeaGitRepositoryUnit, IdeaGitUnitRef } from "../src/idea-git-shared.js";

const execFileAsync = promisify(execFile);

async function hasGit(): Promise<boolean> {
  try { await execFileAsync("git", ["--version"]); return true; } catch { return false; }
}

/** 在 `directory` 里建一个仓库。每一项是提交说明、作者时间、这次提交写下的文件；时间定死了，合并时间线的先后才稳定。 */
async function initRepository(directory: string, commits: readonly (readonly [message: string, date: string, file?: string])[] = []): Promise<void> {
  await mkdir(directory, { recursive: true });
  const git = async (...args: string[]) => (await execFileAsync("git", args, { cwd: directory })).stdout.trim();
  await git("init", "-q", "-b", "main");
  await git("config", "user.email", "idea-git@example.invalid");
  await git("config", "user.name", "IdeaGit Test");
  await git("config", "commit.gpgsign", "false");
  for (const [message, date, file] of commits) {
    if (file !== undefined) {
      await writeFile(join(directory, file), `${message}\n`);
      await git("add", file);
    }
    await execFileAsync("git", ["commit", "-q", ...(file === undefined ? ["--allow-empty"] : []), "-m", message], { cwd: directory, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  }
}

interface Workspace {
  readonly workspace: string;
  readonly inner: string;
  git(directory: string, ...args: string[]): Promise<string>;
  /** 重新发现一遍，拿最新的单元。 */
  units(): Promise<readonly IdeaGitRepositoryUnit[]>;
  /** 一个日志请求：这些单元一起，一个从头取 100 行的窗口。 */
  request(units: readonly IdeaGitRepositoryUnit[], partial?: Partial<LogViewRequest>): LogViewRequest;
  cleanup(): Promise<void>;
}

/** 根仓库（r0、r1），apps/inner 里另一个仓库（i0、i1）。 */
async function createWorkspace(): Promise<Workspace> {
  const area = await mkdtemp(join(tmpdir(), "omp-idea-git-view-"));
  try {
    const workspace = await realpath(area);
    await initRepository(workspace, [["r0", "2026-01-01T00:00:00Z"], ["r1", "2026-01-01T04:00:00Z"]]);
    const inner = join(workspace, "apps", "inner");
    await initRepository(inner, [["i0", "2026-01-01T01:00:00Z", "a.txt"], ["i1", "2026-01-01T05:00:00Z", "b.txt"]]);
    const git = async (directory: string, ...args: string[]) => (await execFileAsync("git", args, { cwd: directory })).stdout.trim();
    return {
      workspace,
      inner,
      git,
      units: async () => (await discoverRepositories(new IdeaGitProcess(), workspace)).units,
      request: (units, partial = {}) => ({
        view: "merged",
        workspaceRoot: workspace,
        units: units.map((unit): IdeaGitUnitRef => ({ key: unit.key, root: unit.root, commonDir: unit.commonDir })),
        fingerprints: Object.fromEntries(units.map(unit => [unit.key, unit.refs.fingerprint])),
        windows: [{ unit: undefined, offset: 0, count: 100 }],
        ...partial,
      }),
      cleanup: () => rm(area, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(area, { recursive: true, force: true });
    throw error;
  }
}

const shape = (result: IdeaGitLogResult): unknown => result.sections.map(section => [section.unit, section.page.offset, section.page.hasMore, section.page.commits.map(commit => [commit.repository, commit.subject])]);

test("IdeaGit merges the units into one timeline and marks which repository each commit belongs to", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const area = await createWorkspace();
    try {
    const units = await area.units();
    assert.equal(units.length, 2);
    const merged = await readLogView(new IdeaGitProcess(), area.request(units));
    // 两边各是一条两个提交的线，按时间块交错：新的那块在上。每个提交标着它属于请求里的第几个单元。
    assert.deepEqual(shape(merged), [[undefined, 0, false, [[1, "i1"], [1, "i0"], [0, "r1"], [0, "r0"]]]]);
    assert.deepEqual(merged.repositories.map(repository => repository.key), [units[0]?.key, units[1]?.key]);
    assert.deepEqual(merged.stale, []);
    // 两组提交互不相连：都画在第 0 条泳道上，没有横穿的线，只有各自上下相接的弧。
    const rows = merged.sections[0]?.page.rows ?? [];
    assert.deepEqual(rows.map(row => [row.lane, row.above.length, row.through.length, row.below.length]), [[0, 0, 0, 1], [0, 1, 0, 0], [0, 0, 0, 1], [0, 1, 0, 0]]);
    // 两个单元的分支都叫 main：颜色跟着引用名字走，是同一个颜色。
    assert.ok(rows.every(row => row.color === rows[0]?.color));
    assert.deepEqual(merged.sections[0]?.page.commits.map(commit => commit.decorations), ["HEAD -> main", "", "HEAD -> main", ""]);

    // 分段视图：每个单元自成一段，窗口按单元给，顺序照请求里的。提交属于第几个仓库，说的是请求里单元的顺序，不是窗口的顺序。
    const sections = await readLogView(new IdeaGitProcess(), area.request(units, {
      view: "sections",
      windows: [{ unit: units[1]?.key, offset: 0, count: 1 }, { unit: units[0]?.key, offset: 0, count: 10 }],
    }));
    assert.deepEqual(shape(sections), [[units[1]?.key, 0, true, [[1, "i1"]]], [units[0]?.key, 0, false, [[0, "r1"], [0, "r0"]]]]);
    // 仓库列表是请求里的名单：这一回只要了 inner 的行，根仓库也在名单里占着位置。
    assert.deepEqual(sections.repositories.map(repository => repository.key), [units[0]?.key, units[1]?.key]);
  } finally {
    await area.cleanup();
  }
});

test("IdeaGit pages a merged timeline without touching git again, and reuses its units when the filters change", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const area = await createWorkspace();
  const real = new IdeaGitProcess();
  let calls: string[] = [];
  const git: IdeaGitProcess["git"] = (subcommand, cwd, options = {}) => {
    calls.push(subcommand);
    return real.git(subcommand, cwd, options);
  };
  // 只有 git() 的替身，对不上完整的 IdeaGitProcess，断言一次。
  const counted = { git } as unknown as IdeaGitProcess;
  const options = { cache: new IdeaGitLogCache(), merged: new IdeaGitMergedGraphs() };
    try {
    const units = await area.units();
    const all = await readLogView(counted, area.request(units), options);
    // 翻下一页：合并时间线的键没变，不读单元、不重排，只补读窗口里缺的提交说明（这里都读过）。
    calls = [];
    const page = await readLogView(counted, area.request(units, { windows: [{ unit: undefined, offset: 2, count: 1 }] }), options);
    assert.deepEqual(calls, []);
    assert.deepEqual(shape(page), [[undefined, 2, true, [[0, "r1"]]]]);
    assert.deepEqual(page.sections[0]?.page.rows, all.sections[0]?.page.rows.slice(2, 3));
    assert.deepEqual(page.repositories, all.repositories);
    // 换了过滤器要重排，但单元的指纹没变，历史接着用：没有再读分支和提交号。
    calls = [];
    const filtered = await readLogView(counted, area.request(units, { filters: { text: "r" } }), options);
    assert.equal(calls.some(call => call !== "log"), false);
    assert.deepEqual(shape(filtered), [[undefined, 0, false, [[0, "r1"], [0, "r0"]]]]);
  } finally {
    await area.cleanup();
  }
});

test("IdeaGit lists a unit as stale when its fingerprint moved and leaves it out of the timeline", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const area = await createWorkspace();
    try {
    const units = await area.units();
    const [root, inner] = units;
    assert.ok(root && inner);
    // 调用方手里的指纹是旧的：读出来对不上，这个单元不进时间线，列在 stale 里等调用方重读引用再来。
    const moved = await readLogView(new IdeaGitProcess(), area.request(units, { fingerprints: { [root.key]: root.refs.fingerprint, [inner.key]: "stale" } }));
    assert.deepEqual(moved.stale, [inner.key]);
    assert.deepEqual(shape(moved), [[undefined, 0, false, [[0, "r1"], [0, "r0"]]]]);
    // 仓库列表还是请求里的名单：没读出来的 inner 占着它的位置，根仓库还是第 0 个。
    assert.deepEqual(moved.repositories.map(repository => repository.key), [root.key, inner.key]);
    assert.equal(moved.repositories[1]?.path, inner.root);
    // 分段视图里要了名单里没有的单元：那一段没有，同样列在 stale 里。
    const unknown = "f".repeat(64);
    const sections = await readLogView(new IdeaGitProcess(), area.request(units, { view: "sections", windows: [{ unit: root.key, offset: 0, count: 10 }, { unit: unknown, offset: 0, count: 10 }] }));
    assert.deepEqual(shape(sections), [[root.key, 0, false, [[0, "r1"], [0, "r0"]]]]);
    assert.deepEqual(sections.stale, [unknown]);
  } finally {
    await area.cleanup();
  }
});

test("IdeaGit evaluates the branch filter by name inside each unit", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const area = await createWorkspace();
    try {
    await area.git(area.inner, "checkout", "-q", "-b", "feature");
    await execFileAsync("git", ["commit", "-q", "--allow-empty", "-m", "f1"], { cwd: area.inner, env: { ...process.env, GIT_AUTHOR_DATE: "2026-01-02T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-02T00:00:00Z" } });
    const units = await area.units();
    // 根仓库没有叫 feature 的分支，一段都不出（硬性要求 14）；inner 里从 feature 走得到的提交都留下。
    const branched = await readLogView(new IdeaGitProcess(), area.request(units, { filters: { branch: "feature" } }));
    assert.deepEqual(shape(branched), [[undefined, 0, false, [[1, "f1"], [1, "i1"], [1, "i0"]]]]);
    // 标签也按名字算。
    await area.git(area.workspace, "tag", "v1");
    const tagged = await readLogView(new IdeaGitProcess(), area.request(await area.units(), { filters: { branch: "v1" } }));
    assert.deepEqual(shape(tagged), [[undefined, 0, false, [[0, "r1"], [0, "r0"]]]]);
  } finally {
    await area.cleanup();
  }
});

test("IdeaGit maps a workspace-relative path filter onto every unit that contains the path", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const area = await createWorkspace();
    try {
    // 最里层的单元按它自己的相对路径查，上层的按原来的路径查；路径不落在某个单元里，那个单元就不查。
    assert.equal(unitPathOf("apps/inner/x.txt", "."), "apps/inner/x.txt");
    assert.equal(unitPathOf("apps/inner/x.txt", "apps/inner"), "x.txt");
    assert.equal(unitPathOf("./apps/inner/", "apps/inner"), ".");
    assert.equal(unitPathOf("apps", "apps/inner"), ".");
    assert.equal(unitPathOf("other/x.txt", "apps/inner"), undefined);
    assert.equal(unitPathOf("  ", "."), undefined);
    await writeFile(join(area.inner, "x.txt"), "x\n");
    await area.git(area.inner, "add", "x.txt");
    await area.git(area.inner, "commit", "-q", "-m", "add x");
    const units = await area.units();
    const byFile = await readLogView(new IdeaGitProcess(), area.request(units, { filters: { path: "apps/inner/x.txt" } }));
    assert.deepEqual(shape(byFile), [[undefined, 0, false, [[1, "add x"]]]]);
    // 过滤的路径是单元的上层目录：单元里的提交都算。
    const byDirectory = await readLogView(new IdeaGitProcess(), area.request(units, { filters: { path: "apps/inner" } }));
    assert.deepEqual(byDirectory.sections[0]?.page.commits.map(commit => [commit.repository, commit.subject]), [[1, "add x"], [1, "i1"], [1, "i0"]]);
  } finally {
    await area.cleanup();
  }
});

test("IdeaGit maps a workspace-relative path filter onto each section too", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const area = await createWorkspace();
  try {
    await writeFile(join(area.inner, "x.txt"), "x\n");
    await area.git(area.inner, "add", "x.txt");
    await area.git(area.inner, "commit", "-q", "-m", "add x");
    const units = await area.units();
    const [root, inner] = units;
    assert.ok(root && inner);
    const filtered = await readLogView(new IdeaGitProcess(), area.request(units, {
      view: "sections",
      filters: { path: "apps/inner/x.txt" },
      windows: [{ unit: root.key, offset: 0, count: 10 }, { unit: inner.key, offset: 0, count: 10 }],
    }));
    // 路径落在 inner 里：inner 这一段只剩改过它的提交。根仓库里没有这个路径，一段都不出，这一段照常有。
    assert.deepEqual(shape(filtered), [[root.key, 0, false, []], [inner.key, 0, false, [[1, "add x"]]]]);
  } finally {
    await area.cleanup();
  }
});

test("IdeaGit keeps a commit apart when two units both contain it", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const area = await createWorkspace();
    try {
    // 克隆出来一份放在工作区里：两个单元的提交号一模一样，合并时间线上各出各的，不连到一起。
    await execFileAsync("git", ["clone", "-q", area.inner, join(area.workspace, "apps", "copy")]);
    const units = await area.units();
    assert.equal(units.length, 3);
    const result = await readLogView(new IdeaGitProcess(), area.request(units));
    const commits = result.sections[0]?.page.commits ?? [];
    const counts: Record<number, number> = {};
    for (const commit of commits) counts[commit.repository] = (counts[commit.repository] ?? 0) + 1;
    assert.deepEqual(counts, { 0: 2, 1: 2, 2: 2 });
    const oids = (repository: number): string[] => commits.filter(commit => commit.repository === repository).map(commit => commit.oid).sort();
    assert.deepEqual(oids(1), oids(2));
    // 6 行都在第 0 条泳道上，没有横穿的线；每个单元的两个提交上下相接。
    const rows = result.sections[0]?.page.rows ?? [];
    assert.equal(rows.length, 6);
    assert.ok(rows.every(row => row.lane === 0 && row.through.length === 0));
    assert.equal(rows.reduce((sum, row) => sum + row.below.length, 0), 3);
    assert.equal(rows.reduce((sum, row) => sum + row.above.length, 0), 3);
  } finally {
    await area.cleanup();
  }
});

test("IdeaGit shows an empty section for a repository without commits", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const area = await createWorkspace();
    try {
    await initRepository(join(area.workspace, "apps", "empty"));
    const units = await area.units();
    assert.deepEqual(units.map(unit => unit.path), [".", "apps/empty", "apps/inner"]);
    const empty = units[1];
    assert.ok(empty);
    const sections = await readLogView(new IdeaGitProcess(), area.request(units, { view: "sections", windows: [{ unit: empty.key, offset: 0, count: 10 }] }));
    assert.deepEqual(shape(sections), [[empty.key, 0, false, []]]);
    assert.deepEqual(shape(await readLogView(new IdeaGitProcess(), area.request(units))), [[undefined, 0, false, [[2, "i1"], [2, "i0"], [0, "r1"], [0, "r0"]]]]);
  } finally {
    await area.cleanup();
  }
});
