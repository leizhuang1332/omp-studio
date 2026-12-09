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
import { HostProcessRunner, type ProcessRunOptions, type ProcessRunResult } from "../src/git-process.js";

const execFileAsync = promisify(execFile);
const request = (value: string) => value as CommandRequestId;
const isInvalidArgument = (error: unknown) => (error as ClientError).code === "INVALID_ARGUMENT";

async function hasGit(): Promise<boolean> {
  try { await execFileAsync("git", ["--version"]); return true; } catch { return false; }
}

/** Records the git argv the service would spawn without running anything. */
class RecordingRunner extends HostProcessRunner {
  readonly calls: ProcessRunOptions[] = [];
  override async run(options: ProcessRunOptions): Promise<ProcessRunResult> {
    this.calls.push(options);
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
    assert.deepEqual(runner.calls[0]?.args, ["clone", "--", "https://github.com/acme/widgets.git", join(project, "libs", "widgets")]);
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
    assert.deepEqual(runner.calls[0]?.args, ["clone", "--", "git@github.com:acme/tools.git/", join(project, "tools")]);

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

test("cloneInto runs a real clone into the selected folder and leaves a taken destination to Git", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const { root, project, registry, workspaceId, pickDirectory } = await createFixture();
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
  const service = createDesktopGitService({ registry, pickDirectory, preferencesPath: join(root, "git-preferences.json") });
  const operation = { kind: "cloneInto", url: source, parentPath: "libs" } as const;
  try {
    const result = await service.execute({ workspaceId, operation }, request("clone-real"));
    assert.equal(result.path, "libs/source-repo");
    assert.equal((await readFile(join(project, "libs", "source-repo", "README.md"), "utf8")).trim(), "cloned");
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
