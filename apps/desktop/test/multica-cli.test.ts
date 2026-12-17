import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { StudioHostError } from "@omp-studio/studio-host";

import { HostProcessError, HostProcessRunner, type ProcessRunOptions, type ProcessRunResult } from "../src/git-process.js";
import { MulticaCli } from "../src/multica-cli.js";

class FakeRunner {
  readonly calls: ProcessRunOptions[] = [];
  constructor(private readonly result: (options: ProcessRunOptions) => Promise<ProcessRunResult>) {}
  async run(options: ProcessRunOptions): Promise<ProcessRunResult> {
    this.calls.push(options);
    return await this.result(options);
  }
  onProgress(): () => void { return () => {}; }
  cancel(): boolean { return false; }
}

async function workspace(): Promise<string> {
  return await mkdtemp(join(tmpdir(), "multica-cli-"));
}

function cli(runner: FakeRunner, workDir: string): MulticaCli {
  return new MulticaCli({ runner: runner as unknown as HostProcessRunner, workDir, env: {}, home: workDir, exists: async () => false });
}

test("the CLI never runs through a shell and always asks for JSON", async () => {
  const dir = await workspace();
  try {
    const runner = new FakeRunner(async () => ({ stdout: "{}", stderr: "", exitCode: 0 }));
    const result = await cli(runner, dir).json<Record<string, never>>(["--workspace-id", "ws", "issue", "list"]);
    assert.deepEqual(result, {});
    assert.equal(runner.calls[0]!.command, "multica");
    assert.equal(runner.calls[0]!.cwd, dir);
    assert.deepEqual(runner.calls[0]!.args, ["--workspace-id", "ws", "issue", "list", "--output", "json"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("content files live in the private work directory and are deleted afterwards", async () => {
  const dir = await workspace();
  try {
    let seen = "";
    let relative = "";
    const runner = new FakeRunner(async (options) => {
      relative = options.args[options.args.indexOf("--content-file") + 1]!;
      seen = await readFile(join(options.cwd!, relative), "utf8");
      return { stdout: "{}", stderr: "", exitCode: 0 };
    });
    const result = await cli(runner, dir).withContentFile("line one\nline two", async name => {
      await runner.run({ command: "multica", args: ["issue", "comment", "add", "i1", "--content-file", name], cwd: dir });
      return name;
    });
    assert.equal(seen, "line one\nline two");
    assert.equal(relative, result);
    assert.equal(relative.includes("/"), false);
    await assert.rejects(readFile(join(dir, relative), "utf8"), { code: "ENOENT" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a missing executable maps to CAPABILITY_UNAVAILABLE", async () => {
  const dir = await workspace();
  try {
    const runner = new FakeRunner(async () => { throw Object.assign(new Error("spawn multica ENOENT"), { code: "ENOENT" }); });
    await assert.rejects(cli(runner, dir).json(["issue", "list"]), (error: unknown) => {
      assert.ok(error instanceof StudioHostError);
      assert.equal(error.code, "CAPABILITY_UNAVAILABLE");
      assert.match(error.message, /install|安装/u);
      return true;
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an authentication failure asks the user to run multica login", async () => {
  const dir = await workspace();
  try {
    const runner = new FakeRunner(async () => { throw new HostProcessError("401 Unauthorized: invalid token", 1, "", "401 Unauthorized: invalid token"); });
    await assert.rejects(cli(runner, dir).json(["issue", "list"]), (error: unknown) => {
      assert.ok(error instanceof StudioHostError);
      assert.equal(error.code, "CAPABILITY_UNAVAILABLE");
      assert.match(error.message, /multica login/u);
      return true;
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a non-zero exit keeps the CLI message but redacts Multica tokens", async () => {
  const dir = await workspace();
  try {
    const runner = new FakeRunner(async () => { throw new HostProcessError("boom", 2, "", "request failed with token mul_abcdef123456"); });
    await assert.rejects(cli(runner, dir).json(["issue", "list"]), (error: unknown) => {
      assert.ok(error instanceof StudioHostError);
      assert.equal(error.code, "INVALID_ARGUMENT");
      assert.equal(error.message.includes("mul_abcdef123456"), false);
      assert.match(error.message, /request failed/u);
      return true;
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("unparseable JSON is an INTERNAL_ERROR with a redacted tail", async () => {
  const dir = await workspace();
  try {
    const runner = new FakeRunner(async () => ({ stdout: "not json mul_secretvalue", stderr: "", exitCode: 0 }));
    await assert.rejects(cli(runner, dir).json(["issue", "list"]), (error: unknown) => {
      assert.ok(error instanceof StudioHostError);
      assert.equal(error.code, "INTERNAL_ERROR");
      assert.equal(error.message.includes("mul_secretvalue"), false);
      return true;
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
