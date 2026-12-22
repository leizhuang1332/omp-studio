import { basename } from "node:path";
import { BrowserWindow, dialog, type IpcMain, type IpcMainInvokeEvent, type WebContents } from "electron";

import type { DesktopManagedBrowser } from "./managed-browser.js";
import { readMulticaDaemonStatus, resolveMulticaBridgeOrigin, validateMulticaLocalDirectory } from "./multica-bridge-local.js";
import {
  MULTICA_BRIDGE_CHANNELS,
  MULTICA_BROWSER_SESSION,
  MULTICA_BROWSER_SPACE_ID,
  type MulticaDirectoryPickResult,
} from "./multica-bridge-shared.js";

export interface MulticaBridgeIpcOptions {
  readonly ipcMain: Pick<IpcMain, "handle" | "removeHandler">;
  readonly manager: DesktopManagedBrowser;
  readonly stateRoot: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly readText?: (path: string) => Promise<string>;
  readonly fetch?: typeof fetch;
  readonly showOpenDialog?: (sender: WebContents, options: Electron.OpenDialogOptions) => Promise<Electron.OpenDialogReturnValue>;
}

function originOf(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : "";
  } catch {
    return "";
  }
}

function senderFrameUrl(event: IpcMainInvokeEvent): string {
  try {
    if (event.senderFrame?.url) return event.senderFrame.url;
  } catch {
    // Frame can disappear between dispatch and handler; fall back to the top-level URL.
  }
  return event.sender.getURL();
}

async function defaultShowOpenDialog(sender: WebContents, options: Electron.OpenDialogOptions): Promise<Electron.OpenDialogReturnValue> {
  const owner = BrowserWindow.fromWebContents(sender) ?? BrowserWindow.getFocusedWindow();
  return owner ? dialog.showOpenDialog(owner, options) : dialog.showOpenDialog(options);
}

/**
 * Main-side implementation of the Multica web page's local shell bridge.
 *
 * Only the dedicated Multica managed-browser page on the configured app origin
 * may call these fixed channels. Directory and daemon checks happen here, at
 * the point of execution; the preload merely forwards the calls.
 */
export function registerMulticaBridgeIpc(options: MulticaBridgeIpcOptions) {
  const localOptions = {
    stateRoot: options.stateRoot,
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.home === undefined ? {} : { home: options.home }),
    ...(options.readText === undefined ? {} : { readText: options.readText }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  };
  const showOpenDialog = options.showOpenDialog ?? defaultShowOpenDialog;
  const blocked = (): never => { throw new Error("The Multica bridge is unavailable to this page."); };

  const requireSender = async (event: IpcMainInvokeEvent): Promise<void> => {
    const sender = event.sender;
    if (!sender || sender.isDestroyed()) blocked();
    const page = options.manager.pageForContents(sender);
    if (!page || page.sessionId !== MULTICA_BROWSER_SESSION || page.spaceId !== MULTICA_BROWSER_SPACE_ID) blocked();
    const origin = originOf(senderFrameUrl(event));
    if (origin === "") blocked();
    const allowed = await resolveMulticaBridgeOrigin(localOptions);
    if (allowed === null || origin !== allowed) blocked();
  };

  options.ipcMain.handle(MULTICA_BRIDGE_CHANNELS.pickDirectory, async (event: IpcMainInvokeEvent, defaultPath: unknown): Promise<MulticaDirectoryPickResult> => {
    await requireSender(event);
    const dialogOptions: Electron.OpenDialogOptions = {
      properties: ["openDirectory", "createDirectory"],
      ...(typeof defaultPath === "string" && defaultPath.trim() !== "" ? { defaultPath } : {}),
    };
    try {
      const result = await showOpenDialog(event.sender, dialogOptions);
      const picked = result.canceled ? undefined : result.filePaths[0];
      if (picked === undefined) return { ok: false, reason: "cancelled" };
      return { ok: true, path: picked, basename: basename(picked) };
    } catch (error) {
      return { ok: false, reason: "error", error: error instanceof Error ? error.message : String(error) };
    }
  });

  options.ipcMain.handle(MULTICA_BRIDGE_CHANNELS.validateDirectory, async (event: IpcMainInvokeEvent, path: unknown) => {
    await requireSender(event);
    return await validateMulticaLocalDirectory(path);
  });

  options.ipcMain.handle(MULTICA_BRIDGE_CHANNELS.daemonStatus, async (event: IpcMainInvokeEvent) => {
    await requireSender(event);
    return await readMulticaDaemonStatus(localOptions);
  });

  return {
    dispose() {
      for (const channel of Object.values(MULTICA_BRIDGE_CHANNELS)) options.ipcMain.removeHandler(channel);
    },
  };
}
