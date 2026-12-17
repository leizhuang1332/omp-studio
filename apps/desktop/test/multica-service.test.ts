import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { StudioHostError } from "@omp-studio/studio-host";

import { HostProcessRunner, type ProcessRunOptions, type ProcessRunResult } from "../src/git-process.js";
import { createDesktopMulticaService } from "../src/multica-service.js";

const ISSUE = {
  id: "issue-1", identifier: "DEMO-1", number: 1, title: "Fixture", status: "todo", priority: "none",
  description: null, project_id: null, assignee_id: null, assignee_type: null, parent_issue_id: null,
  created_at: "2026-12-17T00:00:00+08:00", updated_at: "2026-12-17T00:00:00+08:00",
  start_date: null, due_date: null, labels: [], metadata: {},
};

class FakeRunner {
  readonly calls: ProcessRunOptions[] = [];
  async run(options: ProcessRunOptions): Promise<ProcessRunResult> {
    this.calls.push(options);
    const stdout = options.args.includes("get") || options.args.includes("create") ? JSON.stringify(ISSUE)
      : options.args.includes("add") ? JSON.stringify({ id: "comment-1" })
      : "{}";
    return { stdout, stderr: "", exitCode: 0 };
  }
  onProgress(): () => void { return () => {}; }
  cancel(): boolean { return false; }
}

async function setup(): Promise<{ root: string; runner: FakeRunner; service: ReturnType<typeof createDesktopMulticaService> }> {
  const root = await mkdtemp(join(tmpdir(), "multica-service-"));
  const runner = new FakeRunner();
  const service = createDesktopMulticaService({ stateRoot: root, runner: runner as unknown as HostProcessRunner, env: {}, home: root });
  return { root, runner, service };
}

test("status writes default to --no-start and refresh the issue from the Host", async () => {
  const { root, runner, service } = await setup();
  try {
    const result = await service.execute({ kind: "issue.status", issueId: "issue-1", status: "in_progress" }, "req-1" as never);
    assert.equal(result.issue?.identifier, "DEMO-1");
    const write = runner.calls[0]!;
    assert.deepEqual(write.args, ["issue", "status", "issue-1", "in_progress", "--no-start", "--output", "json"]);
    assert.equal(write.cwd, join(root, "multica", "work"));
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("comment bodies travel through a private file, never argv", async () => {
  const { root, runner, service } = await setup();
  try {
    let body = "";
    const original = runner.run.bind(runner);
    runner.run = async options => {
      const index = options.args.indexOf("--content-file");
      if (index >= 0) body = await readFile(join(options.cwd!, options.args[index + 1]!), "utf8");
      return await original(options);
    };
    await service.execute({ kind: "issue.comment.add", issueId: "issue-1", body: "hello **world**" }, "req-2" as never);
    const write = runner.calls[0]!;
    assert.equal(write.args.includes("hello **world**"), false);
    assert.ok(write.args.includes("--content-file"));
    assert.equal(body, "hello **world**");
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("creating an issue without a body still asks for JSON", async () => {
  const { root, runner, service } = await setup();
  try {
    await service.execute({ kind: "issue.create", title: "New issue" }, "req-3" as never);
    assert.deepEqual(runner.calls[0]!.args, ["issue", "create", "--title", "New issue", "--output", "json"]);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("assigning without an assignee is rejected before any process runs", async () => {
  const { root, runner, service } = await setup();
  try {
    await assert.rejects(async () => { await service.execute({ kind: "issue.assign", issueId: "issue-1" }, "req-4" as never); }, (error: unknown) => {
      assert.ok(error instanceof StudioHostError);
      assert.equal(error.code, "INVALID_ARGUMENT");
      return true;
    });
    assert.equal(runner.calls.length, 0);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("assign starts an agent run only when noStart is explicitly false", async () => {
  const { root, runner, service } = await setup();
  try {
    await service.execute({ kind: "issue.assign", issueId: "issue-1", assigneeId: "agent-1", noStart: false }, "req-5" as never);
    await service.execute({ kind: "issue.assign", issueId: "issue-1", assigneeId: "agent-1" }, "req-6" as never);
    const assigns = runner.calls.filter(call => call.args.includes("assign"));
    assert.equal(assigns.length, 2);
    assert.equal(assigns[0]!.args.includes("--no-start"), false);
    assert.ok(assigns[0]!.args.includes("--to-id"));
    assert.ok(assigns[1]!.args.includes("--no-start"));
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
