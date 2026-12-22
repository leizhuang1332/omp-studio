import assert from "node:assert/strict";
import type { IpcMainInvokeEvent } from "electron";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";

const ELECTRON_STUB = "data:text/javascript," + encodeURIComponent(`
  export const BrowserWindow = { fromWebContents() { return null; }, getFocusedWindow() { return null; } };
  export const dialog = { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) };
`);

register(
  "data:text/javascript," +
    encodeURIComponent(
      `const STUB = ${JSON.stringify(ELECTRON_STUB)};
       export async function resolve(specifier, context, nextResolve) {
         if (specifier === "electron") return { url: STUB, shortCircuit: true };
         return nextResolve(specifier, context);
       }`,
    ),
);

const { registerMulticaBridgeIpc } = await import("../src/multica-bridge-ipc.js");
const { MULTICA_BRIDGE_CHANNELS } = await import("../src/multica-bridge-shared.js");
import type { DesktopManagedBrowser } from "../src/managed-browser.js";
import type { ManagedBrowserPage } from "@omp-studio/studio-protocol";

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;

function fakeEvent(url: string): IpcMainInvokeEvent {
  const sender = { isDestroyed: () => false, getURL: () => url };
  return { sender, senderFrame: { url } } as unknown as IpcMainInvokeEvent;
}

test("Multica bridge IPC accepts only the Multica page on the configured origin", async () => {
  const root = await mkdtemp(join(tmpdir(), "multica-bridge-ipc-"));
  try {
    const home = join(root, "home");
    const stateRoot = join(root, "state");
    await mkdir(join(home, ".multica"), { recursive: true });
    await writeFile(join(home, ".multica", "config.json"), JSON.stringify({ app_url: "https://multica.example/app" }));
    await writeFile(join(home, ".multica", "daemon.port"), JSON.stringify({ port: 20002 }));
    const picked = join(root, "picked");
    await mkdir(picked, { recursive: true });

    const pages = new Map<object, ManagedBrowserPage>();
    const manager = { pageForContents: (contents: object) => pages.get(contents) } as unknown as DesktopManagedBrowser;
    const handlers = new Map<string, Handler>();
    const ipcMain = {
      handle(channel: string, listener: Handler) { handlers.set(channel, listener); },
      removeHandler(channel: string) { handlers.delete(channel); },
    };
    const opened: Electron.OpenDialogOptions[] = [];
    const bridge = registerMulticaBridgeIpc({
      ipcMain,
      manager,
      stateRoot,
      home,
      env: {},
      showOpenDialog: async (_sender, options) => {
        opened.push(options);
        return { canceled: false, filePaths: [picked] };
      },
      fetch: (async () => new Response(JSON.stringify({ status: "running", daemon_id: "daemon-ipc", device_name: "PC" }), { status: 200 })) as typeof fetch,
    });

    const trustedEvent = fakeEvent("https://multica.example/ws/issues/1");
    const page = { id: "p1", sessionId: "multica", spaceId: "multica", title: "Multica", url: "https://multica.example/ws/issues/1", status: "ready", canGoBack: false, canGoForward: false, zoom: 1, devtools: false } satisfies ManagedBrowserPage;
    pages.set(trustedEvent.sender, page);

    const pick = await handlers.get(MULTICA_BRIDGE_CHANNELS.pickDirectory)!(trustedEvent, picked);
    assert.deepEqual(pick, { ok: true, path: picked, basename: basename(picked) });
    assert.deepEqual(opened[0]?.properties, ["openDirectory", "createDirectory"]);
    assert.equal(opened[0]?.defaultPath, picked);

    assert.deepEqual(await handlers.get(MULTICA_BRIDGE_CHANNELS.validateDirectory)!(trustedEvent, picked), { ok: true });
    assert.deepEqual(await handlers.get(MULTICA_BRIDGE_CHANNELS.daemonStatus)!(trustedEvent), { state: "running", daemonId: "daemon-ipc", deviceName: "PC" });

    const foreignOrigin = fakeEvent("https://evil.example/");
    pages.set(foreignOrigin.sender, page);
    await assert.rejects(async () => { await handlers.get(MULTICA_BRIDGE_CHANNELS.validateDirectory)!(foreignOrigin, picked); });

    const otherPageEvent = fakeEvent("https://multica.example/ws/issues/1");
    pages.set(otherPageEvent.sender, { ...page, sessionId: "chat-1" });
    await assert.rejects(async () => { await handlers.get(MULTICA_BRIDGE_CHANNELS.daemonStatus)!(otherPageEvent); });

    bridge.dispose();
    assert.equal(handlers.size, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
