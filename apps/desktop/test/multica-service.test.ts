import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { StudioHostError } from "@omp-studio/studio-host";

import { HostProcessError, HostProcessRunner, type ProcessRunOptions, type ProcessRunResult } from "../src/git-process.js";
import { createDesktopMulticaService } from "../src/multica-service.js";

const ISSUE = {
  id: "issue-1", identifier: "DEMO-1", number: 1, title: "Fixture", status: "todo", priority: "none",
  description: null, project_id: null, assignee_id: null, assignee_type: null, parent_issue_id: null,
  created_at: "2026-12-17T00:00:00+08:00", updated_at: "2026-12-17T00:00:00+08:00",
  start_date: null, due_date: null, labels: [], metadata: {},
};

class FakeRunner {
  readonly calls: ProcessRunOptions[] = [];
  constructor(private readonly commentAddHelp = "") {}
  async run(options: ProcessRunOptions): Promise<ProcessRunResult> {
    this.calls.push(options);
    if (options.args.includes("--help")) return { stdout: this.commentAddHelp, stderr: "", exitCode: 0 };
    const stdout = options.args.includes("get") || options.args.includes("create") ? JSON.stringify(ISSUE)
      : options.args.includes("add") ? JSON.stringify({ id: "comment-1" })
      : "{}";
    return { stdout, stderr: "", exitCode: 0 };
  }
  onProgress(): () => void { return () => {}; }
  cancel(): boolean { return false; }
}

async function setup(options: { commentAddHelp?: string } = {}): Promise<{ root: string; runner: FakeRunner; service: ReturnType<typeof createDesktopMulticaService> }> {
  const root = await mkdtemp(join(tmpdir(), "multica-service-"));
  const runner = new FakeRunner(options.commentAddHelp);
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
    const result = await service.execute({ kind: "issue.comment.add", issueId: "issue-1", body: "hello **world**" }, "req-2" as never);
    const write = runner.calls[0]!;
    assert.equal(write.args.includes("hello **world**"), false);
    assert.ok(write.args.includes("--content-file"));
    assert.equal(body, "hello **world**");
    assert.equal(result.commentId, "comment-1");
    assert.equal(runner.calls.length, 1);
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

test("creating a project sends the trimmed title and nothing else, and returns the created project", async () => {
  const { root, runner, service } = await setup();
  try {
    const result = await service.execute({ kind: "project.create", title: " ops-bill-api " }, "req-5" as never);
    // No remote and no description here: the remote is a separate call that carries the branch hint.
    assert.deepEqual(runner.calls[0]!.args, ["project", "create", "--title", "ops-bill-api", "--output", "json"]);
    assert.equal(result.project?.id, "issue-1");
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("a project without a title is rejected before any process runs", async () => {
  const { root, runner, service } = await setup();
  try {
    await assert.rejects(async () => { await service.execute({ kind: "project.create", title: "  " }, "req-6" as never); }, (error: unknown) => {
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

test("attaching a remote sends the branch hint and the label", async () => {
  const { root, runner, service } = await setup();
  try {
    await service.execute(
      { kind: "project.resource.add", projectId: "mp-1", url: "http://code.example.invalid/a/b.git", defaultBranchHint: "master", label: "主仓" },
      "req-7" as never,
    );
    assert.deepEqual(runner.calls[0]!.args, [
      "project", "resource", "add", "mp-1", "--type", "github_repo", "--url", "http://code.example.invalid/a/b.git",
      "--default-branch-hint", "master", "--label", "主仓",
      "--output", "json",
    ]);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("attaching a local directory resolves the daemon id and sends the absolute path", async () => {
  const { root, runner, service } = await setup();
  try {
    const localPath = join(tmpdir(), "ops-bill-api");
    const original = runner.run.bind(runner);
    runner.run = async options => {
      if (options.args[0] === "daemon") {
        runner.calls.push(options);
        return { stdout: JSON.stringify({ status: "running", daemon_id: "daemon-1" }), stderr: "", exitCode: 0 };
      }
      return original(options);
    };
    await service.execute(
      { kind: "project.resource.add", projectId: "mp-1", type: "local_directory", localPath },
      "req-7b" as never,
    );
    assert.deepEqual(runner.calls[0]!.args, ["daemon", "status", "--output", "json"]);
    assert.deepEqual(runner.calls[1]!.args, [
      "project", "resource", "add", "mp-1", "--type", "local_directory",
      "--local-path", localPath, "--daemon-id", "daemon-1", "--ref-label", "ops-bill-api",
      "--output", "json",
    ]);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("a local directory path must be absolute", async () => {
  const { root, runner, service } = await setup();
  try {
    await assert.rejects(async () => {
      await service.execute(
        { kind: "project.resource.add", projectId: "mp-1", type: "local_directory", localPath: "relative/dir" },
        "req-7c" as never,
      );
    }, (error: unknown) => {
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

test("a resource that is already attached counts as success; other conflicts still fail", async () => {
  const { root, runner, service } = await setup();
  try {
    const original = runner.run.bind(runner);
    let stderr = "Request conflict: this resource is already attached to the project";
    let attached: unknown[] = [];
    runner.run = async options => {
      if (options.args.includes("add")) throw new HostProcessError("exit 1", 1, "", stderr);
      if (options.args.includes("list")) return { stdout: JSON.stringify(attached), stderr: "", exitCode: 0 };
      return original(options);
    };
    const operation = { kind: "project.resource.add" as const, projectId: "mp-1", url: "http://code.example.invalid/a/b.git" };
    const result = await service.execute(operation, "req-8" as never);
    assert.equal(result.operation, "project.resource.add");

    // The installed CLI prints only the generic conflict copy for 409: the resource list decides.
    stderr = "The request conflicts with the current state of the resource.";
    attached = [{ resource_type: "github_repo", resource_ref: { url: "http://code.example.invalid/a/b.git" } }];
    await service.execute(operation, "req-10" as never);

    const local = { kind: "project.resource.add" as const, projectId: "mp-1", type: "local_directory" as const, localPath: join(tmpdir(), "ops-bill-api") };
    const daemon = runner.run.bind(runner);
    runner.run = async options => {
      if (options.args[0] === "daemon") return { stdout: JSON.stringify({ status: "running", daemon_id: "daemon-1" }), stderr: "", exitCode: 0 };
      if (options.args.includes("add")) throw new HostProcessError("exit 1", 1, "", stderr);
      if (options.args.includes("list")) return { stdout: JSON.stringify(attached), stderr: "", exitCode: 0 };
      return daemon(options);
    };
    attached = [{ resource_type: "local_directory", resource_ref: { local_path: join(tmpdir(), "ops-bill-api") } }];
    await service.execute(local, "req-11" as never);

    attached = [];
    await assert.rejects(async () => { await service.execute(operation, "req-9" as never); }, /request conflicts/iu);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("links are saved and read back without a CLI call, then removed", async () => {
  const { root, runner, service } = await setup();
  try {
    assert.deepEqual(await service.links(), { links: [], bindings: [] });

    const saved = await service.setLink({
      kind: "project", workspaceId: "ws-1" as never, multicaWorkspaceId: "mw", projectId: "mp-1", via: "created",
      resources: [{ type: "github_repo", url: "http://code.example.invalid/a/b.git", branchHint: "master" }],
      createdAt: "2026-12-20T00:00:00.000Z", updatedAt: "2026-12-20T00:00:00.000Z",
    });
    assert.equal(saved.links.length, 1);
    // The read after a write is not the cached empty list.
    assert.deepEqual(await service.links(), saved);

    await service.removeLink({ kind: "project", workspaceId: "ws-1" as never });
    assert.deepEqual(await service.links(), { links: [], bindings: [] });
    assert.equal(runner.calls.length, 0);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("subscriber writes pass --user-id and reject an empty target before spawning", async () => {
  const { root, runner, service } = await setup();
  try {
    await service.execute({ kind: "issue.subscriber.add", issueId: "issue-1", userId: "user-1" }, "req-7" as never);
    await service.execute({ kind: "issue.subscriber.remove", issueId: "issue-1", userId: "user-1" }, "req-8" as never);
    const calls = runner.calls.filter(call => call.args.includes("subscriber"));
    assert.deepEqual(calls[0]!.args, ["issue", "subscriber", "add", "issue-1", "--user-id", "user-1", "--output", "json"]);
    assert.deepEqual(calls[1]!.args, ["issue", "subscriber", "remove", "issue-1", "--user-id", "user-1", "--output", "json"]);
    const before = runner.calls.length;
    await assert.rejects(async () => { await service.execute({ kind: "issue.subscriber.add", issueId: "issue-1", userId: " " }, "req-9" as never); }, (error: unknown) => {
      assert.ok(error instanceof StudioHostError);
      assert.equal(error.code, "INVALID_ARGUMENT");
      return true;
    });
    assert.equal(runner.calls.length, before);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("metadata writes use the requested CLI value type and default to string", async () => {
  const { root, runner, service } = await setup();
  try {
    await service.execute({ kind: "issue.metadata.set", issueId: "issue-1", key: "pr_number", value: "128", valueType: "number" }, "req-7" as never);
    await service.execute({ kind: "issue.metadata.set", issueId: "issue-1", key: "executor", value: "omp-studio" }, "req-8" as never);
    const writes = runner.calls.filter(call => call.args.includes("metadata"));
    assert.deepEqual(writes[0]!.args, ["issue", "metadata", "set", "issue-1", "--key", "pr_number", "--value", "128", "--type", "number", "--output", "json"]);
    assert.deepEqual(writes[1]!.args, ["issue", "metadata", "set", "issue-1", "--key", "executor", "--value", "omp-studio", "--type", "string", "--output", "json"]);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("new issue reads map to their CLI commands", async () => {
  const { root, runner, service } = await setup();
  try {
    await service.labels({ workspaceId: "ws" });
    await service.issueLabels({ issueId: "issue-1" });
    await service.subscribers({ issueId: "issue-1" });
    await service.pullRequests({ issueId: "issue-1" });
    await service.runMessages({ issueId: "issue-1", taskId: "task-1", since: 5 });
    const args = runner.calls.map(call => call.args);
    assert.deepEqual(args[0], ["--workspace-id", "ws", "label", "list", "--output", "json"]);
    assert.deepEqual(args[1], ["issue", "label", "list", "issue-1", "--output", "json"]);
    assert.deepEqual(args[2], ["issue", "subscriber", "list", "issue-1", "--output", "json"]);
    assert.deepEqual(args[3], ["issue", "pull-requests", "issue-1", "--output", "json"]);
    assert.deepEqual(args[4], ["issue", "run-messages", "task-1", "--issue", "issue-1", "--since", "5", "--output", "json"]);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("run messages keep each tool call's fields and allow a larger output", async () => {
  const { root, runner, service } = await setup();
  const original = runner.run.bind(runner);
  runner.run = async options => {
    if (options.args.includes("run-messages")) {
      runner.calls.push(options);
      return {
        stdout: JSON.stringify([
          { seq: 1, task_id: "task-1", issue_id: "issue-1", type: "thinking", content: "Let me", created_at: "2026-12-17T00:00:00+08:00", occurred_at: null },
          { seq: 2, task_id: "task-1", issue_id: "issue-1", type: "tool_use", tool: "Bash", call_id: "call-1", input: { command: "git status --short" }, created_at: "2026-12-17T00:00:01+08:00", occurred_at: "2026-12-17T00:00:01+08:00" },
          { seq: 3, task_id: "task-1", issue_id: "issue-1", type: "tool_result", tool: "Bash", call_id: "call-1", output: "clean", output_truncated: true, created_at: "2026-12-17T00:00:02+08:00", occurred_at: null },
        ]),
        stderr: "",
        exitCode: 0,
      };
    }
    return original(options);
  };
  try {
    const page = await service.runMessages({ issueId: "issue-1", taskId: "task-1" });
    const call = runner.calls.find(entry => entry.args.includes("run-messages"))!;
    // A long run's full message list exceeds the 4 MiB default; its own cap leaves room.
    assert.equal(call.outputLimit, 64 * 1024 * 1024);
    assert.equal(page.messages[0]!.tool, undefined);
    assert.deepEqual(page.messages[1], {
      seq: 2, taskId: "task-1", issueId: "issue-1", type: "tool_use", content: "",
      createdAt: "2026-12-17T00:00:01+08:00", occurredAt: "2026-12-17T00:00:01+08:00",
      tool: "Bash", callId: "call-1", input: { command: "git status --short" },
    });
    assert.deepEqual(page.messages[2], {
      seq: 3, taskId: "task-1", issueId: "issue-1", type: "tool_result", content: "",
      createdAt: "2026-12-17T00:00:02+08:00", occurredAt: null,
      tool: "Bash", callId: "call-1", output: "clean", outputTruncated: true,
    });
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

test("comment add forwards --suppress-agent per suppressed agent and status reports the capability", async () => {
  const { root, runner, service } = await setup({ commentAddHelp: "FLAGS\n      --suppress-agent strings   Skip starting these mentioned agents" });
  try {
    const status = await service.status({});
    assert.equal(status.capabilities?.suppressAgentRun, true);
    await service.execute({ kind: "issue.comment.add", issueId: "issue-1", body: "hi", suppressAgentIds: ["a1", "a2"] }, "req-10" as never);
    // The status probe runs `issue comment add --help` first; that call is not the write.
    const write = runner.calls.find(call => call.args.includes("comment") && call.args.includes("add") && !call.args.includes("--help"))!;
    assert.deepEqual(write.args, [
      "issue", "comment", "add", "issue-1", "--content-file", write.args[write.args.indexOf("--content-file") + 1],
      "--suppress-agent", "a1", "--suppress-agent", "a2", "--output", "json",
    ]);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("status reports no suppression capability for a CLI without the flag", async () => {
  const { root, service } = await setup();
  try {
    const status = await service.status({});
    assert.equal(status.capabilities?.suppressAgentRun, false);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("comments read as complete threads when recent is asked for", async () => {
  const { root, runner, service } = await setup();
  try {
    const original = runner.run.bind(runner);
    runner.run = async options => {
      if (options.args.includes("comment") && options.args.includes("list")) {
        runner.calls.push(options);
        return {
          stdout: JSON.stringify([
            { id: "c1", parent_id: null, author_id: "u1", author_type: "member", content: "root", created_at: "2026-12-21T00:00:00Z", reply_count: 1 },
            { id: "c2", parent_id: "c1", author_id: "u2", author_type: "agent", content: "reply", created_at: "2026-12-21T00:01:00Z" },
          ]),
          stderr: "",
          exitCode: 0,
        };
      }
      return original(options);
    };
    const page = await service.comments({ issueId: "issue-1", recent: 100 });
    assert.deepEqual(runner.calls[0]!.args, ["issue", "comment", "list", "issue-1", "--compact", "--recent", "100", "--output", "json"]);
    assert.deepEqual(page.items.map(item => [item.id, item.parentId, item.body]), [["c1", null, "root"], ["c2", "c1", "reply"]]);
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
