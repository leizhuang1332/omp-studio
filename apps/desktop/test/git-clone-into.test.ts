import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import type { ClientError, CommandRequestId, GitOperation, WorkspaceId } from "@omp-studio/client-contract";
import { WorkspaceRegistry } from "@omp-studio/studio-host";

import { createDesktopGitService } from "../src/git-service.js";
import { HostProcessError, HostProcessRunner, type ProcessRunOptions, type ProcessRunResult } from "../src/git-process.js";

const execFileAsync = promisify(execFile);
const request = (value: string) => value as CommandRequestId;
const isInvalidArgument = (error: unknown) => (error as ClientError).code === "INVALID_ARGUMENT";

async function hasGit(): Promise<boolean> {
  try { await execFileAsync("git", ["--version"]); return true; } catch { return false; }
}

/** Records the git argv the service would spawn without running anything. */
class RecordingRunner extends HostProcessRunner {
  readonly calls: ProcessRunOptions[] = [];
  /** What `git branch --show-current` prints; undefined is a detached HEAD (no output). */
  currentBranch: string | undefined;
  /** A branch name that `git check-ref-format` refuses. */
  invalidBranchName: string | undefined;
  /** Whether `git ls-remote` over SSH succeeds; the failing case is a refused connection. */
  sshReachable = true;
  /** Cancels the request while its SSH probe runs, like a user clicking cancel. */
  cancelOnProbe = false;
  override async run(options: ProcessRunOptions): Promise<ProcessRunResult> {
    // 同真实的 runner：已取消的请求不再启动进程。
    if (options.requestId !== undefined) this.assertNotCancelled(options.requestId);
    this.calls.push(options);
    if (options.args[0] === "check-ref-format") {
      if (options.args[2] === this.invalidBranchName) throw new HostProcessError("fatal: not a valid branch name", 128, "", "fatal: not a valid branch name");
      return { stdout: `${options.args[2]}\n`, stderr: "", exitCode: 0 };
    }
    if (options.args[0] === "ls-remote") {
      if (this.cancelOnProbe && options.requestId !== undefined) this.cancel(options.requestId);
      // 同真实的 runner：非零退出码以 HostProcessError 拒绝。
      if (!this.sshReachable) throw new HostProcessError("ssh: connect to host example.invalid port 2222: Connection refused", 128, "", "ssh: connect to host example.invalid port 2222: Connection refused");
      return { stdout: "", stderr: "", exitCode: 0 };
    }
    if (options.args[0] === "branch") return { stdout: this.currentBranch ? `${this.currentBranch}\n` : "", stderr: "", exitCode: 0 };
    return { stdout: "", stderr: "", exitCode: 0 };
  }
}

/** A registered project with one subdirectory, plus a directory picker that counts its calls. */
async function createFixture() {
  const root = await mkdtemp(join(tmpdir(), "omp-git-clone-into-"));
  const project = join(root, "project");
  await mkdir(join(project, "libs"), { recursive: true });
  const registry = new WorkspaceRegistry(join(root, "registry.json"));
  const workspaceId = (await registry.upsertByPath(project)).workspaceId as WorkspaceId;
  const picker = { calls: 0 };
  const pickDirectory = async (): Promise<undefined> => { picker.calls += 1; return undefined; };
  return { root, project, registry, workspaceId, picker, pickDirectory };
}

test("cloneInto lands in the selected project folder without registering a workspace", async () => {
  const { root, project, registry, workspaceId, picker, pickDirectory } = await createFixture();
  const runner = new RecordingRunner();
  const service = createDesktopGitService({ registry, pickDirectory, preferencesPath: join(root, "git-preferences.json"), runner });
  try {
    const result = await service.execute(
      { workspaceId, operation: { kind: "cloneInto", url: "https://github.com/acme/widgets.git", parentPath: "libs" } },
      request("clone-into"),
    );
    assert.equal(result.operation, "cloneInto");
    assert.equal(result.workspaceId, workspaceId);
    assert.equal(result.path, "libs/widgets");
    assert.equal(runner.calls.length, 1);
    assert.equal(runner.calls[0]?.command, "git");
    assert.deepEqual(runner.calls[0]?.args, ["clone", "--progress", "--", "https://github.com/acme/widgets.git", join(project, "libs", "widgets")]);
    assert.equal(runner.calls[0]?.cwd, join(project, "libs"));
    assert.equal(runner.calls[0]?.phase, "cloning");
    assert.equal(runner.calls[0]?.requestId, "clone-into");
    assert.equal(picker.calls, 0);
    assert.deepEqual(registry.list().map((row) => row.workspaceId), [workspaceId]);
    assert.equal(registry.activeWorkspaceId, workspaceId);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("cloneInto defaults to the project root, derives the folder name and sanitises a given one", async () => {
  const { root, project, registry, workspaceId, pickDirectory } = await createFixture();
  const runner = new RecordingRunner();
  const service = createDesktopGitService({ registry, pickDirectory, preferencesPath: join(root, "git-preferences.json"), runner });
  try {
    const derived = await service.execute({ workspaceId, operation: { kind: "cloneInto", url: "git@github.com:acme/tools.git/" } }, request("clone-root"));
    assert.equal(derived.path, "tools");
    assert.equal(runner.calls[0]?.cwd, project);
    assert.deepEqual(runner.calls[0]?.args, ["clone", "--progress", "--", "git@github.com:acme/tools.git/", join(project, "tools")]);

    const named = await service.execute(
      { workspaceId, operation: { kind: "cloneInto", url: "https://example.invalid/acme/tools", parentPath: "libs", directoryName: "My Tools" } },
      request("clone-named"),
    );
    assert.equal(named.path, "libs/My-Tools");
    assert.equal(runner.calls[1]?.args.at(-1), join(project, "libs", "My-Tools"));
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("cloneInto refuses escaping or linked destinations and option-like URLs before running Git", async () => {
  const { root, project, registry, workspaceId, pickDirectory } = await createFixture();
  const runner = new RecordingRunner();
  const service = createDesktopGitService({ registry, pickDirectory, preferencesPath: join(root, "git-preferences.json"), runner });
  const clone = (operation: GitOperation, target: WorkspaceId = workspaceId) => service.execute({ workspaceId: target, operation }, request("refused"));
  const repository = "https://example.invalid/acme/repo";
  try {
    await mkdir(join(root, "outside"));
    await symlink(join(root, "outside"), join(project, "linked"), process.platform === "win32" ? "junction" : "dir");
    await writeFile(join(project, "libs", "README.md"), "not a folder\n", "utf8");

    await assert.rejects(clone({ kind: "cloneInto", url: repository, parentPath: "../outside" }), isInvalidArgument);
    await assert.rejects(clone({ kind: "cloneInto", url: repository, parentPath: "linked" }), isInvalidArgument);
    await assert.rejects(clone({ kind: "cloneInto", url: repository, parentPath: "missing" }), isInvalidArgument);
    await assert.rejects(clone({ kind: "cloneInto", url: repository, parentPath: "libs/README.md" }), isInvalidArgument);
    await assert.rejects(clone({ kind: "cloneInto", url: "--upload-pack=calc", parentPath: "libs" }), isInvalidArgument);
    await assert.rejects(clone({ kind: "cloneInto", url: repository }, "no-such-workspace" as WorkspaceId), isInvalidArgument);

    assert.equal(runner.calls.length, 0);
    assert.deepEqual(registry.list().map((row) => row.workspaceId), [workspaceId]);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("cloneInto checks out From and creates To from it after the clone", async () => {
  const { root, project, registry, workspaceId, picker, pickDirectory } = await createFixture();
  const runner = new RecordingRunner();
  const service = createDesktopGitService({ registry, pickDirectory, preferencesPath: join(root, "git-preferences.json"), runner });
  const url = "https://github.com/acme/widgets.git";
  const target = join(project, "libs", "widgets");
  const commands = () => runner.calls.map((call) => [call.args.join(" "), call.cwd, call.requestId]);
  try {
    runner.currentBranch = "develop";

    const fromOnly = await service.execute(
      { workspaceId, operation: { kind: "cloneInto", url, parentPath: "libs", fromBranch: "develop" } },
      request("clone-from"),
    );
    assert.equal(fromOnly.path, "libs/widgets");
    assert.deepEqual(commands(), [["clone --progress --branch develop -- " + url + " " + target, join(project, "libs"), "clone-from"]]);
    runner.calls.length = 0;

    const fromAndTo = await service.execute(
      { workspaceId, operation: { kind: "cloneInto", url, parentPath: "libs", fromBranch: "develop", toBranch: "feature/x" } },
      request("clone-from-to"),
    );
    assert.equal(fromAndTo.path, "libs/widgets");
    assert.deepEqual(commands(), [
      ["check-ref-format --branch feature/x", join(project, "libs"), "clone-from-to"],
      ["clone --progress --branch develop -- " + url + " " + target, join(project, "libs"), "clone-from-to"],
      ["branch --show-current", target, "clone-from-to"],
      ["switch -c feature/x", target, "clone-from-to"],
    ]);
    runner.calls.length = 0;

    // To 与 From 相同：检出的已经是它，不新建也不切换。
    await service.execute(
      { workspaceId, operation: { kind: "cloneInto", url, parentPath: "libs", fromBranch: "develop", toBranch: "develop" } },
      request("clone-same"),
    );
    assert.deepEqual(commands().map((command) => command[0]), ["check-ref-format --branch develop", "clone --progress --branch develop -- " + url + " " + target, "branch --show-current"]);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("cloneInto refuses an invalid To branch name before running the clone", async () => {
  const { root, registry, workspaceId, picker, pickDirectory } = await createFixture();
  const runner = new RecordingRunner();
  runner.invalidBranchName = "a b";
  const service = createDesktopGitService({ registry, pickDirectory, preferencesPath: join(root, "git-preferences.json"), runner });
  try {
    await assert.rejects(
      service.execute({ workspaceId, operation: { kind: "cloneInto", url: "https://github.com/acme/widgets.git", parentPath: "libs", toBranch: "a b" } }, request("clone-invalid")),
      isInvalidArgument,
    );
    assert.deepEqual(runner.calls.map((call) => call.args[0]), ["check-ref-format"]);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("cloneInto probes SSH for a pool repository and falls back to HTTP", async () => {
  const { root, project, registry, workspaceId, picker, pickDirectory } = await createFixture();
  const runner = new RecordingRunner();
  const service = createDesktopGitService({ registry, pickDirectory, preferencesPath: join(root, "git-preferences.json"), runner });
  const urlSsh = "ssh://git@example.invalid:2222/acme/tools.git";
  const urlHttp = "http://example.invalid/acme/tools.git";
  const repository = { name: "acme-tools", urlSsh, urlHttp };
  const target = join(project, "libs", "acme-tools");
  const commands = () => runner.calls.map((call) => [call.args.join(" "), call.cwd, call.requestId, call.timeoutMs]);
  const argv = () => commands().map((command) => command[0]);
  try {
    const overSsh = await service.execute({ workspaceId, operation: { kind: "cloneInto", repository, parentPath: "libs" } }, request("pool-ssh"));
    assert.equal(overSsh.path, "libs/acme-tools");
    assert.equal(overSsh.via, "ssh");
    assert.deepEqual(commands(), [
      ["ls-remote -- " + urlSsh, join(project, "libs"), "pool-ssh", 10_000],
      ["clone --progress -- " + urlSsh + " " + target, join(project, "libs"), "pool-ssh", 600_000],
    ]);
    runner.calls.length = 0;

    runner.sshReachable = false;
    const overHttp = await service.execute({ workspaceId, operation: { kind: "cloneInto", repository, parentPath: "libs" } }, request("pool-http"));
    assert.equal(overHttp.via, "http");
    assert.deepEqual(argv(), ["ls-remote -- " + urlSsh, "clone --progress -- " + urlHttp + " " + target]);
    runner.calls.length = 0;

    // 同一批里已判定 SSH 不通：带 skipSsh 时不再探测。
    const skipped = await service.execute({ workspaceId, operation: { kind: "cloneInto", repository, parentPath: "libs", skipSsh: true } }, request("pool-skip"));
    assert.equal(skipped.via, "http");
    assert.deepEqual(argv(), ["clone --progress -- " + urlHttp + " " + target]);
    runner.calls.length = 0;

    // 只有 HTTP 的仓库直接克隆；手输地址不探测，也没有 via。
    const httpOnly = await service.execute({ workspaceId, operation: { kind: "cloneInto", repository: { urlHttp: "http://example.invalid/acme/http-only.git" }, parentPath: "libs" } }, request("pool-http-only"));
    assert.equal(httpOnly.path, "libs/http-only");
    assert.equal(httpOnly.via, "http");
    assert.deepEqual(argv(), ["clone --progress -- http://example.invalid/acme/http-only.git " + join(project, "libs", "http-only")]);
    runner.calls.length = 0;
    const typed = await service.execute({ workspaceId, operation: { kind: "cloneInto", url: "https://example.invalid/acme/typed", parentPath: "libs" } }, request("typed"));
    assert.equal(typed.via, undefined);
    assert.deepEqual(argv(), ["clone --progress -- https://example.invalid/acme/typed " + join(project, "libs", "typed")]);
    runner.calls.length = 0;

    // 既没有手输地址，仓库池条目也没有地址：不运行 Git。
    await assert.rejects(
      service.execute({ workspaceId, operation: { kind: "cloneInto", repository: { name: "no-urls" }, parentPath: "libs" } }, request("no-url")),
      isInvalidArgument,
    );
    assert.equal(runner.calls.length, 0);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("a cancel during the SSH probe never starts the clone", async () => {
  const { root, registry, workspaceId, picker, pickDirectory } = await createFixture();
  const runner = new RecordingRunner();
  runner.cancelOnProbe = true;
  const service = createDesktopGitService({ registry, pickDirectory, preferencesPath: join(root, "git-preferences.json"), runner });
  try {
    await assert.rejects(
      service.execute({ workspaceId, operation: { kind: "cloneInto", repository: { urlSsh: "ssh://git@example.invalid:2222/acme/tools.git", urlHttp: "http://example.invalid/acme/tools.git" }, parentPath: "libs" } }, request("pool-cancel")),
      (error: unknown) => (error as ClientError).code === "UNAVAILABLE",
    );
    assert.deepEqual(runner.calls.map((call) => call.args[0]), ["ls-remote"]);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("cloneInto falls back from an unreachable SSH probe, runs a real clone onto the To branch and leaves a taken destination to Git", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const { root, project, registry, workspaceId, picker, pickDirectory } = await createFixture();
  const source = join(root, "source-repo");
  await mkdir(source);
  const git = (...args: string[]) => execFileAsync("git", args, { cwd: source });
  await git("init", "--quiet");
  await git("config", "user.name", "OMP Test");
  await git("config", "user.email", "omp@example.invalid");
  await git("config", "commit.gpgsign", "false");
  await writeFile(join(source, "README.md"), "cloned\n", "utf8");
  await git("add", ".");
  await git("commit", "--quiet", "-m", "initial");
  await git("branch", "develop");
  const service = createDesktopGitService({ registry, pickDirectory, preferencesPath: join(root, "git-preferences.json") });
  // 端口 1 上没有服务：SSH 探测被拒连后回退到第二条地址（这里是本地源仓库）。
  const operation = { kind: "cloneInto", repository: { name: "source-repo", urlSsh: "ssh://git@127.0.0.1:1/none.git", urlHttp: source }, parentPath: "libs", fromBranch: "develop", toBranch: "feature/x" } as const;
  const clone = join(project, "libs", "source-repo");
  const output = async (...args: string[]) => (await execFileAsync("git", args, { cwd: clone })).stdout.trim();
  try {
    const result = await service.execute({ workspaceId, operation }, request("clone-real"));
    assert.equal(result.path, "libs/source-repo");
    assert.equal(result.via, "http");
    assert.equal((await readFile(join(clone, "README.md"), "utf8")).trim(), "cloned");
    assert.equal(await output("branch", "--show-current"), "feature/x");
    assert.equal(await output("rev-parse", "feature/x"), await output("rev-parse", "origin/develop"));
    assert.deepEqual(registry.list().map((row) => row.workspaceId), [workspaceId]);
    assert.equal(registry.activeWorkspaceId, workspaceId);

    // Host errors are plain ClientError objects, not Error instances.
    await assert.rejects(
      service.execute({ workspaceId, operation }, request("clone-again")),
      (error: unknown) => /already exists/u.test((error as ClientError).message),
    );
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
