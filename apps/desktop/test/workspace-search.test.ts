import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

import { WorkspaceRegistry } from "@omp-studio/studio-host";
import type { WorkspaceId, WorkspaceSearchBatch, WorkspaceSearchInput, WorkspaceSearchResult } from "@omp-studio/client-contract";
import { createWorkspaceSearchService } from "../src/workspace-search.js";

async function fixture(): Promise<{ root: string; workspaceId: WorkspaceId; registry: WorkspaceRegistry }> {
  const root = await mkdtemp(join(tmpdir(), "omp-search-"));
  const project = join(root, "project");
  await mkdir(join(project, "src"), { recursive: true });
  await mkdir(join(project, "docs"), { recursive: true });
  await mkdir(join(project, "node_modules"), { recursive: true });
  await writeFile(join(project, "src", "app.ts"), "const needle = 1;\n// Needle here\n");
  await writeFile(join(project, "src", "other.ts"), "const haystack = 2;\n");
  await writeFile(join(project, "docs", "needle.md"), "# needle\n");
  await writeFile(join(project, "node_modules", "hidden.js"), "needle\n");
  const registry = new WorkspaceRegistry(join(root, "registry.json"));
  const workspace = await registry.upsertByPath(project);
  return { root, workspaceId: workspace.workspaceId as WorkspaceId, registry };
}

function collect(service: ReturnType<typeof createWorkspaceSearchService>): {
  batches: WorkspaceSearchBatch[];
  results: WorkspaceSearchResult[];
} {
  const batches: WorkspaceSearchBatch[] = [];
  service.onBatch(batch => batches.push(batch));
  return { batches, results: [] };
}

test("workspace search streams directories, file names and content lines", async () => {
  const { root, workspaceId, registry } = await fixture();
  try {
    const service = createWorkspaceSearchService({ registry });
    const { batches } = collect(service);
    const summary = await service.execute({ workspaceId, query: "needle" } as WorkspaceSearchInput, "search_1" as never);
    assert.equal(summary.truncated, false);
    const results = batches.flatMap(batch => batch.results);
    assert.ok(results.some(result => result.kind === "file" && result.path === "docs/needle.md"));
    assert.ok(results.some(result => result.kind === "content" && result.path === "src/app.ts" && result.line === 1));
    assert.ok(results.some(result => result.kind === "content" && result.path === "src/app.ts" && result.line === 2));
    assert.ok(!results.some(result => result.path.includes("node_modules")), "ignored directories must not be scanned");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("workspace search honours case, whole word, regex, masks and directory scope", async () => {
  const { root, workspaceId, registry } = await fixture();
  try {
    const service = createWorkspaceSearchService({ registry });
    const names = async (input: Partial<WorkspaceSearchInput>) => {
      const { batches } = collect(service);
      await service.execute({ workspaceId, query: "needle", ...input } as WorkspaceSearchInput, `search_${Math.random()}` as never);
      return batches.flatMap(batch => batch.results);
    };

    const cased = await names({ options: { matchCase: true } });
    assert.ok(cased.some(result => result.kind === "content" && result.line === 1 && result.path === "src/app.ts"));
    assert.ok(!cased.some(result => result.kind === "content" && result.line === 2 && result.path === "src/app.ts"));

    const regexed = await names({ query: "n[a-z]+dle", options: { regex: true } });
    assert.ok(regexed.some(result => result.kind === "content" && result.path === "src/app.ts"));

    const masked = await names({ options: { fileMask: "*.md" } });
    assert.deepEqual([...new Set(masked.map(result => result.path))], ["docs/needle.md"]);

    const braced = await names({ options: { fileMask: "*.{md,ts}" } });
    assert.deepEqual([...new Set(braced.map(result => result.path))].sort(), ["docs/needle.md", "src/app.ts"]);

    const fullWidthSeparator = await names({ options: { fileMask: "*.md，*.ts" } });
    assert.ok(fullWidthSeparator.some(result => result.path === "docs/needle.md"));
    assert.ok(fullWidthSeparator.some(result => result.path === "src/app.ts"));

    const fullWidthAscii = await names({ options: { fileMask: "＊.ｍｄ，＊.ｔｓ" } });
    assert.ok(fullWidthAscii.some(result => result.path === "docs/needle.md"));
    assert.ok(fullWidthAscii.some(result => result.path === "src/app.ts"));

    const semicolon = await names({ options: { fileMask: "*.md; *.ts" } });
    assert.ok(semicolon.some(result => result.path === "docs/needle.md"));
    assert.ok(semicolon.some(result => result.path === "src/app.ts"));

    const excluded = await names({ options: { fileMask: "!*.md" } });
    assert.ok(excluded.every(result => result.path !== "docs/needle.md"));
    assert.ok(excluded.some(result => result.path === "src/app.ts"));

    const scoped = await names({ directory: "src" });
    assert.ok(scoped.every(result => result.path.startsWith("src/")));
    assert.ok(!scoped.some(result => result.path === "docs/needle.md"));
    await assert.rejects(
      async () => await Promise.resolve(service.execute({ workspaceId, query: "needle", directory: "../" } as WorkspaceSearchInput, "search_bad" as never)),
      (error: unknown) => {
        assert.match((error as { message?: string }).message ?? "", /escapes the workspace/);
        return true;
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("workspace search always ends with a terminal batch, even when nothing matched", async () => {
  const { root, workspaceId, registry } = await fixture();
  try {
    const service = createWorkspaceSearchService({ registry });
    const batches: WorkspaceSearchBatch[] = [];
    service.onBatch(batch => batches.push(batch));
    await service.execute({ workspaceId, query: "zzz-not-present", options: { fileMask: "*.md" } } as WorkspaceSearchInput, "search_empty" as never);
    assert.equal(batches.length, 1, "an empty result set still needs one batch so the client can settle");
    assert.deepEqual(batches[0]!.results, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("workspace search reads a bare word mask as an extension", async () => {
  const { root, workspaceId, registry } = await fixture();
  try {
    const service = createWorkspaceSearchService({ registry });
    const { batches } = collect(service);
    await service.execute({ workspaceId, query: "const", options: { fileMask: "ts" } } as WorkspaceSearchInput, "search_bare" as never);
    const paths = [...new Set(batches.flatMap(batch => batch.results).map(result => result.path))];
    assert.deepEqual(paths.sort(), ["src/app.ts", "src/other.ts"], "`ts` must behave like `*.ts`, not like a file named `ts`");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("workspace search can be cancelled between streamed batches", async () => {
  const { root, workspaceId, registry } = await fixture();
  try {
    const service = createWorkspaceSearchService({ registry });
    for (let index = 0; index < 140; index += 1) {
      await writeFile(join(root, "project", "src", `bulk-${index}.txt`), "needle\n");
    }
    let requestId = "";
    service.onBatch(() => {
      if (requestId !== "") service.cancel({ requestId: requestId as never });
    });
    const handle = service.execute({ workspaceId, query: "needle" } as WorkspaceSearchInput, "search_cancel" as never);
    requestId = "search_cancel";
    const summary = await handle;
    assert.equal(summary.cancelled, true);
    assert.equal(summary.truncated, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("workspace search refuses chat and canvas workspaces", async () => {
  const { root, registry } = await fixture();
  try {
    const service = createWorkspaceSearchService({ registry });
    await assert.rejects(
      async () => await Promise.resolve(service.execute({ workspaceId: "chat" as WorkspaceId, query: "needle" } as WorkspaceSearchInput, "search_chat" as never)),
      (error: unknown) => {
        assert.match((error as { message?: string }).message ?? "", /Unknown workspace/);
        return true;
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
