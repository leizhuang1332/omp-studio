/**
 * [fork] 仓库池：Main 进程里的持久化存储，也是仓库条目唯一的校验位置。
 * 文件格式与导入 / 导出格式相同：顶层 `repos:` 序列。契约见 repo-pool-shared.ts。
 */

import { randomBytes, randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { parseDocument, stringify } from "yaml";

import { desktopText } from "./desktop-language-shared.js";
import type { RepoPoolEntry, RepoPoolEntryInput } from "./repo-pool-shared.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const MAX_URL_LENGTH = 2048;
const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
const YAML_WRITE = { lineWidth: 0, minContentWidth: 0, singleQuote: false } as const;
const formatError = () => new Error(desktopText("文件格式不正确：需要顶层 `repos` 列表", "The file is not valid: expected a top-level `repos` list"));
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export interface RepoPoolImportOutcome {
  added: number;
  updated: number;
  skipped: { name: string; reason: string }[];
}

const copy = (entry: RepoPoolEntry): RepoPoolEntry => {
  const result: RepoPoolEntry = { id: entry.id, name: entry.name };
  if (entry.urlSsh !== undefined) result.urlSsh = entry.urlSsh;
  if (entry.urlHttp !== undefined) result.urlHttp = entry.urlHttp;
  if (entry.description !== undefined) result.description = entry.description;
  return result;
};
const byName = (a: RepoPoolEntry, b: RepoPoolEntry): number => {
  const left = a.name.toLowerCase();
  const right = b.name.toLowerCase();
  return left < right ? -1 : left > right ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
};
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Validates one raw entry against the names it must not duplicate; a non-UUID id counts as missing. */
function validateEntry(raw: unknown, taken: readonly string[]): RepoPoolEntryInput {
  const source = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const name = typeof source.name === "string" ? source.name.trim() : "";
  if (!name) throw new Error(desktopText("仓库名称不能为空", "Repository name is required"));
  if (taken.some(item => sameName(item, name))) throw new Error(desktopText(`仓库名称“${name}”已存在`, `Repository name "${name}" is already in use`));
  const entry: RepoPoolEntryInput = { name };
  for (const field of ["urlSsh", "urlHttp"] as const) {
    const value = source[field];
    if (value === undefined) continue;
    if (typeof value !== "string" || value.length === 0 || value.length > MAX_URL_LENGTH || /[\s\p{Cc}\p{Cf}]/u.test(value)) {
      const label = field === "urlSsh" ? "SSH" : "HTTP";
      throw new Error(desktopText(`仓库“${name}”的 ${label} 地址无效`, `The ${label} URL of "${name}" is invalid`));
    }
    entry[field] = value;
  }
  if (entry.urlSsh === undefined && entry.urlHttp === undefined) {
    throw new Error(desktopText(`仓库“${name}”至少需要一个 SSH 或 HTTP 地址`, `Repository "${name}" needs an SSH or an HTTP URL`));
  }
  if (source.description !== undefined && source.description !== "") {
    if (typeof source.description !== "string") throw new Error(desktopText(`仓库“${name}”的说明必须是文本`, `The description of "${name}" must be text`));
    entry.description = source.description;
  }
  if (typeof source.id === "string" && UUID_PATTERN.test(source.id)) entry.id = source.id;
  return entry;
}

/** Reads the `repos` sequence of a document; every entry is validated and invalid ones are reported by position. */
function readEntries(document: unknown, describe: (index: number) => string): RepoPoolEntry[] {
  const repos = typeof document === "object" && document !== null && !Array.isArray(document) ? (document as { repos?: unknown }).repos : undefined;
  if (!Array.isArray(repos)) throw formatError();
  const entries: RepoPoolEntry[] = [];
  repos.forEach((item, index) => {
    try {
      const entry = validateEntry(item, entries.map(existing => existing.name));
      entries.push({ ...entry, id: entry.id ?? randomUUID() });
    } catch (error) {
      throw new Error(`${describe(index)}: ${messageOf(error)}`);
    }
  });
  return entries;
}

/** Parses YAML; a document with syntax errors or aliases is rejected rather than partially read. */
function parsePool(text: string): unknown {
  try {
    const parsed = parseDocument(text);
    if (parsed.errors.length > 0) throw parsed.errors[0];
    return parsed.toJS({ maxAliasCount: 0 }) ?? {};
  } catch (error) {
    throw new Error(desktopText("仓库池文件无法解析", "The repository pool file cannot be parsed") + `: ${messageOf(error)}`);
  }
}
const serialize = (entries: readonly RepoPoolEntry[]): string =>
  stringify({
    repos: entries.map(entry => ({
      id: entry.id,
      name: entry.name,
      ...(entry.urlSsh === undefined ? {} : { urlSsh: entry.urlSsh }),
      ...(entry.urlHttp === undefined ? {} : { urlHttp: entry.urlHttp }),
      description: entry.description ?? "",
    })),
  }, YAML_WRITE);

export class RepoPoolStore {
  #loaded = false;
  #entries: RepoPoolEntry[] = [];
  #tail: Promise<unknown> = Promise.resolve();
  readonly #listeners = new Set<() => void>();
  /** Copy of an unparseable file made before an import replaces it. */
  readonly backupPath: string;

  constructor(readonly path: string) {
    this.backupPath = `${path}.bak`;
  }

  list(): Promise<RepoPoolEntry[]> {
    return this.#exclusive(async () => [...await this.#load()].sort(byName).map(copy));
  }

  save(input: RepoPoolEntryInput): Promise<RepoPoolEntry> {
    return this.#exclusive(async () => {
      const entries = await this.#load();
      const requested = typeof input?.id === "string" && UUID_PATTERN.test(input.id) ? input.id : undefined;
      const existing = requested === undefined ? undefined : entries.find(item => item.id === requested);
      if (requested !== undefined && !existing) throw new Error(desktopText("仓库不存在，可能已被删除", "The repository no longer exists"));
      const entry = validateEntry(input, entries.filter(item => item !== existing).map(item => item.name));
      const result: RepoPoolEntry = { ...entry, id: existing?.id ?? randomUUID() };
      const next = existing ? entries.map(item => (item === existing ? result : item)) : [...entries, result];
      await this.#write(next);
      return copy(result);
    });
  }

  remove(id: string): Promise<void> {
    return this.#exclusive(async () => {
      const entries = await this.#load();
      const next = entries.filter(item => item.id !== id);
      if (next.length === entries.length) return;
      await this.#write(next);
    });
  }

  importText(text: string): Promise<RepoPoolImportOutcome> {
    return this.#exclusive(async () => {
      if (Buffer.byteLength(text, "utf8") > MAX_IMPORT_BYTES) throw new Error(desktopText("导入的内容超过 2 MiB", "The import is larger than 2 MiB"));
      const incoming = readEntries(parsePool(text), index => desktopText(`导入的第 ${index + 1} 个仓库无效`, `Repository #${index + 1} in the import is invalid`));
      let current: RepoPoolEntry[];
      try {
        current = await this.#read();
      } catch {
        // The only recovery path: keep the bad file, then let the import replace it.
        await mkdir(dirname(this.path), { recursive: true });
        await copyFile(this.path, this.backupPath);
        current = [];
      }
      const next = [...current];
      const outcome: RepoPoolImportOutcome = { added: 0, updated: 0, skipped: [] };
      for (const item of incoming) {
        const byId = next.findIndex(existing => existing.id === item.id);
        if (byId >= 0) {
          next[byId] = item;
          outcome.updated += 1;
          continue;
        }
        const clash = next.find(existing => sameName(existing.name, item.name));
        if (clash) {
          outcome.skipped.push({ name: item.name, reason: desktopText(`名称与现有仓库“${clash.name}”重复，但 id 不同`, `The name matches the existing repository "${clash.name}" under a different id`) });
          continue;
        }
        next.push(item);
        outcome.added += 1;
      }
      await this.#write(next);
      return outcome;
    });
  }

  exportText(): Promise<string> {
    return this.#exclusive(async () => serialize([...await this.#load()].sort(byName)));
  }

  onChanged(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  #exclusive<T>(action: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(action, action);
    this.#tail = result.catch(() => undefined);
    return result;
  }

  async #read(): Promise<RepoPoolEntry[]> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    return readEntries(parsePool(text), index => desktopText(`仓库池文件的第 ${index + 1} 个仓库无效`, `Repository #${index + 1} in the repository pool file is invalid`));
  }

  async #load(): Promise<RepoPoolEntry[]> {
    if (!this.#loaded) {
      this.#entries = await this.#read();
      this.#loaded = true;
    }
    return this.#entries;
  }

  async #write(entries: RepoPoolEntry[]): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const temporary = `${this.path}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(temporary, serialize(entries), { encoding: "utf8", flag: "wx" });
    await rename(temporary, this.path);
    this.#entries = entries;
    this.#loaded = true;
    for (const listener of [...this.#listeners]) listener();
  }
}
