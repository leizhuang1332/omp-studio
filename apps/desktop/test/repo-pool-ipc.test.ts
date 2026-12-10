import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { REPO_POOL_CHANNELS } from "../src/repo-pool-shared.js";
import { registerRepoPoolIpc, type RepoPoolDialogChoice, type RepoPoolIpcOptions } from "../src/repo-pool-ipc.js";
import { RepoPoolStore } from "../src/repo-pool-store.js";
import { setDesktopLanguage } from "../src/desktop-language-shared.js";

interface Sender { getURL(): string; isDestroyed(): boolean; send(channel: string, payload: unknown): void; }

test("repository pool IPC trusts the renderer, emits changed, and returns dialog results", async () => {
  const sent = new Array<[string, unknown]>();
  const directory = await mkdtemp(join(tmpdir(), "repo-pool-ipc-"));
  setDesktopLanguage("en");
  try {
    const trusted: Sender = { getURL: () => "http://localhost", isDestroyed: () => false, send(channel, payload) { sent.push([channel, payload]); } };
    const untrusted: Sender = { ...trusted, getURL: () => "http://evil.invalid" };
    const handlers = new Map<string, (event: { sender: Sender }, ...args: unknown[]) => unknown>();
    const removed: string[] = [];
    const choices: RepoPoolDialogChoice[] = [];
    const opened: string[] = [];
    const written: [string, string][] = [];
    const store = new RepoPoolStore(join(directory, "repos.yaml"));
    const bridge = registerRepoPoolIpc({
      ipc: {
        handle(channel, listener) { handlers.set(channel, listener); },
        removeHandler(channel) { removed.push(channel); },
      },
      store,
      isTrusted: sender => sender === trusted,
      async showOpenDialog(sender) { assert.equal(sender, trusted); return choices.shift() ?? { cancelled: true }; },
      async showSaveDialog(sender) { assert.equal(sender, trusted); return choices.shift() ?? { cancelled: true }; },
      readFile: async path => { opened.push(path); return readFile(path, "utf8"); },
      writeFile: async (path, text) => { written.push([path, text]); },
    } satisfies RepoPoolIpcOptions);
    const call = async (channel: string, sender: Sender = trusted, ...args: unknown[]): Promise<unknown> => handlers.get(channel)!({ sender }, ...args);

    for (const channel of [REPO_POOL_CHANNELS.list, REPO_POOL_CHANNELS.save, REPO_POOL_CHANNELS.remove, REPO_POOL_CHANNELS.importYaml, REPO_POOL_CHANNELS.exportYaml]) {
      await assert.rejects(call(channel, untrusted), /Untrusted repository pool client/u);
    }
    assert.deepEqual(sent, []);

    assert.deepEqual(await call(REPO_POOL_CHANNELS.list), []);
    const saved = await call(REPO_POOL_CHANNELS.save, trusted, { name: "one", urlHttp: "http://x.invalid/one.git" }) as { id: string };
    await assert.rejects(call(REPO_POOL_CHANNELS.save, trusted, null), /Repository content is invalid/u);
    await assert.rejects(call(REPO_POOL_CHANNELS.save, trusted, { name: "one", urlHttp: "http://x.invalid/dup.git" }), /already in use/u);
    await assert.rejects(call(REPO_POOL_CHANNELS.remove, trusted, ""), /Repository identity is required/u);
    await call(REPO_POOL_CHANNELS.remove, trusted, saved.id);
    assert.deepEqual(sent.map(entry => entry[0]), [REPO_POOL_CHANNELS.changed, REPO_POOL_CHANNELS.changed]);

    const importFile = join(directory, "import.yaml");
    await writeFile(importFile, "repos:\n  - name: imported\n    urlHttp: http://x.invalid/i.git\n");
    choices.push({ cancelled: true });
    assert.deepEqual(await call(REPO_POOL_CHANNELS.importYaml), { ok: false, cancelled: true });
    choices.push({ cancelled: false, filePath: importFile });
    assert.deepEqual(await call(REPO_POOL_CHANNELS.importYaml), { ok: true, added: 1, updated: 0, skipped: [] });
    assert.deepEqual(opened, [importFile]);
    choices.push({ cancelled: false, filePath: join(directory, "missing.yaml") });
    const unreadable = await call(REPO_POOL_CHANNELS.importYaml);
    assert.deepEqual(unreadable, { ok: false, message: "ENOENT: no such file or directory, open '" + join(directory, "missing.yaml") + "'" });

    choices.push({ cancelled: true });
    assert.deepEqual(await call(REPO_POOL_CHANNELS.exportYaml), { ok: false, cancelled: true });
    const exportFile = join(directory, "export.yaml");
    choices.push({ cancelled: false, filePath: exportFile });
    assert.deepEqual(await call(REPO_POOL_CHANNELS.exportYaml), { ok: true });
    assert.deepEqual(written, [[exportFile, await store.exportText()]]);

    bridge.dispose();
    assert.equal(removed.length, Object.keys(REPO_POOL_CHANNELS).length - 1);
    await assert.rejects(call(REPO_POOL_CHANNELS.list), /Untrusted/u);
    assert.equal(sent.filter(entry => entry[0] === REPO_POOL_CHANNELS.changed).length, 3);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
