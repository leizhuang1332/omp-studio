import { lstat, opendir, readFile, realpath } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";

import type {
  ClientError,
  CommandRequestId,
  WorkspaceId,
  WorkspaceSearchBatch,
  WorkspaceSearchCancelResult,
  WorkspaceSearchInput,
  WorkspaceSearchOptions,
  WorkspaceSearchResult,
  WorkspaceSearchSummary,
} from "@omp-studio/client-contract";
import type { HostWorkspaceSearchService } from "@omp-studio/host-client-api";
import type { WorkspaceRegistry } from "@omp-studio/studio-host";
import { desktopText } from "./desktop-language-shared.js";

/** Hard limits keep an on-demand scan predictable on large worktrees. */
const MAX_FILES = 20_000;
const MAX_ELAPSED_MS = 8_000;
const MAX_CONTENT_BYTES = 2 * 1024 * 1024;
const MAX_LINE_CHARS = 20_000;
const MAX_NAME_RESULTS = 500;
const MAX_PREVIEW_CHARS = 240;
const MAX_RANGES = 5;
const MAX_LIMIT = 2_000;
const BATCH_RESULTS = 100;
const BATCH_INTERVAL_MS = 80;

const IGNORED_DIRECTORIES = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  "target",
  "vendor",
  "coverage",
  ".next",
  ".turbo",
  ".cache",
]);

function clientError(code: ClientError["code"], message: string): ClientError {
  return { code, message };
}

function normalizeDirectory(value: string | undefined): string | undefined {
  if (value === undefined || value === "" || value === ".") return undefined;
  const normalized = value.replaceAll("\\", "/").replace(/^\.\//u, "");
  if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:\//u.test(normalized)) {
    throw clientError("INVALID_ARGUMENT", desktopText("搜索目录必须是工作区相对路径", "Search directory must be workspace-relative"));
  }
  const parts = normalized.split("/");
  if (parts.some(part => part.length === 0 || part === "." || part === "..")) {
    throw clientError("INVALID_ARGUMENT", desktopText("搜索目录越出了工作区", "Search directory escapes the workspace"));
  }
  return parts.join("/");
}

function escapedFrom(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return isAbsolute(path) || path === ".." || path.startsWith(`..${sep}`);
}

function globToRegExp(glob: string): RegExp {
  let source = "";
  for (const char of glob) {
    if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  }
  return new RegExp(`^${source}$`, "iu");
}

/** `*.{java,ts}` expands to both masks; unmatched or single-alternative braces stay literal. */
function expandBraces(glob: string): string[] {
  const start = glob.indexOf("{");
  const end = start < 0 ? -1 : glob.indexOf("}", start + 1);
  if (start < 0 || end < 0) return [glob];
  const alternatives = glob.slice(start + 1, end).split(",");
  if (alternatives.length < 2) return [glob];
  const prefix = glob.slice(0, start);
  const suffix = glob.slice(end + 1);
  return alternatives.flatMap(alternative => expandBraces(`${prefix}${alternative}${suffix}`));
}

/**
 * Comma/semicolon in either width, so Chinese IME punctuation does not silently
 * kill the mask. Braces expand before ASCII commas split, otherwise `*.{md,ts}`
 * would be torn into `*.{md` and `ts}`.
 */
function splitMasks(mask: string | undefined): string[] {
  const raw = (mask ?? "")
    .trim()
    // Chinese IMEs can emit full-width ASCII (`＊.ｊａｖａ`); fold it back before parsing.
    .replace(/[！-～]/gu, char => String.fromCharCode(char.charCodeAt(0) - 0xFEE0));
  if (raw === "") return [];
  return raw
    .split(/[;；]/u)
    .flatMap(part => expandBraces(part))
    .flatMap(part => part.split(/[,，]/u))
    .map(part => part.trim())
    .filter(Boolean);
}

/**
 * A bare word (`java`, `ts`) is read as an extension shorthand: every real
 * mask grammar user means `*.java`. Without this, typing `java` silently
 * matches only a file literally named `java` and the panel reports zero hits
 * with no way to tell the mask was too narrow.
 */
function normalizeMaskPattern(pattern: string): string {
  return /^[A-Za-z0-9_+-]+$/u.test(pattern) ? `*.${pattern}` : pattern;
}

function compileFileMask(mask: string | undefined): (name: string) => boolean {
  const patterns = splitMasks(mask).map(part => (part.startsWith("!") ? `!${normalizeMaskPattern(part.slice(1))}` : normalizeMaskPattern(part)));
  if (patterns.length === 0) return () => true;
  const includes: RegExp[] = [];
  const excludes: RegExp[] = [];
  for (const pattern of patterns) {
    const exclude = pattern.startsWith("!");
    const glob = (exclude ? pattern.slice(1) : pattern).trim();
    if (glob === "") continue;
    (exclude ? excludes : includes).push(globToRegExp(glob));
  }
  return name => (includes.length === 0 || includes.some(pattern => pattern.test(name)))
    && !excludes.some(pattern => pattern.test(name));
}

/** Exact, prefix and substring rank above a camel/subsequence hit. */
function nameScore(value: string, query: string, matchCase: boolean): number {
  const text = matchCase ? value : value.toLowerCase();
  const needle = matchCase ? query : query.toLowerCase();
  if (needle === "") return -1;
  if (text === needle) return 1_000;
  if (text.startsWith(needle)) return 900 - Math.min(text.length - needle.length, 100);
  const at = text.indexOf(needle);
  if (at >= 0) return 700 - Math.min(at, 200);
  let cursor = 0;
  let gaps = 0;
  for (const char of needle) {
    const found = text.indexOf(char, cursor);
    if (found < 0) return -1;
    gaps += found - cursor;
    cursor = found + 1;
  }
  return Math.max(100, 400 - gaps);
}

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}_]/u.test(char);
}

interface LineMatch {
  readonly ranges: ReadonlyArray<readonly [number, number]>;
  readonly column: number;
}

function literalMatches(line: string, needle: string, matchCase: boolean, wholeWord: boolean): LineMatch | undefined {
  const haystack = matchCase ? line : line.toLowerCase();
  const target = matchCase ? needle : needle.toLowerCase();
  if (target === "") return undefined;
  const ranges: Array<readonly [number, number]> = [];
  let from = 0;
  while (ranges.length < MAX_RANGES) {
    const at = haystack.indexOf(target, from);
    if (at < 0) break;
    const end = at + target.length;
    from = end;
    if (wholeWord && (isWordChar(line[at - 1]) || isWordChar(line[end]))) continue;
    ranges.push([at, end]);
  }
  return ranges.length === 0 ? undefined : { ranges, column: ranges[0]![0] + 1 };
}

function regexMatches(line: string, pattern: RegExp, wholeWord: boolean): LineMatch | undefined {
  const ranges: Array<readonly [number, number]> = [];
  pattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while (ranges.length < MAX_RANGES && (match = pattern.exec(line)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (match[0].length === 0) {
      pattern.lastIndex += 1;
      continue;
    }
    if (wholeWord && (isWordChar(line[start - 1]) || isWordChar(line[end]))) continue;
    ranges.push([start, end]);
  }
  return ranges.length === 0 ? undefined : { ranges, column: ranges[0]![0] + 1 };
}

function previewLine(line: string, ranges: ReadonlyArray<readonly [number, number]>): {
  preview: string;
  ranges: ReadonlyArray<readonly [number, number]>;
} {
  const text = line.length > MAX_PREVIEW_CHARS ? line.slice(0, MAX_PREVIEW_CHARS) : line;
  const clipped = ranges
    .filter(([start]) => start < text.length)
    .map(([start, end]) => [start, Math.min(end, text.length)] as const);
  return { preview: text, ranges: clipped };
}

function validate(input: WorkspaceSearchInput): {
  query: string;
  options: WorkspaceSearchOptions;
  directory: string | undefined;
  limit: number;
} {
  if (typeof input.query !== "string") {
    throw clientError("INVALID_ARGUMENT", desktopText("搜索内容必须是文本", "Search query must be text"));
  }
  const query = input.query.trim();
  if (query === "") throw clientError("INVALID_ARGUMENT", desktopText("请输入搜索内容", "Enter a search query"));
  if (query.length > 500) throw clientError("INVALID_ARGUMENT", desktopText("搜索内容过长", "Search query is too long"));
  if (input.directory !== undefined && typeof input.directory !== "string") {
    throw clientError("INVALID_ARGUMENT", desktopText("搜索目录必须是文本", "Search directory must be text"));
  }
  const options = input.options ?? {};
  if (options !== null && typeof options !== "object") {
    throw clientError("INVALID_ARGUMENT", desktopText("搜索选项无效", "Invalid search options"));
  }
  if (options.fileMask !== undefined && typeof options.fileMask !== "string") {
    throw clientError("INVALID_ARGUMENT", desktopText("文件掩码必须是文本", "File mask must be text"));
  }
  if (typeof options.fileMask === "string" && options.fileMask.length > 2_000) {
    throw clientError("INVALID_ARGUMENT", desktopText("文件掩码过长", "File mask is too long"));
  }
  const rawLimit = input.limit ?? MAX_LIMIT;
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(MAX_LIMIT, Math.trunc(rawLimit))) : MAX_LIMIT;
  return { query, options, directory: normalizeDirectory(input.directory), limit };
}

function compilePattern(query: string, options: WorkspaceSearchOptions): RegExp | undefined {
  if (!options.regex) return undefined;
  try {
    return new RegExp(query, options.matchCase ? "gu" : "giu");
  } catch {
    throw clientError("INVALID_ARGUMENT", desktopText("正则表达式无效", "Invalid regular expression"));
  }
}

/**
 * On-demand workspace search. Walks one workspace (or a subdirectory) and
 * streams directories, file names and content lines in bounded batches.
 * There is no persistent index in this version; the limits above are the
 * contract for what an interrupted scan may return.
 */
export function createWorkspaceSearchService({ registry }: { readonly registry: WorkspaceRegistry }): HostWorkspaceSearchService {
  const listeners = new Set<(batch: WorkspaceSearchBatch) => void>();
  const active = new Map<CommandRequestId, AbortController>();
  let disposed = false;

  const rootFor = (workspaceId: WorkspaceId): string => {
    const workspace = registry.get(workspaceId);
    if (workspace === undefined || workspace.managed !== undefined) {
      throw clientError("INVALID_ARGUMENT", desktopText("未知的工作区", "Unknown workspace"));
    }
    return workspace.canonicalPath;
  };

  const emit = (batch: WorkspaceSearchBatch): void => {
    for (const listener of [...listeners]) {
      try {
        listener(batch);
      } catch {
        // A broken subscriber must not abort the running scan.
      }
    }
  };

  return {
    onBatch(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },

    async execute(input, requestId) {
      if (disposed) throw clientError("UNAVAILABLE", desktopText("搜索服务已关闭", "The search service is closed"));
      const { query, options, directory, limit } = validate(input);
      const root = rootFor(input.workspaceId);
      const realRoot = await realpath(root);
      const requested = directory === undefined ? realRoot : resolve(realRoot, ...directory.split("/"));
      const realStart = await realpath(requested).catch(() => {
        throw clientError("INVALID_ARGUMENT", desktopText("搜索目录不存在", "Search directory does not exist"));
      });
      if (escapedFrom(realRoot, realStart)) {
        throw clientError("INVALID_ARGUMENT", desktopText("搜索目录越出了工作区", "Search directory escapes the workspace"));
      }
      const metadata = await lstat(realStart).catch(() => undefined);
      if (metadata === undefined || !metadata.isDirectory()) {
        throw clientError("INVALID_ARGUMENT", desktopText("搜索范围不是目录", "Search scope is not a directory"));
      }

      const pattern = compilePattern(query, options);
      const allowName = compileFileMask(options.fileMask);
      const controller = new AbortController();
      active.get(requestId)?.abort();
      active.set(requestId, controller);
      const startedAt = Date.now();
      let scannedFiles = 0;
      let emitted = 0;
      let truncated = false;
      let cancelled = false;
      let pending: WorkspaceSearchResult[] = [];
      let lastFlush = startedAt;

      const flush = (force = false): void => {
        // A forced flush also carries an empty result set: the client needs a
        // terminal batch to tell "this request matched nothing" apart from
        // "the event stream never reached me".
        if (pending.length === 0 && !force) return;
        emit({ requestId, results: pending, scannedFiles, truncated });
        pending = [];
        lastFlush = Date.now();
      };
      const push = (result: WorkspaceSearchResult): boolean => {
        if (emitted >= limit) {
          truncated = true;
          return false;
        }
        pending.push(result);
        emitted += 1;
        if (pending.length >= BATCH_RESULTS || Date.now() - lastFlush >= BATCH_INTERVAL_MS) flush();
        return true;
      };
      const overBudget = (): boolean => {
        if (controller.signal.aborted) {
          cancelled = true;
          return true;
        }
        if (scannedFiles >= MAX_FILES || Date.now() - startedAt >= MAX_ELAPSED_MS || emitted >= limit) {
          truncated = true;
          return true;
        }
        return false;
      };

      try {
        const stack: string[] = [realStart];
        let nameResults = 0;
        while (stack.length > 0) {
          if (overBudget()) break;
          const directoryPath = stack.pop()!;
          let handle;
          try {
            handle = await opendir(directoryPath);
          } catch {
            continue;
          }
          try {
            for await (const entry of handle) {
              if (overBudget()) break;
              if (entry.isSymbolicLink()) continue;
              const fullPath = resolve(directoryPath, entry.name);
              if (entry.isDirectory()) {
                if (IGNORED_DIRECTORIES.has(entry.name)) continue;
                const path = relative(realRoot, fullPath).split(sep).join("/");
                if (nameResults < MAX_NAME_RESULTS) {
                  const score = nameScore(entry.name, query, options.matchCase === true);
                  if (score >= 0) {
                    nameResults += 1;
                    if (!push({ kind: "directory", workspaceId: input.workspaceId, path, name: entry.name, score })) break;
                  }
                }
                stack.push(fullPath);
                continue;
              }
              if (!entry.isFile()) continue;
              if (!allowName(entry.name)) continue;
              scannedFiles += 1;
              let fileMetadata;
              try {
                fileMetadata = await lstat(fullPath);
              } catch {
                continue;
              }
              if (!fileMetadata.isFile() || fileMetadata.isSymbolicLink()) continue;
              const path = relative(realRoot, fullPath).split(sep).join("/");
              if (nameResults < MAX_NAME_RESULTS) {
                const score = nameScore(entry.name, query, options.matchCase === true);
                if (score >= 0) {
                  nameResults += 1;
                  if (!push({ kind: "file", workspaceId: input.workspaceId, path, name: entry.name, score })) break;
                }
              }
              if (fileMetadata.size === 0 || fileMetadata.size > MAX_CONTENT_BYTES) continue;
              let buffer: Buffer;
              try {
                buffer = await readFile(fullPath);
              } catch {
                continue;
              }
              if (buffer.subarray(0, 8_192).includes(0)) continue;
              const lines = buffer.toString("utf8").split(/\r?\n/u);
              for (let index = 0; index < lines.length; index += 1) {
                if (overBudget()) break;
                const line = lines[index]!;
                if (line.length === 0 || line.length > MAX_LINE_CHARS) continue;
                const match = pattern === undefined
                  ? literalMatches(line, query, options.matchCase === true, options.wholeWord === true)
                  : regexMatches(line, pattern, options.wholeWord === true);
                if (match === undefined) continue;
                const view = previewLine(line, match.ranges);
                if (!push({
                  kind: "content",
                  workspaceId: input.workspaceId,
                  path,
                  name: entry.name,
                  line: index + 1,
                  column: match.column,
                  ranges: view.ranges,
                  preview: view.preview,
                  score: 800,
                })) break;
              }
            }
          } finally {
            await handle.close().catch(() => {});
          }
        }
      } finally {
        flush(true);
        if (active.get(requestId) === controller) active.delete(requestId);
      }

      if (controller.signal.aborted) cancelled = true;
      return {
        results: emitted,
        scannedFiles,
        truncated,
        cancelled,
        elapsedMs: Date.now() - startedAt,
      } satisfies WorkspaceSearchSummary;
    },

    cancel(input) {
      const controller = active.get(input.requestId);
      if (controller === undefined) return { cancelled: false } satisfies WorkspaceSearchCancelResult;
      controller.abort();
      return { cancelled: true } satisfies WorkspaceSearchCancelResult;
    },

    dispose() {
      disposed = true;
      for (const controller of active.values()) controller.abort();
      active.clear();
      listeners.clear();
    },
  };
}
