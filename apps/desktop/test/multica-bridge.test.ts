import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { readMulticaDaemonStatus, resolveMulticaBridgeOrigin, validateMulticaLocalDirectory } from "../src/multica-bridge-local.js";

test("Multica bridge origin follows the settings override, then env/config app URL", async () => {
  const root = await mkdtemp(join(tmpdir(), "multica-bridge-origin-"));
  try {
    const stateRoot = join(root, "state");
    const home = join(root, "home");
    await mkdir(join(stateRoot, "multica"), { recursive: true });
    await mkdir(join(home, ".multica"), { recursive: true });
    assert.equal(await resolveMulticaBridgeOrigin({ stateRoot, home, env: { MULTICA_APP_URL: "https://env.example/issue" } }), "https://env.example");

    await writeFile(join(home, ".multica", "config.json"), JSON.stringify({ app_url: "https://config.example/app" }));
    assert.equal(await resolveMulticaBridgeOrigin({ stateRoot, home, env: {} }), "https://config.example");

    await writeFile(join(stateRoot, "multica", "settings.json"), JSON.stringify({ version: 1, settings: { appUrl: "http://10.0.0.8:3000/path" } }));
    assert.equal(await resolveMulticaBridgeOrigin({ stateRoot, home, env: {} }), "http://10.0.0.8:3000");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("local directory validation matches the desktop reason codes", async () => {
  const root = await mkdtemp(join(tmpdir(), "multica-bridge-dir-"));
  try {
    const file = join(root, "file.txt");
    await writeFile(file, "x");
    assert.deepEqual(await validateMulticaLocalDirectory(root), { ok: true });
    assert.deepEqual(await validateMulticaLocalDirectory("relative/dir"), { ok: false, reason: "not_absolute" });
    assert.deepEqual(await validateMulticaLocalDirectory(join(root, "missing")), { ok: false, reason: "not_found" });
    assert.deepEqual(await validateMulticaLocalDirectory(file), { ok: false, reason: "not_a_directory" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("daemon status reads the recorded health port and maps the health payload", async () => {
  const root = await mkdtemp(join(tmpdir(), "multica-bridge-daemon-"));
  try {
    const home = join(root, "home");
    await mkdir(join(home, ".multica"), { recursive: true });
    await writeFile(join(home, ".multica", "daemon.port"), JSON.stringify({ port: 20001 }));
    const requested: string[] = [];
    const fetcher = (async (input: string | URL | Request) => {
      requested.push(String(input));
      return new Response(JSON.stringify({ status: "running", daemon_id: "daemon-1", device_name: "DEV-PC" }), { status: 200 });
    }) as typeof fetch;
    const status = await readMulticaDaemonStatus({ home, fetch: fetcher });
    assert.deepEqual(status, { state: "running", daemonId: "daemon-1", deviceName: "DEV-PC" });
    assert.deepEqual(requested, ["http://127.0.0.1:20001/health"]);

    const stopped = await readMulticaDaemonStatus({ home, fetch: (async () => { throw new Error("ECONNREFUSED"); }) as typeof fetch });
    assert.deepEqual(stopped, { state: "stopped", daemonId: null, deviceName: null });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
