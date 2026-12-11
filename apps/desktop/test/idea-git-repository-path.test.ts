import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import type { ClientError, CommandRequestId, GitOperation, WorkspaceId } from "@omp-studio/client-contract";
import { WorkspaceRegistry } from "@omp-studio/studio-host";

import { createDesktopGitService, type DesktopGitService } from "../src/git-service.js";
import { HostProcessRunner, type ProcessRunOptions, type ProcessRunResult } from "../src/git-process.js";

const execFileAsync = promisify(execFile);

async function hasGit(): Promise<boolean> {
  try { await execFileAsync("git", ["--version"]); return true; } catch { return false; }
}

/** 在 `directory` 里建一个仓库，提交一个文件。 */
async function initRepository(directory: string, file: string, content: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  const git = (...args: string[]) => execFileAsync("git", args, { cwd: directory });
  await git("init", "--quiet");
  const settings: readonly (readonly [string, string])[] = [["user.name", "OMP Test"], ["user.email", "omp@example.invalid"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"]];
  for (const [key, value] of settings) await git("config", key, value);
  await writeFile(join(directory, file), content, "utf8");
  await git("add", ".");
  await git("commit", "--quiet", "-m", "seed");
}

const at = (directory: string) => (...args: string[]) => execFileAsync("git", args, { cwd: directory });
const invalid = (error: unknown): boolean => (error as ClientError).code === "INVALID_ARGUMENT";
const conflict = (error: unknown): boolean => (error as ClientError).code === "STATE_VERSION_CONFLICT";

/** 记下每次起进程的工作目录和参数：用来确认别的仓库没有挤掉根目录仓库的身份缓存。 */
class CountingRunner extends HostProcessRunner {
  readonly calls: ProcessRunOptions[] = [];
  override async run(options: ProcessRunOptions): Promise<ProcessRunResult> {
    this.calls.push(options);
    return super.run(options);
  }
}

interface Fixture {
  readonly root: string;
  readonly project: string;
  readonly workspaceId: WorkspaceId;
  readonly service: DesktopGitService;
  /** 在指定的仓库目录里做一项写操作。 */
  readonly run: (repositoryPath: string, operation: GitOperation) => Promise<unknown>;
  readonly cleanup: () => Promise<void>;
}

/** 工作区 `project`，里面有嵌套仓库 `project/nested` 和一个普通目录 `project/plain`。 */
async function createFixture(prefix: string, runner?: HostProcessRunner): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  const project = join(root, "project");
  try {
    await initRepository(join(project, "nested"), "nested.txt", "one\n");
    await mkdir(join(project, "plain"), { recursive: true });
    const registry = new WorkspaceRegistry(join(root, "registry.json"));
    const workspaceId = (await registry.upsertByPath(project)).workspaceId as WorkspaceId;
    const service = createDesktopGitService({ registry, pickDirectory: async () => undefined, preferencesPath: join(root, "preferences.json"), ...(runner === undefined ? {} : { runner }) });
    let sequence = 0;
    return {
      root,
      project,
      workspaceId,
      service,
      run: (repositoryPath, operation) => service.execute({ workspaceId, repositoryPath, operation }, `repository-path-${++sequence}` as CommandRequestId),
      // 服务的磁盘监视器在 Windows 上占着目录句柄：先放开它，再删目录；放开是异步的，删不掉就稍后再试。
      cleanup: async () => { service.dispose(); await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); },
    };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

test("repositoryPath reads and writes a nested repository without touching the workspace-root path", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const fixture = await createFixture("omp-idea-git-repo-path-");
  const { service, workspaceId, project, run } = fixture;
  const nested = join(project, "nested");
  const read = (repositoryPath: string) => service.repository({ workspaceId, repositoryPath });
  try {
    // 工作区根目录自己不是仓库：不带 repositoryPath 的读照旧说「不是仓库」。
    assert.equal((await service.repository({ workspaceId })).isRepository, false);
    // 读嵌套仓库：变更的路径相对它自己的顶层。
    const before = await read(nested);
    assert.equal(before.isRepository, true);
    assert.equal(before.changes.length, 0);
    assert.equal(before.branch, (await at(nested)("branch", "--show-current")).stdout.trim());

    // 写操作落在嵌套仓库里：暂存、提交、建分支。
    await writeFile(join(nested, "nested.txt"), "two\n", "utf8");
    await run(nested, { kind: "stage", paths: ["nested.txt"] });
    const staged = await read(nested);
    assert.deepEqual(staged.changes.map(change => [change.path, change.index]), [["nested.txt", "modified"]]);
    await run(nested, { kind: "commit", message: "second" });
    assert.equal((await read(nested)).changes.length, 0);
    await run(nested, { kind: "branch.create", name: "feat", checkout: true });
    assert.equal((await read(nested)).branch, "feat");
    const log = (await at(nested)("log", "--oneline")).stdout.trim().split("\n");
    assert.equal(log.length, 2);
    assert.match(log[0] ?? "", /second/u);
    // 工作区根目录还是不是仓库：操作没有落到它上面。
    assert.equal((await service.repository({ workspaceId })).isRepository, false);
  } finally {
    await fixture.cleanup();
  }
});

test("destructive operations with repositoryPath review the target repository's own revision", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const fixture = await createFixture("omp-idea-git-repo-path-revision-");
  const { service, workspaceId, project, run } = fixture;
  const nested = join(project, "nested");
  const read = (repositoryPath: string) => service.repository({ workspaceId, repositoryPath });
  try {
    // 看过的状态之后文件又变了（长度不同，stat 一定不同）：旧版本号被拒绝，和根目录仓库的规则一样。
    await writeFile(join(nested, "nested.txt"), "three\n", "utf8");
    const reviewed = await read(nested);
    assert.ok(reviewed.revision);
    await writeFile(join(nested, "nested.txt"), "four\n", "utf8");
    await assert.rejects(run(nested, { kind: "discard", paths: ["nested.txt"], expectedRevision: reviewed.revision! }), conflict);
    const fresh = await read(nested);
    assert.notEqual(fresh.revision, reviewed.revision);
    await run(nested, { kind: "discard", paths: ["nested.txt"], expectedRevision: fresh.revision! });
    assert.equal((await read(nested)).changes.length, 0);

    // 重置核对的也是嵌套仓库自己的版本号。
    await writeFile(join(nested, "nested.txt"), "five\n", "utf8");
    const head = (await at(nested)("rev-parse", "HEAD")).stdout;
    await run(nested, { kind: "stage", paths: ["nested.txt"] });
    await run(nested, { kind: "commit", message: "third" });
    await run(nested, { kind: "reset", mode: "hard", ref: "HEAD~1", expectedRevision: (await read(nested)).revision! });
    assert.equal((await at(nested)("rev-parse", "HEAD")).stdout, head);
    assert.equal((await at(nested)("status", "--porcelain")).stdout, "");
  } finally {
    await fixture.cleanup();
  }
});

test("repositoryPath accepts a linked worktree outside the workspace and rejects everything else", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const fixture = await createFixture("omp-idea-git-repo-path-scope-");
  const { service, workspaceId, project, root, run } = fixture;
  const nested = join(project, "nested");
  const outside = join(root, "outside");
  const linked = join(root, "linked-wt");
  const read = (repositoryPath: string) => service.repository({ workspaceId, repositoryPath });
  try {
    await initRepository(outside, "outside.txt", "outside\n");
    // 链接 worktree 建在工作区旁边，它的公共目录是工作区里的 nested/.git。
    await at(nested)("worktree", "add", "--quiet", "-b", "linked", linked);
    assert.equal((await read(linked)).branch, "linked");
    await run(linked, { kind: "branch.create", name: "from-linked" });
    assert.ok((await at(nested)("branch", "--list", "from-linked")).stdout.includes("from-linked"));

    // 根目录外的陌生仓库（它的公共目录也在工作区外）、相对路径、借 .. 逃出去、工作区里不是仓库的目录、不存在的目录：一律拒绝，
    // 而且拒绝在动仓库之前。
    const outsideHead = (await at(outside)("rev-parse", "HEAD")).stdout;
    for (const path of [outside, "nested", resolve(project, "..", "outside"), join(project, "plain"), join(project, "missing")]) {
      await assert.rejects(run(path, { kind: "branch.create", name: "must-not-exist" }), invalid);
      await assert.rejects(read(path), invalid);
    }
    assert.equal((await at(outside)("rev-parse", "HEAD")).stdout, outsideHead);
    assert.equal((await at(outside)("branch", "--list", "must-not-exist")).stdout, "");
    // 根目录外那个仓库自己的链接 worktree 也不行：它的公共目录在工作区外。
    await at(outside)("worktree", "add", "--quiet", "-b", "outsider", join(root, "outside-wt"));
    await assert.rejects(read(join(root, "outside-wt")), invalid);
    // 路径里带 .. 但仍在工作区里：规范化之后照样认。
    assert.equal((await read(resolve(nested, "..", "nested"))).isRepository, true);
  } finally {
    await fixture.cleanup();
  }
});

test("reading other repositories leaves the workspace-root repository's cached identity in place", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const runner = new CountingRunner();
  const fixture = await createFixture("omp-idea-git-repo-path-cache-", runner);
  const { service, workspaceId, project } = fixture;
  const nested = join(project, "nested");
  try {
    await initRepository(project, "root.txt", "one\n");
    // 根目录仓库的身份只在第一次读时解析：三条 rev-parse，工作目录是工作区根目录。
    const identityReads = () => runner.calls.filter(call => call.cwd === project && call.args[0] === "rev-parse" && call.args.includes("--show-toplevel")).length;
    assert.equal((await service.repository({ workspaceId })).isRepository, true);
    const first = identityReads();
    assert.ok(first > 0);
    for (let round = 0; round < 3; round += 1) assert.equal((await service.repository({ workspaceId, repositoryPath: nested })).isRepository, true);
    // 嵌套仓库读了几次之后，根目录仓库的身份还在缓存里：再读它不用重新解析。
    assert.equal((await service.repository({ workspaceId })).isRepository, true);
    assert.equal(identityReads(), first);
  } finally {
    await fixture.cleanup();
  }
});

test("repositoryPath of the workspace root reads and writes the enclosing repository when the workspace is a subdirectory of it", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const root = await mkdtemp(join(tmpdir(), "omp-idea-git-subdir-workspace-"));
  try {
    const repository = join(root, "repo");
    await initRepository(repository, "README.md", "repo\n");
    const project = join(repository, "packages", "app");
    await mkdir(project, { recursive: true });
    await writeFile(join(project, "app.txt"), "one\n", "utf8");
    const registry = new WorkspaceRegistry(join(root, "registry.json"));
    const workspaceId = (await registry.upsertByPath(project)).workspaceId as WorkspaceId;
    const service = createDesktopGitService({ registry, pickDirectory: async () => undefined, preferencesPath: join(root, "preferences.json") });
    const read = () => service.repository({ workspaceId, repositoryPath: project });
    const run = (operation: GitOperation) => service.execute({ workspaceId, repositoryPath: project, operation }, "subdir-workspace-1" as CommandRequestId);
    try {
      // 点名的就是工作区根目录，它是仓库的子目录：变更的路径相对仓库顶层，读模型带 workspacePrefix。
      const before = await read();
      assert.equal(before.isRepository, true);
      assert.equal(before.workspacePrefix, "packages/app");
      assert.deepEqual(before.changes.map(change => [change.path, change.index, change.worktree]), [["packages/app/app.txt", "unmodified", "untracked"]]);
      await run({ kind: "stage", paths: ["packages/app/app.txt"] });
      assert.deepEqual((await read()).changes.map(change => [change.path, change.index, change.worktree]), [["packages/app/app.txt", "added", "unmodified"]]);
    } finally {
      // 服务的磁盘监视器在 Windows 上占着目录句柄：先放开它，再删目录。
      service.dispose();
      await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
});
