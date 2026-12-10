import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { RepoPoolStore } from "../src/repo-pool-store.js";
import type { RepoPoolEntryInput } from "../src/repo-pool-shared.js";
import { setDesktopLanguage } from "../src/desktop-language-shared.js";

const SAMPLE = `repos:
  - id: b2d956ec-1255-4392-8f68-49db17c5a8c0
    name: yl-jms-spmnbill-apack-tdsql
    urlSsh: ssh://git@code.example.invalid:2222/ylspm/yl-jms-spmnbill-apack-tdsql.git
    urlHttp: http://code.example.invalid/ylspm/yl-jms-spmnbill-apack-tdsql.git
    description: ""
`;

async function fixture(run: (store: RepoPoolStore, file: string, directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "repo-pool-"));
  const file = join(directory, "repos.yaml");
  setDesktopLanguage("en");
  try {
    await run(new RepoPoolStore(file), file, directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const rejects = (promise: Promise<unknown>, pattern: RegExp) => assert.rejects(promise, pattern);

test("missing file is an empty pool; entries persist and sort by name for a second store", () => fixture(async (store, file) => {
  assert.deepEqual(await store.list(), []);
  const zeta = await store.save({ name: "zeta", urlHttp: "http://example.invalid/z/zeta.git", description: "second" });
  const alpha = await store.save({ name: "Alpha", urlSsh: "git@example.invalid:a/alpha.git" });
  assert.match(zeta.id, /^[0-9a-f-]{36}$/u);
  assert.deepEqual(await store.list(), [alpha, zeta].sort((a, b) => a.name.localeCompare(b.name)));
  const again = new RepoPoolStore(file);
  assert.deepEqual(await again.list(), (await store.list()));
  assert.equal((await again.list())[0]?.description, undefined);
  assert.equal((await again.list())[1]?.description, "second");
}));

test("update keeps the id, enforces name and URL rules, remove deletes", () => fixture(async (store) => {
  const first = await store.save({ name: "one", urlHttp: "http://example.invalid/one.git" });
  await store.save({ name: "two", urlHttp: "http://example.invalid/two.git" });
  const updated = await store.save({ id: first.id, name: "ONE-renamed", urlSsh: "ssh://git@example.invalid/o/one.git", description: "" });
  assert.equal(updated.id, first.id);
  assert.deepEqual((await store.list()).map(entry => entry.name), ["ONE-renamed", "two"]);
  await rejects(store.save({ name: "TWO", urlHttp: "http://x.invalid/t.git" }), /already in use/u);
  await rejects(store.save({ name: "  ", urlHttp: "http://x.invalid/t.git" }), /name is required/u);
  await rejects(store.save({ name: "three" }), /needs an SSH or an HTTP URL/u);
  await rejects(store.save({ name: "three", urlHttp: "http://x.invalid/a b.git" }), /HTTP URL of "three" is invalid/u);
  await rejects(store.save({ name: "three", urlSsh: "" , urlHttp: "http://x.invalid/t.git" }), /SSH URL of "three" is invalid/u);
  await rejects(store.save({ name: "three", urlHttp: `http://x.invalid/${"a".repeat(2040)}.git` }), /invalid/u);
  await rejects(store.save({ name: "three", urlHttp: "http://x.invalid/t.git\u0000" }), /invalid/u);
  await rejects(store.save({ name: "three", urlHttp: "http://x.invalid/t.git", description: 5 } as unknown as RepoPoolEntryInput), /description of "three" must be text/u);
  await rejects(store.save({ id: "00000000-0000-0000-0000-000000000000", name: "three", urlHttp: "http://x.invalid/t.git" }), /no longer exists/u);
  await rejects(store.save({ id: first.id, name: "two", urlHttp: "http://x.invalid/t.git" }), /already in use/u);
  await store.remove(first.id);
  assert.deepEqual((await store.list()).map(entry => entry.name), ["two"]);
}));

test("a non-UUID id counts as missing", () => fixture(async (store) => {
  const created = await store.save({ id: "not-a-uuid", name: "one", urlHttp: "http://x.invalid/one.git" });
  assert.notEqual(created.id, "not-a-uuid");
  assert.equal((await store.list()).length, 1);
}));

test("messages follow the desktop language", () => fixture(async (store) => {
  setDesktopLanguage("zh");
  try {
    await rejects(store.save({ name: " " }), /仓库名称不能为空/u);
  } finally {
    setDesktopLanguage("en");
  }
}));

test("sample YAML round-trips and exports in the documented key order", () => fixture(async (store, file) => {
  await writeFile(file, SAMPLE);
  const text = await store.exportText();
  assert.equal(text, SAMPLE);
  const [entry] = await store.list();
  assert.deepEqual(entry, { id: "b2d956ec-1255-4392-8f68-49db17c5a8c0", name: "yl-jms-spmnbill-apack-tdsql",
    urlSsh: "ssh://git@code.example.invalid:2222/ylspm/yl-jms-spmnbill-apack-tdsql.git", urlHttp: "http://code.example.invalid/ylspm/yl-jms-spmnbill-apack-tdsql.git" });
  await store.save({ name: "b", urlHttp: "http://x.invalid/b.git" });
  assert.match(await store.exportText(), /^    description: ""$/mu);
}));

test("import merges by id, skips same name under a different id, and notifies", () => fixture(async (store, file) => {
  const existing = await store.save({ name: "one", urlHttp: "http://x.invalid/old.git" });
  await store.save({ name: "keep", urlHttp: "http://x.invalid/keep.git" });
  let changes = 0;
  const off = store.onChanged(() => { changes += 1; });
  const outcome = await store.importText(`repos:
  - id: ${existing.id}
    name: one
    urlHttp: http://x.invalid/new.git
  - id: 11111111-1111-1111-1111-111111111111
    name: fresh
    urlSsh: git@x.invalid:f/fresh.git
  - id: 22222222-2222-2222-2222-222222222222
    name: KEEP
    urlHttp: http://x.invalid/other.git
  - name: no-id
    urlHttp: http://x.invalid/noid.git
`);
  assert.deepEqual(outcome, { added: 2, updated: 1, skipped: [{ name: "KEEP", reason: 'The name matches the existing repository "keep" under a different id' }] });
  assert.deepEqual((await store.list()).map(entry => [entry.name, entry.urlHttp]), [
    ["fresh", undefined], ["keep", "http://x.invalid/keep.git"], ["no-id", "http://x.invalid/noid.git"], ["one", "http://x.invalid/new.git"]]);
  assert.equal(changes, 1);
  off();
  await store.save({ name: "after-off", urlHttp: "http://x.invalid/a.git" });
  assert.equal(changes, 1);
  assert.equal((await new RepoPoolStore(file).list()).length, 5);
}));

test("invalid imports abort as a whole and write nothing", () => fixture(async (store, file) => {
  const bad = "repos:\n  - name: ok\n    urlHttp: http://x.invalid/ok.git\n  - name: broken\n";
  await rejects(store.importText(bad), /Repository #2 in the import is invalid: .*SSH or an HTTP URL/u);
  await rejects(store.importText("repos: not-a-list"), /expected a top-level `repos` list/u);
  await rejects(store.importText("- a\n- b"), /expected a top-level `repos` list/u);
  await rejects(store.importText("repos:\n  - name: typed\n    urlHttp: [no]\n"), /Repository #1 .*HTTP URL/u);
  await rejects(store.importText("a: ".concat("b".repeat(2 * 1024 * 1024))), /larger than 2 MiB/u);
  await assert.rejects(readFile(file), { code: "ENOENT" });
  assert.deepEqual(await store.list(), []);
}));

test("aliases are not expanded", () => fixture(async (store) => {
  const aliased = "repos:\n  - &a\n    name: one\n    urlHttp: http://x.invalid/one.git\n  - *a\n";
  await rejects(store.importText(aliased), /alias/iu);
  assert.deepEqual(await store.list(), []);
}));

test("a corrupt file blocks every operation until an import recovers it with a backup", () => fixture(async (store, file, directory) => {
  await writeFile(file, "repos: [unclosed");
  await rejects(store.list(), /cannot be parsed/u);
  await rejects(store.save({ name: "one", urlHttp: "http://x.invalid/one.git" }), /cannot be parsed/u);
  await rejects(store.remove("x"), /cannot be parsed/u);
  await rejects(store.exportText(), /cannot be parsed/u);
  await rejects(store.importText("repos:\n  - name: one\n"), /invalid/u);
  assert.equal(await readFile(file, "utf8"), "repos: [unclosed");
  await assert.rejects(readFile(`${file}.bak`), { code: "ENOENT" });

  const outcome = await store.importText("repos:\n  - name: one\n    urlHttp: http://x.invalid/one.git\n");
  assert.deepEqual(outcome, { added: 1, updated: 0, skipped: [] });
  assert.equal(await readFile(`${file}.bak`, "utf8"), "repos: [unclosed");
  assert.deepEqual((await store.list()).map(entry => entry.name), ["one"]);
  assert.equal((await new RepoPoolStore(file).list()).length, 1);

  await writeFile(file, "repos: {nope: 1}");
  const stale = new RepoPoolStore(file);
  await rejects(stale.exportText(), /expected a top-level `repos` list/u);
  await stale.importText("repos: []");
  assert.equal(await readFile(`${file}.bak`, "utf8"), "repos: {nope: 1}");
  assert.deepEqual((await readdir(directory)).sort(), ["repos.yaml", "repos.yaml.bak"]);
}));

test("writes are atomic: no temporary file is left behind and the listener sees the change", () => fixture(async (store, _file, directory) => {
  const seen: number[] = [];
  const off = store.onChanged(() => { seen.push(1); });
  await Promise.all(["a", "b", "c"].map(name => store.save({ name, urlHttp: `http://x.invalid/${name}.git` })));
  off();
  assert.equal(seen.length, 3);
  assert.equal((await store.list()).length, 3);
  assert.deepEqual(await readdir(directory), ["repos.yaml"]);
}));
