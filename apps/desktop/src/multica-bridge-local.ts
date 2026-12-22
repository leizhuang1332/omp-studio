import { constants } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

import { readMulticaLocalConfig } from "./multica-app-url.js";
import type { MulticaDaemonStatus, MulticaDirectoryValidationResult } from "./multica-bridge-shared.js";

const DEFAULT_MULTICA_DAEMON_PORT = 19514;
const DAEMON_HEALTH_TIMEOUT_MS = 2000;

export interface MulticaBridgeLocalOptions {
  readonly stateRoot?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly readText?: (path: string) => Promise<string>;
  readonly fetch?: typeof fetch;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function httpOrigin(value: string | undefined): string | null {
  if (value === undefined || value.trim() === "") return null;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : null;
  } catch {
    return null;
  }
}

async function settingsAppUrl(stateRoot: string | undefined, readText: (path: string) => Promise<string>): Promise<string | undefined> {
  if (stateRoot === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(await readText(join(stateRoot, "multica", "settings.json")));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const record = parsed as Record<string, unknown>;
    if (record.version !== 1) return undefined;
    const settings = record.settings;
    if (settings === null || typeof settings !== "object" || Array.isArray(settings)) return undefined;
    const value = (settings as Record<string, unknown>).appUrl;
    return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
  } catch {
    return undefined;
  }
}

/** Origin the Multica page is served from: settings override, then env/config/desktop config. */
export async function resolveMulticaBridgeOrigin(options: MulticaBridgeLocalOptions = {}): Promise<string | null> {
  const readText = options.readText ?? (path => readFile(path, "utf8"));
  const override = await settingsAppUrl(options.stateRoot, readText);
  if (override !== undefined) return httpOrigin(override);
  const local = await readMulticaLocalConfig({
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.home === undefined ? {} : { home: options.home }),
    readText,
  });
  return httpOrigin(local.appUrl.url ?? undefined);
}

/** Same result shape as Multica Desktop's `local-directory:validate`. */
export async function validateMulticaLocalDirectory(path: unknown): Promise<MulticaDirectoryValidationResult> {
  if (typeof path !== "string" || path === "" || !isAbsolute(path)) return { ok: false, reason: "not_absolute" };
  try {
    if (!(await stat(path)).isDirectory()) return { ok: false, reason: "not_a_directory" };
  } catch (error) {
    return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT"
      ? { ok: false, reason: "not_found" }
      : { ok: false, reason: "error", error: errorMessage(error) };
  }
  try {
    await access(path, constants.R_OK);
  } catch {
    return { ok: false, reason: "not_readable" };
  }
  try {
    await access(path, constants.W_OK);
  } catch {
    return { ok: false, reason: "not_writable" };
  }
  return { ok: true };
}

const STOPPED: MulticaDaemonStatus = { state: "stopped", daemonId: null, deviceName: null };

async function daemonHealthPort(readText: (path: string) => Promise<string>, home: string): Promise<number> {
  try {
    const parsed: unknown = JSON.parse(await readText(join(home, ".multica", "daemon.port")));
    const port = parsed !== null && typeof parsed === "object" ? Number((parsed as { port?: unknown }).port) : NaN;
    if (Number.isInteger(port) && port > 0 && port < 65536) return port;
  } catch {
    // No port file yet; fall through to the daemon's default health port.
  }
  return DEFAULT_MULTICA_DAEMON_PORT;
}

/** Local Multica daemon status read from its health endpoint. */
export async function readMulticaDaemonStatus(options: MulticaBridgeLocalOptions = {}): Promise<MulticaDaemonStatus> {
  const home = options.home ?? homedir();
  const readText = options.readText ?? (path => readFile(path, "utf8"));
  const fetcher = options.fetch ?? fetch;
  const port = await daemonHealthPort(readText, home);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DAEMON_HEALTH_TIMEOUT_MS);
  try {
    const response = await fetcher(`http://127.0.0.1:${port}/health`, { signal: controller.signal });
    if (!response.ok) return STOPPED;
    const data = await response.json() as Record<string, unknown>;
    const status = typeof data.status === "string" ? data.status : "";
    return {
      state: status === "running" ? "running" : status === "starting" ? "starting" : "stopped",
      daemonId: typeof data.daemon_id === "string" && data.daemon_id !== "" ? data.daemon_id : null,
      deviceName: typeof data.device_name === "string" && data.device_name !== "" ? data.device_name : null,
    };
  } catch {
    return STOPPED;
  } finally {
    clearTimeout(timer);
  }
}
