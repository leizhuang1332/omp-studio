import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { handleIdeaGitMessage, type IdeaGitSender } from "../src/idea-git-ipc.js";
import type { IdeaGitBlame, IdeaGitCommitDetails, IdeaGitLogPage, IdeaGitRefs } from "../src/idea-git-shared.js";

const execFileAsync = promisify(execFile);

async function hasGit(): Promise<boolean> {
  try { await execFileAsync("git", ["--version"]); return true; } catch { return false; }
}

test("IdeaGit IPC answers through the engine thread and rejects malformed input", async (context) => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const root = await mkdtemp(join(tmpdir(), "omp-idea-git-ipc-"));
  const plain = await mkdtemp(join(tmpdir(), "omp-idea-git-ipc-plain-"));
  const git = async (...args: string[]) => (await execFileAsync("git", args, { cwd: root })).stdout.trim();
  await git("init", "-q", "-b", "main");
  await git("config", "user.email", "idea-git@example.invalid");
  await git("config", "user.name", "IdeaGit Test");
  await git("config", "commit.gpgsign", "false");
  await writeFile(join(root, "a.txt"), "one\n");
  await git("add", "a.txt");
  await git("commit", "-q", "--allow-empty", "-m", "first");
  await git("commit", "-q", "--allow-empty", "-m", "second");
  const sent: [string, unknown][] = [];
  const sender: IdeaGitSender = { isDestroyed: () => false, send: (channel, payload) => { sent.push([channel, payload]); } };
  const call = (request: unknown) => handleIdeaGitMessage(sender, { type: "call", request });
  try {
    const refs = await call({ kind: "refs", requestId: "refs-1", repositoryRoot: root }) as IdeaGitRefs | undefined;
    assert.equal(refs?.head.branch, "main");
    assert.equal(await call({ kind: "refs", requestId: "refs-2", repositoryRoot: plain }), undefined);

    const page = await call({ kind: "log", requestId: "log-1", repositoryRoot: root, count: 1 }) as IdeaGitLogPage | undefined;
    assert.deepEqual(page?.commits.map(commit => commit.subject), ["second"]);
    assert.equal(page?.hasMore, true);
    assert.equal(page?.rows.length, 1);
    const head = await git("rev-parse", "HEAD");
    const details = await call({ kind: "details", requestId: "details-1", repositoryRoot: root, oid: head }) as IdeaGitCommitDetails;
    // 这个提交是 --allow-empty 做出来的，没有变更文件。
    assert.deepEqual(details.changes, []);
    await assert.rejects(call({ kind: "details", requestId: "details-2", repositoryRoot: root, oid: "abc" }), /full commit hash/);
    await assert.rejects(call({ kind: "diff", requestId: "diff-1", repositoryRoot: root, oid: head, path: "" }), /file path/);
    await assert.rejects(call({ kind: "diff", requestId: "diff-2", repositoryRoot: root, oid: head, path: "a.txt", oldPath: "" }), /oldPath must be a file path/);
    const blame = await call({ kind: "blame", requestId: "blame-1", repositoryRoot: root, path: "a.txt" }) as IdeaGitBlame;
    assert.deepEqual(blame.lines.map(line => [line.number, line.text, line.author]), [[1, "one", "IdeaGit Test"]]);
    await assert.rejects(call({ kind: "blame", requestId: "blame-2", repositoryRoot: root, path: "" }), /file path/);
    await assert.rejects(call({ kind: "blame", requestId: "blame-3", repositoryRoot: root, path: "a.txt", oid: "abc" }), /full commit hash/);
    const filtered = await call({ kind: "log", requestId: "log-3", repositoryRoot: root, count: 5, filters: { text: "  second  " } }) as IdeaGitLogPage | undefined;
    assert.deepEqual(filtered?.commits.map(commit => commit.subject), ["second"]);
    await assert.rejects(call({ kind: "log", requestId: "log-4", repositoryRoot: root, count: 1, filters: "second" }), /filters must be an object/);
    await assert.rejects(call({ kind: "log", requestId: "log-5", repositoryRoot: root, count: 1, filters: { text: 5 } }), /filter text must be a string/);
    await assert.rejects(call({ kind: "log", requestId: "log-7", repositoryRoot: root, count: 1, fingerprint: 5 }), /fingerprint must be a string/);

    // 取消一个已经结束的读取是无害的；输入不合法时在到达引擎之前就拒绝。
    await handleIdeaGitMessage(sender, { type: "cancel", requestId: "refs-1" });
    await assert.rejects(call({ kind: "refs", requestId: "", repositoryRoot: root }), /requestId/);
    await assert.rejects(call({ kind: "refs", requestId: "refs-3", repositoryRoot: "relative/path" }), /absolute path/);
    await assert.rejects(call({ kind: "log", requestId: "log-2", repositoryRoot: root, count: 0 }), /count must be an integer/);
    await assert.rejects(call({ kind: "stash", requestId: "refs-4", repositoryRoot: root }), /Unknown IdeaGit request/);
    await assert.rejects(handleIdeaGitMessage(sender, { type: "unknown" }), /Unknown IdeaGit message/);
    // 传入状态目录时，引擎把索引写到它的 idea-git/ 下。索引是第一次用过滤器时才读写的，所以这里带一个关键字。
    const stateRoot = await mkdtemp(join(tmpdir(), "omp-idea-git-ipc-state-"));
    try {
      await handleIdeaGitMessage(sender, { type: "call", request: { kind: "log", requestId: "log-6", repositoryRoot: root, count: 5, filters: { text: "second" } } }, stateRoot);
      // 引擎等索引落盘之后才应答。
      assert.equal((await readdir(join(stateRoot, "idea-git"))).length, 1);
    } finally {
      await rm(stateRoot, { recursive: true, force: true });
    }
    assert.deepEqual(sent, []);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(plain, { recursive: true, force: true });
  }
});
