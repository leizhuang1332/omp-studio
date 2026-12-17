import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { ProcessRunOptions, ProcessRunResult } from "../src/git-process.js";
import { HostProcessRunner } from "../src/git-process.js";
import { createDesktopMulticaService } from "../src/multica-service.js";

const ISSUE = {
  id: "issue-1", identifier: "DEMO-1", number: 1, title: "Fixture", status: "todo", priority: "none",
  description: null, project_id: null, assignee_id: null, assignee_type: null, parent_issue_id: null,
  created_at: "2026-12-17T00:00:00+08:00", updated_at: "2026-12-17T00:00:00+08:00",
  start_date: null, due_date: null, labels: [], metadata: {},
};

function has(args: ReadonlyArray<string>, ...sequence: string[]): boolean {
  for (let start = 0; start <= args.length - sequence.length; start += 1) {
    if (sequence.every((part, offset) => args[start + offset] === part)) return true;
  }
  return false;
}

class CountingRunner {
  readonly calls: ProcessRunOptions[] = [];
  gate: Promise<void> | undefined;
  failNext = false;
  async run(options: ProcessRunOptions): Promise<ProcessRunResult> {
    this.calls.push(options);
    if (this.gate !== undefined) await this.gate;
    if (this.failNext) {
      this.failNext = false;
      const { HostProcessError } = await import("../src/git-process.js");
      throw new HostProcessError("boom", 1, "", "boom");
    }
    const a = options.args;
    let stdout = "{}";
    if (has(a, "issue", "list")) stdout = JSON.stringify({ issues: [], total: 0, has_more: false, limit: 50, offset: 0 });
    else if (has(a, "issue", "comment", "list")) stdout = "[]";
    else if (has(a, "issue", "runs")) stdout = "[]";
    else if (has(a, "issue", "get")) stdout = JSON.stringify(ISSUE);
    else if (has(a, "project", "list") || has(a, "workspace", "list") || has(a, "agent", "list")
      || has(a, "squad", "list") || has(a, "runtime", "list") || has(a, "workspace", "member", "list")) stdout = "[]";
    else if (has(a, "version")) stdout = JSON.stringify({ version: "fixture" });
    else if (has(a, "user", "profile", "get")) stdout = JSON.stringify({ id: "user-1", name: "Fixture user" });
    return { stdout, stderr: "", exitCode: 0 };
  }
  onProgress(): () => void { return () => {}; }
  cancel(): boolean { return false; }
}

function count(runner: CountingRunner, ...sequence: string[]): number {
  return runner.calls.filter(call => has(call.args, ...sequence)).length;
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "multica-cache-"));
  const runner = new CountingRunner();
  let clock = 1_000;
  const service = createDesktopMulticaService({
    stateRoot: root,
    runner: runner as unknown as HostProcessRunner,
    env: {},
    home: root,
    now: () => clock,
  });
  return {
    root, runner, service,
    advance(ms: number) { clock += ms; },
  };
}

test("repeated identical reads reuse the Host cache", async () => {
  const { root, runner, service } = await setup();
  try {
    await service.issues({ workspaceId: "ws", limit: 2 });
    await service.issues({ workspaceId: "ws", limit: 2 });
    assert.equal(count(runner, "issue", "list"), 1);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("concurrent identical reads share one CLI process", async () => {
  const { root, runner, service } = await setup();
  try {
    let release!: () => void;
    runner.gate = new Promise(resolve => { release = resolve; });
    const first = service.issues({ workspaceId: "ws", limit: 2 });
    const second = service.issues({ workspaceId: "ws", limit: 2 });
    await new Promise(resolve => setTimeout(resolve, 10));
    release();
    await Promise.all([first, second]);
    assert.equal(count(runner, "issue", "list"), 1);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("refresh bypasses the cache and updates the entry", async () => {
  const { root, runner, service } = await setup();
  try {
    await service.issues({ workspaceId: "ws" });
    await service.issues({ workspaceId: "ws", refresh: true });
    assert.equal(count(runner, "issue", "list"), 2);
    await service.issues({ workspaceId: "ws" });
    assert.equal(count(runner, "issue", "list"), 2);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("entries expire after their TTL", async () => {
  const { root, runner, service, advance } = await setup();
  try {
    await service.issues({ workspaceId: "ws" });
    advance(20_001);
    await service.issues({ workspaceId: "ws" });
    assert.equal(count(runner, "issue", "list"), 2);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("a successful write invalidates the list and comment caches", async () => {
  const { root, runner, service } = await setup();
  try {
    await service.issues({ workspaceId: "ws" });
    await service.comments({ issueId: "issue-1" });
    await service.execute({ kind: "issue.status", issueId: "issue-1", status: "in_progress" }, "req-1" as never);
    await service.issues({ workspaceId: "ws" });
    assert.equal(count(runner, "issue", "list"), 2);
    await service.comments({ issueId: "issue-1" });
    assert.equal(count(runner, "issue", "comment", "list"), 2);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("failed reads are not cached", async () => {
  const { root, runner, service } = await setup();
  try {
    runner.failNext = true;
    await assert.rejects(async () => { await service.issues({ workspaceId: "ws" }); });
    await service.issues({ workspaceId: "ws" });
    assert.equal(count(runner, "issue", "list"), 2);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("saving settings clears every cached read", async () => {
  const { root, runner, service } = await setup();
  try {
    await service.issues({ workspaceId: "ws" });
    await service.setSettings({ cliPath: "C:/fixture/multica.exe" });
    await service.issues({ workspaceId: "ws" });
    assert.equal(count(runner, "issue", "list"), 2);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("status runs version and profile together and is cached", async () => {
  const { root, runner, service } = await setup();
  try {
    const status = await service.status({});
    assert.equal(status.installed, true);
    assert.equal(status.user?.name, "Fixture user");
    await service.status({});
    assert.equal(count(runner, "version"), 1);
    assert.equal(count(runner, "user", "profile", "get"), 1);
    await service.status({ refresh: true });
    assert.equal(count(runner, "version"), 2);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("a workspace-only settings change keeps other workspaces' list cache", async () => {
  const { root, runner, service } = await setup();
  try {
    await service.status({});
    await service.issues({ workspaceId: "ws" });
    await service.setSettings({ workspaceId: "ws2" });
    await service.issues({ workspaceId: "ws" });
    assert.equal(count(runner, "issue", "list"), 1);
    await service.status({});
    assert.equal(count(runner, "version"), 2);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
