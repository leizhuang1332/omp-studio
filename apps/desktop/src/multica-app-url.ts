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

export interface MulticaAppUrlOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly readText?: (path: string) => Promise<string>;
}

/**
 * Resolve the Multica web app origin from local configuration.
 *
 * Only the address leaves the Host: the Multica token in `config.json` is
 * never read, echoed, or returned. A missing or malformed file yields a
 * readable error instead of throwing, so the panel can explain the gap.
 */
export async function resolveMulticaAppUrl(options: MulticaAppUrlOptions = {}): Promise<MulticaAppUrlReadModel> {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const readText = options.readText ?? (path => readFile(path, "utf8"));
  const override = env.MULTICA_APP_URL?.trim();
  if (override) {
    return isHttpUrl(override)
      ? { url: override, source: "env" }
      : { url: null, source: null, error: desktopText("MULTICA_APP_URL 不是 http(s) 地址", "MULTICA_APP_URL is not an http(s) URL") };
  }
  const problems: string[] = [];
  for (const candidate of CANDIDATES) {
    let raw: string;
    try {
      raw = await readText(join(home, ".multica", candidate.file));
    } catch {
      continue;
    }
    let value: unknown;
    try {
      const parsed: unknown = JSON.parse(raw);
      value = parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>)[candidate.key] : undefined;
    } catch {
      problems.push(desktopText(`无法解析 ${candidate.file}`, `Could not parse ${candidate.file}`));
      continue;
    }
    const url = typeof value === "string" ? value.trim() : "";
    if (url && isHttpUrl(url)) return { url, source: candidate.source };
    if (url) problems.push(desktopText(`${candidate.file} 中的应用地址不是 http(s)`, `The app URL in ${candidate.file} is not http(s)`));
  }
  return {
    url: null,
    source: null,
    error: problems.length > 0
      ? problems.join(desktopText("；", "; "))
      : desktopText("未找到 Multica 配置，请先登录 Multica CLI 或桌面端", "No Multica configuration found; sign in with the Multica CLI or desktop app first"),
  };
}
