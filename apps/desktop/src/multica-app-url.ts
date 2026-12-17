import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import type { MulticaAppUrlReadModel, MulticaAppUrlSource } from "@omp-studio/client-contract";

import { desktopText } from "./desktop-language-shared.js";

/** Explicit override, then the Multica CLI profile, then the Multica desktop app. */
const CANDIDATES: ReadonlyArray<{ readonly file: string; readonly key: string; readonly source: MulticaAppUrlSource }> = [
  { file: "config.json", key: "app_url", source: "cli-config" },
  { file: "desktop.json", key: "appUrl", source: "desktop-config" },
];

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function isMissingFile(error: unknown): boolean {
  const candidate = error as NodeJS.ErrnoException | undefined;
  return candidate?.code === "ENOENT" || candidate?.message === "ENOENT";
}

export interface MulticaAppUrlOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly readText?: (path: string) => Promise<string>;
}

/** Non-secret local Multica facts. The CLI token in `config.json` is never returned. */
export interface MulticaLocalConfig {
  readonly appUrl: MulticaAppUrlReadModel;
  readonly serverUrl?: string;
  readonly workspaceId?: string;
}

/**
 * Read the Multica app origin, server URL and default workspace from local
 * configuration.
 *
 * Only these non-secret values leave the Host: the Multica token in
 * `config.json` is never read, echoed, or returned. A missing or malformed
 * file yields a readable error on the app URL instead of throwing.
 */
export async function readMulticaLocalConfig(options: MulticaAppUrlOptions = {}): Promise<MulticaLocalConfig> {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const readText = options.readText ?? (path => readFile(path, "utf8"));
  const problems: string[] = [];

  let cliConfig: Record<string, unknown> | undefined;
  try {
    const parsed: unknown = JSON.parse(await readText(join(home, ".multica", "config.json")));
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) cliConfig = parsed as Record<string, unknown>;
  } catch (error) {
    if (!isMissingFile(error)) {
      problems.push(desktopText("无法解析 config.json", "Could not parse config.json"));
    }
  }

  const serverUrl = nonEmptyString(cliConfig?.server_url);
  const workspaceId = nonEmptyString(cliConfig?.workspace_id);

  const override = env.MULTICA_APP_URL?.trim();
  if (override) {
    const appUrl: MulticaAppUrlReadModel = isHttpUrl(override)
      ? { url: override, source: "env" }
      : { url: null, source: null, error: desktopText("MULTICA_APP_URL 不是 http(s) 地址", "MULTICA_APP_URL is not an http(s) URL") };
    return { appUrl, ...(serverUrl === undefined ? {} : { serverUrl }), ...(workspaceId === undefined ? {} : { workspaceId }) };
  }

  const cliAppUrl = nonEmptyString(cliConfig?.app_url);
  if (cliAppUrl) {
    if (isHttpUrl(cliAppUrl)) {
      return {
        appUrl: { url: cliAppUrl, source: "cli-config" },
        ...(serverUrl === undefined ? {} : { serverUrl }),
        ...(workspaceId === undefined ? {} : { workspaceId }),
      };
    }
    problems.push(desktopText("config.json 中的应用地址不是 http(s)", "The app URL in config.json is not http(s)"));
  }

  try {
    const parsed: unknown = JSON.parse(await readText(join(home, ".multica", "desktop.json")));
    const value = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? nonEmptyString((parsed as Record<string, unknown>).appUrl)
      : undefined;
    if (value) {
      if (isHttpUrl(value)) {
        return {
          appUrl: { url: value, source: "desktop-config" },
          ...(serverUrl === undefined ? {} : { serverUrl }),
          ...(workspaceId === undefined ? {} : { workspaceId }),
        };
      }
      problems.push(desktopText("desktop.json 中的应用地址不是 http(s)", "The app URL in desktop.json is not http(s)"));
    }
  } catch (error) {
    if (!isMissingFile(error)) {
      problems.push(desktopText("无法解析 desktop.json", "Could not parse desktop.json"));
    }
  }

  return {
    appUrl: {
      url: null,
      source: null,
      error: problems.length > 0
        ? problems.join(desktopText("；", "; "))
        : desktopText("未找到 Multica 配置，请先登录 Multica CLI 或桌面端", "No Multica configuration found; sign in with the Multica CLI or desktop app first"),
    },
    ...(serverUrl === undefined ? {} : { serverUrl }),
    ...(workspaceId === undefined ? {} : { workspaceId }),
  };
}

/** Resolve only the browser-facing origin; kept for the page panel. */
export async function resolveMulticaAppUrl(options: MulticaAppUrlOptions = {}): Promise<MulticaAppUrlReadModel> {
  return (await readMulticaLocalConfig(options)).appUrl;
}
