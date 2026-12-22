import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { MulticaIssueBinding, MulticaProjectLink } from "@omp-studio/client-contract";

import { MulticaLinksStore } from "../src/multica-links-store.js";

const link = (overrides: Partial<MulticaProjectLink> = {}): MulticaProjectLink => ({
  workspaceId: "ws-1" as never,
  multicaWorkspaceId: "mw",
  projectId: "mp-1",
  via: "existing",
  resources: [{ type: "github_repo", url: "http://code.example.invalid/a/b.git" }],
  createdAt: "2026-12-20T00:00:00.000Z",
  updatedAt: "2026-12-20T00:00:00.000Z",
  ...overrides,
});

const binding = (overrides: Partial<MulticaIssueBinding> = {}): MulticaIssueBinding => ({
  issueId: "issue-1",
  issueKey: "DEMO-1",
  issueTitle: "Fixture",
  multicaWorkspaceId: "mw",
  workspaceId: "ws-1" as never,
  draftId: "draft-1",
  createdAt: "2026-12-20T00:00:00.000Z",
  ...overrides,
});

async function fixture(run: (store: MulticaLinksStore, file: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "multica-links-"));
  const file = join(directory, "links.json");
  try {
    await run(new MulticaLinksStore(file), file);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("a saved link and binding are read back by the same store and by a new one", async () => {
  await fixture(async (store, file) => {
    assert.deepEqual(await store.list(), { links: [], bindings: [] });
    await store.putProject(link());
    const deliveries = [{
      no: 1, deliveredAt: "2026-12-22T06:36:00.000Z", status: "in_review",
      branch: "feat/demo", commit: "abc1234", prUrl: "https://code.example.invalid/a/b/-/merge_requests/128", summary: "demo",
    }];
    await store.putIssue(binding({ deliveredAt: "2026-12-22T06:36:00.000Z", deliveries }));

    const saved = await new MulticaLinksStore(file).list();
    assert.equal(saved.links.length, 1);
    assert.equal(saved.links[0]!.projectId, "mp-1");
    assert.equal(saved.bindings.length, 1);
    assert.equal(saved.bindings[0]!.issueId, "issue-1");
    assert.deepEqual(saved.bindings[0]!.deliveries, deliveries);
  });
});

test("a second link for the same workspace replaces the first instead of appending", async () => {
  await fixture(async store => {
    await store.putProject(link({ projectId: "mp-1" }));
    await store.putProject(link({ projectId: "mp-2", via: "created" }));
    const { links } = await store.list();
    assert.equal(links.length, 1);
    assert.equal(links[0]!.projectId, "mp-2");
  });
});

test("a binding is found by draft id and removed by issue id", async () => {
  await fixture(async store => {
    await store.putIssue(binding({ issueId: "issue-1", draftId: "draft-1" }));
    await store.putIssue(binding({ issueId: "issue-2", draftId: "draft-2" }));

    assert.equal((await store.findIssueByDraft("draft-2"))?.issueId, "issue-2");
    // The first submit fills in the session id without adding a second binding.
    await store.putIssue(binding({ issueId: "issue-2", draftId: "draft-2", sessionId: "session-2" }));
    assert.equal((await store.list()).bindings.length, 2);

    await store.removeIssue("issue-1");
    const { bindings } = await store.list();
    assert.equal(bindings.length, 1);
    assert.equal(bindings[0]!.sessionId, "session-2");
    assert.equal(await store.findIssueByDraft("draft-1"), undefined);
  });
});

test("an unreadable file is kept as .bak and the store starts empty", async () => {
  await fixture(async (store, file) => {
    await writeFile(file, "{ not json", "utf8");

    assert.deepEqual(await store.list(), { links: [], bindings: [] });
    assert.equal(await readFile(`${file}.bak`, "utf8"), "{ not json");

    await store.putProject(link());
    assert.equal((await new MulticaLinksStore(file).list()).links.length, 1);
  });
});

test("a file from another version is kept as .bak and starts empty", async () => {
  await fixture(async (store, file) => {
    await writeFile(file, JSON.stringify({ version: 99, projects: [link()], issues: [] }), "utf8");

    assert.deepEqual(await store.list(), { links: [], bindings: [] });
    assert.equal(await readFile(`${file}.bak`, "utf8"), JSON.stringify({ version: 99, projects: [link()], issues: [] }));
  });
});
