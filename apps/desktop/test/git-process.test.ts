import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { HostProcessRunner } from "../src/git-process.js";

const execFileAsync = promisify(execFile);

async function hasGit(): Promise<boolean> {
  try { await execFileAsync("git", ["--version"]); return true; } catch { return false; }
}

test("a command that outlives its timeout settles with a timeout error", async () => {
  const runner = new HostProcessRunner();
  const started = Date.now();
  await assert.rejects(
    runner.run({ command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"], timeoutMs: 150 }),
    (error: unknown) => error instanceof Error && error.name === "HostProcessError" && (error as { kind?: unknown }).kind === "timeout",
  );
  assert.ok(Date.now() - started < 2000);
});

test("Windows git clone checks out paths longer than MAX_PATH without user longpath config", async (context) => {
  if (process.platform !== "win32") { context.skip("MAX_PATH checkout failure only applies to Windows"); return; }
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const root = await mkdtemp(join(tmpdir(), "omp-git-longpath-"));
  try {
    const source = join(root, "source");
    await mkdir(source, { recursive: true });
    const git = (...args: string[]) => execFileAsync("git", args, { cwd: source });
    await git("init", "--quiet");
    await git("config", "user.name", "OMP Test");
    await git("config", "user.email", "omp@example.invalid");
    await git("config", "commit.gpgsign", "false");
    const relative = join(
      "rabbitoptimal-client", "src", "main", "java", "com", "yl", "rabbitoptimal",
      "client", "feign", "calculationtask", "fallback", "RabbitOptimalCalculateFeeJobFallback.java",
    );
    await mkdir(dirname(join(source, relative)), { recursive: true });
    await writeFile(join(source, relative), "class RabbitOptimalCalculateFeeJobFallback {}\n", "utf8");
    await git("add", ".");
    await git("commit", "--quiet", "-m", "initial");

    const target = join(root, ...Array<string>(5).fill("deep-directory-name-0123456789"), "clone");
    await mkdir(dirname(target), { recursive: true });
    assert.ok(join(target, relative).length > 260, "fixture path must exceed Windows MAX_PATH");

    // 模拟没有全局 core.longpaths 的用户：只靠 HostProcessRunner 自己注入的 -c。
    const emptyGlobalConfig = join(root, "empty.gitconfig");
    await writeFile(emptyGlobalConfig, "", "utf8");
    const runner = new HostProcessRunner();
    await runner.run({
      command: "git",
      args: ["clone", "--progress", "--", source, target],
      cwd: root,
      timeoutMs: 60_000,
      env: {
        GIT_CONFIG_GLOBAL: emptyGlobalConfig,
        GIT_CONFIG_NOSYSTEM: "1",
        HOME: root,
        USERPROFILE: root,
      },
    });
    assert.equal(await readFile(join(target, relative), "utf8"), "class RabbitOptimalCalculateFeeJobFallback {}\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
