import { contextBridge, ipcRenderer } from "electron";

import { MULTICA_BRIDGE_CHANNELS, type MulticaDaemonStatus } from "./multica-bridge-shared.js";

const DAEMON_POLL_INTERVAL_MS = 5000;

const desktopAPI = {
  pickDirectory: (defaultPath?: string) => ipcRenderer.invoke(
    MULTICA_BRIDGE_CHANNELS.pickDirectory,
    typeof defaultPath === "string" && defaultPath !== "" ? defaultPath : undefined,
  ),
  validateLocalDirectory: (path: string) => ipcRenderer.invoke(MULTICA_BRIDGE_CHANNELS.validateDirectory, path),
};

let lastDaemonStatus: string | undefined;
const daemonSubscribers = new Set<(status: MulticaDaemonStatus) => void>();
let daemonTimer: ReturnType<typeof setInterval> | undefined;
let daemonPolling = false;

async function readDaemonStatus(): Promise<MulticaDaemonStatus> {
  return await ipcRenderer.invoke(MULTICA_BRIDGE_CHANNELS.daemonStatus) as MulticaDaemonStatus;
}

async function requestDaemonStatus(): Promise<MulticaDaemonStatus> {
  const status = await readDaemonStatus();
  lastDaemonStatus = JSON.stringify(status);
  return status;
}

function startDaemonPolling(): void {
  if (daemonTimer !== undefined || daemonSubscribers.size === 0) return;
  daemonTimer = setInterval(() => {
    if (daemonPolling || daemonSubscribers.size === 0) return;
    daemonPolling = true;
    void readDaemonStatus().then(status => {
      const serialized = JSON.stringify(status);
      if (serialized === lastDaemonStatus) return;
      lastDaemonStatus = serialized;
      for (const listener of [...daemonSubscribers]) listener(status);
    }, () => undefined).finally(() => { daemonPolling = false; });
  }, DAEMON_POLL_INTERVAL_MS);
}

const daemonAPI = {
  getStatus: () => requestDaemonStatus(),
  onStatusChange: (callback: (status: MulticaDaemonStatus) => void) => {
    daemonSubscribers.add(callback);
    startDaemonPolling();
    return () => {
      daemonSubscribers.delete(callback);
      if (daemonSubscribers.size === 0 && daemonTimer !== undefined) {
        clearInterval(daemonTimer);
        daemonTimer = undefined;
      }
    };
  },
};

contextBridge.exposeInMainWorld("desktopAPI", desktopAPI);
contextBridge.exposeInMainWorld("daemonAPI", daemonAPI);
